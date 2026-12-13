import { basePath } from './basePath';
import type { CommunityPackIndex } from './community-constants';
import type { SettingDefinition } from './types';

// Settings catalog data for the community pack editor, written by scripts/build-policy-pack-downloads.ts.
// roots.json lists every root setting usable in a community policy; each root and all of its
// descendants live in one definitions bucket, so loading a root's bucket is enough to edit it.

/** [id, displayName, category index, platforms, technologies] */
export type EditorRoot = [string, string, number, string, string];
export type EditorCatalog = { version: string; categories: string[]; roots: EditorRoot[]; endpointRootIds: string[] };
export type EditorDefinitionIndex = { version: string; packs: Record<string, string> };
type PackIndex = CommunityPackIndex & { editor?: EditorDefinitionIndex };

/** Endpoint profiles also contain MDM-only settings; Sense alone is not a membership test. */
export function isEndpointSecuritySetting(
  setting: { id: string; rootDefinitionId?: string; applicability?: { technologies?: string } },
  endpointRootIds: ReadonlySet<string>,
): boolean {
  return endpointRootIds.has(setting.id) || endpointRootIds.has(setting.rootDefinitionId ?? '') ||
    (setting.applicability?.technologies?.split(',').some((technology) => technology.trim() === 'microsoftSense') ?? false);
}

export const EDITOR_DIRECTORY = 'community-editor';
export const EDITOR_BUCKETS = 64;

export function editorBucket(rootId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < rootId.length; index++) {
    hash ^= rootId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % EDITOR_BUCKETS;
}

/** Prelabel wrappers so editing and validating a pack don't require the picker catalog. */
export function editorDefinition(setting: SettingDefinition, rootCategory?: string): SettingDefinition {
  if (isWrapperGroup(setting)) setting = relabelWrapper(setting, rootCategory);
  const slim = {
    '@odata.type': setting['@odata.type'],
    id: setting.id,
    name: setting.name,
    displayName: setting.displayName,
    description: setting.description || undefined,
    categoryId: setting.categoryId,
    rootDefinitionId: setting.rootDefinitionId || undefined,
    settingUsage: setting.settingUsage || undefined,
    applicability: setting.applicability ? { platform: setting.applicability.platform, technologies: setting.applicability.technologies } : undefined,
    defaultOptionId: setting.defaultOptionId || undefined,
    defaultValue: setting.defaultValue ?? undefined,
    valueDefinition: setting.valueDefinition || undefined,
    childIds: setting.childIds?.length ? setting.childIds : undefined,
    dependedOnBy: setting.dependedOnBy?.length ? setting.dependedOnBy : undefined,
    maximumCount: setting.maximumCount ?? undefined,
    minimumCount: setting.minimumCount ?? undefined,
    options: setting.options?.map((option) => ({
      itemId: option.itemId,
      displayName: option.displayName,
      dependedOnBy: option.dependedOnBy?.length ? option.dependedOnBy : undefined,
    })),
  };
  return JSON.parse(JSON.stringify(slim)) as SettingDefinition;
}

/**
 * True when a group's name is no label for its contents: Graph's synthetic wrapper, a CSP path
 * placeholder ("Provider ID") or a payload key ("com.apple.font") on a group that appears once.
 * The editor shows the category name instead. Repeatable groups keep theirs ("Firewall Rule Name").
 */
export function isWrapperGroup(definition: Pick<SettingDefinition, 'displayName' | 'childIds' | 'maximumCount'>): boolean {
  const name = (definition.displayName ?? '').trim();
  if (name === 'Top Level Setting Group Collection') return true;
  return !!definition.childIds?.length && (definition.maximumCount ?? 1) <= 1 && (/\bid$/i.test(name) || /^[\w-]+(\.[\w-]+)+$/.test(name));
}

/** A wrapper group named after its category. Without a category only the synthetic wrapper changes; it has no name to keep. */
export function relabelWrapper(definition: SettingDefinition, categoryName?: string): SettingDefinition {
  if (!categoryName && definition.displayName !== 'Top Level Setting Group Collection') return definition;
  // The description is dropped because it describes the wrapper node, not the settings inside it.
  return { ...definition, displayName: categoryName || 'Settings group', description: undefined, helpText: undefined };
}

// ─── Browser loader ───────────────────────────────────────────────────────────

let indexRequest: Promise<PackIndex> | null = null;
let catalogRequest: Promise<EditorCatalog> | null = null;
const definitionRequests = new Map<string, Promise<void>>();
const definitions = new Map<string, SettingDefinition>();

async function fetchJson<T>(file: string, cache: RequestCache = 'default'): Promise<T> {
  const response = await fetch(`${basePath}/${file}`, { cache });
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return response.json() as Promise<T>;
}

export function loadEditorCatalog(): Promise<EditorCatalog> {
  catalogRequest ??= fetchJson<EditorCatalog>(`${EDITOR_DIRECTORY}/roots.json`, 'no-cache')
    .then((catalog) => {
      if (!catalog.version || !Array.isArray(catalog.roots) || !Array.isArray(catalog.categories)) throw new Error('Invalid editor catalog.');
      return catalog;
    }).catch((error) => {
      catalogRequest = null;
      throw error;
    });
  return catalogRequest;
}

export function loadEditorIndex(): Promise<PackIndex> {
  indexRequest ??= fetchJson<PackIndex>('community-packs/index.json', 'no-cache')
    .then((index) => {
      if (!Array.isArray(index.packs)) throw new Error('Invalid community pack index.');
      return index;
    }).catch((error) => {
      indexRequest = null;
      throw error;
    });
  return indexRequest;
}

function loadDefinitions(file: string, packVersion?: string): Promise<void> {
  const cached = definitionRequests.get(file);
  if (cached) return cached;
  const request = fetchJson<SettingDefinition[] | { version: string; definitions: SettingDefinition[] }>(`${EDITOR_DIRECTORY}/${file}`)
    .then((data) => {
      if (packVersion && (Array.isArray(data) || data.version !== packVersion)) throw new Error(`Stale ${file}`);
      const list = Array.isArray(data) ? data : data.definitions;
      if (!Array.isArray(list) || list.some((item) => !item?.id || !item['@odata.type'])) throw new Error(`Invalid ${file}`);
      for (const definition of list) definitions.set(definition.id, definition);
    })
    .catch((error) => {
      definitionRequests.delete(file);
      throw error;
    });
  definitionRequests.set(file, request);
  return request;
}

/** Prefer a published pack's subset, then load buckets only for uncovered roots. */
export async function ensureDefinitions(rootIds: Iterable<string>, pack?: string): Promise<void> {
  const ids = [...new Set(rootIds)];
  if (ids.every((id) => definitions.has(id))) return;
  const index = await loadEditorIndex().catch(() => null);
  const editor = index?.editor;
  const version = editor?.version ?? (await loadEditorCatalog()).version;
  const hash = pack && editor?.packs?.[pack];
  if (hash) {
    // A cached index can outlive a deployment. Missing or stale subsets fall back to the same buckets as imports.
    await loadDefinitions(`pack-${hash}.json`, version).catch((error) => {
      console.warn('Loading editor buckets instead of the published subset:', error);
    });
  }
  const buckets = new Set(ids.filter((id) => !definitions.has(id)).map(editorBucket));
  await Promise.all([...buckets].map((bucket) => loadDefinitions(`defs-${bucket}.json?v=${version}`)));
}

export function getDefinition(id: string): SettingDefinition | undefined {
  return definitions.get(id);
}

export function settingName(id?: string) {
  return id ? getDefinition(id)?.displayName || id : '';
}
