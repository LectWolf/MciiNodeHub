import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpError } from './nodes.js';
import { unsealAppSecrets } from './crypto.js';

const providers={
  github:{
    label:'GitHub', authorize:'https://github.com/login/oauth/authorize',
    token:'https://github.com/login/oauth/access_token', user:'https://api.github.com/user', scope:'read:user'
  },
  linuxdo:{
    label:'LINUX DO', authorize:'https://connect.linux.do/oauth2/authorize',
    token:'https://connect.linux.do/oauth2/token', user:'https://connect.linux.do/api/user', scope:'openid profile'
  }
};
const lifetime=300;
const secretPattern=/^[a-f0-9]{64}$/;
const secret=()=>randomBytes(32).toString('hex');
const digest=value=>createHash('sha256').update(value).digest('base64url');

function browserPage(res,status,title,content,cookie,variant='info') {
  const badgeGlyph = variant === 'ok' ? '✓' : variant === 'error' ? '!' : '•';
  res.writeHead(status,{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...(cookie && {'Set-Cookie':cookie})
  });
  res.end(`<!doctype html><html lang="zh-CN" data-theme="system"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · MCII 节点共享</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/portal.css?v=105"></head><body class="oauth-body"><main class="access-card is-${variant}"><div class="access-brand"><img src="/assets/mcii-logo-mark.svg" alt="" width="32" height="32"><span>MCII 节点共享</span></div><div class="access-badge" aria-hidden="true">${badgeGlyph}</div><h1>${title}</h1><div class="access-desc">${content}</div><a class="access-home-link" href="/">返回首页</a></main></body></html>`);
}

async function pairingCode(req) {
  let body='';
  for await (const chunk of req) {
    body+=chunk.toString('utf8');
    if (body.length>256) throw new HttpError(413,'授权请求过大');
  }
  return new URLSearchParams(body).get('code')?.trim() ?? '';
}

function detectImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  return null;
}

function avatarPathFor(account) {
  if (account?.avatar_version > 0 || account?.avatar) {
    return `/api/avatars/${account.id}?v=${Math.max(1, Number(account.avatar_version || 1))}`;
  }
  return null;
}

function extractAvatarUrl(providerKey, user) {
  if (providerKey === 'github') {
    const raw = typeof user.avatar_url === 'string' ? user.avatar_url.trim() : '';
    if (!raw.startsWith('https://')) return '';
    try {
      const u = new URL(raw);
      u.searchParams.set('s', '96');
      return u.toString();
    } catch { return raw; }
  }
  if (typeof user.avatar_url === 'string' && user.avatar_url.trim().startsWith('https://')) {
    return user.avatar_url.trim();
  }
  if (typeof user.avatar_template === 'string' && user.avatar_template.trim()) {
    let tpl = user.avatar_template.trim().replaceAll('{size}', '96');
    if (tpl.startsWith('/')) tpl = 'https://linux.do' + tpl;
    return tpl.startsWith('https://') ? tpl : '';
  }
  return '';
}

async function fetchOAuthAvatar(fetcher, avatarUrl) {
  if (!avatarUrl) return null;
  try {
    const res = await fetcher(avatarUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': 'MciiNodeHub', Accept: 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5' }
    });
    if (!res?.ok) return null;
    const contentLen = Number(res.headers?.get?.('content-length') || 0);
    if (contentLen > 256 * 1024) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 256 * 1024) return null;
    const mime = detectImageMime(buf);
    if (!mime) return null;
    return { bytes: buf, mime };
  } catch {
    return null;
  }
}

async function exchange(fetcher,providerKey,provider,credentials,draft,code) {
  const form=new URLSearchParams({
    grant_type:'authorization_code',code,redirect_uri:draft.callback,client_id:credentials.id,
    client_secret:credentials.secret,code_verifier:draft.verifier
  });
  const headers={Accept:'application/json','User-Agent':'MciiNodeHub'};
  const options={redirect:'error',signal:AbortSignal.timeout(10000)};
  const token=await fetcher(provider.token,{...options,method:'POST',body:form,headers});
  if (!token.ok) throw new Error('token exchange');
  const {access_token}=await token.json();
  if (typeof access_token!=='string' || !access_token) throw new Error('missing token');
  const profile=await fetcher(provider.user,{...options,headers:{...headers,Authorization:'Bearer '+access_token}});
  if (!profile.ok) throw new Error('profile lookup');
  const user=await profile.json();
  if (user.active===false || user.silenced===true) throw new HttpError(403,'第三方账号暂不可用于登录');
  const id=user.id ?? user.sub;
  const subject=typeof id==='string' || Number.isSafeInteger(id) ? String(id) : '';
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(subject)) throw new Error('invalid profile id');
  const display=[user.name,user.login,user.username].find(value=>typeof value==='string'&&value.trim());
  const avatar=await fetchOAuthAvatar(fetcher,extractAvatarUrl(providerKey,user));
  return {
    subject,
    display:display?.trim().slice(0,48) || provider.label,
    avatarBase64:avatar?.bytes ? avatar.bytes.toString('base64') : null,
    avatarMime:avatar?.mime ?? null
  };
}

