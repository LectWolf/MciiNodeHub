import { createHash, createHmac } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './nodes.js';
import { PURPOSES, sealText, unsealText } from './crypto.js';

export const DEFAULT_GITHUB_REPO = 'LectWolf/MciiNodeHub';
export const MAX_RELEASE_UPLOAD_BYTES = 160 * 1024 * 1024;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:exe|msi|zip)$/i;
const GITHUB_MIRRORS = Object.freeze([
  { id: 'github', name: 'GitHub 官方', domain: 'github.com', prefix: '' },
  { id: 'ghfast', name: 'GHFast 镜像', domain: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { id: 'gh-proxy', name: 'GH-Proxy 镜像', domain: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { id: 'ghproxy-net', name: 'GHProxy.net 镜像', domain: 'ghproxy.net', prefix: 'https://ghproxy.net/' }
]);

export function resolveReleasesDir() {
  if (process.env.MCII_RELEASES_DIR && process.env.MCII_RELEASES_DIR.trim()) {
    return resolve(process.env.MCII_RELEASES_DIR.trim());
  }
  return fileURLToPath(new URL('../data/releases', import.meta.url));
}

export function resolveUploadedBinary(release = {}) {
  const fileName = release?.uploadedFileName;
  if (typeof fileName === 'string' && SAFE_FILE_RE.test(fileName)) {
    const candidate = join(resolveReleasesDir(), fileName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function cleanUrl(raw, { allowLocalHttp = true } = {}) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 1024);
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const localOk = allowLocalHttp && u.protocol === 'http:' && u.hostname === '127.0.0.1';
    if (u.protocol === 'https:' || localOk) {
      return u.href.replace(/\/+$/, '');
    }
  } catch {}
  return '';
}

function cleanSha256(raw) {
  if (typeof raw !== 'string') return '';
  const stripped = raw.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[a-f0-9]{64}$/.test(stripped) ? stripped : '';
}

function extractSha256FromText(text) {
  if (typeof text !== 'string' || !text) return '';
  const m = text.match(/(?:^|[^A-Za-z0-9])([a-fA-F0-9]{64})(?:$|[^A-Za-z0-9])/);
  return m ? m[1].toLowerCase() : '';
}

function cleanPrefix(raw) {
  if (typeof raw !== 'string') return 'releases';
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '').replace(/[^A-Za-z0-9._/-]/g, '');
  return cleaned.slice(0, 80) || 'releases';
}

export function normalizeClientRelease(input = {}, existing = {}) {
  const cleanStr = (v, fb, max) => (typeof v === 'string' ? v.trim().slice(0, max) : fb);
  const versionRaw = cleanStr(input.version, existing.version || '0.1.0', 32).replace(/^v/i, '');
  const version = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?$/.test(versionRaw) ? versionRaw : (existing.version || '0.1.0');
  const distributionMode = ['server', 'cloudflare', 'github'].includes(input.distributionMode)
    ? input.distributionMode
    : (existing.distributionMode || 'server');
  const windowsUrl = input.windowsUrl !== undefined ? cleanUrl(input.windowsUrl) : cleanUrl(existing.windowsUrl || '');
  const windowsSha256 = input.windowsSha256 !== undefined ? cleanSha256(input.windowsSha256) : cleanSha256(existing.windowsSha256 || '');
  const sizeNum = Number(input.windowsSize ?? existing.windowsSize ?? 0);
  const windowsSize = Number.isFinite(sizeNum) && sizeNum >= 0 ? Math.floor(sizeNum) : 0;
  const limitNum = Number(input.downloadLimitKbps ?? existing.downloadLimitKbps ?? 1024);
  const downloadLimitKbps = Number.isFinite(limitNum) && limitNum <= 0
    ? 0
    : Math.min(20480, Math.max(128, Math.floor(Number.isFinite(limitNum) ? limitNum : 1024)));
  const concNum = Number(input.maxConcurrentDownloads ?? existing.maxConcurrentDownloads ?? 8);
  const maxConcurrentDownloads = Math.min(64, Math.max(1, Math.floor(Number.isFinite(concNum) ? concNum : 8)));
  const repoRaw = cleanStr(input.githubRepo, existing.githubRepo || DEFAULT_GITHUB_REPO, 160);
  const githubRepo = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repoRaw) ? repoRaw : DEFAULT_GITHUB_REPO;
  const fileNameRaw = cleanStr(input.windowsFileName, existing.windowsFileName || 'MCII-Desktop-Windows-x64.exe', 120);
  const windowsFileName = SAFE_FILE_RE.test(fileNameRaw) ? fileNameRaw : 'MCII-Desktop-Windows-x64.exe';
  const pubRaw = cleanStr(input.publishedAt, existing.publishedAt || '', 64);
  const publishedAt = pubRaw && !Number.isNaN(Date.parse(pubRaw))
    ? new Date(pubRaw).toISOString()
    : (existing.publishedAt || new Date().toISOString());

  const uploadedNameRaw = cleanStr(input.uploadedFileName, existing.uploadedFileName || '', 120);
  const uploadedFileName = SAFE_FILE_RE.test(uploadedNameRaw) ? uploadedNameRaw : '';
  const uploadedSha256 = input.uploadedSha256 !== undefined ? cleanSha256(input.uploadedSha256) : cleanSha256(existing.uploadedSha256 || '');
  const uploadedSizeNum = Number(input.uploadedSize ?? existing.uploadedSize ?? 0);
  const uploadedSize = Number.isFinite(uploadedSizeNum) && uploadedSizeNum >= 0 ? Math.floor(uploadedSizeNum) : 0;
  const uploadedAt = cleanStr(input.uploadedAt, existing.uploadedAt || '', 64);

  const r2SecretInput = typeof input.r2SecretAccessKey === 'string' && input.r2SecretAccessKey.trim()
    ? input.r2SecretAccessKey.trim().slice(0, 256)
    : (existing.r2SecretAccessKey || '');
  const githubTokenInput = typeof input.githubToken === 'string' && input.githubToken.trim()
    ? input.githubToken.trim().slice(0, 256)
    : (existing.githubToken || '');

  const r2PublicBaseUrl = input.r2PublicBaseUrl !== undefined
    ? cleanUrl(input.r2PublicBaseUrl, { allowLocalHttp: true })
    : cleanUrl(existing.r2PublicBaseUrl || '', { allowLocalHttp: true });
  const r2PublicUrl = input.r2PublicUrl !== undefined
    ? cleanUrl(input.r2PublicUrl, { allowLocalHttp: true })
    : cleanUrl(existing.r2PublicUrl || '', { allowLocalHttp: true });
  const r2Endpoint = input.r2Endpoint !== undefined
    ? cleanUrl(input.r2Endpoint, { allowLocalHttp: true })
    : cleanUrl(existing.r2Endpoint || '', { allowLocalHttp: true });

  const ghAssetUrl = input.githubAssetUrl !== undefined
    ? cleanUrl(input.githubAssetUrl, { allowLocalHttp: true })
    : cleanUrl(existing.githubAssetUrl || '', { allowLocalHttp: true });
  const ghAssetNameRaw = cleanStr(input.githubAssetName, existing.githubAssetName || '', 120);
  const ghAssetSizeNum = Number(input.githubAssetSize ?? existing.githubAssetSize ?? 0);
  const ghSha = input.githubSha256 !== undefined ? cleanSha256(input.githubSha256) : cleanSha256(existing.githubSha256 || '');

  return {
    version,
    releaseName: cleanStr(input.releaseName, existing.releaseName || `MCII 桌面端 v${version}`, 120) || `MCII 桌面端 v${version}`,
    notes: cleanStr(input.notes, existing.notes || '优化节点测速体验与稳定性。', 4000),
    publishedAt,
    mandatory: input.mandatory !== undefined ? Boolean(input.mandatory) : Boolean(existing.mandatory),
    distributionMode,
    windowsUrl,
    windowsFileName,
    windowsSha256,
    windowsSize,
    downloadLimitKbps,
    maxConcurrentDownloads,
    githubRepo,
    uploadedFileName,
    uploadedSha256,
    uploadedSize,
    uploadedAt,
    r2Enabled: input.r2Enabled !== undefined ? Boolean(input.r2Enabled) : Boolean(existing.r2Enabled),
    r2AccountId: cleanStr(input.r2AccountId, existing.r2AccountId || '', 64),
    r2Endpoint,
    r2Bucket: cleanStr(input.r2Bucket, existing.r2Bucket || '', 100),
    r2AccessKeyId: cleanStr(input.r2AccessKeyId, existing.r2AccessKeyId || '', 128),
    r2SecretAccessKey: r2SecretInput,
    r2PublicBaseUrl,
    r2ObjectPrefix: input.r2ObjectPrefix !== undefined ? cleanPrefix(input.r2ObjectPrefix) : cleanPrefix(existing.r2ObjectPrefix || 'releases'),
    r2PublicUrl,
    githubAutoSync: input.githubAutoSync !== undefined ? Boolean(input.githubAutoSync) : (existing.githubAutoSync !== false),
    githubToken: githubTokenInput,
    githubAssetUrl: ghAssetUrl,
    githubAssetName: SAFE_FILE_RE.test(ghAssetNameRaw) ? ghAssetNameRaw : '',
    githubAssetSize: Number.isFinite(ghAssetSizeNum) && ghAssetSizeNum >= 0 ? Math.floor(ghAssetSizeNum) : 0,
    githubSha256: ghSha,
    githubVersion: cleanStr(input.githubVersion, existing.githubVersion || '', 32).replace(/^v/i, ''),
    githubSyncedAt: cleanStr(input.githubSyncedAt, existing.githubSyncedAt || '', 64),
    githubSyncError: cleanStr(input.githubSyncError, existing.githubSyncError || '', 240)
  };
}

