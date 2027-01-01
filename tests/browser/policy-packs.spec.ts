import { readFileSync } from 'node:fs';
import { expect, test, type Locator } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import type { EditorCatalog } from '../../src/lib/community-catalog';
import type { SettingDefinition } from '../../src/lib/types';
import { endpointSnapshot } from '../../scripts/generate-endpoint-templates';

test('download the selected baseline pack version', async ({ page }) => {
  await page.goto('/policy-packs/');
  const card = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Windows', exact: true }) });
  const select = card.getByRole('combobox', { name: 'Windows version' });
  const options = select.locator('option');
  await expect(card.getByText('Version · latest')).toBeVisible();
  expect(await options.count()).toBeGreaterThan(1);
  const latestUrl = await card.getByRole('link', { name: 'Download' }).getAttribute('href');
  const secondVersion = await options.nth(1).getAttribute('value');
  expect(secondVersion).toBeTruthy();
  await select.selectOption(secondVersion!);
  const link = card.getByRole('link', { name: 'Download' });
  await expect(link).toHaveAttribute('href', new RegExp(`${secondVersion}\\.zip$`));
  expect(await link.getAttribute('href')).not.toBe(latestUrl);

  const downloadPromise = page.waitForEvent('download');
  await link.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`${secondVersion}.zip`);
  const contents = unzipSync(readFileSync(await download.path()));
  expect(contents['manifest.md']).toBeTruthy();
  const policies = Object.keys(contents).filter((name) => name.endsWith('.json'));
  expect(policies.length).toBeGreaterThan(0);
  expect(Object.keys(contents).every((name) => !name.includes('/'))).toBe(true);
});

test('community pack discussion opens the existing pack-wide issue', async ({ page }) => {
  await page.route('https://api.github.com/search/issues?*', async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('q')).toContain('"Community pack: administrator-protection"');
    await route.fulfill({ json: { incomplete_results: false, total_count: 2, items: [
      { title: 'Community pack: administrator-protection', number: 12, state: 'closed' },
      { title: 'Community pack: administrator-protection', number: 13, state: 'open' },
    ] } });
  });
  await page.route('https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer/issues/13', (route) => route.fulfill({ body: 'Discussion' }));
  await page.goto('/policy-packs/community/administrator-protection/1.0/');
  await page.getByRole('button', { name: 'Discuss this' }).click();
  await expect(page).toHaveURL('https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer/issues/13');
});

test('community pack discussion prefills a new issue when none exists', async ({ page }) => {
  await page.route('https://api.github.com/search/issues?*', (route) => route.fulfill({ json: { incomplete_results: false, total_count: 0, items: [] } }));
  await page.route('https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer/issues/new?*', (route) => route.fulfill({ body: 'New issue' }));
  await page.goto('/policy-packs/community/administrator-protection/1.0/');
  await page.getByRole('button', { name: 'Discuss this' }).click();
  await expect(page).toHaveURL(/github\.com\/Lewis-Barry\/IntuneSettingsCatalogViewer\/issues\/new\?/);
  const url = new URL(page.url());
  expect(url.searchParams.get('title')).toBe('Community pack: administrator-protection');
  expect(url.searchParams.get('body')).toContain('Pack version: 1.0');
  expect(url.searchParams.get('body')).toContain('https://intunesettings.app/policy-packs/community/administrator-protection/1.0/');
  expect(url.searchParams.get('body')).toContain('What would you like to discuss?');
});

test('community pack discussion reports GitHub lookup failures and allows retry', async ({ page }) => {
  let attempts = 0;
  await page.route('https://api.github.com/search/issues?*', (route) => {
    attempts++;
    return route.fulfill(attempts === 1
      ? { status: 403, body: 'Rate limited' }
      : { json: { incomplete_results: true, total_count: 0, items: [] } });
  });
  await page.goto('/policy-packs/community/administrator-protection/1.0/');
  await page.getByRole('button', { name: 'Discuss this' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not check GitHub' })).toBeVisible();
  await page.getByRole('button', { name: 'Discuss this' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not check GitHub' })).toBeVisible();
  expect(attempts).toBe(2);
});

test('community pack policies are alphabetical and Windows update settings are readable', async ({ page }) => {
  await page.goto('/policy-packs/community/cyber-essentials-windows/16.4/');
  const policies = page.locator('details.group');
  const names = await policies.locator('summary > span > span:first-child').allTextContents();
  expect(names.length).toBeGreaterThan(1);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  const update = policies.filter({ has: page.locator('summary').filter({ hasText: '03 - Windows Update for Business' }) });
  await update.locator('summary').click();
  await expect(update.getByText('Automatic update mode', { exact: true })).toBeVisible();
  await expect(update.getByText('Auto install and reboot at scheduled time', { exact: true })).toBeVisible();
  await expect(update.getByText('Drivers excluded', { exact: true })).toBeVisible();
  await expect(update.getByText('No', { exact: true })).toBeVisible();
  await expect(update.locator('pre')).toHaveCount(0);
  await expect(update.getByText('Quality updates deferral period in days', { exact: true })).toBeVisible();
});

test('community pack drafts require explicit license acceptance', async ({ page }) => {
  await page.goto('/policy-packs/community/');
  await page.getByRole('link', { name: 'Add community pack' }).first().click();
  await expect(page.getByRole('heading', { name: 'Build a community pack' })).toBeVisible();
  const license = page.getByRole('checkbox', { name: /GPL-3\.0-only/ });
  await expect(license).not.toBeChecked();
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  await expect(page.getByRole('region', { name: 'Validation checks' }).getByText(/License: Agree to the GPL-3\.0-only license/)).toBeVisible();
  await page.getByRole('button', { name: '1. Details' }).click();
  await license.check();
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  await expect(page.getByRole('region', { name: 'Validation checks' }).getByText(/License: Agree to the GPL-3\.0-only license/)).toHaveCount(0);
});

test('editing a published pack loads its nested definitions without the picker or buckets', async ({ page }) => {
  const files: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/community-editor/')) files.push(pathname);
  });
  await page.goto('/policy-packs/community/editor/?edit=blueprint-for-secure-cloud/1.0');
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  const checks = page.getByRole('region', { name: 'Validation checks' });
  await expect(checks).toBeVisible();
  await expect(checks).not.toContainText('Not found in the current settings catalog');
  await page.getByRole('button', { name: '2. Policies' }).click();
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'ASD Edge hardening' }) });
  await policy.locator('summary').click();
  await expect(policy.getByText('Ads setting for sites with intrusive ads (Device)', { exact: true })).toBeVisible();
  expect(files).toEqual([expect.stringMatching(/^\/community-editor\/pack-[a-f0-9]+\.json$/)]);
  await policy.getByRole('button', { name: 'Edit policy' }).click();
  await page.getByRole('button', { name: 'Next: Configuration settings' }).click();
  await expect.poll(() => files).toContain('/community-editor/roots.json');
});

