import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { createClient } from 'redis';
import bcrypt from 'bcryptjs';
import ipaddr from 'ipaddr.js';
import { countryOf, fetchUpstream, validatedUpstream } from './net.js';
import { exportYaml, HttpError, maxBody, normalizeNodes } from './nodes.js';

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const tokenFormat = /^[a-f0-9]{32}([a-f0-9]{32})?$/;
const hash = value => createHash('sha256').update(value).digest();
const tempToken = () => randomBytes(32).toString('hex');
const passwordBytes = password => hash(password).toString('base64').replace(/=+$/,'');
const tenMinutes = 600000;
const testTicketSeconds = 12 * 60 * 60;
const cutoff = testTicketSeconds * 1000;
const testWindow = 7;
const detailPageSize = 50;
const detailReporterLimit = 40;
const webFiles={
  '/':['index.html','text/html; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/web.js':['web.js','text/javascript; charset=utf-8']
};

const cardColumns = `s.id,s.title,s.kind,s.version,s.updated_at,s.fetched_at,
  cardinality(s.fingerprints)::int AS node_count,
  a.display_name AS provider,s.owner_id,
  s.provider_passed,s.provider_total,s.provider_tested_at,s.provider_country,s.provider_version`;

function text(value, max, label) {
  if (typeof value!=='string' || !value.trim() || value.trim().length>max) throw new HttpError(422,`${label}无效`);
  return value.trim();
}

async function bodyOf(req) {
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    size+=chunk.length;
    if (size > 2 * maxBody + 6 * 1024 * 1024) throw new HttpError(413,'请求内容过大');
    chunks.push(chunk);
  }
  try {
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || Array.isArray(body) || typeof body!=='object') throw new Error();
    return body;
  } catch { throw new HttpError(400,'请求格式有误'); }
}

function send(res, status, payload, headers={}) {
  res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store', ...headers });
  res.end(status===204 || status===304 ? undefined : JSON.stringify(payload));
}

function acceptsGzip(req) {
  return (req.headers['accept-encoding'] ?? '').split(',').some(entry=>{
    const [coding,quality]=entry.toLowerCase().split(';').map(part=>part.trim());
    return coding==='gzip' && (quality===undefined || /^q=/.test(quality) && Number(quality.slice(2))>0);
  });
}

function ipFor(req, trustedProxy) {
  const peer=req.socket.remoteAddress;
  const forwarded=req.headers['x-forwarded-for'];
  const normalized=ipaddr.isValid(peer || '') ? ipaddr.process(peer).toString() : '';
  // Deploy with an explicitly trusted immediate proxy that overwrites X-Forwarded-For.
  if (normalized===trustedProxy && typeof forwarded==='string' && ipaddr.isValid(forwarded.trim())) return forwarded.trim();
  return peer;
}

function checkedResults(value, ids, full) {
  if (!Array.isArray(value) || !value.length || value.length>ids.length) throw new HttpError(422,'缺少有效测试结果');
  const allowed=new Set(ids);
  const seen=new Set();
  let passed=0;
  const samples={};
  for (const entry of value) {
    if (!entry || !allowed.has(entry.id) || seen.has(entry.id) || !['pass','fail','timeout'].includes(entry.outcome)) {
      throw new HttpError(422,'测试结果与当前节点列表不一致');
    }
    seen.add(entry.id);
    if (entry.outcome==='pass') passed++;
    const delay=entry.outcome==='pass' && Number.isInteger(entry.delay) && entry.delay>=0 && entry.delay<=60000 ? entry.delay : undefined;
    samples[entry.id]={outcome:entry.outcome,...(delay!==undefined && {delay})};
  }
  if (full && seen.size!==allowed.size) throw new HttpError(422,'发布前请完成全部节点的自测');
  return { passed, total:seen.size, failed:seen.size-passed, samples };
}

