import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { endpointSnapshot } from '../scripts/generate-endpoint-templates';
import { createPolicy } from './tools/create-policy';
import type { SettingDefinition } from '../src/lib/types';

const templates = endpointSnapshot(JSON.parse(readFileSync('data/endpoint-security-templates.json', 'utf8'))).templates;
const definitions = JSON.parse(readFileSync('data/settings.json', 'utf8')) as SettingDefinition[];
const byId = new Map(definitions.map((definition) => [definition.id, definition]));
const bitlocker = 'device_vendor_msft_bitlocker_requiredeviceencryption';
const firewall = 'vendor_msft_firewall_mdmstore_global_crlcheck';
const refresh = 'device_vendor_msft_dmclient_provider_{providerid}_configrefresh_enabled';
const selection = (id: string, value: string) => ({ id, value });
const input = { name: 'Test policy', platform: 'windows10' as const };
const bitlockerSetting = selection(bitlocker, `${bitlocker}_1`);
const firewallSetting = selection(firewall, `${firewall}_0`);
const refreshSetting = selection(refresh, `${refresh}_true`);

const result = createPolicy({ ...input, settings: [bitlockerSetting] }, byId, templates).policy;
const template = templates.find(({ template }) => template.displayName === 'BitLocker' && template.platforms === 'windows10')!;
assert.equal(result.templateReference?.templateId, template.template.id);
const target = template.settingTemplates.find(({ settingInstanceTemplate }) => settingInstanceTemplate.settingDefinitionId === bitlocker)!;
const instance = result.settings[0].settingInstance;
assert.equal(instance.settingInstanceTemplateReference?.settingInstanceTemplateId, target.settingInstanceTemplate.settingInstanceTemplateId);
assert.ok(instance['@odata.type'].endsWith('ChoiceSettingInstance'));
if (!('choiceSettingValue' in instance)) throw new Error('Expected choice setting.');
assert.ok(instance.choiceSettingValue.settingValueTemplateReference?.settingValueTemplateId);
assert.equal(instance.choiceSettingValue.value, bitlockerSetting.value);

assert.equal(createPolicy({ ...input, settings: [refreshSetting] }, byId, templates).policy.templateReference, undefined);
assert.throws(() => createPolicy({ ...input, settings: [bitlockerSetting, refreshSetting] }, byId, templates), /separate policies/);
assert.throws(() => createPolicy({ ...input, settings: [bitlockerSetting, firewallSetting] }, byId, templates), /separate Endpoint Security templates/);
const unsupported = structuredClone(templates);
const altered = unsupported.find(({ template: candidate }) => candidate.id === template.template.id)!;
const alteredTarget = altered.settingTemplates.find(({ settingInstanceTemplate }) => settingInstanceTemplate.settingDefinitionId === bitlocker)!;
alteredTarget.settingDefinitions.find((definition) => definition.id === bitlocker)!.options = [];
assert.throws(() => createPolicy({ ...input, settings: [bitlockerSetting] }, byId, unsupported), /no available template safely supports/);

const mixedKinds = new Map(byId);
mixedKinds.set(bitlocker, { ...byId.get(bitlocker)!, applicability: { ...byId.get(bitlocker)!.applicability, technologies: 'mdm,enrollment' } });
assert.throws(() => createPolicy({ ...input, settings: [bitlockerSetting, refreshSetting] }, mixedKinds, []), /separately/);
assert.throws(() => endpointSnapshot({ templates: [] }), /No active Endpoint Security/);

// Endpoint Security is the default on every platform; Settings Catalog only when asked for.
assert.equal(createPolicy({ ...input, settings: [bitlockerSetting], policyType: 'settingsCatalog' }, byId, templates).policy.templateReference, undefined);
assert.doesNotThrow(() => createPolicy({ ...input, settings: [bitlockerSetting, refreshSetting], policyType: 'settingsCatalog' }, byId, templates));
assert.throws(() => createPolicy({ ...input, settings: [refreshSetting], policyType: 'endpointSecurity' }, byId, templates), /No windows10 Endpoint Security profile/);
const fileVault = 'com.apple.mcx.filevault2_enable';
const macPolicy = createPolicy({ name: 'FileVault', platform: 'macOS', settings: [selection(fileVault, `${fileVault}_0`)] }, byId, templates).policy;
assert.equal(macPolicy.templateReference?.templateDisplayName, 'MacOS Filevault');
// Apple policies carry both Apple technologies, so settings that support only one of them can share a policy.
const macSettings = ['com.apple.managedclient.preferences_runallflashinallowmode', 'contentcaching_allowsharedcaching'];
const macTechnologies = (ids: string[]) => createPolicy({
  name: 'Mac', platform: 'macOS', policyType: 'settingsCatalog',
  settings: ids.map((id) => selection(id, byId.get(id)!.options![0].itemId)),
}, byId, templates).policy.technologies;
assert.equal(macTechnologies(macSettings), 'mdm,appleRemoteManagement');
assert.equal(macTechnologies([macSettings[0]]), 'mdm', 'a technology no setting supports is not claimed');
assert.equal(macTechnologies(['com.apple.managedclient.preferences_disablepersonalsync']), 'mdm,appleRemoteManagement');
const linuxCloud = 'linux_mdatp_managed_cloudservice_enabled';
assert.ok(createPolicy({ name: 'Linux AV', platform: 'linux', settings: [selection(linuxCloud, `${linuxCloud}_true`)] }, byId, templates).policy.templateReference);

// Deprecated settings and options are never generated.
const deprecated = 'device_vendor_msft_policy_config_chromeintunev1~policy~googlechrome~removedpolicies_passwordmanagerallowshowpasswords';
assert.throws(() => createPolicy({ ...input, settings: [selection(deprecated, `${deprecated}_0`)] }, byId, templates), /is deprecated/);
const downloadMode = 'device_vendor_msft_policy_config_deliveryoptimization_dodownloadmode';
assert.throws(() => createPolicy({ ...input, settings: [selection(downloadMode, `${downloadMode}_100`)] }, byId, templates), /Option .* is deprecated/);
assert.doesNotThrow(() => createPolicy({ ...input, settings: [selection(downloadMode, `${downloadMode}_1`)] }, byId, templates));
console.log('Endpoint policy checks passed.');