export function sealReleaseSecrets(dataKey, release) {
  return {
    ...release,
    r2SecretAccessKey: release.r2SecretAccessKey ? sealText(dataKey, PURPOSES.appSecret, release.r2SecretAccessKey) : '',
    githubToken: release.githubToken ? sealText(dataKey, PURPOSES.appSecret, release.githubToken) : ''
  };
}

export function unsealReleaseSecrets(dataKey, raw = {}) {
  if (!raw || typeof raw !== 'object') return {};
  return {
    ...raw,
    r2SecretAccessKey: raw.r2SecretAccessKey ? unsealText(dataKey, PURPOSES.appSecret, raw.r2SecretAccessKey) : '',
    githubToken: raw.githubToken ? unsealText(dataKey, PURPOSES.appSecret, raw.githubToken) : ''
  };
}

export function maskClientRelease(release = {}) {
  const { r2SecretAccessKey, githubToken, ...rest } = release;
  const r2Ready = Boolean(
    release.r2Enabled &&
    (release.r2AccountId || release.r2Endpoint) &&
    release.r2Bucket &&
    release.r2AccessKeyId &&
    r2SecretAccessKey &&
    release.r2PublicBaseUrl
  );
  return {
    ...rest,
    hasR2Secret: Boolean(r2SecretAccessKey),
    hasGithubToken: Boolean(githubToken),
    r2Ready
  };
}