export async function startServer(options={}) {
  const host=options.host ?? process.env.MCII_LISTEN_HOST ?? '127.0.0.1';
  const port=options.port ?? Number(process.env.MCII_PORT || 8764);
  const countryOverride=options.testCountry ?? process.env.MCII_LOCAL_TEST_COUNTRY;
  if (countryOverride && (host!=='127.0.0.1' || countryOverride!=='CN')) throw new Error('测试地区覆盖只可用于 IPv4 本机监听');
  const publicOrigin=options.publicOrigin ?? process.env.MCII_PUBLIC_ORIGIN ?? null;
  const fetchSource=options.fetchSource ?? fetchUpstream;
  const serveWeb=options.serveWeb===true && host==='127.0.0.1';
  const db=new Pool({
    connectionString:options.databaseUrl ?? process.env.MCII_DATABASE_URL ?? 'postgresql://mcii:mcii-local-db-password@127.0.0.1:55432/mcii',
    max:6, connectionTimeoutMillis:5000, statement_timeout:10000
  });
  db.on('error',()=>console.error('PostgreSQL idle connection failed'));
  const cache=createClient({ url:options.redisUrl ?? process.env.MCII_REDIS_URL ?? 'redis://127.0.0.1:56379',
    disableOfflineQueue:true, socket:{ connectTimeout:3000, reconnectStrategy:false } });
  cache.on('error',()=>console.error('Redis connection failed'));
  try {
    await db.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
    await cache.connect();
  } catch (error) { await db.end(); if (cache.isOpen) await cache.close(); throw error; }
  const prefix=options.cachePrefix ?? 'mcii-next:';
  const key=(...parts)=>prefix+parts.join(':');
  const get=(...parts)=>cache.get(key(...parts));
  const invalidate=()=>cache.incr(key('catalog-revision'));
  const dummyHash=await bcrypt.hash(passwordBytes(tempToken()),10);
  let refreshing=0;

  async function throttle(parts, limit, seconds) {
    const bucket=key(...parts);
    const count=await cache.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
      {keys:[bucket],arguments:[String(seconds)]});
    if (count>limit) throw new HttpError(429,'操作太频繁，请稍后重试');
  }

  async function accountFor(req) {
    const match=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/);
    if (!match) throw new HttpError(401,'请先登录');
    const result=await db.query(`SELECT a.id,a.username,a.display_name FROM sessions t JOIN accounts a ON a.id=t.account_id
      WHERE t.token_hash=$1 AND t.expires_at>now() AND a.enabled`,[hash(match[1])]);
    if (!result.rowCount) throw new HttpError(401,'登录已过期');
    return result.rows[0];
  }

  async function acquireTicket(user, req, type, input) {
    const country=countryOverride ?? countryOf(ipFor(req,process.env.MCII_TRUSTED_PROXY));
    if (country!=='CN') throw new HttpError(403,'公共测试回报需要从中国大陆网络提交');
    await throttle(['ticket', user.id],30,600);
    const value={ user:user.id, country, type, issued:Date.now() };
    if (type==='usage') {
      if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length>30) throw new HttpError(422,'请选择要测试的来源');
      for (const source of input.sources) {
        if (!uuid.test(source?.id ?? '') || !Number.isSafeInteger(source.version) || source.version<1) throw new HttpError(422,'来源版本有误');
      }
      value.sources=Object.fromEntries(input.sources.map(s=>[s.id,s.version]));
    }
    const ticket=tempToken();
    if (type==='publish') {
      if (!/^[a-f0-9]{64}$/.test(input.draft?.signature ?? '')) throw new HttpError(422,'请先读取要发布的节点');
      value.signature=input.draft.signature;
      value.upstream=input.draft.upstream==null ? null : validatedUpstream(input.draft.upstream).href;
    }
    await cache.set(key('ticket',ticket),JSON.stringify(value),{EX:testTicketSeconds});
    return {ticket,country};
  }

  async function readTicket(user, type, ticket) {
    if (!/^[a-f0-9]{64}$/.test(ticket ?? '')) throw new HttpError(422,'请先在本机测试');
    const raw=await get('ticket',ticket);
    if (!raw) throw new HttpError(422,'测试凭证已过期，请重新测试');
    const record=JSON.parse(raw);
    if (record.user!==user.id || record.type!==type || Date.now()-record.issued>cutoff) throw new HttpError(422,'测试凭证无效');
    return record;
  }

  async function listSources(url, user) {
    const mine=url.searchParams.get('mine')==='1';
    const after=url.searchParams.get('after');
    if (after && (!/^\d{4}-\d\d-\d\dT[\d:.]+Z\|[a-f0-9-]+$/.test(after) || !uuid.test(after.split('|')[1]) || isNaN(Date.parse(after.split('|')[0])))) {
      throw new HttpError(422,'目录游标无效');
    }
    const epoch=await get('catalog-revision') || '0';
    const path=key('catalog',epoch,mine ? user.id : 'all',after || 'first');
    const cached=await cache.get(path);
    if (cached) return JSON.parse(cached);
    const [timestamp,lastId]=after?.split('|') ?? [];
    const {rows}=await db.query(`WITH page AS (
      SELECT ${cardColumns},to_char(s.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM sources s JOIN accounts a ON a.id=s.owner_id
      WHERE s.enabled AND a.enabled AND ($1::bigint IS NULL OR s.owner_id=$1)
        AND ($2::timestamptz IS NULL OR (s.updated_at,s.id)<($2,$3::uuid))
      ORDER BY s.updated_at DESC,s.id DESC LIMIT 25)
      SELECT p.*,r.reporters,r.passed,r.failed FROM page p LEFT JOIN LATERAL (
        SELECT count(*)::int AS reporters,coalesce(sum(q.passed),0)::int AS passed,coalesce(sum(q.failed),0)::int AS failed
        FROM usage_reports q WHERE q.source_id=p.id AND q.source_version=p.version AND q.tested_at>now()-interval '${testWindow} days'
      ) r ON true ORDER BY p.updated_at DESC,p.id DESC`,[mine ? user.id : null,timestamp ?? null,lastId ?? null]);
    const items=rows.slice(0,24);
    const last=items.at(-1);
    const result={items,next:rows.length>24 ? `${last.cursor_time}|${last.id}` : null};
    await cache.set(path,JSON.stringify(result),{EX:30});
    return result;
  }

  async function sourceRow(id) {
    const {rows}=await db.query(`SELECT s.id,s.owner_id,s.version,s.kind,s.upstream_url,s.fetched_at
      FROM sources s JOIN accounts a ON a.id=s.owner_id WHERE s.id=$1 AND s.enabled AND a.enabled`,[id]);
    if (!rows.length) throw new HttpError(404,'来源已下架或不存在');
    return rows[0];
  }

  async function sourceDetails(id,url) {
    const page=Number(url.searchParams.get('page') ?? 0);
    const version=Number(url.searchParams.get('version'));
    if (!Number.isInteger(page) || page<0 || page>=1000 || !Number.isInteger(version) || version<1) {
      throw new HttpError(422,'来源版本或页码无效');
    }
    const start=page*detailPageSize+1;
    const {rows:[source]}=await db.query(`SELECT ${cardColumns},
      CASE WHEN s.provider_version=s.version THEN
        (SELECT jsonb_object_agg(k,s.provider_nodes->k) FROM unnest(s.fingerprints[$2:$3]) AS keys(k)
         WHERE s.provider_nodes ? k) END AS provider_nodes,
      s.fingerprints[$2:$3] AS nodes
      FROM sources s JOIN accounts a ON a.id=s.owner_id WHERE s.id=$1 AND s.enabled AND a.enabled`,
      [id,start,start+detailPageSize-1]);
    if (!source) throw new HttpError(404,'来源已下架或不存在');
    if (source.version!==version) throw new HttpError(409,'来源已更新，请重新打开详情');
    const {nodes,provider_nodes,...card}=source;
    const reports=db.query(`SELECT country,count(*)::int AS reporters,
        coalesce(sum(passed),0)::int AS passed,coalesce(sum(failed),0)::int AS failed,
        date_trunc('day',max(tested_at) AT TIME ZONE 'UTC')::date::text AS last_day
      FROM usage_reports WHERE source_id=$1 AND source_version=$2 AND tested_at>now()-interval '${testWindow} days'
      GROUP BY country ORDER BY reporters DESC`,[id,version]);
    const metrics=db.query(`WITH recent AS MATERIALIZED (
        SELECT node_results FROM usage_reports
        WHERE source_id=$1 AND source_version=$2 AND tested_at>now()-interval '${testWindow} days'
        ORDER BY tested_at DESC LIMIT ${detailReporterLimit}
      ), samples AS (
        SELECT k, node_results->k AS result FROM recent CROSS JOIN unnest($3::text[]) AS ids(k)
        WHERE node_results ? k
      )
      SELECT k AS id,count(*)::int AS total,
        count(*) FILTER (WHERE result->>'outcome'='pass')::int AS passed,
        round(avg((result->>'delay')::int))::int AS delay
      FROM samples GROUP BY k`,[id,version,nodes]);
    const [{rows:regions},{rows:observations}]=await Promise.all([reports,metrics]);
    const usersByNode=new Map(observations.map(item=>[item.id,item]));
    return {...card,regions,sampleLimit:detailReporterLimit,nodes:nodes.map(nodeId=>({
      id:nodeId,provider:provider_nodes?.[nodeId] ?? null,usage:usersByNode.get(nodeId) ?? null
    }))};
  }

  async function refreshSource(source, user) {
    if (source.kind==='list') throw new HttpError(409,'此来源为上传的节点列表，由提供者发布新版');
    if (Date.now()-new Date(source.fetched_at).getTime() < tenMinutes) {
      throw new HttpError(429,'距离上次拉取未满 10 分钟');
    }
    if (refreshing>=2) throw new HttpError(429,'服务器已有拉取任务，请稍后再试');
    await throttle(['refresh',user.id],10,600);
    const refreshId=randomUUID();
    const claim=await db.query(`UPDATE sources SET refresh_started_at=now(),refresh_id=$2
       WHERE id=$1 AND fetched_at<=now()-interval '10 minutes'
        AND (refresh_started_at IS NULL OR refresh_started_at<=now()-interval '60 seconds')
        AND version=$3 AND enabled`,[source.id,refreshId,source.version]);
    if (!claim.rowCount) throw new HttpError(429,'这个来源刚刚拉取过或正在拉取');
    refreshing++;
    try {
      const canonical=JSON.stringify(normalizeNodes(await fetchSource(source.upstream_url)).nodes);
      const nodes=JSON.parse(canonical);
      const packed=await zip(canonical);
      const {rows}=await db.query(`UPDATE sources SET body=$3,fingerprints=$4,
        version=version+CASE WHEN body=$3 THEN 0 ELSE 1 END,
        updated_at=CASE WHEN body=$3 THEN updated_at ELSE now() END,
        fetched_at=now(),refresh_id=NULL,refresh_started_at=NULL
        WHERE id=$1 AND refresh_id=$2 AND version=$5 AND enabled
        RETURNING id,version,fetched_at`,[source.id,refreshId,packed,nodes.map(n=>n.id),source.version]);
      if (!rows.length) throw new HttpError(409,'来源已变更，请重新打开');
      await invalidate();
      return rows[0];
    } catch (error) {
      // The last good body stays available. Keep a short cooldown on transient upstream failures.
      await db.query('UPDATE sources SET refresh_id=NULL WHERE id=$1 AND refresh_id=$2',[source.id,refreshId]);
      throw error;
    } finally { refreshing--; }
  }

  async function handle(req,res) {
    const url=new URL(req.url,'http://localhost');
    const method=req.method;
    const path=url.pathname;
    if (serveWeb && method==='GET' && Object.hasOwn(webFiles,path)) {
      const [file,contentType]=webFiles[path];
      const content=await readFile(new URL('../ui/'+file,import.meta.url));
      res.writeHead(200,{'Content-Type':contentType,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      return res.end(content);
    }
    if (path==='/healthz' && method==='GET') {
      await db.query('SELECT 1'); await cache.ping();
      return send(res,200,{ok:true});
    }
    if (path.startsWith('/sub/') && ['GET','HEAD'].includes(method)) {
      const token=path.slice(5);
      if (!tokenFormat.test(token)) throw new HttpError(404,'订阅链接无效');
      const {rows}=await db.query(`SELECT s.body FROM subscriptions s JOIN accounts a ON a.id=s.owner_id
        WHERE s.token=$1 AND a.enabled AND NOT EXISTS (
          SELECT 1 FROM unnest(s.source_ids) AS referenced(id)
          LEFT JOIN sources src ON src.id=referenced.id LEFT JOIN accounts owner ON owner.id=src.owner_id
          WHERE NOT coalesce(src.enabled AND owner.enabled,false))`,[token]);
      if (!rows.length) throw new HttpError(404,'订阅不存在或引用的来源已下架');
      const compressed=acceptsGzip(req);
      res.writeHead(200,{'Content-Type':'text/yaml; charset=utf-8','Cache-Control':'private, no-store',Vary:'Accept-Encoding',
        ...(compressed && {'Content-Encoding':'gzip'})});
      if (method==='HEAD') return res.end();
      return res.end(compressed ? rows[0].body : await unzip(rows[0].body));
    }
    if (method==='POST' && ['/api/auth/register','/api/auth/login'].includes(path)) {
      const input=await bodyOf(req);
      const name=text(input.username,254,'账号').toLowerCase();
      await throttle(['auth-overall'],120,60);
      await throttle(['auth-account',hash(name).toString('hex')],25,900);
      if (typeof input.password!=='string' || Buffer.byteLength(input.password)>1024 || !input.password) throw new HttpError(422,'密码无效');
      let account;
      if (path.endsWith('/register')) {
        if (!/^[a-z0-9_.-]{3,32}$/.test(name) || Buffer.byteLength(input.password)<8) throw new HttpError(422,'账号需为 3–32 个字母、数字或 ._-，密码至少 8 字节');
        const display=text(input.displayName || name,48,'显示名');
        const {rows}=await db.query(`INSERT INTO accounts (username,display_name,password_hash) VALUES($1,$2,$3)
          ON CONFLICT DO NOTHING RETURNING id,username,display_name`,[name,display,await bcrypt.hash(passwordBytes(input.password),10)]);
        if (!rows.length) throw new HttpError(409,'账号已存在');
        account=rows[0];
      } else {
        const {rows}=await db.query('SELECT id,username,display_name,enabled,password_hash FROM accounts WHERE username=$1 OR email=$1 ORDER BY (username=$1) DESC LIMIT 1',[name]);
        const stored=rows[0];
        const ok=await bcrypt.compare(passwordBytes(input.password),stored?.password_hash || dummyHash).catch(()=>false);
        if (!ok || !stored?.enabled || !stored.password_hash) throw new HttpError(401,'账号或密码不正确');
        const {id,username,display_name}=stored;
        account={id,username,display_name};
      }
      await db.query('DELETE FROM sessions WHERE expires_at<=now() AND account_id=$1',[account.id]);
      const session=tempToken();
      await db.query(`INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '30 days')`,[hash(session),account.id]);
      return send(res,200,{token:session,user:account});
    }
    const user=await accountFor(req);
    if (path==='/api/me' && method==='GET') return send(res,200,user);
    if (path==='/api/auth/logout' && method==='POST') {
      await db.query('DELETE FROM sessions WHERE token_hash=$1',[hash(req.headers.authorization.slice(7))]);
      return send(res,204);
    }
    if (path==='/api/catalog' && method==='GET') return send(res,200,await listSources(url,user));
    if (path==='/api/test-ticket' && method==='POST') {
      const input=await bodyOf(req);
      if (!['publish','usage'].includes(input.type)) throw new HttpError(422,'测试用途无效');
      return send(res,200,await acquireTicket(user,req,input.type,input));
    }
    const sourceMatch=path.match(/^\/api\/sources\/([a-f0-9-]+)(?:\/(nodes|details|refresh|reports))?$/);
    if ((path==='/api/sources' && method==='POST') || (sourceMatch && uuid.test(sourceMatch[1]) && !sourceMatch[2] && method==='PUT')) {
      await throttle(['publish',user.id],15,600);
      const existing=sourceMatch ? await sourceRow(sourceMatch[1]) : null;
      if (existing && existing.owner_id!==user.id) throw new HttpError(403,'只有提供者可以更新来源');
      const input=await bodyOf(req);
      const ticket=await readTicket(user,'publish',input.ticket);
      const title=text(input.title,80,'来源名称');
      if (!Array.isArray(input.configs)) throw new HttpError(422,'缺少节点内容');
      const {nodes}=normalizeNodes(JSON.stringify(input.configs));
      const serialized=JSON.stringify(nodes);
      if (ticket.signature!==hash(serialized).toString('hex')) throw new HttpError(422,'节点列表已变化，请重新测试');
      const results=checkedResults(input.results,nodes.map(n=>n.id),true);
      if (!results.passed) throw new HttpError(422,'至少有一个节点在自测中通过才能发布');
      if (!await cache.del(key('ticket',input.ticket))) throw new HttpError(409,'测试凭证已经使用');
      const packed=await zip(serialized);
      const args=[existing?.id ?? randomUUID(),user.id,title,ticket.upstream ? 'url':'list',ticket.upstream,packed,nodes.map(n=>n.id),results.passed,results.total,ticket.country,JSON.stringify(results.samples)];
      const write=existing
        ? await db.query(`UPDATE sources SET title=$3,kind=$4,upstream_url=$5,body=$6,fingerprints=$7,
          version=version+1,updated_at=now(),fetched_at=now(),provider_passed=$8,provider_total=$9,
          provider_country=$10,provider_nodes=$11,provider_tested_at=now(),provider_version=version+1,refresh_id=NULL,refresh_started_at=NULL
          WHERE id=$1 AND owner_id=$2 AND enabled AND version=$12 RETURNING id,version`,[...args,existing.version])
        : await db.query(`INSERT INTO sources(id,owner_id,title,kind,upstream_url,body,fingerprints,provider_passed,provider_total,provider_country,provider_nodes,provider_tested_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) RETURNING id,version`,args);
      if (!write.rowCount) throw new HttpError(409,'来源已变更，请重试');
      await invalidate();
      return send(res,existing ? 200:201,write.rows[0]);
    }
    if (sourceMatch && uuid.test(sourceMatch[1])) {
      const id=sourceMatch[1];
      const action=sourceMatch[2];
      if (method==='DELETE' && !action) {
        const result=await db.query('UPDATE sources SET enabled=false,updated_at=now() WHERE id=$1 AND owner_id=$2 AND enabled',[id,user.id]);
        if (!result.rowCount) throw new HttpError(404,'来源不存在或不属于你');
        await invalidate();
        return send(res,204);
      }
      if (method==='GET' && action==='details') return send(res,200,await sourceDetails(id,url));
      if (method==='GET' && action==='nodes') {
        const previous=(req.headers['if-none-match'] ?? '').match(/^"([a-f0-9-]+)-(\d{1,10})"$/);
        const knownVersion=previous?.[1]===id ? Number(previous[2]) : null;
        const {rows:[source]}=await db.query(`SELECT s.id,s.version,s.fetched_at,
          CASE WHEN s.version=$2::bigint THEN NULL ELSE s.body END AS body
          FROM sources s JOIN accounts a ON a.id=s.owner_id
          WHERE s.id=$1 AND s.enabled AND a.enabled`,[id,knownVersion]);
        if (!source) throw new HttpError(404,'来源已下架或不存在');
        const etag=`"${source.id}-${source.version}"`;
        const headers={ETag:etag,'X-Fetched-At':source.fetched_at.toISOString(),'X-Source-Version':String(source.version),Vary:'Accept-Encoding'};
        if (source.body===null) return send(res,304,null,headers);
        const compressed=acceptsGzip(req);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'private, no-cache',...headers,...(compressed ? {'Content-Encoding':'gzip'} : {})});
        return res.end(compressed ? source.body : await unzip(source.body));
      }
      if (method==='POST' && action==='refresh') return send(res,200,await refreshSource(await sourceRow(id),user));
      if (method==='POST' && action==='reports') {
        const source=await sourceRow(id);
        if (source.owner_id===user.id) throw new HttpError(409,'提供者自测和使用者回报分开统计');
        const input=await bodyOf(req);
        const ticket=await readTicket(user,'usage',input.ticket);
        if (ticket.sources[id]!==source.version) throw new HttpError(409,'来源已更新，请拉取新版再测');
        const {rows:[current]}=await db.query('SELECT fingerprints FROM sources WHERE id=$1 AND version=$2 AND enabled',[id,source.version]);
        if (!current) throw new HttpError(409,'来源已更新，请拉取新版再测');
        const {samples,...results}=checkedResults(input.results,current.fingerprints,false);
        const claim=await cache.set(key('reported',input.ticket,id),'1',{NX:true,EX:testTicketSeconds});
        if (!claim) throw new HttpError(409,'这份测试已经回报');
        try {
          await db.query(`INSERT INTO usage_reports AS previous(source_id,account_id,source_version,passed,failed,tested_at,country,node_results)
           VALUES($1,$2,$3,$4,$5,now(),$6,$7) ON CONFLICT(source_id,account_id) DO UPDATE SET
           source_version=excluded.source_version,tested_at=excluded.tested_at,country=excluded.country,
           passed=excluded.passed+CASE WHEN previous.source_version=excluded.source_version AND previous.node_results<>'{}' THEN
             previous.passed-(SELECT count(*) FROM jsonb_object_keys(excluded.node_results) AS updated(id) WHERE previous.node_results->id->>'outcome'='pass') ELSE 0 END,
           failed=excluded.failed+CASE WHEN previous.source_version=excluded.source_version AND previous.node_results<>'{}' THEN
             previous.failed-(SELECT count(*) FROM jsonb_object_keys(excluded.node_results) AS updated(id) WHERE previous.node_results->id->>'outcome' IN ('fail','timeout')) ELSE 0 END,
           node_results=CASE WHEN previous.source_version=excluded.source_version THEN previous.node_results || excluded.node_results ELSE excluded.node_results END
           WHERE previous.source_version<=excluded.source_version`,
           [id,user.id,source.version,results.passed,results.failed,ticket.country,JSON.stringify(samples)]);
        } catch (error) {
          await cache.del(key('reported',input.ticket,id)); throw error;
        }
        // Other users' card summaries catch up within the directory TTL.
        return send(res,200,{...results,country:ticket.country});
      }
    }
    const subMatch=path.match(/^\/api\/subscriptions(?:\/([a-f0-9-]+))?$/);
    if (subMatch && (!subMatch[1] || uuid.test(subMatch[1]))) {
      const id=subMatch[1];
      const origin=publicOrigin ?? `http://127.0.0.1:${http.address().port}`;
      if (method==='GET' && !id) {
        const {rows}=await db.query('SELECT id,title,token,updated_at,source_ids,source_versions FROM subscriptions WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 200',[user.id]);
        return send(res,200,{items:rows.map(row=>({...row,url:`${origin}/sub/${row.token}`}))});
      }
      if (method==='DELETE' && id) {
        if (!(await db.query('DELETE FROM subscriptions WHERE id=$1 AND owner_id=$2',[id,user.id])).rowCount) throw new HttpError(404,'订阅不存在');
        return send(res,204);
      }
      if ((method==='POST' && !id) || (method==='PUT' && id)) {
        const input=await bodyOf(req);
        const title=text(input.title,80,'组合名称');
        if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length>30 || !Array.isArray(input.selected)
          || !input.selected.length || input.selected.length>50000) throw new HttpError(422,'请选择来源和需要导出的节点');
        const wanted=new Map();
        for (const s of input.sources) {
          if (!uuid.test(s?.id ?? '') || !Number.isInteger(s.version) || s.version<1 || wanted.has(s.id)) throw new HttpError(422,'来源版本有误');
          wanted.set(s.id,s.version);
        }
        const ids=[...wanted.keys()];
        const {rows}=await db.query(`SELECT s.id,s.version,s.body FROM sources AS s JOIN accounts a ON a.id=s.owner_id
          WHERE s.id=ANY($1::uuid[]) AND s.enabled AND a.enabled`,[ids]);
        if (rows.length!==ids.length || rows.some(s=>wanted.get(s.id)!==s.version)) throw new HttpError(409,'来源已更新或下架，重新拉取后再保存');
        const selected=new Set(input.selected);
        if (selected.size!==input.selected.length || [...selected].some(key=>typeof key!=='string' || !/^[a-f0-9]{64}$/.test(key))) throw new HttpError(422,'节点选择无效');
        const configs=[];
        for (const row of rows) {
          for (const node of JSON.parse(await unzip(row.body))) {
            if (selected.delete(node.id)) configs.push(node.config);
          }
        }
        if (selected.size) throw new HttpError(422,'组合中包含已经移除的节点');
        const packed=await zip(exportYaml(configs));
        const params=[id ?? randomUUID(),user.id,title,packed,ids,[...wanted.values()]];
        const result=id
          ? await db.query(`UPDATE subscriptions SET title=$3,body=$4,source_ids=$5,source_versions=$6,updated_at=now()
               WHERE id=$1 AND owner_id=$2 RETURNING id,title,token,updated_at`,params)
          : await db.query(`INSERT INTO subscriptions(id,owner_id,title,body,source_ids,source_versions,token)
               VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,title,token,updated_at`,[...params,tempToken()]);
        if (!result.rowCount) throw new HttpError(404,'订阅不存在');
        const row=result.rows[0];
        return send(res,id ? 200:201,{...row,url:`${origin}/sub/${row.token}`});
      }
    }
    throw new HttpError(404,'接口不存在');
  }

  const http=createServer((req,res)=>handle(req,res).catch(error=>{
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof HttpError) return send(res,error.status,{error:error.message});
    console.error('Request failed',error.code ?? error.name);
    send(res,503,{error:'服务暂时不可用'});
  }));
  http.requestTimeout=35000;
  try {
    await new Promise((resolve,reject)=>{ http.once('error',reject); http.listen(port,host,resolve); });
  } catch (error) { await Promise.allSettled([db.end(),cache.close()]); throw error; }
  return { url:`http://${host}:${http.address().port}`, db, async close() {
    await new Promise(resolve=>http.close(resolve));
    await Promise.allSettled([cache.close(),db.end()]);
  }};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const server=await startServer();
  console.log(`MCII API listening on ${server.url}`);
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>server.close().then(()=>process.exit(0)));
}
