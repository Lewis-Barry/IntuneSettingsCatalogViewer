import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const htmlExport = (page: Page) => page.locator('details button').filter({ hasText: /^HTML$/ });
const pager = (page: Page) => page.getByRole('navigation', { name: 'Result pages', exact: true });

async function report(page: Page) {
  await page.locator('summary[aria-label^="Export"]').click();
  const download = page.waitForEvent('download');
  await htmlExport(page).click();
  return readFileSync(await (await download).path(), 'utf8');
}

async function failOneShard(page: Page, matches: (url: URL) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(matches, async (route) => {
    await gate;
    await route.abort();
  }, { times: 1 });
  return release;
}

test('an AVD deep link exports only the current filtered settings', async ({ page }) => {
  await page.goto('/?compatibility=avd-multisession');
  await expect(page.locator('#windows-compatibility')).toHaveValue('avd-multisession');
  await expect(page.getByRole('row').first()).toBeVisible();
  const search = page.getByLabel('Search settings', { exact: true });
  await search.fill('nonexistent-setting-123456789');
  await expect(htmlExport(page)).toBeDisabled();
  const name = 'Configure Recovery Password Rotation';
  await search.fill(name);
  await expect(page.getByRole('row')).toContainText(name);
  const html = await report(page);
  expect(html).toContain(`${name}<br />Settings: 1<br />`);
  expect(html.replaceAll('<wbr />', '')).toContain('device_vendor_msft_bitlocker_configurerecoverypasswordrotation');
});

test('switching OIB platforms resets versions but reselecting the same platform retains them', async ({ page }) => {
  await page.goto('/baseline/changelog/');
  const base = page.locator('#oib-base');
  const compare = page.locator('#oib-compare');
  await expect(base).toBeVisible();
  const [newest, previous, older] = await base.locator('option').evaluateAll((options) => options.map((o) => o.getAttribute('value')!));
  const platforms = page.getByRole('group', { name: 'Platform' }).getByRole('button');
  await base.selectOption(older);
  await platforms.first().click();
  await expect(base).toHaveValue(older);
  await platforms.nth(1).click();
  await expect(platforms.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await platforms.first().click();
  await expect(base).toHaveValue(previous);
  await expect(compare).toHaveValue(newest);
});

test('custom dates load only the applied range and edits invalidate the report', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.includes('/changelog-days/')) requested.push(pathname);
  });
  await page.goto('/changelog/');
  const dates = page.getByLabel('Change date');
  const date = (await dates.locator('option[value^="date:"]').first().getAttribute('value'))!.slice(5);
  await dates.selectOption('range');
  await expect(page.getByText('Choose dates and apply the range to load changes.')).toBeVisible();
  await page.getByLabel('From', { exact: true }).fill(date);
  await page.getByLabel('To', { exact: true }).fill(date);
  await expect(htmlExport(page)).toBeDisabled();
  expect(requested).toEqual([]);
  await page.getByRole('button', { name: 'Apply range' }).click();
  await expect(htmlExport(page)).toBeEnabled();
  expect(requested).toEqual([`/changelog-days/${date}.json`]);
  const html = await report(page);
  expect(html).toContain(`id="date-${date}"`);
  expect(html).not.toContain('Scope: All updates');
  await page.getByLabel('To', { exact: true }).clear();
  await expect(htmlExport(page)).toBeDisabled();
  expect(requested).toHaveLength(1);
});

test('all updates retry, page by keyboard, retain expansion and export the complete feed', async ({ page }) => {
  const fail = await failOneShard(page, (url) => url.pathname.includes('/changelog-days/'));
  await page.goto('/changelog/');
  await page.getByLabel('Change date').selectOption('all');
  await expect(page.getByText('Loading changes…')).toBeVisible();
  await expect(htmlExport(page)).toBeDisabled();
  fail();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load these changes' })).toBeVisible();
  await expect(htmlExport(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Retry' }).click();
  const feed = page.getByRole('region', { name: 'Change feed' });
  const rows = feed.locator('button[aria-expanded]');
  await expect(pager(page)).toBeVisible({ timeout: 20_000 });
  await expect(rows).toHaveCount(100);
  await rows.first().click();
  await pager(page).getByRole('button', { name: 'Next' }).press('Enter');
  await expect(pager(page)).toBeFocused();
  await expect(rows).toHaveCount(100);
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'false');
  await pager(page).getByRole('button', { name: 'Previous' }).press('Enter');
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
  const total = await page.getByText(/^[\d,]+ tracked changes$/).innerText();
  expect(await report(page)).toContain(`Scope: All updates<br />Changes: ${total.split(' ')[0].replaceAll(',', '')}<br />`);
});

test('scoped MS search needs only the chosen version; global search waits for every active shard', async ({ page }) => {
  const isShard = (url: URL) => /\/baselines\/[^/]+_\d+\.json$/.test(url.pathname);
  const requested = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (isShard(url)) requested.add(url.pathname);
  });
  await page.goto('/baselines/');
  const category = page.getByRole('treeitem').nth(1);
  await category.click();
  const search = page.getByLabel('Search baseline settings');
  await search.fill('nonexistent-setting-123456789');
  await expect(page.getByText('Try a different search term.')).toBeVisible();
  expect(requested.size).toBe(1);
  const fail = await failOneShard(page, isShard);
  await category.click();
  await search.fill('device');
  await expect(page.getByText('Loading baseline data…')).toBeVisible();
  await expect(htmlExport(page)).toBeDisabled();
  fail();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not download all baselines' })).toBeVisible();
  await expect(htmlExport(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(pager(page)).toBeVisible();
  await expect(htmlExport(page)).toBeEnabled();
});

for (const route of ['/baselines/', '/baseline/']) {
  test(`${route} broad searches page grouped settings without truncating exports`, async ({ page }) => {
    await page.goto(route);
    const search = page.getByLabel('Search baseline settings');
    await search.fill('device');
    const summary = await page.getByText(/^[\d,]+ matching settings across/).innerText();
    const total = Number(summary.split(' ')[0].replaceAll(',', ''));
    const select = pager(page).getByLabel('Results page');
    await expect(select).toBeVisible();
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(100);
    const last = Math.ceil(total / 100) - 1;
    await select.selectOption({ index: last });
    await expect(rows).toHaveCount(total - last * 100);
    expect(await report(page)).toContain(`<strong>${total} settings</strong>`);
    await search.fill('d');
    await expect(select).toHaveValue('0');
  });
}
