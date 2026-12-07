import * as fs from 'node:fs';
import * as path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { communityDirectory, manifestMarkdown } from '../src/lib/community-pack';
import { buildCommunityIndex, loadCommunityPacks } from '../src/lib/community-data';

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
    for (const { file, ...policy } of policies) files[file] = strToU8(`${JSON.stringify(policy, null, 2)}\n`);
    const archive = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
    fs.writeFileSync(path.join(output, `${communityDirectory(manifest.id, manifest.version)}.zip`), archive);
    fs.writeFileSync(path.join(communityOutput, pack.id, `${manifest.version}.json`), JSON.stringify(version));
  }
}
fs.writeFileSync(path.join(communityOutput, 'index.json'), JSON.stringify(buildCommunityIndex(communityPacks)));
console.log(`Built ${communityPacks.reduce((sum, pack) => sum + pack.versions.length, 0)} community pack downloads.`);
