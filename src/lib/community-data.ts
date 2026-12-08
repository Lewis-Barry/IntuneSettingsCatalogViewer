import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ManifestSchema,
  PolicyFileSchema,
  PackIdSchema,
  VersionSchema,
  POLICY_FILE_PATTERN,
  countInstances,
  zodMessages,
  type CommunityPackIndex,
  type CommunityPackVersion,
} from './community-pack';

// Node-only reader for the committed community-packs/ folder. Used at build time and by CI.

export type CommunityPack = { id: string; versions: CommunityPackVersion[] };

const cache = new Map<string, CommunityPack[]>();

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
}

function listDirectories(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/** Reads one version folder. Throws with every problem found, so CI can show them all at once. */
export function readCommunityVersion(directory: string, id: string, version: string): CommunityPackVersion {
  const problems: string[] = [];
  const manifestResult = ManifestSchema.safeParse(readJson(path.join(directory, 'manifest.json')));
  if (!manifestResult.success) throw new Error(`${directory}/manifest.json\n  ${zodMessages(manifestResult.error).join('\n  ')}`);
  const manifest = manifestResult.data;
  if (manifest.id !== id) problems.push(`manifest id "${manifest.id}" does not match folder "${id}"`);
  if (manifest.version !== version) problems.push(`manifest version "${manifest.version}" does not match folder "${version}"`);

  const policyDirectory = path.join(directory, 'policies');
  const files = fs.existsSync(policyDirectory) ? fs.readdirSync(policyDirectory).sort() : [];
  const listed = manifest.policies.map((policy) => policy.file);
  for (const file of files) if (!listed.includes(file)) problems.push(`policies/${file} is not listed in the manifest`);
  const extra = fs.readdirSync(directory).filter((name) => name !== 'manifest.json' && name !== 'policies');
  if (extra.length) problems.push(`unexpected files: ${extra.join(', ')}`);

  const policies: CommunityPackVersion['policies'] = [];
  for (const summary of manifest.policies) {
    if (!POLICY_FILE_PATTERN.test(summary.file) || !files.includes(summary.file)) {
      problems.push(`policies/${summary.file} is missing`);
      continue;
    }
    const result = PolicyFileSchema.safeParse(readJson(path.join(policyDirectory, summary.file)));
    if (!result.success) {
      problems.push(`policies/${summary.file}: ${zodMessages(result.error).join('; ')}`);
      continue;
    }
    const policy = result.data;
    const settingCount = policy.settings.reduce((sum, { settingInstance }) => sum + countInstances(settingInstance), 0);
    if (policy.name !== summary.name || policy.platforms !== summary.platforms || policy.technologies !== summary.technologies || settingCount !== summary.settingCount) {
      problems.push(`policies/${summary.file} does not match its manifest summary`);
    }
    policies.push({ ...policy, file: summary.file });
  }
  const platforms = [...new Set(policies.map((policy) => policy.platforms))].sort();
  if (platforms.join() !== [...manifest.platforms].sort().join()) problems.push('manifest platforms do not match the policies');
  if (problems.length) throw new Error(`${directory}\n  ${problems.join('\n  ')}`);
  return { manifest, policies };
}

/** All packs, newest version first. `COMMUNITY_PACKS_DIR` overrides the folder for local fixture builds. */
export function loadCommunityPacks(root = path.resolve(process.env.COMMUNITY_PACKS_DIR || path.join(process.cwd(), 'community-packs'))): CommunityPack[] {
  const cached = cache.get(root);
  if (cached) return cached;
  const problems: string[] = [];
  const packs: CommunityPack[] = [];
  for (const id of listDirectories(root)) {
    if (!PackIdSchema.safeParse(id).success) {
      problems.push(`${id}: invalid pack folder name`);
      continue;
    }
    const versions: CommunityPackVersion[] = [];
    for (const version of listDirectories(path.join(root, id))) {
      if (!VersionSchema.safeParse(version).success) {
        problems.push(`${id}/${version}: invalid version folder name`);
        continue;
      }
      try {
        versions.push(readCommunityVersion(path.join(root, id, version), id, version));
      } catch (error) {
        problems.push((error as Error).message);
      }
    }
    const labels = versions.map(({ manifest }) => manifest.version.toLowerCase());
    if (new Set(labels).size !== labels.length) problems.push(`${id}: two versions differ only by letter case`);
    if (versions.length) {
      versions.sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt) || b.manifest.version.localeCompare(a.manifest.version));
      packs.push({ id, versions });
    }
  }
  // The Combine page labels packs by title.
  const titles = new Map<string, string>();
  for (const pack of packs) {
    const title = pack.versions[0].manifest.title.toLowerCase();
    if (titles.has(title)) problems.push(`${pack.id}: title "${pack.versions[0].manifest.title}" is already used by ${titles.get(title)}`);
    titles.set(title, pack.id);
  }
  if (problems.length) throw new Error(`Invalid community packs:\n${problems.join('\n')}`);
  packs.sort((a, b) => a.versions[0].manifest.title.localeCompare(b.versions[0].manifest.title));
  cache.set(root, packs);
  return packs;
}

export function getCommunityVersion(id: string, version: string): CommunityPackVersion | undefined {
  return loadCommunityPacks().find((pack) => pack.id === id)?.versions.find((item) => item.manifest.version === version);
}

export function buildCommunityIndex(packs: CommunityPack[]): CommunityPackIndex {
  return {
    packs: packs.map(({ id, versions }) => {
      const latest = versions[0].manifest;
      return {
        id,
        title: latest.title,
        description: latest.description,
        ...(latest.edition ? { edition: latest.edition } : {}),
        authors: latest.authors,
        versions: versions.map(({ manifest }) => ({
          version: manifest.version,
          createdAt: manifest.createdAt,
          updatedAt: manifest.updatedAt,
          policies: manifest.policies.length,
          settings: manifest.policies.reduce((sum, policy) => sum + policy.settingCount, 0),
          platforms: manifest.platforms,
        })),
      };
    }),
  };
}