function validateMagicHeader(buf, lowerName) {
  if (!buf || buf.length < 4) return false;
  if (lowerName.endsWith('.exe')) return buf[0] === 0x4d && buf[1] === 0x5a; // MZ
  if (lowerName.endsWith('.msi')) {
    return buf.length >= 8 &&
      buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0 &&
      buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1;
  }
  if (lowerName.endsWith('.zip')) return buf[0] === 0x50 && buf[1] === 0x4b; // PK
  return false;
}

export async function streamUploadBinary(req, { fileName, maxBytes = MAX_RELEASE_UPLOAD_BYTES } = {}) {
  const safeName = String(fileName || '').trim().replace(/^.*[\\/]/, '');
  if (!SAFE_FILE_RE.test(safeName)) {
    throw new HttpError(422, '仅支持上传 .exe / .msi / .zip 格式且文件名仅含字母数字或 ._-');
  }
  const dir = resolveReleasesDir();
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.upload-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  const finalPath = join(dir, safeName);
  const digest = createHash('sha256');
  let size = 0;
  let header = Buffer.alloc(0);
  const out = createWriteStream(tmpPath);

  try {
    await new Promise((resolveDone, rejectDone) => {
      let finished = false;
      const fail = err => {
        if (finished) return;
        finished = true;
        out.destroy();
        rejectDone(err);
      };
      req.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          fail(new HttpError(413, '安装包体积超出 160 MB 限制'));
          return;
        }
        if (header.length < 8) {
          header = Buffer.concat([header, chunk.subarray(0, 8 - header.length)]);
        }
        digest.update(chunk);
        if (!out.write(chunk)) {
          req.pause();
          out.once('drain', () => req.resume());
        }
      });
      req.on('end', () => {
        if (finished) return;
        out.end(() => {
          finished = true;
          resolveDone();
        });
      });
      req.on('error', err => fail(new HttpError(400, `上传中断: ${err.message}`)));
      out.on('error', err => fail(new HttpError(500, `写入安装包失败: ${err.message}`)));
    });

    if (size === 0) throw new HttpError(422, '上传文件为空');
    if (!validateMagicHeader(header, safeName.toLowerCase())) {
      throw new HttpError(422, '文件头校验失败，不是有效的 Windows 安装包或压缩包');
    }
    await rename(tmpPath, finalPath);
    return { path: finalPath, fileName: safeName, size, sha256: digest.digest('hex') };
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function hmacSha256(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function encodeS3Path(key) {
  return key.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

export function signR2PutHeaders({ endpointUrl, bucket, objectKey, accessKeyId, secretAccessKey, sha256, contentLength, contentType = 'application/octet-stream', now = new Date() }) {
  const target = new URL(`${endpointUrl.replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${encodeS3Path(objectKey)}`);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const payloadHash = sha256;
  const host = target.host;

  const canonicalHeaders =
    `content-length:${contentLength}\n` +
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-length;content-type;host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    'PUT',
    target.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    url: target.href,
    headers: {
      'Content-Length': String(contentLength),
      'Content-Type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization
    }
  };
}

export function versionedAssetName(fileName, version = '') {
  const safeName = String(fileName || '').trim().replace(/^.*[\\/]/, '');
  const ver = String(version || '').trim().replace(/^v/i, '');
  if (!safeName || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?$/.test(ver)) return safeName;
  if (safeName.includes(`v${ver}`)) return safeName;
  const dot = safeName.lastIndexOf('.');
  if (dot <= 0) return `${safeName}-v${ver}`;
  return `${safeName.slice(0, dot)}-v${ver}${safeName.slice(dot)}`;
}

export async function uploadToR2(filePath, { fileName, sha256, size, version = '', config = {}, fetcher = fetch } = {}) {
  const endpointUrl = config.r2Endpoint
    ? config.r2Endpoint.replace(/\/+$/, '')
    : (config.r2AccountId ? `https://${config.r2AccountId}.r2.cloudflarestorage.com` : '');
  const bucket = String(config.r2Bucket || '').trim();
  const accessKeyId = String(config.r2AccessKeyId || '').trim();
  const secretAccessKey = String(config.r2SecretAccessKey || '').trim();
  const publicBase = cleanUrl(config.r2PublicBaseUrl || '', { allowLocalHttp: true });
  if (!endpointUrl || !bucket || !accessKeyId || !secretAccessKey || !publicBase) {
    throw new HttpError(422, '请先完整配置 Cloudflare R2 的 Account ID、Bucket、密钥及公开域名');
  }
  const safeName = String(fileName || '').trim().replace(/^.*[\\/]/, '');
  if (!SAFE_FILE_RE.test(safeName)) throw new HttpError(422, '安装包文件名无效');
  const fileStat = await stat(filePath);
  const finalSize = Number.isFinite(size) && size > 0 ? size : fileStat.size;
  let finalSha = cleanSha256(sha256);
  if (!finalSha) {
    const hash = createHash('sha256');
    await new Promise((resolveDone, rejectDone) => {
      const s = createReadStream(filePath);
      s.on('data', c => hash.update(c));
      s.on('end', resolveDone);
      s.on('error', rejectDone);
    });
    finalSha = hash.digest('hex');
  }
  const prefix = cleanPrefix(config.r2ObjectPrefix || 'releases');
  const objectFileName = versionedAssetName(safeName, version || config.version);
  const objectKey = `${prefix}/${objectFileName}`;
  const signed = signR2PutHeaders({
    endpointUrl,
    bucket,
    objectKey,
    accessKeyId,
    secretAccessKey,
    sha256: finalSha,
    contentLength: finalSize
  });
  const resp = await fetcher(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: createReadStream(filePath),
    duplex: 'half',
    signal: AbortSignal.timeout(120000)
  });
  if (!resp.ok) {
    const detail = (await resp.text().catch(() => '')).slice(0, 200);
    throw new HttpError(502, `上传 Cloudflare R2 失败 (HTTP ${resp.status})${detail ? `: ${detail}` : ''}`);
  }
  return {
    key: objectKey,
    publicUrl: `${publicBase}/${encodeS3Path(objectKey)}`,
    sha256: finalSha,
    size: finalSize
  };
}

