import assert from 'node:assert/strict';
import { chromium, devices } from '@playwright/test';
import { serveExport } from './serve-export.mjs';

// Lab run, not a field INP measurement. Gate stable budgets, log timings.
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP stats.conditionalaccess.uk ~NOTFOUND'] });
const server = await serveExport();
const baseURL = `http://127.0.0.1:${server.address().port}`;
const transfers = [];
server.on('request', (req, res) => res.on('finish', () => {
  transfers.push({ path: new URL(req.url, baseURL).pathname, bytes: Number(res.getHeader('Content-Length')) });
}));
const bytes = (pattern) => transfers.reduce((n, r) => pattern.test(r.path) ? n + r.bytes : n, 0);
const results = new Map();
const errors = [];
function record(metric, value) {
  assert.ok(Number.isFinite(value), `Missing ${metric}`);
  if (!results.has(metric)) results.set(metric, []);
  results.get(metric).push(value);
}

async function visit(route, mobile = true) {
  transfers.length = 0;
  const page = await browser.newPage({
    baseURL, ...(mobile ? devices['Pixel 7'] : {}), viewport: mobile ? { width: 390, height: 844 } : { width: 1365, height: 840 },
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.url().startsWith(baseURL) && response.status() >= 400) errors.push(response.url());
  });
  const cdp = await page.context().newCDPSession(page);
  if (mobile) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 100, downloadThroughput: 500_000, uploadThroughput: 125_000,
    });
  }
  await page.addInitScript(() => {
    window.metrics = { cls: 0, longest: 0 };
    let start = 0, last = 0, score = 0;
    const observe = (type, callback) => new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) callback(entry);
    }).observe({ type, buffered: true });
    observe('largest-contentful-paint', (e) => { window.metrics.lcp = e.startTime; });
    observe('longtask', (e) => { window.metrics.longest = Math.max(window.metrics.longest, e.duration); });
    observe('layout-shift', (e) => {
      if (e.hadRecentInput) return;
      if (e.startTime - last >= 1000 || e.startTime - start >= 5000) {
        start = e.startTime;
        score = 0;
      }
      last = e.startTime;
      score += e.value;
      window.metrics.cls = Math.max(window.metrics.cls, score);
    });
  });
  await page.goto(route);
  return { page, cdp };
}

async function timed(action, until) {
  const start = performance.now();
  await action();
  await until.waitFor();
  return performance.now() - start;
}