test('creating a new version falls back to buckets if the published subset is stale', async ({ page }) => {
  await page.route('**/community-editor/pack-*.json', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), version: 'stale' } });
  });
  const bucket = page.waitForRequest(/\/community-editor\/defs-\d+\.json/);
  await page.goto('/policy-packs/community/editor/?from=administrator-protection/1.0');
  await bucket;
  await page.getByRole('button', { name: '2. Policies' }).click();
  await page.locator('summary').filter({ hasText: 'Enable Administrator Protection' }).click();
  await expect(page.getByText('User Account Control Type Of Admin Approval Mode', { exact: true })).toBeVisible();
});

async function downloadPack(control: Locator, filename: string) {
  const pending = control.page().waitForEvent('download');
  await control.click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe(filename);
  return unzipSync(readFileSync(await download.path()));
}

test('an editor draft preserves the published policy bytes and identifies itself as unreviewed', async ({ page }) => {
  const file = '01-enable-administrator-protection.json';
  await page.goto('/policy-packs/community/administrator-protection/1.0/');
  const release = await downloadPack(page.getByRole('link', { name: 'Download', exact: true }), 'community--administrator-protection--1.0.zip');
  await page.goto('/policy-packs/community/editor/?from=administrator-protection/1.0');
  const preview = await downloadPack(page.getByRole('button', { name: 'Download ZIP', exact: true }), 'administrator-protection.zip');
  for (const files of [release, preview]) {
    expect(Object.keys(files).sort()).toEqual([file, 'manifest.md']);
    expect(new TextDecoder().decode(files['manifest.md'])).toContain(`${file} — Enable Administrator Protection;`);
  }
  expect(preview[file]).toEqual(release[file]);
  const manifest = new TextDecoder().decode(release['manifest.md']);
  expect(manifest).toContain('# Administrator Protection — Version 1.0');
  expect(manifest).toContain('Contributed by @nickydewestelinck');
  expect(manifest).not.toContain('Unpublished draft');
  const warning = new TextDecoder().decode(preview['manifest.md']);
  expect(warning).toMatch(/^# Administrator Protection — Version *\n/);
  expect(warning).toContain('Community pack `administrator-protection`. Unpublished draft: not reviewed.');
  expect(warning).not.toContain('Contributed by');
});

test('incomplete draft metadata does not bypass policy validation', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('community-pack-draft:new', JSON.stringify({
      kind: 'community-pack-draft', schema: 1, manifest: {},
      policies: [{ name: 'Empty', platforms: 'windows10', technologies: 'mdm', settings: [] }],
    }));
  });
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Add at least one setting.' })).toBeVisible();
});

test('a community draft downloads as a ZIP with one importable JSON file per policy', async ({ page }) => {
  const setting = (settingDefinitionId: string) => ({ settingInstance: {
    '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId,
    simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue', value: 5 },
  } });
  await page.addInitScript((policies) => {
    localStorage.setItem('community-pack-draft:new', JSON.stringify({ kind: 'community-pack-draft', schema: 1, mode: 'new', manifest: { title: 'Cyber Essentials', version: '2026.1' }, policies }));
  }, [
    { key: 'a', name: 'CE - Windows Delivery', description: 'First', platforms: 'windows10', technologies: 'mdm', settings: [setting('device_vendor_msft_policy_config_deliveryoptimization_domindisksizeallowedtopeer')] },
    { key: 'b', name: 'CE - Windows Second', description: '', platforms: 'windows10', technologies: 'mdm', settings: [setting('device_vendor_msft_policy_config_deliveryoptimization_domaxcacheage')] },
  ]);
  await page.goto('/policy-packs/community/editor/');
  const contents = await downloadPack(page.getByRole('button', { name: 'Download ZIP', exact: true }), 'cyber-essentials-2026.1.zip');
  expect(Object.keys(contents).sort()).toEqual(['01-ce-windows-delivery.json', '02-ce-windows-second.json', 'manifest.md']);
  const policy = JSON.parse(new TextDecoder().decode(contents['01-ce-windows-delivery.json']));
  expect(Object.keys(policy)).toEqual(['name', 'description', 'platforms', 'technologies', 'settings']);
  expect(policy.name).toBe('CE - Windows Delivery');
  expect(policy.settings).toHaveLength(1);
});

test('community editor keeps Windows Update settings available in the standard Settings Catalog', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  const windowsUpdateTab = page.getByRole('tab', { name: 'Windows Update', exact: true });
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('WUfB client settings');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await expect(windowsUpdateTab).toBeVisible();
  await expect(windowsUpdateTab).toBeEnabled();
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Allow MU Update Service');
  const row = page.locator('[role="row"]').filter({ has: page.getByText('Allow MU Update Service', { exact: true }) });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Expand setting', exact: true }).click();
  const options = page.getByRole('group', { name: 'Options for Allow MU Update Service', exact: true });
  await options.getByRole('button', { name: /^Allowed\. Accepts updates received through Microsoft Update/ }).click();
  await row.getByRole('button', { name: 'Add Allow MU Update Service', exact: true }).click();
  await expect(windowsUpdateTab).toBeDisabled();
  const selectedTab = page.getByRole('tab', { name: 'Selected Settings (1)', exact: true });
  await selectedTab.click();
  const selected = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Allow MU Update Service' }) });
  await expect(selected).toContainText('Allowed. Accepts updates received through Microsoft Update.');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'WUfB client settings' }) });
  await policy.locator('summary').click();
  await expect(policy).toContainText('Allow MU Update Service');
  await expect(policy).not.toContainText('Graph');
});

