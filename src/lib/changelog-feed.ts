import type { ChangelogSettingRef, ChangelogSettingSummary, SettingCategory } from './types';
import { getCspPath } from './settings-grouping';
import { cleanValue, hasWindowsServerApplicability } from './changelog-export';

/** Only the fields the changelog needs — the page strips the rest. */
export type ChangelogCategory = Pick<SettingCategory, 'id' | 'displayName' | 'parentCategoryId' | 'rootCategoryId'>;

export type ActionType = 'added' | 'removed' | 'changed';
export type EntityType = 'setting' | 'category';

export interface ChangeFeedItem {
  key: string;
  date: string;
  action: ActionType;
  entity: EntityType;
  title: string;
  settingId?: string;
  groupTitle?: string;
  children?: ChangeFeedItem[];
  categoryId?: string;
  categoryName?: string;
  hotspotCategory?: string;
  contextLabel?: string;
  contextDetail?: string;
  platform?: string;
  windowsServer?: boolean;
  setting?: ChangelogSettingSummary;
  fields?: Array<{ field: string; oldValue: string; newValue: string }>;
  /** Lowercased search text, precomputed once in the feedItems memo. */
  haystack?: string;
}

export interface TaxonomySummary {
  total: number;
  added: number;
  changed: number;
  removed: number;
  moved: number;
  settings: number;
  moveGroups: Array<{ label: string; count: number }>;
  addGroups: Array<{ label: string; count: number }>;
}

const CANONICAL_PLATFORMS = new Set(['windows10', 'macOS', 'iOS', 'android', 'linux']);

export function relativeDayLabel(date: string | null): string {
  if (!date) return 'No changes yet';
  const diffDays = Math.floor((Date.now() - new Date(date + 'T00:00:00').getTime()) / 86_400_000);
  if (diffDays <= 0) return 'Today'; // entry dates are UTC, so west of UTC this can be -1
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffDays < 30) {
    const weeks = Math.floor(diffDays / 7);
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
  }
  const months = Math.floor(diffDays / 30);
  return months === 1 ? '1 month ago' : `${months} months ago`;
}

export function buildHaystack(item: ChangeFeedItem): string {
  return [
    item.title,
    item.groupTitle,
    item.hotspotCategory,
    item.categoryName,
    item.contextLabel,
    item.contextDetail,
    item.platform,
    item.date,
    getSettingSearchText(item.setting),
    item.fields?.map((f) => `${f.field} ${f.oldValue} ${f.newValue}`).join(' '),
  ].filter(Boolean).join(' ').toLowerCase();
}

export function getSettingGroupTitle(
  setting: ChangelogSettingSummary | undefined,
  settingsById: Map<string, ChangelogSettingSummary>,
): string | undefined {
  if (!setting?.rootDefinitionId || setting.rootDefinitionId === setting.id) return undefined;
  return settingsById.get(setting.rootDefinitionId)?.displayName;
}

export function groupRelatedFeedItems(
  items: ChangeFeedItem[],
  settingsById: Map<string, ChangelogSettingSummary>,
): ChangeFeedItem[] {
  const settingItems = items.filter((item) => item.entity === 'setting' && item.settingId);
  const itemIds = new Set(settingItems.map((item) => item.settingId!));

  const getRootId = (item: ChangeFeedItem): string | undefined => {
    if (!item.settingId) return undefined;
    const rootDefinitionId = settingsById.get(item.settingId)?.rootDefinitionId;
    if (rootDefinitionId) return rootDefinitionId;

    return longestPrefixId(item.settingId, (id) => itemIds.has(id)) ?? item.settingId;
  };

  const groups = new Map<string, { rootId: string; members: ChangeFeedItem[]; hasChild: boolean }>();
  for (const item of settingItems) {
    const rootId = getRootId(item);
    if (!rootId) continue;
    const key = [item.date, item.action, item.categoryId ?? '', rootId].join('\u001f');
    const group = groups.get(key) ?? { rootId, members: [], hasChild: false };
    group.members.push(item);
    if (item.settingId !== rootId) group.hasChild = true;
    groups.set(key, group);
  }

  const groupByItemKey = new Map<string, { key: string; rootId: string; members: ChangeFeedItem[] }>();
  for (const [key, group] of groups) {
    if (group.members.length < 2 || !group.hasChild) continue;
    group.members.forEach((member) => groupByItemKey.set(member.key, { key, ...group }));
  }

  const emittedGroups = new Set<string>();
  const result: ChangeFeedItem[] = [];
  for (const item of items) {
    const group = groupByItemKey.get(item.key);
    if (!group) {
      result.push(item);
      continue;
    }
    if (emittedGroups.has(group.key)) continue;
    emittedGroups.add(group.key);

    const parent = group.members.find((member) => member.settingId === group.rootId);
    const children = group.members.filter((member) => member.settingId !== group.rootId);
    const rootSetting = settingsById.get(group.rootId);
    const source = parent ?? group.members[0];
    result.push({
      ...source,
      key: `${source.date}:${source.action}:setting-group:${group.rootId}`,
      settingId: group.rootId,
      title: rootSetting?.displayName ?? parent?.title ?? source.groupTitle ?? source.title,
      groupTitle: rootSetting?.displayName ?? source.groupTitle,
      contextLabel: (() => {
        const labels = new Set(group.members.map((member) => member.contextLabel).filter(Boolean));
        return labels.size > 1 ? 'Windows Server applicability changed' : [...labels][0];
      })(),
      platform: group.members.reduce<string | undefined>(
        (platforms, member) => mergePlatformLists(platforms, member.platform),
        undefined,
      ),
      setting: rootSetting,
      fields: undefined,
      children,
    });
  }

  return result;
}

