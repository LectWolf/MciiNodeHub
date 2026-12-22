import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { startServer } from '../src/server.js';
import { normalizeNodes } from '../src/nodes.js';
import { startLocalStack } from './local-stack.js';

const suffix=()=>randomUUID().slice(0,8);
const source=[{name:'测试通过',type:'ss',server:'a.example',port:443,cipher:'aes-128-gcm',password:'fixture'},
  {name:'等待复测',type:'vless',server:'b.example',port:443,uuid:'10d28e76-2caa-4c09-b631-6ed0cef3510d'}];

test('browser OAuth pairs with one app, links existing accounts and keeps admin access gated',{timeout:90000},async t=>{
  const stack=await startLocalStack();
  let app;
  t.after(async()=>{ try { await app?.close(); } finally { await stack.close(); } });
  const adminPassword='test-admin-password-123';
  let challenge;
  let subject='244';
  const tinyPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
  app=await startServer({...stack,port:0,serveWeb:true,adminPassword,
    oauth:{github:{id:'fixture-gh',secret:'fixture-gh-secret'},linuxdo:{id:'fixture-ld',secret:'fixture-ld-secret'}},
    oauthFetch:async (url,options)=>{
      if (url==='https://cdn.example/avatar.png') {
        return new Response(tinyPng,{status:200,headers:{'Content-Type':'image/png','Content-Length':String(tinyPng.length)}});
      }
      if (url.endsWith('/token') || url.endsWith('/access_token')) {
        const verifier=options.body.get('code_verifier');
        assert.equal(createHash('sha256').update(verifier).digest('base64url'),challenge);
        assert.equal(options.body.get('code'),'fixture-code');
        return Response.json({access_token:'fixture-access-token'});
      }
      assert.equal(options.headers.Authorization,'Bearer fixture-access-token');
      return Response.json({id:subject,name:'授权用户',avatar_url:'https://cdn.example/avatar.png'});
    }
  });
  const post=(path,data,token)=>fetch(app.url+path,{method:'POST',body:JSON.stringify(data),
    headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})}});
  const overview=token=>fetch(app.url+'/api/admin/overview',{headers:{Authorization:'Bearer '+token}});
  const begin=async(provider,link=false,token)=>{
    const started=await post('/api/auth/oauth/start',{provider,link},token);
    assert.equal(started.status,200);
    return started.json();
  };
  async function approve(draft) {
    const paired=await fetch(draft.url,{redirect:'manual'});
    assert.equal(paired.status,302);
    assert.equal((await fetch(draft.url,{redirect:'manual'})).status,410);
    const authorization=new URL(paired.headers.get('location'));
    const cookie=paired.headers.get('set-cookie').split(';',1)[0];
    challenge=authorization.searchParams.get('code_challenge');
    const callback=new URL(authorization.searchParams.get('redirect_uri'));
    callback.search=new URLSearchParams({state:authorization.searchParams.get('state'),code:'fixture-code'}).toString();
    assert.equal((await fetch(callback)).status,410);
    assert.equal((await fetch(callback,{headers:{Cookie:cookie}})).status,200);
    assert.equal((await fetch(callback,{headers:{Cookie:cookie}})).status,410);
  }
  assert.match(await (await fetch(app.url+'/admin')).text(),/管理后台/);
  const admin=await (await post('/api/admin/login',{username:'admin',password:adminPassword})).json();
  assert.equal((await overview(admin.token)).status,200);
  const ordinary={username:'ordinary',password:'test-password-123'};
  const local=await (await post('/api/auth/register',ordinary)).json();
  assert.equal((await post('/api/admin/login',ordinary)).status,401);
  assert.equal((await overview(local.token)).status,403);
  assert.equal((await post('/api/auth/oauth/start',{provider:'github',link:true},admin.token)).status,403);
  assert.deepEqual(await (await fetch(app.url+'/api/auth/oauth/providers')).json(),{providers:['github','linuxdo']});
  const linking=await begin('github',true,local.token);
  assert.equal((await post('/api/auth/oauth/poll',{poll:linking.poll})).status,401);
  assert.deepEqual(await (await post('/api/auth/oauth/poll',{poll:linking.poll},local.token)).json(),{pending:true});
  await approve(linking);
  assert.deepEqual(await (await post('/api/auth/oauth/poll',{poll:linking.poll},local.token)).json(),{linked:true});
  const signing=await begin('github');
  await approve(signing);
  const poll=()=>post('/api/auth/oauth/poll',{poll:signing.poll});
  const responses=await Promise.all([poll(),poll()]);
  assert.deepEqual(responses.map(res=>res.status).sort(),[200,410]);
  assert.equal((await responses.find(res=>res.ok).json()).user.id,local.user.id);
  subject='926';
  const linuxdo=await begin('linuxdo');
  await approve(linuxdo);
  const linuxUser=await (await post('/api/auth/oauth/poll',{poll:linuxdo.poll})).json();
  assert.notEqual(linuxUser.user.id,local.user.id);
  assert.equal(linuxUser.user.hasPassword,false);
  assert.match(linuxUser.user.avatar,/^\/api\/avatars\/\d+\?v=\d+$/);
  const avatarRes=await fetch(app.url+linuxUser.user.avatar);
  assert.equal(avatarRes.status,200);
  assert.equal(avatarRes.headers.get('content-type'),'image/png');
  const avatarEtag=avatarRes.headers.get('etag');
  assert.ok(avatarEtag);
  assert.equal((await fetch(app.url+linuxUser.user.avatar,{headers:{'If-None-Match':avatarEtag}})).status,304);
  assert.equal((await overview(linuxUser.token)).status,403);

  const meRes=await fetch(app.url+'/api/me',{headers:{Authorization:'Bearer '+local.token}});
  assert.equal(meRes.status,200);
  const me=await meRes.json();
  assert.equal(me.email,null);
  assert.deepEqual(me.identities,['github']);

  const put=(path,data,token)=>fetch(app.url+path,{method:'PUT',body:JSON.stringify(data),
    headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})}});
  const profRes=await put('/api/me/profile',{displayName:'普通用户改名',email:'Ordinary@MCII.test'},local.token);
  assert.equal(profRes.status,200);
  const prof=await profRes.json();
  assert.equal(prof.display_name,'普通用户改名');
  assert.equal(prof.email,'ordinary@mcii.test');
  assert.deepEqual(prof.identities,['github']);
  assert.equal((await put('/api/me/profile',{displayName:'冲突测试',email:'ordinary@mcii.test'},linuxUser.token)).status,409);

  assert.equal((await fetch(app.url+'/api/admin/oauth',{headers:{Authorization:'Bearer '+local.token}})).status,403);
  const adminOauth=await (await fetch(app.url+'/api/admin/oauth',{headers:{Authorization:'Bearer '+admin.token}})).json();
  assert.equal(adminOauth.providers.github.hasSecret,true);
  assert.equal(adminOauth.providers.linuxdo.hasSecret,true);
  assert.equal((await put('/api/admin/oauth',{providers:{github:{enabled:true,clientId:'fixture-gh',clientSecret:''},linuxdo:{enabled:false,clientId:'fixture-ld',clientSecret:''}}},admin.token)).status,200);
  assert.deepEqual(await (await fetch(app.url+'/api/auth/oauth/providers')).json(),{providers:['github']});
  assert.equal((await put('/api/admin/oauth',{providers:{github:{enabled:true,clientId:'fixture-gh',clientSecret:''},linuxdo:{enabled:true,clientId:'fixture-ld',clientSecret:''}}},admin.token)).status,200);
  assert.deepEqual(await (await fetch(app.url+'/api/auth/oauth/providers')).json(),{providers:['github','linuxdo']});
});

