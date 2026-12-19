import { HttpError } from './nodes.js';

export function detectExportFormat(explicit = '', userAgent = '') {
  const clean = String(explicit || '').trim().toLowerCase();
  if (clean === 'clash' || clean === 'v2ray') return clean;
  if (clean && clean !== 'auto') {
    throw new HttpError(422, 'format 须为 clash、v2ray 或 auto');
  }
  const ua = String(userAgent || '').toLowerCase();
  for (const name of ['mihomo', 'clash', 'stash', 'flclash', 'sing-box']) {
    if (ua.includes(name)) return 'clash';
  }
  for (const name of ['v2rayn', 'v2rayng', 'nekobox', 'shadowrocket', 'hiddify', 'v2ray']) {
    if (ua.includes(name)) return 'v2ray';
  }
  return 'clash';
}

function truthy(value) {
  return value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true';
}

function firstStr(value) {
  if (Array.isArray(value)) return value.map(v => String(v || '').trim()).find(Boolean) || '';
  return value === undefined || value === null ? '' : String(value).trim();
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(v => String(v || '').trim()).filter(Boolean).join(',');
  return typeof value === 'string' ? value.trim() : '';
}

function headerHost(headers) {
  if (!headers || typeof headers !== 'object') return '';
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'host') return firstStr(v);
  }
  return '';
}

function formatHost(server) {
  const host = String(server || '').trim();
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function b64(text) {
  return Buffer.from(String(text || ''), 'utf8').toString('base64');
}

function b64url(text) {
  return Buffer.from(String(text || ''), 'utf8').toString('base64url');
}

export function nodeToShareUri(config) {
  if (!config || typeof config !== 'object' || config['dialer-proxy']) return null;
  const type = String(config.type || '').toLowerCase();
  const server = String(config.server || '').trim();
  const port = Number(config.port);
  const name = String(config.name || server || 'MCII').trim();
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const hostPort = `${formatHost(server)}:${port}`;
  const hash = `#${encodeURIComponent(name)}`;

  if (type === 'ss') {
    if (config.plugin) return null;
    if (!config.cipher || !config.password) return null;
    const cred = b64url(`${config.cipher}:${config.password}`);
    return `ss://${cred}@${hostPort}${hash}`;
  }

  if (type === 'ssr') {
    if (!config.cipher || !config.password || !config.protocol || !config.obfs) return null;
    const q = new URLSearchParams();
    if (config['obfs-param']) q.set('obfsparam', b64url(config['obfs-param']));
    if (config['protocol-param']) q.set('protoparam', b64url(config['protocol-param']));
    q.set('remarks', b64url(name));
    const core = `${formatHost(server)}:${port}:${config.protocol}:${config.cipher}:${config.obfs}:${b64url(config.password)}/?${q.toString()}`;
    return `ssr://${b64url(core)}`;
  }

  if (type === 'vmess') {
    if (!config.uuid) return null;
    const net = String(config.network || 'tcp').toLowerCase();
    if (!['tcp', 'ws', 'grpc', 'h2', 'http'].includes(net)) return null;
    const payload = {
      v: '2',
      ps: name,
      add: server,
      port: String(port),
      id: String(config.uuid),
      aid: String(Number(config.alterId || 0)),
      scy: String(config.cipher || 'auto'),
      net,
      type: 'none',
      tls: truthy(config.tls) ? 'tls' : ''
    };
    const sni = config.servername || config.sni;
    if (sni) payload.sni = String(sni);
    if (net === 'ws') {
      const ws = config['ws-opts'] || {};
      payload.path = String(ws.path || '/');
      const h = headerHost(ws.headers);
      if (h) payload.host = h;
    } else if (net === 'grpc') {
      payload.path = String(config['grpc-opts']?.['grpc-service-name'] || '');
    }
    return `vmess://${b64(JSON.stringify(payload))}`;
  }

  if (type === 'vless' || type === 'trojan' || type === 'hysteria2' || type === 'tuic' || type === 'anytls') {
    const q = new URLSearchParams();
    let userInfo = '';
    if (type === 'vless') {
      if (!config.uuid) return null;
      userInfo = encodeURIComponent(String(config.uuid));
      if (config.flow) q.set('flow', String(config.flow));
      if (config['reality-opts']?.['public-key']) {
        q.set('security', 'reality');
        q.set('pbk', String(config['reality-opts']['public-key']));
        if (config['reality-opts']['short-id']) q.set('sid', String(config['reality-opts']['short-id']));
      } else if (truthy(config.tls)) {
        q.set('security', 'tls');
      } else {
        q.set('security', 'none');
      }
    } else if (type === 'tuic') {
      if (!config.uuid) return null;
      userInfo = config.password
        ? `${encodeURIComponent(String(config.uuid))}:${encodeURIComponent(String(config.password))}`
        : encodeURIComponent(String(config.uuid));
      if (config['congestion-controller']) q.set('congestion_control', String(config['congestion-controller']));
      if (config['udp-relay-mode']) q.set('udp_relay_mode', String(config['udp-relay-mode']));
      const alpn = stringList(config.alpn);
      if (alpn) q.set('alpn', alpn);
      if (truthy(config['disable-sni'])) q.set('disable_sni', '1');
    } else {
      if (!config.password) return null;
      userInfo = encodeURIComponent(String(config.password));
      if (type === 'hysteria2') {
        if (config.obfs) q.set('obfs', String(config.obfs));
        if (config['obfs-password']) q.set('obfs-password', String(config['obfs-password']));
      }
    }

    const sni = config.servername || config.sni;
    if (sni) q.set('sni', String(sni));
    if (config['client-fingerprint']) q.set('fp', String(config['client-fingerprint']));
    if (truthy(config['skip-cert-verify'])) {
      q.set(type === 'hysteria2' || type === 'tuic' ? 'insecure' : 'allowInsecure', '1');
    }
    if (config.network) {
      const net = String(config.network);
      q.set('type', net);
      if (net === 'ws') {
        const ws = config['ws-opts'] || {};
        if (ws.path) q.set('path', String(ws.path));
        const h = headerHost(ws.headers);
        if (h) q.set('host', h);
      } else if (net === 'grpc') {
        const sn = config['grpc-opts']?.['grpc-service-name'];
        if (sn) q.set('serviceName', String(sn));
      }
    }
    const scheme = type === 'hysteria2' ? 'hy2' : type;
    const qs = q.toString();
    return `${scheme}://${userInfo}@${hostPort}${qs ? `?${qs}` : ''}${hash}`;
  }

  if (type === 'http' || type === 'socks5') {
    const scheme = type === 'http' && truthy(config.tls) ? 'https' : type;
    const user = config.username ? encodeURIComponent(String(config.username)) : '';
    const pass = config.password ? encodeURIComponent(String(config.password)) : '';
    const auth = user || pass ? `${user}:${pass}@` : '';
    return `${scheme}://${auth}${hostPort}${hash}`;
  }

  return null;
}

export function renderV2raySubscription(nodes = []) {
  const uris = [];
  let skipped = 0;
  for (const item of nodes) {
    const cfg = item?.config ?? item;
    const uri = nodeToShareUri(cfg);
    if (uri) uris.push(uri);
    else skipped++;
  }
  if (!uris.length) {
    uris.push('ss://YWVzLTEyOC1nY206bWNpaQ==@127.0.0.1:65535#' + encodeURIComponent('MCII提示：当前节点仅支持 Clash 格式导入'));
  }
  return {
    body: Buffer.from(b64(uris.join('\n') + '\n'), 'utf8'),
    skipped
  };
}
