import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { COMMUNITY_PLATFORMS, communityDirectory, communityPolicyFile, isCompatible, manifestMarkdown, type CommunityPlatform } from '../src/lib/community-pack';
import { buildCommunityIndex, loadCommunityPacks } from '../src/lib/community-data';
import { EDITOR_BUCKETS, EDITOR_DIRECTORY, editorBucket, editorDefinition, type EditorCatalog, type EditorDefinitionIndex, type EditorRoot } from '../src/lib/community-catalog';
import { loadSettings } from '../src/lib/data';
import type { SettingDefinition } from '../src/lib/types';
import { endpointSnapshot } from './generate-endpoint-templates';

type PackIndex = {
  status: string;
  baselines: Array<{ directory: string }>;
  generatedFiles: string[];
};
type Report = { policies: string[] };

const root = path.resolve(__dirname, '..');
const packs = path.join(root, 'baseline-packs');
const output = path.join(root, 'public', 'policy-pack-downloads');
const index = JSON.parse(fs.readFileSync(path.join(packs, 'index.json'), 'utf8')) as PackIndex;
if (index.status !== 'ready') throw new Error('Policy packs are not ready.');
fs.mkdirSync(output, { recursive: true });

for (const { directory } of index.baselines) {
  if (!/^[a-z0-9-]+$/.test(directory)) throw new Error(`Invalid pack directory: ${directory}`);
  const report = JSON.parse(fs.readFileSync(path.join(packs, 'reports', `${directory}.json`), 'utf8')) as Report;
  const names = [...report.policies, 'manifest.md'];
  if (new Set(names).size !== names.length || names.some((name) =>
    path.basename(name) !== name || !index.generatedFiles.includes(`${directory}/${name}`)
  )) throw new Error(`Invalid generated files for ${directory}`);
  const files: Record<string, Uint8Array> = {};
  for (const name of names) {
    files[name] = strToU8(fs.readFileSync(path.join(packs, directory, name), 'utf8'));
  }
  const archive = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
  const extracted = unzipSync(archive);
  if (Object.keys(extracted).length !== names.length ||
      names.some((name) => !extracted[name] || Buffer.compare(files[name], extracted[name]) !== 0)) {
    throw new Error(`Failed to verify archive for ${directory}`);
  }
  fs.writeFileSync(path.join(output, `${directory}.zip`), archive);
}
console.log(`Built ${index.baselines.length} policy pack downloads.`);

// Community packs: ZIP per version (combine + download) and the JSON the editor and cards read.
const communityOutput = path.join(root, 'public', 'community-packs');
fs.rmSync(communityOutput, { recursive: true, force: true });
fs.mkdirSync(communityOutput, { recursive: true });
const communityPacks = loadCommunityPacks();
for (const pack of communityPacks) {
  fs.mkdirSync(path.join(communityOutput, pack.id), { recursive: true });
  for (const version of pack.versions) {
    const { manifest, policies } = version;
    const files: Record<string, Uint8Array> = { 'manifest.md': strToU8(manifestMarkdown(version)) };
    for (const policy of policies) files[policy.file] = strToU8(`${JSON.stringify(communityPolicyFile(policy), null, 2)}\n`);
    const archive = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
    fs.writeFileSync(path.join(output, `${communityDirectory(manifest.id, manifest.version)}.zip`), archive);
    fs.writeFileSync(path.join(communityOutput, pack.id, `${manifest.version}.json`), JSON.stringify(version));
  }
}
console.log(`Built ${communityPacks.reduce((sum, pack) => sum + pack.versions.length, 0)} community pack downloads.`);

// Community pack editor: picker list + definition buckets (a root and its descendants share a bucket).
const editorOutput = path.join(root, 'public', EDITOR_DIRECTORY);
fs.rmSync(editorOutput, { recursive: true, force: true });
fs.mkdirSync(editorOutput, { recursive: true });
const settings = loadSettings();
const categoryList = JSON.parse(fs.readFileSync(path.join(root, 'data', 'categories.json'), 'utf8')) as Array<{ id: string; displayName: string; parentCategoryId?: string }>;
const categoryById = new Map(categoryList.map((category) => [category.id, category]));
const categoryPath = (id: string) => {
  const names: string[] = [];
  for (let current = categoryById.get(id), guard = 0; current && guard < 10; guard++) {
    names.unshift(current.displayName);
    current = current.parentCategoryId && current.parentCategoryId !== current.id ? categoryById.get(current.parentCategoryId) : undefined;
  }
  return names.join(' › ') || 'Other';
};
const usable = (setting: (typeof settings)[number]) => (Object.keys(COMMUNITY_PLATFORMS) as CommunityPlatform[]).some((platform) => isCompatible(setting, platform));
const settingIds = new Set(settings.map((setting) => setting.id));
const rootOf = (setting: SettingDefinition) =>
  setting.rootDefinitionId && settingIds.has(setting.rootDefinitionId) ? setting.rootDefinitionId : setting.id;