test('local PostgreSQL and Redis cover upload, refresh, feedback and stable links across the full workflow',{timeout:90000},async t=>{
  const stack=process.env.MCII_DATABASE_URL && process.env.MCII_REDIS_URL ? null : await startLocalStack();
  let upstream=source;
  let outage=false;
  const app=await startServer({...stack,port:0,testCountry:'CN',cachePrefix:`test:${suffix()}:`,
    fetchSource:async()=>{ if (outage) throw Error('upstream offline'); return JSON.stringify(upstream); }});
  t.after(async()=>{ try { await app.close(); } finally { await stack?.close(); } });
  async function req(path,{method='GET',token,body,headers}={}) {
    const response=await fetch(app.url+path,{method,headers:{
      ...headers,...(token && {Authorization:'Bearer '+token}),...(body && {'Content-Type':'application/json'})
    },body:body && JSON.stringify(body)});
    const data=response.status===304 || response.status===204 ? null :
      response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
    return {status:response.status,data,headers:response.headers};
  }
  const post=(path,token,body)=>req(path,{method:'POST',token,body});
  assert.equal((await req('/api/catalog')).status,401);
  const providerName='provider_'+suffix(), userName='user_'+suffix();
  const {data:provider}=await post('/api/auth/register',null,{username:providerName,password:'test-pass-123',displayName:'提供者'});
  const {data:user}=await post('/api/auth/register',null,{username:userName,password:'test-pass-123'});
  assert.equal((await post('/api/auth/login',null,{username:providerName,password:'test-pass-123'})).status,200);
  const {nodes}=normalizeNodes(JSON.stringify(source));
  const draft={upstream:'https://example.com/sub',signature:createHash('sha256').update(JSON.stringify(nodes)).digest('hex')};
  const start=await post('/api/test-ticket',provider.token,{type:'publish',draft});
  assert.equal(start.data.country,'CN');
  const results=nodes.map((n,i)=>({id:n.id,outcome:i===0?'pass':'timeout',...(i===0 && {delay:42})}));
  const upload={configs:source,results:results.map((row,i)=>i===0 ? {...row,exitCountry:'JP'} : row),ticket:start.data.ticket,title:'完整来源测试'};
  assert.equal((await post('/api/sources',provider.token,{...upload,configs:source.slice(0,1)})).status,422);
  assert.equal((await post('/api/sources',provider.token,{...upload,results:results.slice(0,1)})).status,422);
  const published=await post('/api/sources',provider.token,upload);
  assert.equal(published.status,201,JSON.stringify(published.data));
  const id=published.data.id;
  const card=(await req('/api/catalog',{token:user.token})).data.items.find(row=>row.id===id);
  const filtered=await req('/api/catalog?country=JP&testRegion=CN',{token:user.token});
  assert.deepEqual(filtered.data.items.map(row=>row.id),[id]);
  const favoritePath='/api/providers/'+card.owner_id+'/favorite';
  assert.equal((await req(favoritePath,{method:'PUT',token:user.token})).status,200);
  assert.deepEqual((await req('/api/catalog?favorites=1',{token:user.token})).data.items.map(row=>row.id),[id]);
  assert.deepEqual([card.node_count,card.provider_passed,card.provider_total,card.provider_country],[2,1,2,'CN']);
  const download=await req(`/api/sources/${id}/nodes`,{token:user.token});
  assert.equal(download.data.length,2);
  assert.ok(download.headers.get('x-fetched-at'));
  assert.equal((await req(`/api/sources/${id}/nodes`,{token:user.token,headers:{'If-None-Match':download.headers.get('etag')}})).status,304);
  assert.equal((await post(`/api/sources/${id}/refresh`,user.token,{})).status,429);
  const reportPath=`/api/sources/${id}/reports`;
  const own=await post('/api/test-ticket',provider.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,provider.token,{ticket:own.data.ticket,results:[{...results[0],delay:179}]})).status,200);
  const beforeCommunity=await req(`/api/sources/${id}/details?version=1&page=0`,{token:user.token});
  assert.equal(beforeCommunity.data.nodes[0].usage,null);
  assert.equal(beforeCommunity.data.nodes[0].provider.delay,179);
  assert.equal(beforeCommunity.data.nodes[1].provider.outcome,'timeout');
  assert.equal(beforeCommunity.data.provider_passed,1);
  assert.ok(Date.parse(beforeCommunity.data.provider_tested_at)>Date.parse(card.provider_tested_at));
  assert.equal(beforeCommunity.data.providerRetest.avgDelay,179);
  assert.equal(beforeCommunity.data.nodes[0].providerRetest.delay,179);
  const use=await post('/api/test-ticket',user.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,user.token,{ticket:use.data.ticket,results})).status,200);
  assert.equal((await post(reportPath,user.token,{ticket:use.data.ticket,results})).status,409);
  const one=await post('/api/test-ticket',user.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,user.token,{ticket:one.data.ticket,results:[{...results[0],delay:78},{...results[1],outcome:'pass',delay:95,exitCountry:'SG',ipQuality:{network:'hosting',riskScore:37,ip:'127.0.0.1'}}]})).status,200);
  const detailPath=`/api/sources/${id}/details?version=1&page=0`;
  assert.equal((await req(detailPath)).status,401);
  const detail=await req(detailPath,{token:user.token});
  assert.equal(detail.status,200,JSON.stringify(detail.data));
  assert.equal(detail.data.nodes[0].provider.delay,179);
  assert.equal(detail.data.nodes[0].usage.delay,78);
  assert.equal(detail.data.nodes[0].providerRetest.delay,179);
  const ownFailure=await post('/api/test-ticket',provider.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,provider.token,{ticket:ownFailure.data.ticket,results:[{id:results[0].id,outcome:'fail'}]})).status,200);
  const afterOwnFailure=(await req('/api/catalog',{token:user.token})).data.items.find(row=>row.id===id);
  assert.equal(afterOwnFailure.provider_passed,0);
  assert.equal(detail.data.latestReport?.passed,2);
  assert.equal(detail.data.latestReport?.avgDelay,87);
  assert.equal(detail.data.nodes[1].usage.total,1);
  assert.equal(detail.data.nodes[1].exitRegion.country,'SG');
  assert.deepEqual(detail.data.nodes[1].exitRegion.quality,{network:'hosting',riskScore:37,source:'IPQuery'});
  assert.deepEqual(detail.data.regions.map(({country,reporters,passed,failed})=>({country,reporters,passed,failed})),
    [{country:'CN',reporters:1,passed:2,failed:0}]);
  assert.ok(!JSON.stringify(detail.data).includes('127.0.0.1'));
  assert.ok(!JSON.stringify(detail.data).includes(userName));
  const qualityTicket=await post('/api/test-ticket',user.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,user.token,{ticket:qualityTicket.data.ticket,results:[{
    ...results[1],outcome:'pass',delay:95,exitCountry:'SG',ipQuality:{network:'business',qualityScore:90,ip:'127.0.0.1'}
  }]})).status,200);
  const currentQuality=(await req(detailPath,{token:user.token})).data.nodes[1].exitRegion.quality;
  assert.deepEqual(currentQuality,{network:'business',qualityScore:90});

  // Details country filter returns matching node subset & filteredNodeCount
  const sgDetails=await req(`${detailPath}&countries=SG`,{token:user.token});
  assert.equal(sgDetails.status,200,JSON.stringify(sgDetails.data));
  assert.equal(sgDetails.data.filteredNodeCount,1);
  assert.equal(sgDetails.data.nodes.length,1);
  assert.equal(sgDetails.data.nodes[0].id,results[1].id);
  const emptyCountryDetails=await req(`${detailPath}&countries=DE`,{token:user.token});
  assert.equal(emptyCountryDetails.data.filteredNodeCount,0);
  assert.equal(emptyCountryDetails.data.nodes.length,0);

  // Verify weighted availability score persists on sources row
  const weightedCatalog=(await req('/api/catalog?sort=availability',{token:user.token})).data.items.find(row=>row.id===id);
  assert.ok(weightedCatalog && typeof weightedCatalog.score==='number' && weightedCatalog.score > 0);
  const plan={title:'本地组合',sources:[{id,version:1}],selected:[results[0].id]};
  const saved=await post('/api/subscriptions',user.token,plan);
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  const path=new URL(saved.data.url).pathname;
  assert.equal(parse((await req(path)).data).proxies.length,1);
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[id]);
  upstream=[...source,{...source[0],name:'新节点',server:'c.example',password:'third-fixture'}];
  const changed=await post(`/api/sources/${id}/refresh`,user.token,{});
  assert.equal(changed.status,200,JSON.stringify(changed.data));
  assert.equal(changed.data.version,2);
  assert.equal((await req(detailPath,{token:user.token})).status,409);
  const newDetail=await req(detailPath.replace('version=1','version=2'),{token:user.token});
  assert.equal(newDetail.data.nodes[0].provider,null);
  assert.equal(newDetail.data.providerRetest,null);
  assert.equal(newDetail.data.nodes[0].providerRetest,null);
  assert.equal(newDetail.data.regions.length,0);
  assert.equal((await post('/api/subscriptions',user.token,plan)).status,409);
  const updated=await req(`/api/subscriptions/${saved.data.id}`,{method:'PUT',token:user.token,body:{...plan,sources:[{id,version:2}]}});
  assert.equal(updated.data.url,saved.data.url);
  const originalProfile=await req('/api/rule-profiles/0',{token:user.token});
  const createdProfile=await post('/api/rule-profiles',user.token,{...originalProfile.data,name:'本地规则副本',dnsServers:['https://dns.example/dns-query']});
  assert.equal(createdProfile.status,201,JSON.stringify(createdProfile.data).slice(0,180));
  const profiled=await req('/api/subscriptions/'+saved.data.id,{method:'PUT',token:user.token,
    body:{...plan,profileId:createdProfile.data.id,sources:[{id,version:2,selected:[results[0].id]}]}});
  assert.equal(profiled.status,200);
  assert.deepEqual(parse((await req(path)).data).dns.nameserver,['https://dns.example/dns-query']);
  assert.equal((await req('/api/rule-profiles/'+createdProfile.data.id,{method:'DELETE',token:user.token})).status,409);
  upstream=[{...source[0],name:'换地址',server:'new.example'},source[1]];
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[id]);
  assert.equal((await post(`/api/sources/${id}/refresh`,user.token,{})).status,200);
  const rematched=await req(`/api/subscriptions/${saved.data.id}/selection`,{token:user.token});
  assert.equal(rematched.data.sources[0].nodes[0].via,'credentials');
  assert.equal(parse((await req(path)).data).proxies[0].server,'new.example');
  const next=(await req(`/api/sources/${id}/nodes`,{token:user.token})).data;
  assert.equal(next.length,2);
  outage=true;
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[id]);
  assert.equal((await post(`/api/sources/${id}/refresh`,user.token,{})).status,503);
  assert.equal((await req(`/api/sources/${id}/nodes`,{token:user.token})).data.length,2);
  // Verify the legacy bcrypt digest and both legacy token lengths can be used after a one-time import.
  const legacyHash=await bcrypt.hash(createHash('sha256').update('legacy-password').digest('base64').replace(/=+$/,''),10);
  const legacyName='legacy_'+suffix();
  await app.db.query('INSERT INTO accounts(username,display_name,password_hash) VALUES($1,$1,$2)',[legacyName,legacyHash]);
  assert.equal((await post('/api/auth/login',null,{username:legacyName,password:'legacy-password'})).status,200);
  const legacyToken=randomUUID().replace(/-/g,'');
  await app.db.query('UPDATE subscriptions SET token=$1 WHERE id=$2',[legacyToken,saved.data.id]);
  assert.equal((await req('/sub/'+legacyToken)).status,200);
  assert.equal((await req(`/api/sources/${id}`,{method:'DELETE',token:provider.token})).status,204);
  const retired=await req('/sub/'+legacyToken);
  assert.equal(retired.status,200);
  assert.deepEqual(parse(retired.data).proxies,[]);
  const retiredSelection=await req(`/api/subscriptions/${saved.data.id}/selection`,{token:user.token});
  assert.equal(retiredSelection.data.sources[0].nodes[0].status,'source_unavailable');

  // Verify maxUsers limit blocks new users once capacity is reached
  const ticket2=await post('/api/test-ticket',provider.token,{type:'publish',draft});
  const limited=await post('/api/sources',provider.token,{
    title:'限额来源',configs:source,ticket:ticket2.data.ticket,results,maxUsers:1
  });
  assert.equal(limited.status,201,JSON.stringify(limited.data));
  const thirdName='third_'+suffix();
  const third=(await post('/api/auth/register',null,{username:thirdName,password:'integration-password-1'})).data;
  const firstSub=await post('/api/subscriptions',user.token,{
    title:'占坑订阅',sources:[{id:limited.data.id,version:1}],selected:[results[0].id]
  });
  assert.equal(firstSub.status,201,JSON.stringify(firstSub.data));
  const blockedSub=await post('/api/subscriptions',third.token,{
    title:'超额订阅',sources:[{id:limited.data.id,version:1}],selected:[results[0].id]
  });
  assert.equal(blockedSub.status,409,JSON.stringify(blockedSub.data));

  const independentConfig={...source[0],server:'independent.example',name:'备用节点',password:'different-fixture'};
  const independentNode=normalizeNodes(JSON.stringify([independentConfig])).nodes[0];
  const independentDraft={signature:createHash('sha256').update(JSON.stringify([independentNode])).digest('hex')};
  const independentTicket=await post('/api/test-ticket',provider.token,{type:'publish',draft:independentDraft});
  const independent=await post('/api/sources',provider.token,{title:'备用来源',ticket:independentTicket.data.ticket,
    configs:[independentConfig],results:[{id:independentNode.id,outcome:'pass',delay:60,exitCountry:'US'}]});
  assert.equal(independent.status,201);
  const draftSelection={
    sources:[{id:limited.data.id,version:1,selected:[results[0].id]},
      {id:independent.data.id,version:1,selected:[independentNode.id]}]
  };
  const preview=await post('/api/compositions/yaml',user.token,draftSelection);
  assert.equal(preview.status,200,JSON.stringify(preview.data)?.slice(0,150));
  const previewParsed=parse(preview.data);
  assert.equal(previewParsed.proxies.length,2);
  assert.ok(previewParsed['proxy-groups'].some(group=>group.name==='MCII节点共享'));
  assert.ok(previewParsed['proxy-groups'].some(group=>group.name==='🇺🇸 美国组'));

  // Multi-country catalog query & metadata-only PATCH + incremental PUT edit
  const multiCountry=await req('/api/catalog?countries=US,JP',{token:user.token});
  assert.ok(multiCountry.data.items.some(row=>row.id===independent.data.id));
  const editInfo=await req(`/api/sources/${independent.data.id}/edit`,{token:provider.token});
  assert.equal(editInfo.status,200);
  const patched=await req(`/api/sources/${independent.data.id}`,{method:'PATCH',token:provider.token,body:{title:'备用来源-已改名',maxUsers:8}});
  assert.equal(patched.status,200);
  assert.equal(patched.data.title,'备用来源-已改名');
  assert.equal(patched.data.version,1);
  assert.equal(patched.data.enabled,true);

  const unpublished=await req(`/api/sources/${independent.data.id}`,{method:'PATCH',token:provider.token,body:{enabled:false}});
  assert.equal(unpublished.status,200);
  assert.equal(unpublished.data.enabled,false);
  const pubCatalog=await req('/api/catalog?mine=0',{token:user.token});
  assert.equal(pubCatalog.data.items.some(row=>row.id===independent.data.id),false);
  const mineCatalog=await req('/api/catalog?mine=1',{token:provider.token});
  const mineRow=mineCatalog.data.items.find(row=>row.id===independent.data.id);
  assert.equal(mineRow?.enabled,false);
  const republished=await req(`/api/sources/${independent.data.id}`,{method:'PATCH',token:provider.token,body:{enabled:true}});
  assert.equal(republished.status,200);
  assert.equal(republished.data.enabled,true);

  const extraConfig={...independentConfig,name:'增量新增节点',port:8443};
  const twoConfigs=[independentConfig,extraConfig];
  const parsedTwo=normalizeNodes(JSON.stringify(twoConfigs));
  const incDraft={signature:createHash('sha256').update(JSON.stringify(parsedTwo.nodes)).digest('hex')};
  const incTicket=await post('/api/test-ticket',provider.token,{type:'publish',draft:incDraft});
  const newOnly=parsedTwo.nodes.filter(n=>n.id!==independentNode.id);
  const incPut=await req(`/api/sources/${independent.data.id}`,{
    method:'PUT',token:provider.token,
    body:{title:'备用来源-增量更新',configs:twoConfigs,ticket:incTicket.data.ticket,incremental:true,
      results:newOnly.map(n=>({id:n.id,outcome:'pass',delay:55,exitCountry:'SG'}))}
  });
  assert.equal(incPut.status,200,JSON.stringify(incPut.data));
  assert.equal(incPut.data.version,2);

  // Public portal stats without authentication
  const pubStats=await req('/api/public/stats');
  assert.equal(pubStats.status,200);
  assert.ok(pubStats.data.nodesCount >= 2);
  assert.ok(pubStats.data.topCountries.some(c=>c.code==='US'));
  const combined=await post('/api/subscriptions',user.token,{sources:[{id:limited.data.id,version:1,selected:[results[0].id]},{id:independent.data.id,version:incPut.data.version,selected:[independentNode.id]}],title:'两来源组合'});
  assert.equal(combined.status,201,JSON.stringify(combined.data));
  const combinedPath=new URL(combined.data.url).pathname;
  outage=false;
  upstream=[];
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[limited.data.id]);
  assert.equal((await post('/api/sources/'+limited.data.id+'/refresh',user.token,{})).status,200);
  const missing=await req('/api/subscriptions/'+combined.data.id+'/selection',{token:user.token});
  const prunedSource=missing.data.sources.find(source=>source.id===limited.data.id);
  assert.ok(!prunedSource || prunedSource.nodes.length === 0);
  assert.ok(!missing.data.sources.some(s => (s.nodes || []).some(n => n.status === 'missing')));
  assert.ok((missing.data.prunedCount || 0) >= 0);
  assert.equal(parse((await req(combinedPath)).data).proxies[0].server,independentConfig.server);
  assert.equal((await req('/api/sources/'+limited.data.id,{method:'DELETE',token:provider.token})).status,204);
  assert.deepEqual(parse((await req(combinedPath)).data).proxies.map(node=>node.server),[independentConfig.server]);

  // Verify server-side q search & exit_countries GIN filtering
  const qHit=await req('/api/catalog?q='+encodeURIComponent('增量更新'),{token:user.token});
  assert.ok(qHit.data.items.some(row=>row.id===independent.data.id));
  const qMiss=await req('/api/catalog?q='+encodeURIComponent('不存在的关键词xyz'),{token:user.token});
  assert.equal(qMiss.data.items.length,0);
  const srcMeta=(await app.db.query('SELECT node_count, exit_countries FROM sources WHERE id=$1',[independent.data.id])).rows[0];
  assert.equal(srcMeta.node_count,2);
  assert.ok(srcMeta.exit_countries.includes('US'));
  assert.ok(srcMeta.exit_countries.includes('SG'));
});