async function catalog(mobile) {
  const { page } = await visit('/', mobile);
  const device = mobile ? 'Mobile' : 'Desktop';
  const search = page.locator('input[aria-label="Search settings"]:enabled');
  await search.waitFor();
  await page.waitForLoadState('networkidle');
  const { lcp, cls } = await page.evaluate(() => window.metrics);
  record(`${device} home LCP ms`, lcp);
  record(`${device} home CLS`, cls);
  record(`${device} home gzip bytes`, bytes(/./));
  record(`${device} home requests`, transfers.length);
  assert.ok(bytes(/./) <= 300_000, 'Homepage exceeds 300 KB');
  assert.equal(bytes(/\.txt$|\.json$/), 0, 'Unexpected home prefetch');
  const password = () => timed(() => search.fill('password'), page.locator('[role=row]').first());
  record(`${device} password cold ms`, await password());
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Load more categories' && !b.disabled));
  const index = bytes(/\/search-index-v2\.json$/);
  const groups = transfers.filter(({ path }) => path.startsWith('/settings-by-category/')).length;
  assert.ok(index > 0 && index < 1_500_000 && groups > 0 && groups <= 8, 'Cold search exceeded index or category budget');
  record(`${device} index gzip bytes`, index);
  record(`${device} initial shards`, groups);
  record(`${device} shard gzip bytes`, bytes(/\/settings-by-category\//));
  // Wait for the asynchronous worker write, not just a quiet network.
  await page.waitForFunction(() => new Promise((resolve) => {
    const request = indexedDB.open('intune-settings-search');
    request.onsuccess = () => {
      const db = request.result;
      const count = db.transaction('indexes').objectStore('indexes').count();
      count.onsuccess = () => resolve(count.result > 0);
      db.close();
    };
  }), undefined, { polling: 100 });
  await page.goto('about:blank');
  transfers.length = 0;
  await page.goto('/');
  await search.waitFor();
  record(`${device} password warm ms`, await password());
  assert.equal(bytes(/search-index/), 0, 'Warm search re-downloaded the index');
  if (mobile) {
    await page.getByLabel('Clear search').click();
    await page.getByRole('button', { name: 'Windows', exact: true }).click();
    record('AVD selection ms', await timed(() => page.locator('#windows-compatibility').selectOption('avd-multisession'),
      page.locator('[role=row]').first()));
    const avd = bytes(/avd-multisession\.json/);
    record('AVD gzip bytes', avd);
    assert.ok(avd > 0 && avd <= 1_000_000, 'AVD report transfer budget');
  }
  await page.close();
}

async function resultsPage(name, route) {
  const { page, cdp } = await visit(route);
  await page.waitForLoadState('networkidle');
  const pager = page.locator('nav[aria-label="Result pages"]');
  const history = name === 'Changelog';
  await page.evaluate(() => { window.metrics.longest = 0; });
  const action = history ? () => page.getByLabel('Change date').selectOption('all')
    : () => page.getByLabel('Search baseline settings').fill('device');
  const ready = history ? page.getByText(/^[\d,]+ tracked changes$/) : pager.locator('button:enabled').first();
  record(`${name} results ms`, await timed(action, ready));
  if (history) {
    record('Changelog history gzip bytes', bytes(/\/changelog-days\//));
    record('Changelog history requests', transfers.filter(({ path }) => path.startsWith('/changelog-days/')).length);
    record('Changelog loading longest task ms', await page.evaluate(() => window.metrics.longest));
    await pager.scrollIntoViewIfNeeded();
    await page.evaluate(() => { window.metrics.longest = 0; });
    record('Changelog next page ms', await timed(() => pager.getByText('Next').click(), pager.locator('button:enabled').filter({ hasText: 'Previous' })));
  }
  const count = await page.locator(history ? '[aria-label="Change feed"] button[aria-expanded]' : '[role=row]').count();
  assert.equal(count, 100, `${name} page is not bounded`);
  await cdp.send('HeapProfiler.collectGarbage');
  record(`${name} heap MiB`, (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576);
  record(`${name} DOM nodes`, (await cdp.send('Memory.getDOMCounters')).nodes);
  record(`${name} ${history ? 'paging' : 'search'} longest task ms`, await page.evaluate(() => window.metrics.longest));
  await page.close();
}

async function editor() {
  const { page } = await visit('/policy-packs/community/editor/?edit=blueprint-for-secure-cloud/1.0');
  await page.getByRole('button', { name: '2. Policies' }).waitFor();
  record('Blueprint ready ms', await page.evaluate(() => performance.now()));
  await page.waitForLoadState('networkidle');
  record('Blueprint CLS', await page.evaluate(() => window.metrics.cls));
  const definitions = bytes(/\/community-editor\//);
  record('Blueprint definitions gzip bytes', definitions);
  assert.ok(definitions > 0 && definitions < 1_000_000 && !bytes(/\/community-editor\/(roots|defs-)/), 'Editor loaded unnecessary definitions');
  await page.close();
}

try {
  console.log(`Local gzip export, Chromium ${browser.version()}; mobile: 4x CPU, 100 ms, 4/1 Mbps. Three fresh contexts per case.`);
  for (let i = 0; i < 3; i++) {
    await catalog(false);
    await catalog(true);
    await resultsPage('Changelog', '/changelog/');
    await resultsPage('MS', '/baselines/');
    await resultsPage('OIB', '/baseline/');
    await editor();
  }
  for (const [name, samples] of results) {
    const [low, median, high] = samples.sort((a, b) => a - b).map((n) => Number(n.toFixed(4)));
    console.log(`${name}: ${median} (${low}–${high})`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
