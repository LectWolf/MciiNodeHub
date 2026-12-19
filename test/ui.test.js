import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function loadBrowserModule(relPath, globalKey) {
  const code = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  const api = sandbox[globalKey];
  return Object.fromEntries(
    Object.entries(api).map(([k, v]) => [k, typeof v === 'function' ? (...args) => structuredClone(v(...args)) : v])
  );
}

const { computePagination } = loadBrowserModule('../ui/pagination.js', 'mciiPagination');
const { resolveVerifiedExit, countryLabel, FLAG_SHAPES } = loadBrowserModule('../ui/flags.js', 'mciiFlags');

test('pagination computes reference 7/575 layout and jump targets', () => {
  const model = computePagination(7, 575);
  assert.equal(model.singlePage, false);
  assert.deepEqual(
    model.items.map(item => item.type === 'page' ? item.page : item.type),
    ['prev', 1, 'jump-prev', 5, 6, 7, 8, 9, 'jump-next', 575, 'next']
  );
  const leftJump = model.items.find(item => item.type === 'jump-prev');
  const rightJump = model.items.find(item => item.type === 'jump-next');
  assert.equal(leftJump.page, 2);
  assert.equal(rightJump.page, 12);
});

test('pagination handles single page, small page counts, 1-page gap filling, and clamping', () => {
  const single = computePagination(1, 1);
  assert.equal(single.singlePage, true);
  assert.deepEqual(single.items, [{ type: 'page', page: 1, current: true }]);

  const first = computePagination(1, 20);
  assert.equal(first.items[0].disabled, true);
  assert.deepEqual(
    first.items.map(item => item.type === 'page' ? item.page : item.type),
    ['prev', 1, 2, 3, 'jump-next', 20, 'next']
  );
  assert.equal(first.items.find(i => i.type === 'jump-next').page, 6);

  const gapFill = computePagination(5, 9);
  assert.deepEqual(
    gapFill.items.map(item => item.type === 'page' ? item.page : item.type),
    ['prev', 1, 2, 3, 4, 5, 6, 7, 8, 9, 'next']
  );

  const last = computePagination(575, 575);
  assert.equal(last.items.at(-1).disabled, true);
  assert.equal(last.items.find(i => i.type === 'jump-prev').page, 570);
});

test('exit country requires verification evidence and never infers from unverified data', () => {
  assert.equal(resolveVerifiedExit(null), null);
  assert.equal(resolveVerifiedExit({ country: 'JP' }), null);
  assert.equal(resolveVerifiedExit({ country: 'JP', verified: false }), null);
  assert.equal(resolveVerifiedExit({ country: 'invalid', verified: true }), null);

  const verified = resolveVerifiedExit({ country: 'jp', verified: true, verified_at: '2026-12-17T10:00:00Z' });
  assert.deepEqual(verified, { code: 'JP', name: '日本', verifiedAt: '2026-12-17T10:00:00Z', method: null });
  const egress = resolveVerifiedExit({ country: 'SG', verifiedAt: '2026-12-18T00:00:00Z', method: 'desktop-egress' });
  assert.deepEqual(egress, { code: 'SG', name: '新加坡', verifiedAt: '2026-12-18T00:00:00Z', method: 'desktop-egress' });
  assert.equal(resolveVerifiedExit({ country: 'XX', method: 'desktop-egress' }), null);
  assert.equal(countryLabel('SG'), '新加坡');
  assert.equal(countryLabel('DK'), '丹麦');
  assert.equal(countryLabel('AT'), '奥地利');
  assert.equal(countryLabel('LT'), '立陶宛');
  assert.equal(countryLabel('MO'), '中国澳门');
  assert.equal(countryLabel('XK'), '科索沃');
  assert.notEqual(countryLabel('FO'), 'FO');
  const liveCodes = [
    'US','JP','HK','SG','DE','TW','NL','IT','GB','KR','CA','FR','SE','ES','IN','PL','RU','CH','TH','FI','AU','VN',
    'AT','LT','ID','RO','EE','AE','CZ','BG','ZA','BR','LV','MY','IE','MX','TR','IL','AL','BE','NO','NG','CN','GR',
    'KZ','LU','DK','BA','CY','LK','PH','RS','BY','HR','IS','HU','PT','EC','GE','UA','CL','KH','NZ','CM','DO','LY',
    'IR','CO','MD','AM','VE','AR','PE','BD','EG','MO','SK','SA','SI','KG','MK','MM','OM','PK','AZ','GH','IQ','TM',
    'NP','PY','SC','BN','CD','GL','KE','MA','PS','QA','SY','TJ','TL','UZ','BH','BO','BW','CR','DZ','GQ','GT','HN',
    'IM','JM','JO','LA','LI','ME','MN','MW','NE','PA','PR','XK','YE'
  ];
  for (const code of liveCodes) {
    assert.ok(FLAG_SHAPES[code], `missing SVG flag for ${code}`);
    assert.notEqual(countryLabel(code), code, `missing Chinese label for ${code}`);
  }
});
