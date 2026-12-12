// Typed loaders for every dataset the tools read, plus memoised indexes.
// Indexes are memoised per loaded data object, so an ETag refresh that swaps the data
// in source.ts drops the stale indexes automatically.
import { source, REPO, REF } from './source.ts';
import type { SettingDefinition, SettingCategory, CategoryTreeNode, ChangelogEntry, ChangelogSummary } from '../src/lib/types.ts';
import type { BaselineIndex, BaselineShard } from '../src/lib/baseline-types.ts';
import type { OIBOutput } from '../src/lib/oib-types.ts';
import type { OIBVersionIndex, OIBVersionShard } from '../src/lib/oib-changelog-types.ts';
import type { ComplianceTemplatesFile } from '../src/lib/compliance-types.ts';
import { z } from 'zod';
import { ManifestSchema, PolicyFileSchema, type CommunityManifest, type CommunityPolicy } from '../src/lib/community-pack.ts';
import type { endpointSnapshot } from '../scripts/generate-endpoint-templates.ts';

const derived = new WeakMap<object, Map<string, unknown>>();
function memoOn<T>(obj: object, key: string, build: () => T): T {
  let m = derived.get(obj);
  if (!m) derived.set(obj, (m = new Map()));
  if (!m.has(key)) m.set(key, build());
  return m.get(key) as T;
}

// ponytail: full settings.json kept in memory (a few hundred MB); a CI-built slim bundle is the upgrade path.
export const settings = () => source.json<SettingDefinition[]>('data/settings.json');

export async function settingIndex() {
  const all = await settings();
  return memoOn(all, 'index', () => {
    const byId = new Map(all.map((s) => [s.id, s]));
    const children = new Map<string, SettingDefinition[]>();
    for (const s of all) {
      for (const d of s.dependentOn ?? []) {
        const list = children.get(d.parentSettingId) ?? [];
        list.push(s);
        children.set(d.parentSettingId, list);
      }
    }
    return { all, byId, children };
  });
}

