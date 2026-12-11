// Self-check for the data-pipeline scripts (generate-changelog, fetch-oib-data, fetch-settings).
// Run: npm run check-data-pipeline

import assert from 'node:assert/strict';
import type { ChangelogEntry, SettingDefinition } from '../src/lib/types';
import { diffFields, hashSetting, mergeSameDayEntry } from './generate-changelog';
import { fetchRawJson, parseLoose } from './fetch-oib-data';
import { assertNotMassRemoval } from './fetch-settings';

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
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ── fetch-settings: >10% drop guard ──
assertNotMassRemoval(900, 1000);
assert.throws(() => assertNotMassRemoval(899, 1000), /more than 10% fewer/);

checkFetchRawJson().then(() => {
  console.log('Data pipeline checks passed.');
});
