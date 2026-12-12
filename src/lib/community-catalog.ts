import { basePath } from './basePath';
import type { SettingDefinition } from './types';

// Settings catalog data for the community pack editor, written by scripts/build-policy-pack-downloads.ts.
// roots.json lists every root setting usable in a community policy; each root and all of its
// descendants live in one definitions bucket, so loading a root's bucket is enough to edit it.

/** [id, displayName, category index, platforms, technologies] */
export type EditorRoot = [string, string, number, string, string];
export type EditorCatalog = { version: string; categories: string[]; roots: EditorRoot[]; endpointRootIds: string[] };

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

/** Fields the editor and validator need. Everything else is dropped to keep buckets small. */
export function editorDefinition(setting: SettingDefinition): SettingDefinition {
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

let catalogRequest: Promise<EditorCatalog> | null = null;
const bucketRequests = new Map<number, Promise<void>>();
const definitions = new Map<string, SettingDefinition>();

async function fetchJson<T>(file: string): Promise<T> {
  const response = await fetch(`${basePath}/${file}`);
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return response.json() as Promise<T>;
}

export function loadEditorCatalog(): Promise<EditorCatalog> {
  catalogRequest ??= fetchJson<EditorCatalog>(`${EDITOR_DIRECTORY}/roots.json`).catch((error) => {
    catalogRequest = null;
    throw error;
  });
  return catalogRequest;
}

/** Loads the definition buckets for these root ids. Unknown ids are ignored. */
export async function ensureDefinitions(rootIds: Iterable<string>): Promise<void> {
  const catalog = await loadEditorCatalog();
  const buckets = new Set([...rootIds].map(editorBucket));
  await Promise.all([...buckets].map((bucket) => {
    let request = bucketRequests.get(bucket);
    if (!request) {
      request = fetchJson<SettingDefinition[]>(`${EDITOR_DIRECTORY}/defs-${bucket}.json?v=${catalog.version}`)
        .then((list) => {
          for (const definition of list) {
            const root = isWrapperGroup(definition) && catalog.roots.find(([id]) => id === definition.id);
            const name = root && catalog.categories[root[2]]?.split(' › ').at(-1);
            // Only top-level groups are in roots, so a nested group keeps its name unless it is the synthetic wrapper.
            definitions.set(definition.id, isWrapperGroup(definition) ? relabelWrapper(definition, name || undefined) : definition);
          }
        })
        .catch((error) => {
          bucketRequests.delete(bucket);
          throw error;
        });
      bucketRequests.set(bucket, request);
    }
    return request;
  }));
}

export function getDefinition(id: string): SettingDefinition | undefined {
  return definitions.get(id);
}