export const categories = () => source.json<SettingCategory[]>('data/categories.json');
export const categoryTree = () => source.json<CategoryTreeNode[]>('data/category-tree.json');
export async function categoryById() {
  const cats = await categories();
  return memoOn(cats, 'byId', () => new Map(cats.map((c) => [c.id, c])));
}
export const lastUpdated = () => source.json<{ date: string }>('data/last-updated.json');
export async function baselineGroupTopics() {
  const raw = await source.json<object>('data/baseline-pack-groups.json');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid baseline policy grouping data.');
  return memoOn(raw, 'topics', () => {
    const groups = z.record(z.string(), z.record(z.string(), z.string().min(1))).parse(raw);
    const topics = new Map<string, Set<string>>();
    for (const assignments of Object.values(groups)) {
      for (const [id, topic] of Object.entries(assignments)) {
        const existing = topics.get(id) ?? new Set<string>();
        existing.add(topic);
        topics.set(id, existing);
      }
    }
    if (!topics.size) throw new Error('Baseline policy grouping data is empty.');
    return topics;
  });
}
export async function endpointTemplates(): Promise<ReturnType<typeof endpointSnapshot>['templates']> {
  const data = await source.json<ReturnType<typeof endpointSnapshot>>('data/endpoint-security-templates.json');
  if (!Array.isArray(data.templates) || !data.templates.length) throw new Error('Endpoint Security template metadata is empty or invalid.');
  return data.templates;
}
/** Setting id → the non-preview Endpoint Security profiles (name + platforms) that contain it. */
export async function endpointProfiles() {
  const templates = await endpointTemplates();
  return memoOn(templates, 'bySetting', () => {
    const bySetting = new Map<string, Array<{ name: string; platforms: string }>>();
    for (const { template, settingTemplates } of templates) {
      if (/preview/i.test(template.displayName)) continue;
      for (const { settingDefinitions } of settingTemplates) {
        for (const { id } of settingDefinitions) {
          const list = bySetting.get(id) ?? [];
          if (!list.some((profile) => profile.name === template.displayName && profile.platforms === template.platforms)) {
            list.push({ name: template.displayName, platforms: template.platforms });
          }
          bySetting.set(id, list);
        }
      }
    }
    return bySetting;
  });
}
export type EndpointProfiles = Awaited<ReturnType<typeof endpointProfiles>>;
/** Endpoint Security profile names containing this setting, limited to the setting's own platform(s). */
export function endpointProfileNames(profiles: EndpointProfiles, setting: SettingDefinition): string[] {
  const platforms = (setting.applicability?.platform ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  return [...new Set((profiles.get(setting.id) ?? [])
    .filter((profile) => !platforms.length || profile.platforms.split(',').some((item) => platforms.includes(item.trim())))
    .map((profile) => profile.name))].sort();
}
export const changelog = () => source.json<ChangelogEntry[]>('data/changelog.json');
export const changelogSummaries = () => source.json<Record<string, ChangelogSummary>>('data/changelog-summaries.json');
export const complianceTemplates = () => source.json<ComplianceTemplatesFile>('data/compliance-templates.json');
export const baselineIndex = () => source.json<BaselineIndex>('public/baselines/index.json');
export const baselineShard = (versionId: string) => source.json<BaselineShard>(`public/baselines/${versionId}.json`);
export const oibCurrent = () => source.json<OIBOutput>('public/oib-data.json');
export const oibVersionIndex = () => source.json<OIBVersionIndex>('public/oib-versions/index.json');
export const oibVersion = (tag: string) => source.json<OIBVersionShard>(`public/oib-versions/${tag}.json`);

/** Every baseline shard (all families, all versions). Deliberately eager — get_setting's
 *  cross-reference needs them all. A shard that fails to load is skipped, not fatal. */
export async function allBaselineShards(): Promise<BaselineShard[]> {
  const idx = await baselineIndex();
  const results = await Promise.allSettled(idx.families.flatMap((f) => f.versions.map((v) => baselineShard(v.id))));
  return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
}

// ─── Policy packs ────────────────────────────────────────────────────────────
// Microsoft packs: baseline-packs/ (index.json lists them, newest version first per baseline).
export type MsPackEntry = { baseline: string; version: string; directory: string; included: number; exceptions: number };
export type PackException = { id: string; reason: string; parentId?: string };
export type MsPackReport = {
  templateId: string;
  exceptions: PackException[];
  policies: string[];
  policyDetails: Array<{ file: string; type: string; scope: string; note?: string }>;
};
export type PackPolicy = {
  name: string;
  description?: string;
  settings: Array<{ settingInstance: unknown }>;
  windowsUpdatePolicy?: { resourceType: string; graphPolicy: Record<string, unknown> };
} & Record<string, unknown>;

export async function msPackIndex() {
  const index = await source.json<{ status: string; baselines: MsPackEntry[] }>('baseline-packs/index.json');
  if (index.status !== 'ready') throw new Error('Policy packs are being regenerated; try again later.');
  return index.baselines;
}
export const msPackReport = (directory: string) => source.json<MsPackReport>(`baseline-packs/reports/${directory}.json`);
export const msPackPolicy = (directory: string, file: string) => source.json<PackPolicy>(`baseline-packs/${directory}/${encodeURIComponent(file)}`);

// Community packs: community-packs/<id>/<version>/{manifest.json,policies/*.json}. GitHub raw cannot list a
// folder, so the versions come from one GitHub API tree call (60/h without a token; memoised and ETag-revalidated
// like every other file, and a 304 does not count against that limit).
export type CommunityPackSummary = { id: string; versions: CommunityManifest[] };
const communityTreeUrl = () =>
  `https://api.github.com/repos/${REPO}/git/trees/${encodeURIComponent(`${REF}:community-packs`)}?recursive=1`;

/** Valid packs, newest version first, sorted by title — the same order as the site. A manifest this MCP version
 *  cannot parse (for example a field added after it was published) is counted in `skipped`, not shown. */
export function groupCommunityManifests(entries: Array<{ path: string; data: unknown }>): { packs: CommunityPackSummary[]; skipped: number } {
  const byId = new Map<string, CommunityManifest[]>();
  let skipped = 0;
  for (const { path, data } of entries) {
    const parsed = ManifestSchema.safeParse(data);
    const [id, version] = path.split('/');
    if (!parsed.success || parsed.data.id !== id || parsed.data.version !== version) { skipped++; continue; }
    byId.set(id, [...(byId.get(id) ?? []), parsed.data]);
  }
  const packs = [...byId].map(([id, versions]) => ({
    id,
    versions: versions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.version.localeCompare(a.version)),
  })).sort((a, b) => a.versions[0].title.localeCompare(b.versions[0].title));
  return { packs, skipped };
}

export async function communityPacks() {
  const tree = await source.json<{ tree: Array<{ path: string }> }>(communityTreeUrl());
  const paths = tree.tree.map((t) => t.path).filter((p) => /^[^/]+\/[^/]+\/manifest\.json$/.test(p));
  // allSettled: one manifest raw still serves as 404 (CDN lag right after a merge) is counted as skipped, not fatal.
  const results = await Promise.allSettled(paths.map((path) => source.json<unknown>(`community-packs/${path}`)));
  return groupCommunityManifests(paths.map((path, i) => ({ path, data: results[i].status === 'fulfilled' ? results[i].value : null })));
}

export async function communityPolicy(id: string, version: string, file: string): Promise<CommunityPolicy> {
  return PolicyFileSchema.parse(await source.json<unknown>(`community-packs/${id}/${version}/policies/${file}`));
}
