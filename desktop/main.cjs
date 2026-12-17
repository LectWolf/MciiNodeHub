const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, net, safeStorage } = require('electron');
const { createHash } = require('node:crypto');
const { readFile, rename, rm, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const origin=new URL(process.env.MCII_API_URL || 'http://127.0.0.1:8764');
if (!['https:','http:'].includes(origin.protocol) || origin.username || origin.password
    || (origin.protocol==='http:' && origin.hostname!=='127.0.0.1')) throw new Error('MCII API 必须使用 HTTPS 或本机地址');
const ui=join(__dirname,'..','ui','index.html');
const themeSources=new Set(['system','light','dark']);
let window,session,engine,modules;
let themeWrites=Promise.resolve();

const appearancePath=()=>join(app.getPath('userData'),'appearance.json');
const windowBackground=()=>nativeTheme.shouldUseDarkColors ? '#101319' : '#f3f5f9';

async function restoreAppearance() {
  try {
    const {theme}=JSON.parse(await readFile(appearancePath(),'utf8'));
    if (themeSources.has(theme)) nativeTheme.themeSource=theme;
  } catch { /* Use the system appearance for a new or unreadable profile. */ }
}

function setTheme(theme) {
  if (!themeSources.has(theme)) throw new Error('未知的外观模式');
  const pending=themeWrites.catch(()=>{}).then(async()=>{
    const file=appearancePath();
    await writeFile(file+'.tmp',JSON.stringify({theme}));
    await rename(file+'.tmp',file);
    nativeTheme.themeSource=theme;
    return theme;
  });
  themeWrites=pending;
  return pending;
}

function validateEvent(event) {
  if (!window || event.sender!==window.webContents || event.senderFrame!==event.sender.mainFrame
      || event.senderFrame.url!==pathToFileURL(ui).href) throw new Error('无效窗口');
}

function handler(name, callback) {
  ipcMain.handle(name,async(event,...args)=>{
    try { validateEvent(event); return {ok:true,result:await callback(...args)}; }
    catch(error) { return {ok:false,error:error instanceof Error ? error.message : '请求失败'}; }
  });
}

const sessionPath=()=>join(app.getPath('userData'),'session.enc');
async function restoreSession() {
  try { if (safeStorage.isEncryptionAvailable()) session=safeStorage.decryptString(await readFile(sessionPath())); } catch {}
}
async function saveSession(token) {
  session=token || null;
  if (!session) { await rm(sessionPath(),{force:true}); return; }
  if (safeStorage.isEncryptionAvailable()) await writeFile(sessionPath(),safeStorage.encryptString(session));
}

async function api(path,{method='GET',body,headers={}}={}) {
  if (!/^\/api\/[a-zA-Z0-9_/?=&%|:.\-]*$/.test(path)) throw new Error('无效请求');
  const response=await fetch(new URL(path,origin),{
    method,body:body===undefined ? undefined : JSON.stringify(body),redirect:'error',
    signal:AbortSignal.timeout(30000),
    headers:{...(session && {Authorization:`Bearer ${session}`}),...(body!==undefined && {'Content-Type':'application/json'}),...headers}
  });
  if (!response.ok && response.status!==304) {
    const data=await response.json().catch(()=>({}));
    throw new Error(data.error || `请求失败 (HTTP ${response.status})`);
  }
  return response;
}

const json=async(path,options)=>(await api(path,options)).json();
const post=(path,body)=>json(path,{method:'POST',body});
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function safeID(id) { if (!uuid.test(id)) throw new Error('标识无效'); return id; }

function setupHandlers() {
  handler('mcii:appearance-get',()=>nativeTheme.themeSource);
  handler('mcii:appearance-set',setTheme);
  handler('mcii:window-state',()=>window.isMaximized());
  handler('mcii:window-action',action=>{
    if (action==='minimize') window.minimize();
    else if (action==='toggle-maximize') {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action==='close') {
      setImmediate(()=>window?.close());
    } else throw new Error('未知的窗口操作');
  });
  handler('mcii:auth',async(mode,input)=>{
    if (!['register','login'].includes(mode)) throw new Error('无效登录类型');
    const {token,user}=await post(`/api/auth/${mode}`,input);
    await saveSession(token);
    return user;
  });
  handler('mcii:me',()=>session ? json('/api/me') : null);
  handler('mcii:logout',async()=>{ if (session) await api('/api/auth/logout',{method:'POST'}); await saveSession(null); });
  handler('mcii:details',(id,version,page)=>json(`/api/sources/${safeID(id)}/details?version=${Number(version)}&page=${Number(page)}`));
  handler('mcii:catalog',(mine,after)=>json('/api/catalog?'+new URLSearchParams({mine:mine?'1':'0',...(after && {after})})));
  handler('mcii:preview',async input=>{
    if (!session) throw new Error('请先登录');
    const [{normalizeNodes},{fetchUpstream,validatedUpstream}]=await modules;
    let upstream=null;
    if (input?.kind==='url') upstream=validatedUpstream(input.url).href;
    else if (input?.kind!=='list') throw new Error('请选择来源类型');
    const result=normalizeNodes(upstream ? await fetchUpstream(upstream) : input.body);
    const signature=createHash('sha256').update(JSON.stringify(result.nodes)).digest('hex');
    return {...result,draft:{signature,upstream}};
  });
  handler('mcii:ticket',(type,data)=>post('/api/test-ticket',type==='publish' ? {type,draft:data} : {type,sources:data}));
  handler('mcii:publish',(id,input)=>id ? json(`/api/sources/${safeID(id)}`,{method:'PUT',body:input}) : post('/api/sources',input));
  handler('mcii:unpublish',id=>api(`/api/sources/${safeID(id)}`,{method:'DELETE'}).then(()=>null));
  handler('mcii:pull',async(id,etag,refresh)=>{
    const path=`/api/sources/${safeID(id)}`;
    if (refresh) await post(path+'/refresh',{});
    const response=await api(path+'/nodes',{headers:etag ? {'If-None-Match':etag} : {}});
    return {etag:response.headers.get('etag'),version:Number(response.headers.get('x-source-version')),
      fetchedAt:response.headers.get('x-fetched-at'),nodes:response.status===304 ? null : await response.json()};
  });
  handler('mcii:report',(id,input)=>post(`/api/sources/${safeID(id)}/reports`,input));
  handler('mcii:subscriptions',()=>json('/api/subscriptions'));
  handler('mcii:save',(id,input)=>id ? json(`/api/subscriptions/${safeID(id)}`,{method:'PUT',body:input}) : post('/api/subscriptions',input));
  handler('mcii:delete-sub',id=>api(`/api/subscriptions/${safeID(id)}`,{method:'DELETE'}).then(()=>null));
  handler('mcii:engine-status',()=>engine.info());
  handler('mcii:engine-install',()=>engine.install());
  handler('mcii:test',async(nodes,mode)=>{
    if (!session) throw new Error('请先登录');
    if (!['publish','usage'].includes(mode) || !Array.isArray(nodes)) throw new Error('无效测试');
    const [{normalizeNodes}]=await modules;
    const normalized=normalizeNodes(JSON.stringify(nodes.map(n=>n.config)));
    if (normalized.nodes.length!==nodes.length || normalized.nodes.some((n,i)=>n.id!==nodes[i].id)) throw new Error('待测节点已变化');
    return engine.test(normalized.nodes,progress=>{
      if (window && !window.isDestroyed()) window.webContents.send('mcii:progress',{...progress,mode});
    });
  });
  handler('mcii:export',async(nodes)=>{
    if (!Array.isArray(nodes) || !nodes.length) throw new Error('请先选择节点');
    const [{exportYaml,normalizeNodes}]=await modules;
    const parsed=normalizeNodes(JSON.stringify(nodes.map(n=>n.config))).nodes;
    const target=await dialog.showSaveDialog(window,{defaultPath:'MCII-订阅.yaml',filters:[{name:'Mihomo YAML',extensions:['yaml']}]});
    if (target.canceled) return false;
    await writeFile(target.filePath,exportYaml(parsed.map(n=>n.config)));
    return true;
  });
  handler('mcii:copy',value=>{ if (typeof value!=='string' || value.length>4000) throw new Error('链接无效'); clipboard.writeText(value); });
}

app.setName('MCII 节点共享');
if (process.env.MCII_DESKTOP_TEST_PROFILE) app.setPath('userData',resolve(process.env.MCII_DESKTOP_TEST_PROFILE));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>window?.focus());
  app.whenReady().then(async()=>{
    await Promise.all([restoreSession(),restoreAppearance()]);
    const {createEngine}=await import('./engine.js');
    modules=Promise.all([import('../src/nodes.js'),import('../src/net.js')]);
    const localTestUrl=process.env.MCII_DESKTOP_TEST_PROFILE && process.env.MCII_DESKTOP_TEST_URL
      ? new URL(process.env.MCII_DESKTOP_TEST_URL) : null;
    if (localTestUrl && (origin.hostname!=='127.0.0.1' || localTestUrl.protocol!=='http:' || localTestUrl.hostname!=='127.0.0.1')) {
      throw new Error('测试地址必须使用本机回环网络');
    }
    engine=createEngine(join(app.getPath('userData'),'mihomo'),{ downloadFetch:net.fetch, testUrl:localTestUrl?.href });
    setupHandlers();
    window=new BrowserWindow({width:1260,height:850,minWidth:760,minHeight:570,
      frame:false,show:false,backgroundColor:windowBackground(),
      webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    window.webContents.on('will-navigate',e=>e.preventDefault());
    const emitWindowState=()=>window.webContents.send('mcii:window-state',window.isMaximized());
    window.on('maximize',emitWindowState);
    window.on('unmaximize',emitWindowState);
    nativeTheme.on('updated',()=>{ if (!window.isDestroyed()) window.setBackgroundColor(windowBackground()); });
    window.once('ready-to-show',()=>window.show());
    await window.loadFile(ui);
  }).catch(error=>{ dialog.showErrorBox('MCII 启动失败',error.message); app.quit(); });
}
app.on('before-quit',()=>engine?.stopAll());
app.on('window-all-closed',()=>app.quit());
