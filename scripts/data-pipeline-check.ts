// Self-check for the data-pipeline scripts (generate-changelog, fetch-oib-data, fetch-settings).
// Run: npm run check-data-pipeline

import assert from 'node:assert/strict';
import type { ChangelogEntry, SettingDefinition } from '../src/lib/types';
import { diffFields, hashSetting, isEmptyEntry, mergeSameDayEntry } from './generate-changelog';
import { fetchPlatformPolicies, fetchRawJson, parseLoose } from './fetch-oib-data';
import { assertCatalogsComplete, assertNotMassRemoval } from './fetch-settings';

// ── generate-changelog: valueDefinition diffing & same-day merge ──
const baseSetting = {
  id: 's1',
  name: 's1',
  displayName: 'Setting 1',
  description: 'Old description',
  categoryId: 'c1',
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition',
  valueDefinition: { minimumValue: 1, maximumValue: 10 },
} as SettingDefinition;

const tightenedSetting: SettingDefinition = {
  ...baseSetting,
  valueDefinition: { minimumValue: 1, maximumValue: 20 },
};

assert.notEqual(hashSetting(baseSetting), hashSetting(tightenedSetting), 'valueDefinition change changes hash');
const valueDiffs = diffFields(baseSetting, tightenedSetting);
assert.equal(valueDiffs.length, 1, 'valueDefinition change produces a field diff');
assert.equal(valueDiffs[0].field, 'valueDefinition');

const run1: ChangelogEntry = {
  date: '2026-12-11',
  added: [],
  removed: [],
  changed: [{
    id: 's1',
    displayName: 'Setting 1',
    categoryId: 'c1',
    fields: [
      { field: 'description', oldValue: '"Old"', newValue: '"Mid"' },
      { field: 'helpText', oldValue: '"A"', newValue: '"B"' },
    ],
  }],
};
const run2: ChangelogEntry = {
  date: '2026-12-11',
  added: [],
  removed: [],
  changed: [{
    id: 's1',
    displayName: 'Setting 1',
    categoryId: 'c1',
    fields: [
      { field: 'description', oldValue: '"Mid"', newValue: '"New"' },
      { field: 'applicability', oldValue: '{}', newValue: '{"platform":"windows10"}' },
      { field: 'helpText', oldValue: '"B"', newValue: '"A"' },
    ],
  }],
};
const merged = mergeSameDayEntry(run1, run2);
assert.equal(merged.changed.length, 1);
assert.deepEqual(merged.changed[0].fields, [
  { field: 'description', oldValue: '"Old"', newValue: '"New"' },
  { field: 'applicability', oldValue: '{}', newValue: '{"platform":"windows10"}' },
]);

// ── generate-changelog: option edits name what changed ──
const option = (value: string, displayName: string, description: string | null = null) => ({ itemId: `s1_${value}`, name: displayName, displayName, description });
const withOptions = (...options: ReturnType<typeof option>[]) => ({ ...baseSetting, options }) as unknown as SettingDefinition;
const optionDiff = (before: SettingDefinition, after: SettingDefinition) => diffFields(before, after).map((f) => [f.field, JSON.parse(f.oldValue), JSON.parse(f.newValue)]);
const twoOptions = withOptions(option('0', 'Off'), option('1', 'On', 'Turns it on'));
const reworded = withOptions(option('0', 'Off'), option('1', 'On', 'Turns it on for everyone'));
assert.deepEqual(optionDiff(twoOptions, reworded), [['options', { '1 description': 'Turns it on' }, { '1 description': 'Turns it on for everyone' }]], 'same option count still shows the edit');
const extraOption = withOptions(option('0', 'Off'), option('1', 'On', 'Turns it on for everyone'), option('2', 'Audit'));
assert.deepEqual(optionDiff(reworded, extraOption), [['options', { 2: null }, { 2: 'Audit' }]], 'an added option is named');
assert.deepEqual(diffFields(twoOptions, withOptions(option('1', 'On', 'Turns it on'), option('0', 'Off'))), [], 'reordered options are not a change');

// ── generate-changelog: two runs on one day ──
const dayEntry = (change: Partial<ChangelogEntry>): ChangelogEntry => ({ date: '2026-12-11', added: [], removed: [], changed: [], ...change });
const ref = { id: 's1', displayName: 'Setting 1', categoryId: 'c1' };
const optionRun = (before: SettingDefinition, after: SettingDefinition) => dayEntry({ changed: [{ ...ref, fields: diffFields(before, after) }] });
const optionDay = mergeSameDayEntry(optionRun(twoOptions, reworded), optionRun(reworded, extraOption));
assert.deepEqual(optionDay.changed[0].fields.map((f) => [JSON.parse(f.oldValue), JSON.parse(f.newValue)]),
  [[{ '1 description': 'Turns it on', 2: null }, { '1 description': 'Turns it on for everyone', 2: 'Audit' }]], 'both option edits of the day are kept');
