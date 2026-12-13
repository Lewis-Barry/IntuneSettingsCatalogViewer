import type { SearchIndexEntry, SettingScope } from './types';

// Keep similar paths (including device/user pairs) in the same gzip window.
// Restore Graph order before indexing or grouping: it breaks ranking and label ties.
export function packByPath<T extends { id: string }>(items: T[]) {
  const keys = items.map(({ id }) => id.replace(/^(user|device)_/, ''));
  const order = items.map((_, i) => i).sort((a, b) => keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0);
  return { settings: order.map((i) => items[i]), order };
}

export function restoreOrder<T>(settings: T[], order: number[]): T[] {
  if (order.length !== settings.length) throw new Error('Incomplete catalog ordering');
  const restored = new Array<T>(settings.length);
  order.forEach((index, i) => {
    if (!Number.isInteger(index) || index < 0 || index >= settings.length || index in restored) {
      throw new Error('Invalid catalog ordering');
    }
    restored[index] = settings[i];
  });
  return restored;
}

// Definition IDs are unique; the other strings recur across platforms and scopes.
interface PackedIndex {
  strings: string[];
  order: number[];
  rows: [string, number, number, number, number, number, SettingScope, number, number, number, number][];
}

export function packSearchIndex(entries: SearchIndexEntry[]): PackedIndex {
  const dictionary = new Map<string, number>();
  function key(text: string) {
    const existing = dictionary.get(text);
    if (existing !== undefined) return existing;
    const index = dictionary.size;
    dictionary.set(text, index);
    return index;
  }
  const { settings, order } = packByPath(entries);
  const rows: PackedIndex['rows'] = settings.map((doc) => [
    doc.id, key(doc.displayName), key(doc.description), key(doc.keywords), key(doc.categoryId),
    key(doc.categoryName), doc.scope, key(doc.platform), key(doc.settingType),
    key(doc.rootDefinitionId ?? ''), key(doc.technologies ?? ''),
  ]);
  return { strings: [...dictionary.keys()], rows, order };
}

export function unpackSearchIndex({ strings, rows, order }: PackedIndex, count: number): SearchIndexEntry[] {
  if (rows.length !== count) throw new Error('Incomplete search index');
  const text = (id: number) => {
    if (typeof strings[id] !== 'string') throw new Error('Invalid search dictionary entry');
    return strings[id];
  };
  return restoreOrder(rows, order).map(([id, name, description, keywords, category, label, scope, platform, type, root, tech]) => ({
    id, displayName: text(name), description: text(description), keywords: text(keywords),
    categoryId: text(category), categoryName: text(label), scope, platform: text(platform), settingType: text(type),
    rootDefinitionId: text(root), technologies: text(tech),
  }));
}