async function resolveIdentity(db,provider,profile,ownerId) {
  const avatarBytes=profile.avatarBase64 ? Buffer.from(profile.avatarBase64,'base64') : null;
  const client=await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[provider+':'+profile.subject]);
    let {rows:[account]}=await client.query(`SELECT a.id,a.username,a.display_name,a.email,a.avatar,a.avatar_bytes,a.avatar_version,a.enabled,a.email_verified_at,a.password_hash
      FROM account_identities i JOIN accounts a ON a.id=i.account_id WHERE i.provider=$1 AND i.subject=$2`,[provider,profile.subject]);
    if (ownerId) {
      if (account && account.id!==ownerId) throw new HttpError(409,'该第三方账号已绑定其他 MCII 账号');
      ({rows:[account]}=await client.query('SELECT id,username,display_name,email,avatar,avatar_bytes,avatar_version,enabled,is_admin,email_verified_at,password_hash FROM accounts WHERE id=$1 FOR UPDATE',[ownerId]));
      if (!account?.enabled) throw new HttpError(403,'账号不可用');
      if (account.is_admin) throw new HttpError(403,'管理员入口使用账号密码');
    }
    if (!account) {
      const username=(provider==='github' ? 'gh-' : 'ld-')+randomBytes(10).toString('hex');
      const hasAvatar=Boolean(avatarBytes);
      ({rows:[account]}=await client.query(`INSERT INTO accounts(username,display_name,password_hash,avatar_bytes,avatar_mime,avatar_version)
        VALUES($1,$2,'!oauth',$3,$4,$5) RETURNING id,username,display_name,email,avatar,avatar_bytes,avatar_version,enabled,email_verified_at,password_hash`,
        [username,profile.display,avatarBytes,profile.avatarMime,hasAvatar ? 1 : 0]));
    } else if (!ownerId) {
      const needAvatar=!account.avatar && !account.avatar_bytes && Boolean(avatarBytes);
      const isAutoName=!account.display_name?.trim() || /^(gh|ld)-[a-f0-9]{16,}$/i.test(account.display_name.trim());
      if (needAvatar || isAutoName) {
        ({rows:[account]}=await client.query(
          `UPDATE accounts SET
            display_name=CASE WHEN $2::boolean THEN $3 ELSE display_name END,
            avatar_bytes=CASE WHEN $4::boolean THEN $5 ELSE avatar_bytes END,
            avatar_mime=CASE WHEN $4::boolean THEN $6 ELSE avatar_mime END,
            avatar_version=CASE WHEN $4::boolean THEN GREATEST(avatar_version,0)+1 ELSE avatar_version END
           WHERE id=$1
           RETURNING id,username,display_name,email,avatar,avatar_bytes,avatar_version,enabled,email_verified_at,password_hash`,
          [account.id,isAutoName,profile.display,needAvatar,avatarBytes,profile.avatarMime]
        ));
      }
    }
    if (!account.enabled) throw new HttpError(403,'账号不可用');
    await client.query(`INSERT INTO account_identities(provider,subject,account_id)
      VALUES($1,$2,$3) ON CONFLICT (provider,subject) DO NOTHING`,[provider,profile.subject,account.id]);
    const idRows=await client.query('SELECT provider FROM account_identities WHERE account_id=$1 ORDER BY provider',[account.id]);
    await client.query('COMMIT');
    return {
      id:account.id,
      username:account.username,
      display_name:account.display_name,
      email:account.email ?? null,
      avatar:avatarPathFor(account),
      emailVerified:Boolean(account.email_verified_at),
      hasPassword:Boolean(account.password_hash && !account.password_hash.startsWith('!')),
      identities:idRows.rows.map(r=>r.provider)
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    if (error.code==='23505') throw new HttpError(409,'此 MCII 账号已绑定该平台的另一个账号');
    throw error;
  } finally { client.release(); }
}