test('encrypted storage, email verification/reset, OAuth unbind, sub v2ray/rotate/refresh, 8h scheduler & admin ops',{timeout:90000},async t=>{
  const stack=await startLocalStack();
  let app;
  t.after(async()=>{ try { await app?.close(); } finally { await stack.close(); } });

  const dataKey='0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const adminPassword='admin-prod-password-123';
  const sentEmails=[];
  let upstreamVersion=1;
  let upstreamNodes=[{name:'自动刷新节点-v1',type:'ss',server:'auto1.example',port:443,cipher:'aes-128-gcm',password:'pw1'}];

  let upstreamMode='ok';
  let upstreamEtag='"etag-v3"';
  app=await startServer({
    ...stack,
    port:0,
    testCountry:'CN',
    dataKey,
    adminPassword,
    enableScheduler:false,
    sendMail:async (_cfg,mail)=>{ sentEmails.push(mail); },
    fetchSource:async (_url,opts={})=>{
      if (upstreamMode==='fail404') throw new Error('上游返回 HTTP 404');
      if (upstreamMode==='notmod' && opts.etag===upstreamEtag) {
        return { notModified:true, body:null, etag:upstreamEtag, lastModified:null, quota:null };
      }
      return {
        notModified:false,
        body:JSON.stringify(upstreamNodes),
        etag:upstreamEtag,
        lastModified:null,
        quota:null
      };
    }
  });

  const api=async (path,{method='GET',token,body,headers={}}={})=>{
    const res=await fetch(app.url+path,{
      method,
      headers:{...(token && {Authorization:'Bearer '+token}),...(body!==undefined && {'Content-Type':'application/json'}),...headers},
      body:body!==undefined ? JSON.stringify(body) : undefined
    });
    const text=await res.text();
    let data=text;
    try { data=JSON.parse(text); } catch {}
    return {status:res.status,headers:res.headers,data,text};
  };

  // 1. 管理员登录并配置 SMTP（密钥加密保存）
  const adminLogin=await api('/api/admin/login',{method:'POST',body:{username:'admin',password:adminPassword}});
  assert.equal(adminLogin.status,200);
  const adminToken=adminLogin.data.token;

  const saveSmtp=await api('/api/admin/settings',{
    method:'PUT',token:adminToken,
    body:{
      site:{registrationEnabled:true,requireEmail:true,maintenanceEnabled:false,maintenanceMessage:''},
      smtp:{enabled:true,host:'smtp.example.com',port:465,security:'ssl',username:'noreply@example.com',password:'smtp-secret-pw',from:'noreply@example.com',fromName:'MCII测试'}
    }
  });
  assert.equal(saveSmtp.status,200);
  assert.equal(saveSmtp.data.smtp.ready,true);
  assert.equal(saveSmtp.data.smtp.hasPassword,true);

  const testMail=await api('/api/admin/settings/smtp-test',{method:'POST',token:adminToken,body:{to:'ops@example.com'}});
  assert.equal(testMail.status,200);
  assert.equal(sentEmails.at(-1).to,'ops@example.com');

  const rawSetting=await app.db.query("SELECT value FROM app_settings WHERE key='smtp_settings'");
  assert.match(rawSetting.rows[0].value.password,/^enc1:/);

  // 2. 邮箱验证码注册（强制邮箱验证 + 防降级 + 防解绑最后一个 OAuth）-> 验证码登录 -> 找回密码 -> 修改密码踢掉旧会话
  const regNoEmail=await api('/api/auth/register',{method:'POST',body:{username:'no_email_user',displayName:'无邮箱',password:'password-initial-1'}});
  assert.equal(regNoEmail.status,422);
  const regNoCode=await api('/api/auth/register',{method:'POST',body:{username:'no_code_user',displayName:'无验证码',email:'no_code@example.com',password:'password-initial-1'}});
  assert.ok([400,422].includes(regNoCode.status),`expected 400/422 got ${regNoCode.status}`);
  const regBadCode=await api('/api/auth/register',{method:'POST',body:{username:'bad_code_user',displayName:'错验证码',email:'no_code@example.com',code:'000000',password:'password-initial-1'}});
  assert.ok([400,422].includes(regBadCode.status),`expected 400/422 got ${regBadCode.status}`);

  // 临时关闭 SMTP 但保持 requireEmail=true：禁止静默降级为免邮箱注册
  assert.equal((await api('/api/admin/settings',{method:'PUT',token:adminToken,body:{smtp:{enabled:false}}})).status,200);
  const optsBlocked=await api('/api/auth/options');
  assert.equal(optsBlocked.status,200);
  assert.equal(optsBlocked.data.requireEmail,true);
  assert.equal(optsBlocked.data.emailEnabled,false);
  assert.equal(optsBlocked.data.directRegisterAllowed,false);
  const regSmtpDown=await api('/api/auth/register',{method:'POST',body:{username:'bypass_user',displayName:'绕过',password:'password-initial-1'}});
  assert.equal(regSmtpDown.status,403);
  const regSmtpDownWithEmail=await api('/api/auth/register',{method:'POST',body:{username:'bypass_user2',displayName:'绕过2',email:'bypass@example.com',password:'password-initial-1'}});
  assert.equal(regSmtpDownWithEmail.status,403);
  assert.equal((await api('/api/admin/settings',{method:'PUT',token:adminToken,body:{smtp:{enabled:true}}})).status,200);

  // OAuth 用户即使设置了密码，在 requireEmail=true 且未绑定已验证邮箱时也不能解绑最后一个第三方登录
  const oauthPwdBytes=createHash('sha256').update('oauth-pwd-123').digest().toString('base64').replace(/=+$/,'');
  const oauthHash=await bcrypt.hash(oauthPwdBytes,10);
  const {rows:[oauthOnlyUser]}=await app.db.query(
    `INSERT INTO accounts(username,display_name,password_hash) VALUES('gh_guard_test','OAuthGuard',$1) RETURNING id`,
    [oauthHash]
  );
  await app.db.query(
    `INSERT INTO account_identities(provider,subject,account_id) VALUES('github','gh-guard-subj-1',$1)`,
    [oauthOnlyUser.id]
  );
  const oauthGuardLogin=await api('/api/auth/login',{method:'POST',body:{username:'gh_guard_test',password:'oauth-pwd-123'}});
  assert.equal(oauthGuardLogin.status,200);
  const unbindBlocked=await api('/api/me/identities/github',{method:'DELETE',token:oauthGuardLogin.data.token});
  assert.equal(unbindBlocked.status,409);
  assert.match(unbindBlocked.data.error,/绑定并验证邮箱/);

  const regCodeRes=await api('/api/auth/email/code',{method:'POST',body:{email:'alice@example.com',purpose:'register'}});
  assert.equal(regCodeRes.status,200);
  const regCode=sentEmails.at(-1).subject.match(/\d{6}/)[0];

  const regRes=await api('/api/auth/register',{method:'POST',body:{username:'alice_ops',displayName:'爱丽丝',email:'alice@example.com',code:regCode,password:'password-initial-1'}});
  assert.equal(regRes.status,200,JSON.stringify(regRes.data));
  const aliceToken1=regRes.data.token;
  assert.equal(regRes.data.user.emailVerified,true);

  // 重置发信冷却时间并测试邮箱验证码登录
  await app.db.query("UPDATE email_codes SET created_at=now()-interval '2 minutes'");
  const loginCodeRes=await api('/api/auth/email/code',{method:'POST',body:{email:'alice@example.com',purpose:'login'}});
  assert.equal(loginCodeRes.status,200);
  const loginCode=sentEmails.at(-1).subject.match(/\d{6}/)[0];
  const emailLogin=await api('/api/auth/login/code',{method:'POST',body:{email:'alice@example.com',code:loginCode}});
  assert.equal(emailLogin.status,200);
  const aliceToken2=emailLogin.data.token;

  // 修改密码后，aliceToken2 保留有效，aliceToken1（不同设备会话）立即失效
  const chPwd=await api('/api/me/password',{method:'PUT',token:aliceToken2,body:{currentPassword:'password-initial-1',newPassword:'password-changed-2'}});
  assert.equal(chPwd.status,200);
  assert.equal((await api('/api/me',{token:aliceToken2})).status,200);
  assert.equal((await api('/api/me',{token:aliceToken1})).status,401);

  // 找回密码（重置后全部旧会话失效）
  const resetCodeRes=await api('/api/auth/email/code',{method:'POST',body:{email:'alice@example.com',purpose:'reset'}});
  assert.equal(resetCodeRes.status,200);
  const resetCode=sentEmails.at(-1).subject.match(/\d{6}/)[0];
  const resetRes=await api('/api/auth/password/reset',{method:'POST',body:{email:'alice@example.com',code:resetCode,newPassword:'password-reset-3'}});
  assert.equal(resetRes.status,200);
  assert.equal((await api('/api/me',{token:aliceToken2})).status,401);

  const loginAfterReset=await api('/api/auth/login',{method:'POST',body:{username:'alice_ops',password:'password-reset-3'}});
  assert.equal(loginAfterReset.status,200);
  const aliceToken=loginAfterReset.data.token;

  // 3. OAuth 解绑防锁死验证（仅绑定一个三方身份、无密码且无邮箱的账号不允许解绑）
  const oauthOnlyRes=await app.db.query("INSERT INTO accounts(username,display_name,password_hash) VALUES('gh_only','GH仅三方','!oauth') RETURNING id");
  const oauthOnlyId=oauthOnlyRes.rows[0].id;
  await app.db.query("INSERT INTO account_identities(provider,subject,account_id) VALUES('github','999001',$1)",[oauthOnlyId]);
  const sessBytes=Buffer.from('a'.repeat(64),'hex');
  await app.db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[createHash('sha256').update(sessBytes.toString('hex')).digest(),oauthOnlyId]);
  const rawSessToken=sessBytes.toString('hex');
  const blockedUnbind=await api('/api/me/identities/github',{method:'DELETE',token:rawSessToken});
  assert.equal(blockedUnbind.status,409);

  // 在 requireEmail=true 下，仅设置密码（未绑定已验证邮箱）仍不能解绑最后一个 OAuth；绑定并验证邮箱后即可解绑
  assert.equal((await api('/api/me/password',{method:'PUT',token:rawSessToken,body:{newPassword:'new-pass-for-oauth'}})).status,200);
  const stillBlockedUnbind=await api('/api/me/identities/github',{method:'DELETE',token:rawSessToken});
  assert.equal(stillBlockedUnbind.status,409);
  assert.match(stillBlockedUnbind.data.error,/绑定并验证邮箱/);
  await app.db.query("UPDATE accounts SET email='gh_only@example.com', email_verified_at=now() WHERE id=$1",[oauthOnlyId]);
  const okUnbind=await api('/api/me/identities/github',{method:'DELETE',token:rawSessToken});
  assert.equal(okUnbind.status,200);
  assert.deepEqual(okUnbind.data.identities,[]);

  // 4. 发布 URL 来源并校验 PostgreSQL 落盘 AES-256-GCM 加密
  const parsedSrc=normalizeNodes(JSON.stringify(upstreamNodes));
  const sig=createHash('sha256').update(JSON.stringify(parsedSrc.nodes)).digest('hex');
  const tk=await api('/api/test-ticket',{method:'POST',token:aliceToken,body:{type:'publish',draft:{signature:sig,upstream:'https://secret-upstream.example/sub.yaml'}}});
  assert.equal(tk.status,200);
  const pubSrc=await api('/api/sources',{method:'POST',token:aliceToken,body:{
    title:'加密测试源',configs:upstreamNodes,ticket:tk.data.ticket,
    results:parsedSrc.nodes.map(n=>({id:n.id,outcome:'pass',delay:42,exitCountry:'JP'}))
  }});
  assert.equal(pubSrc.status,201);
  const srcId=pubSrc.data.id;

  const encryptedRow=await app.db.query('SELECT upstream_url, body FROM sources WHERE id=$1',[srcId]);
  assert.match(encryptedRow.rows[0].upstream_url,/^enc1:/);
  assert.equal(encryptedRow.rows[0].body.subarray(0,5).toString('ascii'),'ENC1:');

  // 5. 创建组合订阅：验证 /sub/:token Clash / V2Ray / UA 自动识别、ETag 304、rotate 重置链接、refresh 拉取更新
  const subCreate=await api('/api/subscriptions',{method:'POST',token:aliceToken,body:{
    title:'多格式测试订阅',
    sources:[{id:srcId,version:1,follow:true}]
  }});
  assert.equal(subCreate.status,201);
  const subId=subCreate.data.id;
  const subPath=new URL(subCreate.data.url).pathname;

  const clashSub=await api(subPath,{headers:{'User-Agent':'FlClash/0.8 Mihomo'}});
  assert.equal(clashSub.status,200);
  assert.equal(clashSub.headers.get('x-subscription-format'),'clash');
  assert.match(clashSub.headers.get('profile-title'),/^base64:/);
  const etag=clashSub.headers.get('etag');
  assert.ok(etag);
  const notModified=await api(subPath,{headers:{'If-None-Match':etag,'User-Agent':'FlClash/0.8'}});
  assert.equal(notModified.status,304);

  const v2raySub=await api(subPath,{headers:{'User-Agent':'v2rayN/6.45'}});
  assert.equal(v2raySub.status,200);
  assert.equal(v2raySub.headers.get('x-subscription-format'),'v2ray');
  const decodedUris=Buffer.from(v2raySub.text,'base64').toString('utf8');
  assert.match(decodedUris,/^ss:\/\//);

  const explicitV2ray=await api(`${subPath}?format=v2ray`,{headers:{'User-Agent':'Clash/1.0'}});
  assert.equal(explicitV2ray.headers.get('x-subscription-format'),'v2ray');

  // 重置链接：旧链接 404，新链接 200
  const rotated=await api(`/api/subscriptions/${subId}/rotate`,{method:'POST',token:aliceToken,body:{}});
  assert.equal(rotated.status,200);
  const newSubPath=new URL(rotated.data.url).pathname;
  assert.notEqual(newSubPath,subPath);
  assert.equal((await api(subPath)).status,404);
  assert.equal((await api(newSubPath)).status,200);

  // 6. 8 小时自动刷新调度（活跃来源更新、7天无拉取休眠来源跳过）+ 7天过期 usage_reports 自动清理
  upstreamVersion=2;
  upstreamNodes=[{name:'自动刷新节点-v2',type:'ss',server:'auto2.example',port:443,cipher:'aes-128-gcm',password:'pw2'}];
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes', next_refresh_at=now()-interval '1 minute' WHERE id=$1",[srcId]);
  await app.db.query("INSERT INTO usage_reports(source_id,account_id,source_version,passed,failed,tested_at,country) VALUES($1,$2,1,1,0,now()-interval '8 days','CN')",[srcId,oauthOnlyId]);
  const tick1=await app.runSchedulerTick();
  assert.equal(tick1.refreshed,1);
  assert.equal(tick1.cleanedReports,1);
  const afterTick=await app.db.query('SELECT version FROM sources WHERE id=$1',[srcId]);
  assert.equal(afterTick.rows[0].version,2);

  // 将订阅设为 8 天未拉取 -> 自动刷新应跳过此来源
  upstreamNodes=[{name:'自动刷新节点-v3',type:'ss',server:'auto3.example',port:443,cipher:'aes-128-gcm',password:'pw3'}];
  await app.db.query("UPDATE subscriptions SET last_pulled_at=now()-interval '8 days' WHERE id=$1",[subId]);
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes', next_refresh_at=now()-interval '1 minute' WHERE id=$1",[srcId]);
  const tick2=await app.runSchedulerTick();
  assert.equal(tick2.refreshed,0);

  // 2 小时冷却保护：60 分钟前拉取过的来源不允许再次拉取（单源 429，订阅跳过）
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '60 minutes' WHERE id=$1",[srcId]);
  assert.equal((await api(`/api/sources/${srcId}/refresh`,{method:'POST',token:aliceToken,body:{}})).status,429);
  const coolRefresh=await api(`/api/subscriptions/${subId}/refresh`,{method:'POST',token:aliceToken,body:{}});
  assert.equal(coolRefresh.status,200);
  assert.equal(coolRefresh.data.refreshed,0);
  assert.equal(coolRefresh.data.skipped,1);

  // 防滥用限制：单订阅超过 30 个来源直接返回 422
  const tooManySources=Array.from({length:31},(_,i)=>({id:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,version:1,follow:true}));
  assert.equal((await api('/api/subscriptions',{method:'POST',token:aliceToken,body:{title:'超限组合',sources:tooManySources}})).status,422);

  // 满 2 小时后用户手动点击「更新订阅」重新拉取并唤醒活跃状态
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[srcId]);
  const manualRefresh=await api(`/api/subscriptions/${subId}/refresh`,{method:'POST',token:aliceToken,body:{}});
  assert.equal(manualRefresh.status,200);
  assert.equal(manualRefresh.data.refreshed,1);
  const v3Row=await app.db.query('SELECT version FROM sources WHERE id=$1',[srcId]);
  assert.equal(v3Row.rows[0].version,3);

  // 验证上游 ETag/304 条件拉取不升版本且清零失败计数；连续 HTTP 404 按 8h -> 24h -> 72h 指数退避
  await app.db.query("UPDATE subscriptions SET last_pulled_at=now() WHERE id=$1",[subId]);
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes', next_refresh_at=now()-interval '1 minute' WHERE id=$1",[srcId]);
  upstreamMode='notmod';
  const tick304=await app.runSchedulerTick();
  assert.equal(tick304.refreshed,1);
  const after304=(await app.db.query('SELECT version, consecutive_refresh_failures FROM sources WHERE id=$1',[srcId])).rows[0];
  assert.equal(after304.version,3);
  assert.equal(after304.consecutive_refresh_failures,0);

  upstreamMode='fail404';
  for (const [step, minHours] of [[1, 7], [2, 23], [3, 71]]) {
    await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes', next_refresh_at=now()-interval '1 minute' WHERE id=$1",[srcId]);
    const tickFail=await app.runSchedulerTick();
    assert.equal(tickFail.failed,1);
    const fr=(await app.db.query(`SELECT consecutive_refresh_failures AS f, extract(epoch from (next_refresh_at - now()))/3600 AS hrs FROM sources WHERE id=$1`,[srcId])).rows[0];
    assert.equal(fr.f,step);
    assert.ok(Number(fr.hrs) >= minHours, `step ${step} expected >=${minHours}h backoff, got ${fr.hrs}`);
  }
  upstreamMode='notmod';
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes', next_refresh_at=now()-interval '1 minute' WHERE id=$1",[srcId]);
  assert.equal((await app.runSchedulerTick()).refreshed,1);
  assert.equal((await app.db.query('SELECT consecutive_refresh_failures AS f FROM sources WHERE id=$1',[srcId])).rows[0].f,0);
  upstreamMode='ok';

  // 7. 运维后台管理：用户筛选/停用、来源强下架（阻止提供者自行上架）、订阅管理、维护模式
  const adminUsers=await api('/api/admin/users?authType=no_password',{token:adminToken});
  assert.equal(adminUsers.status,200);
  const adminSources=await api('/api/admin/sources?activity=active7d',{token:adminToken});
  assert.equal(adminSources.status,200);
  assert.ok(adminSources.data.items.some(s=>s.id===srcId));

  const takedown=await api(`/api/admin/sources/${srcId}/takedown`,{method:'POST',token:adminToken,body:{reason:'invalid',detail:'管理员测试下架'}});
  assert.equal(takedown.status,200);
  assert.equal((await api(`/api/sources/${srcId}`,{method:'PATCH',token:aliceToken,body:{enabled:true}})).status,403);
  assert.equal((await api(`/api/admin/sources/${srcId}/restore`,{method:'POST',token:adminToken,body:{enable:true}})).status,200);

  const adminSubs=await api('/api/admin/subscriptions?activity=active7d',{token:adminToken});
  assert.equal(adminSubs.status,200);
  assert.ok(adminSubs.data.items.some(s=>s.id===subId));

  // 开启维护模式 -> 拦截普通用户写请求，放行 GET 和 /sub/
  assert.equal((await api('/api/admin/settings',{method:'PUT',token:adminToken,body:{site:{maintenanceEnabled:true,maintenanceMessage:'维护测试'}}})).status,200);
  assert.equal((await api(`/api/sources/${srcId}`,{method:'PATCH',token:aliceToken,body:{title:'维护中不可改'}})).status,503);
  assert.equal((await api(newSubPath)).status,200);

  // 关闭维护模式，验证整源跟随（follow: true）和自选节点自动更新/清理
  assert.equal((await api('/api/admin/settings',{method:'PUT',token:adminToken,body:{site:{maintenanceEnabled:false,maintenanceMessage:''}}})).status,200);
  const followSub=await api('/api/subscriptions',{method:'POST',token:aliceToken,body:{
    title:'整源跟随测试',
    sources:[{id:srcId,version:3,follow:true}]
  }});
  assert.equal(followSub.status,201,JSON.stringify(followSub.data));
  const followRow=(await app.db.query('SELECT followed_source_ids, selected_sources FROM subscriptions WHERE id=$1',[followSub.data.id])).rows[0];
  assert.deepEqual(followRow.followed_source_ids,[srcId]);
  assert.equal(followRow.selected_sources[0].follow,true);
  assert.deepEqual(followRow.selected_sources[0].nodes,[]);
  const followPath=new URL(followSub.data.url).pathname;
  assert.deepEqual(parse((await api(followPath)).text).proxies.map(p=>p.server),['auto3.example']);

  // 上游新增节点并移除旧节点 -> 整源跟随订阅自动同步最新全量节点
  upstreamNodes=[
    {name:'自动刷新节点-v4-A',type:'ss',server:'auto4a.example',port:443,cipher:'aes-128-gcm',password:'pw4a'},
    {name:'自动刷新节点-v4-B',type:'ss',server:'auto4b.example',port:443,cipher:'aes-128-gcm',password:'pw4b'}
  ];
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[srcId]);
  const followRefresh=await api(`/api/subscriptions/${followSub.data.id}/refresh`,{method:'POST',token:aliceToken,body:{}});
  assert.equal(followRefresh.status,200);
  assert.equal(followRefresh.data.refreshed,1);
  assert.deepEqual(parse((await api(followPath)).text).proxies.map(p=>p.server).sort(),['auto4a.example','auto4b.example']);

  // 自选节点场景：一个节点改名（凭据相同 -> 自动更新），一个节点删除（自动清理，不保留 missing）
  const v4Nodes=normalizeNodes(JSON.stringify(upstreamNodes)).nodes;
  const pickSub=await api('/api/subscriptions',{method:'POST',token:aliceToken,body:{
    title:'自选更新清理测试',
    sources:[{id:srcId,version:4,follow:false,selected:v4Nodes.map(n=>n.id)}]
  }});
  assert.equal(pickSub.status,201,JSON.stringify(pickSub.data));
  const pickPath=new URL(pickSub.data.url).pathname;

  upstreamNodes=[
    {name:'自动刷新节点-v5-改名保留',type:'ss',server:'auto4a.example',port:443,cipher:'aes-128-gcm',password:'pw4a'}
  ];
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '130 minutes' WHERE id=$1",[srcId]);
  const pickRefresh=await api(`/api/subscriptions/${pickSub.data.id}/refresh`,{method:'POST',token:aliceToken,body:{}});
  assert.equal(pickRefresh.status,200);
  assert.equal(pickRefresh.data.prunedCount,1);
  assert.equal(pickRefresh.data.updatedCount,1);
  const pickProxies=parse((await api(pickPath)).text).proxies;
  assert.equal(pickProxies.length,1);
  assert.equal(pickProxies[0].name,'自动刷新节点-v5-改名保留');
  assert.equal(pickProxies[0].server,'auto4a.example');
  const pickDb=(await app.db.query('SELECT selected_sources FROM subscriptions WHERE id=$1',[pickSub.data.id])).rows[0];
  assert.equal(pickDb.selected_sources[0].nodes.length,1);
  assert.equal(pickDb.selected_sources[0].nodes[0].name,'自动刷新节点-v5-改名保留');

  // 8. 私密来源上传、私密共享（添加/撤销即生效）、!email-reset 提示、/api/bootstrap 合并响应与 gzip 压缩
  assert.equal((await api('/api/admin/settings',{method:'PUT',token:adminToken,body:{site:{registrationEnabled:true,requireEmail:false,maintenanceEnabled:false,maintenanceMessage:''}}})).status,200);
  const bobReg=await api('/api/auth/register',{method:'POST',body:{username:'bob_share',displayName:'鲍勃',password:'bob-password-123'}});
  assert.equal(bobReg.status,200);
  const bobToken=bobReg.data.token;
  const charlieReg=await api('/api/auth/register',{method:'POST',body:{username:'charlie_out',displayName:'查理',password:'charlie-password-123'}});
  assert.equal(charlieReg.status,200);
  const charlieToken=charlieReg.data.token;

  const privNode=[{name:'私密专属节点',type:'ss',server:'priv.example',port:443,cipher:'aes-128-gcm',password:'privpw'}];
  const privParsed=normalizeNodes(JSON.stringify(privNode));
  const privSig=createHash('sha256').update(JSON.stringify(privParsed.nodes)).digest('hex');
  const privTk=await api('/api/test-ticket',{method:'POST',token:aliceToken,body:{type:'publish',draft:{signature:privSig}}});
  const privSrc=await api('/api/sources',{method:'POST',token:aliceToken,body:{
    title:'爱丽丝私密源',configs:privNode,ticket:privTk.data.ticket,isPrivate:true,
    results:privParsed.nodes.map(n=>({id:n.id,outcome:'pass',delay:30,exitCountry:'JP'}))
  }});
  assert.equal(privSrc.status,201,JSON.stringify(privSrc.data));
  assert.equal(privSrc.data.isPrivate,true);
  const privId=privSrc.data.id;

  // 公开统计与非共享用户不可见
  assert.equal((await api('/api/catalog?mine=0',{token:charlieToken})).data.items.some(i=>i.id===privId),false);
  assert.equal((await api(`/api/sources/${privId}/nodes`,{token:charlieToken})).status,404);
  assert.equal((await api(`/api/sources/${privId}/details?version=1&page=0`,{token:charlieToken})).status,404);

  // 添加共享给 bob -> bob 可见并能整源跟随导出
  const addShare=await api(`/api/sources/${privId}/shares`,{method:'POST',token:aliceToken,body:{target:'@bob_share'}});
  assert.equal(addShare.status,201,JSON.stringify(addShare.data));
  const bobCat=await api('/api/catalog?mine=0',{token:bobToken});
  const bobPrivItem=bobCat.data.items.find(i=>i.id===privId);
  assert.ok(bobPrivItem);
  assert.equal(bobPrivItem.shared_with_me,true);
  const bobSub=await api('/api/subscriptions',{method:'POST',token:bobToken,body:{
    title:'鲍勃私密跟随',sources:[{id:privId,version:1,follow:true}]
  }});
  assert.equal(bobSub.status,201,JSON.stringify(bobSub.data));
  const bobSubPath=new URL(bobSub.data.url).pathname;
  assert.deepEqual(parse((await api(bobSubPath)).text).proxies.map(p=>p.server),['priv.example']);

  // 移除 bob 共享 -> /sub/:token 立即停止输出该私密来源节点
  const rmShare=await api(`/api/sources/${privId}/shares/${addShare.data.accountId}`,{method:'DELETE',token:aliceToken});
  assert.equal(rmShare.status,204);
  assert.deepEqual(parse((await api(bobSubPath)).text).proxies,[]);
  assert.equal((await api('/api/catalog?mine=0',{token:bobToken})).data.items.some(i=>i.id===privId),false);

  // /api/bootstrap 合并响应 + Accept-Encoding: gzip
  const bootRaw=await fetch(app.url+'/api/bootstrap',{headers:{Authorization:'Bearer '+aliceToken,'Accept-Encoding':'gzip'}});
  assert.equal(bootRaw.status,200);
  const bootJson=await bootRaw.json();
  assert.equal(bootJson.user.username,'alice_ops');
  assert.ok(Array.isArray(bootJson.catalog.items));
  assert.ok(Array.isArray(bootJson.subscriptions.items));
  assert.ok(Array.isArray(bootJson.ruleProfiles.items));
  assert.ok(Array.isArray(bootJson.favoriteProviderIds));
  assert.ok(Array.isArray(bootJson.defaultFilterKeywords));

  // !email-reset 账号密码登录返回友好找回提示
  await app.db.query("INSERT INTO accounts(username,display_name,email,password_hash) VALUES('reset_only','仅邮箱账号','resetonly@example.com','!email-reset')");
  const resetOnlyLogin=await api('/api/auth/login',{method:'POST',body:{username:'reset_only',password:'anything123'}});
  assert.equal(resetOnlyLogin.status,409);
  assert.match(resetOnlyLogin.data.error,/忘记密码|邮箱验证码/);

  // 9. 后台拉取趋势统计、HTML 邮件预览、Cloudflare R2 分发配置与 /api/client/release
  await new Promise(r=>setTimeout(r,80));
  const analytics=await api('/api/admin/analytics?days=7',{token:adminToken});
  assert.equal(analytics.status,200);
  assert.equal(analytics.data.series.length,7);
  assert.ok(analytics.data.totals.pulls >= 1);
  assert.ok(analytics.data.totals.uniquePullUsers >= 1);

  const mailPrev=await api('/api/admin/settings/email-preview?purpose=register',{token:adminToken});
  assert.equal(mailPrev.status,200);
  assert.match(mailPrev.data.html,/482916/);

  const saveRel=await api('/api/admin/settings',{
    method:'PUT',token:adminToken,
    body:{
      site:{siteTitle:'MCII 测试门户',siteName:'MCII 测试站',siteSubtitle:'实测共建',contactText:'ops@mcii.test'},
      clientRelease:{
        version:'0.2.5',
        releaseName:'MCII 桌面端 v0.2.5',
        notes:'支持从网页端获取更新和 Cloudflare R2 下载',
        distributionMode:'cloudflare',
        windowsUrl:'https://dl.example.com/MCII-Desktop-Windows-x64.exe',
        downloadLimitKbps:512,
        maxConcurrentDownloads:4
      }
    }
  });
  assert.equal(saveRel.status,200);
  const pubRel=await api('/api/client/release');
  assert.equal(pubRel.status,200);
  assert.equal(pubRel.data.version,'0.2.5');
  assert.equal(pubRel.data.distributionMode,'cloudflare');
  assert.equal(pubRel.data.windows.url,'https://dl.example.com/MCII-Desktop-Windows-x64.exe');
  const cfRedirect=await fetch(app.url+'/api/client/download/windows',{redirect:'manual'});
  assert.equal(cfRedirect.status,302);
  assert.equal(cfRedirect.headers.get('location'),'https://dl.example.com/MCII-Desktop-Windows-x64.exe');
});
