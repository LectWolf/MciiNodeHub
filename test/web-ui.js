import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { startServer } from '../src/server.js';
import { normalizeNodes } from '../src/nodes.js';
import { startLocalStack } from './local-stack.js';

function findBrowserExecutable() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const pwRoot = join(localAppData, 'ms-playwright');
  if (existsSync(pwRoot)) {
    for (const dir of readdirSync(pwRoot)) {
      if (dir.startsWith('chromium-')) {
        const candidate = join(pwRoot, dir, 'chrome-win64', 'chrome.exe');
        if (existsSync(candidate)) return { executablePath: candidate };
      }
      if (dir.startsWith('chromium_headless_shell-')) {
        const candidate = join(pwRoot, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
        if (existsSync(candidate)) return { executablePath: candidate };
      }
    }
  }
  return { channel: 'msedge' };
}

test('Server Portal serves product overview, live stats, downloads & interactive non-functional client showcase', { timeout: 90000 }, async t => {
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup.toReversed()) {
      try { await fn(); } catch (err) { t.diagnostic(err.message); }
    }
  });

  const stack = await startLocalStack();
  cleanup.push(() => stack.close());
  const adminPassword = 'portal-admin-password-123';
  const app = await startServer({ ...stack, host: '127.0.0.1', port: 0, testCountry: 'CN', serveWeb: true, adminPassword });
  cleanup.push(() => app.close());

  // Seed one published source so /api/public/stats reflects live counts & exit country flags
  const regRes = await fetch(`${app.url}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'portal_seed', displayName: '种子提供者', password: 'test-password-123' })
  });
  assert.equal(regRes.status, 200);
  const { token } = await regRes.json();

  const configs = Array.from({ length: 6 }, (_, i) => ({
    name: `JP 节点-${i + 1}`,
    type: 'vless',
    server: `jp-${i + 1}.example`,
    port: 443 + i,
    uuid: '5fac9665-9db4-46dd-953a-d72fb7bedf6c'
  }));
  const parsed = normalizeNodes(JSON.stringify(configs));
  const signature = createHash('sha256').update(JSON.stringify(parsed.nodes)).digest('hex');
  const tkRes = await fetch(`${app.url}/api/test-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'publish', draft: { signature, upstream: null } })
  });
  const { ticket } = await tkRes.json();
  const pubRes = await fetch(`${app.url}/api/sources`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '日本专线示例',
      configs,
      ticket,
      results: parsed.nodes.map((n, idx) => ({
        id: n.id,
        outcome: 'pass',
        delay: 40 + idx,
        exitCountry: idx % 2 === 0 ? 'JP' : 'SG'
      }))
    })
  });
  assert.equal(pubRes.status, 201);

  const browser = await chromium.launch(findBrowserExecutable());
  cleanup.push(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  const previews = process.env.MCII_UI_PREVIEWS ? resolve(process.env.MCII_UI_PREVIEWS) : null;
  if (previews) await mkdir(previews, { recursive: true });
  const capture = async name => {
    if (previews) await page.screenshot({ path: join(previews, `${name}.png`), animations: 'disabled' });
  };

  await page.goto(app.url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.getElementById('stat-nodes')?.textContent === '6');
  assert.equal(await page.locator('#stat-sources').textContent(), '1');
  assert.equal(await page.locator('#stat-passed').textContent(), '6');
  assert.equal(await page.locator('#stat-countries').textContent(), '2');
  assert.ok((await page.locator('#portal-top-countries .portal-country-pill .flag-svg').count()) >= 2);

  // Verify no native checkboxes/selects/progress
  const nativeVisible = await page.evaluate(() => {
    return [...document.querySelectorAll('input[type=checkbox], select, progress')].filter(el => {
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0' && el.getBoundingClientRect().width > 2;
    }).length;
  });
  assert.equal(nativeVisible, 0);

  // Verify Windows installer endpoint exists (HEAD/GET headers) and Android upcoming state is displayed
  const winHead = await fetch(`${app.url}/downloads/mcii-desktop-windows-x64.exe`);
  assert.equal(winHead.status, 200);
  await winHead.body?.cancel();
  assert.match(await page.locator('#downloads').textContent(), /Android 客户端/);
  assert.match(await page.locator('#downloads').textContent(), /即将发布/);

  // Verify no login or subscription creation forms on public homepage
  assert.equal(await page.locator('#login-form, #save-form').count(), 0);

  // Verify theme toggle icon is pixel-centered inside button
  const themeCenterDelta = await page.evaluate(() => {
    const btn = document.getElementById('theme-toggle');
    const svg = btn.querySelector('svg');
    const br = btn.getBoundingClientRect();
    const sr = svg.getBoundingClientRect();
    return {
      dx: Math.abs((sr.left + sr.width / 2) - (br.left + br.width / 2)),
      dy: Math.abs((sr.top + sr.height / 2) - (br.top + br.height / 2))
    };
  });
  assert.ok(themeCenterDelta.dx <= 1.2 && themeCenterDelta.dy <= 1.2, `theme icon not centered: ${JSON.stringify(themeCenterDelta)}`);

  // Seed a newer lower-availability source (1/2 passed) and a full source (maxUsers=1)
  const partialConfigs = [
    { name: 'US-OK', type: 'vless', server: 'us-ok.example', port: 443, uuid: '5fac9665-9db4-46dd-953a-d72fb7bedf6c' },
    { name: 'US-FAIL', type: 'vless', server: 'us-fail.example', port: 444, uuid: '5fac9665-9db4-46dd-953a-d72fb7bedf6c' }
  ];
  const partialParsed = normalizeNodes(JSON.stringify(partialConfigs));
  const partialSig = createHash('sha256').update(JSON.stringify(partialParsed.nodes)).digest('hex');
  const partialTk = await (await fetch(`${app.url}/api/test-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'publish', draft: { signature: partialSig, upstream: null } })
  })).json();
  const partialPub = await fetch(`${app.url}/api/sources`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '部分可用示例',
      configs: partialConfigs,
      ticket: partialTk.ticket,
      results: partialParsed.nodes.map((n, idx) => ({ id: n.id, outcome: idx === 0 ? 'pass' : 'fail', delay: idx === 0 ? 120 : undefined, exitCountry: idx === 0 ? 'US' : undefined }))
    })
  });
  assert.equal(partialPub.status, 201);

  const fullConfigs = [{ name: 'HK-FULL', type: 'vless', server: 'hk-full.example', port: 443, uuid: '5fac9665-9db4-46dd-953a-d72fb7bedf6c' }];
  const fullParsed = normalizeNodes(JSON.stringify(fullConfigs));
  const fullSig = createHash('sha256').update(JSON.stringify(fullParsed.nodes)).digest('hex');
  const fullTk = await (await fetch(`${app.url}/api/test-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'publish', draft: { signature: fullSig, upstream: null } })
  })).json();
  const fullPubRes = await fetch(`${app.url}/api/sources`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '已满来源示例',
      configs: fullConfigs,
      maxUsers: 1,
      ticket: fullTk.ticket,
      results: fullParsed.nodes.map(n => ({ id: n.id, outcome: 'pass', delay: 30, exitCountry: 'HK' }))
    })
  });
  assert.equal(fullPubRes.status, 201);
  const fullPubJson = await fullPubRes.json();

  const subUser = await (await fetch(`${app.url}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'portal_sub', displayName: '订阅者', password: 'test-password-123' })
  })).json();
  const subCreateRes = await fetch(`${app.url}/api/subscriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${subUser.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '占满名额',
      sources: [{ id: fullPubJson.id, version: fullPubJson.version, follow: true }],
      profileId: 0
    })
  });
  assert.equal(subCreateRes.status, 201);

  // Verify /api/public/sources default sort is availability-first & excludes full sources
  const pubListJson = await (await fetch(`${app.url}/api/public/sources`)).json();
  assert.equal(pubListJson.items.some(i => i.title === '已满来源示例'), false);
  assert.equal(pubListJson.items[0].title, '日本专线示例');
  assert.equal(pubListJson.items[1].title, '部分可用示例');

  // Verify official rule profile ETag/304 & source-options Cache-Control headers
  const optRes = await fetch(`${app.url}/api/source-options`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(optRes.status, 200);
  assert.match(optRes.headers.get('cache-control') || '', /max-age=300/);
  const profRes = await fetch(`${app.url}/api/rule-profiles/0`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(profRes.status, 200);
  const profEtag = profRes.headers.get('etag');
  assert.ok(profEtag);
  assert.match(profRes.headers.get('cache-control') || '', /max-age=300/);
  const prof304 = await fetch(`${app.url}/api/rule-profiles/0`, {
    headers: { Authorization: `Bearer ${token}`, 'If-None-Match': profEtag }
  });
  assert.equal(prof304.status, 304);

  // Verify live read-only public sources list & node preview modal (no sensitive config leaked)
  const pubCard = page.locator('#portal-sources-grid .pub-source-card', { hasText: '日本专线示例' });
  await pubCard.waitFor({ state: 'visible' });
  const seededId = pubListJson.items[0].id;
  const pubNodesJson = await (await fetch(`${app.url}/api/public/sources/${seededId}/nodes`)).json();
  const pubNodesCached = await (await fetch(`${app.url}/api/public/sources/${seededId}/nodes`)).json();
  assert.equal(pubNodesCached.totalNodes, pubNodesJson.totalNodes);
  assert.equal(pubNodesJson.totalNodes, 6);
  for (const field of ['server', 'port', 'uuid', 'password', 'upstreamUrl', 'upstream_url']) {
    assert.equal(Object.hasOwn(pubNodesJson.source, field), false);
    assert.equal(Object.hasOwn(pubNodesJson.nodes[0], field), false);
  }
  await pubCard.click();
  await page.locator('#portal-source-modal').waitFor({ state: 'visible' });
  await page.locator('#portal-nodes-grid .portal-node-card').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#portal-nodes-grid .portal-node-card').count(), 6);
  assert.match(await page.locator('#portal-nodes-grid').textContent(), /JP 节点-1/);
  assert.match(await page.locator('#portal-nodes-grid').textContent(), /ms/);
  await capture('portal-nodes-modal-dark');
  await page.locator('#portal-node-countries .country-chip-btn', { hasText: '日本' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#portal-nodes-grid .portal-node-card').length === 3);
  await page.locator('#portal-modal-close').click();
  await page.locator('#portal-source-modal').waitFor({ state: 'hidden' });

  // Light & Dark theme screenshots
  await page.locator('#theme-toggle').click();
  await page.getByRole('menuitemradio', { name: '浅色' }).click();
  await capture('portal-light');
  await page.locator('#theme-toggle').click();
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await capture('portal-dark');

  // Narrow viewport zero horizontal overflow
  await page.setViewportSize({ width: 760, height: 570 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  // Verify redesigned /admin console (zero native select/checkbox, SVG charts, dual-pane settings, backdrop close)
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${app.url}/admin`, { waitUntil: 'networkidle' });
  await page.locator('#admin-form [name="username"]').fill('admin');
  await page.locator('#admin-form [name="password"]').fill(adminPassword);
  await page.locator('#admin-login-btn').click();
  await page.locator('#admin-shell').waitFor({ state: 'visible' });
  await page.locator('#chart-pulls-wrap svg').waitFor({ state: 'visible' });
  await page.locator('#chart-activity-wrap svg').waitFor({ state: 'visible' });
  await page.locator('#ranking-subs-list').waitFor({ state: 'visible' });
  assert.equal(await page.locator('select, input[type="checkbox"]').count(), 0);
  await capture('admin-overview-dark');

  // Switch to Users tab, open create modal & verify backdrop click closes modal
  await page.locator('[data-admin-tab="users"]').click();
  await page.locator('#users-create-btn').click();
  await page.locator('#admin-user-modal').waitFor({ state: 'visible' });
  await page.mouse.click(20, 20);
  await page.locator('#admin-user-modal').waitFor({ state: 'hidden' });

  // Switch to System Settings dual-pane -> Mail preview iframe
  await page.locator('[data-admin-tab="settings"]').click();
  await page.locator('[data-settings-cat="mail"]').click();
  await page.locator('#mail-preview-frame').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const f = document.getElementById('mail-preview-frame');
    return f && f.srcdoc && f.srcdoc.includes('482916');
  });
  await capture('admin-settings-mail-dark');

  // Client release upload & Cloudflare R2 pane
  await page.locator('[data-settings-cat="release"]').click();
  await page.locator('#rel-mode-seg [data-dist-mode="cloudflare"]').click();
  await page.locator('#rel-upload-dropzone').waitFor({ state: 'visible' });
  await page.locator('#rel-r2-section').waitFor({ state: 'visible' });
  await capture('admin-settings-release-dark');
});
