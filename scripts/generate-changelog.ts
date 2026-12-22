/**
 * generate-changelog.ts
 *
 * Compares data/settings.json (current) against data/settings-previous.json (last run)
 * to detect additions, removals, and changes. Appends results to data/changelog.json.
 * Then copies settings.json → settings-previous.json for next run.
 *
 * Usage:
 *   npx tsx scripts/generate-changelog.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { SettingDefinition, SettingCategory, ChangelogEntry, ChangelogSettingRef, ChangelogChange, ChangelogCategoryRef, ChangelogCategoryChange } from '../src/lib/types';

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const PREVIOUS_FILE = path.join(DATA_DIR, 'settings-previous.json');
const CATEGORIES_FILE = path.join(DATA_DIR, 'categories.json');
const CATEGORIES_PREVIOUS_FILE = path.join(DATA_DIR, 'categories-previous.json');
const CHANGELOG_FILE = path.join(DATA_DIR, 'changelog.json');

/** Hash a setting for quick change detection */
export function hashSetting(s: SettingDefinition): string {
  const relevant = {
    displayName: s.displayName,
    description: s.description,
    helpText: s.helpText,
    categoryId: s.categoryId,
    baseUri: s.baseUri,
    offsetUri: s.offsetUri,
    options: s.options,
    valueDefinition: s.valueDefinition,
    applicability: s.applicability,
  };
  return crypto.createHash('md5').update(JSON.stringify(relevant)).digest('hex');
}

/** Hash a category for quick change detection */
function hashCategory(c: SettingCategory): string {
  const relevant = {
    displayName: c.displayName,
    description: c.description,
    platforms: c.platforms,
    technologies: c.technologies,
    parentCategoryId: c.parentCategoryId,
    settingUsage: c.settingUsage,
  };
  return crypto.createHash('md5').update(JSON.stringify(relevant)).digest('hex');
}

/** Identify which fields changed between two categories */
function diffCategoryFields(
  oldC: SettingCategory,
  newC: SettingCategory,
): Array<{ field: string; oldValue: string; newValue: string }> {
  const fields: Array<keyof SettingCategory> = [
    'displayName', 'description', 'platforms', 'technologies',
    'parentCategoryId', 'settingUsage',
  ];
  const diffs: Array<{ field: string; oldValue: string; newValue: string }> = [];
  for (const f of fields) {
    const oldVal = JSON.stringify(oldC[f] ?? '');
    const newVal = JSON.stringify(newC[f] ?? '');
    if (oldVal !== newVal) {
      diffs.push({ field: f, oldValue: oldVal, newValue: newVal });
    }
  }
  return diffs;
}

/** The option parts that differ, keyed "<option value> <part>"; null means the option or part is absent on that side. */
function diffOptions(oldS: SettingDefinition, newS: SettingDefinition): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const byId = (s: SettingDefinition) => new Map((s.options ?? []).map((o) => [o.itemId, o as unknown as Record<string, unknown>]));
  const oldOptions = byId(oldS);
  const newOptions = byId(newS);
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const itemId of new Set([...oldOptions.keys(), ...newOptions.keys()])) {
    const o = oldOptions.get(itemId);
    const n = newOptions.get(itemId);
    const key = itemId.replace(`${newS.id}_`, '');
    if (!o || !n) {
      before[key] = o ? o.displayName ?? itemId : null;
      after[key] = n ? n.displayName ?? itemId : null;
      continue;
    }
    for (const part of new Set([...Object.keys(o), ...Object.keys(n)])) {
      if (JSON.stringify(o[part] ?? null) === JSON.stringify(n[part] ?? null)) continue;
      before[`${key} ${part}`] = o[part] ?? null;
      after[`${key} ${part}`] = n[part] ?? null;
    }
  }
  return { before, after };
}

