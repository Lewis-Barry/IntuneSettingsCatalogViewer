import assert from 'node:assert/strict';
import { collectPackSources } from './capture-baseline-pack-sources';

async function main() {
  const setting = {
    settingInstanceTemplate: {
      '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstanceTemplate',
      settingDefinitionId: 'device_example',
      simpleSettingValueTemplate: { defaultValue: { constantValue: 42 } },
    },
  };
  const templates = [
    { id: 'baseline_1', templateFamily: 'baseline', settingTemplateCount: 1 },
    { id: 'endpoint_1', templateFamily: 'endpointSecurityAntivirus', settingTemplateCount: 1 },
    { id: 'other_1', templateFamily: 'other', settingTemplateCount: 1 },
  ];
  const calls: string[] = [];
  const result = await collectPackSources(async (url) => {
    calls.push(url);
    return url.includes('/settingTemplates?') ? [setting] : templates;
  });
  assert.equal(result.templates.length, 2);
  assert.deepEqual(result.templates[0], { template: templates[0], settingTemplates: [setting] });
  assert.equal(calls.length, 3);
  await assert.rejects(() => collectPackSources(async () => [templates[0]]), /no Endpoint Security/);
  await assert.rejects(() => collectPackSources(async (url) =>
    url.includes('/settingTemplates?') ? [] : templates
  ), /returned 0 of 1 settings/);
  console.log('Baseline pack source capture checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