test('community editor builds a native WUfB update policy for Intune', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('WUfB Ring 1 Pilot');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Windows Update', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'WUfB Ring 1 Pilot', exact: true })).toBeVisible();
  await expect(page.getByText('Loading settings…', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/^\d+ settings available$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Windows Update for Business/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Endpoint Security', exact: true })).toBeDisabled();
  await expect(page.getByRole('tab', { name: 'Settings Catalog', exact: true })).toBeDisabled();
  await page.getByRole('row').filter({ hasText: /quality updates deferral period in days/i }).getByRole('button', { name: 'Expand setting', exact: true }).click();
  await expect(page.getByLabel('Quality updates deferral period in days')).toHaveCSS('color-scheme', 'dark');
  await page.getByLabel('Quality updates deferral period in days').fill('0');
  await page.getByRole('row').filter({ hasText: /drivers excluded/i }).getByRole('button', { name: 'Expand setting', exact: true }).click();
  await page.getByRole('group', { name: 'Options for Drivers excluded' }).getByRole('button', { name: 'No', exact: true }).click();
  await page.getByRole('row').filter({ hasText: /installation schedule/i }).getByRole('button', { name: 'Expand setting', exact: true }).click();
  await page.getByLabel('Installation schedule').selectOption('configured');
  await page.getByLabel('Scheduled install day').selectOption('everyday');
  await page.getByLabel('Scheduled install time').fill('03:00');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'WUfB Ring 1 Pilot' }) });
  await policy.locator('summary').click();
  await expect(policy).toContainText('Quality updates deferral period in days');
  await expect(policy).toContainText('Installation schedule');
  await policy.getByRole('button', { name: 'Edit policy', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Windows Update', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Settings Catalog', exact: true })).toBeDisabled();
  await page.getByRole('row').filter({ hasText: /quality updates deferral period in days/i }).getByRole('button', { name: 'Expand setting', exact: true }).click();
  await expect(page.getByLabel('Quality updates deferral period in days')).toHaveValue('0');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const contents = await downloadPack(page.getByRole('button', { name: 'Download ZIP', exact: true }), 'community-pack-1.0.zip');
  expect(new TextDecoder().decode(contents['manifest.md'])).toContain('# Untitled pack — Version 1.0');
  const policyFile = Object.keys(contents).find((name) => name.endsWith('.json'));
  expect(policyFile).toBeTruthy();
  const imported = JSON.parse(new TextDecoder().decode(contents[policyFile!]));
  expect(imported['@odata.type']).toBe('#microsoft.graph.windowsUpdateForBusinessConfiguration');
  expect(imported.displayName).toBe('WUfB Ring 1 Pilot');
  expect(imported.qualityUpdatesDeferralPeriodInDays).toBe(0);
  expect(imported.driversExcluded).toBe(false);
  expect(imported.installationSchedule).toEqual({
    '@odata.type': 'microsoft.graph.windowsUpdateScheduledInstall',
    scheduledInstallDay: 'everyday',
    scheduledInstallTime: '03:00:00.0000000',
  });
  expect(imported).not.toHaveProperty('assignments');
  expect(imported).not.toHaveProperty('id');
});

test('unsupported legacy Windows Update policies stay recoverable but cannot be edited or submitted', async ({ page }) => {
  const resourceType = '#microsoft.graph.windowsUpdates.qualityUpdatePolicy';
  await page.addInitScript((type) => {
    localStorage.setItem('community-pack-draft:new', JSON.stringify({
      kind: 'community-pack-draft',
      schema: 1,
      mode: 'new',
      manifest: {},
      policies: [{
        key: 'legacy-autopatch',
        name: 'Legacy Autopatch policy',
        description: '',
        platforms: 'windows10',
        technologies: 'mdm',
        settings: [],
        windowsUpdatePolicy: {
          resourceType: type,
          graphPolicy: { '@odata.type': type, displayName: 'Legacy Autopatch policy', approvalSettings: [] },
        },
      }],
    }));
  }, resourceType);
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Legacy Autopatch policy' }) });
  await expect(page.getByRole('button', { name: 'Download ZIP', exact: true })).toBeDisabled();
  await expect(policy).toContainText('Legacy Windows Update policy');
  await policy.locator('summary').click();
  await expect(policy.locator('pre')).toHaveCount(0);
  await expect(policy.getByRole('button', { name: 'Edit policy', exact: true })).toHaveCount(0);
  await expect(policy).toContainText('This saved Windows Update policy type cannot be authored here');
  await page.getByRole('button', { name: '3. Review and submit', exact: true }).click();
  await expect(page.getByText(/cannot be authored here\. Remove it and recreate it as a WUfB client policy or Settings Catalog policy/)).toBeVisible();
});

test('community policy list groups platforms without changing the edited policy', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('community-pack-draft:new', JSON.stringify({
      kind: 'community-pack-draft',
      schema: 1,
      mode: 'new',
      manifest: {},
      policies: [
        { key: 'ios-one', name: 'iOS first', description: '', platforms: 'iOS', technologies: 'mdm,appleRemoteManagement', settings: [] },
        { key: 'windows', name: 'Windows policy', description: '', platforms: 'windows10', technologies: 'mdm', settings: [] },
        { key: 'ios-two', name: 'iOS second', description: '', platforms: 'iOS', technologies: 'mdm,appleRemoteManagement', settings: [] },
        { key: 'aosp', name: 'AOSP policy', description: '', platforms: 'aosp', technologies: 'android', settings: [] },
      ],
    }));
  });
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  const ios = page.getByRole('region', { name: 'iOS/iPadOS', exact: true });
  const windows = page.getByRole('region', { name: 'Windows', exact: true });
  const aosp = page.getByRole('region', { name: 'Android (AOSP)', exact: true });
  await expect(ios.locator('summary')).toHaveCount(2);
  await expect(ios.locator('summary').nth(0)).toContainText('iOS first');
  await expect(ios.locator('summary').nth(1)).toContainText('iOS second');
  await expect(windows.locator('summary')).toContainText('Windows policy');
  await expect(aosp.locator('summary')).toContainText('AOSP policy');
  for (const section of [ios, windows, aosp]) {
    await expect(section.getByRole('heading').locator('svg')).toHaveCount(1);
  }
  await ios.locator('summary').nth(1).click();
  await ios.getByRole('button', { name: 'Edit policy', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('iOS second');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Moved policy');
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('macOS');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('region', { name: 'macOS', exact: true }).locator('summary')).toContainText('Moved policy');
  await expect(ios.locator('summary')).toHaveCount(1);
  await expect(windows.locator('summary')).toContainText('Windows policy');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('community-pack-draft:new') || '{}').policies?.map((policy: { name: string }) => policy.name)))
    .toEqual(['iOS first', 'Windows policy', 'Moved policy', 'AOSP policy']);
});

