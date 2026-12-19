import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DataKeyError, isSealedBuffer, isSealedText, parseDataKey, PURPOSES, sealAppSecrets, sealBuffer, sealText, unsealAppSecrets, unsealBuffer, unsealLegacyText, unsealText } from '../src/crypto.js';
import { detectExportFormat, nodeToShareUri, renderV2raySubscription } from '../src/export-v2ray.js';
import { codeEmailTemplate, previewEmailTemplate, testEmailTemplate } from '../src/mailer.js';
import {
  buildDownloadSources,
  downloadReleaseAssetToLocal,
  maskClientRelease,
  normalizeClientRelease,
  signR2PutHeaders,
  syncGithubRelease
} from '../src/release-dist.js';
import { normalizeNodes } from '../src/nodes.js';
import { validateProfile } from '../src/profiles.js';
import {
  buildAuditSummary,
  parseExcludePattern,
  transformAccountRow,
  transformRuleProfileRow,
  transformSourceRow,
  transformSubscriptionRow
} from '../scripts/migrate-mysql.mjs';

test('AES-256-GCM encryption seals/unseals text, buffers, secrets and rejects wrong keys', () => {
  const rawHex = randomBytes(32).toString('hex');
  const key = parseDataKey(rawHex);
  const wrongKey = parseDataKey(randomBytes(32).toString('base64'));

  const sealedUrl = sealText(key, PURPOSES.sourceUrl, 'https://example.com/sub?token=secret');
  assert.equal(isSealedText(sealedUrl), true);
  assert.equal(sealText(key, PURPOSES.sourceUrl, sealedUrl), sealedUrl);
  assert.equal(unsealText(key, PURPOSES.sourceUrl, sealedUrl), 'https://example.com/sub?token=secret');
  assert.throws(() => unsealText(wrongKey, PURPOSES.sourceUrl, sealedUrl), DataKeyError);
  assert.throws(() => unsealText(null, PURPOSES.sourceUrl, sealedUrl), DataKeyError);
  assert.throws(() => unsealText(key, PURPOSES.legacySourceUrl, sealedUrl), DataKeyError);

  const plainBuf = Buffer.from('hello-mcii-gzip-payload');
  const sealedBuf = sealBuffer(key, PURPOSES.sourceBody, plainBuf);
  assert.equal(isSealedBuffer(sealedBuf), true);
  assert.deepEqual(unsealBuffer(key, PURPOSES.sourceBody, sealedBuf), plainBuf);
  assert.throws(() => unsealBuffer(wrongKey, PURPOSES.sourceBody, sealedBuf), DataKeyError);

  const appCfg = { github: { enabled: true, clientId: 'cid', clientSecret: 'sec-123' }, password: 'smtp-password' };
  const sealedCfg = sealAppSecrets(key, appCfg);
  assert.equal(isSealedText(sealedCfg.github.clientSecret), true);
  assert.equal(isSealedText(sealedCfg.password), true);
  assert.deepEqual(unsealAppSecrets(key, sealedCfg), appCfg);
});