export function oauthRoutes({db,cache,key,throttle,accountFor,issueSession,origin,bodyOf,send,config={},fetcher=fetch,dataKey=null}) {
  const staticCredentials=Object.fromEntries(Object.keys(providers).map(name=>{
    const prefix='MCII_OAUTH_'+name.toUpperCase();
    return [name,config[name] ?? {id:process.env[prefix+'_CLIENT_ID'],secret:process.env[prefix+'_CLIENT_SECRET']}];
  }));
  let cachedDbSettings=null;
  let cachedAt=0;

  async function loadDbSettings() {
    if (cachedDbSettings && Date.now()-cachedAt < 5000) return cachedDbSettings;
    try {
      const {rows:[row]}=await db.query("SELECT value FROM app_settings WHERE key='oauth_providers'");
      cachedDbSettings=(row?.value && typeof row.value==='object') ? unsealAppSecrets(dataKey,row.value) : {};
    } catch {
      cachedDbSettings={};
    }
    cachedAt=Date.now();
    return cachedDbSettings;
  }

  async function runtimeCredentials() {
    const dbCfg=await loadDbSettings();
    const out={};
    for (const name of Object.keys(providers)) {
      const base=staticCredentials[name] || {};
      const entry=(dbCfg[name] && typeof dbCfg[name]==='object') ? dbCfg[name] : null;
      if (entry && entry.enabled===false) {
        out[name]={id:'',secret:'',enabled:false,fromDb:true};
        continue;
      }
      const id=(entry?.clientId && String(entry.clientId).trim()) || base.id || '';
      const secretVal=(entry?.clientSecret && String(entry.clientSecret).trim()) || base.secret || '';
      const callbackUrl=typeof entry?.callbackUrl==='string' && entry.callbackUrl.trim() ? entry.callbackUrl.trim() : '';
      const enabled=entry ? (entry.enabled!==false && Boolean(id && secretVal)) : Boolean(id && secretVal);
      out[name]={id,secret:secretVal,enabled,callbackUrl,fromDb:Boolean(entry)};
    }
    return out;
  }

  function enabledNames(creds) {
    if (!origin) return [];
    return Object.keys(providers).filter(name=>creds[name]?.enabled && creds[name]?.id && creds[name]?.secret);
  }

  const redisKey=(type,value)=>key('oauth',type,digest(value));
  const take=async (slot,raw)=>cache.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
    {keys:[slot],arguments:[raw]});
  const expire=(res)=>browserPage(res,410,'授权链接已过期','<p>该授权请求已失效或已被使用，请返回 MCII 客户端重新发起。</p>',undefined,'error');

  async function handleOAuth(req,res,url) {
    const creds=await runtimeCredentials();
    const enabled=enabledNames(creds);
    if (url.pathname==='/api/auth/oauth/providers' && req.method==='GET') return send(res,200,{providers:enabled});
    if (url.pathname==='/api/auth/oauth/start' && req.method==='POST') {
      const input=await bodyOf(req);
      if (!enabled.includes(input.provider)) throw new HttpError(503,'该登录方式尚未配置');
      await throttle(['oauth-start'],60,60);
      const owner=input.link===true ? await accountFor(req) : null;
      if (owner?.is_admin) throw new HttpError(403,'管理员入口使用账号密码');
      const launch=secret(), poll=secret(), code=String(randomInt(100000,1000000));
      const resultKey=redisKey('result',poll);
      const webReturn=input.webReturn===true;
      const callback=creds[input.provider]?.callbackUrl || (origin()+'/api/auth/oauth/'+input.provider+'/callback');
      await cache.multi()
        .set(redisKey('launch',launch),JSON.stringify({provider:input.provider,code,resultKey,ownerId:owner?.id,callback,webReturn}),{EX:lifetime})
        .set(resultKey,JSON.stringify({status:'pending',ownerId:owner?.id}),{EX:lifetime})
        .exec();
      return send(res,200,{poll,code,expiresIn:lifetime,url:origin()+'/api/auth/oauth/browser/'+launch});
    }
    if (url.pathname==='/api/auth/oauth/poll' && req.method==='POST') {
      const {poll}=await bodyOf(req);
      if (typeof poll!=='string' || !secretPattern.test(poll)) throw new HttpError(400,'授权会话无效');
      const slot=redisKey('result',poll);
      const raw=await cache.get(slot);
      if (!raw) throw new HttpError(410,'授权已过期，请重新发起');
      const result=JSON.parse(raw);
      if (result.ownerId && (await accountFor(req)).id!==result.ownerId) throw new HttpError(403,'账号已切换，请重新发起绑定');
      if (result.status==='pending') return send(res,200,{pending:true});
      if (!await take(slot,raw)) throw new HttpError(410,'授权已使用，请重新发起');
      if (result.error) throw new HttpError(400,result.error);
      const account=await resolveIdentity(db,result.provider,result.profile,result.ownerId);
      if (result.ownerId) return send(res,200,{linked:true});
      return send(res,200,await issueSession(account));
    }
    const launch=url.pathname.match(/^\/api\/auth\/oauth\/browser\/([a-f0-9]{64})$/)?.[1];
    if (launch && req.method==='GET') {
      const slot=redisKey('launch',launch);
      const raw=await cache.get(slot);
      if (!raw) return expire(res);
      const draft=JSON.parse(raw);
      const provider=providers[draft.provider];
      if (!creds[draft.provider]?.id) return expire(res);
      if (!await take(slot,raw)) return expire(res);
      const state=secret(), nonce=secret(), verifier=secret();
      await cache.set(redisKey('state',state),JSON.stringify({
        provider:draft.provider,nonce:digest(nonce),verifier,callback:draft.callback,resultKey:draft.resultKey,ownerId:draft.ownerId,webReturn:Boolean(draft.webReturn)
      }),{EX:lifetime});
      const authorization=new URL(provider.authorize);
      authorization.search=new URLSearchParams({
        client_id:creds[draft.provider].id,redirect_uri:draft.callback,response_type:'code',
        state,scope:provider.scope,code_challenge:digest(verifier),code_challenge_method:'S256'
      }).toString();
      const cookie=`mcii_oauth_${state}=${nonce}; HttpOnly; SameSite=Lax; Path=${new URL(draft.callback).pathname}; Max-Age=${lifetime}${draft.callback.startsWith('https:') ? '; Secure' : ''}`;
      res.writeHead(302,{Location:authorization.href,'Set-Cookie':cookie,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      return res.end();
    }
    const name=url.pathname.match(/^\/api\/(?:v1\/)?auth\/oauth\/(github|linuxdo)\/callback$/)?.[1];
    if (name && req.method==='GET') {
      const state=url.searchParams.get('state') ?? '';
      if (!secretPattern.test(state) || !enabled.includes(name)) return expire(res);
      const nonce=req.headers.cookie?.split(/;\s*/).find(value=>value.startsWith('mcii_oauth_'+state+'='))?.split('=')[1] ?? '';
      if (!secretPattern.test(nonce)) return expire(res);
      const slot=redisKey('state',state);
      const raw=await cache.get(slot);
      if (!raw) return expire(res);
      const draft=JSON.parse(raw);
      if (draft.provider!==name || draft.nonce!==digest(nonce) || !await take(slot,raw)) return expire(res);
      const result={status:'done',provider:name,ownerId:draft.ownerId};
      const code=url.searchParams.get('code');
      if (!code || code.length>4096 || url.searchParams.has('error')) result.error='第三方授权已取消或失败';
      else {
        try { result.profile=await exchange(fetcher,name,providers[name],creds[name],draft,code); }
        catch (error) { result.error=error instanceof HttpError ? error.message : '第三方授权服务暂不可用，请重试'; }
      }
      const stored=await cache.set(draft.resultKey,JSON.stringify(result),{XX:true,EX:120});
      if (!stored) return expire(res);
      const cookie=`mcii_oauth_${state}=; HttpOnly; SameSite=Lax; Path=${url.pathname}; Max-Age=0${draft.callback.startsWith('https:') ? '; Secure' : ''}`;
      if (draft.webReturn) {
        const location=result.error
          ? `/app?oauth_error=${encodeURIComponent(result.error)}`
          : '/app?oauth_done=1';
        res.writeHead(302,{Location:location,'Set-Cookie':cookie,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        return res.end();
      }
      return browserPage(res,result.error ? 400 : 200,result.error ? '授权未能完成' : '授权成功，正在返回客户端',
        result.error ? `<p>${result.error}。请返回 MCII 客户端重试。</p>` : '<p>已完成身份授权，MCII 客户端将在数秒内自动接续登录或绑定。现在可以安全关闭此页面。</p>',
        cookie,result.error ? 'error' : 'ok');
    }
    throw new HttpError(404,'接口不存在');
  }
  handleOAuth.invalidate=()=>{ cachedDbSettings=null; cachedAt=0; };
  handleOAuth.getRuntime=runtimeCredentials;
  return handleOAuth;
}
