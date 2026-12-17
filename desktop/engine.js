import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, rename, readFile, rm } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import AdmZip from 'adm-zip';

const run=promisify(execFile);
export const version='v1.19.35';
const origin='https://github.com/MetaCubeX/mihomo/releases/download';
const assets={
  x64:['amd64-compatible','ef7dd4dfd66a3c0f89325b6a69a946ca0962f5419c2e35df70d64647cde5dc6a'],
  arm64:['arm64','1c97ca17a867bad9a5052cb3a3e2773c7ae6da814acb662c6047549ed7c243d2']
};
const mirrors=[
  url=>url,
  url=>'https://ghfast.top/'+url,
  url=>'https://gh-proxy.com/'+url
];
const sha=value=>createHash('sha256').update(value).digest('hex');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function createEngine(directory,{ testUrl='https://www.gstatic.com/generate_204', downloadFetch=fetch, downloadMirrors=mirrors }={}) {
  let installation;
  const binary=join(directory,'mihomo.exe');
  const childDirs=new Map();
  let busy=false;
  const info=async()=>{
    try {
      const mark=JSON.parse(await readFile(join(directory,'version.json'),'utf8'));
      const hash=sha(await readFile(binary));
      return mark.version===version && mark.hash===hash ? {installed:true,version,mirror:mark.mirror} : {installed:false,version};
    } catch { return {installed:false,version}; }
  };

  async function install() {
    if (installation) return installation;
    installation=(async()=>{
      const current=await info();
      if (current.installed) return current;
      if (process.platform!=='win32' || !assets[process.arch]) throw new Error('此版本支持 Windows x64 和 ARM64');
      await mkdir(directory,{recursive:true});
      const [arch,digest]=assets[process.arch];
      const official=`${origin}/${version}/mihomo-windows-${arch}-${version}.zip`;
      for (const mirror of downloadMirrors) {
        try {
          const url=mirror(official);
          const response=await downloadFetch(url,{signal:AbortSignal.timeout(60000)});
          if (!response.ok || !response.body) throw new Error('下载失败');
          const buffers=[];
          let size=0;
          for await (const chunk of response.body) {
            size+=chunk.length;
            if (size>36*1024*1024) throw new Error('核心安装包过大');
            buffers.push(chunk);
          }
          const archive=Buffer.concat(buffers);
          if (sha(archive)!==digest) throw new Error('下载文件 SHA-256 不匹配');
          const executable=new AdmZip(archive).getEntries().find(item=>/^mihomo[^\\/]*\.exe$/i.test(item.entryName));
          if (!executable || executable.header.size>65*1024*1024) throw new Error('安装包内没有对应核心');
          const data=executable.getData();
          await writeFile(binary+'.tmp',data);
          const {stdout}=await run(binary+'.tmp',['-v'],{windowsHide:true,timeout:5000}).catch(async()=>{
            // Windows requires an executable suffix for some process launch paths.
            await rename(binary+'.tmp',binary);
            return run(binary,['-v'],{windowsHide:true,timeout:5000});
          });
          if (!stdout.includes(version)) throw new Error('核心版本不符');
          try { await rename(binary+'.tmp',binary); } catch (error) { if (error.code!=='ENOENT') throw error; }
          const mark={version,hash:sha(data),mirror:new URL(url).host};
          await writeFile(join(directory,'version.json'),JSON.stringify(mark));
          return {installed:true,version,mirror:mark.mirror};
        } catch { /* Try the next independently hosted mirror with the same pinned hash. */ }
      }
      throw new Error('Mihomo 官方源和备用镜像均未能完成校验下载');
    })().finally(()=>{ installation=null; });
    return installation;
  }

  async function availablePort() {
    const server=createServer();
    return new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',()=>{ const {port}=server.address(); server.close(()=>resolve(port)); });
    });
  }

  async function test(nodes,onProgress=()=>{}) {
    if (busy) throw new Error('已有测速任务在运行');
    if (!Array.isArray(nodes) || !nodes.length || nodes.length>50000) throw new Error('请选择要测试的节点');
    busy=true;
    const results=[];
    try {
      await install();
      // Fresh private controller and bounded config size for each group.
      for (let offset=0;offset<nodes.length;offset+=200) {
        const batch=nodes.slice(offset,offset+200);
        const work=await mkdtemp(join(tmpdir(),'mcii-mihomo-'));
        let child;
        try {
          const port=await availablePort();
          const secret=randomBytes(32).toString('hex');
          const base=`http://127.0.0.1:${port}`;
          const config=join(work,'config.yaml');
          const proxies=batch.map((entry,i)=>({...entry.config,name:`mcii-${i}`}));
          await writeFile(config,stringify({
            'mixed-port':0, 'allow-lan':false, 'external-controller':`127.0.0.1:${port}`, secret,
            mode:'rule', 'log-level':'silent', ipv6:true, 'geo-auto-update':false,
            tun:{enable:false}, dns:{enable:false}, proxies
          },{lineWidth:0}));
          child=spawn(binary,['-d',work,'-f',config],{windowsHide:true,stdio:'ignore'});
          childDirs.set(child,work);
          let spawnError=false;
          child.on('error',()=>{ spawnError=true; });
          const headers={Authorization:`Bearer ${secret}`};
          let ready=false;
          for (let tries=0;tries<30;tries++) {
            if (spawnError || child.exitCode!==null) break;
            try { ready=(await fetch(base+'/version',{headers,signal:AbortSignal.timeout(500)})).ok; } catch {}
            if (ready) break;
            await sleep(120);
          }
          if (!ready) {
            // One unsupported config can prevent the engine from loading the batch.
            // Retry individually so one malformed node cannot mask healthy ones.
            if (batch.length>1) {
              await stop(child);
              childDirs.delete(child);
              const single=await testSingles(batch,onProgress,results.length,nodes.length);
              results.push(...single);
              continue;
            }
            if (spawnError) throw new Error('Mihomo 本机进程无法启动');
            results.push({id:batch[0].id,outcome:'fail'});
            onProgress({completed:results.length,total:nodes.length});
            continue;
          }
          let cursor=0;
          await Promise.all(Array.from({length:Math.min(batch.length,6)},async()=>{
            while (cursor<batch.length) {
              const i=cursor++;
              const result=await measure(base,headers,`mcii-${i}`,batch[i].id,testUrl);
              results.push(result);
              onProgress({completed:results.length,total:nodes.length});
            }
          }));
        } finally {
          await stop(child);
          childDirs.delete(child);
          await rm(work,{force:true,recursive:true,maxRetries:3,retryDelay:150}).catch(()=>{});
        }
      }
      return results;
    } finally { busy=false; }
  }

  async function testSingles(batch,progress,offset,total) {
    const results=[];
    // A separate wrapper avoids touching the outer batch's concurrency guard.
    const engine=createEngine(directory,{testUrl,downloadFetch,downloadMirrors});
    for (const entry of batch) {
      results.push(...await engine.test([entry]));
      progress({completed:offset+results.length,total});
    }
    return results;
  }

  return {info,install,test,stopAll(){ for (const child of childDirs.keys()) child.kill(); }};
}

async function measure(base,headers,name,id,url) {
  const params=new URLSearchParams({timeout:'5000',url});
  try {
    const response=await fetch(`${base}/proxies/${encodeURIComponent(name)}/delay?${params}`,{headers,signal:AbortSignal.timeout(6500)});
    const data=await response.json();
    if (response.ok && Number.isFinite(data.delay)) return {id,outcome:'pass',delay:data.delay};
    return {id,outcome:/timeout|deadline/i.test(data.message ?? '') ? 'timeout':'fail'};
  } catch (error) { return {id,outcome:error.name==='TimeoutError' ? 'timeout':'fail'}; }
}

async function stop(child) {
  if (!child || child.exitCode!==null || child.signalCode) return;
  child.kill();
  await Promise.race([new Promise(resolve=>child.once('close',resolve)),sleep(1200)]);
}