/** Identify which fields changed between two settings */
export function diffFields(oldS: SettingDefinition, newS: SettingDefinition): Array<{ field: string; oldValue: string; newValue: string }> {
  const fields: Array<keyof SettingDefinition> = [
    'displayName', 'description', 'helpText',
    'categoryId', 'baseUri', 'offsetUri',
  ];
  const diffs: Array<{ field: string; oldValue: string; newValue: string }> = [];

  for (const f of fields) {
    const oldVal = JSON.stringify(oldS[f] ?? '');
    const newVal = JSON.stringify(newS[f] ?? '');
    if (oldVal !== newVal) {
      diffs.push({ field: f, oldValue: oldVal, newValue: newVal });
    }
  }

  // Check options changes (for choice settings)
  const options = diffOptions(oldS, newS);
  if (Object.keys(options.after).length > 0) {
    diffs.push({ field: 'options', oldValue: JSON.stringify(options.before), newValue: JSON.stringify(options.after) });
  }

  // Check valueDefinition (constraints, format, secret flag) changes
  if (JSON.stringify(oldS.valueDefinition) !== JSON.stringify(newS.valueDefinition)) {
    diffs.push({
      field: 'valueDefinition',
      oldValue: JSON.stringify(oldS.valueDefinition ?? ''),
      newValue: JSON.stringify(newS.valueDefinition ?? ''),
    });
  }

  // Check applicability (OS/platform) changes
  if (JSON.stringify(oldS.applicability) !== JSON.stringify(newS.applicability)) {
    diffs.push({
      field: 'applicability',
      oldValue: JSON.stringify(oldS.applicability ?? ''),
      newValue: JSON.stringify(newS.applicability ?? ''),
    });
  }

  return diffs;
}

type FieldDiff = { field: string; oldValue: string; newValue: string };

/** An options diff holds only the parts that changed in its own run, so two runs are merged part by part. */
function mergeOptionDiffs(earlier: FieldDiff, later: FieldDiff): FieldDiff | null {
  const before = { ...JSON.parse(later.oldValue), ...JSON.parse(earlier.oldValue) } as Record<string, unknown>;
  const after = { ...JSON.parse(earlier.newValue), ...JSON.parse(later.newValue) } as Record<string, unknown>;
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) continue;
    delete before[key];
    delete after[key];
  }
  return Object.keys(after).length > 0 ? { field: 'options', oldValue: JSON.stringify(before), newValue: JSON.stringify(after) } : null;
}

function mergeChangedById<T extends { id: string; fields: FieldDiff[] }>(earlier: T[] = [], later: T[] = []): T[] {
  const byId = new Map<string, T>();
  for (const item of earlier) byId.set(item.id, item);
  for (const item of later) {
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
      continue;
    }
    const fieldMap = new Map<string, FieldDiff>(prev.fields.map((f) => [f.field, f]));
    for (const next of item.fields) {
      const existing = fieldMap.get(next.field);
      if (!existing) fieldMap.set(next.field, next);
      else if (next.field === 'options' && existing.oldValue.startsWith('{')) {
        const options = mergeOptionDiffs(existing, next);
        if (options) fieldMap.set('options', options);
        else fieldMap.delete('options');
      } else if (existing.oldValue === next.newValue) fieldMap.delete(next.field);
      else fieldMap.set(next.field, { field: next.field, oldValue: existing.oldValue, newValue: next.newValue });
    }
    const fields = [...fieldMap.values()];
    if (fields.length > 0) byId.set(item.id, { ...prev, ...item, fields });
    else byId.delete(item.id);
  }
  return [...byId.values()];
}

/** Merge a second run on the same date into the existing entry without losing earlier field diffs. */
export function mergeSameDayEntry(today: ChangelogEntry, incoming: ChangelogEntry): ChangelogEntry {
  // An item added then removed today (or the reverse) is back where the day started, so it is in neither list.
  const mergeRefs = <T extends { id: string }>(a: T[] = [], b: T[] = [], undoneLater: T[] = [], undoneEarlier: T[] = []): T[] => {
    const later = new Set(undoneLater.map((item) => item.id));
    const earlier = new Set(undoneEarlier.map((item) => item.id));
    return [...new Map([...a.filter((item) => !later.has(item.id)), ...b.filter((item) => !earlier.has(item.id))].map((item) => [item.id, item])).values()];
  };
  const categoriesAdded = mergeRefs(today.categoriesAdded, incoming.categoriesAdded, incoming.categoriesRemoved, today.categoriesRemoved);
  const categoriesRemoved = mergeRefs(today.categoriesRemoved, incoming.categoriesRemoved, incoming.categoriesAdded, today.categoriesAdded);
  const categoriesChanged = mergeChangedById(today.categoriesChanged, incoming.categoriesChanged);
  return {
    date: incoming.date,
    added: mergeRefs(today.added, incoming.added, incoming.removed, today.removed),
    removed: mergeRefs(today.removed, incoming.removed, incoming.added, today.added),
    changed: mergeChangedById(today.changed, incoming.changed),
    ...(categoriesAdded.length > 0 && { categoriesAdded }),
    ...(categoriesRemoved.length > 0 && { categoriesRemoved }),
    ...(categoriesChanged.length > 0 && { categoriesChanged }),
  };
}

export function isEmptyEntry(entry: ChangelogEntry): boolean {
  return [entry.added, entry.removed, entry.changed, entry.categoriesAdded, entry.categoriesRemoved, entry.categoriesChanged]
    .every((list) => !list?.length);
}

