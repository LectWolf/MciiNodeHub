import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { exportYaml, normalizeNodes } from '../src/nodes.js';
import { countryOf, fetchUpstream } from '../src/net.js';

const good={name:'Local sample',type:'ss',server:'sample.example',port:443,cipher:'aes-128-gcm',password:'fixture'};

test('normalizes and deduplicates by connection parameters; exports a valid policy group',()=>{
  const parsed=normalizeNodes(JSON.stringify([good,{...good,name:'Renamed'},{...good,port:444},{...good,'certificate-path':'private.pem'}]));
  assert.deepEqual([parsed.nodes.length,parsed.duplicates,parsed.skipped],[2,1,1]);
  const exported=parse(exportYaml(parsed.nodes.map(node=>node.config)));
  assert.equal(exported.proxies[1].name,'Local sample (2)');
  assert.deepEqual(exported['proxy-groups'][0].proxies,exported.proxies.map(node=>node.name));
});

test('supports share links and rejects local upstreams without connecting',async()=>{
  const parsed=normalizeNodes('vless://5fac9665-9db4-46dd-953a-d72fb7bedf6c@x.example:443?security=tls&type=ws&path=%2Fx#Example');
  assert.equal(parsed.nodes[0].config['ws-opts'].path,'/x');
  await assert.rejects(fetchUpstream('https://127.0.0.1/sub'),{status:422});
  await assert.rejects(fetchUpstream('https://[::ffff:127.0.0.1]/sub'),{status:422});
  assert.equal(countryOf('114.114.114.114'),'CN');
  assert.equal(countryOf('127.0.0.1'),null);
  assert.equal(countryOf('8.8.8.8'),null);
});
