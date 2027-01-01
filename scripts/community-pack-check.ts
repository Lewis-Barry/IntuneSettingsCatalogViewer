import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { zipSync } from 'fflate';
import { verifyCommunityArchive } from './verify-community-archive';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SubmissionSchema,
  COMMUNITY_LICENSE,
  buildManifest,
  cleanText,
  communityPolicyFile,
  communityArchiveFiles,
  communitySummaryProblems,
  createInstance,
  createInstanceWithRequiredChild,
  deploymentKind,
  instanceChildren,
  isCompatible,
  isKnownTechnologies,
  isRedirect,
  normalizeInstance,
  parseImportedPolicy,
  policyTechnologies,
  COMMUNITY_PLATFORM_IDS,
  validatePack,
  validatePolicy,
  issueText,
  manifestMarkdown,
  INSTANCE,
  type CommunityPolicy,
  type DefinitionLookup,
  type SubmissionInput,
} from '../src/lib/community-pack';
import { selfCheck as freshnessSelfCheck, writeVersion } from './community-pack-freshness';
import { editorDefinition, isEndpointSecuritySetting, isWrapperGroup, relabelWrapper } from '../src/lib/community-catalog';
import { buildCommunityIndex, loadCommunityPacks, readCommunityVersion } from '../src/lib/community-data';
import { effectiveId, emptyDraft, parseDraft } from '../src/lib/community-draft';
import { loadSettings } from '../src/lib/data';
import type { SettingInstance } from '../src/lib/export-schemas';
import { sanitizeWindowsUpdatePolicy, WINDOWS_UPDATE_POLICY_TYPES } from '../src/lib/windows-update-policy';
import { windowsUpdateSettings } from '../src/lib/windows-update-display';
import { endpointSnapshot } from './generate-endpoint-templates';

const root = path.resolve(__dirname, '..');
const definitions = new Map(loadSettings().map((definition) => [definition.id, definition]));
const lookup: DefinitionLookup = (id) => definitions.get(id);
let checks = 0;
const check = (name: string, run: () => void) => {
  try {
    run();
    checks++;
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
};
const errors = (settings: SettingInstance[], platforms: 'windows10' | 'macOS' = 'windows10') =>
  validatePolicy({ platforms, technologies: platforms === 'windows10' ? 'mdm' : 'mdm,appleRemoteManagement', settings: settings.map((settingInstance) => ({ settingInstance })) }, lookup)
    .filter((issue) => issue.level === 'error').map((issue) => issue.message);

const INTEGER_ID = 'device_vendor_msft_policy_config_deliveryoptimization_domindisksizeallowedtopeer';
const CHILD_ID = 'vendor_msft_firewall_mdmstore_firewallrules_{firewallrulename}_protocol';
const MAC_ID = 'com.apple.dock_com.apple.dock';
const integer = (value: number | string, type = 'Integer'): SettingInstance => ({
  '@odata.type': INSTANCE.simple,
  settingDefinitionId: INTEGER_ID,
  simpleSettingValue: { '@odata.type': `#microsoft.graph.deviceManagementConfiguration${type}SettingValue`, value },
} as SettingInstance);

const submission = (overrides: Partial<SubmissionInput['manifest']> = {}, rest: Partial<SubmissionInput> = {}): SubmissionInput => ({
  mode: 'new',
  licenseAccepted: true,
  justification: 'Cyber Essentials is a UK government scheme that many organisations must certify against every year, and Microsoft does not ship a matching baseline.',
  manifest: {
    id: 'cyber-essentials',
    version: '2025.1',
    title: 'Cyber Essentials',
    edition: 'Montpellier',
    description: 'Windows settings that map to the Cyber Essentials secure configuration controls.',
    references: ['https://www.ncsc.gov.uk/cyberessentials/overview'],
    ...overrides,
  },
  policies: [{ name: 'CE - Delivery Optimization', description: '', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: integer(5) }] }],
  ...rest,
});

// ─── Schema ─────────────────────────────────────────────────────────────────

check('endpoint security includes every captured profile and its catalog children, not unrelated MDM settings', () => {
  const templates = endpointSnapshot(JSON.parse(fs.readFileSync(path.join(root, 'data', 'endpoint-security-templates.json'), 'utf8'))).templates;
  const profileIds = templates.flatMap(({ settingTemplates }) => settingTemplates.flatMap(({ settingDefinitions }) => settingDefinitions.map(({ id }) => id)));
  const endpointRootIds = new Set(profileIds.map((id) => lookup(id)?.rootDefinitionId || id));
  for (const id of profileIds) {
    assert.equal(isEndpointSecuritySetting(definitions.get(id)!, endpointRootIds), true, id);
  }
  const wrapper = 'com.apple.mcx.filevault2_com.apple.mcx.filevault2';
  assert.equal(isEndpointSecuritySetting({ id: 'new-filevault-child', rootDefinitionId: wrapper }, endpointRootIds), true);
  assert.equal(isEndpointSecuritySetting(definitions.get(CHILD_ID)!, new Set()), true, 'Sense settings remain available');
  assert.equal(isEndpointSecuritySetting(definitions.get(MAC_ID)!, endpointRootIds), false);
  assert.equal(isEndpointSecuritySetting(definitions.get(INTEGER_ID)!, endpointRootIds), false);
});

