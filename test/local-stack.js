import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { createClient } from 'redis';

export async function openPort() {
  const server=createServer();
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{ const {port}=server.address(); server.close(()=>resolve(port)); });
  });
}

async function redisPath() {
  if (process.env.MCII_REDIS_EXE) return process.env.MCII_REDIS_EXE;
  if (process.platform!=='win32') return 'redis-server';
  const root=resolve('.local/tools/redis');
  for (const folder of await readdir(root).catch(()=>[])) {
    const file=join(root,folder,'redis-server.exe');
    if (await access(file).then(()=>true,()=>false)) return file;
  }
  throw new Error('请设置 MCII_REDIS_EXE 或把 Windows Redis 解压到 .local/tools/redis');
}

export async function startLocalStack({ persistent=false, pgPort, redisPort }={}) {
  const runtime=join(process.env.LOCALAPPDATA ?? tmpdir(),'MCII-Next-Local');
  const temporary=persistent ? null : await mkdtemp(join(tmpdir(),'mcii-next-test-'));
  const data=join(persistent ? runtime : temporary,'postgres');
  await mkdir(data,{recursive:true});
  const databasePort=pgPort ?? await openPort();
  const redisServerPort=redisPort ?? await openPort();
  const username='mcii';
  const password='mcii-local-db-password';
  if (process.platform!=='win32' || process.arch!=='x64') throw new Error('Windows x64 以外请用 Compose 提供测试数据库');
  const exec=promisify(execFile);
  // Native initdb re-exec can fail under a Unicode workspace path.
  const require=createRequire(import.meta.url);
  const packageRoot=resolve(require.resolve('@embedded-postgres/windows-x64'),'../..');
  const packageInfo=JSON.parse(await readFile(join(packageRoot,'package.json'),'utf8'));
  const native=join(runtime,'postgres-'+packageInfo.version);
  if (!await access(join(native,'bin','pg_ctl.exe')).then(()=>true,()=>false)) {
    await mkdir(runtime,{recursive:true});
    await cp(join(packageRoot,'native'),native,{recursive:true});
  }
  const pgctl=join(native,'bin','pg_ctl.exe');
  const options={windowsHide:true,timeout:25000};
  const redisExe=await redisPath();
  const redisData=await mkdtemp(join(tmpdir(),'mcii-redis-'));
  const redisProcess=spawn(redisExe,[
    '--bind','127.0.0.1','--port',String(redisServerPort),'--dir',redisData,
    '--save','','--appendonly','no','--maxmemory','32mb','--maxmemory-policy','volatile-lru'
  ],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let redisError;
  redisProcess.once('error',error=>{ redisError=error; });
  redisProcess.stderr.on('data',value=>{ redisError=Error(String(value).trim()); });
  const cacheUrl=`redis://127.0.0.1:${redisServerPort}`;
  let running=false;
  async function close() {
    try { if (running) await exec(pgctl,['-D',data,'-w','-t','10','-m','fast','stop'],options); }
    finally {
      if (redisProcess.exitCode===null) {
        const stopped=new Promise(resolve=>redisProcess.once('close',resolve));
        redisProcess.kill(); await Promise.race([stopped,wait(1000)]);
      }
      await rm(redisData,{recursive:true,force:true}).catch(()=>{});
      if (temporary) await rm(temporary,{recursive:true,force:true}).catch(()=>{});
    }
  }
  try {
    let available=false;
    for (let i=0;i<35;i++) {
      if (redisError) throw redisError;
      const client=createClient({url:cacheUrl,socket:{connectTimeout:500,reconnectStrategy:false}});
      client.on('error',()=>{});
      try { await client.connect(); available=true; await client.close(); break; } catch { if (client.isOpen) client.destroy(); }
      await wait(150);
    }
    if (!available) throw new Error('本地 Redis 启动失败');
    if (!await access(join(data,'PG_VERSION')).then(()=>true,()=>false)) {
      const secret=join(redisData,'pg-password');
      await writeFile(secret,password+'\n');
      try { await exec(join(native,'bin','initdb.exe'),['-D',data,'-U',username,'-A','scram-sha-256','--pwfile',secret,'--locale=C','-E','UTF8'],options); }
      finally { await rm(secret,{force:true}); }
    }
    // Keep the open log outside the data directory that Windows must sync during recovery.
    const log=join(temporary ?? runtime,'postgres-local-server.log');
    await exec(pgctl,['-D',data,'-l',log,'-o',
      `-h 127.0.0.1 -p ${databasePort} -c shared_buffers=32MB -c max_connections=16`,'-w','-t','45','start'],
      {...options,timeout:50000});
    running=true;
    const client=new Client({host:'127.0.0.1',port:databasePort,user:username,password,database:'postgres'});
    await client.connect();
    try { if (!(await client.query("SELECT 1 FROM pg_database WHERE datname='mcii'")).rowCount) await client.query('CREATE DATABASE mcii'); }
    finally { await client.end(); }
    return { databaseUrl:`postgresql://${username}:${password}@127.0.0.1:${databasePort}/mcii`,redisUrl:cacheUrl,close };
  } catch (error) { await close(); throw error; }
}
