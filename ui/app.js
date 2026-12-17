'use strict';
const api=window.mcii;
const $=id=>document.getElementById(id);
const state={
  tab:'discover', user:null, register:false, cards:[], next:null, chosen:new Map(), loaded:new Map(),
  detail:null, excluded:new Set(), results:new Map(), draft:null, self:null, page:0, subscriptions:[], busy:false
};
const time=value=>value ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '—';
const outcome={pass:'通过',fail:'失败',timeout:'超时'};
const initial=value=>Array.from(value?.trim() || '?')[0].toUpperCase();

function showChromeError(error) {
  const bar=$('chrome-error');
  bar.textContent=error?.message || '';
  bar.hidden=!error;
}

function showWindowState(maximized) {
  const control=$('window-maximize');
  const label=maximized ? '还原窗口' : '最大化';
  control.dataset.maximized=String(maximized);
  control.setAttribute('aria-label',label);
  control.title=label;
}

const appearance=$('theme-toggle');
const themeMenu=$('theme-menu');
const themes={system:['◐','跟随系统'],light:['☀','浅色'],dark:['☾','深色']};

function showAppearance(theme) {
  document.documentElement.dataset.theme=theme;
  const [symbol,label]=themes[theme];
  $('theme-icon').textContent=symbol;
  appearance.title=label;
  for (const choice of themeMenu.querySelectorAll('[data-theme-choice]')) {
    choice.setAttribute('aria-pressed',String(choice.dataset.themeChoice===theme));
  }
}

function toggleThemeMenu(open,focus=false) {
  themeMenu.hidden=!open;
  appearance.setAttribute('aria-expanded',String(open));
  if (open) themeMenu.querySelector('[aria-pressed=true]')?.focus();
  else if (focus) appearance.focus();
}

appearance.disabled=true;
void api.appearance().then(showAppearance).catch(showChromeError).finally(()=>{ appearance.disabled=false; });
appearance.onclick=()=>toggleThemeMenu(themeMenu.hidden);
themeMenu.onclick=async event=>{
  const choice=event.target.closest('[data-theme-choice]');
  if (!choice) return;
  toggleThemeMenu(false,true);
  appearance.disabled=true;
  showChromeError();
  try { showAppearance(await api.setAppearance(choice.dataset.themeChoice)); }
  catch (error) { showChromeError(error); }
  finally { appearance.disabled=false; appearance.focus(); }
};
document.addEventListener('pointerdown',event=>{
  if (!$('theme-control').contains(event.target)) toggleThemeMenu(false);
});
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !themeMenu.hidden) toggleThemeMenu(false,true);
});
if (api.isWeb) {
  document.body.classList.add('web');
  document.querySelector('.window-controls').hidden=true;
  document.querySelector('[data-tab=publish]').hidden=true;
  $('web-test-hint').hidden=false;
  $('test-composition').textContent='请在桌面版测速';
} else {
  api.onWindowState(showWindowState);
  void api.windowState().then(showWindowState).catch(showChromeError);
  for (const [button,action] of [['window-minimize','minimize'],['window-maximize','toggle-maximize'],['window-close','close']]) {
    $(button).onclick=()=>{ showChromeError(); void api.windowAction(action).catch(showChromeError); };
  }
}
function element(tag,body,cls) {
  const node=document.createElement(tag);
  if (body!==null && body!==undefined) node.textContent=body;
  if (cls) node.className=cls;
  return node;
}
function button(label, action, disabled=false) {
  const node=element('button',label,'quiet');
  node.disabled=disabled;
  node.type='button';
  node.onclick=()=>perform(action);
  return node;
}
function message(value,bad=false) {
  const bar=$('message');
  bar.textContent=value;
  bar.hidden=!value;
  bar.classList.toggle('bad',bad);
}
async function perform(action) {
  if (state.busy) return;
  state.busy=true;
  message('');
  try { await action(); } catch(error) { message(error.message,true); }
  finally { state.busy=false; }
}

