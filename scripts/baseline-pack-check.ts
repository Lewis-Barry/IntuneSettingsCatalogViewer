import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SettingInstanceSchema } from '../src/lib/export-schemas';
import { endpointSetting } from './baseline-pack-convert';
import { checkScope, prepareCatalogInstance, type Definition } from './generate-baseline-packs';
import type { BaselineIndex } from '../src/lib/baseline-types';

type Raw = Record<string, unknown>;
type Source = { template: Raw; settingTemplates: Raw[] };
type PackIndex = {
  status: string;
  generatedFiles: string[];
  baselines: Array<{ baseline: string; version: string; directory: string; included: number; exceptions: number }>;
};
type Manifest = {
  templateId: string;
  totalSettings: number;
  included: number;
  exceptions: Array<{ id: string; reason: string; parentId?: string }>;
  policies: string[];
  policyDetails: Array<{ file: string; scope: string; note?: string }>;
};
type Policy = {
  name: string;
  description: string;
  platforms: string;
  technologies: string;
  templateReference?: { templateId: string; templateFamily: string };
  settings: Array<{ settingInstance: Raw }>;
  assignments?: unknown;
};

const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'baseline-packs');
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;
const index = read<PackIndex>(path.join(dir, 'index.json'));
const baselines = read<BaselineIndex>(path.join(root, 'public', 'baselines', 'index.json'));
const definitions = new Map(read<Definition[]>(path.join(root, 'data', 'settings.json')).map((d) => [d.id, d]));
const sources = process.argv[2] ? read<{ templates: Source[] }>(process.argv[2]).templates : null;
assert.equal(index.status, 'ready');
assert.equal(index.baselines.length, baselines.families.reduce((n, family) => n + family.versions.length, 0));
assert.equal(new Set(index.generatedFiles).size, index.generatedFiles.length);
const expectedFiles = new Set<string>();

for (const { family, version } of baselines.families.flatMap((family) => family.versions.map((version) => ({ family, version })))) {
  const entry = index.baselines.find((x) => x.baseline === family.displayName && x.version === version.displayVersion);
  assert.ok(entry, `Missing ${family.displayName}`);
  assert.equal(entry.version, version.displayVersion);
  assert.match(entry.directory, /^[a-z0-9-]+$/);
  const manifest = read<Manifest>(path.join(dir, 'reports', `${entry.directory}.json`));
  expectedFiles.add(`reports/${entry.directory}.json`);
  expectedFiles.add(`${entry.directory}/manifest.md`);
  assert.ok(fs.existsSync(path.join(dir, entry.directory, 'manifest.md')));
  assert.equal(manifest.templateId, version.id);
  assert.equal(manifest.included + manifest.exceptions.filter((e) => !e.parentId).length, manifest.totalSettings);
  assert.equal(manifest.included, entry.included);
  assert.equal(manifest.exceptions.length, entry.exceptions);
  const source = sources?.find((s) => s.template.id === manifest.templateId);
  if (sources) assert.ok(source, `Missing source ${manifest.templateId}`);
  const sourceById = new Map((source?.settingTemplates ?? []).map((s) => {
    const instance = s.settingInstanceTemplate as Raw;
    return [String(instance.settingDefinitionId), instance];
  }));
  const represented = new Map<string, number>();
  const expectedOmissions = new Map<string, string>();
  const names = new Set<string>();
  let included = 0;
  assert.deepEqual(
    fs.readdirSync(path.join(dir, entry.directory)).filter((file) => file.endsWith('.json')).sort(),
    [...manifest.policies].sort(),
    `Unexpected JSON files in ${entry.directory}`,
  );
  for (const file of manifest.policies) {
    assert.equal(path.basename(file), file);
    expectedFiles.add(`${entry.directory}/${file}`);
    const policy: Policy = read<Policy>(path.join(dir, entry.directory, file));
    assert.equal(policy.assignments, undefined);
    assert.ok(policy.name && policy.platforms && policy.technologies);
    assert.ok(!names.has(policy.name), `Duplicate policy name: ${policy.name}`);
    names.add(policy.name);
    const policyScope = policy.name.split(' - ')[2];
    assert.ok(policyScope === 'D' || policyScope === 'U');
    const detail = manifest.policyDetails.find((item) => item.file === file);
    assert.ok(detail);
    assert.equal(detail.scope, policyScope === 'D' ? 'Device' : 'User');
    assert.ok(policy.settings.length > 0);
    const target: Source | undefined = policy.templateReference
      ? sources?.find((s) => s.template.id === policy.templateReference?.templateId)
      : undefined;
    if (policy.templateReference && sources) assert.ok(target, `Missing endpoint template ${policy.templateReference.templateId}`);
    for (const setting of policy.settings) {
      const instance = setting.settingInstance;
      assert.ok(SettingInstanceSchema.safeParse(instance).success, `Invalid policy setting ${instance.settingDefinitionId}`);
      const id = String(instance.settingDefinitionId);
      checkScope(instance, policyScope, definitions);
      if (id === 'user_vendor_msft_policy_config_experience_allowwindowsspotlight' && policyScope === 'D') {
        assert.match(policy.description, /device targeting applies its user settings to all users on targeted devices/i);
        assert.match(detail.note ?? '', /device targeting applies them to all users on targeted devices/i);
      }
      represented.set(id, (represented.get(id) ?? 0) + 1);
      included++;
      if (source) {
        const sourceInstance = sourceById.get(id);
        assert.ok(sourceInstance, `Unexpected setting ${id}`);
        const prepared = prepareCatalogInstance(sourceInstance, family.displayName, definitions);
        const converted = prepared.instance;
        if (prepared.omittedChild) expectedOmissions.set(prepared.omittedChild, id);
        if (target) {
          const targetSetting = target.settingTemplates.find((s) => (s.settingInstanceTemplate as Raw).settingDefinitionId === id);
          assert.ok(targetSetting, `Missing endpoint setting ${id}`);
          assert.deepEqual(instance, endpointSetting(converted, targetSetting.settingInstanceTemplate), `Wrong endpoint default ${id}`);
        } else {
          assert.deepEqual(instance, converted, `Wrong catalog default ${id}`);
       }
      }
    }
  }
  assert.equal(included, manifest.included);
  for (const exception of manifest.exceptions) {
    assert.ok(exception.id && exception.reason);
    if (exception.parentId) {
      assert.equal(represented.get(exception.parentId), 1, `Missing partially included parent ${exception.parentId}`);
      if (source) {
        assert.equal(expectedOmissions.get(exception.id), exception.parentId, `Unexpected omission ${exception.id}`);
        expectedOmissions.delete(exception.id);
      }
      continue;
    }
    represented.set(exception.id, (represented.get(exception.id) ?? 0) + 1);
  }
  if (source) {
    assert.equal(expectedOmissions.size, 0, 'Unreported omitted child settings');
    assert.equal(source.settingTemplates.length, manifest.totalSettings);
    for (const item of source.settingTemplates) {
      const id = String((item.settingInstanceTemplate as Raw | undefined)?.settingDefinitionId ?? item.id ?? '(unknown)');
      const count = represented.get(id) ?? 0;
      assert.ok(count > 0, `Unaccounted source setting ${id}`);
      represented.set(id, count - 1);
    }
    assert.ok([...represented.values()].every((count) => count === 0), 'Extra policy settings or exceptions');
  }
}
assert.deepEqual([...expectedFiles].sort(), [...index.generatedFiles].sort());
console.log(`Baseline pack checks passed for ${index.baselines.length} versions.`);