test('community policy builder stages values in separate screens and confirms selected edits', async ({ page }) => {
  await page.setViewportSize({ width: 1074, height: 824 });
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Policy Configurations in Untitled pack', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '1. Details', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Cyber Essentials');
  await page.getByRole('textbox', { name: 'Edition (optional)', exact: true }).fill('Montpellier');
  await page.getByRole('textbox', { name: 'Version', exact: true }).fill('2026.1');
  await expect(page.getByRole('textbox', { name: 'Pack ID', exact: true })).toHaveValue('cyber-essentials');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('A community pack for managing Bluetooth connectivity.');
  await page.getByRole('textbox', { name: 'Why should this pack be added?', exact: true }).fill('Provides a focused Bluetooth configuration for organisations that need a consistent connectivity policy beyond the Microsoft baseline defaults.');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Policy Configurations in Cyber Essentials', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await expect(page.getByRole('button', { name: '1. Details', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '3. Review and submit', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Bluetooth policy');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Build a community pack' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Allow Bluetooth');
  const row = page.locator('[role="row"]').filter({ has: page.getByText('Allow Bluetooth', { exact: true }) });
  await row.getByRole('button', { name: 'Expand setting', exact: true }).click();
  const options = page.getByRole('group', { name: 'Options for Allow Bluetooth', exact: true });
  await options.getByRole('button', { name: /^Disallow Bluetooth/ }).click();
  await expect(page.getByRole('tab', { name: 'Selected Settings', exact: true })).toBeVisible();
  await expect(page.getByText('MDM,CONFIGMANAGER,MICROSOFTSENSE', { exact: true })).toHaveCount(0);
  await expect(page.getByText('./Device/Vendor/MSFT/Policy/Config/Connectivity/AllowBluetooth', { exact: true })).toHaveCount(0);
  const optionPosition = await options.boundingBox();
  const descriptionPosition = await page.getByText(/^Allows the user to enable Bluetooth/).boundingBox();
  expect(descriptionPosition!.y).toBeGreaterThan(optionPosition!.y);
  await row.getByRole('button', { name: 'Add Allow Bluetooth', exact: true }).click();
  const selectedTab = page.getByRole('tab', { name: 'Selected Settings (1)', exact: true });
  await expect(selectedTab).toHaveClass(/border-amber-500/);
  const catalogTabPosition = await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).boundingBox();
  const selectedTabPosition = await selectedTab.boundingBox();
  expect(selectedTabPosition!.x).toBeGreaterThan(catalogTabPosition!.x + catalogTabPosition!.width);
  const edit = row.getByRole('button', { name: 'Edit Allow Bluetooth', exact: true });
  await expect(edit).toHaveText('Edit');
  await expect(edit).toHaveClass(/bg-amber-500/);
  await expect(row.getByRole('button', { name: /Confirm changes/ })).toHaveCount(0);
  await edit.click();
  await expect(page.getByRole('tab', { name: 'Settings Catalog', exact: true })).toHaveAttribute('aria-selected', 'true');
  await row.getByRole('button', { name: 'Collapse setting', exact: true }).click();
  await edit.click();
  await expect(row.getByRole('button', { name: 'Collapse setting', exact: true })).toBeVisible();
  await options.getByRole('button', { name: /^Allow Bluetooth\./ }).click();
  await selectedTab.click();
  await expect(page.getByRole('heading', { name: 'Connectivity', exact: true })).toBeVisible();
  const selected = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Allow Bluetooth' }) });
  await expect(selected.locator('summary')).toContainText('Allow Bluetooth.');
  await selected.locator('summary').click();
  const selectedOptions = selected.getByRole('group', { name: 'Options for Allow Bluetooth', exact: true });
  const disallow = selectedOptions.getByRole('button', { name: /^Disallow Bluetooth/ });
  const allow = selectedOptions.getByRole('button', { name: /^Allow Bluetooth\./ });
  await expect(allow).toHaveAttribute('aria-pressed', 'true');
  await expect(allow).toHaveClass(/border-fluent-blue/);
  await expect(selected.getByRole('heading', { name: 'Options (3)', exact: true })).toBeVisible();
  await expect(selected.getByRole('heading', { name: 'Description', exact: true })).toBeVisible();
  const selectedOptionPosition = await selectedOptions.boundingBox();
  const selectedDescriptionPosition = await selected.getByText(/^Allows the user to enable Bluetooth/).boundingBox();
  expect(selectedDescriptionPosition!.y).toBeGreaterThan(selectedOptionPosition!.y);
  await disallow.click();
  await selected.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(selected.locator('summary')).toContainText('Allow Bluetooth.');
  await selected.locator('summary').click();
  await expect(allow).toHaveAttribute('aria-pressed', 'true');
  await disallow.click();
  await selected.getByRole('button', { name: 'Confirm changes', exact: true }).click();
  await expect(selected).not.toHaveAttribute('open', '');
  await expect(selected.locator('summary')).toContainText('Disallow Bluetooth');
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Allow Bluetooth');
  await row.getByRole('button', { name: 'Edit Allow Bluetooth', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Settings Catalog', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(options.getByRole('button', { name: /^Disallow Bluetooth/ })).toHaveAttribute('aria-pressed', 'true');
  await options.getByRole('button', { name: /^Allow Bluetooth\./ }).click();
  await expect.poll(() => page.evaluate(() => {
    const draft = JSON.parse(localStorage.getItem('community-pack-draft:new') || 'null');
    return draft?.policies[0]?.settings[0]?.settingInstance?.choiceSettingValue?.value;
  })).toBe('device_vendor_msft_policy_config_connectivity_allowbluetooth_2');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await expect(page.getByRole('button', { name: '1. Details', exact: true })).toBeVisible();
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Bluetooth policy' }) });
  await policy.locator('summary').click();
  await expect(policy.getByText('Allow Bluetooth.', { exact: false })).toBeVisible();
  for (const width of [768, 1074]) {
    await page.setViewportSize({ width, height: 824 });
    const settingHeading = await policy.getByText('Setting', { exact: true }).boundingBox();
    const valueHeading = await policy.getByText('Configured value', { exact: true }).boundingBox();
    const settingValue = await policy.getByText('Allow Bluetooth', { exact: true }).boundingBox();
    const configuredValue = await policy.getByText(/^Allow Bluetooth\./).boundingBox();
    expect(Math.abs(settingHeading!.x - settingValue!.x)).toBeLessThan(1);
    expect(Math.abs(valueHeading!.x - configuredValue!.x)).toBeLessThan(1);
  }
  await expect(policy.getByRole('combobox')).toHaveCount(0);
  await policy.getByRole('button', { name: 'Edit policy', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Bluetooth policy');
  await expect(page.getByRole('button', { name: '1. Details', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Selected Settings (1)', exact: true }).click();
  await expect(page.locator('summary').filter({ hasText: 'Allow Bluetooth' })).toContainText('Allow Bluetooth.');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: '1. Details', exact: true }).click();
  await page.getByRole('checkbox', { name: /GPL-3\.0-only/ }).check();
  await page.getByRole('button', { name: '3. Review and submit', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Pack summary' }).locator('dl');
  await expect(summary.getByText('Cyber Essentials', { exact: true })).toBeVisible();
  await expect(summary.getByText('2026.1', { exact: true })).toBeVisible();
  await expect(summary.getByText('Montpellier', { exact: true })).toBeVisible();
  await expect(page.getByText('Bluetooth policy', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Validation checks' }).getByText('Passed', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 824 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1074, height: 824 });
});

test('generated endpoint catalog covers every captured profile setting', async ({ request }) => {
  const response = await request.get('/community-editor/roots.json');
  expect(response.ok()).toBe(true);
  const catalog = await response.json() as EditorCatalog;
  const definitions = new Map((JSON.parse(readFileSync('data/settings.json', 'utf8')) as SettingDefinition[]).map((setting) => [setting.id, setting]));
  const templates = endpointSnapshot(JSON.parse(readFileSync('data/endpoint-security-templates.json', 'utf8'))).templates;
  const roots = new Set(catalog.roots.map(([id]) => id));
  const endpointRoots = new Set(catalog.endpointRootIds);
  for (const { settingTemplates } of templates) {
    for (const { settingDefinitions } of settingTemplates) {
      for (const { id } of settingDefinitions) {
        const setting = definitions.get(id)!;
        const rootId = setting.rootDefinitionId || id;
        if (roots.has(rootId)) expect(endpointRoots.has(rootId), id).toBe(true);
      }
    }
  }
  expect(endpointRoots.has('com.apple.dock_com.apple.dock')).toBe(false);
});

for (const platform of ['macOS', 'windows10'] as const) {
  test(`endpoint security includes MDM-only profiles for ${platform}`, async ({ page }) => {
    await page.goto('/policy-packs/community/editor/');
    await page.getByRole('button', { name: '2. Policies', exact: true }).click();
    await page.getByRole('button', { name: '+ New policy', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Endpoint profiles');
    await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption(platform);
    await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Endpoint Security', exact: true })).toHaveAttribute('aria-selected', 'true');
    if (platform === 'macOS') {
      await page.getByRole('treeitem', { name: /^Full Disk Encryption\b/ }).press('ArrowRight');
      const fileVault = page.getByRole('treeitem', { name: /^FileVault 1$/ });
      await fileVault.click();
      const enable = page.getByRole('row').filter({ has: page.getByText('Enable', { exact: true }) });
      await enable.getByRole('button', { name: 'Expand setting', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Options for Enable', exact: true })).toBeVisible();
      await page.getByRole('treeitem', { name: /^FileVault Recovery Key Escrow\b/ }).click();
      await expect(page.getByRole('row').filter({ has: page.getByText('Location', { exact: true }) })).toBeVisible();
      await page.getByRole('treeitem', { name: /^FileVault Recovery Key Escrow\b/ }).click();
    } else {
      await page.getByRole('treeitem', { name: /^BitLocker\b/ }).click();
      const encryption = page.getByRole('row').filter({ has: page.getByText('Require Device Encryption', { exact: true }) });
      await encryption.getByRole('button', { name: 'Expand setting', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Options for Require Device Encryption', exact: true })).toBeVisible();
      await page.getByRole('treeitem', { name: /^BitLocker\b/ }).click();
      const localGroups = page.getByRole('treeitem', { name: /^Local Users And Groups\b/ });
      await localGroups.click();
      await expect(page.getByRole('table', { name: 'Settings in Local Users And Groups', exact: true }).getByRole('button', { name: 'Expand setting', exact: true }).first()).toBeVisible();
      await localGroups.click();
    }
    const names = platform === 'macOS'
      ? ['Recovery Key Rotation In Months', 'Enable / disable cloud delivered protection', 'Show / hide status menu icon']
      : ['Enable Personal Data Encryption (User)', 'Backup Directory', 'Credential Guard', 'Policy creation type', 'Exploit Protection Settings', 'Endpoint Privilege Management'];
    for (const name of names) {
      await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill(name);
      await expect(page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }).first()).toBeVisible();
    }
  });
}

test('macOS endpoint security shows Apple Firewall with platform-specific counts', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Mac Firewall');
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('macOS');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Endpoint Security', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('treeitem', { name: /^Networking\b/ }).press('ArrowRight');
  await page.getByRole('treeitem', { name: 'Firewall 1', exact: true }).click();
  const row = page.getByRole('row').filter({ has: page.getByText('Enable Firewall', { exact: true }) });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Expand setting', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Options for Enable Firewall', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Enable Firewall');
  await expect(page.getByRole('row').filter({ has: page.getByText('Enable Firewall', { exact: true }) })).toBeVisible();
  await expect(page.getByText('No settings match the current filters.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back: Basics', exact: true }).click();
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('windows10');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('treeitem', { name: 'Firewall 13', exact: true }).click();
  await expect(page.getByRole('row').filter({ has: page.getByText('Enable Domain Network Firewall', { exact: true }) })).toBeVisible();
});

for (const platform of ['iOS', 'androidEnterprise'] as const) {
  test(`community policy builder hides Endpoint Security for ${platform}`, async ({ page }) => {
    await page.goto('/policy-packs/community/editor/');
    await page.getByRole('button', { name: '2. Policies', exact: true }).click();
    await page.getByRole('button', { name: '+ New policy', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Mobile policy');
    await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption(platform);
    await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
    const endpointSecurity = page.getByRole('tab', { name: 'Endpoint Security', exact: true });
    const settingsCatalog = page.getByRole('tab', { name: 'Settings Catalog', exact: true });
    await expect(endpointSecurity).toHaveCount(0);
    await expect(settingsCatalog).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'Selected Settings', exact: true }).click();
    await expect(page.getByText('No settings selected yet. Choose settings from the catalog.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back: Basics', exact: true }).click();
    await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('windows10');
    await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
    await expect(endpointSecurity).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Back: Basics', exact: true }).click();
    await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption(platform);
    await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  });
}

test('community policy builder adds non-MDM catalog settings such as Outlook quiet time', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Quiet time policy');
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('iOS');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Mute notifications');
  const row = page.getByRole('table', { name: 'Settings from Non-working time', exact: true })
    .locator('[role="row"]').filter({ has: page.getByText('Mute notifications', { exact: true }) });
  await row.getByRole('button', { name: 'Expand setting', exact: true }).click();
  await row.locator('..').getByRole('group', { name: 'Options for Mute notifications', exact: true }).getByRole('button').first().click();
  await row.getByRole('button', { name: 'Add Mute notifications', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Edit Mute notifications', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Selected Settings (1)', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('');
  await page.getByRole('treeitem', { name: /^AirPlay\b/ }).click();
  const airplay = page.locator('[role="row"]').filter({ has: page.getByText('Allow List', { exact: true }) });
  await expect(airplay.getByText('Separate policy', { exact: true })).toBeVisible();
});

test('community policy builder groups nested collection fields and preserves entries', async ({ page }) => {
  await page.setViewportSize({ width: 1535, height: 824 });
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('AirPlay policy');
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('iOS');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('treeitem', { name: /^AirPlay\b/ }).click();
  const row = page.locator('[role="row"]').filter({ has: page.getByText('Allow List', { exact: true }) });
  await row.getByRole('button', { name: 'Expand setting', exact: true }).click();
  const editor = row.locator('..');
  await editor.getByRole('button', { name: 'Clear configuration', exact: true }).click();
  await expect(editor.getByRole('group', { name: 'Entries for Allow List', exact: true })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Add entry', exact: true }).click();
  const allowList = editor.getByRole('group', { name: 'Entries for Allow List', exact: true });
  const first = allowList.getByRole('group', { name: 'Allow List entry 1', exact: true });
  await first.getByRole('textbox', { name: 'Device ID (Deprecated)', exact: true }).fill('AA:BB:CC:DD:EE:FF');
  await first.getByRole('textbox', { name: 'Device Name', exact: true }).fill('Meeting room');
  await first.getByRole('button', { name: 'Show description for Device Name', exact: true }).click();
  await expect(first.getByRole('button', { name: 'Hide description for Device Name', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await first.getByRole('button', { name: 'Hide description for Device Name', exact: true }).click();
  await allowList.getByRole('button', { name: 'Add entry', exact: true }).click();
  const second = allowList.getByRole('group', { name: 'Allow List entry 2', exact: true });
  await second.getByRole('textbox', { name: 'Device Name', exact: true }).fill('Second room');
  await expect(first.getByRole('textbox', { name: 'Device Name', exact: true })).toHaveValue('Meeting room');
  await second.getByRole('button', { name: 'Remove entry 2 from Allow List', exact: true }).click();
  await expect(second).toHaveCount(0);
  await first.getByRole('button', { name: 'Remove Device Name', exact: true }).click();
  await first.getByRole('combobox', { name: 'Add a setting to this group', exact: true }).selectOption('com.apple.airplay_allowlist_item_devicename');
  await first.getByRole('textbox', { name: 'Device Name', exact: true }).fill('Meeting room');
  await expect(first.getByRole('textbox', { name: 'Device ID (Deprecated)', exact: true })).toHaveValue('AA:BB:CC:DD:EE:FF');
  const password = editor.getByRole('group', { name: 'Password entry 1', exact: true });
  await expect(password.getByRole('button', { name: 'Remove Password', exact: true })).toHaveCount(0);
  // Secrets are never shared in a pack: the field stays empty for whoever deploys it.
  await expect(password.getByRole('textbox', { name: 'Password', exact: true })).toBeDisabled();
  await row.getByRole('button', { name: 'Add Allow List', exact: true }).click();
  await page.getByRole('tab', { name: 'Selected Settings (1)', exact: true }).click();
  const selected = page.locator('details');
  await expect(selected).toHaveCount(1);
  await expect(selected.locator('summary')).toContainText('AirPlay');
  await expect(page.getByText('Top Level Setting Group Collection', { exact: true })).toHaveCount(0);
  await selected.locator('summary').click();
  await expect(selected.getByText('Synthetic Top Level Setting Group Collection', { exact: true })).toHaveCount(0);
  const selectedEntry = selected.getByRole('group', { name: 'Allow List entry 1', exact: true });
  await expect(selectedEntry.getByRole('textbox', { name: 'Device Name', exact: true })).toHaveValue('Meeting room');
  await selectedEntry.getByRole('textbox', { name: 'Device Name', exact: true }).fill('Updated room');
  await selected.getByRole('button', { name: 'Confirm changes', exact: true }).click();
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('treeitem', { name: /^AirPlay\b/ }).click();
  await row.getByRole('button', { name: 'Edit Allow List', exact: true }).click();
  await expect(first.getByRole('textbox', { name: 'Device Name', exact: true })).toHaveValue('Updated room');
  await expect(password.getByRole('textbox', { name: 'Password', exact: true })).toHaveValue('');
  await page.getByRole('tab', { name: 'Selected Settings (1)', exact: true }).click();
  await selected.locator('summary').click();
  await page.setViewportSize({ width: 390, height: 824 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1535, height: 824 });
});

test('community policy builder retains sibling values when adding nested settings', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Config Refresh policy');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Config Refresh');
  const cadence = page.locator('[role="row"]').filter({ has: page.getByText('Refresh cadence', { exact: true }) });
  await cadence.getByRole('button', { name: 'Expand setting', exact: true }).click();
  const cadenceInput = cadence.locator('..').getByRole('textbox', { name: 'Refresh cadence', exact: true });
  await expect(cadenceInput).toHaveAttribute('inputmode', 'numeric');
  await cadenceInput.fill('0');
  await cadence.getByRole('button', { name: 'Add Refresh cadence', exact: true }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Must be at least');
  await expect(page.getByRole('tab', { name: 'Selected Settings', exact: true })).toBeVisible();
  await cadenceInput.fill('120');
  await cadence.getByRole('button', { name: 'Add Refresh cadence', exact: true }).click();
  await expect(cadence.getByRole('button', { name: 'Edit Refresh cadence', exact: true })).toBeVisible();
  await cadenceInput.fill('0');
  await expect(page.locator('main').getByRole('alert')).toContainText('Must be at least');
  await cadenceInput.fill('120');
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
  const config = page.locator('[role="row"]').filter({ has: page.getByText('Config refresh', { exact: true }) });
  await config.getByRole('button', { name: 'Expand setting', exact: true }).click();
  await config.locator('..').getByRole('group', { name: 'Options for Config refresh', exact: true })
    .getByRole('button', { name: 'Enabled.', exact: true }).click();
  await config.getByRole('button', { name: 'Add Config refresh', exact: true }).click();
  const configEdit = config.getByRole('button', { name: 'Edit Config refresh', exact: true });
  await expect(configEdit).toHaveClass(/bg-amber-500/);
  await configEdit.click();
  await expect(page.getByRole('tab', { name: 'Settings Catalog', exact: true })).toHaveAttribute('aria-selected', 'true');
  await config.locator('..').getByRole('group', { name: 'Options for Config refresh', exact: true })
    .getByRole('button', { name: /^Disabled\./ }).click();
  await page.getByRole('tab', { name: 'Selected Settings (1)', exact: true }).click();
  const nestedEditor = page.getByRole('region', { name: 'Config Refresh', exact: true }).locator('details');
  await nestedEditor.locator('summary').click();
  await expect(nestedEditor.getByRole('group', { name: 'Options for Config refresh', exact: true })
    .getByRole('button', { name: /^Disabled\./ })).toHaveAttribute('aria-pressed', 'true');
  await expect(nestedEditor.getByRole('textbox', { name: 'Refresh cadence', exact: true })).toHaveValue('120');
  await nestedEditor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Allow Bluetooth');
  const bluetooth = page.locator('[role="row"]').filter({ has: page.getByText('Allow Bluetooth', { exact: true }) });
  await bluetooth.getByRole('button', { name: 'Expand setting', exact: true }).click();
  await bluetooth.getByRole('button', { name: 'Add Allow Bluetooth', exact: true }).click();
  await page.getByRole('tab', { name: 'Selected Settings (2)', exact: true }).click();
  const connectivityGroup = page.getByRole('region', { name: 'Connectivity', exact: true });
  const configGroup = page.getByRole('region', { name: 'Config Refresh', exact: true });
  await expect(connectivityGroup.locator('summary')).toContainText('Allow Bluetooth');
  await expect(configGroup.locator('summary')).toContainText('Config Refresh');
  await expect(connectivityGroup.locator('details')).toHaveCount(1);
  await expect(configGroup.locator('details')).toHaveCount(1);
  const provider = configGroup.locator('details');
  await provider.locator('summary').click();
  await expect(page.getByRole('textbox', { name: 'Refresh cadence', exact: true })).toHaveValue('120');
  const configOptions = provider.getByRole('group', { name: 'Options for Config refresh', exact: true });
  const enabled = configOptions.getByRole('button', { name: 'Enabled.', exact: true });
  const disabled = configOptions.getByRole('button', { name: /^Disabled\./ });
  await expect(disabled).toHaveAttribute('aria-pressed', 'true');
  await enabled.click();
  await provider.getByRole('button', { name: 'Cancel', exact: true }).click();
  await provider.locator('summary').click();
  await expect(disabled).toHaveAttribute('aria-pressed', 'true');
  await enabled.click();
  await provider.getByRole('button', { name: 'Confirm changes', exact: true }).click();
  await provider.locator('summary').click();
  await expect(enabled).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'Refresh cadence', exact: true })).toHaveValue('120');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('tab', { name: 'Selected Settings (2)', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('policy packs are accessible from mobile navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('link', { name: 'Policy Packs' }).click();
  await expect(page.getByRole('heading', { name: 'Policy packs', exact: true })).toBeVisible();
});

test('browse the selected pack version and its nested settings', async ({ page }) => {
  await page.goto('/policy-packs/');
  const card = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Windows', exact: true }) });
  const versions = card.getByRole('combobox', { name: 'Windows version' });
  const older = await versions.locator('option').nth(1).getAttribute('value');
  expect(older).toBeTruthy();
  await versions.selectOption(older!);
  await card.getByRole('link', { name: 'Windows', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/policy-packs/${older}/$`));
  await expect(page.getByRole('combobox', { name: 'Version' })).toHaveValue(older!);

  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Local Security' }) });
  await policy.locator('summary').click();
  await expect(policy.getByText('Configure SMB v1 client driver', { exact: true })).toBeVisible();
  await expect(policy.getByText('Configure MrxSmb10 driver', { exact: true })).toBeVisible();
  await expect(policy.getByText('Disable driver (recommended)', { exact: true })).toBeVisible();

  const latest = await page.getByRole('combobox', { name: 'Version' }).locator('option').first().getAttribute('value');
  await page.getByRole('combobox', { name: 'Version' }).selectOption(latest!);
  await expect(page).toHaveURL(new RegExp(`/policy-packs/${latest}/$`));
  await expect(page.getByRole('link', { name: 'Download' })).toHaveAttribute('href', new RegExp(`${latest}\\.zip$`));
});

test('detail pages show incomplete pack exceptions', async ({ page }) => {
  await page.goto('/policy-packs/');
  await page.getByRole('link', { name: 'HoloLens 2 · Advanced' }).click();
  await expect(page.getByRole('heading', { name: 'Advanced Security Baseline for HoloLens 2' })).toBeVisible();
  await expect(page.getByText('1 exception — pack incomplete')).toBeVisible();
  await expect(page.getByText(/allowidlereturnwithoutpassword/i)).toBeVisible();
});

test('device-targeted mixed-scope settings are explained in the policy', async ({ page }) => {
  await page.goto('/policy-packs/security-baseline-for-windows-10-and-later-26h2/');
  await expect(page.locator('summary').filter({ hasText: 'D+U' })).toHaveCount(0);
  const policy = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'MS - Win - D - Experience and Privacy - 26H2' }) });
  await policy.locator('summary').click();
  await expect(policy.getByText(/device targeting applies them to all users on targeted devices/i)).toBeVisible();
});

test('version text fits at narrow widths and enlarged text sizes', async ({ page }) => {
  for (const url of ['/policy-packs/', '/policy-packs/security-baseline-for-windows-10-and-later-26h2/']) {
    for (const { width, fontSize } of [{ width: 320, fontSize: 16 }, { width: 1028, fontSize: 16 }, { width: 320, fontSize: 32 }, { width: 768, fontSize: 32 }]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      await page.addStyleTag({ content: `html { font-size: ${fontSize}px }` });
      const result = await page.evaluate(() => {
        const selects = [...document.querySelectorAll<HTMLSelectElement>('main select')];
        const clipped = selects.filter((select) => {
          const style = getComputedStyle(select);
          const context = document.createElement('canvas').getContext('2d')!;
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const longest = Math.max(...[...select.options].map((option) => context.measureText(option.textContent ?? '').width));
          return select.getBoundingClientRect().width < longest + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2;
        });
        return { count: selects.length, clipped: clipped.length, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      expect(result.count).toBeGreaterThan(0);
      expect(result.clipped, `${url} at ${width}px, ${fontSize}px text`).toBe(0);
      expect(result.overflow, `${url} at ${width}px, ${fontSize}px text`).toBe(false);
    }
  }
});

test('policy pack controls align across each row of cards', async ({ page }) => {
  for (const width of [320, 768, 1028, 1469]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/policy-packs/');
    const cards = await page.locator('article').evaluateAll((elements) => elements.map((card) => {
      const select = card.querySelector('select')!.getBoundingClientRect();
      const button = card.querySelector('a[download]')!.getBoundingClientRect();
      return {
        row: Math.round(card.getBoundingClientRect().top),
        bottom: Math.round(button.bottom),
        sideBySide: Math.abs(select.top - button.top) < 1,
      };
    }));
    for (const row of new Set(cards.map((card) => card.row))) {
      const inRow = cards.filter((card) => card.row === row);
      expect(new Set(inRow.map((card) => card.bottom)).size).toBe(1);
      expect(new Set(inRow.map((card) => card.sideBySide)).size).toBe(1);
    }
  }
});

test('policy scopes line up when policy names wrap', async ({ page }) => {
  for (const width of [320, 768, 1028]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/policy-packs/security-baseline-for-windows-10-and-later-26h2/');
    const positions = await page.locator('main details summary .grid > span:first-child')
      .evaluateAll((scopes) => scopes.map((scope) => Math.round(scope.getBoundingClientRect().left)));
    expect(positions.length).toBeGreaterThan(1);
    expect(new Set(positions).size).toBe(1);
  }
});

test('community editor keeps Windows Update values when the builder is left without Done', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('WUfB Ring 2');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Windows Update', exact: true }).click();
  const expand = (name: RegExp) => page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Expand setting', exact: true }).click();
  await expand(/quality updates deferral period in days/i);
  await page.getByLabel('Quality updates deferral period in days').fill('5');
  // A value that is not valid yet must not stop the valid ones from being kept.
  await expand(/feature updates deferral period in days/i);
  await page.getByLabel('Feature updates deferral period in days').fill('9999');
  await page.getByRole('button', { name: 'Back: Basics', exact: true }).click();
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Windows Update', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expand(/quality updates deferral period in days/i);
  await expect(page.getByLabel('Quality updates deferral period in days')).toHaveValue('5');
});

test('community policy builder keeps a typed value when a sibling setting is added', async ({ page }) => {
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('button', { name: '2. Policies', exact: true }).click();
  await page.getByRole('button', { name: '+ New policy', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Config Refresh policy');
  await page.getByRole('button', { name: 'Next: Configuration settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Settings Catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('Config Refresh');
  const row = (name: string) => page.locator('[role="row"]').filter({ has: page.getByText(name, { exact: true }) });
  const cadence = row('Refresh cadence');
  const cadenceInput = cadence.locator('..').getByRole('textbox', { name: 'Refresh cadence', exact: true });
  await cadence.getByRole('button', { name: 'Expand setting', exact: true }).click();
  await cadenceInput.fill('120');
  await row('Config refresh').getByRole('button', { name: 'Expand setting', exact: true }).click();
  await row('Config refresh').getByRole('button', { name: 'Add Config refresh', exact: true }).click();
  await expect(row('Config refresh').getByRole('button', { name: 'Edit Config refresh', exact: true })).toBeVisible();
  await cadence.getByRole('button', { name: 'Add Refresh cadence', exact: true }).click();
  await expect(cadence.getByRole('button', { name: 'Edit Refresh cadence', exact: true })).toBeVisible();
  await expect(cadenceInput).toHaveValue('120');
});

test('blocked comparisons retain totals and rows, clear downloads and recover on reselection', async ({ page }) => {
  await page.goto('/policy-packs/combine/');
  await page.getByRole('checkbox', { name: 'Select Advanced Security Baseline for HoloLens 2', exact: true }).check();
  await page.getByRole('combobox', { name: /^Advanced Security Baseline for HoloLens 2 version/ })
    .selectOption('advanced-security-baseline-for-hololens-2-1');
  const compare = page.getByRole('button', { name: 'Compare selected packs' });
  const build = page.getByRole('button', { name: 'Build combined pack' });
  const download = page.getByRole('link', { name: 'Download combined ZIP' });
  await compare.click();
  await build.click();
  await expect(download).toBeVisible();
  await page.getByRole('tab', { name: /community/i }).click();
  await page.getByRole('checkbox', { name: /^Select Blueprint for Secure Cloud/ }).check();
  await page.getByRole('combobox', { name: /^Blueprint for Secure Cloud/ })
    .selectOption('community--blueprint-for-secure-cloud--1.0');
  await compare.click();
  await expect(page.locator('main').getByRole('alert')).toContainText(/cannot be combined[\s\S]*"ASD Windows Hardening Guidelines"/);
  await expect(page.getByLabel('Policy name prefix (optional)')).toHaveCount(0);
  await expect(page.getByText('Setting conflicts (3)', { exact: true })).toBeVisible();
  await expect(page.getByText('Unique settings (783)', { exact: true })).toBeVisible();
  await expect(page.locator('th[title="device_vendor_msft_policy_config_browser_allowdonottrack"]')).toBeVisible();
  await page.getByText('Overlaps with matching values (11)', { exact: true }).click();
  await expect(page.locator('th[title="device_vendor_msft_policy_config_browser_allowpasswordmanager"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use this value' })).toHaveCount(0);
  await expect(build).toBeDisabled();
  await expect(download).toHaveCount(0);
  await expect(page.getByLabel('Export finalized policies')).toHaveCount(0);
  await page.getByRole('checkbox', { name: /^Select Blueprint for Secure Cloud/ }).uncheck();
  await compare.click();
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
  await build.click();
  await expect(download).toBeVisible();

  const invalid = JSON.stringify({ name: 'Invalid', settings: [{ settingInstance: {} }] });
  await page.route('**/policy-pack-downloads/*.zip', route =>
    route.fulfill({ body: Buffer.from(zipSync({ 'policy.json': Buffer.from(invalid) })) }));
  await page.getByRole('button', { name: 'Compare again' }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Setting definition ID is missing');
  await expect(download).toHaveCount(0);
  await expect(page.getByText(/^Unique settings \(/)).toHaveCount(0);
  await expect(page.getByLabel('Export finalized policies')).toHaveCount(0);
});

test('blocked comparisons show each parent path even with no setting conflicts', async ({ page }) => {
  await page.route('**/policy-pack-downloads/*.zip', (route) => {
    const name = route.request().url().includes('community--') ? 'community_parent' : 'baseline_parent';
    const settingInstance = {
      '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance',
      settingDefinitionId: name,
      groupSettingValue: { children: [{
        '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance',
        settingDefinitionId: 'shared_child',
        simpleSettingValue: { value: 'same' },
      }] },
    };
    const policy = JSON.stringify({ name, settings: [{ settingInstance }] });
    return route.fulfill({ body: Buffer.from(zipSync({ 'policy.json': Buffer.from(policy) })) });
  });
  await page.goto('/policy-packs/combine/');
  await page.getByRole('checkbox', { name: /^Select Advanced Security Baseline for HoloLens 2/ }).check();
  await page.getByRole('tab', { name: /community/i }).click();
  await page.getByRole('checkbox', { name: /^Select Blueprint for Secure Cloud/ }).check();
  await page.getByRole('button', { name: 'Compare selected packs' }).click();
  await expect(page.getByRole('heading', { name: 'No setting conflicts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build combined pack' })).toBeDisabled();
  await page.getByText('Overlaps with matching values (1)', { exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: 'shared_child' });
  await expect(row.getByRole('cell')).toHaveText(['baseline_parentsame', 'community_parentsame', 'Merge blocked']);
});

test('an expired session shows the sign-in button again after a failed submit', async ({ page }) => {
  const headers = { 'access-control-allow-origin': '*' };
  await page.route('**/me', (route) => route.fulfill({ headers, json: { login: 'octocat', id: 1 } }));
  await page.route('**/submit', (route) => route.fulfill({ status: 401, headers, json: { error: 'Sign in again.' } }));
  await page.addInitScript(() => {
    sessionStorage.setItem('community-pack-session', 'expired');
    localStorage.setItem('community-pack-draft:new', JSON.stringify({
      kind: 'community-pack-draft', schema: 1, mode: 'new',
      manifest: { id: 'session-test', version: '1.0', title: 'Session test', description: 'A pack used by the browser tests.', justification: 'This pack only exists so the browser tests can check what happens when a session has expired.' },
      policies: [{ key: 'a', name: 'Delivery', description: '', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: {
        '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: 'device_vendor_msft_policy_config_deliveryoptimization_domaxcacheage',
        simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue', value: 5 },
      } }] }],
    }));
  });
  await page.goto('/policy-packs/community/editor/');
  await page.getByRole('checkbox', { name: /GPL-3\.0-only/ }).check();
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  await expect(page.getByRole('heading', { name: 'Submit for review' })).toBeVisible();
  test.skip(await page.getByText('Online submission is not configured').isVisible(), 'built without NEXT_PUBLIC_COMMUNITY_API');
  await page.getByRole('button', { name: 'Submit pull request' }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Sign in again.');
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
});