export function getSettingSearchText(setting?: ChangelogSettingSummary): string {
  if (!setting) return '';

  // Note: option-level text isn't searchable on the changelog page since
  // options are excluded from the initial payload (lazy-fetched on expand).
  return [
    setting.displayName,
    setting.name,
    setting.description,
    setting.helpText,
    setting.applicability?.technologies,
    setting.defaultValue === undefined ? undefined : String(setting.defaultValue),
    getCspPath(setting),
  ].filter(Boolean).join(' ');
}

export function dedupeSettingRefs<T extends ChangelogSettingRef>(
  refs: T[],
  settingsById: Map<string, ChangelogSettingSummary>,
): T[] {
  const refsById = new Map(refs.map((ref) => [ref.id, ref]));
  const withoutChildren = refs.filter((ref) => {
    const parent = getDuplicateParentRef(ref, refsById, settingsById);
    return !parent || !hasSameFeedIdentity(ref, parent);
  });

  const merged = new Map<string, T>();
  for (const ref of withoutChildren) {
    const key = getEquivalentSettingKey(ref, settingsById);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...ref });
      continue;
    }

    existing.platform = mergePlatformLists(existing.platform, ref.platform);
  }

  return Array.from(merged.values());
}

function getDuplicateParentRef<T extends ChangelogSettingRef>(
  ref: T,
  refsById: Map<string, T>,
  settingsById: Map<string, ChangelogSettingSummary>,
): T | undefined {
  const rootDefinitionId = settingsById.get(ref.id)?.rootDefinitionId;
  if (rootDefinitionId && rootDefinitionId !== ref.id) {
    const parent = refsById.get(rootDefinitionId);
    if (parent) return parent;
  }

  const parentId = longestPrefixId(ref.id, (id) => refsById.has(id));
  return parentId ? refsById.get(parentId) : undefined;
}

/** Longest known id that `id` extends with `_…`. Walks the id's own `_` positions
 *  instead of scanning every known id (one changelog day can hold ~4,000 refs). */
function longestPrefixId(id: string, has: (candidate: string) => boolean): string | undefined {
  for (let i = id.lastIndexOf('_'); i > 0; i = id.lastIndexOf('_', i - 1)) {
    const candidate = id.slice(0, i);
    if (has(candidate)) return candidate;
  }
  return undefined;
}

function hasSameFeedIdentity(a: ChangelogSettingRef, b: ChangelogSettingRef): boolean {
  return (
    hasWindowsServerApplicability(a) === hasWindowsServerApplicability(b) &&
    a.displayName === b.displayName &&
    a.categoryId === b.categoryId &&
    (a.categoryName ?? '') === (b.categoryName ?? '')
  );
}