test('UA export detection & V2Ray share URI serialization work for all standard protocols', () => {
  assert.equal(detectExportFormat('v2ray', 'clash-verge/v1.0'), 'v2ray');
  assert.equal(detectExportFormat('clash', 'v2rayN/6.0'), 'clash');
  assert.equal(detectExportFormat('auto', 'v2rayN/6.45'), 'v2ray');
  assert.equal(detectExportFormat('', 'Shadowrocket/2.2'), 'v2ray');
  assert.equal(detectExportFormat('', 'FlClash/0.8 Mihomo'), 'clash');
  assert.equal(detectExportFormat('', 'curl/8.0'), 'clash');

  const ssUri = nodeToShareUri({ name: '香港 SS', type: 'ss', server: '1.2.3.4', port: 443, cipher: 'aes-128-gcm', password: 'pass' });
  assert.match(ssUri, /^ss:\/\//);

  const vlessUri = nodeToShareUri({
    name: '日本 Reality', type: 'vless', server: 'jp.example', port: 443,
    uuid: '10d28e76-2caa-4c09-b631-6ed0cef3510d', flow: 'xtls-rprx-vision', servername: 'www.apple.com',
    'reality-opts': { 'public-key': 'pub123', 'short-id': 'ab12' }
  });
  assert.match(vlessUri, /^vless:\/\/10d28e76.*security=reality.*pbk=pub123/);

  const hy2Uri = nodeToShareUri({ name: '狮城 HY2', type: 'hysteria2', server: 'sg.example', port: 8443, password: 'pw', 'skip-cert-verify': true });
  assert.match(hy2Uri, /^hy2:\/\/pw@sg\.example:8443\?.*insecure=1/);

  const rendered = renderV2raySubscription([
    { config: { name: '日本 SS', type: 'ss', server: 'jp.example', port: 443, cipher: 'aes-128-gcm', password: 'pw' } },
    { config: { name: '链式节点', type: 'ss', server: 'relay.example', port: 443, cipher: 'aes-128-gcm', password: 'pw', 'dialer-proxy': 'front' } }
  ]);
  assert.equal(rendered.skipped, 1);
  const decoded = Buffer.from(rendered.body.toString('utf8'), 'base64').toString('utf8');
  assert.match(decoded, /^ss:\/\//);
});

test('MySQL migration helpers audit passwordless accounts and decrypt/re-encrypt records cleanly', async () => {
  const legacyKey = parseDataKey(randomBytes(32).toString('hex'));
  const targetKey = parseDataKey(randomBytes(32).toString('hex'));

  const users = [
    { id: 1, username: 'Admin', display_name: '管理员', role: 'admin', enabled: 1, password_hash: '$2a$10$hash' },
    { id: 2, username: 'gh_user', display_name: 'GH用户', role: 'user', enabled: 1, password_hash: '' },
    { id: 3, username: 'mail_user', display_name: '邮箱用户', email: 'User@Example.COM', role: 'user', enabled: 1, password_hash: '' },
    { id: 4, username: 'ghost', display_name: '死号', role: 'user', enabled: 1, password_hash: '' }
  ];
  const identities = [{ provider: 'github', subject: '10086', user_id: 2 }];
  const sourcesRaw = [
    {
      id: 10, owner_id: 2, name: '旧站订阅源', kind: 'url',
      url: sealText(legacyKey, PURPOSES.legacySourceUrl, 'https://upstream.example/sub.yaml'),
      revision: 3, enabled: 1, max_users: 0,
      subscription_usage: JSON.stringify({ total_bytes: 1024, upload_bytes: 100, download_bytes: 124 })
    },
    {
      id: 11, owner_id: 2, name: '同名双节点源', kind: 'list',
      url: '', revision: 1, enabled: 1, max_users: 0
    }
  ];
  const subsRaw = [
    {
      id: 20, user_id: 2, name: '旧组合整源跟随', token: 'a'.repeat(32),
      nodes: JSON.stringify([{ node_id: 501, source_id: 10 }]),
      follow_ids: JSON.stringify([10]),
      source_ids: JSON.stringify([10]), rule_profile_id: 7
    },
    {
      id: 21, user_id: 2, name: '旧组合同名精准选点', token: 'b'.repeat(32),
      nodes: JSON.stringify([{ node_id: 502, source_id: 11 }]),
      follow_ids: JSON.stringify([]),
      source_ids: JSON.stringify([11]), rule_profile_id: null
    }
  ];

  const audit = buildAuditSummary(users, identities, sourcesRaw, subsRaw);
  assert.equal(audit.oauthOnly.length, 1);
  assert.equal(audit.oauthOnly[0].sourceCount, 2);
  assert.equal(audit.noPwdHasEmail.length, 1);
  assert.equal(audit.ghostUsers.length, 1);

  const usedNames = new Set();
  const usedEmails = new Set();
  const acc2 = transformAccountRow(users[1], usedNames, usedEmails);
  assert.equal(acc2.password_hash, '!oauth');
  assert.equal(acc2.username, 'gh_user');
  const acc3 = transformAccountRow(users[2], usedNames, usedEmails);
  assert.equal(acc3.email, 'user@example.com');

  const rp = transformRuleProfileRow({
    id: 7, user_id: 2, name: '私人规则', routing_enabled: 1, dns_enabled: 1,
    dns_servers: JSON.stringify(['223.5.5.5']),
    rules: JSON.stringify(['MATCH,NodePool']),
    groups: JSON.stringify([{ name: 'NodePool', type: 'select', include_all: 1, country_groups: 0, node_ids: [999] }])
  });
  assert.equal(rp.settings.rules[0], 'MATCH,MCII节点共享');
  assert.equal(rp.settings.groups[0].name, 'MCII节点共享');
  assert.equal(rp.settings.groups[0].includeAll, true);
  assert.equal(rp.settings.groups[0].countryGroups, false);
  assert.equal('node_ids' in rp.settings.groups[0], false);

  const rpNullGroups = transformRuleProfileRow({
    id: 8, user_id: 2, name: '空分组回退默认', routing_enabled: 1, dns_enabled: 0,
    dns_servers: '[]', rules: '[]', groups: null
  });
  assert.ok(Array.isArray(rpNullGroups.settings.groups) && rpNullGroups.settings.groups.length >= 1);
  assert.ok(rpNullGroups.settings.groups.some(g => g.name === 'MCII节点共享'));

  const sealedNodeCfg = sealText(legacyKey, PURPOSES.legacyNodeConfig, JSON.stringify({
    name: '旧节点1', type: 'ss', server: 'enc-host', port: 443, cipher: 'aes-128-gcm', password: 'pw'
  }));
  const sealedServer = sealText(legacyKey, PURPOSES.legacyNodeServer, '1.2.3.4');
  const migratedSrc = await transformSourceRow(sourcesRaw[0], [{
    source_id: 10, node_id: 501, node_name: '旧节点1', excluded: 0,
    status: 'up', latency_ms: 48, country_code: 'JP', server: sealedServer, config: JSON.stringify(sealedNodeCfg)
  }], { legacyKey, targetKey });

  assert.equal(unsealText(targetKey, PURPOSES.sourceUrl, migratedSrc.upstream_url), 'https://upstream.example/sub.yaml');
  assert.equal(migratedSrc.provider_passed, 1);
  assert.equal(migratedSrc.node_count, 1);
  assert.deepEqual(migratedSrc.exit_countries, ['JP']);
  assert.equal(migratedSrc.exit_regions[migratedSrc.fingerprints[0]].country, 'JP');
  assert.equal(migratedSrc.quota.remainingBytes, 800);

  // 同名但配置不同的两个节点：按指纹精确映射，不发生碰撞
  const dupCfg1 = sealText(legacyKey, PURPOSES.legacyNodeConfig, JSON.stringify({
    name: '同名节点', type: 'ss', server: 'dup-1.example', port: 443, cipher: 'aes-128-gcm', password: 'pw1'
  }));
  const dupCfg2 = sealText(legacyKey, PURPOSES.legacyNodeConfig, JSON.stringify({
    name: '同名节点', type: 'ss', server: 'dup-2.example', port: 443, cipher: 'aes-128-gcm', password: 'pw2'
  }));
  const migratedDup = await transformSourceRow(sourcesRaw[1], [
    { source_id: 11, node_id: 501, node_name: '同名节点', excluded: 0, status: 'up', latency_ms: 40, country_code: 'US', server: '', config: JSON.stringify(dupCfg1) },
    { source_id: 11, node_id: 502, node_name: '同名节点', excluded: 0, status: 'up', latency_ms: 60, country_code: 'SG', server: '', config: JSON.stringify(dupCfg2) }
  ], { legacyKey, targetKey });
  assert.equal(migratedDup.node_count, 2);
  assert.deepEqual(migratedDup.exit_countries, ['SG', 'US']);
  assert.notEqual(migratedDup.nodeIdMap.get(501).id, migratedDup.nodeIdMap.get(502).id);

  const sourceMap = new Map([[10, migratedSrc], [11, migratedDup]]);
  const migratedFollowSub = await transformSubscriptionRow(subsRaw[0], sourceMap);
  assert.equal(migratedFollowSub.token, 'a'.repeat(32));
  assert.deepEqual(migratedFollowSub.followed_source_ids, [migratedSrc.id]);
  assert.equal(migratedFollowSub.selected_sources[0].follow, true);
  assert.deepEqual(migratedFollowSub.selected_sources[0].nodes, []);

  const migratedPickSub = await transformSubscriptionRow(subsRaw[1], sourceMap);
  assert.deepEqual(migratedPickSub.followed_source_ids, []);
  assert.equal(migratedPickSub.selected_sources[0].follow, false);
  assert.equal(migratedPickSub.selected_sources[0].nodes.length, 1);
  assert.equal(migratedPickSub.selected_sources[0].nodes[0].id, migratedDup.nodeIdMap.get(502).id);
  assert.equal(unsealLegacyText(legacyKey, PURPOSES.legacyNodeServer, sealedServer), '1.2.3.4');

  // 新增强化断言：!email-reset、头像二进制、exclude_pattern、private、last_pulled_at、错峰时间
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const accMailReset = transformAccountRow(
    { ...users[2], avatar: fakePng, avatar_type: 'image/png', avatar_version: 3 },
    new Set(), new Set(), { hasOAuth: false }
  );
  assert.equal(accMailReset.password_hash, '!email-reset');
  assert.deepEqual(accMailReset.avatar_bytes, fakePng);
  assert.equal(accMailReset.avatar_mime, 'image/png');
  assert.equal(accMailReset.avatar_version, 3);

  assert.deepEqual(parseExcludePattern(' 美国 | 荷兰 | 美国 | TG '), ['美国', '荷兰', 'tg']);
  const staggerTime = new Date('2026-12-20T04:00:00Z');
  const migratedPriv = await transformSourceRow(
    { ...sourcesRaw[0], private: 1, exclude_pattern: '美国|荷兰' },
    [], { legacyKey, targetKey, nextRefreshAtOverride: staggerTime }
  );
  assert.equal(migratedPriv.is_private, true);
  assert.deepEqual(migratedPriv.filter_keywords, ['美国', '荷兰']);
  assert.equal(migratedPriv.next_refresh_at.toISOString(), staggerTime.toISOString());

  const pulledAt = '2026-12-18T10:00:00Z';
  const migratedPullSub = await transformSubscriptionRow(subsRaw[0], sourceMap, { lastPulledAt: pulledAt });
  assert.equal(migratedPullSub.last_pulled_at.toISOString(), new Date(pulledAt).toISOString());
});

test('supports masque/openvpn protocols and removes rule profile group/rule caps', () => {
  const parsed = normalizeNodes(JSON.stringify([
    { name: 'MASQUE节点', type: 'masque', server: 'mq.example', port: 443, 'private-key': 'k', 'public-key': 'p', ip: '172.16.0.2' },
    { name: 'OVPN节点', type: 'openvpn', server: 'ov.example', port: 1194, proto: 'udp' }
  ]));
  assert.equal(parsed.nodes.length, 2);
  assert.deepEqual(parsed.nodes.map(n => n.config.type).sort(), ['masque', 'openvpn']);

  const manyGroups = [
    { name: 'MCII节点共享', type: 'select', includeAll: true, countryGroups: true, groups: [], countries: [], interval: 300, tolerance: 50 },
    ...Array.from({ length: 70 }, (_, i) => ({
      name: `自定义组-${i}`, type: 'select', includeAll: false, countryGroups: false, groups: ['DIRECT'], countries: [], interval: 300, tolerance: 50
    }))
  ];
  const validated = validateProfile({
    name: '超多策略组规则',
    routingEnabled: true,
    dnsEnabled: true,
    dnsServers: Array.from({ length: 15 }, (_, i) => `1.1.${i}.1`),
    groups: manyGroups,
    rules: ['MATCH,MCII节点共享']
  });
  assert.equal(validated.groups.length, 71);
  assert.equal(validated.dnsServers.length, 15);
});

test('HTML email templates escape brand fields and admin console avoids native select/checkbox', () => {
  const regMail = codeEmailTemplate('register', '654321', { siteName: 'MCII <测试>', contactText: 'QQ 10001' });
  assert.match(regMail.html, /654321/);
  assert.match(regMail.html, /MCII &lt;测试&gt;/);
  assert.match(regMail.html, /QQ 10001/);
  assert.match(regMail.html, /<!doctype html>/i);

  const testMail = testEmailTemplate({ siteName: 'MCII 节点共享' });
  assert.match(testMail.html, /SMTP 邮件服务配置正常/);
  assert.match(previewEmailTemplate('reset').html, /482916/);

  const adminHtml = readFileSync(new URL('../ui/admin.html', import.meta.url), 'utf8');
  assert.equal(/<select[\s>]/i.test(adminHtml), false);
  assert.equal(/type=["']checkbox["']/i.test(adminHtml), false);
});

test('release distribution masks secrets, signs R2 SigV4, builds multi-channel sources, and parses GitHub releases', async () => {
  const rel = normalizeClientRelease({
    version: 'v1.2.3',
    r2Enabled: true,
    r2AccountId: 'acct123',
    r2Bucket: 'mcii-bin',
    r2AccessKeyId: 'ak_test',
    r2SecretAccessKey: 'sk_secret_value',
    r2PublicBaseUrl: 'https://dl.mcii.cc',
    githubToken: 'ghp_secret',
    githubAssetUrl: 'https://github.com/MCII-Official/MciiNodeHub/releases/download/v1.2.3/MCII-Desktop-Windows-x64-Portable.exe',
    windowsUrl: 'https://dl.mcii.cc/releases/MCII-Desktop-Windows-x64-Portable.exe'
  });
  const masked = maskClientRelease(rel);
  assert.equal(masked.hasR2Secret, true);
  assert.equal(masked.hasGithubToken, true);
  assert.equal(masked.r2Ready, true);
  assert.equal(masked.r2SecretAccessKey, undefined);
  assert.equal(masked.githubToken, undefined);

  // When Cloudflare R2 or local server binary exists, only server-managed channels are returned (no GitHub mirrors)
  const sources = buildDownloadSources(rel, 'https://sub.mcii.cc', { size: 1024 });
  assert.deepEqual(sources.map(s => s.id), ['cloudflare', 'site']);

  // Fallback to GitHub mirrors only when distributionMode is 'github' and neither R2 nor local binary exists
  const ghOnlyRel = normalizeClientRelease({
    version: '1.0.0',
    distributionMode: 'github',
    githubAssetUrl: 'https://github.com/LectWolf/MciiNodeHub/releases/download/v1.0.0/MCII-Desktop-Windows-x64-Portable.exe'
  });
  const ghSources = buildDownloadSources(ghOnlyRel, 'https://sub.mcii.cc', null);
  assert.ok(ghSources.some(s => s.id === 'github'));
  assert.ok(ghSources.some(s => s.id === 'ghfast'));

  // Ignore github.com links masquerading as CDN URL
  const fakeCdnRel = normalizeClientRelease({
    version: '1.0.0',
    distributionMode: 'server',
    windowsUrl: 'https://github.com/LectWolf/MciiNodeHub/releases/download/v1.0.0/app.exe',
    githubAssetUrl: 'https://github.com/LectWolf/MciiNodeHub/releases/download/v1.0.0/app.exe'
  });
  const siteOnlySources = buildDownloadSources(fakeCdnRel, 'https://sub.mcii.cc', { size: 1024 });
  assert.deepEqual(siteOnlySources.map(s => s.id), ['site']);

  const signed = signR2PutHeaders({
    endpointUrl: 'https://acct123.r2.cloudflarestorage.com',
    bucket: 'mcii-bin',
    objectKey: 'releases/app.exe',
    accessKeyId: 'ak_test',
    secretAccessKey: 'sk_secret_value',
    sha256: 'a'.repeat(64),
    contentLength: 1234,
    now: new Date('2026-12-19T12:00:00Z')
  });
  assert.match(signed.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=ak_test\/20261219\/auto\/s3\/aws4_request/);
  assert.equal(signed.headers['x-amz-content-sha256'], 'a'.repeat(64));

  const mockSha = 'b'.repeat(64);
  const synced = await syncGithubRelease({ githubRepo: 'MCII-Official/MciiNodeHub' }, {
    fetcher: async () => new Response(JSON.stringify({
      tag_name: 'v2.0.0',
      name: 'v2.0.0 正式版',
      body: `更新说明\nSHA256: ${mockSha}`,
      published_at: '2026-12-19T10:00:00Z',
      assets: [{
        name: 'MCII-Desktop-Windows-x64-Portable.exe',
        browser_download_url: 'https://github.com/MCII-Official/MciiNodeHub/releases/download/v2.0.0/MCII-Desktop-Windows-x64-Portable.exe',
        size: 8192
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  });
  assert.equal(synced.version, '2.0.0');
  assert.equal(synced.githubSha256, mockSha);
  assert.equal(synced.githubAssetSize, 8192);

  // Migration promotes specified adminEmails to admin
  const promoted = transformAccountRow(
    { id: 9, username: 'owner', display_name: 'Owner', email: 'admin@example.com', role: 'user', enabled: 1, password_hash: '$2a$10$abc' },
    new Set(),
    new Set(),
    { adminEmails: new Set(['admin@example.com']) }
  );
  assert.equal(promoted.is_admin, true);
});

test('downloadReleaseAssetToLocal validates magic header and sha256 atomically', async () => {
  const { mkdtemp, rm, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const prevDir = process.env.MCII_RELEASES_DIR;
  const dir = await mkdtemp(join(tmpdir(), 'mcii-rel-test-'));
  process.env.MCII_RELEASES_DIR = dir;
  try {
    const exeBytes = Buffer.from('MZfake-windows-binary-payload');
    const sha = createHash('sha256').update(exeBytes).digest('hex');
    const saved = await downloadReleaseAssetToLocal('https://example.com/MCII-Test.exe', {
      fileName: 'MCII-Test.exe',
      expectedSha256: sha,
      fetcher: async () => new Response(exeBytes, {
        status: 200,
        headers: { 'Content-Length': String(exeBytes.length) }
      })
    });
    assert.equal(saved.fileName, 'MCII-Test.exe');
    assert.equal(saved.size, exeBytes.length);
    assert.equal(saved.sha256, sha);
    assert.deepEqual(await readFile(saved.path), exeBytes);

    await assert.rejects(() => downloadReleaseAssetToLocal('https://example.com/bad.exe', {
      fileName: 'bad.exe',
      expectedSha256: '0'.repeat(64),
      fetcher: async () => new Response(exeBytes, { status: 200 })
    }), /SHA-256/);

    await assert.rejects(() => downloadReleaseAssetToLocal('https://example.com/not-pe.exe', {
      fileName: 'not-pe.exe',
      fetcher: async () => new Response(Buffer.from('not-an-exe'), { status: 200 })
    }), /文件头/);
  } finally {
    if (prevDir === undefined) delete process.env.MCII_RELEASES_DIR;
    else process.env.MCII_RELEASES_DIR = prevDir;
    await rm(dir, { recursive: true, force: true });
  }
});
