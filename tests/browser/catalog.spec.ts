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
