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
  const upload={configs:source,results,ticket:start.data.ticket,title:'完整来源测试'};
  assert.equal((await post('/api/sources',provider.token,{...upload,configs:source.slice(0,1)})).status,422);
  assert.equal((await post('/api/sources',provider.token,{...upload,results:results.slice(0,1)})).status,422);
  const published=await post('/api/sources',provider.token,upload);
  assert.equal(published.status,201,JSON.stringify(published.data));
  const id=published.data.id;
  const card=(await req('/api/catalog',{token:user.token})).data.items.find(row=>row.id===id);
  assert.deepEqual([card.node_count,card.provider_passed,card.provider_total,card.provider_country],[2,1,2,'CN']);
  const download=await req(`/api/sources/${id}/nodes`,{token:user.token});
  assert.equal(download.data.length,2);
  assert.ok(download.headers.get('x-fetched-at'));
  assert.equal((await req(`/api/sources/${id}/nodes`,{token:user.token,headers:{'If-None-Match':download.headers.get('etag')}})).status,304);
  assert.equal((await post(`/api/sources/${id}/refresh`,user.token,{})).status,429);
  const use=await post('/api/test-ticket',user.token,{type:'usage',sources:[{id,version:1}]});
  const reportPath=`/api/sources/${id}/reports`;
  assert.equal((await post(reportPath,user.token,{ticket:use.data.ticket,results})).status,200);
  assert.equal((await post(reportPath,user.token,{ticket:use.data.ticket,results})).status,409);
  const one=await post('/api/test-ticket',user.token,{type:'usage',sources:[{id,version:1}]});
  assert.equal((await post(reportPath,user.token,{ticket:one.data.ticket,results:[{...results[0],delay:78}]})).status,200);
  const detailPath=`/api/sources/${id}/details?version=1&page=0`;
  assert.equal((await req(detailPath)).status,401);
  const detail=await req(detailPath,{token:user.token});
  assert.equal(detail.status,200,JSON.stringify(detail.data));
  assert.equal(detail.data.nodes[0].provider.delay,42);
  assert.equal(detail.data.nodes[0].usage.delay,78);
  assert.equal(detail.data.nodes[1].usage.total,1);
  assert.deepEqual(detail.data.regions.map(({country,reporters,passed,failed})=>({country,reporters,passed,failed})),
    [{country:'CN',reporters:1,passed:1,failed:1}]);
  assert.ok(!JSON.stringify(detail.data).includes('127.0.0.1'));
  assert.ok(!JSON.stringify(detail.data).includes(userName));
  const plan={title:'本地组合',sources:[{id,version:1}],selected:[results[0].id]};
  const saved=await post('/api/subscriptions',user.token,plan);
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  const path=new URL(saved.data.url).pathname;
  assert.equal(parse((await req(path)).data).proxies.length,1);
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '11 minutes' WHERE id=$1",[id]);
  upstream=[...source,{...source[0],name:'新节点',server:'c.example'}];
  const changed=await post(`/api/sources/${id}/refresh`,user.token,{});
  assert.equal(changed.status,200,JSON.stringify(changed.data));
  assert.equal(changed.data.version,2);
  assert.equal((await req(detailPath,{token:user.token})).status,409);
  const newDetail=await req(detailPath.replace('version=1','version=2'),{token:user.token});
  assert.equal(newDetail.data.nodes[0].provider,null);
  assert.equal(newDetail.data.regions.length,0);
  assert.equal((await post('/api/subscriptions',user.token,plan)).status,409);
  const updated=await req(`/api/subscriptions/${saved.data.id}`,{method:'PUT',token:user.token,body:{...plan,sources:[{id,version:2}]}});
  assert.equal(updated.data.url,saved.data.url);
  const next=(await req(`/api/sources/${id}/nodes`,{token:user.token})).data;
  assert.equal(next.length,3);
  outage=true;
  await app.db.query("UPDATE sources SET fetched_at=now()-interval '11 minutes' WHERE id=$1",[id]);
  assert.equal((await post(`/api/sources/${id}/refresh`,user.token,{})).status,503);
  assert.equal((await req(`/api/sources/${id}/nodes`,{token:user.token})).data.length,3);
  // Verify the legacy bcrypt digest and both legacy token lengths can be used after a one-time import.
  const legacyHash=await bcrypt.hash(createHash('sha256').update('legacy-password').digest('base64').replace(/=+$/,''),10);
  const legacyName='legacy_'+suffix();
  await app.db.query('INSERT INTO accounts(username,display_name,password_hash) VALUES($1,$1,$2)',[legacyName,legacyHash]);
  assert.equal((await post('/api/auth/login',null,{username:legacyName,password:'legacy-password'})).status,200);
  const legacyToken=randomUUID().replace(/-/g,'');
  await app.db.query('UPDATE subscriptions SET token=$1 WHERE id=$2',[legacyToken,saved.data.id]);
  assert.equal((await req('/sub/'+legacyToken)).status,200);
  assert.equal((await req(`/api/sources/${id}`,{method:'DELETE',token:provider.token})).status,204);
  assert.equal((await req('/sub/'+legacyToken)).status,404);
});