check('wrapper groups are relabelled, repeatable ones are not', () => {
  const group = (displayName: string, maximumCount = 1) => ({ displayName, maximumCount, childIds: ['child'] });
  for (const name of ['Top Level Setting Group Collection', ' Provider ID', 'VM Creator Id', 'com.apple.font']) assert.ok(isWrapperGroup(group(name)), name);
  for (const name of ['Attack Surface Reduction Rules', 'Device-scoped settings', 'Android']) assert.ok(!isWrapperGroup(group(name)), name);
  assert.ok(!isWrapperGroup(group(' Firewall Rule Name', 100)));
  assert.ok(!isWrapperGroup({ displayName: 'Tenant ID', childIds: [] }));
  const wrapper = { id: 'x', displayName: ' Provider ID', description: 'About the node.' } as never;
  assert.deepEqual(relabelWrapper(wrapper, 'Config Refresh'), { id: 'x', displayName: 'Config Refresh', description: undefined, helpText: undefined });
  assert.equal(relabelWrapper(wrapper), wrapper);
  assert.equal(relabelWrapper({ displayName: 'Top Level Setting Group Collection' } as never).displayName, 'Settings group');
  const dock = definitions.get(MAC_ID)!;
  const root = editorDefinition(dock, 'Dock');
  assert.equal(root.displayName, 'Dock');
  assert.equal(root.description, undefined);
  assert.deepEqual(root.childIds, dock.childIds);
  assert.equal(editorDefinition({ ...dock, displayName: 'com.apple.dock' }).displayName, 'com.apple.dock', 'Nested payload groups retain their name');
});
check('valid submission parses', () => assert.ok(SubmissionSchema.safeParse(submission()).success));
check('Windows update display preserves nested settings and readable values', () => {
  const tree = windowsUpdateSettings({
    resourceType: '#microsoft.graph.windowsUpdateForBusinessConfiguration',
    graphPolicy: {
      '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration',
      displayName: 'Test',
      description: 'Description',
      qualityUpdatesDeferralPeriodInDays: 0,
      driversExcluded: false,
      automaticUpdateMode: 'autoInstallAndRebootAtScheduledTime',
      installationSchedule: {
        '@odata.type': '#microsoft.graph.windowsUpdateScheduledInstall',
        scheduledInstallDay: 'everyday',
        scheduledInstallTime: '03:00:00',
      },
      otherEntries: [{ someValue: 'DoNotChange' }, false],
    },
  }, 'Test', 'Description');
  assert.deepEqual(tree.map((row) => row.displayName), [
    'Automatic update mode', 'Drivers excluded', 'Installation schedule', 'Other entries', 'Quality updates deferral period in days',
  ]);
  assert.equal(tree[0].value, 'Auto install and reboot at scheduled time');
  assert.equal(tree[1].value, 'No');
  assert.equal(tree[4].value, '0');
  assert.equal(tree[2].children?.find((row) => row.displayName === 'Scheduled install day')?.value, 'Everyday');
  assert.equal(tree[2].children?.find((row) => row.displayName === 'Scheduled install time')?.value, '03:00:00');
  assert.equal(tree[3].children?.[0].children?.[0].value, 'DoNotChange');
  assert.equal(tree[3].children?.[1].value, 'No');
});
check('published ZIPs must extract to exactly the listed files and prepared bytes', () => {
  const manifest = { id: 'example', version: '1.0', policies: [{ file: 'policy.json' }] };
  const files = { 'manifest.md': Buffer.from('# Example'), 'policy.json': Buffer.from('{}\n') };
  const verify = (archive: Uint8Array) => verifyCommunityArchive(manifest, files, archive);
  verify(zipSync(files));
  const duplicate = { ...manifest, policies: [...manifest.policies, ...manifest.policies] };
  assert.throws(() => verifyCommunityArchive(duplicate, files, zipSync(files)), /example.*1\.0.*policy\.json/);
  assert.throws(() => verify(zipSync({ 'manifest.md': files['manifest.md'] })), /example.*1\.0.*policy\.json/);
  assert.throws(() => verify(zipSync({ ...files, 'extra.json': Buffer.alloc(0) })), /example.*1\.0.*extra\.json/);
  assert.throws(() => verify(zipSync({ ...files, 'manifest.md': Buffer.from('changed') })), /example.*1\.0.*manifest\.md/);
  assert.throws(() => verify(Buffer.from('unreadable')), /example.*1\.0/);
});

