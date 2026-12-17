
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { _electron as electron } from 'playwright';
import { parse } from 'yaml';
import { startServer } from '../src/server.js';
import { openPort, startLocalStack } from './local-stack.js';

test('Electron and Mihomo run the provider and subscriber workflows', {timeout:120000}, async t => {
  const cleanup=[];
  t.after(async()=>{
    for (const run of cleanup.toReversed()) {
      try { await run(); } catch (error) { t.diagnostic(error.message); }
    }
  });
  const profile=await mkdtemp(join(tmpdir(),'mcii-desktop-e2e-'));
  cleanup.push(()=>rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:200}));
  const core=resolve(process.env.MCII_E2E_MIHOMO || '.local/test-profile/mihomo');
  await cp(core,join(profile,'mihomo'),{recursive:true});
  const stack=await startLocalStack();
  cleanup.push(()=>stack.close());
  const app=await startServer({...stack,host:'127.0.0.1',port:0,testCountry:'CN'});
  cleanup.push(()=>app.close());

  let probes=0;
  const fixture=createServer((req,res)=>{
    assert.equal(req.url,'/probe');
    res.writeHead(204).end();
  });
  const proxy=createServer();
  proxy.on('connect',(req,socket,head)=>{
    const expected='127.0.0.1:'+fixture.address().port;
    if (req.url!==expected) return socket.destroy();
    probes++;
    const upstream=connect(fixture.address().port,'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('close',()=>upstream.destroy());
    upstream.on('error',()=>socket.destroy());
    socket.on('error',()=>upstream.destroy());
  });
  for (const server of [fixture,proxy]) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    cleanup.push(()=>new Promise(resolve=>server.close(resolve)));
  }
  const successful={name:'本地可用节点',type:'http',server:'127.0.0.1',port:proxy.address().port};
  const failing={name:'本地失败节点',type:'http',server:'127.0.0.1',port:await openPort()};
  const testUrl='http://127.0.0.1:'+fixture.address().port+'/probe';
  const launch=()=>electron.launch({
    args:[process.cwd()],
    env:{...process.env,MCII_API_URL:app.url,MCII_DESKTOP_TEST_PROFILE:profile,MCII_DESKTOP_TEST_URL:testUrl},
    timeout:20000
  });
  let desktop=await launch();
  cleanup.push(()=>desktop.close());
  const page=await desktop.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>t.diagnostic(error.stack));
  page.locator('#message').evaluate(node=>{
    new MutationObserver(()=>{ if (node.textContent) console.log(node.textContent); }).observe(node,{childList:true});
  }).catch(()=>{});
  page.on('console',line=>{ if (line.type()==='log') t.diagnostic(line.text()); });
  const show=async selector=>page.locator(selector).waitFor({state:'visible'});
  const waitText=async(selector,value)=>page.getByText(value,{exact:true}).and(page.locator(selector)).waitFor();
  async function authenticate(name,password='test-password-123') {
    await page.locator('#login [name=username]').fill(name);
    await page.locator('#login [name=password]').fill(password);
    await page.locator('#auth-submit').click();
    await waitText('#account',name);
  }
  async function publish(title,nodes) {
    await page.locator('#publish-form [name=title]').fill(title);
    await page.locator('#publish-form [name=kind]').selectOption('list');
    await page.locator('#publish-form [name=body]').fill(JSON.stringify(nodes));
    await page.locator('#prepare').click();
    await page.locator('#self-test').click();
    await page.locator('#publish-button').click();
    await waitText('#message','来源已发布');
  }

  await show('#login');
  const theme=page.getByRole('button',{name:'外观模式'});
  async function selectTheme(name) {
    await theme.click();
    await page.getByRole('button',{name,exact:true}).click();
    await page.waitForFunction(()=>!document.getElementById('theme-toggle').disabled);
  }
  const background=async value=>page.waitForFunction(expected=>getComputedStyle(document.documentElement).backgroundColor===expected,value);
  const light='rgb(243, 245, 249)', dark='rgb(16, 19, 25)';
  const previews=process.env.MCII_UI_PREVIEWS;
  if (previews) await mkdir(previews,{recursive:true});
  const capture=async name=>{ if (previews) await page.screenshot({path:join(previews,name+'.png'),animations:'disabled'}); };
  await selectTheme('跟随系统');
  assert.equal(await desktop.evaluate(({nativeTheme})=>nativeTheme.themeSource),'system');
  await page.emulateMedia({colorScheme:'dark'});
  await background(dark);
  await page.emulateMedia({colorScheme:'light'});
  await background(light);
  await page.emulateMedia({colorScheme:null});
  await selectTheme('浅色');
  await background(light);
  await capture('login');
  await page.getByRole('button',{name:'最大化',exact:true}).click();
  await page.getByRole('button',{name:'还原窗口',exact:true}).click();
  await page.getByRole('button',{name:'最大化',exact:true}).waitFor();
  assert.equal(await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMaximized()),false);
  await page.getByRole('button',{name:'最小化',exact:true}).click();
  assert.equal(await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()),true);
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].restore());

  await page.locator('#switch-auth').click();
  await authenticate('e2e_provider');
  await page.locator('[data-tab=publish]').click();
  await publish('第一份来源',[successful,failing]);
  assert.ok(probes>=1);
  await publish('第二份来源',[successful]);
  await page.locator('#logout').click();

  await show('#login');
  await page.locator('#switch-auth').click();
  await authenticate('e2e_subscriber');
  await page.getByRole('button',{name:'第一份来源',exact:true}).click();
  await show('#details');
  await page.getByRole('button',{name:'测试节点 本地可用节点',exact:true}).click();
  await page.getByText(/已匿名回报/).waitFor();
  await page.getByText('中国大陆 · 1 位 · 1 / 1 通过',{exact:true}).waitFor();
  await page.locator('#details-back').click();
  await page.getByRole('checkbox',{name:'选择 第一份来源'}).check();
  await page.getByRole('checkbox',{name:'选择 第二份来源'}).check();
  await capture('discovery-light');
  await selectTheme('深色');
  await background(dark);
  assert.equal(await desktop.evaluate(({nativeTheme})=>nativeTheme.themeSource),'dark');
  await page.waitForFunction(()=>getComputedStyle(document.getElementById('import')).backgroundColor==='rgb(164, 156, 250)');
  await page.mouse.move(206,53);
  await capture('discovery-dark');
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(760,570));
  await page.waitForFunction(()=>window.innerWidth===760);
  assert.equal(await page.locator('.workspace').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1260,850));
  await page.waitForFunction(()=>window.innerWidth===1260);
  await page.locator('#import').click();
  await waitText('#workspace-count','保留 2 / 2 个节点');
  await page.locator('#test-composition').click();
  await waitText('#message','已测 2 个，通过 1 个，回报 2 份');
  await page.locator('#remove-failed').click();
  await waitText('#workspace-count','保留 1 / 2 个节点');
  assert.ok(probes>=3);

  const exported=join(profile,'export.yaml');
  await desktop.evaluate(({dialog},file)=>{
    dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
  },exported);
  await page.locator('#export').click();
  await waitText('#message','已导出 Mihomo 配置');
  assert.equal(parse(await readFile(exported,'utf8')).proxies[0].name,successful.name);

  await page.locator('#save-form [name=title]').fill('桌面组合');
  await page.locator('#save-form [type=submit]').click();
  await waitText('#message','订阅已保存，链接已复制');
  const link=await desktop.evaluate(({clipboard})=>clipboard.readText());
  const saved=await fetch(link);
  assert.equal(saved.status,200);
  assert.equal(parse(await saved.text()).proxies.length,1);
  await page.getByRole('button',{name:'用工作台更新'}).click();
  await page.locator('#save-form [name=title]').fill('重新保存组合');
  await page.locator('#save-form [type=submit]').click();
  await waitText('#message','订阅已保存，链接已复制');
  assert.equal(await desktop.evaluate(({clipboard})=>clipboard.readText()),link);

  await page.locator('#logout').click();
  await show('#login');
  await authenticate('e2e_subscriber');
  const closed=desktop.waitForEvent('close');
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await closed;
  desktop=await launch();
  const restarted=await desktop.firstWindow();
  await restarted.locator('html[data-theme=dark]').waitFor();
  assert.equal(await restarted.locator('#theme-toggle').getAttribute('title'),'深色');
  assert.equal(await desktop.evaluate(({nativeTheme})=>nativeTheme.themeSource),'dark');
});
