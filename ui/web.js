'use strict';

if (!window.mcii && location.protocol==='http:' && location.hostname==='127.0.0.1') {
  const sessionKey='mcii-local-web-session';
  const themeKey='mcii-local-web-theme';
  const storage=window.sessionStorage;
  const desktopOnly=()=>Promise.reject(new Error('此操作需要桌面版'));

  async function request(path,{method='GET',body,headers={}}={}) {
    const token=storage.getItem(sessionKey);
    const response=await fetch(path,{method,body:body===undefined ? undefined : JSON.stringify(body),headers:{
      ...headers,...(token && {Authorization:'Bearer '+token}),...(body!==undefined && {'Content-Type':'application/json'})
    }});
    if (!response.ok && response.status!==304) {
      const error=await response.json().catch(()=>({}));
      if (response.status===401 && path==='/api/me') storage.removeItem(sessionKey);
      throw new Error(error.error || '请求失败 · HTTP '+response.status);
    }
    return response;
  }

  const json=async(path,options)=>(await request(path,options)).json();
  const write=(path,body,method='POST')=>json(path,{method,body});
  const pathFor=id=>'/api/sources/'+encodeURIComponent(id);

  window.mcii={
    isWeb:true,
    appearance:async()=>localStorage.getItem(themeKey) || 'system',
    setAppearance:async theme=>{ localStorage.setItem(themeKey,theme); return theme; },
    async auth(mode,input) {
      const {token,user}=await write('/api/auth/'+mode,input);
      storage.setItem(sessionKey,token);
      return user;
    },
    me:()=>storage.getItem(sessionKey) ? json('/api/me') : Promise.resolve(null),
    async logout() {
      await request('/api/auth/logout',{method:'POST'});
      storage.removeItem(sessionKey);
    },
    catalog:(mine,after)=>json('/api/catalog?'+new URLSearchParams({mine:mine?'1':'0',...(after && {after})})),
    details:(id,version,page)=>json(pathFor(id)+'/details?'+new URLSearchParams({version,page})),
    async pull(id,etag,refresh) {
      const path=pathFor(id);
      if (refresh) await write(path+'/refresh',{});
      const response=await request(path+'/nodes',{headers:etag ? {'If-None-Match':etag} : {}});
      return {etag:response.headers.get('etag'),version:Number(response.headers.get('x-source-version')),
        fetchedAt:response.headers.get('x-fetched-at'),nodes:response.status===304 ? null : await response.json()};
    },
    subscriptions:()=>json('/api/subscriptions'),
    save:(id,input)=>write('/api/subscriptions'+(id ? '/'+encodeURIComponent(id):''),input,id ? 'PUT':'POST'),
    deleteSub:id=>request('/api/subscriptions/'+encodeURIComponent(id),{method:'DELETE'}),
    copy:value=>navigator.clipboard.writeText(value),
    engineStatus:async()=>({installed:false}),
    onProgress:()=>{},
    install:desktopOnly,test:desktopOnly,ticket:desktopOnly,report:desktopOnly,preview:desktopOnly,publish:desktopOnly,unpublish:desktopOnly,
    async export(nodes) {
      const names=new Set(['MCII 订阅','DIRECT','REJECT','PASS','COMPATIBLE']);
      const proxies=nodes.map(({config})=>{
        let name=config.name;
        for (let suffix=2;names.has(name);suffix++) name=config.name+' ('+suffix+')';
        names.add(name);
        return {...config,name};
      });
      const payload={proxies,'proxy-groups':[{name:'MCII 订阅',type:'select',proxies:proxies.map(node=>node.name)}],rules:['MATCH,MCII 订阅']};
      const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/yaml'}));
      const download=document.createElement('a');
      download.href=url;
      download.download='MCII-订阅.yaml';
      download.click();
      setTimeout(()=>URL.revokeObjectURL(url),5000);
      return true;
    }
  };
}
