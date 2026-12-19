import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { Pool } from 'pg';
import { parseDataKey, PURPOSES, sealAppSecrets, sealBuffer, sealText, unsealLegacyText } from '../src/crypto.js';
import { cleanQuota, fingerprint, normalizeNodes } from '../src/nodes.js';
import { migrateLegacyProfile, officialProfile } from '../src/profiles.js';
import { rememberNodes } from '../src/compositions.js';

const zip = promisify(gzip);

export function legacySourceUuid(legacySourceId) {
  const hex = createHash('sha256').update(`mcii-legacy-source:${legacySourceId}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0') + hex.slice(18, 20),
    hex.slice(20, 32)
  ].join('-');
}

export function legacySubscriptionUuid(legacySubId) {
  const hex = createHash('sha256').update(`mcii-legacy-subscription:${legacySubId}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0') + hex.slice(18, 20),
    hex.slice(20, 32)
  ].join('-');
}

export function parseEnvFile(path) {
  if (!path || !existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function normalizeLegacyUsername(raw, id, usedSet) {
  let clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
  if (clean.length < 3) clean = `u_${clean || id}`.padEnd(3, '0');
  if (clean.length > 32) clean = clean.slice(0, 32);
  let candidate = clean;
  while (usedSet.has(candidate)) {
    const suffix = `_${id}`;
    candidate = clean.slice(0, Math.max(1, 32 - suffix.length)) + suffix;
  }
  usedSet.add(candidate);
  return candidate;
}

export function parseExcludePattern(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set();
  const out = [];
  for (const part of raw.split('|')) {
    const clean = part.trim().toLowerCase().slice(0, 80);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function transformAccountRow(row, usedUsernames, usedEmails, { hasOAuth = false, adminEmails = new Set() } = {}) {
  const hasPassword = Boolean(row.password_hash && String(row.password_hash).trim());
  const username = normalizeLegacyUsername(row.username, row.id, usedUsernames);
  let email = row.email ? String(row.email).trim().toLowerCase() : null;
  if (email) {
    if (usedEmails.has(email)) email = null;
    else usedEmails.add(email);
  }
  let passwordHash = hasPassword ? String(row.password_hash) : '!oauth';
  if (!hasPassword && !hasOAuth && email) {
    passwordHash = '!email-reset';
  }
  const hasAvatar = Buffer.isBuffer(row.avatar) && row.avatar.length > 0;
  const avatarMime = hasAvatar ? String(row.avatar_type || 'image/png').trim().slice(0, 64) : null;
  const avatarVersion = hasAvatar ? Math.max(1, Math.abs(Number(row.avatar_version || 1))) : 0;
  const promotedAdmin = Boolean(email && adminEmails && adminEmails.has(email));
  return {
    id: Number(row.id),
    username,
    email,
    email_verified_at: email && row.email_verified_at ? new Date(row.email_verified_at) : null,
    display_name: String(row.display_name || username).trim().slice(0, 48) || username,
    password_hash: passwordHash,
    avatar_bytes: hasAvatar ? row.avatar : null,
    avatar_mime: avatarMime,
    avatar_version: avatarVersion,
    enabled: Boolean(row.enabled),
    is_admin: String(row.role || '') === 'admin' || promotedAdmin,
    created_at: row.created_at ? new Date(row.created_at) : new Date()
  };
}

export function transformRuleProfileRow(row) {
  const dnsServers = parseJsonSafe(row.dns_servers, []);
  const rules = parseJsonSafe(row.rules, []);
  const rawGroups = parseJsonSafe(row.groups, null);
  const convertedGroups = Array.isArray(rawGroups) && rawGroups.length
    ? rawGroups.map(g => ({
        name: String(g?.name || '').trim(),
        type: g?.type || 'select',
        includeAll: g?.includeAll !== undefined ? Boolean(g.includeAll) : Boolean(g?.include_all),
        countryGroups: g?.countryGroups !== undefined
          ? Boolean(g.countryGroups)
          : (g?.country_groups !== undefined ? Boolean(g.country_groups) : true),
        groups: Array.isArray(g?.groups) ? g.groups.map(String) : [],
        countries: Array.isArray(g?.countries) ? g.countries.map(c => String(c).toUpperCase()) : [],
        interval: Number.isInteger(Number(g?.interval)) && Number(g.interval) >= 60 ? Number(g.interval) : 300,
        tolerance: Number.isInteger(Number(g?.tolerance)) && Number(g.tolerance) >= 0 ? Number(g.tolerance) : 50
      }))
    : structuredClone(officialProfile.groups);
  const base = {
    name: String(row.name || '私人规则').trim().slice(0, 80) || '私人规则',
    routingEnabled: Boolean(row.routing_enabled),
    dnsEnabled: Boolean(row.dns_enabled),
    dnsServers: Array.isArray(dnsServers) ? dnsServers : [],
    rules: Array.isArray(rules) ? rules : [],
    groups: convertedGroups
  };
  return {
    id: Number(row.id),
    owner_id: Number(row.user_id),
    settings: migrateLegacyProfile(base),
    updated_at: row.updated_at ? new Date(row.updated_at) : new Date()
  };
}

function parseJsonSafe(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try { return JSON.parse(String(val)); } catch { return fallback; }
}

export async function transformSourceRow(src, linkedNodes, { legacyKey, targetKey, ownerIdOverride = null, nextRefreshAtOverride = null }) {
  const plainUrl = src.url ? unsealLegacyText(legacyKey, PURPOSES.legacySourceUrl, src.url) : '';
  const isUrl = String(src.kind || '') === 'url' && Boolean(plainUrl);
  const configs = [];
  const metaByFp = new Map();
  const oldNodeIdToFp = new Map();
  const providerNodes = {};
  const exitRegions = {};

  for (const n of linkedNodes) {
    if (n.excluded) continue;
    let rawCfg = n.config;
    if (typeof rawCfg === 'string' && rawCfg.startsWith('"')) {
      try { rawCfg = JSON.parse(rawCfg); } catch {}
    }
    if (typeof rawCfg === 'string') {
      rawCfg = unsealLegacyText(legacyKey, PURPOSES.legacyNodeConfig, rawCfg);
    }
    const cfgObj = typeof rawCfg === 'object' && rawCfg !== null ? { ...rawCfg } : parseJsonSafe(rawCfg, null);
    if (!cfgObj || typeof cfgObj !== 'object') continue;
    if (n.server) {
      const serverPlain = unsealLegacyText(legacyKey, PURPOSES.legacyNodeServer, n.server);
      if (serverPlain) cfgObj.server = serverPlain;
    }
    if (typeof cfgObj.server === 'string') cfgObj.server = cfgObj.server.trim().replace(/^\[(.*)\]$/, '$1');
    if (cfgObj.port !== undefined) cfgObj.port = Number(cfgObj.port);
    if (n.node_name) cfgObj.name = String(n.node_name).trim().slice(0, 200);
    configs.push(cfgObj);
    const fp = fingerprint(cfgObj);
    oldNodeIdToFp.set(Number(n.node_id), fp);
    metaByFp.set(fp, {
      status: n.status,
      latency: n.latency_ms,
      country: n.country_code && /^[A-Z]{2}$/.test(n.country_code) ? n.country_code : null,
      checkedAt: n.last_checked_at
    });
  }

  let normalizedNodes = [];
  if (configs.length) {
    try {
      ({ nodes: normalizedNodes } = normalizeNodes(JSON.stringify(configs), { allowEmpty: true, keywords: [] }));
    } catch {
      normalizedNodes = [];
    }
  } else if (src.content) {
    try {
      const plainContent = unsealLegacyText(legacyKey, PURPOSES.legacySourceContent, src.content);
      ({ nodes: normalizedNodes } = normalizeNodes(plainContent, { allowEmpty: true }));
    } catch {
      normalizedNodes = [];
    }
  }

  const exitCountrySet = new Set();
  let passed = 0;
  for (const node of normalizedNodes) {
    const meta = metaByFp.get(node.id);
    if (meta?.status === 'up' || meta?.status === 'healthy' || (typeof meta?.latency === 'number' && meta.latency > 0)) {
      passed++;
      providerNodes[node.id] = {
        outcome: 'pass',
        ...(typeof meta.latency === 'number' && meta.latency > 0 ? { delay: meta.latency } : {}),
        ...(meta.country ? { exitCountry: meta.country } : {})
      };
    } else {
      providerNodes[node.id] = { outcome: 'fail' };
    }
    if (meta?.country) {
      exitCountrySet.add(meta.country);
      exitRegions[node.id] = {
        country: meta.country,
        verifiedAt: meta.checkedAt ? new Date(meta.checkedAt).toISOString() : new Date().toISOString(),
        method: 'desktop-egress'
      };
    }
  }

  const total = normalizedNodes.length;
  const historyMap = rememberNodes(normalizedNodes);
  const nodeIdMap = new Map();
  for (const [oldNodeId, fp] of oldNodeIdToFp.entries()) {
    const entry = historyMap.get(fp);
    if (entry) nodeIdMap.set(oldNodeId, entry);
  }
  const exitCountries = [...exitCountrySet].sort();
  const serialized = JSON.stringify(normalizedNodes);
  const zipped = await zip(serialized);
  const sealedBody = sealBuffer(targetKey, PURPOSES.sourceBody, zipped);
  const sealedUrl = isUrl ? sealText(targetKey, PURPOSES.sourceUrl, plainUrl) : null;
  const quotaRaw = parseJsonSafe(src.subscription_usage, null);
  const quota = quotaRaw ? cleanQuota({
    upload: quotaRaw.upload_bytes ?? quotaRaw.upload,
    download: quotaRaw.download_bytes ?? quotaRaw.download,
    total: quotaRaw.total_bytes ?? quotaRaw.total,
    expiresAt: quotaRaw.expires_at ? Math.floor(new Date(quotaRaw.expires_at).getTime() / 1000) : quotaRaw.expiresAt
  }) : null;

  const filterKeywords = parseExcludePattern(src.exclude_pattern);
  return {
    id: legacySourceUuid(src.id),
    owner_id: ownerIdOverride ?? Number(src.owner_id),
    title: String(src.name || '未命名来源').trim().slice(0, 80) || '未命名来源',
    kind: isUrl ? 'url' : 'list',
    upstream_url: sealedUrl,
    body: sealedBody,
    fingerprints: normalizedNodes.map(n => n.id),
    node_count: total,
    version: Math.max(1, Number(src.revision || 1)),
    updated_at: src.last_refresh_at ? new Date(src.last_refresh_at) : (src.created_at ? new Date(src.created_at) : new Date()),
    fetched_at: src.last_refresh_at ? new Date(src.last_refresh_at) : (src.created_at ? new Date(src.created_at) : new Date()),
    next_refresh_at: isUrl ? (nextRefreshAtOverride ?? (src.next_refresh_at ? new Date(src.next_refresh_at) : new Date())) : null,
    last_refresh_error: String(src.last_error || '').slice(0, 200),
    enabled: Boolean(src.enabled) && !src.takedown_at,
    is_private: Boolean(src.private),
    filter_keywords: filterKeywords.length ? filterKeywords : null,
    provider_passed: passed,
    provider_total: total,
    provider_tested_at: src.last_refresh_at ? new Date(src.last_refresh_at) : new Date(),
    provider_country: 'CN',
    provider_version: Math.max(1, Number(src.revision || 1)),
    provider_nodes: providerNodes,
    max_users: Number(src.max_users) > 0 ? Number(src.max_users) : null,
    quota,
    exit_regions: exitRegions,
    exit_countries: exitCountries,
    takedown_reason: src.takedown_reason || null,
    takedown_detail: String(src.takedown_detail || ''),
    takedown_at: src.takedown_at ? new Date(src.takedown_at) : null,
    takedown_by: src.takedown_by ? Number(src.takedown_by) : null,
    nodeIdMap
  };
}

export async function transformSubscriptionRow(sub, sourceMap, { lastPulledAt = null } = {}) {
  const legacyFollowIds = parseJsonSafe(sub.follow_ids, []);
  const legacyNodes = parseJsonSafe(sub.nodes, []);
  const followSet = new Set(
    (Array.isArray(legacyFollowIds) ? legacyFollowIds : [])
      .map(id => Number(id))
      .filter(id => Number.isInteger(id) && id > 0)
  );

  // 精确解析旧库 np_subscriptions.nodes: [{ node_id, source_id }]（兼容纯数字数组）
  const nodesBySource = new Map();
  for (const item of Array.isArray(legacyNodes) ? legacyNodes : []) {
    if (item && typeof item === 'object' && item.source_id && item.node_id) {
      const sid = Number(item.source_id);
      const nid = Number(item.node_id);
      if (followSet.has(sid)) continue;
      if (!nodesBySource.has(sid)) nodesBySource.set(sid, new Set());
      nodesBySource.get(sid).add(nid);
    } else if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item))) {
      const nid = Number(item);
      const legacySourceIds = parseJsonSafe(sub.source_ids, []);
      for (const sidRaw of Array.isArray(legacySourceIds) ? legacySourceIds : []) {
        const sid = Number(sidRaw);
        if (followSet.has(sid)) continue;
        if (!nodesBySource.has(sid)) nodesBySource.set(sid, new Set());
        nodesBySource.get(sid).add(nid);
      }
    }
  }

  const sourceUuids = [];
  const followedSourceUuids = [];
  const sourceVersions = [];
  const selectedSources = [];

  for (const oldSrcId of followSet) {
    const mapped = sourceMap.get(oldSrcId);
    if (!mapped) continue;
    sourceUuids.push(mapped.id);
    followedSourceUuids.push(mapped.id);
    sourceVersions.push(mapped.version);
    selectedSources.push({
      id: mapped.id,
      title: mapped.title,
      providerId: mapped.owner_id,
      version: mapped.version,
      follow: true,
      nodes: []
    });
  }

  for (const [oldSrcId, oldNodeIds] of nodesBySource.entries()) {
    const mapped = sourceMap.get(oldSrcId);
    if (!mapped) continue;
    const matchedNodes = [];
    const seen = new Set();
    for (const oldNodeId of oldNodeIds) {
      const remembered = mapped.nodeIdMap.get(oldNodeId);
      if (remembered && !seen.has(remembered.id)) {
        seen.add(remembered.id);
        matchedNodes.push(remembered);
      }
    }
    if (matchedNodes.length) {
      sourceUuids.push(mapped.id);
      sourceVersions.push(mapped.version);
      selectedSources.push({
        id: mapped.id,
        title: mapped.title,
        providerId: mapped.owner_id,
        version: mapped.version,
        follow: false,
        nodes: matchedNodes
      });
    }
  }

  return {
    id: legacySubscriptionUuid(sub.id),
    owner_id: Number(sub.user_id),
    token: String(sub.token || '').trim().toLowerCase(),
    title: String(sub.name || '我的订阅').trim().slice(0, 80) || '我的订阅',
    body: await zip(''),
    source_ids: [...new Set(sourceUuids)],
    followed_source_ids: [...new Set(followedSourceUuids)],
    source_versions: sourceVersions,
    selected_sources: selectedSources.length ? selectedSources : null,
    profile_id: sub.rule_profile_id ? Number(sub.rule_profile_id) : 0,
    updated_at: sub.updated_at ? new Date(sub.updated_at) : new Date(),
    last_pulled_at: lastPulledAt ? new Date(lastPulledAt) : (sub.updated_at ? new Date(sub.updated_at) : new Date())
  };
}

export function buildAuditSummary(users, identities, sources, subscriptions) {
  const idByUser = new Map();
  for (const row of identities) {
    const uid = Number(row.user_id);
    if (!idByUser.has(uid)) idByUser.set(uid, []);
    idByUser.get(uid).push(row.provider);
  }
  const sourcesByOwner = new Map();
  for (const s of sources) {
    const uid = Number(s.owner_id);
    if (!sourcesByOwner.has(uid)) sourcesByOwner.set(uid, []);
    sourcesByOwner.get(uid).push(s);
  }
  const subsByOwner = new Map();
  for (const sub of subscriptions) {
    const uid = Number(sub.user_id);
    if (!subsByOwner.has(uid)) subsByOwner.set(uid, []);
    subsByOwner.get(uid).push(sub);
  }

  const summary = { totalUsers: users.length, oauthOnly: [], noPwdHasEmail: [], ghostUsers: [] };
  for (const u of users) {
    const hasPwd = Boolean(u.password_hash && String(u.password_hash).trim());
    if (hasPwd) continue;
    const providers = idByUser.get(Number(u.id)) || [];
    const ownedSources = sourcesByOwner.get(Number(u.id)) || [];
    const ownedSubs = subsByOwner.get(Number(u.id)) || [];
    const entry = {
      id: Number(u.id),
      username: u.username,
      displayName: u.display_name,
      email: u.email || null,
      providers,
      sourceCount: ownedSources.length,
      enabledSourceCount: ownedSources.filter(s => s.enabled).length,
      subscriptionCount: ownedSubs.length,
      sources: ownedSources.map(s => ({ id: s.id, name: s.name, kind: s.kind, enabled: Boolean(s.enabled), nodeCount: s.node_count }))
    };
    if (providers.length) summary.oauthOnly.push(entry);
    else if (entry.email) summary.noPwdHasEmail.push(entry);
    else summary.ghostUsers.push(entry);
  }
  return summary;
}

function parseArgs(argv) {
  const opts = {
    auditOnly: false,
    dryRun: false,
    skipGhostUsers: true,
    orphanOwnerId: 1,
    mysqlUrl: process.env.LEGACY_MYSQL_URL || '',
    targetDbUrl: process.env.MCII_DATABASE_URL || '',
    legacyDataKey: process.env.LEGACY_DATA_KEY || process.env.NODEPOOL_DATA_KEY || '',
    targetDataKey: process.env.MCII_DATA_KEY || '',
    adminEmails: new Set(
      String(process.env.MCII_ADMIN_EMAIL || '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean)
    )
  };
  for (const arg of argv) {
    if (arg === '--audit-only') opts.auditOnly = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-ghost-users') opts.skipGhostUsers = true;
    else if (arg === '--keep-ghost-users') opts.skipGhostUsers = false;
    else if (arg.startsWith('--orphan-owner-id=')) opts.orphanOwnerId = Number(arg.split('=')[1]);
    else if (arg.startsWith('--mysql-url=')) opts.mysqlUrl = arg.slice('--mysql-url='.length);
    else if (arg.startsWith('--target-db-url=')) opts.targetDbUrl = arg.slice('--target-db-url='.length);
    else if (arg.startsWith('--legacy-data-key=')) opts.legacyDataKey = arg.slice('--legacy-data-key='.length);
    else if (arg.startsWith('--target-data-key=')) opts.targetDataKey = arg.slice('--target-data-key='.length);
    else if (arg.startsWith('--admin-email=')) {
      const list = arg.slice('--admin-email='.length).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      opts.adminEmails = new Set(list);
    }
  }
  return opts;
}

async function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const legacyEnv = parseEnvFile(process.env.LEGACY_ENV_FILE || 'F:/开发/02-站点与服务/MCII-日本主节点/clash共享/.env');
  const legacyKey = parseDataKey(opts.legacyDataKey || legacyEnv.NODEPOOL_DATA_KEY || '');
  const targetKey = parseDataKey(opts.targetDataKey || '');

  const mysqlConn = opts.mysqlUrl
    ? await mysql.createConnection(opts.mysqlUrl)
    : await mysql.createConnection({
        host: legacyEnv.MYSQL_HOST || '127.0.0.1',
        port: Number(legacyEnv.MYSQL_PORT || 3306),
        user: legacyEnv.MYSQL_USER || 'root',
        password: legacyEnv.MYSQL_PASSWORD || '',
        database: legacyEnv.MYSQL_DATABASE || 'nodepool'
      });

  let pgPool = null;
  try {
    const [users] = await mysqlConn.query('SELECT id, username, display_name, email, email_verified_at, role, enabled, password_hash, created_at FROM np_users ORDER BY id');
    const [identities] = await mysqlConn.query('SELECT provider, subject, user_id FROM np_user_identities');
    const [sources] = await mysqlConn.query(`SELECT id, owner_id, name, kind, url, exclude_pattern, enabled, revision,
      node_count, max_users, subscription_usage, last_refresh_at, next_refresh_at, created_at,
      last_error, takedown_reason, takedown_detail, takedown_at, takedown_by, private
      FROM np_sources ORDER BY id`);
    const [subscriptions] = await mysqlConn.query("SELECT id, user_id, name, token, nodes, source_ids, COALESCE(follow_ids,'[]') AS follow_ids, rule_profile_id, updated_at FROM np_subscriptions ORDER BY id");

    const audit = buildAuditSummary(users, identities, sources, subscriptions);
    console.log('=== 旧库账号清点报告（MySQL 只读） ===');
    console.log(`总账号数: ${audit.totalUsers}`);
    console.log(`仅 OAuth 无密码账号: ${audit.oauthOnly.length}（迁移后可继续通过三方登录并引导可选设邮箱/密码）`);
    console.log(`无密码但有邮箱账号: ${audit.noPwdHasEmail.length}（标记 !email-reset，迁移后通过邮箱验证码/找回密码登录）`);
    console.log(`无密码+无OAuth+无邮箱死号: ${audit.ghostUsers.length}（默认跳过删除: ${opts.skipGhostUsers}）`);
    console.log(`私密来源数 (private=1): ${sources.filter(s => s.private).length}`);
    for (const groupName of ['oauthOnly', 'noPwdHasEmail', 'ghostUsers']) {
      const withSources = audit[groupName].filter(u => u.sourceCount > 0);
      if (withSources.length) {
        console.log(`\n[${groupName}] 名下带有来源的账号 (${withSources.length}):`);
        for (const u of withSources.slice(0, 30)) {
          console.log(`  - #${u.id} ${u.username} (${u.displayName}): ${u.sourceCount} 来源 (${u.enabledSourceCount} 上架), ${u.subscriptionCount} 订阅`);
        }
        if (withSources.length > 30) console.log(`  ... 其余 ${withSources.length - 30} 个省略`);
      }
    }

    if (opts.auditOnly) return;

    const oauthUserIds = new Set(identities.map(i => Number(i.user_id)));
    const skipIds = new Set(opts.skipGhostUsers ? audit.ghostUsers.map(u => u.id) : []);

    // 预扫描订阅，仅对「非整源跟随且有自选节点」的来源保留 nodeIdMap，极大节省内存
    const neededNodeMapSources = new Set();
    for (const sub of subscriptions) {
      if (skipIds.has(Number(sub.user_id))) continue;
      const followSet = new Set((parseJsonSafe(sub.follow_ids, []) || []).map(Number));
      const picked = parseJsonSafe(sub.nodes, []);
      for (const item of Array.isArray(picked) ? picked : []) {
        if (item && typeof item === 'object' && item.source_id && !followSet.has(Number(item.source_id))) {
          neededNodeMapSources.add(Number(item.source_id));
        } else if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item))) {
          for (const sid of parseJsonSafe(sub.source_ids, []) || []) {
            if (!followSet.has(Number(sid))) neededNodeMapSources.add(Number(sid));
          }
        }
      }
    }

    const [follows] = await mysqlConn.query('SELECT user_id, provider_id FROM np_follows');
    const [profiles] = await mysqlConn.query('SELECT id, user_id, name, routing_enabled, dns_enabled, dns_servers, rules, `groups`, updated_at FROM np_rule_profiles ORDER BY id');
    const [pullRows] = await mysqlConn.query('SELECT user_id, MAX(last_at) AS last_pull FROM np_pull_stats GROUP BY user_id');
    const lastPullByUser = new Map(pullRows.map(r => [Number(r.user_id), r.last_pull]));
    const [shareRows] = await mysqlConn.query('SELECT source_id, user_id, created_at FROM np_source_shares');

    const pgUrl = opts.targetDbUrl || 'postgresql://mcii:mcii-local-db-password@127.0.0.1:55432/mcii';
    pgPool = new Pool({ connectionString: pgUrl });
    await pgPool.query(readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8'));

    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const usedUsernames = new Set();
      const usedEmails = new Set();

      // 分批迁移账号与二进制头像（每批 200 人，防止 83MB 头像一次性撑爆内存）
      let lastUserId = 0;
      let migratedUsers = 0;
      const promotedAdmins = [];
      while (true) {
        const [batch] = await mysqlConn.query(
          `SELECT id, username, display_name, email, email_verified_at, role, enabled, password_hash, created_at,
                  avatar, avatar_type, avatar_version
           FROM np_users WHERE id > ? ORDER BY id LIMIT 200`,
          [lastUserId]
        );
        if (!batch.length) break;
        for (const row of batch) {
          lastUserId = Number(row.id);
          if (skipIds.has(lastUserId)) continue;
          const acc = transformAccountRow(row, usedUsernames, usedEmails, {
            hasOAuth: oauthUserIds.has(lastUserId),
            adminEmails: opts.adminEmails
          });
          if (acc.is_admin) promotedAdmins.push(`${acc.username} (${acc.email || '无邮箱'})`);
          await client.query(
            `INSERT INTO accounts(id, username, email, email_verified_at, display_name, password_hash, avatar_bytes, avatar_mime, avatar_version, enabled, is_admin, created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (id) DO UPDATE SET username=excluded.username, email=excluded.email,
               email_verified_at=excluded.email_verified_at, display_name=excluded.display_name,
               password_hash=excluded.password_hash, avatar_bytes=excluded.avatar_bytes,
               avatar_mime=excluded.avatar_mime, avatar_version=excluded.avatar_version,
               enabled=excluded.enabled, is_admin=excluded.is_admin`,
            [acc.id, acc.username, acc.email, acc.email_verified_at, acc.display_name, acc.password_hash, acc.avatar_bytes, acc.avatar_mime, acc.avatar_version, acc.enabled, acc.is_admin, acc.created_at]
          );
          migratedUsers++;
        }
      }
      await client.query("SELECT setval(pg_get_serial_sequence('accounts','id'), COALESCE((SELECT MAX(id) FROM accounts), 1))");

      for (const idRow of identities) {
        if (skipIds.has(Number(idRow.user_id))) continue;
        if (!['github', 'linuxdo'].includes(idRow.provider)) continue;
        await client.query(
          `INSERT INTO account_identities(provider, subject, account_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
          [idRow.provider, String(idRow.subject), Number(idRow.user_id)]
        );
      }

      for (const fav of follows) {
        if (skipIds.has(Number(fav.user_id)) || skipIds.has(Number(fav.provider_id))) continue;
        await client.query(
          `INSERT INTO provider_favorites(owner_id, provider_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
          [Number(fav.user_id), Number(fav.provider_id)]
        );
      }

      for (const rp of profiles) {
        if (skipIds.has(Number(rp.user_id))) continue;
        const mapped = transformRuleProfileRow(rp);
        await client.query(
          `INSERT INTO rule_profiles(id, owner_id, settings, updated_at) VALUES($1,$2,$3,$4)
           ON CONFLICT (id) DO UPDATE SET settings=excluded.settings, updated_at=excluded.updated_at`,
          [mapped.id, mapped.owner_id, JSON.stringify(mapped.settings), mapped.updated_at]
        );
      }
      await client.query("SELECT setval(pg_get_serial_sequence('rule_profiles','id'), COALESCE((SELECT MAX(id) FROM rule_profiles), 1))");

      // 逐源流式查询节点并落库，同时将 URL 来源均匀错峰打散到未来 0..8 小时
      const urlSourcesTotal = Math.max(1, sources.filter(s => String(s.kind || '') === 'url').length);
      let urlIndex = 0;
      const nowMs = Date.now();
      const sourceMap = new Map();

      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        const sid = Number(src.id);
        const ownerOverride = skipIds.has(Number(src.owner_id)) ? opts.orphanOwnerId : null;
        const [linkedNodes] = await mysqlConn.query(
          `SELECT sn.source_id, sn.node_id, sn.node_name, sn.excluded,
                  n.status, n.latency_ms, n.country_code, n.last_checked_at, n.server, n.config
           FROM np_source_nodes sn JOIN np_nodes n ON n.id = sn.node_id
           WHERE sn.source_id = ? AND sn.excluded = 0`,
          [sid]
        );
        let srcWithContent = src;
        if (!linkedNodes.length) {
          const [[contentRow]] = await mysqlConn.query('SELECT content FROM np_sources WHERE id = ?', [sid]);
          if (contentRow?.content) srcWithContent = { ...src, content: contentRow.content };
        }
        const nextRefreshAtOverride = String(src.kind || '') === 'url'
          ? new Date(nowMs + Math.floor((urlIndex++ / urlSourcesTotal) * 8 * 3600 * 1000))
          : null;
        const mapped = await transformSourceRow(srcWithContent, linkedNodes, {
          legacyKey, targetKey, ownerIdOverride: ownerOverride, nextRefreshAtOverride
        });
        await client.query(
          `INSERT INTO sources(id, owner_id, title, kind, upstream_url, body, fingerprints, node_count, version, updated_at, fetched_at, next_refresh_at, last_refresh_error, enabled, is_private, filter_keywords, provider_passed, provider_total, provider_tested_at, provider_country, provider_version, provider_nodes, max_users, quota, exit_regions, exit_countries, takedown_reason, takedown_detail, takedown_at, takedown_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)
           ON CONFLICT (id) DO UPDATE SET title=excluded.title, kind=excluded.kind, upstream_url=excluded.upstream_url,
             body=excluded.body, fingerprints=excluded.fingerprints, node_count=excluded.node_count, version=excluded.version, updated_at=excluded.updated_at,
             fetched_at=excluded.fetched_at, next_refresh_at=excluded.next_refresh_at, enabled=excluded.enabled,
             is_private=excluded.is_private, filter_keywords=excluded.filter_keywords,
             provider_passed=excluded.provider_passed, provider_total=excluded.provider_total, provider_nodes=excluded.provider_nodes,
             max_users=excluded.max_users, quota=excluded.quota, exit_regions=excluded.exit_regions, exit_countries=excluded.exit_countries`,
          [
            mapped.id, mapped.owner_id, mapped.title, mapped.kind, mapped.upstream_url, mapped.body,
            mapped.fingerprints, mapped.node_count, mapped.version, mapped.updated_at, mapped.fetched_at, mapped.next_refresh_at,
            mapped.last_refresh_error, mapped.enabled, mapped.is_private,
            mapped.filter_keywords ? JSON.stringify(mapped.filter_keywords) : null,
            mapped.provider_passed, mapped.provider_total,
            mapped.provider_tested_at, mapped.provider_country, mapped.provider_version,
            JSON.stringify(mapped.provider_nodes), mapped.max_users,
            mapped.quota ? JSON.stringify(mapped.quota) : null, JSON.stringify(mapped.exit_regions),
            mapped.exit_countries,
            mapped.takedown_reason, mapped.takedown_detail, mapped.takedown_at, mapped.takedown_by
          ]
        );
        // 仅保留轻量映射，立刻释放 body/fingerprints/provider_nodes 供 GC 回收
        sourceMap.set(sid, {
          id: mapped.id,
          title: mapped.title,
          owner_id: mapped.owner_id,
          version: mapped.version,
          nodeIdMap: neededNodeMapSources.has(sid) ? mapped.nodeIdMap : new Map()
        });
        if ((i + 1) % 100 === 0 || i + 1 === sources.length) {
          console.log(`  来源迁移进度: ${i + 1}/${sources.length}`);
        }
      }

      let migratedShares = 0;
      for (const sh of shareRows) {
        if (skipIds.has(Number(sh.user_id))) continue;
        const mapped = sourceMap.get(Number(sh.source_id));
        if (!mapped) continue;
        await client.query(
          `INSERT INTO source_shares(source_id, account_id, created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
          [mapped.id, Number(sh.user_id), sh.created_at ? new Date(sh.created_at) : new Date()]
        );
        migratedShares++;
      }

      let migratedSubs = 0;
      for (const sub of subscriptions) {
        if (skipIds.has(Number(sub.user_id))) continue;
        if (!/^[a-f0-9]{32}([a-f0-9]{32})?$/i.test(String(sub.token || '').trim())) continue;
        const lastPulledAt = lastPullByUser.get(Number(sub.user_id)) || null;
        const mapped = await transformSubscriptionRow(sub, sourceMap, { lastPulledAt });
        await client.query(
          `INSERT INTO subscriptions(id, owner_id, token, title, body, source_ids, followed_source_ids, source_versions, selected_sources, profile_id, updated_at, last_pulled_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (token) DO UPDATE SET title=excluded.title, source_ids=excluded.source_ids,
             followed_source_ids=excluded.followed_source_ids,
             source_versions=excluded.source_versions, selected_sources=excluded.selected_sources,
             profile_id=excluded.profile_id, updated_at=excluded.updated_at, last_pulled_at=excluded.last_pulled_at`,
          [
            mapped.id, mapped.owner_id, mapped.token, mapped.title, mapped.body,
            mapped.source_ids, mapped.followed_source_ids, mapped.source_versions,
            mapped.selected_sources ? JSON.stringify(mapped.selected_sources) : null,
            mapped.profile_id, mapped.updated_at, mapped.last_pulled_at
          ]
        );
        migratedSubs++;
      }

      const [settingsRows] = await mysqlConn.query('SELECT body FROM np_settings LIMIT 1');
      if (settingsRows.length && settingsRows[0]?.body) {
        const legacyCfg = parseJsonSafe(settingsRows[0].body, {});
        const login = legacyCfg?.login || {};
        const publicOrigin = typeof legacyCfg?.public_url === 'string' && /^https?:\/\//i.test(legacyCfg.public_url.trim())
          ? legacyCfg.public_url.trim().replace(/\/+$/, '')
          : 'https://proxy.mcii.cc';
        if (login.smtp?.host) {
          const rawPwd = login.smtp.password ? unsealLegacyText(legacyKey, 'np_settings.secret', login.smtp.password) : '';
          const smtpObj = sealAppSecrets(targetKey, {
            enabled: true,
            host: String(login.smtp.host || '').trim(),
            port: Number(login.smtp.port || 465),
            security: String(login.smtp.security || 'ssl').toLowerCase(),
            username: String(login.smtp.username || '').trim(),
            password: rawPwd,
            from: String(login.smtp.from || '').trim(),
            fromName: String(login.smtp.from_name || 'MCII 节点共享').trim()
          });
          await client.query(
            `INSERT INTO app_settings(key, value, updated_at) VALUES('smtp_settings', $1, now())
             ON CONFLICT (key) DO NOTHING`,
            [JSON.stringify(smtpObj)]
          );
        }
        const oauthObj = {};
        for (const pName of ['github', 'linuxdo']) {
          const pCfg = login[pName];
          if (!pCfg?.client_id) continue;
          const plainSecret = pCfg.client_secret ? unsealLegacyText(legacyKey, 'np_settings.secret', pCfg.client_secret) : '';
          oauthObj[pName] = {
            enabled: Boolean(pCfg.enabled && plainSecret),
            clientId: String(pCfg.client_id).trim(),
            clientSecret: plainSecret ? sealText(targetKey, PURPOSES.appSecret, plainSecret) : '',
            callbackUrl: `${publicOrigin}/api/v1/auth/oauth/${pName}/callback`
          };
        }
        if (Object.keys(oauthObj).length) {
          await client.query(
            `INSERT INTO app_settings(key, value, updated_at) VALUES('oauth_providers', $1, now())
             ON CONFLICT (key) DO NOTHING`,
            [JSON.stringify(oauthObj)]
          );
        }
        await client.query(
          `INSERT INTO app_settings(key, value, updated_at) VALUES('site_settings', $1, now())
           ON CONFLICT (key) DO NOTHING`,
          [JSON.stringify({
            siteTitle: 'MCII 节点共享',
            siteName: 'MCII 节点共享',
            siteSubtitle: '社区共建 · 实测透明',
            contactText: '',
            publicOrigin,
            registrationEnabled: legacyCfg?.community?.registration_enabled !== false,
            requireEmail: Boolean(login.require_email),
            maintenanceEnabled: Boolean(legacyCfg?.maintenance?.enabled),
            maintenanceMessage: String(legacyCfg?.maintenance?.message || '')
          })]
        );
        await client.query(
          `INSERT INTO app_settings(key, value, updated_at) VALUES('client_release', $1, now())
           ON CONFLICT (key) DO NOTHING`,
          [JSON.stringify({
            distributionMode: 'github',
            githubRepo: 'LectWolf/MciiNodeHub',
            githubMirrorMode: 'auto'
          })]
        );
        console.log(`  站点设置迁移: SMTP=${Boolean(login.smtp?.host)}, OAuth=[${Object.keys(oauthObj).join(', ')}], origin=${publicOrigin}`);
      }

      if (opts.dryRun) {
        await client.query('ROLLBACK');
        console.log(`\n[DRY-RUN] 模拟迁移校验通过：${migratedUsers} 账号、${sources.length} 来源、${migratedShares} 私密共享、${migratedSubs} 订阅（未实际写入 PG）`);
      } else {
        await client.query('COMMIT');
        console.log(`\n[DONE] 迁移完成：${migratedUsers} 账号、${sources.length} 来源、${migratedShares} 私密共享、${migratedSubs} 订阅已写入 PostgreSQL`);
      }
      if (promotedAdmins.length) {
        console.log(`[ADMIN] 管理员账号: ${promotedAdmins.join(', ')}`);
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await mysqlConn.end().catch(() => {});
    if (pgPool) await pgPool.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === `file:///${fileURLToPath(import.meta.url).replace(/\\/g, '/')}` || process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli().catch(err => {
    console.error('迁移失败:', err?.message || err);
    process.exit(1);
  });
}
