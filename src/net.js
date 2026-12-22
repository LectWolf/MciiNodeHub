import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { readFileSync } from 'node:fs';
import ipaddr from 'ipaddr.js';
import { HttpError, maxBody, parseQuota } from './nodes.js';

const v4 = [];
const v6 = [];

function numeric(ip) { return ip.toByteArray().reduce((value, byte) => value * 256 + byte, 0); }
const chinaData = readFileSync(new URL('../data/cn.txt', import.meta.url),'utf8');
for (const line of chinaData.trim().split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  if (line.includes('/')) { v6.push(ipaddr.parseCIDR(line)); continue; }
  const [address,length] = line.split(' ');
  const start = numeric(ipaddr.parse(address));
  v4.push([start, start + Number(length) - 1]);
}
v4.sort(([a],[b]) => a-b);

export function countryOf(address) {
  if (!address || !ipaddr.isValid(address)) return null;
  const ip = ipaddr.process(address);
  if (ip.kind()==='ipv6') return v6.some(prefix=>ip.match(prefix)) ? 'CN' : null;
  const value = numeric(ip);
  let start=0, end=v4.length;
  while (start<end) {
    const mid=(start+end)>>>1;
    if (v4[mid][1]<value) start=mid+1;
    else end=mid;
  }
  return v4[start]?.[0]<=value ? 'CN' : null;
}

export function validatedUpstream(value) {
  if (typeof value !== 'string' || value.length>8000) throw new HttpError(422,'订阅地址无效');
  let url;
  try { url=new URL(value); } catch { throw new HttpError(422,'订阅地址无效'); }
  const defaultPort = url.protocol === 'http:' ? 80 : 443;
  const portNum = url.port ? Number(url.port) : defaultPort;
  const schemeOk = url.protocol === 'https:' || url.protocol === 'http:';
  const portOk = portNum === 80 || portNum === 443 || (Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535);
  if (!schemeOk || url.username || url.password || !portOk) {
    throw new HttpError(422,'请使用公网 HTTP/HTTPS 订阅地址');
  }
  url.hash='';
  return url;
}

function publicAddress(address) {
  return ipaddr.process(address).range()==='unicast';
}

async function resolvePublic(url, signal) {
  const hostname=url.hostname.replace(/^\[(.*)\]$/,'$1');
  const ipVersion=isIP(hostname);
  let timer;
  let candidates;
  try {
    candidates = ipVersion ? [{address:hostname, family:ipVersion}] : await Promise.race([
      lookup(hostname, {all:true}),
      new Promise((_,reject) => { timer=setTimeout(()=>reject(new Error('dns timeout')),4000); })
    ]);
  } finally { clearTimeout(timer); }
  signal.throwIfAborted();
  if (!candidates.length || candidates.some(({address})=>!publicAddress(address))) throw new HttpError(422,'来源必须使用公网地址');
  return candidates.find(({family})=>family===4) || candidates[0];
}

export async function fetchUpstream(value, { timeoutMs = 20000, etag = null, lastModified = null } = {}) {
  let url=validatedUpstream(value);
  const effectiveTimeout=Math.min(60000,Math.max(2000,Number(timeoutMs) || 20000));
  const signal=AbortSignal.timeout(effectiveTimeout);
  try {
    for (let hop=0; hop<4; hop++) {
      const ip=await resolvePublic(url,signal);
      const reqFn=url.protocol==='http:' ? httpRequest : httpsRequest;
      const headers={ 'User-Agent':'clash.meta', Accept:'text/plain, application/yaml, application/json' };
      if (hop===0) {
        if (typeof etag==='string' && etag.trim() && etag.length<=256) headers['If-None-Match']=etag.trim();
        if (typeof lastModified==='string' && lastModified.trim() && lastModified.length<=128) headers['If-Modified-Since']=lastModified.trim();
      }
      const result=await new Promise((resolve,reject) => {
        const req=reqFn(url,{
          signal, family:ip.family, agent:false,
          lookup:(_host,options,callback)=>options.all ? callback(null,[ip]) : callback(null,ip.address,ip.family),
          headers
        }, response => {
          response.on('error',reject);
          const status=response.statusCode;
          if ([301,302,303,307,308].includes(status) && response.headers.location) {
            response.destroy(); resolve({ redirect:response.headers.location }); return;
          }
          if (status===304) {
            response.destroy();
            resolve({
              notModified:true,
              body:null,
              etag:typeof response.headers.etag==='string' ? response.headers.etag.slice(0,256) : (etag || null),
              lastModified:typeof response.headers['last-modified']==='string' ? response.headers['last-modified'].slice(0,128) : (lastModified || null),
              quota:parseQuota(response.headers['subscription-userinfo'])
            });
            return;
          }
          if (status!==200) {
            response.destroy(); reject(new HttpError(502,`上游返回 HTTP ${status}`)); return;
          }
          const buffers=[];
          let size=0;
          response.on('data', chunk => {
            size+=chunk.length;
            if (size>maxBody) {
              response.destroy(new HttpError(422,'上游订阅超过 32 MiB'));
              return;
            }
            buffers.push(chunk);
          });
          response.on('end',()=>resolve({
            notModified:false,
            body:Buffer.concat(buffers).toString('utf8'),
            etag:typeof response.headers.etag==='string' ? response.headers.etag.slice(0,256) : null,
            lastModified:typeof response.headers['last-modified']==='string' ? response.headers['last-modified'].slice(0,128) : null,
            quota:parseQuota(response.headers['subscription-userinfo'])
          }));
        });
        req.on('error',reject);
        req.end();
      });
      if (!result.redirect) return result;
      url=validatedUpstream(new URL(result.redirect,url).href);
    }
    throw new HttpError(502,'上游跳转次数过多');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502,'上游订阅拉取失败或超时');
  }
}
