import { expect, test } from '@playwright/test';

const parentSetting = '/setting/device_vendor_msft_policy_config_defender_attacksurfacereductionrules/';

test('setting pages render details and metadata without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const response = await page.goto(parentSetting);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle('Attack Surface Reduction Rules — Intune Settings Catalog');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Attack surface reduction rules/);
    await expect(page.locator('meta[name="author"]')).toHaveAttribute('content', 'Lewis Barry, Microsoft MVP for Intune');
    await expect(page.locator('meta[name="keywords"]')).toHaveAttribute('content', /Settings Catalog/);
    await expect(page.getByRole('heading', { name: 'Attack Surface Reduction Rules', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Child Settings/ })).toBeVisible();
    await expect(page.locator('main a[href^="/setting/"]').first()).toHaveAttribute('href', /\/setting\/.+\/$/);
  } finally {
    await context.close();
  }
});

test('catalogue and child links navigate to setting pages without missing payloads', async ({ page }) => {
  const missingSettingRequests: string[] = [];
  page.on('response', (response) => {
    if (response.status() === 404 && /^\/(setting|_next\/data)\//.test(new URL(response.url()).pathname)) {
      missingSettingRequests.push(response.url());
    }
  });

  await page.goto('/');
  await page.getByRole('textbox', { name: 'Search settings' }).fill('password');
  const settingLink = page.locator('a[title="View setting details"]:visible').first();
  await expect(settingLink).toBeVisible({ timeout: 45_000 });
  await settingLink.click();
  await expect(page).toHaveURL(/\/setting\/.+\/$/);
  await expect(page.locator('main h1')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/');
  await page.goForward();
  await expect(page).toHaveURL(/\/setting\/.+\/$/);

  await page.goto(parentSetting);
  await page.locator('main a[href^="/setting/"]').first().click();
  await expect(page).not.toHaveURL(parentSetting);
  await expect(page.locator('main h1')).toBeVisible();
  expect(missingSettingRequests).toEqual([]);
});

test('setting page theme and navigation work across routers', async ({ page }) => {
  await page.goto(parentSetting);
  await page.getByRole('button', { name: 'Switch to Cobalt2 theme' }).click();
  await expect(page.locator('html')).toHaveClass(/cobalt2/);
  await page.getByRole('link', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL('/about/');
  await expect(page.locator('html')).toHaveClass(/cobalt2/);
});
