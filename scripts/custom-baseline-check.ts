import assert from 'assert';
import { buildChildren } from '../src/lib/custom-baseline-settings';
import { ConfigurationPolicySchema, type SettingInstance } from '../src/lib/export-schemas';
import type { BaselineSetting } from '../src/lib/baseline-types';
import type { SettingDefinition } from '../src/lib/types';

const parentId = 'baseline_parent';
const childId = 'baseline_parent_child';
const templateId = '550e8400-e29b-41d4-a716-446655440000_1';

const instances: SettingInstance[] = [{
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance',
  settingDefinitionId: parentId,
  choiceSettingValue: {
    value: `${parentId}_enabled`,
    children: [{
      '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance',
      settingDefinitionId: childId,
      simpleSettingValue: {
        '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue',
        value: 'on',
      },
    }],
  },
}];

const policy = {
  '@odata.context': 'https://graph.microsoft.com/beta/$metadata#deviceManagement/configurationPolicies/$entity',
  id: '550e8400-e29b-41d4-a716-446655440001',
  name: 'Test baseline policy',
  lastModifiedDateTime: '2025-01-02T03:04:05Z',
  templateReference: {
    templateId,
    templateFamily: 'baseline',
    templateDisplayName: 'Test baseline',
    templateDisplayVersion: 'Version 1',
  },
  settings: instances.map((settingInstance) => ({ settingInstance })),
};

assert.ok(ConfigurationPolicySchema.safeParse(policy).success, 'valid baseline policy should parse');
assert.equal(
  ConfigurationPolicySchema.safeParse({ ...policy, settings: [{ settingInstance: {} }] }).success,
  false,
  'malformed setting instances should be rejected',
);

const parentDefinition: SettingDefinition = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition',
  id: parentId,
  name: parentId,
  displayName: 'Friendly parent',
  categoryId: 'test',
  options: [{ itemId: `${parentId}_enabled`, displayName: 'Enabled' }],
};
const childDefinition: SettingDefinition = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition',
  id: childId,
  name: childId,
  displayName: 'Friendly child',
  categoryId: 'test',
};
const parentBaseline: BaselineSetting = {
  settingDefinitionId: parentId,
  displayName: 'Template parent',
  category: 'Security',
};
const result = buildChildren({
  baselines: new Map([
    [parentId, parentDefinition],
    [childId, childDefinition],
  ]),
  settings: new Map([[parentId, parentBaseline]]),
}, instances).children;

assert.ok(result, 'nested settings should be created');
assert.equal(result[0].displayName, 'Friendly parent');
assert.equal(result[0].value, 'Enabled');
assert.equal(result[0].category, 'Security');
assert.equal(result[0].children?.[0].displayName, 'Friendly child');
assert.equal(result[0].children?.[0].value, 'on');

console.log('✓ custom baseline self-check passed');
