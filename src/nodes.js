import { createHash } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';

export const maxBody = 32 * 1024 * 1024;
const protocols = new Set(['ss','ssr','vmess','vless','trojan','hysteria','hysteria2','tuic','wireguard','socks5','http','snell','ssh','mieru','anytls','masque','openvpn']);
const prohibited = /(^|[-_])(?:path|file|script|provider|providers|command)(?:$|[-_])/i;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
}

function inspect(value, depth = 0) {
  if (depth > 12) throw new Error('节点配置嵌套过深');
  if (Array.isArray(value)) {
    for (const item of value) inspect(item, depth + 1);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if ((prohibited.test(key) && !(key==='path' && depth<=2)) || ['__proto__','constructor','prototype','interface-name','routing-mark'].includes(key)) {
        throw new Error('节点包含本地文件引用或系统配置');
      }
      inspect(item, depth + 1);
    }
  }
}

export function fingerprint(config) {
  const { name, ...parameters } = config;
  return createHash('sha256').update(JSON.stringify(stable(parameters))).digest('hex');
}

function decodeB64Text(raw) {
  let clean = String(raw || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (clean.length % 4) clean += '=';
  return Buffer.from(clean, 'base64').toString('utf8');
}

function extractClashProxiesYaml(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => /^(proxies|Proxy)\s*:\s*(#.*)?$/.test(l));
  if (start < 0) return null;
  const block = ['proxies:'];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^[A-Za-z0-9_-]+\s*:/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function shareLink(text) {
  if (text.startsWith('vmess://')) {
    const data = JSON.parse(decodeB64Text(text.slice(8)));
    const config = { name: data.ps, type:'vmess', server:data.add, port:Number(data.port), uuid:data.id,
      alterId:Number(data.aid || 0), cipher:'auto', network:data.net || 'tcp', tls:data.tls==='tls' };
    if (data.sni) config.servername = data.sni;
    if (data.net==='ws') config['ws-opts'] = { path:data.path || '/', headers:data.host ? { Host:data.host } : {} };
    if (data.net==='grpc') config['grpc-opts'] = { 'grpc-service-name':data.path || '' };
    return config;
  }
  if (text.startsWith('ssr://')) {
    const decoded = decodeB64Text(text.slice(6));
    const qIdx = decoded.indexOf('/?');
    const main = qIdx >= 0 ? decoded.slice(0, qIdx) : decoded;
    const queryStr = qIdx >= 0 ? decoded.slice(qIdx + 2) : '';
    const parts = main.split(':');
    if (parts.length < 6) throw new Error('无效 SSR 链接');
    const b64Pass = parts.pop();
    const obfs = parts.pop();
    const cipher = parts.pop();
    const protocol = parts.pop();
    const port = Number(parts.pop());
    const server = parts.join(':').replace(/^\[(.*)\]$/, '$1');
    const params = new URLSearchParams(queryStr);
    const remarks = params.get('remarks') ? decodeB64Text(params.get('remarks')) : server;
    const config = {
      name: remarks || server,
      type: 'ssr',
      server,
      port,
      cipher,
      password: decodeB64Text(b64Pass),
      protocol,
      obfs
    };
    const obfsParam = params.get('obfsparam') ? decodeB64Text(params.get('obfsparam')) : '';
    const protoParam = params.get('protoparam') ? decodeB64Text(params.get('protoparam')) : '';
    if (obfsParam) config['obfs-param'] = obfsParam;
    if (protoParam) config['protocol-param'] = protoParam;
    return config;
  }
  const url = new URL(text);
  let type = url.protocol.slice(0,-1);
  if (type === 'hy2') type = 'hysteria2';
  if (type === 'socks') type = 'socks5';
  if (type === 'https') type = 'http';
  const auth = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const config = { name:decodeURIComponent(url.hash.slice(1)), type, server:url.hostname, port:Number(url.port || 443) };
  const query = url.searchParams;
  if (type === 'ss') {
    if (query.has('plugin')) throw new Error('带插件的 SS 请使用 Clash YAML');
    if (!url.hostname || !url.port && !url.username) {
      const decoded = Buffer.from(text.slice(5).split(/[?#]/)[0], 'base64').toString();
      const at = decoded.lastIndexOf('@');
      if (at < 1) throw new Error('无效 SS 链接');
      return shareLink(`ss://${Buffer.from(decoded.slice(0,at)).toString('base64url')}@${decoded.slice(at+1)}${url.hash}`);
    }
    const key = password ? `${auth}:${password}` : Buffer.from(auth,'base64').toString();
    const colon = key.indexOf(':');
    if (colon < 1) throw new Error('无效 SS 密钥');
    config.cipher = key.slice(0,colon); config.password = key.slice(colon+1);
  } else if (type === 'vless') {
    config.uuid = auth;
    if (query.get('flow')) config.flow = query.get('flow');
    config.tls = ['tls','reality'].includes(query.get('security'));
    if (query.get('security') === 'reality') config['reality-opts'] = { 'public-key':query.get('pbk'), 'short-id':query.get('sid') || '' };
  } else if (type === 'tuic') {
    config.uuid = auth;
    if (password) config.password = password;
    if (query.get('congestion_control')) config['congestion-controller'] = query.get('congestion_control');
    if (query.get('udp_relay_mode')) config['udp-relay-mode'] = query.get('udp_relay_mode');
    if (query.get('alpn')) config.alpn = query.get('alpn').split(',').map(s => s.trim()).filter(Boolean);
    if (query.get('disable_sni') === '1') config['disable-sni'] = true;
  } else if (['trojan','hysteria2','anytls'].includes(type)) {
    config.password = password ? auth+':'+password : auth;
    if (query.get('obfs')) config.obfs = query.get('obfs');
    if (query.get('obfs-password')) config['obfs-password'] = query.get('obfs-password');
    if (type === 'trojan') config.tls = true;
  } else if (['http','socks5','ssh'].includes(type)) {
    if (auth) config.username = auth;
    if (password) config.password = password;
    if (url.protocol==='https:') config.tls = true;
    if (url.protocol==='http:' && !url.port) config.port = 80;
  } else {
    throw new Error('此分享链接请转换为 Clash YAML');
  }
  if (query.get('sni')) config[type==='vless' ? 'servername' : 'sni'] = query.get('sni');
  if (query.get('fp')) config['client-fingerprint'] = query.get('fp');
  if (['1','true'].includes(query.get('allowInsecure')) || ['1','true'].includes(query.get('allow_insecure')) || query.get('insecure')==='1') config['skip-cert-verify'] = true;
  const net = query.get('type');
  if (net) config.network = net;
  if (net==='ws') config['ws-opts'] = { path:query.get('path') || '/', headers:query.get('host') ? { Host:query.get('host') } : {} };
  if (net==='grpc') config['grpc-opts'] = { 'grpc-service-name':query.get('serviceName') || '' };
  return config;
}

export const defaultFilterKeywords=Object.freeze([
  '剩余流量','剩余套餐','流量剩余','套餐到期','到期时间','到期日期','过期时间',
  '距离下次重置','下次重置','机场官网','续费提醒','traffic left','remaining traffic','expire date','subscription expires'
]);

export function filterKeywords(value) {
  if (value===undefined || value===null) return [...defaultFilterKeywords];
  if (!Array.isArray(value) || value.length>64 || value.some(item=>typeof item!=='string' || !item.trim() || item.trim().length>80)) {
    throw new HttpError(422,'过滤关键词需为最多 64 条非空文字，每条不超过 80 字');
  }
  return [...new Set(value.map(item=>item.trim().toLowerCase()))];
}

export function parseQuota(header) {
  if (typeof header!=='string' || header.length>512) return null;
  const values=new Map();
  for (const token of header.split(';')) {
    const eq=token.indexOf('=');
    if (eq<1) continue;
    const key=token.slice(0,eq).trim().toLowerCase();
    const value=token.slice(eq+1).trim();
    if (['upload','download','total','expire'].includes(key) && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
      values.set(key,Number(value));
    }
  }
  const total=values.get('total');
  return cleanQuota({
    upload:total>0 ? (values.get('upload') ?? 0) : values.get('upload'),
    download:total>0 ? (values.get('download') ?? 0) : values.get('download'),
    total,
    expiresAt:values.get('expire')
  });
}

export function cleanQuota(value) {
  const valid=entry=>Number.isSafeInteger(entry) && entry>=0;
  const quota={};
  if (valid(value?.total) && value.total>0 && valid(value.upload) && valid(value.download)) {
    quota.remainingBytes=Math.max(0,value.total-value.upload-value.download);
    quota.totalBytes=value.total;
  } else if (valid(value?.remainingBytes) && valid(value?.totalBytes) && value.totalBytes>0 && value.remainingBytes<=value.totalBytes) {
    quota.remainingBytes=value.remainingBytes;
    quota.totalBytes=value.totalBytes;
  }
  if (valid(value?.expiresAt) && value.expiresAt>0 && value.expiresAt<=253402300799) quota.expiresAt=value.expiresAt;
  return Object.keys(quota).length ? quota : null;
}

export function normalizeNodes(input,{keywords,allowEmpty=false}={}) {
  const filters=filterKeywords(keywords);
  if (typeof input !== 'string' || !input.trim()) {
    throw new HttpError(422,'上游订阅返回内容为空');
  }
  if (Buffer.byteLength(input) > maxBody) {
    throw new HttpError(422,'上游订阅超过 32 MiB');
  }
  const text = input.replace(/^\uFEFF/,'').trim();
  let raw;
  if (!/^[a-z0-9]+:\/\//i.test(text)) {
    try {
      const doc = parseDocument(text, { uniqueKeys:false });
      if (doc.errors.length) throw doc.errors[0];
      const parsed = doc.toJS({ maxAliasCount:25 });
      raw = Array.isArray(parsed) ? parsed : (parsed?.proxies ?? parsed?.Proxy);
    } catch {
      const fallbackYaml = extractClashProxiesYaml(text);
      if (fallbackYaml) {
        try {
          const doc = parseDocument(fallbackYaml, { uniqueKeys:false });
          if (!doc.errors.length) {
            const parsed = doc.toJS({ maxAliasCount:25 });
            if (Array.isArray(parsed?.proxies)) raw = parsed.proxies;
          }
        } catch {}
      }
      if (!raw && /^(proxies:|Proxy:|port:|mixed-port:|socks-port:|allow-lan:|\[|\{|\s*-\s)/m.test(text)) {
        throw new HttpError(422,'订阅 YAML 或 JSON 格式有误');
      }
    }
  }
  const structured=Array.isArray(raw);
  if (!structured) {
    const links = /:\/\//.test(text) ? text : Buffer.from(text.replace(/\s/g,''),'base64').toString();
    raw = links.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  }
  if (raw.length > 100000) throw new HttpError(422,'单份来源最多支持 100000 个条目');
  const unique = new Map();
  let skipped = 0;
  let filtered = 0;
  for (let entry of raw) {
    try {
      if (typeof entry === 'string') entry = shareLink(entry);
      if (!entry || !protocols.has(entry.type) || typeof entry.server !== 'string' || !entry.server.trim() || entry['dialer-proxy']) throw new Error();
      inspect(entry);
      const config = { ...entry, server:entry.server.trim().replace(/^\[(.*)\]$/,'$1'), port:Number(entry.port) };
      if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error();
      config.name = String(entry.name || config.server).trim().slice(0,200) || config.server;
      if (filters.some(term=>config.name.toLowerCase().includes(term))) { filtered++; continue; }
      const id = fingerprint(config);
      if (!unique.has(id)) unique.set(id,{ id, config });
    } catch { skipped++; }
  }
  if (!unique.size && !(allowEmpty && (structured && !raw.length || filtered>0 && filtered===raw.length))) throw new HttpError(422,'没有可识别的节点。请提供 Clash YAML、JSON 或受支持的分享链接');
  const nodes = [...unique.values()];
  return { nodes, skipped, filtered, duplicates:raw.length - skipped - filtered - nodes.length };
}

export function exportYaml(configs) {
  const names = new Set(['MCII 订阅','DIRECT','REJECT','PASS','COMPATIBLE']);
  const proxies = configs.map(config => {
    const base = config.name;
    let name = base;
    let counter = 2;
    while (names.has(name)) name = `${base} (${counter++})`;
    names.add(name);
    return { ...config, name };
  });
  return stringify({ proxies, 'proxy-groups':[{ name:'MCII 订阅', type:'select', proxies:proxies.map(proxy=>proxy.name) }], rules:['MATCH,MCII 订阅'] }, { lineWidth:0 });
}