const roots = settings.filter((setting) => rootOf(setting) === setting.id);
const editorRoots = roots.filter(usable);
const rootIds = new Set(editorRoots.map((setting) => setting.id));
const endpointTemplates = endpointSnapshot(JSON.parse(fs.readFileSync(path.join(root, 'data', 'endpoint-security-templates.json'), 'utf8')));
const endpointDefinitionIds = new Set(endpointTemplates.templates.flatMap(({ settingTemplates }) =>
  settingTemplates.flatMap(({ settingDefinitions }) => settingDefinitions.map(({ id }) => id)),
));
const endpointRootIds = [...new Set(settings
  .filter((setting) => endpointDefinitionIds.has(setting.id))
  .map(rootOf)
  .filter((id) => rootIds.has(id)))].sort();
const groups = new Map(roots.map(({ id }) => [id, new Set<SettingDefinition>()]));
const definitions = new Map<string, SettingDefinition>();
for (const setting of settings) {
  const rootId = rootOf(setting);
  const category = setting.id === rootId ? categoryById.get(setting.categoryId)?.displayName ?? 'Other' : undefined;
  const definition = editorDefinition(setting, category);
  definitions.set(setting.id, definition);
  groups.get(rootId)?.add(definition);
}
const buckets: SettingDefinition[][] = Array.from({ length: EDITOR_BUCKETS }, () => []);
for (const [rootId, group] of groups) {
  // A few Graph dependencies point to children whose rootDefinitionId belongs to another group.
  const include = (id: string) => {
    const child = definitions.get(id);
    if (child) group.add(child);
  };
  for (const definition of group) {
    definition.childIds?.forEach(include);
    definition.dependedOnBy?.forEach(({ dependedOnBy }) => include(dependedOnBy));
    for (const option of definition.options ?? []) option.dependedOnBy?.forEach(({ dependedOnBy }) => include(dependedOnBy));
  }
  if (rootIds.has(rootId)) buckets[editorBucket(rootId)].push(...group);
}
const bucketJson = buckets.map((bucket) => JSON.stringify(bucket));
const editorVersion = createHash('sha256').update(bucketJson.join('\n')).update(JSON.stringify(endpointRootIds)).digest('hex').slice(0, 16);
bucketJson.forEach((json, bucket) => fs.writeFileSync(path.join(editorOutput, `defs-${bucket}.json`), json));
const editor: EditorDefinitionIndex = { version: editorVersion, packs: {} };
for (const { id, versions } of communityPacks) {
  for (const { manifest, policies } of versions) {
    const subset = new Set<SettingDefinition>();
    const ids = new Set(policies.flatMap((policy) => policy.settings.map(({ settingInstance }) => settingInstance.settingDefinitionId)));
    for (const settingId of ids) {
      const definition = definitions.get(settingId);
      if (definition) groups.get(rootOf(definition))?.forEach((item) => subset.add(item));
    }
    if (!subset.size) continue;
    const json = JSON.stringify({ version: editorVersion, definitions: [...subset] });
    const hash = createHash('sha256').update(json).digest('hex').slice(0, 16);
    fs.writeFileSync(path.join(editorOutput, `pack-${hash}.json`), json);
    editor.packs[`${id}/${manifest.version}`] = hash;
  }
}
fs.writeFileSync(path.join(communityOutput, 'index.json'), JSON.stringify({ ...buildCommunityIndex(communityPacks), editor }));
const categoryNames: string[] = [];
const categoryIndex = new Map<string, number>();
const pickerRoots: EditorRoot[] = editorRoots
  .sort((a, b) => (a.displayName || a.id).localeCompare(b.displayName || b.id))
  .map((setting) => {
    const name = categoryPath(setting.categoryId);
    if (!categoryIndex.has(name)) categoryIndex.set(name, categoryNames.push(name) - 1);
    return [setting.id, setting.displayName || setting.id, categoryIndex.get(name)!, setting.applicability?.platform ?? '', setting.applicability?.technologies ?? ''];
  });
const catalog: EditorCatalog = { version: editorVersion, categories: categoryNames, roots: pickerRoots, endpointRootIds };
fs.writeFileSync(path.join(editorOutput, 'roots.json'), JSON.stringify(catalog));
console.log(`Built community editor catalog: ${pickerRoots.length} settings in ${EDITOR_BUCKETS} buckets, ${Object.keys(editor.packs).length} pack subsets.`);
