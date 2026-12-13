import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildCapturedBaselines, collectPackSources } from './capture-baseline-pack-sources';

async function main() {
  const setting = {
    settingInstanceTemplate: {
      '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstanceTemplate',
      settingDefinitionId: 'device_example',
      simpleSettingValueTemplate: { defaultValue: { constantValue: 42 } },
    },
  };
  const baseline = {
    baseId: 'baseline', templateFamily: 'baseline', settingTemplateCount: 1,
    displayName: 'Windows', lifecycleState: 'active', platforms: 'windows10', technologies: 'mdm',
  };
  const templates = [
    { ...baseline, id: 'baseline_3', displayVersion: 'November 2021' },
    { ...baseline, id: 'baseline_1', displayVersion: 'Version 23H2' },
    { ...baseline, id: 'stig_1', technologies: 'extensibility' },
    { id: 'endpoint_1', templateFamily: 'endpointSecurityAntivirus', settingTemplateCount: 1 },
    { id: 'other_1', templateFamily: 'other', settingTemplateCount: 1 },
  ];
  const calls: string[] = [];
  const result = await collectPackSources(async (url) => {
    calls.push(url);
    if (!url.includes('/settingTemplates?')) return templates;
    if (url.includes('baseline_3')) return [{ settingInstanceTemplate: {
      ...setting.settingInstanceTemplate, simpleSettingValueTemplate: { defaultValue: { constantValue: 12 } },
    } }];
    return [setting];
  });
  assert.equal(result.templates.length, 4);
  assert.deepEqual(result.templates[1], { template: templates[1], settingTemplates: [setting] });
  assert.equal(calls.length, 5);
  assert.ok(calls.some((url) => url.includes('endpoint_1') && url.includes('$expand=settingDefinitions')));
  await assert.rejects(() => collectPackSources(async () => [templates[0]]), /no Endpoint Security/);
  await assert.rejects(() => collectPackSources(async (url) =>
    url.includes('/settingTemplates?') ? [] : templates
  ), /returned 0 of 1 settings/);

  const root = fs.mkdtempSync(path.join(process.cwd(), '.baseline-source-check-'));
  try {
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'data/settings.json'), JSON.stringify([
      { id: 'device_example', displayName: 'Example', categoryId: 'c' },
    ]));
    fs.writeFileSync(path.join(root, 'data/categories.json'), JSON.stringify([{ id: 'c', displayName: 'Test' }]));
    const out = path.join(root, 'public/baselines');
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(out, file), 'utf8'));
    await assert.rejects(buildCapturedBaselines(result.templates.slice(2), root), /No supported baseline templates/);
    await assert.rejects(buildCapturedBaselines([result.templates[0], result.templates[0]], root), /Duplicate/);
    await buildCapturedBaselines(result.templates, root);
    assert.deepEqual(fs.readdirSync(out).sort(), ['baseline_1.json', 'baseline_3.json', 'index.json']);
    const index = read('index.json');
    assert.equal(index.families.length, 1);
    assert.deepEqual(index.families[0].versions, [
      { id: 'baseline_1', displayVersion: 'Version 23H2', lifecycleState: 'active', settingCount: 1 },
      { id: 'baseline_3', displayVersion: 'November 2021', lifecycleState: 'active', settingCount: 1 },
    ]);
    assert.deepEqual(read('baseline_1.json').settings, [
      { settingDefinitionId: 'device_example', displayName: 'Example', category: 'Test', value: '42' },
    ]);
    assert.equal(read('baseline_3.json').settings[0].value, '12');
    await buildCapturedBaselines(result.templates, root);
    assert.deepEqual(read('index.json'), index, 'unchanged snapshots keep their timestamp');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log('Baseline pack source capture checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
