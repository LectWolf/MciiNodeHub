import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { exportYaml, normalizeNodes } from '../src/nodes.js';
import { countryOf, fetchUpstream } from '../src/net.js';
import { buildSubOrigins, isLocalHostName, normalizeOrigin, serializeSubscription } from '../src/server.js';

const good={name:'Local sample',type:'ss',server:'sample.example',port:443,cipher:'aes-128-gcm',password:'fixture'};

test('normalizes and deduplicates by connection parameters; exports a valid policy group',()=>{
  const parsed=normalizeNodes(JSON.stringify([good,{...good,name:'Renamed'},{...good,port:444},{...good,'certificate-path':'private.pem'}]));
  assert.deepEqual([parsed.nodes.length,parsed.duplicates,parsed.skipped],[2,1,1]);
  const exported=parse(exportYaml(parsed.nodes.map(node=>node.config)));
  assert.equal(exported.proxies[1].name,'Local sample (2)');
  assert.deepEqual(exported['proxy-groups'][0].proxies,exported.proxies.map(node=>node.name));
});

test('supports share links (including ssr/tuic) and full Clash YAML configs, rejecting local upstreams',async()=>{
  const ssrPayload=`ssr.example:8443:auth_aes128_md5:aes-128-cfb:tls1.2_ticket_auth:${Buffer.from('pw123').toString('base64url')}/?remarks=${Buffer.from('香港 SSR').toString('base64url')}`;
  const ssrLink='ssr://'+Buffer.from(ssrPayload).toString('base64url');
  const tuicLink='tuic://5fac9665-9db4-46dd-953a-d72fb7bedf6c:pw@tuic.example:443?congestion_control=bbr#TUIC节点';
  const parsedMulti=normalizeNodes(`${ssrLink}\n${tuicLink}`);
  assert.equal(parsedMulti.nodes.length,2);
  assert.equal(parsedMulti.nodes[0].config.type,'ssr');
  assert.equal(parsedMulti.nodes[0].config.name,'香港 SSR');
  assert.equal(parsedMulti.nodes[1].config.type,'tuic');

  const fullClash='port: 7890\nsocks-port: 7891\nallow-lan: false\nmode: Rule\nlog-level: info\nexternal-controller: 127.0.0.1:9090\nproxies:\n  - { name: ClashA, type: ss, server: a.example, port: 443, cipher: aes-128-gcm, password: ok }\n';
  const parsedClash=normalizeNodes(fullClash);
  assert.equal(parsedClash.nodes.length,1);
  assert.equal(parsedClash.nodes[0].config.name,'ClashA');

  const parsed=normalizeNodes('vless://5fac9665-9db4-46dd-953a-d72fb7bedf6c@x.example:443?security=tls&type=ws&path=%2Fx#Example');
  assert.equal(parsed.nodes[0].config['ws-opts'].path,'/x');
  await assert.rejects(fetchUpstream('https://127.0.0.1/sub'),{status:422});
  await assert.rejects(fetchUpstream('https://[::ffff:127.0.0.1]/sub'),{status:422});
  assert.equal(countryOf('114.114.114.114'),'CN');
  assert.equal(countryOf('127.0.0.1'),null);
  assert.equal(countryOf('8.8.8.8'),null);
});

test('resolves public vs local subscription origins and hides public flag on localhost',()=>{
  assert.equal(isLocalHostName('127.0.0.1'),true);
  assert.equal(isLocalHostName('localhost'),true);
  assert.equal(isLocalHostName('192.168.1.10'),true);
  assert.equal(isLocalHostName('proxy.mcii.cc'),false);
  assert.equal(normalizeOrigin('https://proxy.mcii.cc/path/'), 'https://proxy.mcii.cc');
  assert.equal(normalizeOrigin('javascript:alert(1)'), null);

  const localOrigins=buildSubOrigins({req:{headers:{host:'127.0.0.1:8764'},socket:{remoteAddress:'127.0.0.1'}},localPort:8764});
  const localSub=serializeSubscription({id:'1',token:'abc123'},localOrigins);
  assert.equal(localSub.isPublicUrl,false);
  assert.equal(localSub.publicUrl,null);
  assert.equal(localSub.localUrl,'http://127.0.0.1:8764/sub/abc123');
  assert.equal(localSub.url,'http://127.0.0.1:8764/sub/abc123');

  const envOrigins=buildSubOrigins({req:{headers:{host:'127.0.0.1:8764'},socket:{remoteAddress:'127.0.0.1'}},configuredOrigin:new URL('https://sub.mcii.cc'),localPort:8764});
  const envSub=serializeSubscription({id:'1',token:'abc123'},envOrigins);
  assert.equal(envSub.isPublicUrl,true);
  assert.equal(envSub.publicUrl,'https://sub.mcii.cc/sub/abc123');
  assert.equal(envSub.url,'https://sub.mcii.cc/sub/abc123');
  assert.equal(envSub.localUrl,'http://127.0.0.1:8764/sub/abc123');

  const siteOrigins=buildSubOrigins({req:{headers:{host:'127.0.0.1:8764'},socket:{remoteAddress:'127.0.0.1'}},siteSettings:{publicOrigin:'https://proxy.mcii.cc/'},configuredOrigin:new URL('https://sub.mcii.cc'),localPort:8764});
  const siteSub=serializeSubscription({id:'1',token:'abc123'},siteOrigins);
  assert.equal(siteSub.isPublicUrl,true);
  assert.equal(siteSub.publicUrl,'https://proxy.mcii.cc/sub/abc123');
  assert.equal(siteSub.url,'https://proxy.mcii.cc/sub/abc123');
});