function getEquivalentSettingKey(
  ref: ChangelogSettingRef,
  settingsById: Map<string, ChangelogSettingSummary>,
): string {
  const setting = settingsById.get(ref.id);
  const fields = 'fields' in ref && Array.isArray(ref.fields)
    ? ref.fields
        .map((field) => [
          normalizeIdentityText(field.field),
          normalizeIdentityText(field.oldValue),
          normalizeIdentityText(field.newValue),
        ].join('\u001f'))
        .sort()
        .join('\u001e')
    : '';

  return [
    normalizeIdentityText(ref.displayName),
    ref.categoryId,
    normalizeIdentityText(ref.categoryName),
    normalizeIdentityText(setting?.name),
    normalizeIdentityDescription(setting?.description),
    normalizeIdentityText(setting?.helpText),
    String(hasWindowsServerApplicability(ref)),
    fields,
  ].join('\u001f');
}

function normalizeIdentityText(value?: string | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeIdentityDescription(value?: string | null): string {
  return normalizeIdentityText(value).replace(/\s*Example value:\s*.*$/i, '').trim();
}

export function mergePlatformLists(a?: string, b?: string): string | undefined {
  const raw = [a, b]
    .filter(Boolean)
    .flatMap((platform) => platform!.split(',').map((p) => p.trim()).filter(Boolean));
  if (raw.length === 0) return undefined;

  const byKey = new Map<string, string>();
  for (const platform of raw) {
    const key = normalizePlatformKey(platform) ?? platform;
    if (!byKey.has(key)) byKey.set(key, platform);
  }

  return Array.from(byKey.entries())
    .map(([key, label]) => (CANONICAL_PLATFORMS.has(key) ? key : label))
    .join(',');
}

/** Normalize a raw platform string to its canonical icon key */
export function normalizePlatformKey(p: string): string | null {
  if (p === 'iOS') return 'iOS';
  if (p === 'macOS') return 'macOS';
  if (p.startsWith('windows')) return 'windows10';
  if (p.startsWith('android') || p === 'aosp' || p === 'androidEnterprise') return 'android';
  if (p === 'linux') return 'linux';
  return null;
}

export function getPlatformKeys(platform?: string): string[] {
  if (!platform) return [];

  const seen = new Set<string>();
  const keys: string[] = [];
  platform.split(',').map((p) => p.trim()).filter(Boolean).forEach((p) => {
    const key = normalizePlatformKey(p);
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  });

  return keys;
}

export function matchesSelectedPlatforms(item: ChangeFeedItem, selectedPlatforms: string[]): boolean {
  const keys = getPlatformKeys(item.platform);
  return selectedPlatforms.some((platform) => platform === 'windowsServer' ? item.windowsServer : keys.includes(platform));
}

export function formatDate(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(date + 'T00:00:00').toLocaleDateString('en-US', options);
}

export function formatMonth(month: string, options?: { month?: 'short' | 'long'; includeYear?: boolean }): string {
  const monthStyle = options?.month ?? 'long';
  const includeYear = options?.includeYear ?? false;
  return new Date(`${month}-01T00:00:00`).toLocaleDateString('en-US', {
    month: monthStyle,
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

export function buildCategoryRollupMap(categoriesById: Map<string, ChangelogCategory>): Map<string, string> {
  const rollups = new Map<string, string>();

  for (const category of categoriesById.values()) {
    const root = category.rootCategoryId ? categoriesById.get(category.rootCategoryId) : undefined;
    if (root?.displayName) {
      rollups.set(category.id, root.displayName);
      continue;
    }

    let current = category;
    const seen = new Set<string>();
    while (current.parentCategoryId && current.parentCategoryId !== current.id && !seen.has(current.parentCategoryId)) {
      seen.add(current.parentCategoryId);
      const parent = categoriesById.get(current.parentCategoryId);
      if (!parent) break;
      current = parent;
    }

    rollups.set(category.id, current.displayName || category.displayName);
  }

  return rollups;
}

export function getHotspotCategory(categoryId: string | undefined, categoryName: string | undefined, rollups: Map<string, string>): string | undefined {
  if (!categoryId) return categoryName;
  return rollups.get(categoryId) ?? categoryName;
}

export function buildTaxonomySummary(items: ChangeFeedItem[]): TaxonomySummary {
  const moveCounts = new Map<string, number>();
  const addCounts = new Map<string, number>();
  let added = 0;
  let changed = 0;
  let removed = 0;
  let moved = 0;
  let settings = 0;

  for (const item of items) {
    if (item.entity === 'setting') {
      settings += 1;
      continue;
    }

    if (item.action === 'added') {
      added += 1;
      const label = item.contextLabel?.replace(/^Added under\s+/i, '');
      if (label) addCounts.set(label, (addCounts.get(label) ?? 0) + 1);
    } else if (item.action === 'removed') {
      removed += 1;
    } else {
      changed += 1;
      if (item.contextLabel?.startsWith('Moved from ')) {
        moved += 1;
        const label = item.contextLabel.replace(/^Moved from\s+/i, '').replace(/\s+to\s+/i, ' to ');
        moveCounts.set(label, (moveCounts.get(label) ?? 0) + 1);
      }
    }
  }

  const toSortedGroups = (counts: Map<string, number>) => Array.from(counts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    total: added + changed + removed,
    added,
    changed,
    removed,
    moved,
    settings,
    moveGroups: toSortedGroups(moveCounts),
    addGroups: toSortedGroups(addCounts),
  };
}

export function getCategoryPath(categoryId: string | undefined, categoriesById: Map<string, ChangelogCategory>): string | undefined {
  if (!categoryId) return undefined;
  const category = categoriesById.get(categoryId);
  if (!category) return undefined;

  const chain: string[] = [];
  const seen = new Set<string>();
  let current: ChangelogCategory | undefined = category;

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.displayName) chain.unshift(current.displayName);
    if (!current.parentCategoryId || current.parentCategoryId === current.id || isEmptyCategoryId(current.parentCategoryId)) break;
    current = categoriesById.get(current.parentCategoryId);
  }

  return chain.length > 0 ? chain.join(' > ') : undefined;
}

export function enrichCategoryFields(fields: Array<{ field: string; oldValue: string; newValue: string }>, categoriesById: Map<string, ChangelogCategory>) {
  return fields.map((field) => {
    if (field.field !== 'parentCategoryId') return field;

    return {
      ...field,
      field: 'Parent category',
      oldValue: formatCategoryReference(field.oldValue, categoriesById) ?? cleanValue(field.oldValue),
      newValue: formatCategoryReference(field.newValue, categoriesById) ?? cleanValue(field.newValue),
    };
  });
}

export function getCategoryChangeSummary(fields: Array<{ field: string; oldValue: string; newValue: string }>, categoriesById: Map<string, ChangelogCategory>): string | undefined {
  const parentChange = fields.find((field) => field.field === 'parentCategoryId');
  if (!parentChange) return undefined;

  const oldParent = formatCategoryReference(parentChange.oldValue, categoriesById) ?? cleanValue(parentChange.oldValue);
  const newParent = formatCategoryReference(parentChange.newValue, categoriesById) ?? cleanValue(parentChange.newValue);
  return `Moved from ${oldParent} to ${newParent}`;
}

export function formatCategoryReference(value: string | undefined, categoriesById: Map<string, ChangelogCategory>): string | undefined {
  if (!value) return undefined;
  const id = cleanValue(value);
  if (isEmptyCategoryId(id)) return 'Top level';
  const category = categoriesById.get(id);
  if (category?.displayName) return category.displayName;
  if (/^[0-9a-f-]{36}$/i.test(id)) return `Unknown category (${id.slice(0, 8)})`;
  return id;
}

export function isEmptyCategoryId(value: string): boolean {
  return value === '00000000-0000-0000-0000-000000000000';
}

export function getInlineChange(oldValue: string, newValue: string) {
  if (oldValue === newValue) {
    return {
      before: oldValue,
      changedOld: '',
      changedNew: '',
      after: '',
    };
  }

  let start = 0;
  const minLength = Math.min(oldValue.length, newValue.length);
  while (start < minLength && oldValue[start] === newValue[start]) {
    start += 1;
  }

  let oldEnd = oldValue.length - 1;
  let newEnd = newValue.length - 1;
  while (oldEnd >= start && newEnd >= start && oldValue[oldEnd] === newValue[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const before = oldValue.slice(0, start);
  const changedOld = oldValue.slice(start, oldEnd + 1);
  const changedNew = newValue.slice(start, newEnd + 1);
  const after = oldValue.slice(oldEnd + 1);

  // Keep long unchanged context concise so the changed region stands out.
  const contextLimit = 120;
  const beforeClipped = before.length > contextLimit ? `...${before.slice(before.length - contextLimit)}` : before;
  const afterClipped = after.length > contextLimit ? `${after.slice(0, contextLimit)}...` : after;

  return {
    before: beforeClipped,
    changedOld,
    changedNew,
    after: afterClipped,
  };
}