function main() {
  console.log('Changelog Generator');
  console.log('====================');

  // Load current settings
  if (!fs.existsSync(SETTINGS_FILE)) {
    console.error('Error: data/settings.json not found. Run fetch-settings first.');
    process.exit(1);
  }
  const current: SettingDefinition[] = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
  console.log(`Current settings: ${current.length}`);

  // Load categories for display names
  const categories: SettingCategory[] = fs.existsSync(CATEGORIES_FILE)
    ? JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf-8'))
    : [];
  const categoryMap = new Map(categories.map((c) => [c.id, c.displayName]));

  // Load previous settings (if exists)
  if (!fs.existsSync(PREVIOUS_FILE)) {
    console.log('No previous snapshot found. This is the first run.');
    console.log('Creating initial baseline snapshot (not logged to changelog)...');
    // Also baseline categories
    if (fs.existsSync(CATEGORIES_FILE)) {
      fs.copyFileSync(CATEGORIES_FILE, CATEGORIES_PREVIOUS_FILE);
    }

    // Save current as previous for next time — future runs will diff against this.
    fs.copyFileSync(SETTINGS_FILE, PREVIOUS_FILE);

    // Initialize an empty changelog; the initial bulk load is not a "change".
    if (!fs.existsSync(CHANGELOG_FILE)) {
      fs.writeFileSync(CHANGELOG_FILE, JSON.stringify([], null, 2), 'utf-8');
    }
    console.log(`Baseline established with ${current.length} settings. Only future changes will appear in the changelog.`);
    return;
  }

  const previous: SettingDefinition[] = JSON.parse(fs.readFileSync(PREVIOUS_FILE, 'utf-8'));
  console.log(`Previous settings: ${previous.length}`);

  // Build lookup maps
  const prevMap = new Map<string, SettingDefinition>();
  const prevHashMap = new Map<string, string>();
  for (const s of previous) {
    prevMap.set(s.id, s);
    prevHashMap.set(s.id, hashSetting(s));
  }

  const currMap = new Map<string, SettingDefinition>();
  const currHashMap = new Map<string, string>();
  for (const s of current) {
    currMap.set(s.id, s);
    currHashMap.set(s.id, hashSetting(s));
  }

  // The first snapshot that includes a new settingUsage (e.g. when compliance
  // settings were added to the fetch) would otherwise report that entire
  // catalog as "added". Baseline any usage absent from the previous snapshot
  // for this run only — the next run has it in `previous` and diffs normally.
  const usageOf = (settingUsage?: string) => settingUsage || 'configuration';
  const newUsages = new Set(current.map((s) => usageOf(s.settingUsage)));
  for (const s of previous) newUsages.delete(usageOf(s.settingUsage));
  if (newUsages.size > 0) {
    console.log(`New setting usage(s) in this snapshot — baselining, not logged as added: ${[...newUsages].join(', ')}`);
  }

  // Detect additions
  const added: ChangelogSettingRef[] = [];
  for (const s of current) {
    if (newUsages.has(usageOf(s.settingUsage))) continue;
    if (!prevMap.has(s.id)) {
      added.push({
        id: s.id,
        displayName: s.displayName,
        categoryId: s.categoryId,
        categoryName: categoryMap.get(s.categoryId),
        platform: s.applicability?.platform ?? undefined,
        windowsServer: s.applicability?.windowsSkus?.includes('windowsServer') || undefined,
      });
    }
  }

  // Detect removals
  const removed: ChangelogSettingRef[] = [];
  for (const s of previous) {
    if (!currMap.has(s.id)) {
      removed.push({
        id: s.id,
        displayName: s.displayName,
        categoryId: s.categoryId,
        categoryName: categoryMap.get(s.categoryId),
        platform: s.applicability?.platform ?? undefined,
        windowsServer: s.applicability?.windowsSkus?.includes('windowsServer') || undefined,
      });
    }
  }

  // Detect changes
  const changed: ChangelogChange[] = [];
  for (const s of current) {
    if (prevMap.has(s.id) && prevHashMap.get(s.id) !== currHashMap.get(s.id)) {
      const fields = diffFields(prevMap.get(s.id)!, s);
      if (fields.length > 0) {
        changed.push({
          id: s.id,
          displayName: s.displayName,
          categoryId: s.categoryId,
          categoryName: categoryMap.get(s.categoryId),
          platform: s.applicability?.platform ?? undefined,
          windowsServer: (s.applicability?.windowsSkus?.includes('windowsServer') || prevMap.get(s.id)?.applicability?.windowsSkus?.includes('windowsServer')) || undefined,
          fields,
        });
      }
    }
  }

  // ── Category diffing ──────────────────────────────────────────
  // If no category baseline exists yet, skip diffing and just create the baseline.
  // This mirrors the settings first-run guard and prevents every existing category
  // from being reported as "added" when category tracking is enabled for the first time.
  const hasCategoryBaseline = fs.existsSync(CATEGORIES_PREVIOUS_FILE);
  const previousCategories: SettingCategory[] = hasCategoryBaseline
    ? JSON.parse(fs.readFileSync(CATEGORIES_PREVIOUS_FILE, 'utf-8'))
    : [];

  let categoriesAdded: ChangelogCategoryRef[] = [];
  let categoriesRemoved: ChangelogCategoryRef[] = [];
  let categoriesChanged: ChangelogCategoryChange[] = [];

  if (!hasCategoryBaseline) {
    console.log('No category baseline found — establishing baseline (not logged to changelog).');
  } else {
    const prevCatMap = new Map<string, SettingCategory>();
    const prevCatHashMap = new Map<string, string>();
    for (const c of previousCategories) {
      prevCatMap.set(c.id, c);
      prevCatHashMap.set(c.id, hashCategory(c));
    }
    const currCatHashMap = new Map<string, string>();
    for (const c of categories) currCatHashMap.set(c.id, hashCategory(c));

    // Same one-run baseline as settings, for categories of a newly-added usage.
    const newCatUsages = new Set(categories.map((c) => usageOf(c.settingUsage)));
    for (const c of previousCategories) newCatUsages.delete(usageOf(c.settingUsage));

    for (const c of categories) {
      if (newCatUsages.has(usageOf(c.settingUsage))) continue;
      if (!prevCatMap.has(c.id)) {
        categoriesAdded.push({ id: c.id, displayName: c.displayName, parentCategoryId: c.parentCategoryId });
      }
    }

    const currCatMap = new Map<string, SettingCategory>(categories.map((cc) => [cc.id, cc]));
    for (const c of previousCategories) {
      if (!currCatMap.has(c.id)) {
        categoriesRemoved.push({ id: c.id, displayName: c.displayName, parentCategoryId: c.parentCategoryId });
      }
    }

    for (const c of categories) {
      if (prevCatMap.has(c.id) && prevCatHashMap.get(c.id) !== currCatHashMap.get(c.id)) {
        const fields = diffCategoryFields(prevCatMap.get(c.id)!, c);
        if (fields.length > 0) {
          categoriesChanged.push({ id: c.id, displayName: c.displayName, fields });
        }
      }
    }
  }

  console.log(`  Added:   ${added.length}`);
  console.log(`  Removed: ${removed.length}`);
  console.log(`  Changed: ${changed.length}`);
  console.log(`  Categories added:   ${categoriesAdded.length}`);
  console.log(`  Categories removed: ${categoriesRemoved.length}`);
  console.log(`  Categories changed: ${categoriesChanged.length}`);

  const entry: ChangelogEntry = {
    date: new Date().toISOString().split('T')[0],
    added,
    removed,
    changed,
    ...(categoriesAdded.length > 0 && { categoriesAdded }),
    ...(categoriesRemoved.length > 0 && { categoriesRemoved }),
    ...(categoriesChanged.length > 0 && { categoriesChanged }),
  };

  // Only create entry if there are actual changes
  if (isEmptyEntry(entry)) {
    console.log('No changes detected. Changelog not updated.');
  } else {
    // Load existing changelog and prepend new entry
    const changelog: ChangelogEntry[] = fs.existsSync(CHANGELOG_FILE)
      ? JSON.parse(fs.readFileSync(CHANGELOG_FILE, 'utf-8'))
      : [];

    // A second run on the same day diffs against the first run's snapshot, so
    // it only holds what changed since then — merge it into today's entry so
    // earlier field diffs on the same setting are preserved.
    const today = changelog.find((e) => e.date === entry.date);
    const finalEntry = today ? mergeSameDayEntry(today, entry) : entry;
    const filtered = changelog.filter((e) => e.date !== entry.date);
    if (!isEmptyEntry(finalEntry)) filtered.unshift(finalEntry);

    fs.writeFileSync(CHANGELOG_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
    console.log(`Changelog updated: ${CHANGELOG_FILE}`);
  }

  // Copy current → previous for next run
  fs.copyFileSync(SETTINGS_FILE, PREVIOUS_FILE);
  if (fs.existsSync(CATEGORIES_FILE)) {
    fs.copyFileSync(CATEGORIES_FILE, CATEGORIES_PREVIOUS_FILE);
  }
  console.log('Snapshot updated for next comparison.');
}

if (require.main === module) {
  main();
}
