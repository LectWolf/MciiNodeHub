import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { parse } from 'yaml';
import { startServer } from '../src/server.js';
import { openPort, startLocalStack } from './local-stack.js';

async function waitForCdp(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(endpoint);
      if (res.ok) return `http://127.0.0.1:${port}`;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for WebView2 CDP on port ${port}`);
}

test('Tauri desktop exercises discovery, publishing, subscription editing, proxy groups, settings and close behavior', { timeout: 250000 }, async t => {
  const cleanup = [];
  t.after(async () => {
    for (const run of cleanup.toReversed()) {
      try { await run(); } catch (error) { t.diagnostic(error.message); }
    }
  });

  const binPath = process.env.MCII_E2E_DESKTOP_EXE || resolve('src-tauri', 'target', 'debug', 'mcii-desktop.exe');
  const profile = await mkdtemp(join(tmpdir(), 'mcii-desktop-e2e-'));
  cleanup.push(() => rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }));
  const core = resolve(process.env.MCII_E2E_MIHOMO || '.local/test-profile/mihomo');
  await cp(core, join(profile, 'mihomo'), { recursive: true });

  const stack = await startLocalStack();
  cleanup.push(() => stack.close());
  const app = await startServer({ ...stack, host: '127.0.0.1', port: 0, testCountry: 'CN', enableScheduler: false });
  cleanup.push(() => app.close());

  let probes = 0;
  let verifySecondSample = false;
  let sample = 0;
  let holdProbe=false;
  let pendingProbe=null;
  const fixture = createServer((req, res) => {
    assert.equal(req.url, '/probe');
    if (holdProbe) { pendingProbe?.(); return; }
    if (verifySecondSample && ++sample === 1) {
      setTimeout(() => res.writeHead(503).end(), 650);
      return;
    }
    res.writeHead(204).end();
  });
  const proxy = createServer();
  proxy.on('connect', (req, socket, head) => {
    const expected = '127.0.0.1:' + fixture.address().port;
    if (req.url !== expected) return socket.destroy();
    probes++;
    const upstream = connect(fixture.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  const rejectServer = createNetServer(socket => socket.destroy());
  for (const server of [fixture, proxy, rejectServer]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanup.push(() => new Promise(resolve => server.close(resolve)));
  }

  const successful = { name: '本地可用节点', type: 'http', server: '127.0.0.1', port: proxy.address().port };
  const extraSuccess = { name: '增量新增可用节点', type: 'http', server: '127.0.0.1', port: proxy.address().port, username: 'inc', password: 'pw' };
  const failing = { name: '本地失败节点', type: 'http', server: '127.0.0.1', port: rejectServer.address().port };
  const filteredAd = { name: '剩余流量 100GB', type: 'http', server: '127.0.0.1', port: proxy.address().port };
  const testUrl = 'http://127.0.0.1:' + fixture.address().port + '/probe';

  // Local mock server-driven release & multi-channel probe server for client auto-updater E2E test
  const mockExePayload = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(4096, 0x41)]);
  const mockExeHash = createHash('sha256').update(mockExePayload).digest('hex');
  const updateServer = createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const base = `http://127.0.0.1:${updateServer.address().port}`;
    if (reqUrl.pathname === '/api/client/release') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version: '9.9.9',
        releaseName: 'MCII 节点共享 v9.9.9',
        notes: `优化服务端驱动多通道更新与 10 秒超时自动择优。\nSHA256: ${mockExeHash}`,
        publishedAt: '2026-12-18T12:00:00Z',
        distributionMode: 'server',
        downloadLimitKbps: 0,
        fileName: 'MCII-windows-x64.exe',
        sha256: mockExeHash,
        size: mockExePayload.length,
        sources: [
          { id: 'ghfast', name: 'GHFast 镜像', domain: 'ghfast.top', url: `${base}/mirror/ghfast/MCII-windows-x64.exe`, kind: 'mirror', speedLimitKbps: 0 },
          { id: 'site', name: '本站服务端', domain: '127.0.0.1', url: `${base}/mirror/site/MCII-windows-x64.exe`, kind: 'server', speedLimitKbps: 0 }
        ],
        windows: {
          url: `${base}/mirror/ghfast/MCII-windows-x64.exe`,
          fileName: 'MCII-windows-x64.exe',
          sha256: mockExeHash,
          size: mockExePayload.length,
          available: true
        }
      }));
      return;
    }
    const dlMatch = reqUrl.pathname.match(/^\/mirror\/([^/]+)\/MCII-windows-x64\.exe$/);
    if (dlMatch) {
      const id = dlMatch[1];
      const delay = id === 'ghfast' ? 2 : 60;
      setTimeout(() => {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(mockExePayload.length)
        });
        if (req.method === 'HEAD') res.end();
        else res.end(mockExePayload);
      }, delay);
      return;
    }
    res.writeHead(404).end();
  });
  updateServer.listen(0, '127.0.0.1');
  await once(updateServer, 'listening');
  cleanup.push(() => new Promise(resolve => updateServer.close(resolve)));
  const updateBaseUrl = `http://127.0.0.1:${updateServer.address().port}`;

  let activeChild = null;
  let activeBrowser = null;
  const launchDesktop = async () => {
    const cdpPort = await openPort();
    const child = spawn(binPath, [], {
      env: {
        ...process.env,
        MCII_API_URL: app.url,
        MCII_DESKTOP_TEST_PROFILE: profile,
        MCII_DESKTOP_TEST_URL: testUrl,
        MCII_UPDATE_TEST_BASE_URL: updateBaseUrl,
        MCII_DESKTOP_TEST_MOCK_SYSPROXY: '1',
        WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview2'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort}`
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChild = child;
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk.toString(); });
    const exited = once(child, 'exit').then(([code]) => { throw new Error('Tauri exited before WebView2 (' + code + ') ' + errors); });
    const cdpUrl = await Promise.race([waitForCdp(cdpPort), exited]);
    const browser = await chromium.connectOverCDP(cdpUrl);
    activeBrowser = browser;
    const pages = browser.contexts().flatMap(c => c.pages());
    const page = pages[0] || await browser.contexts()[0].waitForEvent('page');
    await page.waitForLoadState('domcontentloaded');
    page.setDefaultTimeout(15000);
    return { child, browser, page };
  };

  cleanup.push(async () => {
    await activeBrowser?.close().catch(() => {});
    if (activeChild && activeChild.exitCode === null) activeChild.kill();
  });

  let { child, browser, page } = await launchDesktop();
  const show = async selector => page.locator(selector).waitFor({ state: 'visible' });
  const waitText = async (selector, value) => page.getByText(value, { exact: true }).and(page.locator(selector)).waitFor();

  async function authenticate(name, password = 'test-password-123') {
    await page.locator('#login [name=username]').fill(name);
    await page.locator('#login [name=password]').fill(password);
    await page.locator('#auth-submit').click();
    await waitText('#account', name);
  }

  const toHttpLink = node => {
    const auth = node.username || node.password ? `${encodeURIComponent(node.username || '')}:${encodeURIComponent(node.password || '')}@` : '';
    return `http://${auth}${node.server}:${node.port}#${encodeURIComponent(node.name)}`;
  };

  async function publish(title, nodes, { maxUsers = null } = {}) {
    await page.locator('#open-publish-modal').click();
    await page.locator('#publish-modal').waitFor({ state: 'visible' });
    await page.locator('#publish-form [name=title]').fill(title);
    await page.locator('#publish-modal [data-kind-tab="list"]').click();
    await page.locator('#publish-form [name=body]').fill(nodes.map(toHttpLink).join('\n'));
    if (maxUsers !== null) {
      await page.locator('#publish-advanced-toggle').click();
      await page.locator('#publish-limit-enabled').click({ force: true });
      await page.locator('#publish-max-users').fill(String(maxUsers));
    }
    await page.locator('#publish-next-btn').click();
    await page.locator('#publish-preview-list .preview-node-card').first().waitFor({ state: 'visible' });
    await page.locator('#publish-next-btn').click();
    await page.getByRole('button', { name: '确认发布', exact: true }).waitFor({ state: 'visible' });
    await page.locator('#publish-next-btn').click();
    await waitText('.toast-text', '来源已发布');
    await page.locator('#publish-modal').waitFor({ state: 'hidden' });
  }

  await show('#login');
  const themeBtn = page.getByRole('button', { name: '外观模式' });
  async function selectTheme(name) {
    await themeBtn.click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await page.waitForFunction(() => !document.getElementById('theme-toggle').disabled);
  }
  const background = async value => page.waitForFunction(
    expected => getComputedStyle(document.documentElement).backgroundColor === expected,
    value
  );
  const light = 'rgb(247, 247, 248)';
  const dark = 'rgb(9, 9, 11)';

  const previews = process.env.MCII_UI_PREVIEWS ? resolve(process.env.MCII_UI_PREVIEWS) : null;
  if (previews) await mkdir(previews, { recursive: true });
  const capture = async name => {
    if (previews) await page.screenshot({ path: join(previews, `${name}.png`), animations: 'disabled' });
  };

  await selectTheme('浅色');
  await background(light);
  await capture('desktop-login-light');

  // Verify invalid login surfaces a clear visible error message
  await page.locator('#login-form [name=username]').fill('non_existent_user_check');
  await page.locator('#login-form [name=password]').fill('wrong-password-123');
  await page.locator('#auth-submit').click();
  await page.locator('#login-error').waitFor({ state: 'visible' });
  assert.ok((await page.locator('#login-error').textContent()).trim().length > 0);
  await page.locator('#login-form [name=username]').fill('');
  await page.locator('#login-form [name=password]').fill('');

  await page.locator('#switch-auth').click();
  await authenticate('e2e_provider');
  // First-time onboarding tour opens automatically, aligns spotlight symmetrically, and cleans local demo data on exit
  await page.locator('#tour-layer').waitFor({ state: 'visible' });
  for (let i = 0; i < 5; i++) {
    await page.locator('#tour-next').click();
  }
  await page.waitForTimeout(260);
  const step6Metrics = await page.evaluate(() => {
    const btn = document.getElementById('open-publish-modal')?.getBoundingClientRect();
    const spot = document.getElementById('tour-spotlight')?.getBoundingClientRect();
    return { btn, spot };
  });
  assert.ok(step6Metrics.btn && step6Metrics.spot);
  const topGap = step6Metrics.btn.top - step6Metrics.spot.top;
  const bottomGap = step6Metrics.spot.bottom - step6Metrics.btn.bottom;
  assert.ok(topGap >= 3 && topGap <= 10, `Expected topGap 3..10, got ${topGap}`);
  assert.ok(bottomGap >= 3 && bottomGap <= 10, `Expected bottomGap 3..10, got ${bottomGap}`);
  assert.ok(Math.abs(topGap - bottomGap) <= 3, `Asymmetric spotlight cutout: topGap=${topGap}, bottomGap=${bottomGap}`);
  await capture('desktop-tour-step6-light');
  await page.locator('#tour-next').click();
  await page.locator('[data-tour-demo="1"]').waitFor({ state: 'visible' });
  await capture('desktop-tour-light');
  await page.locator('#tour-next').click();
  await page.locator('#tour-layer').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-tour-demo="1"]').count(), 0);
  // Verify compose has NO lingering tour demo source after exiting tour
  await page.locator('[data-tab="compose"]').click();
  await show('#compose');
  assert.doesNotMatch(await page.locator('#compose').textContent(), /教程示例来源|我的首个测试订阅/);
  await page.locator('[data-tab="discover"]').click();
  await show('#discover');
  assert.equal(await page.locator('#more').count(), 0);
  assert.equal(await page.locator('#discover-pagination').count(), 1);
  assert.equal(await page.locator('#subscriptions-list .subscription-config').count(), 0);
  await page.locator('[data-tab=publish]').click();

  // Missing Mihomo shows actionable toast & install modal
  const executable = join(profile, 'mihomo', 'mihomo.exe');
  const parkedCore = executable + '.held';
  await rename(executable, parkedCore);
  try {
    await page.locator('#open-publish-modal').click();
    await page.locator('#publish-modal').waitFor({ state: 'visible' });
    await page.locator('#publish-form [name=title]').fill('测试提示');
    await page.locator('#publish-advanced-toggle').click();
    await page.locator('#publish-keywords-input').fill('测试标签');
    await page.locator('#publish-keywords-input').press('Enter');
    await page.getByRole('button',{name:'移除 测试标签'}).waitFor();
    await capture('desktop-keyword-tags-light');
    await page.getByRole('button',{name:'移除 测试标签'}).click();
    assert.equal(await page.locator('#publish-form textarea').first().evaluate(node=>getComputedStyle(node).resize),'none');
    const titlePoint=await page.locator('.titlebar-brand').evaluate(node=>{
      const rect=node.getBoundingClientRect();
      return document.elementFromPoint(rect.left+2,rect.top+12)?.closest('.titlebar')!==null;
    });
    assert.equal(titlePoint,true);
    await page.locator('#publish-modal [data-kind-tab="list"]').click();
    await page.locator('#publish-form [name=body]').fill([successful, filteredAd].map(toHttpLink).join('\n'));
    await page.locator('#publish-next-btn').click();
    await page.locator('#publish-preview-list .preview-node-card').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('#draft-summary').textContent(), /关键词过滤 1 条/);
    await page.locator('#publish-next-btn').click();
    await page.locator('.toast-action', { hasText: '安装' }).waitFor({ state: 'visible' });
    await page.locator('.toast-action', { hasText: '安装' }).click();
    await page.locator('#engine-modal').waitFor({ state: 'visible' });
    await page.locator('.mirror-card').first().waitFor({ state: 'visible' });
    await capture('desktop-install-modal-light');
    await page.locator('#engine-modal-close').click();
    await page.locator('#publish-modal-close').click();
  } finally {
    await rename(parkedCore, executable);
  }

  // Second-sample delay check
  const previewProbe = await page.evaluate(config => window.mcii.preview({ kind: 'list', body: JSON.stringify([config]) }), successful);
  verifySecondSample = true;
  const result = await page.evaluate(nodes => window.mcii.test(nodes, 'publish', false), previewProbe.nodes);
  verifySecondSample = false;
  assert.equal(sample, 2);
  assert.equal(result[0].outcome, 'pass');
  assert.ok(result[0].delay < 600);

  await publish('第一份来源', [successful, failing, filteredAd], { maxUsers: 10 });
  assert.ok(probes >= 1);
  await publish('第二份来源', [successful]);
  await publish('待删除来源', [successful]);

  // 2-step delete confirmation on mine-card
  const tempCard = page.locator('.mine-card', { hasText: '待删除来源' });
  await tempCard.locator('.mine-delete-btn').click();
  await tempCard.locator('.mine-delete-btn.is-confirming', { hasText: '确认删除' }).waitFor({ state: 'visible' });
  await tempCard.locator('.mine-delete-btn.is-confirming').click();
  await waitText('.toast-text', '来源已永久删除');
  assert.equal(await page.locator('.mine-card', { hasText: '待删除来源' }).count(), 0);

  // Unpublish & republish toggle switch on mine-card
  const secondCard = page.locator('.mine-card', { hasText: '第二份来源' });
  await secondCard.locator('.mine-switch-btn').click();
  await waitText('.toast-text', '来源已下架并保留记录');
  assert.equal(await secondCard.locator('.mine-switch-btn').getAttribute('aria-checked'), 'false');
  await secondCard.locator('.mine-switch-btn').click();
  await waitText('.toast-text', '来源已重新上架');
  assert.equal(await secondCard.locator('.mine-switch-btn').getAttribute('aria-checked'), 'true');
  await capture('desktop-publish-light');

  // Edit published source: 1) metadata-only save via single button, 2) retest button check -> back, 3) incremental test adding 1 node
  await secondCard.getByRole('button', { name: '编辑' }).click();
  await page.locator('#publish-modal').waitFor({ state: 'visible' });
  await page.locator('#publish-form [name=title]').fill('第二份来源-改名');
  assert.equal(await page.locator('#publish-next-btn').textContent(), '保存修改');
  assert.equal(await page.locator('#publish-retest-btn').isVisible(), true);
  await page.locator('#publish-next-btn').click();
  await waitText('.toast-text', '来源信息已更新');

  await page.locator('.mine-card', { hasText: '第二份来源-改名' }).getByRole('button', { name: '编辑' }).click();
  await page.locator('#publish-modal').waitFor({ state: 'visible' });
  // Edit prefill must be share links (not raw JSON)
  const prefilled = await page.locator('#publish-form [name=body]').inputValue();
  assert.match(prefilled, /^http:\/\//);
  // Retest button triggers full preview step 2 -> back to step 1
  await page.locator('#publish-retest-btn').click();
  await page.locator('#publish-preview-list .preview-node-card').first().waitFor({ state: 'visible' });
  assert.match(await page.locator('#publish-next-btn').textContent(), /全量复测/);
  await page.locator('#publish-prev-btn').click();
  await page.locator('#publish-form [name=body]').fill([successful, extraSuccess].map(toHttpLink).join('\n'));
  await page.locator('#publish-next-btn').click();
  await page.locator('#publish-preview-list .preview-node-card').nth(1).waitFor({ state: 'visible' });
  assert.match(await page.locator('#draft-summary').textContent(), /沿用 1 个，待增测 1 个/);
  assert.match(await page.locator('#publish-next-btn').textContent(), /增量实测 \(1\)/);
  await page.locator('#publish-next-btn').click();
  await page.getByRole('button', { name: '保存并发布', exact: true }).waitFor({ state: 'visible' });
  await page.locator('#publish-next-btn').click();
  await waitText('.toast-text', '来源已更新并发布');

  // 2-step in-place logout confirmation
  await page.locator('#account-card-btn').click();
  await page.locator('#logout').click();
  await page.locator('#logout.is-confirming', { hasText: '确认退出' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#shell').isVisible(), true);
  await page.locator('#logout').click();

  // Subscriber flow
  await show('#login');
  await page.locator('#switch-auth').click();
  await authenticate('e2e_subscriber');
  await page.locator('#tour-layer').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('#tour-layer').waitFor({ state: 'hidden' });
  // Startup auto-check detects mock v9.9.9 and shows update push notification + sidebar dot
  await page.locator('.toast-text', { hasText: '发现新版本 v9.9.9' }).waitFor({ state: 'visible' });
  await page.locator('.toast-action', { hasText: '立即更新' }).waitFor({ state: 'visible' });
  await page.locator('#account-update-dot').waitFor({ state: 'visible' });

  // Verify Discover card checkbox is inline left of title, avatar is left of provider username & no test region shown
  await page.locator('.card').first().waitFor({ state: 'visible' });
  assert.doesNotMatch(await page.locator('#cards').textContent(), /测试地区/);
  assert.equal(await page.locator('#cards .card-provider-line .avatar.avatar-xs').count() > 0, true);
  assert.equal(await page.locator('#cards .card-title-row .catalog-check + .card-title').count() > 0, true);
  const checkBox = await page.locator('#cards .card-title-row .catalog-check').first().boundingBox();
  const titleBox = await page.locator('#cards .card-title-row .card-title').first().boundingBox();
  assert.ok(checkBox && titleBox && titleBox.x >= checkBox.x + checkBox.width);
  const cardBox=await page.locator('.card').first().boundingBox();
  assert.ok(cardBox);
  const workBox=await page.locator('#workspace').boundingBox();
  const corners=[(cardBox.x+workBox.x)/2,cardBox.y+6,cardBox.x+cardBox.width-2,cardBox.y+cardBox.height-2];
  async function frameSelect() {
    await page.mouse.move(corners[0],corners[1]);
    await page.mouse.down();
    await page.mouse.move(corners[2],corners[3],{steps:6});
    await page.mouse.up();
  }
  await frameSelect();
  await page.locator('#discover-batch').waitFor({state:'visible'});
  await capture('desktop-batch-selection-light');
  assert.equal(await page.locator('#cards .catalog-check[aria-checked=true]').count(),1);
  await frameSelect();
  await page.locator('#discover-batch').waitFor({state:'hidden'});
  await page.mouse.move(corners[0],corners[3]+2);
  await page.mouse.down();
  await page.mouse.move(corners[2],corners[3]-16,{steps:5});
  await page.mouse.up();
  assert.equal(await page.locator('#cards .catalog-check[aria-checked=true]').count(),1);
  await page.locator('#batch-clear').click();
  await page.keyboard.press('F5');
  await page.locator('#cards .card').first().waitFor({state:'visible'});
  await page.locator('.card').first().click({button:'right'});
  await page.locator('#context-menu').waitFor({state:'visible'});
  await page.keyboard.press('Escape');

  // Verify simplified Account Menu & Settings modal
  assert.equal(await page.locator('#compose-back').count(), 0);
  await page.locator('#account-card-btn').click();
  assert.equal(await page.locator('#account-avatar-edit').count(), 0);
  assert.match((await page.locator('#account-settings').textContent()).trim(), /系统设置/);
  assert.equal((await page.locator('#account-theme-text').textContent()).trim(), '切换外观');
  await capture('desktop-account-menu-light');
  await page.locator('#account-settings').click();
  await page.locator('#settings-modal').waitFor({ state: 'visible' });
  assert.equal((await page.locator('#settings-modal-title').textContent()).trim(), '设置');
  assert.equal(await page.locator('#settings-telemetry,#settings-logout-btn,#settings-account-meta,#settings-cancel-btn').count(), 0);
  await page.locator('#settings-nav [data-settings-tab="profile"]').click();
  await page.locator('#settings-display-name').fill('e2e_sub_updated');
  await page.locator('#settings-email').fill('e2e-sub@mcii.test');
  await page.locator('#settings-profile-save').click();
  await waitText('.toast-text', '个人资料已保存');
  assert.equal((await page.locator('#account').textContent()).trim(), 'e2e_sub_updated');
  await page.locator('#settings-nav [data-settings-tab="account"]').click();
  await page.locator('#oauth-link').getByText('GitHub').waitFor({ state: 'visible' });
  await page.locator('#oauth-link').getByText('LINUX DO').waitFor({ state: 'visible' });
  await page.locator('#settings-nav [data-settings-tab="proxy"]').click();
  await page.locator('#concurrency-plus').click();
  assert.equal(await page.locator('#settings-concurrency').inputValue(),'33');
  await page.locator('#settings-concurrency-presets [data-concurrency="32"]').click();
  await capture('desktop-settings-light');
  await page.locator('#settings-nav [data-settings-tab="update"]').click();
  const pkgVersion = JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version;
  await waitText('#update-current-version', `v${pkgVersion}`);
  await page.getByText('服务端分发通道', { exact: true }).waitFor({ state: 'visible' });
  await page.locator('#update-mirror-list [data-update-mirror="site"]').getByText('推荐 · 最快').waitFor({ state: 'visible' });
  await page.locator('#update-release-box').getByText(/v9\.9\.9/).first().waitFor({ state: 'visible' });
  await capture('desktop-settings-update-light');
  await page.locator('#update-install-btn').click();
  await page.locator('.toast-text', { hasText: '校验就绪' }).waitFor({ state: 'visible' });
  assert.equal(existsSync(join(profile, 'updates', 'mcii-desktop-update.exe')), true);
  await page.locator('#settings-nav [data-settings-tab="proxy"]').click();
  await page.locator('#settings-save-btn').click();
  await waitText('.toast-text', '客户端设置已保存');
  assert.match(await page.locator('#account-concurrency-hint').textContent(), /并发 32/);

  // Details page: synced country picker + concurrent single-node test + async report -> refreshed stats card
  await app.db.query(`UPDATE sources SET exit_regions=jsonb_build_object(fingerprints[1],
    jsonb_build_object('country','US','method','desktop-egress','quality',jsonb_build_object('network','business','qualityScore',90)))
    WHERE title='第一份来源'`);
  await page.locator('.card', { hasText: '第一份来源' }).click();
  await show('#details');
  assert.equal(await page.locator('#details-pagination').isVisible(),false);
  await page.locator('#details .node-card').first().waitFor({ state: 'visible' });
  const firstFooter=page.locator('#details .node-card-foot').first();
  await firstFooter.getByText('商业',{exact:true}).waitFor();
  await firstFooter.getByText('质量 优',{exact:true}).waitFor();
  assert.doesNotMatch(await firstFooter.textContent(), /出口|IPQuery/);
  await page.locator('#details .node-card-foot').nth(1).getByText('质量 待评估',{exact:true}).waitFor();

  // Filter inside Details using synced Country Picker (US -> 1 node, then clear -> 2 nodes)
  await page.locator('#details-country-picker-btn').click();
  await page.locator('#details-country-picker-panel [data-country-code="US"]').click();
  await page.locator('#details-country-picker-done').click();
  await page.locator('#details-nodes .node-card').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#details-nodes .node-card').count(), 1);
  await page.locator('#details-country-picker-btn').click();
  await page.locator('#details-country-picker-clear').click();
  await page.locator('#details-country-picker-done').click();
  await page.waitForFunction(() => document.querySelectorAll('#details-nodes .node-card').length === 2);

  await page.getByRole('button', { name: '测试此节点：本地可用节点', exact: true }).click();
  await page.locator('#details-nodes .node-card').first().locator('.node-metric-value.state-pass', { hasText: /\d+ ms/ }).waitFor({ state: 'visible' });
  await page.locator('#details-pick-available-btn').click();
  await waitText('#details-picked-count', '已选 1 个');
  await page.locator('#details-batch').waitFor({ state: 'visible' });
  await page.locator('#details-select-available').waitFor({ state: 'visible' });
  await page.locator('#details-clear').click();
  await page.locator('#details-batch').waitFor({ state: 'hidden' });

  await page.locator('#details-stats-toggle').click();
  await page.locator('#details-overview .detail-stat-card').first().waitFor({ state: 'visible' });
  await page.getByText(/最近回报/).waitFor();
  await capture('desktop-details-light');

  await selectTheme('深色');
  await background(dark);
  await capture('desktop-details-dark');
  await selectTheme('浅色');
  await background(light);

  // Add selected nodes -> stays on Details page & shows actionable toast button
  assert.equal(await page.locator('#details-select-page, #details-select-pass, #details-clear-selected').count(),0);
  const workspace=page.locator('#workspace');
  const grid=page.locator('#details-nodes');
  const firstNode=grid.locator('.node-card').first();
  await grid.evaluate(node=>{
    node.style.gridTemplateColumns='1fr';
    for (const card of node.children) card.style.minHeight='700px';
    node.scrollIntoView({block:'start',behavior:'instant'});
  });
  const scrollBox=await workspace.boundingBox();
  const firstCard=await firstNode.boundingBox();
  const dragFrom={x:firstCard.x+2,y:Math.max(firstCard.y+24,scrollBox.y+110)};
  await page.mouse.move(dragFrom.x,dragFrom.y);
  await page.mouse.down();
  await page.mouse.move(dragFrom.x+75,dragFrom.y+32,{steps:4});
  await waitText('#details-picked-count','已选 1 个');
  await page.mouse.wheel(0,620);
  await page.mouse.move(dragFrom.x+75,scrollBox.y+scrollBox.height-30,{steps:5});
  await waitText('#details-picked-count','已选 2 个');
  await page.mouse.up();
  await page.locator('#details-clear').click();
  await page.locator('#details-batch').waitFor({state:'hidden'});
  await grid.evaluate(node=>{
    node.style.removeProperty('grid-template-columns');
    for (const card of node.children) card.style.removeProperty('min-height');
    document.getElementById('workspace').scrollTop=0;
  });
  const boxes=await page.locator('#details-nodes .node-card').evaluateAll(cards=>cards.map(card=>{
    const {left,top,right,bottom}=card.getBoundingClientRect();
    return {left,top,right,bottom};
  }));
  const x=Math.min(...boxes.map(box=>box.left))+1;
  const y=Math.min(...boxes.map(box=>box.top))+1;
  const right=Math.max(...boxes.map(box=>box.right))-1;
  const bottom=Math.max(...boxes.map(box=>box.bottom))-1;
  async function selectNodes() {
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(right,bottom,{steps:6});
    await page.mouse.up();
  }
  await selectNodes();
  await waitText('#details-picked-count','已选 2 个');
  await selectNodes();
  await page.locator('#details-batch').waitFor({state:'hidden'});
  await selectNodes();
  await waitText('#details-picked-count','已选 2 个');
  await page.locator('#details-invert').click();
  await page.locator('#details-batch').waitFor({state:'hidden'});
  await firstNode.getByRole('checkbox').click();
  await page.locator('#details-all').click();
  await waitText('#details-picked-count','已选 2 个');
  holdProbe=true;
  const probing=new Promise(resolve=>{pendingProbe=resolve;});
  await page.locator('#details-test').click();
  await Promise.race([probing,new Promise((_,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Expected the node test to reach the local probe')),8000);
    timer.unref();
  })]);
  await waitText('#details-test-progress','1 / 2');
  await page.locator('#details-test-cancel').click();
  await page.getByText('已取消测速 · 已完成 1 个',{exact:true}).waitFor();
  await page.locator('#details-test-cancel').waitFor({state:'hidden'});
  holdProbe=false;
  await waitText('#details-picked-count','已选 2 个');
  await page.locator('#details-import').click();
  await show('#details');
  await page.getByText(/已加入 2 个节点至组合工作台/).waitFor();
  await page.locator('.toast-action', { hasText: '查看工作台' }).click();
  await show('#compose');

  // Test Compose interactive hover card & test-composition latency visibility
  await page.locator('#test-composition').click();
  await waitText('.toast-text', '已测 2 个，可用 1 个');
  await page.locator('#remove-failed').click();
  await page.locator('.compose-source-card').first().hover();
  await page.locator('#source-hover-card').waitFor({ state: 'visible' });
  await page.locator('#source-hover-card').hover();
  assert.match(await page.locator('#source-hover-card').textContent(), /ms/);
  // Verify uniform height across save-bar title input, selects and buttons
  const saveHeights = await page.evaluate(() => {
    const titleH = document.querySelector('#save-form [name=title]').getBoundingClientRect().height;
    const selectH = document.querySelector('#save-form .custom-select-trigger').getBoundingClientRect().height;
    const submitH = document.querySelector('#save-form [type=submit]').getBoundingClientRect().height;
    return { titleH, selectH, submitH };
  });
  assert.ok(Math.abs(saveHeights.titleH - saveHeights.selectH) <= 2);
  assert.ok(Math.abs(saveHeights.titleH - saveHeights.submitH) <= 2);
  await capture('desktop-compose-light');

  // Switch Compose to "全部已选节点" compact 4-col view (clean protocol & no "未测" pill)
  await page.locator('[data-compose-view="nodes"]').click();
  await page.locator('#compose-nodes-view .node-card .node-compact-proto').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#compose-nodes-view .node-card .exit-badge').count() > 0, true);
  assert.equal(await page.locator('#compose-nodes-view .latency-pill').count(), 0);
  await capture('desktop-compose-nodes-light');
  await page.locator('[data-compose-view="sources"]').click();

  // Verify Policy Groups works OFFLINE before proxy is started (FlClash tiles, icon-only untested state, silent test, display menu)
  await page.locator('[data-tab="proxy-groups"]').click();
  await show('#proxy-groups');
  await page.locator('.proxy-group-card').filter({ hasText: 'MCII节点共享' }).first().waitFor({ state: 'visible' });
  const offlineGroupText = await page.locator('#proxy-groups-list').textContent();
  assert.doesNotMatch(offlineGroupText, /\b(Selector|URLTest|Fallback|LoadBalance)\b/);
  assert.match(offlineGroupText, /手动选择/);
  // Verify FlClash clean tiles have zero pill badges on protocol or latency
  assert.equal(await page.locator('.proxy-node-tile .proto-tag, .proxy-node-tile .latency-pill').count(), 0);
  // Click single-node delay test button directly on node tile (should update latency silently without toast)
  await page.locator('.proxy-node-tile .proxy-delay-btn').last().click();
  await page.locator('.proxy-node-tile .proxy-delay-btn', { hasText: /ms/ }).first().waitFor({ state: 'visible' });
  // Test FlClash Display Options menu (size compact -> medium)
  await page.locator('#proxy-prefs-btn').click();
  await page.locator('#proxy-prefs-menu').waitFor({ state: 'visible' });
  await page.locator('#proxy-prefs-menu [data-pref-key="size"][data-pref-val="compact"]').click();
  assert.equal(await page.locator('#proxy-groups-list').getAttribute('data-card-size'), 'compact');
  await page.locator('#proxy-prefs-menu [data-pref-key="size"][data-pref-val="medium"]').click();
  await capture('desktop-groups-menu-light');
  await page.locator('.proxy-group-card').first().locator('.proxy-head-pill [aria-label^="测速"]').click();
  await page.locator('#proxy-prefs-menu').waitFor({ state: 'hidden' });
  await page.locator('.proxy-group-card').first().locator('.proxy-head-pill [aria-label^="测速"]:not(.is-testing)').waitFor({ state: 'visible' });
  await page.locator('.proxy-group-card').first().locator('.proxy-node-tile', { hasText: '自动选择' }).locator('.proxy-delay-btn', { hasText: /ms/ }).waitFor({ state: 'visible' });
  await capture('desktop-groups-light');
  // Outbound mode selector must work even while proxy is stopped & header has subtitle
  await page.locator('[data-tab="proxy"]').click();
  await show('#proxy');
  await page.locator('#proxy > .page-head p').waitFor({ state: 'visible' });
  await page.locator('#proxy-mode-seg [data-proxy-mode="direct"]').click();
  await page.locator('#proxy-mode-seg [data-proxy-mode="direct"][aria-checked="true"]').waitFor({ state: 'visible' });
  await page.locator('#proxy-mode-seg [data-proxy-mode="rule"]').click();
  await page.locator('#proxy-mode-seg [data-proxy-mode="rule"][aria-checked="true"]').waitFor({ state: 'visible' });
  await page.locator('[data-tab="compose"]').click();
  await show('#compose');

  // Launch Mihomo Proxy directly from Compose -> Proxy Control tab
  const busyPort=createServer();
  await new Promise((resolve,reject)=>busyPort.once('error',reject).listen(0,'127.0.0.1',resolve));
  cleanup.push(()=>new Promise(resolve=>busyPort.close(resolve)));
  const preferredPort=busyPort.address().port;
  const preferences=await page.evaluate(()=>window.mcii.settings());
  await page.evaluate(input=>window.mcii.setSettings(input),{...preferences,mixedPort:preferredPort});
  await page.locator('#start-proxy-from-compose').click();
  await show('#proxy');
  await page.locator('#proxy-status-pill', { hasText: '运行中' }).waitFor();
  const proxyPort=await page.evaluate(async()=>(await window.mcii.proxyStatus()).mixedPort);
  assert.notEqual(proxyPort,preferredPort);
  await page.locator('#proxy-up-chart svg').waitFor();
  await page.locator('#proxy-down-chart svg').waitFor();
  // Verify traffic chart <svg> element is reused across stat updates instead of replaced (anti-lag)
  await page.evaluate(() => { window.__upSvg = document.querySelector('#proxy-up-chart svg'); });
  await page.waitForTimeout(1800);
  assert.equal(await page.evaluate(() => window.__upSvg === document.querySelector('#proxy-up-chart svg')), true);
  await page.locator('[data-proxy-mode="global"]').click();
  await page.locator('[data-proxy-mode="global"][aria-checked="true"]').waitFor();
  await page.locator('[data-proxy-mode="rule"]').click();
  await page.locator('#proxy-sys-toggle').click();
  await page.locator('#proxy-sys-toggle[aria-checked="false"]').waitFor();
  await page.locator('#proxy-sys-toggle').click();
  await page.locator('#proxy-sys-toggle[aria-checked="true"]').waitFor();

  // Trigger real-time anonymous telemetry report on eligible community source & verify TUN banner/error
  assert.equal(await page.evaluate(()=>window.mcii.proxyReportNow()),1);
  await selectTheme('深色');
  await background(dark);
  await capture('desktop-proxy-dark');
  await page.locator('#proxy-open-groups').click();
  await show('#proxy-groups');
  const group=page.locator('.proxy-group-card').filter({hasText:'MCII节点共享'}).first();
  await group.locator('.proxy-node-tile').first().waitFor();
  await page.locator('#proxy-group-search').fill('不存在的节点');
  await page.getByText('未找到匹配的策略组或节点').waitFor();
  await page.locator('#proxy-group-search').fill('');
  await capture('desktop-strategy-groups-dark');
  await page.locator('[data-tab=proxy]').click();

  await page.locator('#proxy-toggle-run').click();
  await waitText('#proxy-status-pill', '已暂停');
  assert.equal((await page.evaluate(()=>window.mcii.proxyStatus())).systemProxy,false);
  await page.locator('#proxy-toggle-run').click();
  await waitText('#proxy-status-pill', '运行中');
  await page.evaluate(()=>window.mcii.proxyStop());

  // Rules page: full-width recipe workbench, MCII节点共享 root group, Chinese country labels, structured rules tab
  await page.locator('[data-tab="rules"]').click();
  await page.locator('#rules-list .rule-list-item').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#rules-new-btn').count(), 0);
  await page.getByRole('button', { name: '复制为私人规则' }).click();
  await page.getByText('已复制为私人规则').waitFor();
  const rootCardText = await page.locator('.rule-group-card').first().textContent();
  assert.match(rootCardText, /日本/);
  const overflowGroupCard = await page.locator('.rule-group-card').first().evaluate(c => c.scrollWidth > c.clientWidth);
  assert.equal(overflowGroupCard, false);
  await capture('desktop-rules-dark');
  await page.getByRole('tab', { name: /分流规则/ }).click();
  await page.locator('.rule-builder-bar').waitFor({ state: 'visible' });
  await page.locator('.rule-item-row').first().waitFor({ state: 'visible' });
  await capture('desktop-rules-matcher-dark');
  await page.getByRole('tab', { name: /策略组配方/ }).click();

  // Discover dark & Image-4 Multi-select Country Picker screenshot
  await page.locator('[data-tab="discover"]').click();
  await capture('desktop-discovery-dark');
  await page.locator('#country-picker-btn').click();
  await page.locator('#country-picker-panel').waitFor({ state: 'visible' });
  await capture('desktop-country-picker-dark');
  await page.locator('#country-picker-done').click();
  await page.locator('#country-picker-panel').waitFor({ state: 'hidden' });
  await page.locator('#cards .card').first().waitFor({ state: 'visible' });
  await page.waitForTimeout(200);

  // Save subscription & verify YAML uses MCII节点共享, no "应用到代理" button, card click & in-place source viewer
  await page.locator('[data-tab="compose"]').click();
  await show('#compose');
  await page.locator('#save-form [name=title]').fill('桌面组合');
  await page.locator('#save-form [type=submit]').click();
  await waitText('.toast-text', '订阅已保存，链接已复制');
  assert.equal(await page.locator('.subscription-address').count(), 0);
  const link = (await page.locator('.subscription-config').first().getAttribute('data-sub-url') || '').trim();
  assert.ok(link.includes('/sub/'));
  const saved = await fetch(link);
  assert.equal(saved.status, 200);
  const parsedSub = parse(await saved.text());
  assert.ok(parsedSub['proxy-groups'].some(g => g.name === 'MCII节点共享'));
  assert.ok(parsedSub['proxy-groups'].some(g => g.name === '🇺🇸 美国组'));
  assert.equal(await page.getByRole('button', { name: '应用到代理' }).count(), 0);
  await page.locator('.subscription-config .subscription-config-head').first().click();
  await page.locator('.subscription-config.is-active').first().waitFor({ state: 'visible' });
  await capture('desktop-subscriptions-dark');
  // Open multi-option Export modal on subscription card
  await page.locator('.subscription-config').first().getByRole('button', { name: '导出', exact: true }).click();
  await page.locator('#export-modal').waitFor({ state: 'visible' });
  await page.locator('#export-clash-yaml').waitFor({ state: 'visible' });
  await page.locator('#export-v2ray-file').waitFor({ state: 'visible' });
  await page.locator('#export-v2ray-copy').waitFor({ state: 'visible' });
  await page.locator('#export-sub-url').waitFor({ state: 'visible' });
  await page.locator('#export-clash-import').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#export-qr-section').isHidden(), true, 'QR section must be hidden without public URL');
  assert.equal(await page.locator('#export-rotate-url').isHidden(), true);
  const exportNoScroll = await page.locator('.app-modal-export').evaluate(el => el.scrollWidth <= el.clientWidth + 1);
  assert.equal(exportNoScroll, true, 'Export modal must not overflow horizontally');
  await page.locator('#export-clash-import').hover();
  await page.locator('#app-tooltip.is-card').waitFor({ state: 'visible' });
  await capture('desktop-export-modal-dark');
  await page.locator('#export-modal-close').click();
  await page.locator('#export-modal').waitFor({ state: 'hidden' });
  // Also capture light theme export modal
  await page.locator('#theme-toggle').click();
  await page.locator('#theme-menu [data-theme-choice="light"]').click();
  await page.locator('.subscription-config').first().getByRole('button', { name: '导出', exact: true }).click();
  await page.locator('#export-modal').waitFor({ state: 'visible' });
  await page.locator('#export-clash-yaml').hover();
  await page.locator('#app-tooltip.is-card').waitFor({ state: 'visible' });
  await capture('desktop-export-modal-light');
  await page.locator('#theme-toggle').click();
  await page.locator('#theme-menu [data-theme-choice="dark"]').click();
  await page.locator('#export-v2ray-copy').click();
  await page.locator('.toast-text', { hasText: /条节点分享链接/ }).waitFor({ state: 'visible' });
  await page.locator('#export-modal').waitFor({ state: 'hidden' });
  await page.getByRole('button',{name:'查看来源与节点',exact:true}).click();
  await show('#subscriptions-detail');
  await page.locator('#sub-detail-nodes .node-card').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#sub-detail-nodes .latency-pill').count(), 0);
  assert.doesNotMatch(await page.locator('#sub-detail-nodes').textContent(), /未测/);
  assert.match(await page.locator('#sub-detail-nodes .node-card .compact-delay-btn').first().textContent(), /\d+ ms/);
  assert.match(await page.locator('#sub-detail-nodes').evaluate(el => getComputedStyle(el).gridTemplateColumns), /\S+\s+\S+\s+\S+\s+\S+/);
  await capture('desktop-subscriptions-detail-dark');
  await page.locator('#sub-detail-back').click();
  await show('#subscriptions-list-wrap');
  await page.getByRole('button',{name:'调整绑定规则',exact:true}).click();
  await page.locator('#save-profile + .custom-select-trigger[aria-expanded=true]').waitFor();
  await page.keyboard.press('Escape');

  // Narrow viewport zero horizontal overflow
  await page.setViewportSize({ width: 760, height: 570 });
  assert.equal(await page.locator('#workspace').evaluate(node => node.scrollWidth <= node.clientWidth), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  // Close & restart -> DPAPI session + dark theme + concurrency setting 32 persist
  const closed = once(child, 'exit');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByText('关闭 MCII',{exact:true}).waitFor();
  await page.locator('.close-prompt-remember').click();
  await page.getByRole('button',{name:'最小化到托盘',exact:true}).click();
  await page.waitForFunction(async()=>(await window.mcii.settings()).closeBehavior==='tray');
  assert.equal(child.exitCode,null);
  await page.evaluate(()=>window.mcii.windowAction('exit')).catch(()=>{});
  await closed;
  await browser.close().catch(() => {});

  ({ child, browser, page } = await launchDesktop());
  await page.locator('html[data-theme=dark]').waitFor();
  await waitText('#account', 'e2e_sub_updated');
  assert.match(await page.locator('#account-concurrency-hint').textContent(), /并发 32/);
  assert.equal((await page.evaluate(()=>window.mcii.settings())).closeBehavior,'tray');
});