check('Windows update imports are sanitized and remain standalone Graph policies', () => {
  const imported = parseImportedPolicy({
    '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration',
    '@odata.context': 'https://graph.microsoft.com/beta/$metadata#deviceManagement/deviceConfigurations/$entity',
    id: 'tenant-policy-id',
    displayName: 'Pilot ring',
    description: 'Staged update deployment',
    qualityUpdatesDeferralPeriodInDays: 0,
    createdDateTime: '2025-01-01T00:00:00Z',
    roleScopeTagIds: ['tenant-scope'],
    assignments: [{ target: { groupId: 'tenant-group' } }],
  }, 'fallback');
  const graphPolicy = {
    '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration',
    displayName: 'Pilot ring',
    description: 'Staged update deployment',
    qualityUpdatesDeferralPeriodInDays: 0,
  };
  assert.deepEqual(imported.windowsUpdatePolicy?.graphPolicy, graphPolicy);
  assert.deepEqual(imported.settings, []);
  const parsed = SubmissionSchema.parse(submission({}, { policies: [imported] }));
  const built = buildManifest(parsed, {
    authors: [{ login: 'octocat', id: 1 }],
    contributors: [],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  });
  assert.equal(built.manifest.policies[0].kind, 'windowsUpdate');
  assert.equal(built.manifest.policies[0].settingCount, 0);
  assert.deepEqual(communityPolicyFile(built.files[0].policy), graphPolicy);
  const update = { ...built.files[0].policy, file: 'pilot.json' };
  const catalog: CommunityPolicy = {
    name: 'Café', description: '', platforms: 'windows10', technologies: 'mdm',
    settings: [{ settingInstance: {
      '@odata.type': INSTANCE.choice, settingDefinitionId: 'parent',
      choiceSettingValue: { value: 'parent_1', children: [integer(5)] },
    } }],
    templateReference: { templateId: 'example', templateFamily: 'none' },
  };
  const policy = { ...catalog, file: 'custom.json' };
  const manifest = { ...built.manifest, contributors: [{ login: 'helper', id: 2 }] };
  for (const policies of [[policy], [update], [policy, update]]) {
    const files = communityArchiveFiles({ manifest, policies });
    assert.deepEqual(Object.keys(files).sort(), ['manifest.md', ...policies.map(p => p.file)].sort());
    const markdown = Buffer.from(files['manifest.md']).toString();
    assert.match(markdown, /Contributed by @octocat, with changes from @helper/);
    if (files['custom.json']) {
      assert.deepEqual(Buffer.from(files['custom.json']), Buffer.from(JSON.stringify(catalog, null, 2) + '\n'));
      assert.match(markdown, /custom.json — Café; .*; 1 top-level settings/);
    }
    if (files['pilot.json']) {
      assert.deepEqual(Buffer.from(files['pilot.json']), Buffer.from(JSON.stringify(graphPolicy, null, 2) + '\n'));
      assert.match(markdown, /pilot.json — Pilot ring/);
      assert.match(markdown, /sanitized Microsoft Graph policy bodies/);
    }
  }
  for (const resourceType of Object.keys(WINDOWS_UPDATE_POLICY_TYPES)) {
    const policy = parseImportedPolicy({ '@odata.type': resourceType, displayName: 'Update test', id: 'tenant-id' }, 'fallback');
    assert.equal(policy.windowsUpdatePolicy?.resourceType, resourceType);
    assert.ok(!('id' in policy.windowsUpdatePolicy!.graphPolicy));
  }
  const autopatch = sanitizeWindowsUpdatePolicy({
    '@odata.type': '#microsoft.graph.windowsUpdates.qualityUpdateRing',
    displayName: 'Hotpatch pilot',
    isHotpatchEnabled: true,
    isPaused: false,
    audience: { id: 'tenant-audience' },
    includedGroupAssignment: { groupIds: ['tenant-group'] },
    id: 'tenant-ring',
  });
  assert.deepEqual(autopatch.graphPolicy, {
    '@odata.type': '#microsoft.graph.windowsUpdates.qualityUpdateRing',
    displayName: 'Hotpatch pilot',
    isHotpatchEnabled: true,
    isPaused: false,
  });
  assert.ok(!SubmissionSchema.safeParse(submission({}, {
    policies: [{ ...imported, windowsUpdatePolicy: { ...imported.windowsUpdatePolicy!, graphPolicy: { ...graphPolicy, id: 'must-not-publish' } } }],
  })).success);
  assert.throws(() => parseImportedPolicy({ '@odata.type': '#microsoft.graph.otherPolicy', displayName: 'Unknown' }, 'fallback'), /Unsupported Windows update policy type/);
});
check('license agreement is required and fixed on the manifest', () => {
  assert.ok(!SubmissionSchema.safeParse({ ...submission(), licenseAccepted: false }).success);
  const parsed = SubmissionSchema.parse(submission());
  const { manifest } = buildManifest(parsed, {
    authors: [{ login: 'octocat', id: 1 }],
    contributors: [],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  });
  assert.equal(manifest.license, COMMUNITY_LICENSE);
});
check('new packs need a justification, which stays out of the manifest', () => {
  assert.ok(!SubmissionSchema.safeParse(submission({}, { justification: 'Because.' })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({}, { justification: undefined })).success);
  const { manifest } = buildManifest(SubmissionSchema.parse(submission()), {
    authors: [{ login: 'octocat', id: 1 }], contributors: [], createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z',
  });
  assert.ok(!('justification' in manifest));
});
check('descriptions are limited to card length', () => assert.ok(!SubmissionSchema.safeParse(submission({ description: 'x'.repeat(201) })).success));
check('non-https references are rejected', () => {
  assert.ok(!SubmissionSchema.safeParse(submission({ references: ['http://example.com'] })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({ references: ['javascript:alert(1)'] })).success);
});
check('pack ids must be slugs', () => {
  assert.ok(!SubmissionSchema.safeParse(submission({ id: '../etc' })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({ id: 'a--b' })).success);
});
check('unknown manifest fields are rejected', () => assert.ok(!SubmissionSchema.safeParse(submission({ authors: [] } as never)).success));
check('edits keep id and version and need change notes', () => {
  const source = { id: 'cyber-essentials', version: '2025.1' };
  assert.ok(!SubmissionSchema.safeParse(submission({}, { mode: 'edit', source })).success);
  assert.ok(SubmissionSchema.safeParse(submission({ changeNotes: 'Fixed a value.' }, { mode: 'edit', source })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({ version: '2025.2', changeNotes: 'x' }, { mode: 'edit', source })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({ changeNotes: 'x' }, { mode: 'newVersion', source })).success);
  assert.ok(SubmissionSchema.safeParse(submission({ version: '2026.1', changeNotes: 'CE v3.3' }, { mode: 'newVersion', source })).success);
  assert.ok(!SubmissionSchema.safeParse(submission({ id: 'other', version: '2026.1', changeNotes: 'x' }, { mode: 'newVersion', source })).success);
});
check('duplicate policy names are rejected', () => {
  const policy = submission().policies[0];
  assert.ok(!SubmissionSchema.safeParse(submission({}, { policies: [policy, { ...policy, name: policy.name.toUpperCase() }] })).success);
});
check('unsupported technologies are rejected', () => {
  const policy = { ...submission().policies[0], technologies: 'mdm,bogus' };
  assert.ok(!SubmissionSchema.safeParse(submission({}, { policies: [policy] })).success);
});
check('text is cleaned', () => {
  assert.equal(cleanText(' a\u202eb\r\nc\u0000 '), 'ab\nc');
  const parsed = SubmissionSchema.parse(submission({ title: '  Cyber   Essentials\u202e ' }));
  assert.equal(parsed.manifest.title, 'Cyber Essentials');
});

