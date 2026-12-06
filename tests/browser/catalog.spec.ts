import { expect, test } from '@playwright/test';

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