function selectWindowsAsset(assets = []) {
  let best = null;
  for (const asset of assets) {
    const name = String(asset?.name || '');
    const lower = name.toLowerCase();
    if (!/\.(exe|msi|zip)$/.test(lower)) continue;
    let score = lower.endsWith('.exe') ? 40 : lower.endsWith('.zip') ? 30 : 20;
    if (lower.includes('windows') || lower.includes('win')) score += 20;
    if (lower.includes('x64') || lower.includes('amd64') || lower.includes('x86_64')) score += 30;
    if (lower.includes('setup') || lower.includes('portable')) score += 5;
    if (!best || score > best.score) best = { score, asset };
  }
  return best?.asset || null;
}

export async function downloadReleaseAssetToLocal(assetUrl, { fileName, expectedSha256 = '', maxBytes = MAX_RELEASE_UPLOAD_BYTES, fetcher = fetch } = {}) {
  const safeUrl = cleanUrl(assetUrl, { allowLocalHttp: true });
  if (!safeUrl) throw new HttpError(422, '下载链接无效');
  const rawName = String(fileName || '').trim().replace(/^.*[\\/]/, '');
  const safeName = SAFE_FILE_RE.test(rawName) ? rawName : 'MCII-Desktop-Windows-x64.exe';
  const dir = resolveReleasesDir();
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.mirror-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  const finalPath = join(dir, safeName);
  const digest = createHash('sha256');
  let size = 0;
  let header = Buffer.alloc(0);
  const out = createWriteStream(tmpPath);

  try {
    const resp = await fetcher(safeUrl, {
      headers: { 'User-Agent': 'MciiNodeHub-Server/1.0' },
      signal: AbortSignal.timeout(120000)
    });
    if (!resp.ok || !resp.body) {
      throw new HttpError(502, `拉取安装包失败 (HTTP ${resp.status})`);
    }
    const contentLen = Number(resp.headers?.get?.('content-length') || 0);
    if (contentLen > maxBytes) {
      throw new HttpError(413, '安装包体积超出 160 MB 限制');
    }
    const reader = resp.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      size += chunk.length;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, '安装包体积超出 160 MB 限制');
      }
      if (header.length < 8) {
        header = Buffer.concat([header, chunk.subarray(0, 8 - header.length)]);
      }
      digest.update(chunk);
      if (!out.write(chunk)) {
        await new Promise((resolveDrain, rejectDrain) => {
          const onErr = err => { out.off('drain', onDrain); rejectDrain(err); };
          const onDrain = () => { out.off('error', onErr); resolveDrain(); };
          out.once('drain', onDrain);
          out.once('error', onErr);
        });
      }
    }
    await new Promise((resolveEnd, rejectEnd) => {
      out.once('error', rejectEnd);
      out.end(() => resolveEnd());
    });
    if (size === 0) throw new HttpError(502, '拉取的安装包为空');
    if (!validateMagicHeader(header, safeName.toLowerCase())) {
      throw new HttpError(502, '安装包文件头校验失败');
    }
    const actualSha = digest.digest('hex');
    const cleanExpected = cleanSha256(expectedSha256);
    if (cleanExpected && actualSha !== cleanExpected) {
      throw new HttpError(502, '安装包 SHA-256 校验不匹配');
    }
    await rename(tmpPath, finalPath);
    return { path: finalPath, fileName: safeName, size, sha256: actualSha };
  } catch (err) {
    out.destroy();
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function syncGithubRelease(config = {}, { fetcher = fetch } = {}) {
  const repo = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(String(config.githubRepo || '').trim())
    ? String(config.githubRepo).trim()
    : DEFAULT_GITHUB_REPO;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MciiNodeHub-Server/1.0'
  };
  if (config.githubToken) headers.Authorization = `Bearer ${config.githubToken}`;
  const resp = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(10000)
  });
  if (!resp.ok) {
    throw new HttpError(502, `抓取 GitHub Release 失败 (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  const version = String(data?.tag_name || '').trim().replace(/^v/i, '');
  if (!version) throw new HttpError(502, 'GitHub Release 未包含有效版本号');
  const asset = selectWindowsAsset(Array.isArray(data?.assets) ? data.assets : []);
  if (!asset?.browser_download_url) {
    throw new HttpError(502, `GitHub Release v${version} 未找到 Windows 安装包`);
  }
  const sha = cleanSha256(asset.digest || '') || extractSha256FromText(data?.body || '');
  return {
    githubRepo: repo,
    githubVersion: version,
    version,
    releaseName: String(data?.name || `MCII 桌面端 v${version}`).trim().slice(0, 120),
    notes: String(data?.body || '').trim().slice(0, 4000),
    publishedAt: data?.published_at && !Number.isNaN(Date.parse(data.published_at))
      ? new Date(data.published_at).toISOString()
      : new Date().toISOString(),
    githubAssetUrl: cleanUrl(asset.browser_download_url, { allowLocalHttp: true }),
    githubAssetName: SAFE_FILE_RE.test(String(asset.name || '')) ? asset.name : 'MCII-Desktop-Windows-x64.exe',
    githubAssetSize: Math.max(0, Math.floor(Number(asset.size || 0))),
    githubSha256: sha,
    githubSyncedAt: new Date().toISOString(),
    githubSyncError: ''
  };
}

function hostOf(urlStr) {
  try { return new URL(urlStr).host; } catch { return ''; }
}

export function buildDownloadSources(release = {}, originBase = '', localMeta = null) {
  const sources = [];
  const rawCdn = cleanUrl(release.r2PublicUrl || release.windowsUrl || '', { allowLocalHttp: true });
  const cdnHost = rawCdn ? hostOf(rawCdn).toLowerCase() : '';
  const isGithubHost = Boolean(cdnHost && (cdnHost === 'github.com' || cdnHost.endsWith('.github.com') || cdnHost === 'objects.githubusercontent.com'));
  if (rawCdn && !isGithubHost) {
    sources.push({
      id: 'cloudflare',
      name: 'Cloudflare CDN',
      domain: hostOf(rawCdn) || 'cdn',
      url: rawCdn,
      kind: 'cdn',
      speedLimitKbps: 0
    });
  }
  if (localMeta && originBase) {
    const siteUrl = `${originBase.replace(/\/+$/, '')}/api/client/download/windows?direct=1`;
    sources.push({
      id: 'site',
      name: '本站服务端',
      domain: hostOf(siteUrl) || 'site',
      url: siteUrl,
      kind: 'server',
      speedLimitKbps: Number(release.downloadLimitKbps || 0)
    });
  }
  // 只要已配置服务端托管通道（Cloudflare CDN 或本站服务端）或模式非 github，不再下发 GitHub 镜像源
  const mode = release.distributionMode || 'server';
  if (sources.length > 0 || mode !== 'github') {
    return sources;
  }
  const ghRaw = cleanUrl(release.githubAssetUrl || '', { allowLocalHttp: true });
  if (ghRaw) {
    for (const m of GITHUB_MIRRORS) {
      const targetUrl = m.prefix && !ghRaw.startsWith(m.prefix) && !ghRaw.startsWith('http://127.0.0.1')
        ? `${m.prefix}${ghRaw}`
        : ghRaw;
      if (m.prefix && ghRaw.startsWith('http://127.0.0.1')) continue;
      sources.push({
        id: m.id,
        name: m.name,
        domain: m.prefix ? m.domain : (hostOf(ghRaw) || m.domain),
        url: targetUrl,
        kind: 'mirror',
        speedLimitKbps: 0
      });
    }
  }
  return sources;
}