check('invisible characters do not count towards a name', () => {
  assert.ok(!SubmissionSchema.safeParse(submission({ title: '\u200b\u200b\u200b\u00ad\ufeff' })).success);
  assert.equal(SubmissionSchema.parse(submission({ title: 'Micro\u200bsoft Base\u00adline' })).manifest.title, 'Microsoft Baseline');
});
check('ids and versions that Windows cannot store as folders are rejected', () => {
  for (const id of ['aux', 'nul', 'con', 'com1']) assert.ok(!SubmissionSchema.safeParse(submission({ id })).success, id);
  for (const version of ['NUL', 'aux.1', '1..0', 'a--b', '1.lock']) assert.ok(!SubmissionSchema.safeParse(submission({ version })).success, version);
  const source = { id: 'cyber-essentials', version: 'v2' };
  assert.ok(!SubmissionSchema.safeParse(submission({ version: 'V2', changeNotes: 'x' }, { mode: 'newVersion', source })).success);
});
check('look-alike reference hosts are stored in their real form', () => {
  const parsed = SubmissionSchema.parse(submission({ references: ['https://micr\u043esoft.com/baseline'] }));
  assert.deepEqual(parsed.manifest.references, ['https://xn--micrsoft-qbh.com/baseline']);
});
check('the suggested pack id uses the name only', () => {
  const draft = emptyDraft();
  draft.manifest = { ...draft.manifest, title: 'Cyber Essentials', edition: 'Montpellier', version: '2026.1' };
  assert.equal(effectiveId(draft), 'cyber-essentials');
});
check('damaged drafts are refused instead of loaded', () => {
  const draft = { kind: 'community-pack-draft', schema: 1, manifest: { title: 5 }, policies: [{ platforms: 'windows10', settings: [{ settingInstance: integer(5) }] }] };
  const parsed = parseDraft(draft)!;
  assert.equal(parsed.manifest.title, '');
  assert.equal(parsed.policies[0].name, '');
  assert.ok(parsed.policies[0].key);
  assert.throws(() => parseDraft({ ...draft, policies: [{ platforms: 'windows10', settings: [{}] }] }), /damaged/);
  assert.equal(parseDraft({ name: 'an Intune export' }), undefined);
});
check('the ZIP manifest states the license', () => {
  const parsed = SubmissionSchema.parse(submission());
  const { manifest, files } = buildManifest(parsed, { authors: [{ login: 'octocat', id: 1 }], contributors: [], createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' });
  assert.match(manifestMarkdown({ manifest, policies: files.map(({ file, policy }) => ({ ...policy, file })) }), /License: GPL-3\.0-only/);
});

// ─── Catalog validation ─────────────────────────────────────────────────────

check('valid integer passes', () => assert.deepEqual(errors([integer(5)]), []));
check('fractional integer is rejected', () => assert.deepEqual(errors([integer(1.5)]), ['Expected a whole number.']));
check('out of range integer fails', () => assert.ok(errors([integer(0)]).some((message) => message.startsWith('Must be at least'))));
check('integer as text fails until normalised', () => {
  assert.deepEqual(errors([integer('5', 'String')]), ['Expected a whole number.']);
  assert.deepEqual(errors([normalizeInstance(integer('5', 'String'), lookup)]), []);
});
check('secret values are rejected', () => assert.ok(errors([integer('x', 'Secret')]).some((message) => message.includes('Secret'))));
check('a value on a secret setting is rejected, and empty text is a warning', () => {
  const secret = [...definitions.values()].find((definition) => definition.valueDefinition?.isSecret && definition['@odata.type'].endsWith('SimpleSettingDefinition'))!;
  // Secret settings are all children; validating one directly still reaches the value check.
  const issues = validatePolicy({ platforms: 'macOS', technologies: '', settings: [{ settingInstance: {
    '@odata.type': INSTANCE.simple, settingDefinitionId: secret.id, simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue', value: 'hunter2' },
  } }] }, lookup);
  assert.ok(issues.some((issue) => issue.message.includes('secret')), secret.id);
  const blank = validatePolicy({ platforms: 'macOS', technologies: '', settings: [{ settingInstance: createInstance(secret, lookup) }] }, lookup);
  assert.ok(!blank.some((issue) => issue.message.includes('secret')), 'an empty secret is how a pack carries a required secret setting');
  // Its catalog default is the placeholder "DefaultString"; Intune fills the blob from the tenant's connector.
  const connector = definitions.get('device_vendor_msft_windowsadvancedthreatprotection_onboarding_fromconnector');
  if (connector) {
    const instance = createInstance(connector, lookup);
    assert.ok('simpleSettingValue' in instance, connector.id);
    assert.equal(instance.simpleSettingValue.value, '', 'a secret never takes its catalog default');
  }
  const text = [...definitions.values()].find((definition) => definition['@odata.type'].endsWith('SimpleSettingDefinition') && !definition.valueDefinition?.['@odata.type']?.includes('Integer')
    && definition.applicability?.platform === 'windows10' && definition.applicability?.technologies === 'mdm' && (!definition.rootDefinitionId || definition.rootDefinitionId === definition.id) && !definition.valueDefinition?.minimumLength && !definition.valueDefinition?.isSecret)!;
  const empty = validatePolicy({ platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: createInstance(text, lookup) }] }, lookup);
  assert.deepEqual(empty.map((issue) => `${issue.level}: ${issue.message}`), ['warning: The text value is empty.']);
});
check('a required child that is missing is rejected', () => {
  const parent = [...definitions.values()].find((definition) => definition['@odata.type'].endsWith('ChoiceSettingDefinition') && definition.applicability?.platform === 'windows10'
    && (!definition.rootDefinitionId || definition.rootDefinitionId === definition.id) && definition.options?.some((option) => option.dependedOnBy?.some((item) => item.required && lookup(item.dependedOnBy))))!;
  const option = parent.options!.find((item) => item.dependedOnBy?.some((child) => child.required && lookup(child.dependedOnBy)))!;
  const bare = { '@odata.type': INSTANCE.choice, settingDefinitionId: parent.id, choiceSettingValue: { value: option.itemId, children: [] } } as SettingInstance;
  assert.ok(errors([bare]).some((message) => message.endsWith('but missing.')), parent.id);
});
check('a policy cannot claim a technology none of its settings support', () => {
  const policy = { platforms: 'windows10' as const, settings: [{ settingInstance: integer(5) }] };
  assert.deepEqual(validatePolicy({ ...policy, technologies: 'mdm' }, lookup), []);
  assert.ok(validatePolicy({ ...policy, technologies: 'linuxMdm' }, lookup).some((issue) => issue.message.includes('linuxMdm')));
});
check('unknown settings are rejected', () => assert.deepEqual(errors([{ ...integer(5), settingDefinitionId: 'not_a_setting' }]), ['Not found in the current settings catalog.']));
check('child settings cannot be top level', () => {
  const child = createInstance(lookup(CHILD_ID)!, lookup);
  assert.ok(errors([child]).some((message) => message.includes('child setting')));
});
check('platform mismatch is rejected', () => {
  const mac = createInstance(lookup(MAC_ID)!, lookup);
  assert.ok(errors([mac]).some((message) => message.startsWith('Not available for Windows')));
});
check('every catalog root except template redirects can be added to some policy', () => {
  const blocked = [...definitions.values()].filter((definition) =>
    (!definition.rootDefinitionId || definition.rootDefinitionId === definition.id) && !isRedirect(definition) &&
    !COMMUNITY_PLATFORM_IDS.some((platform) => isCompatible(definition, platform)));
  assert.deepEqual(blocked.map((definition) => definition.id), []);
  assert.ok(isCompatible(lookup('device_vendor_msft_policy_config_quiettime_mutenotificationsclockedout')!, 'iOS'));
});
check('policy technologies follow the settings they contain', () => {
  const quiet = createInstance(lookup('device_vendor_msft_policy_config_quiettime_mutenotificationsclockedout')!, lookup);
  assert.equal(policyTechnologies('iOS', [{ settingInstance: quiet }], lookup), 'exchangeOnline');
  assert.equal(policyTechnologies('iOS', [], lookup), 'mdm,appleRemoteManagement');
  assert.ok(isKnownTechnologies('mdm,exchangeOnline'));
  assert.ok(!isKnownTechnologies('mdm,bogus'));
});
check('settings Intune deploys as different policy types cannot share a policy', () => {
  const quiet = createInstance(lookup('device_vendor_msft_policy_config_quiettime_mutenotificationsclockedout')!, lookup);
  const iosDevice = [...definitions.values()].find((definition) => definition.id === definition.rootDefinitionId && !isRedirect(definition) &&
    definition.applicability?.platform === 'iOS' && definition.applicability?.technologies === 'mdm,appleRemoteManagement')!;
  const device = createInstance(iosDevice, lookup);
  const mixed = validatePolicy({ platforms: 'iOS', technologies: 'mdm,exchangeOnline', settings: [{ settingInstance: device }, { settingInstance: quiet }] }, lookup);
  assert.deepEqual(mixed.filter((issue) => issue.message.startsWith('Intune deploys')).map((issue) => issue.settingId), [quiet.settingDefinitionId]);
  assert.equal(deploymentKind(lookup(quiet.settingDefinitionId)!), 'Exchange Online configuration');
  assert.equal(deploymentKind(iosDevice), 'Device configuration');
  assert.equal(deploymentKind({ applicability: { technologies: 'mdm,microsoftSense' } }), 'Device configuration');
  assert.equal(deploymentKind({ applicability: { technologies: 'linuxMdm' }, settingUsage: 'compliance' }), 'Linux MDM compliance');
});
check('selecting a nested setting includes its required parent path', () => {
  const configRefresh = lookup('device_vendor_msft_dmclient_provider_{providerid}_configrefresh_enabled')!;
  const parent = lookup(configRefresh.rootDefinitionId!)!;
  const instance = createInstanceWithRequiredChild(parent, configRefresh.id, lookup);
  const contains = (item: SettingInstance): boolean =>
    item.settingDefinitionId === configRefresh.id || instanceChildren(item).some(contains);
  assert.equal(instance.settingDefinitionId, parent.id);
  assert.ok(contains(instance));
  assert.deepEqual(errors([instance]), []);
});
check('adding a nested setting preserves configured siblings and collection entries', () => {
  const enabled = lookup('device_vendor_msft_dmclient_provider_{providerid}_configrefresh_enabled')!;
  const cadence = lookup('device_vendor_msft_dmclient_provider_{providerid}_configrefresh_cadence')!;
  const parent = lookup(enabled.rootDefinitionId!)!;
  const existing = createInstanceWithRequiredChild(parent, cadence.id, lookup);
  assert.equal(existing['@odata.type'], INSTANCE.groupCollection);
  if (existing['@odata.type'] !== INSTANCE.groupCollection) throw new Error('Expected Provider ID collection.');
  const savedCadence = existing.groupSettingCollectionValue[0].children[0];
  assert.equal(savedCadence['@odata.type'], INSTANCE.simple);
  if (savedCadence['@odata.type'] !== INSTANCE.simple) throw new Error('Expected a cadence value.');
  savedCadence.simpleSettingValue.value = 120;
  const next = createInstanceWithRequiredChild(parent, enabled.id, lookup, existing);
  assert.equal(next['@odata.type'], INSTANCE.groupCollection);
  if (next['@odata.type'] !== INSTANCE.groupCollection) throw new Error('Expected Provider ID collection.');
  assert.deepEqual(next.groupSettingCollectionValue[0].children.find((child) => child.settingDefinitionId === cadence.id), savedCadence);
  assert.ok(next.groupSettingCollectionValue[0].children.some((child) => child.settingDefinitionId === enabled.id));
  assert.deepEqual(errors([next]), []);
  existing.groupSettingCollectionValue.push(structuredClone(existing.groupSettingCollectionValue[0]));
  const multiple = createInstanceWithRequiredChild(parent, enabled.id, lookup, existing);
  if (multiple['@odata.type'] !== INSTANCE.groupCollection) throw new Error('Expected Provider ID collection.');
  assert.deepEqual(multiple.groupSettingCollectionValue[1], existing.groupSettingCollectionValue[1]);
});
check('duplicate collection entry keys are rejected', () => {
  const pathKey = 'device_vendor_msft_policy_config_connectivity_hardeneduncpaths_pol_hardenedpaths_key';
  const pathValue = 'device_vendor_msft_policy_config_connectivity_hardeneduncpaths_pol_hardenedpaths_value';
  const hardenedPath = (value: string) => ({
    children: [
      { '@odata.type': INSTANCE.simple, settingDefinitionId: pathKey, simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue', value: 'duplicate-key' } },
      { '@odata.type': INSTANCE.simple, settingDefinitionId: pathValue, simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue', value } },
    ],
  });
  const instance = {
    '@odata.type': INSTANCE.choice,
    settingDefinitionId: 'device_vendor_msft_policy_config_connectivity_hardeneduncpaths',
    choiceSettingValue: {
      value: 'device_vendor_msft_policy_config_connectivity_hardeneduncpaths_1',
      children: [{
        '@odata.type': INSTANCE.groupCollection,
        settingDefinitionId: 'device_vendor_msft_policy_config_connectivity_hardeneduncpaths_pol_hardenedpaths',
        groupSettingCollectionValue: [hardenedPath('\\\\*\\NETLOGON'), hardenedPath('\\\\*\\SYSVOL')],
      }],
    },
  } as SettingInstance;
  assert.ok(errors([instance]).some((message) => message.includes('appears more than once')));
});
check('duplicates are rejected within a policy and warned across policies', () => {
  assert.ok(errors([integer(5), integer(6)]).includes('Configured more than once in this policy.'));
  const policy = { platforms: 'windows10' as const, technologies: 'mdm', settings: [{ settingInstance: integer(5) }] };
  const issues = validatePack([policy, policy], lookup);
  assert.deepEqual(issues.map((issue) => issue.level), ['warning']);
  assert.match(issues[0].message, /^Setting overlap with policy 1\./);
});
check('invalid options and children are rejected', () => {
  const choice = [...definitions.values()].find((definition) => definition['@odata.type'].endsWith('ChoiceSettingDefinition')
    && definition.applicability?.platform === 'windows10' && (!definition.rootDefinitionId || definition.rootDefinitionId === definition.id) && definition.options?.some((option) => option.dependedOnBy?.length))!;
  const instance = createInstance(choice, lookup) as Extract<SettingInstance, { choiceSettingValue: unknown }>;
  assert.deepEqual(errors([{ ...instance, choiceSettingValue: { ...instance.choiceSettingValue, value: 'nope' } }]), ['Selected option does not exist.']);
  const withStranger = { ...instance, choiceSettingValue: { ...instance.choiceSettingValue, children: [...instance.choiceSettingValue.children, integer(5)] } };
  assert.ok(errors([withStranger]).some((message) => message.startsWith('Not a valid child')));
});
check('wrong instance type is rejected', () => {
  const instance = { '@odata.type': INSTANCE.simpleCollection, settingDefinitionId: INTEGER_ID, simpleSettingCollectionValue: [] } as SettingInstance;
  assert.deepEqual(errors([instance]), ['Value type does not match the catalog definition.']);
});

check('every Microsoft policy pack passes the validator', () => {
  const packs = path.join(root, 'baseline-packs');
  let policies = 0;
  for (const directory of fs.readdirSync(packs, { withFileTypes: true })) {
    if (!directory.isDirectory() || directory.name === 'reports') continue;
    for (const file of fs.readdirSync(path.join(packs, directory.name)).filter((name) => name.endsWith('.json'))) {
      const imported = parseImportedPolicy(JSON.parse(fs.readFileSync(path.join(packs, directory.name, file), 'utf8')), file);
      const settings = imported.settings.map(({ settingInstance }) => ({ settingInstance: normalizeInstance(settingInstance, lookup) }));
      const issues = validatePolicy({ ...imported, settings }, lookup).filter((issue) => issue.level === 'error');
      assert.equal(issues.length, 0, `${directory.name}/${file}\n${issueText(issues)}`);
      policies++;
    }
  }
  assert.ok(policies > 100, `only ${policies} policies checked`);
});

check('IntuneManagement exports import', () => {
  const imported = parseImportedPolicy({
    '@ObjectFromFile': true,
    displayName: 'Exported',
    description: null,
    platforms: 'windows10',
    technologies: 'mdm',
    settings: [{ id: '0', settingInstance: { ...integer('5', 'String'), settingInstanceTemplateReference: { settingInstanceTemplateId: 'abc' } } }],
    templateReference: { templateId: 'template_1', templateFamily: 'endpointSecurityFirewall', templateDisplayName: 'Windows Firewall', templateDisplayVersion: 'Version 1' },
  }, 'fallback');
  assert.equal(imported.name, 'Exported');
  // Endpoint Security policies keep their template, or Intune imports them as plain Settings Catalog policies.
  assert.equal(imported.templateReference?.templateId, 'template_1');
  assert.deepEqual(imported.settings[0].settingInstance.settingInstanceTemplateReference, { settingInstanceTemplateId: 'abc' });
  assert.equal(SubmissionSchema.parse(submission({}, { policies: [{ ...imported, settings: [{ settingInstance: normalizeInstance(imported.settings[0].settingInstance, lookup) }] }] })).policies[0].templateReference?.templateFamily, 'endpointSecurityFirewall');
  assert.equal(parseImportedPolicy({ name: 'plain', platforms: 'windows10', settings: [], templateReference: { templateId: '' } }, 'x').templateReference, undefined);
  assert.deepEqual(errors([normalizeInstance(imported.settings[0].settingInstance, lookup)]), []);
  assert.throws(() => parseImportedPolicy({ name: 'x', platforms: 'windows8', settings: [] }, 'x'), /not supported/);
  assert.throws(() => parseImportedPolicy({ omaSettings: [] }, 'x'), /not a Settings Catalog/);
});

// ─── Repository folder round-trip ────────────────────────────────────────────

check('built packs load back and tampering is caught', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-packs-'));
  try {
    const write = (version: string, createdAt: string, extraFile = false) => {
      const parsed = SubmissionSchema.parse(submission({ version }));
      const author = { login: 'octocat', id: 1 };
      const { manifest, files } = buildManifest(parsed, { authors: [author], contributors: [], createdAt, updatedAt: createdAt });
      const directory = path.join(temp, manifest.id, manifest.version, 'policies');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(temp, manifest.id, manifest.version, 'manifest.json'), JSON.stringify(manifest, null, 2));
      for (const { file, policy } of files) fs.writeFileSync(path.join(directory, file), JSON.stringify(policy, null, 2));
      if (extraFile) fs.writeFileSync(path.join(directory, '99-extra.json'), '{}');
    };
    write('2025.1', '2025-01-01T00:00:00.000Z');
    write('2026.1', '2026-01-01T00:00:00.000Z');
    const packs = loadCommunityPacks(temp);
    assert.deepEqual(packs[0].versions.map((version) => version.manifest.version), ['2026.1', '2025.1']);
    const index = buildCommunityIndex(packs);
    assert.equal(index.packs[0].versions[0].settings, 1);
    write('2027.1', '2027-01-01T00:00:00.000Z', true);
    const tampered = fs.mkdtempSync(path.join(os.tmpdir(), 'community-packs-'));
    fs.cpSync(path.join(temp), tampered, { recursive: true });
    assert.throws(() => loadCommunityPacks(tampered), /not listed in the manifest/);
    fs.rmSync(tampered, { recursive: true, force: true });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// ─── Committed community packs (and the fixture used for local previews) ───────

const fixtures = loadCommunityPacks(path.join(__dirname, 'fixtures', 'community-packs'));
check('publication and refresh summarise nested settings and Windows Update by filename', () => {
  const { file, ...dock } = fixtures[0].versions[0].policies[2];
  const ring = parseImportedPolicy({
    '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration',
    displayName: 'Pilot ring', qualityUpdatesDeferralPeriodInDays: 2,
  }, 'fallback');
  const now = new Date('2026-01-01');
  const publish = (policy: CommunityPolicy) => buildManifest(SubmissionSchema.parse(submission({}, { policies: [policy, ring] })), {
    authors: [{ login: 'octocat', id: 1 }], contributors: [{ login: 'helper', id: 2 }],
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
  });
  const { manifest, files } = publish(dock);
  assert.deepEqual(manifest.platforms, ['macOS', 'windows10']);
  assert.deepEqual(manifest.policies[0], { ...fixtures[0].versions[0].manifest.policies.find(p => p.file === file), file: files[0].file });
  assert.equal(manifest.policies[1].kind, 'windowsUpdate');
  assert.equal(manifest.policies[1].settingCount, 0);
  const policies = files.map(({ file, policy }) => ({ ...policy, file }));
  assert.deepEqual(communitySummaryProblems(manifest, [...policies].reverse()), []);
  const mismatched = policies.map(policy => ({ ...policy, name: 'Changed', technologies: 'different' }));
  assert.deepEqual(communitySummaryProblems(manifest, mismatched), files.map(({ file }) =>
    `policies/${file} does not match its manifest summary: name, technologies`));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-refresh-'));
  try {
    // Supply the replacement at the writer boundary. Automatic swaps only handle leaf settings.
    const swap = { from: 'legacy_dock', to: MAC_ID, fromName: '[Deprecated] Dock', toName: 'Dock', byAi: false };
    const legacy = publish({ ...dock, settings: [{ settingInstance: { ...integer(16), settingDefinitionId: swap.from } }] });
    const previous = path.join(temp, legacy.manifest.version);
    fs.mkdirSync(path.join(previous, 'policies'), { recursive: true });
    fs.writeFileSync(path.join(previous, 'manifest.json'), JSON.stringify(legacy.manifest));
    for (const { file, policy } of legacy.files) fs.writeFileSync(path.join(previous, 'policies', file), JSON.stringify(policy));
    const original = readCommunityVersion(previous, manifest.id, legacy.manifest.version);
    const [oldDock, unchangedRing] = original.policies;
    const updated = [unchangedRing, { ...oldDock, settings: dock.settings }];
    const refreshed = writeVersion(temp, original, '2025.2', updated, [swap], now, '2026-01-01');
    assert.equal(original.manifest.policies[0].settingCount, 1);
    assert.ok(refreshed.manifest.policies[1].settingCount > 1);
    assert.deepEqual(refreshed.manifest.policies, [...manifest.policies].reverse());
    assert.deepEqual(refreshed.manifest.platforms, ['windows10', 'macOS']);
    assert.deepEqual(refreshed.policies, [...policies].reverse());
    assert.deepEqual(refreshed.manifest.basedOn, { id: manifest.id, version: legacy.manifest.version });
    assert.deepEqual(refreshed.manifest.authors, legacy.manifest.authors);
    assert.deepEqual(refreshed.manifest.contributors, legacy.manifest.contributors);
    assert.ok(refreshed.manifest.changeNotes?.includes('"[Deprecated] Dock" replaced by "Dock"'));
    assert.deepEqual(readCommunityVersion(previous, manifest.id, legacy.manifest.version), original);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

check('local reads identify mismatched summary fields and accept reordered platforms', () => {
  const { manifest } = fixtures[0].versions[0];
  const { id, version } = manifest;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-summary-'));
  const directory = path.join(temp, id, version);
  fs.cpSync(path.join(__dirname, 'fixtures', 'community-packs', id, version), directory, { recursive: true });
  const read = (changes: Partial<typeof manifest>) => {
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...manifest, ...changes }));
    return readCommunityVersion(directory, id, version);
  };
  try {
    read({ platforms: [...manifest.platforms].reverse() });
    const [first, ...rest] = manifest.policies;
    for (const [field, value] of Object.entries({ name: 'Different', platforms: 'macOS', technologies: 'other', settingCount: 1, kind: 'windowsUpdate' })) {
      assert.throws(() => read({ policies: [{ ...first, [field]: value }, ...rest] }), new RegExp(version + '.*' + first.file + '.*' + field, 's'));
    }
    assert.throws(() => read({ platforms: ['windows10'] }), /manifest.*platforms/);
    assert.throws(() => read({ platforms: [...manifest.platforms, 'macOS'] }), /manifest.*platforms/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

check('fixture pack loads', () => assert.deepEqual(fixtures[0]?.versions.map((version) => version.manifest.version), ['2026.1', '2025.1']));
const packs = loadCommunityPacks();
// On a pull request (BASE_SHA set by check-pull-request.yml) only the pack versions it touches must match the catalog.
// When Microsoft removes a setting, an untouched pack shows a drift notice on its page instead of failing unrelated work.
const base = process.env.BASE_SHA;
const touched = base ? execFileSync('git', ['diff', '--name-only', `${base}...HEAD`, '--', 'community-packs'], { cwd: root, encoding: 'utf8' }) : undefined;
for (const [pack, committed] of [...packs.map((pack) => [pack, true] as const), ...fixtures.map((pack) => [pack, false] as const)]) {
  for (const { manifest, policies } of pack.versions) {
    check(`${pack.id}/${manifest.version} matches the catalog`, () => {
      const issues = validatePack(policies, lookup);
      const failures = issues.filter((issue) => issue.level === 'error');
      if (issues.length > failures.length) console.warn(issueText(issues.filter((issue) => issue.level === 'warning')));
      if (committed && touched !== undefined && !touched.includes(`community-packs/${pack.id}/${manifest.version}/`)) {
        if (failures.length) console.warn(`${pack.id}/${manifest.version} has drifted from the catalog:\n${issueText(failures)}`);
        return;
      }
      assert.equal(failures.length, 0, issueText(failures));
    });
  }
}

check('the monthly freshness scan', freshnessSelfCheck);

console.log(`Community pack checks passed (${checks} checks, ${packs.length} committed packs).`);