assert.deepEqual(mergeSameDayEntry(optionRun(twoOptions, reworded), optionRun(reworded, twoOptions)).changed, [], 'an option edit undone the same day is not a change');
const undone = [
  mergeSameDayEntry(dayEntry({ removed: [ref] }), dayEntry({ added: [ref] })),
  mergeSameDayEntry(dayEntry({ added: [ref] }), dayEntry({ removed: [ref] })),
  mergeSameDayEntry(dayEntry({ categoriesRemoved: [ref] }), dayEntry({ categoriesAdded: [ref] })),
];
for (const entry of undone) assert.ok(isEmptyEntry(entry), 'removed and re-added on one day (or the reverse) is not a change');
assert.deepEqual(mergeSameDayEntry(dayEntry({ added: [ref] }), dayEntry({ added: [{ ...ref, id: 's2' }] })).added.map((r) => r.id), ['s1', 's2']);
assert.ok(!isEmptyEntry(dayEntry({ categoriesAdded: [ref] })));

// ── fetch-oib-data: loose encoding repair + URL encoding + strict 404 ──
assert.deepEqual(parseLoose(Buffer.from('{"name":"plain"}', 'utf8')), { name: 'plain' });
assert.deepEqual(parseLoose(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"name":"le"}', 'utf16le')])), { name: 'le' });
const originalJson = '{"name":"double"}';
const utf8Bytes = Buffer.from(originalJson, 'utf8');
let packed = '';
for (let i = 0; i < utf8Bytes.length; i += 2) {
  packed += String.fromCodePoint((utf8Bytes[i] << 8) | (utf8Bytes[i + 1] ?? 0x20));
}
assert.deepEqual(parseLoose(Buffer.from(packed, 'utf8')), { name: 'double' });

async function checkFetchRawJson() {
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('missing.json')) return new Response('Not Found', { status: 404 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    await fetchRawJson('WINDOWS/Policy #1 100%.json', 'windows-v3.8');
    assert.ok(requested[0].endsWith('/windows-v3.8/WINDOWS/Policy%20%231%20100%25.json'), requested[0]);
    await assert.rejects(() => fetchRawJson('WINDOWS/missing.json', 'main'), /Raw fetch 404/);
    assert.deepEqual(await fetchRawJson('WINDOWS/missing.json', 'main', true), {});
    // A missing folder on main would publish every policy as removed; old release tags may lack it.
    globalThis.fetch = async () => new Response('Not Found', { status: 404 });
    await assert.rejects(() => fetchPlatformPolicies('WINDOWS', 'WINDOWS/IntuneManagement/SettingsCatalog', 'main', new Map()), /No WINDOWS policies/);
    assert.deepEqual(await fetchPlatformPolicies('WINDOWS', 'WINDOWS/IntuneManagement/SettingsCatalog', 'windows-v3.0', new Map()), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ── fetch-settings: >10% drop guard ──
assertNotMassRemoval(900, 1000);
assert.throws(() => assertNotMassRemoval(899, 1000), /more than 10% fewer/);

// ── fetch-settings: one empty catalog must not hide inside the combined total ──
const records = (count: number, settingUsage: string) => Array.from({ length: count }, () => ({ settingUsage }));
const full = [...records(1000, 'configuration'), ...records(8, 'configuration,compliance'), ...records(20, 'compliance')];
const fullCategories = [...records(100, 'configuration'), ...records(6, 'compliance')];
assertCatalogsComplete({ settings: full, categories: fullCategories }, { settings: full, categories: fullCategories });
assertCatalogsComplete({ settings: full, categories: fullCategories }, { settings: [], categories: [] });
assertCatalogsComplete({ settings: full, categories: fullCategories.slice(25) }, { settings: full, categories: fullCategories });
assert.throws(() => assertCatalogsComplete({ settings: records(1000, 'configuration'), categories: fullCategories }, { settings: full, categories: fullCategories }), /0 compliance settings/);
assert.throws(() => assertCatalogsComplete({ settings: full, categories: records(6, 'compliance') }, { settings: full, categories: fullCategories }), /0 configuration categories/);
assert.throws(() => assertCatalogsComplete({ settings: full.slice(200), categories: fullCategories }, { settings: full, categories: fullCategories }), /more than 10% fewer/);

checkFetchRawJson().then(() => {
  console.log('Data pipeline checks passed.');
});
