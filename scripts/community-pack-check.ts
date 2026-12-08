import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SubmissionSchema,
  COMMUNITY_LICENSE,
  buildManifest,
  cleanText,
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
  INSTANCE,
  type DefinitionLookup,
  type SubmissionInput,
} from '../src/lib/community-pack';
import { buildCommunityIndex, loadCommunityPacks } from '../src/lib/community-data';
import { loadSettings } from '../src/lib/data';
import type { SettingInstance } from '../src/lib/export-schemas';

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

check('valid submission parses', () => assert.ok(SubmissionSchema.safeParse(submission()).success));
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

// ─── Catalog validation ─────────────────────────────────────────────────────

check('valid integer passes', () => assert.deepEqual(errors([integer(5)]), []));
check('fractional integer is rejected', () => assert.deepEqual(errors([integer(1.5)]), ['Expected a whole number.']));
check('out of range integer fails', () => assert.ok(errors([integer(0)]).some((message) => message.startsWith('Must be at least'))));
check('integer as text fails until normalised', () => {
  assert.deepEqual(errors([integer('5', 'String')]), ['Expected a whole number.']);
  assert.deepEqual(errors([normalizeInstance(integer('5', 'String'), lookup)]), []);
});
check('secret values are rejected', () => assert.ok(errors([integer('x', 'Secret')]).some((message) => message.includes('Secret'))));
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
check('duplicates are rejected within a policy and warned across policies', () => {
  assert.ok(errors([integer(5), integer(6)]).includes('Configured more than once in this policy.'));
  const policy = { platforms: 'windows10' as const, technologies: 'mdm', settings: [{ settingInstance: integer(5) }] };
  const issues = validatePack([policy, policy], lookup);
  assert.deepEqual(issues.map((issue) => issue.level), ['warning']);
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
    settings: [{ id: '0', settingInstance: { ...integer('5', 'String'), settingInstanceTemplateReference: null } }],
  }, 'fallback');
  assert.equal(imported.name, 'Exported');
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
check('fixture pack loads', () => assert.deepEqual(fixtures[0]?.versions.map((version) => version.manifest.version), ['2026.1', '2025.1']));
const packs = loadCommunityPacks();
for (const pack of [...packs, ...fixtures]) {
  for (const { manifest, policies } of pack.versions) {
    check(`${pack.id}/${manifest.version} matches the catalog`, () => {
      const issues = validatePack(policies, lookup);
      const failures = issues.filter((issue) => issue.level === 'error');
      if (issues.length > failures.length) console.warn(issueText(issues.filter((issue) => issue.level === 'warning')));
      assert.equal(failures.length, 0, issueText(failures));
    });
  }
}

console.log(`Community pack checks passed (${checks} checks, ${packs.length} committed packs).`);
