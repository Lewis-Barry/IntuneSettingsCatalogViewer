import { expect, test } from '@playwright/test';

test('the static catalog shell contains the search box and tree without JavaScript', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Search settings' })).toBeVisible();
    await expect(page.getByRole('treeitem').first()).toBeVisible();
  } finally {
    await page.close();
  }
});

test('only eligible categories load; changing scope reruns the search and merged IDs resolve', async ({ page }) => {
  const shards = new Set<string>();
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/settings-by-category/')) shards.add(path);
  });
  await page.goto('/?platform=linux');
  await expect(page).toHaveURL(/platform=linux/);
  await expect(page.getByText(/settings available/)).toBeVisible();
  const search = page.getByRole('textbox', { name: 'Search settings' });
  await search.fill('password');
  await expect(page.getByRole('table', { name: 'Settings from Password Policy' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Minimum Length' })).toBeVisible();
  expect(shards.size).toBe(1);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Load more categories' })).toBeEnabled();
  expect(shards.size).toBeLessThan(15);
  await search.fill('Select additional rules for trusting apps');
  await expect(page.getByRole('row').filter({ hasText: 'Select additional rules for trusting apps' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Settings from Password Policy' })).toHaveCount(0);
});

test('a delayed or failed group does not block other results and can be retried', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/settings-by-category/*', async (route) => {
    await gate;
    await route.abort();
  }, { times: 1 });
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Search settings' }).fill('password');
  try {
    await expect(page.getByRole('row').first()).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /matching settings across \d+ categories/ })).toBeVisible();
  } finally {
    release();
  }
  const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load more categories' })).toBeEnabled();
  await page.getByRole('button', { name: 'Load more categories' }).click();
  await expect.poll(() => page.getByRole('table').count()).toBeGreaterThan(8);
});

test('restrictive filters skip the large subtree bundle, widening loads missing settings', async ({ page }) => {
  const bundles: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/settings-bundles/')) bundles.push(request.url());
  });
  await page.goto('/');
  const deprecated = page.getByRole('button', { name: 'Deprecated', exact: true });
  await deprecated.click();
  await page.getByRole('treeitem', { name: /^Administrative Templates / }).click();
  await expect(page.getByRole('row').first()).toContainText(/deprecated/i);
  expect(bundles).toHaveLength(0);
  await deprecated.click();
  await expect.poll(() => bundles.length).toBeGreaterThan(0);
  await expect(page.getByRole('row').first()).not.toContainText(/deprecated/i);
});

test('search, filter and expand a setting', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Windows', exact: true }).click();
  await expect(page).toHaveURL(/platform=windows10/);
  await page.getByRole('textbox', { name: 'Search settings' }).fill('password');
  const expand = page.getByRole('button', { name: 'Expand setting' }).first();
  await expect(expand).toBeVisible({ timeout: 45_000 });
  await expand.click();
  await expect(page.getByRole('button', { name: 'Collapse setting' }).first()).toBeVisible();
});

test('Windows Update page is under Browse and includes Graph policy schemas and Settings Catalog entries', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Windows Update', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Browse', exact: true }).hover();
  await page.getByRole('link', { name: 'Windows Update', exact: true }).click();
  await expect(page).toHaveURL(/\/windows-update\/?$/);
  await expect(page.getByRole('heading', { name: 'Windows Update', exact: true })).toBeVisible();
  const search = page.getByRole('textbox', { name: 'Search Windows Update settings', exact: true });
  const familyFilter = page.getByRole('group', { name: 'Windows Update policy family' });
  await search.fill('hotpatch');
  await expect(page.getByText('Hotpatch enabled', { exact: true })).toBeVisible();
  await expect(page.getByText('Is hotpatch enabled', { exact: true })).toBeVisible();
  await familyFilter.getByRole('button', { name: 'Autopatch', exact: true }).click();
  await expect(page.getByText('Is hotpatch enabled', { exact: true })).toBeVisible();
  await expect(page.getByText('Hotpatch enabled', { exact: true })).toHaveCount(0);
  await familyFilter.getByRole('button', { name: 'Hotpatch', exact: true }).click();
  await expect(page.getByText('Hotpatch enabled', { exact: true })).toBeVisible();
  await familyFilter.getByRole('button', { name: 'All', exact: true }).click();

  await search.fill('expeditedUpdateSettings');
  await expect(page.getByText('Expedited update settings', { exact: true })).toBeVisible();
  const expeditedSetting = page.locator('[role="row"]').filter({ hasText: 'Expedited update settings' });
  await expeditedSetting.getByRole('button', { name: 'Expand setting' }).click();
  await expect(page.getByText('windowsQualityUpdateProfile.expeditedUpdateSettings', { exact: true })).toBeVisible();

  await search.fill('approvalSettings');
  await expect(page.getByText('Approval settings', { exact: true })).toBeVisible();
  const approvalSetting = page.locator('[role="row"]').filter({ hasText: 'Approval settings' });
  await approvalSetting.getByRole('button', { name: 'Expand setting' }).click();
  await expect(page.getByText('Maximum entries: 6')).toBeVisible();
  await expect(page.getByText('Expected in Microsoft UI: 4')).toBeVisible();
  await expect(page.getByText('microsoft.graph.windowsQualityUpdateApprovalSetting', { exact: true })).toBeVisible();
  await expect(page.locator('code').filter({ hasText: 'windowsQualityUpdateCadence' })).toBeVisible();
  await expect(page.getByText('Values: monthly, outOfBand, unknownFutureValue', { exact: true })).toBeVisible();
  await expect(page.locator('code').filter({ hasText: 'windowsQualityUpdateCategory' })).toBeVisible();
  await expect(page.locator('code').filter({ hasText: 'approvalMethodType' })).toBeVisible();
  await expect(page.getByText('quickMachineRecovery', { exact: false })).toBeVisible();
  await expect(page.locator('code').filter({ hasText: 'deferredDeploymentInDay' })).toBeVisible();
  await expect(page.getByText('not applicable to manual approval.', { exact: false })).toBeVisible();

  await search.fill('qualityUpdatesDeferralPeriodInDays');
  const clientSetting = page.locator('[role="row"]').filter({ hasText: 'Quality updates deferral period in days' });
  await expect(clientSetting).toBeVisible();
  await clientSetting.getByRole('button', { name: 'Expand setting' }).click();
  await expect(page.getByText('qualityUpdatesDeferralPeriodInDays', { exact: false })).toBeVisible();

  await search.fill('audience');
  const audienceSetting = page.locator('[role="row"]').filter({ hasText: 'Audience' }).first();
  await audienceSetting.getByRole('button', { name: 'Expand setting' }).click();
  await expect(page.getByText('Tenant-specific Microsoft Entra group audience; provide during deployment.', { exact: true })).toBeVisible();
  await expect(audienceSetting).not.toContainText(/pack/i);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Settings Catalog', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Windows Update', exact: true })).toHaveCount(0);
});

test('category loading errors are visible and a retry succeeds', async ({ page }) => {
  await page.route(/\/settings-(by-category|bundles)\//, (route) => route.abort());
  await page.goto('/');
  const category = page.getByRole('treeitem').first();
  const error = page.getByRole('alert').filter({ hasText: 'Could not load some settings' });
  await category.click();
  await expect(error).toBeVisible();
  await page.unrouteAll();
  await category.click();
  await expect(error).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Expand setting' }).first()).toBeVisible();
});

test('a closed category sidebar cannot take keyboard focus', async ({ page }) => {
  const focusable = () => page.locator('aside').first().evaluate((aside) => {
    aside.querySelector('button')!.focus();
    return aside.contains(document.activeElement);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  expect(await focusable()).toBe(false);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  expect(await focusable()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open categories' })).toBeVisible();
  expect(await focusable()).toBe(false);
});

test('a broad search says how many settings matched, not only how many are shown', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Search settings' }).fill('windows');
  await expect(page.getByText(/^Best 200 of \d,\d{3} matching settings across/)).toBeVisible({ timeout: 45_000 });
});

test('compliance search filters the settings and can be cleared', async ({ page }) => {
  await page.goto('/compliance/');
  const search = page.getByRole('textbox', { name: 'Search classic compliance settings' });
  await search.fill('tpm');
  await expect(page.getByText(/filtered from/)).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByText(/filtered from/)).toHaveCount(0);
});