function resetWorkspace() {
  state.cards=[]; state.chosen.clear(); state.loaded.clear(); state.excluded.clear(); state.results.clear();
  state.detail=null; state.draft=null; state.self=null; state.page=0; state.subscriptions=[];
  $('publish-form').reset(); $('save-form').reset();
  $('engine-label').textContent='';
  $('draft-summary').textContent='';
  $('self-test').disabled=$('publish-button').disabled=true;
  for (const id of ['publish-progress','composition-progress']) $(id).hidden=true;
}
async function setUser(user) {
  state.user=user;
  resetWorkspace();
  $('login').hidden=Boolean(user);
  $('shell').hidden=!user;
  if (!user) { setAuthMode(false); return; }
  $('account').textContent=user.display_name;
  $('account-avatar').textContent=initial(user.display_name);
  await showTab('discover');
  await showEngine();
}
async function showEngine() {
  const info=await api.engineStatus();
  $('engine-label').textContent=api.isWeb ? '网页端 · 浏览和组合' : info.installed ? 'Mihomo '+info.version+' · 已安装' : 'Mihomo 尚未安装';
  $('install').hidden=api.isWeb || info.installed;
  $('engine-label').parentElement.dataset.ready=String(info.installed);
}
function showEmpty(parent,body) { parent.replaceChildren(element('p',body,'empty')); }
async function showTab(next) {
  if (state.tab!==next) document.querySelector('.workspace').scrollTop=0;
  state.tab=next;
  for (const view of document.querySelectorAll('.view')) view.hidden=view.id!==next;
  for (const item of document.querySelectorAll('[data-tab]')) {
    const active=item.dataset.tab===(next==='details' ? 'discover' : next);
    item.classList.toggle('active',active);
    if (active) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  if (next==='discover') await catalog();
  if (next==='publish') await mine();
  if (next==='compose') { drawWorkspace(); await subscriptions(); }
  if (next==='subscriptions') await subscriptions();
}

async function catalog(next=false) {
  const page=await api.catalog(false,next ? state.next : null);
  state.cards=next ? state.cards.concat(page.items) : page.items;
  state.next=page.next;
  drawCards();
}
function drawCards() {
  const target=$('cards');
  target.replaceChildren();
  if (!state.cards.length) showEmpty(target,'目录里还没有来源。已登录的用户可以发布本机测过的订阅。');
  for (const item of state.cards) {
    const card=element('article',null,'card');
    card.classList.toggle('chosen',state.chosen.has(item.id));
    const head=element('div',null,'card-head');
    const detail=element('div');
    const name=element('h3');
    const open=button(item.title,()=>openDetails(item));
    open.className='card-title';
    name.append(open);
    detail.append(name,element('p',item.provider));
    const avatar=element('span',initial(item.provider),'avatar');
    avatar.setAttribute('aria-hidden','true');
    const version=element('span','v'+item.version,'card-version');
    version.setAttribute('aria-label','来源版本 '+item.version);
    head.append(avatar,detail,version);
    const stats=element('div',null,'stats');
    for (const [value,label] of [
      [item.node_count,'全部节点'],
      [item.provider_version===item.version ? item.provider_passed+'/'+item.provider_total : '待验证','提供者自测'],
      [item.reporters ? item.passed+'/'+(item.passed+item.failed) : '暂无','用户实测']
    ]) {
      const box=element('div');
      box.append(element('b',value),element('span',label)); stats.append(box);
    }
    const selection=element('label');
    const check=document.createElement('input');
    check.type='checkbox'; check.checked=state.chosen.has(item.id);
    check.setAttribute('aria-label','选择 '+item.title);
    check.onchange=()=>{
      if (check.checked) state.chosen.set(item.id,item); else state.chosen.delete(item.id);
      card.classList.toggle('chosen',check.checked);
      drawBasket();
    };
    selection.append(check,element('span','加入组合'));
    const footer=element('div',null,'card-footer');
    const fetched=element('time','拉取 '+time(item.fetched_at),'muted');
    fetched.dateTime=item.fetched_at;
    footer.append(fetched,selection);
    const more=button('查看节点',()=>openDetails(item));
    more.className='card-open link';
    footer.append(more);
    card.append(head,stats,
      element('p',item.reporters ? '过去 7 天 · '+item.reporters+' 位使用者 · 中国大陆' : '暂无本版本的使用者回报','caption'),footer);
    target.append(card);
  }
  $('more').hidden=!state.next;
  drawBasket();
}
function drawBasket() {
  $('basket-count').textContent=state.loaded.size || '';
  $('import').disabled=!state.chosen.size;
  $('import').textContent=state.chosen.size ? '导入 '+state.chosen.size+' 份来源' : '导入到工作台';
}

const detailsPerPage=50;
const regionName=country=>country==='CN' ? '中国大陆' : country || '未知地区';

async function openDetails(item) {
  const old=state.detail?.source.id===item.id ? state.detail.source : state.loaded.get(item.id);
  const packet=await api.pull(item.id,old?.etag,false);
  const source={...item,...packet,nodes:packet.nodes ?? old?.nodes ?? [],pulledAt:new Date().toISOString()};
  const snapshot=await api.details(source.id,source.version,0);
  state.detail={source,page:0,snapshot};
  await showTab('details');
  drawDetails();
}

async function loadDetailsPage(page) {
  const {source}=state.detail;
  const snapshot=await api.details(source.id,source.version,page);
  Object.assign(state.detail,{page,snapshot});
  drawDetails();
}

function latency(test) {
  if (!test) return '未测';
  if (test.outcome==='pass' && Number.isFinite(test.delay)) return test.delay+' ms';
  return outcome[test.outcome];
}

function testSummary(title,headline) {
  const panel=element('article',null,'panel detail-summary');
  panel.append(element('h3',title),element('strong',headline));
  return panel;
}

function drawDetails() {
  const {source,page,snapshot}=state.detail;
  $('details-title').textContent=snapshot.title;
  $('details-subtitle').textContent=snapshot.provider+' · '+snapshot.node_count+' 个节点 · 更新于 '+time(snapshot.fetched_at);
  const providerCurrent=snapshot.provider_version===source.version;
  const provider=testSummary('提供者自测',providerCurrent ? snapshot.provider_passed+' / '+snapshot.provider_total+' 通过':'当前版本待验证');
  provider.append(element('p',providerCurrent ? regionName(snapshot.provider_country)+' · '+time(snapshot.provider_tested_at) : '提供者尚未提交当前版本的自测'));
  const reporterCount=snapshot.regions.reduce((total,region)=>total+region.reporters,0);
  const users=testSummary('使用者回报',reporterCount ? reporterCount+' 位使用者':'暂无回报');
  if (reporterCount) {
    for (const region of snapshot.regions) {
      users.append(element('p',regionName(region.country)+' · '+region.reporters+' 位 · '+region.passed+' / '+(region.passed+region.failed)+' 通过'));
    }
  } else users.append(element('p','仅显示当前版本最近 7 天的回报'));
  $('details-overview').replaceChildren(provider,users);
  $('details-sampling').textContent='延迟为一次连接测试；使用者节点数据取最近 '+snapshot.sampleLimit+' 位的回报。';
  const table=$('details-nodes');
  const head=element('div',null,'detail-row detail-head');
  head.setAttribute('role','row');
  for (const label of ['节点','提供者','使用者平均','我的测速','操作']) {
    const column=element('span',label);
    column.setAttribute('role','columnheader');
    head.append(column);
  }
  table.replaceChildren(head);
  const byId=new Map(snapshot.nodes.map(sample=>[sample.id,sample]));
  for (const node of source.nodes.slice(page*detailsPerPage,(page+1)*detailsPerPage)) {
    const sample=byId.get(node.id);
    const local=state.results.get(node.id);
    const row=element('div',null,'detail-row');
    row.setAttribute('role','row');
    const name=element('div',null,'detail-node');
    name.append(element('strong',node.config.name),element('small',node.config.type.toUpperCase(),'muted'));
    const providerCell=element('div');
    providerCell.append(element('span',latency(sample?.provider),sample?.provider ? 'state-'+sample.provider.outcome : 'muted'));
    if (sample?.provider) providerCell.append(element('small',regionName(snapshot.provider_country),'muted'));
    const usageCell=element('div');
    if (sample?.usage) {
      const value=sample.usage;
      usageCell.append(element('span',value.delay===null ? value.passed ? '—' : '无成功记录' : value.delay+' ms'),
        element('small',value.passed+' / '+value.total+' 通过','muted'));
    } else usageCell.append(element('span','暂无','muted'));
    const test=api.isWeb ? element('span','桌面版','muted') : button('测试节点',()=>testDetailNode(node));
    if (!api.isWeb) test.setAttribute('aria-label','测试节点 '+node.config.name);
    const action=element('div');
    action.append(test);
    for (const cell of [name,providerCell,usageCell,element('span',latency(local),local ? 'state-'+local.outcome:'muted'),action]) {
      cell.setAttribute('role','cell');
      row.append(cell);
    }
    table.append(row);
  }
  const pages=Math.max(1,Math.ceil(source.nodes.length/detailsPerPage));
  $('details-page').textContent='第 '+(page+1)+' / '+pages+' 页';
  $('details-prev').disabled=page===0;
  $('details-next').disabled=page+1>=pages;
}

async function testDetailNode(node) {
  const {source,page}=state.detail;
  message('正在本机测速…');
  const [result]=await api.test([node],'usage');
  if (!result) throw new Error('没有收到测速结果');
  state.results.set(node.id,result);
  drawDetails();
  await showEngine();
  if (source.owner_id===state.user.id) {
    message('本机测速完成 · '+latency(result));
    return;
  }
  try {
    const {ticket}=await api.ticket('usage',[{id:source.id,version:source.version}]);
    await api.report(source.id,{ticket,results:[result]});
    await loadDetailsPage(page);
    message('本机测速完成 · '+latency(result)+' · 已匿名回报');
  } catch (error) {
    message('本机测速完成 · '+latency(result)+' · '+error.message,true);
  }
}

$('details-back').onclick=()=>perform(()=>showTab('discover'));
$('details-prev').onclick=()=>perform(()=>loadDetailsPage(state.detail.page-1));
$('details-next').onclick=()=>perform(()=>loadDetailsPage(state.detail.page+1));
$('details-import').onclick=()=>perform(async()=>{
  const {source}=state.detail;
  state.loaded.set(source.id,source);
  state.chosen.delete(source.id);
  await showTab('compose');
});

async function pull(item,refresh=false) {
  const old=state.loaded.get(item.id);
  const pulled=await api.pull(item.id,old?.etag,refresh);
  state.loaded.set(item.id,{...item,...pulled,nodes:pulled.nodes ?? old?.nodes ?? [],pulledAt:new Date().toISOString()});
}

function workspaceNodes() {
  const all=new Map();
  for (const source of state.loaded.values()) {
    for (const node of source.nodes) {
      const existing=all.get(node.id);
      if (existing) existing.sources.push(source.title);
      else all.set(node.id,{...node,sources:[source.title]});
    }
  }
  return [...all.values()];
}
function drawWorkspace() {
  const target=$('loaded');
  target.replaceChildren();
  if (!state.loaded.size) showEmpty(target,'先在发现页选择要导入的来源。');
  for (const source of state.loaded.values()) {
    const row=element('div',null,'source-line');
    const detail=element('div');
    detail.append(element('b',source.title),element('p',`${source.nodes.length} 个节点 · 上游拉取 ${time(source.fetchedAt)} · 本机导入 ${time(source.pulledAt)}`));
    const actions=element('div',null,'toolbar');
    const availableAt=new Date(source.fetchedAt).getTime()+600000;
    actions.append(button('同步现有版本',async()=>{ await pull(source); drawWorkspace(); message('已同步来源'); }));
    if (source.kind==='url') {
      const remaining=Math.max(0,Math.ceil((availableAt-Date.now())/60000));
      actions.append(button(remaining ? `${remaining} 分钟后可重新拉取`:'让服务器重新拉取',async()=>{
        await pull(source,true); drawWorkspace(); message('已重新拉取来源');
      },remaining>0));
      actions.lastChild.classList.add('refresh-source');
      actions.lastChild.dataset.availableAt=availableAt;
    }
    actions.append(button('移出',async()=>{ state.loaded.delete(source.id); drawWorkspace(); }));
    row.append(detail,actions); target.append(row);
  }
  drawRows(); drawBasket();
}

function drawRows() {
  const nodes=workspaceNodes();
  const active=nodes.filter(node=>!state.excluded.has(node.id));
  const pages=Math.ceil(nodes.length/50) || 1;
  state.page=Math.min(state.page,pages-1);
  $('workspace-count').textContent=`保留 ${active.length} / ${nodes.length} 个节点`;
  $('prev-node').disabled=state.page===0;
  $('next-node').disabled=state.page===pages-1;
  $('node-page').textContent=`第 ${state.page+1} / ${pages} 页`;
  $('test-composition').disabled=api.isWeb || !active.length;
  $('export').disabled=!active.length;
  $('save-form').querySelector('[type=submit]').disabled=!active.length;
  const target=$('nodes');
  target.replaceChildren();
  if (!nodes.length) { showEmpty(target,'这里会列出导入来源的所有节点。'); return; }
  const heading=element('div',null,'row head');
  for (const caption of ['保留','节点','来源','本机测试']) heading.append(element('span',caption));
  target.append(heading);
  for (const node of nodes.slice(state.page*50,(state.page+1)*50)) {
    const row=element('div',null,'row');
    const check=document.createElement('input');
    check.type='checkbox'; check.checked=!state.excluded.has(node.id);
    check.setAttribute('aria-label','保留 '+node.config.name);
    check.onchange=()=>{ if (check.checked) state.excluded.delete(node.id); else state.excluded.add(node.id); drawRows(); };
    const result=state.results.get(node.id);
    row.append(check,element('span',node.config.name+' · '+node.config.type.toUpperCase(),'label'),
      element('span',node.sources.join('、'),'label muted'),
      element('span',result ? outcome[result.outcome]+(result.outcome==='pass' ? ' '+result.delay+' ms' : '') : '未测',result ? 'state-'+result.outcome : 'muted'));
    target.append(row);
  }
}

async function mine() {
  const target=$('mine');
  const form=$('publish-form');
  const chosen=form.elements.existing.value;
  const {items}=await api.catalog(true);
  target.replaceChildren();
  form.elements.existing.replaceChildren(new Option('发布新来源',''));
  if (!items.length) showEmpty(target,'你还没有发布过来源。');
  for (const item of items) {
    form.elements.existing.add(new Option(item.title,item.id));
    const row=element('div',null,'source-line');
    const detail=element('div');
    detail.append(element('b',item.title),element('p',item.node_count+' 个节点 · 版本 '+item.version));
    const remove=button('下架',async()=>{
      if (!confirm('下架后，引用此来源的订阅链接将停止提供对应配置。确认下架？')) return;
      await api.unpublish(item.id);
      state.loaded.delete(item.id);
      await mine();
      message('来源已下架');
    });
    row.append(detail,remove); target.append(row);
  }
  if ([...form.elements.existing.options].some(option=>option.value===chosen)) form.elements.existing.value=chosen;
}

async function subscriptions() {
  state.subscriptions=(await api.subscriptions()).items;
  const control=$('save-form').elements.existing;
  const selected=control.value;
  control.replaceChildren(new Option('创建新订阅',''));
  const target=$('subscriptions-list');
  target.replaceChildren();
  if (!state.subscriptions.length) showEmpty(target,'在组合工作台保存后，订阅链接会出现在这里。');
  for (const sub of state.subscriptions) {
    control.add(new Option(sub.title,sub.id));
    const row=element('div',null,'source-line');
    const detail=element('div');
    detail.append(element('b',sub.title),element('p','更新时间 '+time(sub.updated_at)));
    const actions=element('div',null,'toolbar');
    const address=element('p',sub.url,'subscription-address');
    detail.append(address);
    actions.append(button('复制链接',async()=>{await api.copy(sub.url);message('已复制订阅链接');}),
      button('用工作台更新',async()=>{await showTab('compose'); $('save-form').elements.existing.value=sub.id; $('save-form').elements.title.value=sub.title;}),
      button('删除',async()=>{
        if (!confirm('删除后此订阅链接将失效。继续？')) return;
        await api.deleteSub(sub.id); await subscriptions(); message('订阅已删除');
      }));
    row.append(detail,actions); target.append(row);
  }
  if (state.subscriptions.some(s=>s.id===selected)) control.value=selected;
}

function draftStatus() {
  const summary=$('draft-summary');
  $('self-test').disabled=!state.draft;
  $('publish-button').disabled=!state.self?.results.some(row=>row.outcome==='pass');
  if (!state.draft) { summary.textContent=''; return; }
  const {nodes,skipped,duplicates}=state.draft;
  const passed=state.self?.results.filter(item=>item.outcome==='pass').length;
  summary.textContent=`读取 ${nodes.length} 个节点 · 跳过 ${skipped} 条 · 去重 ${duplicates} 条`+
    (passed===undefined ? '' : ` · 自测通过 ${passed} / ${nodes.length} · 中国大陆`);
}
function progress({mode,completed,total}) {
  const parent=$(mode==='publish' ? 'publish-progress':'composition-progress');
  parent.hidden=false;
  const gauge=parent.querySelector('progress');
  gauge.max=total; gauge.value=completed;
  parent.lastElementChild.textContent=`${completed} / ${total}`;
}
api.onProgress(progress);

function setAuthMode(register) {
  state.register=register;
  $('auth-heading').textContent=state.register ? '创建账号':'登录账号';
  $('auth-submit').textContent=state.register ? '注册':'登录';
  $('switch-auth').textContent=state.register ? '返回登录':'创建账号';
  $('auth-caption').textContent=state.register ? '创建账号后即可发布和组合订阅。':'登录 MCII，管理你的来源和订阅。';
  $('login-form').elements.password.autocomplete=state.register?'new-password':'current-password';
  $('display-field').hidden=!state.register;
}
$('switch-auth').onclick=()=>setAuthMode(!state.register);
$('login-form').onsubmit=async event=>{
  event.preventDefault();
  const submit=$('auth-submit');
  if (submit.disabled) return;
  submit.disabled=true;
  $('login-error').textContent='';
  try {
    const user=await api.auth(state.register?'register':'login',Object.fromEntries(new FormData(event.target)));
    event.target.reset(); await setUser(user);
  } catch (error) { if (state.user) message(error.message,true); else $('login-error').textContent=error.message; }
  finally { submit.disabled=false; }
};
for (const button of document.querySelectorAll('[data-tab]')) {
  button.onclick=()=>perform(()=>showTab(button.dataset.tab));
}
$('logout').onclick=()=>perform(async()=>{await api.logout(); await setUser(null);});
$('install').onclick=()=>perform(async()=>{message('正在下载并验证 Mihomo…'); await api.install(); await showEngine(); message('Mihomo 已安装');});
$('reload').onclick=()=>perform(()=>catalog());
$('more').onclick=()=>perform(()=>catalog(true));
$('import').onclick=()=>perform(async()=>{
  if (state.chosen.size>30) throw new Error('一次最多组合 30 份来源');
  const problems=[];
  for (const source of state.chosen.values()) {
    try { await pull(source); } catch(error) { problems.push(source.title+'：'+error.message); }
  }
  state.chosen.clear();
  await showTab('compose');
  if (problems.length) message(problems.join('；'),true);
});
$('prev-node').onclick=()=>{state.page--;drawRows();};
$('next-node').onclick=()=>{state.page++;drawRows();};
$('remove-failed').onclick=()=>{
  let removed=0;
  for (const node of workspaceNodes()) {
    const entry=state.results.get(node.id);
    if (entry && entry.outcome!=='pass' && !state.excluded.has(node.id)) { state.excluded.add(node.id); removed++; }
  }
  drawRows(); message(`已移除 ${removed} 个测试失败或超时的节点`);
};
$('restore-nodes').onclick=()=>{state.excluded.clear();drawRows();message('已恢复全部节点');};
$('test-composition').onclick=()=>perform(async()=>{
  const nodes=workspaceNodes().filter(node=>!state.excluded.has(node.id));
  const sources=[...state.loaded.values()].filter(s=>s.owner_id!==state.user.id).map(({id,version})=>({id,version}));
  let ticket,reportError;
  if (sources.length) {
    try { ticket=(await api.ticket('usage',sources)).ticket; }
    catch(error) { reportError=error.message; }
  }
  progress({mode:'usage',completed:0,total:nodes.length});
  let results;
  try { results=await api.test(nodes,'usage'); }
  finally { $('composition-progress').hidden=true; }
  for (const result of results) state.results.set(result.id,result);
  const tested=new Map(results.map(result=>[result.id,result]));
  let reports=0;
  for (const source of state.loaded.values()) {
    if (!ticket || source.owner_id===state.user.id) continue;
    const matches=source.nodes.filter(n=>tested.has(n.id)).map(n=>tested.get(n.id));
    if (!matches.length) continue;
    try { await api.report(source.id,{ticket,results:matches}); reports++; }
    catch(error) { reportError=error.message; }
  }
  await showEngine(); drawRows();
  message(`已测 ${results.length} 个，通过 ${results.filter(r=>r.outcome==='pass').length} 个，回报 ${reports} 份`+(reportError ? '。'+reportError : ''),Boolean(reportError));
});

$('save-form').onsubmit=event=>{
  event.preventDefault();
  void perform(async()=>{
    const form=Object.fromEntries(new FormData(event.target));
    const selected=workspaceNodes().filter(node=>!state.excluded.has(node.id)).map(node=>node.id);
    const sources=[...state.loaded.values()].map(({id,version})=>({id,version}));
    const result=await api.save(form.existing || null,{title:form.title,selected,sources});
    await api.copy(result.url);
    await showTab('subscriptions'); message('订阅已保存，链接已复制');
  });
};
$('export').onclick=()=>perform(async()=>{
  if (await api.export(workspaceNodes().filter(node=>!state.excluded.has(node.id)))) message('已导出 Mihomo 配置');
});

function publicationInputChanged() {
  state.draft=null;state.self=null;draftStatus();
  const link=$('publish-form').elements.kind.value==='url';
  $('url-field').hidden=!link; $('body-field').hidden=link;
}
const publication=$('publish-form');
for (const name of ['kind','url','body']) publication.elements[name].oninput=publicationInputChanged;
$('prepare').onclick=()=>perform(async()=>{
  const input=Object.fromEntries(new FormData(publication));
  state.draft=null; state.self=null; draftStatus();
  state.draft=await api.preview(input); draftStatus();
});
$('self-test').onclick=()=>perform(async()=>{
  if (!state.draft) throw new Error('请先读取节点');
  state.self=null; draftStatus();
  const draft=state.draft;
  const {ticket}=await api.ticket('publish',draft.draft);
  progress({mode:'publish',completed:0,total:draft.nodes.length});
  try {
    const results=await api.test(draft.nodes,'publish');
    if (draft===state.draft) state.self={ticket,results};
  } finally { $('publish-progress').hidden=true; }
  await showEngine(); draftStatus();
});
publication.onsubmit=event=>{
  event.preventDefault();
  void perform(async()=>{
    if (!state.self || !state.draft) throw new Error('请完成提供者自测');
    const form=Object.fromEntries(new FormData(publication));
    await api.publish(form.existing || null,{
      title:form.title,configs:state.draft.nodes.map(n=>n.config),...state.self
    });
    publication.reset(); publicationInputChanged();
    await mine(); message('来源已发布');
  });
};
setInterval(()=>{
  for (const item of document.querySelectorAll('.refresh-source:disabled')) {
    const remaining=Math.max(0,Math.ceil((Number(item.dataset.availableAt)-Date.now())/60000));
    item.textContent=remaining ? `${remaining} 分钟后可重新拉取`:'让服务器重新拉取';
    item.disabled=remaining>0;
  }
},1000);
void api.me().then(user=>user && setUser(user)).catch(error=>{ $('login-error').textContent=error.message; });
