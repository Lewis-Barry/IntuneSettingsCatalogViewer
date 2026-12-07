import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';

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

test('community pack drafts require explicit license acceptance', async ({ page }) => {
  await page.goto('/policy-packs/community/');
  await page.getByRole('link', { name: 'Add community baseline' }).first().click();
  await expect(page.getByRole('heading', { name: 'Build a community policy pack' })).toBeVisible();
  const license = page.getByRole('checkbox', { name: /GPL-3\.0-only/ });
  await expect(license).not.toBeChecked();
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  await expect(page.getByText(/licenseAccepted: Agree to the GPL-3\.0-only license/)).toBeVisible();
  await page.getByRole('button', { name: '1. Details' }).click();
  await license.check();
  await page.getByRole('button', { name: '3. Review and submit' }).click();
  await expect(page.getByText(/licenseAccepted: Agree to the GPL-3\.0-only license/)).toHaveCount(0);
});

test('policy packs are accessible from mobile navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('link', { name: 'Policy Packs' }).click();
  await expect(page.getByRole('heading', { name: 'Policy Packs', exact: true })).toBeVisible();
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
