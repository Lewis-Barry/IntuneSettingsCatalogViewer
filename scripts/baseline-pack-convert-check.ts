import assert from 'node:assert/strict';
import { convertTemplate, endpointSetting } from './baseline-pack-convert';
import { checkScope, prepareCatalogInstance } from './generate-baseline-packs';

const prefix = '#microsoft.graph.deviceManagementConfiguration';
const child = {
  '@odata.type': `${prefix}SimpleSettingInstanceTemplate`,
  settingDefinitionId: 'integer',
  simpleSettingValueTemplate: {
    '@odata.type': `${prefix}IntegerSettingValueTemplate`,
    defaultValue: { constantValue: 42 },
  },
};
const choice = {
  '@odata.type': `${prefix}ChoiceSettingInstanceTemplate`,
  settingDefinitionId: 'choice',
  choiceSettingValueTemplate: { defaultValue: { settingDefinitionOptionId: 'choice_1', children: [child] } },
};
const group = {
  '@odata.type': `${prefix}GroupSettingCollectionInstanceTemplate`,
  settingDefinitionId: 'group',
  groupSettingCollectionValueTemplate: [{ children: [choice] }, { children: [child] }],
};
const converted = convertTemplate(group);
const members = converted.groupSettingCollectionValue as Array<{ children: Array<Record<string, unknown>> }>;
assert.equal(members.length, 2);
assert.equal(((members[0].children[0].choiceSettingValue as { children: Array<{ simpleSettingValue: { value: number } }> }).children[0].simpleSettingValue.value), 42);
const flat = convertTemplate({ ...choice, choiceSettingValueTemplate: { defaultValue: { settingDefinitionOptionId: 'choice_1', children: [] } } });
const endpoint = endpointSetting(flat, {
  ...choice, settingInstanceTemplateId: 'instance', choiceSettingValueTemplate: { settingValueTemplateId: 'value' },
});
assert.equal(endpointSetting(converted, { ...group, settingInstanceTemplateId: 'group', allowUnmanagedValues: false }), null);
assert.ok(endpointSetting(converted, { ...group, settingInstanceTemplateId: 'group', allowUnmanagedValues: true }));
assert.deepEqual(endpoint?.settingInstanceTemplateReference, { settingInstanceTemplateId: 'instance' });
assert.deepEqual((endpoint?.choiceSettingValue as Record<string, unknown>).settingValueTemplateReference, {
  settingValueTemplateId: 'value', useTemplateDefault: false,
});
assert.throws(() => convertTemplate({ ...child, simpleSettingValueTemplate: {} }), /missing|invalid/i);
const definitions = new Map([
  ['group', { id: 'group', baseUri: './Device/Vendor/MSFT' }],
  ['choice', { id: 'choice', baseUri: './Device/Vendor/MSFT' }],
  ['integer', { id: 'integer', baseUri: './User/Vendor/MSFT' }],
]);
assert.throws(() => checkScope(converted, 'D', definitions), /Mixed user\/device/);
definitions.get('integer')!.baseUri = './Device/Vendor/MSFT';
checkScope(converted, 'D', definitions);

const spotlightId = 'user_vendor_msft_policy_config_experience_allowwindowsspotlight';
const consumerId = 'device_vendor_msft_policy_config_experience_allowwindowsconsumerfeatures';
const mixed = {
  settingDefinitionId: spotlightId,
  choiceSettingValue: { children: [
    { settingDefinitionId: 'user_child' },
    { settingDefinitionId: consumerId },
  ] },
};
const mixedDefinitions = new Map([
  [spotlightId, { id: spotlightId, baseUri: './User/Vendor/MSFT' }],
  ['user_child', { id: 'user_child', baseUri: './User/Vendor/MSFT' }],
  [consumerId, { id: consumerId, baseUri: './Device/Vendor/MSFT' }],
]);
checkScope(mixed, 'D', mixedDefinitions);
assert.throws(() => checkScope(mixed, 'U', mixedDefinitions), /Mixed user\/device/);
assert.throws(() => checkScope({ ...mixed, settingDefinitionId: 'user_child' }, 'D', mixedDefinitions), /Mixed user\/device/);
assert.throws(() => checkScope({ ...mixed, choiceSettingValue: { children: [{ settingDefinitionId: 'user_child' }] } }, 'D', mixedDefinitions), /Invalid mixed-scope/);

const passwordId = 'device_vendor_msft_policy_config_devicelock_devicepasswordenabled';
const idleId = 'device_vendor_msft_policy_config_devicelock_allowidlereturnwithoutpassword';
const password = {
  ...choice,
  settingDefinitionId: passwordId,
  choiceSettingValueTemplate: { defaultValue: { settingDefinitionOptionId: `${passwordId}_0`, children: [
    { ...choice, settingDefinitionId: idleId, choiceSettingValueTemplate: { defaultValue: { settingDefinitionOptionId: `${idleId}_0`, children: [] } } },
    child,
  ] } },
};
const partial = prepareCatalogInstance(password, 'Advanced Security Baseline for HoloLens 2', definitions);
assert.equal(partial.omittedChild, idleId);
assert.deepEqual((partial.instance.choiceSettingValue as { children: Array<{ settingDefinitionId: string }> }).children.map((x) => x.settingDefinitionId), ['integer']);
assert.equal((password.choiceSettingValueTemplate.defaultValue.children).length, 2);
assert.equal(prepareCatalogInstance(password, 'Security Baseline for Windows 10 and later', definitions).omittedChild, undefined);
definitions.set(idleId, { id: idleId, baseUri: './Device/Vendor/MSFT' });
assert.equal(prepareCatalogInstance(password, 'Standard Security Baseline for HoloLens 2', definitions).omittedChild, undefined);
console.log('Baseline pack conversion checks passed.');
