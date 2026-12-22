import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { isSearchCache, readSearchCache, writeSearchCache, type CachedSearchIndex } from '../src/lib/search-cache';
import type { SearchIndexEntry, SettingDefinition } from '../src/lib/types';
import { countSearchRoots, type SearchFilters } from '../src/lib/catalog-filters';
import { groupSettings } from '../src/lib/settings-grouping';
import { packSearchIndex, unpackSearchIndex } from '../src/lib/catalog-wire';

const source = readFileSync('src/lib/search.worker.ts', 'utf-8');
const requireWorker = createRequire(resolve('src/lib/search.worker.ts'));
const manifest = JSON.parse(readFileSync('data/search-index-manifest.json', 'utf-8'));
const feed: SearchIndexEntry[] = JSON.parse(readFileSync('public/search-index.json', 'utf-8'));
const packed = JSON.parse(readFileSync('public/search-index-v2.json', 'utf-8'));
const documents = unpackSearchIndex(packed, manifest.documentCount);
const browse: SettingDefinition[] = JSON.parse(readFileSync('public/settings-browse.json', 'utf-8'));
const definitions = new Map(browse.map((entry) => [entry.id, entry]));
assert.deepEqual(documents, feed.map((entry) => {
  const setting = definitions.get(entry.id)!;
  return {
    ...entry, categoryId: setting.categoryId, technologies: setting.applicability?.technologies ?? '',
    rootDefinitionId: setting.rootDefinitionId === entry.id ? '' : setting.rootDefinitionId ?? '',
  };
}));
const code = transpileModule(`${source}\nglobalThis.api = { ensureIndex, runSearch };`, {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

function createWorker(cached?: CachedSearchIndex, unavailable = false, data = documents) {
  let fetches = 0;
  let cacheReads = 0;
  let completeWrite!: (value: CachedSearchIndex) => void;
  const written = new Promise<CachedSearchIndex>((resolveWrite) => { completeWrite = resolveWrite; });
  const context = createContext({
    exports: {}, self: {},
    require: (name: string) => {
      if (name === './search-cache') return {
        readSearchCache: async (_key: string, version: string, count: number) => {
          cacheReads++;
          if (unavailable) throw new Error('Storage unavailable');
          return isSearchCache(cached, version, count) ? cached : null;
        },
        writeSearchCache: async (_key: string, value: CachedSearchIndex) => {
          completeWrite(value);
          if (unavailable) throw new Error('Quota exceeded');
        },
      };
      if (name.endsWith('/search-index-manifest.json')) return { ...manifest, documentCount: data.length };
      return requireWorker(name);
    },
    fetch: async () => {
      fetches++;
      return { ok: true, json: async () => data === documents ? packed : packSearchIndex(data) };
    },
  });
  runInContext(code, context);
  return {
    ensure: () => context.api.ensureIndex(''),
    search: (query: string, limit = 200, filters?: SearchFilters): SearchIndexEntry[] => context.api.runSearch(query, limit, filters).results,
    total: (query: string, limit = 200, filters?: SearchFilters): number => context.api.runSearch(query, limit, filters).total,
    fetches: () => fetches,
    cacheReads: () => cacheReads,
    written,
  };
}

async function main() {
  const cold = createWorker();
  await Promise.all([cold.ensure(), cold.ensure(), cold.ensure()]);
  assert.equal(cold.fetches(), 1);
  assert.equal(cold.cacheReads(), 1);
  const full = await cold.written;
  assert.ok(isSearchCache(full, full.version, documents.length));
  assert.equal(full.chunks.length, 13);

  const warm = createWorker(full);
  await Promise.all([warm.ensure(), warm.ensure()]);
  assert.equal(warm.fetches(), 0);
  const queries = ['defender', 'device', 'allow', 'password length', 'windows defender, antivirus', 'DEVICE', '  windows  defender  ', ' , , ', 'unlikely-no-match-398475', 'allow,allow', 'a', 'Wi-Fi', 'block usb', './Device/Vendor/MSFT'];
  for (const query of queries) {
    for (const limit of [1, 50, 200]) assert.equal(JSON.stringify(warm.search(query, limit)), JSON.stringify(cold.search(query, limit)));
    for (const hits of Map.groupBy(cold.search(query), (doc) => doc.categoryId).values()) {
      assert.equal(countSearchRoots(hits), groupSettings(hits.map((hit) => definitions.get(hit.id)!)).rootSettings.length);
    }
  }
  // The limit must cut the ranked list, not the list before it is ranked.
  for (const query of ['windows', 'device', 'allow']) {
    const everything = cold.search(query, documents.length);
    assert.ok(everything.length > 200);
    assert.equal(JSON.stringify(cold.search(query, 200)), JSON.stringify(everything.slice(0, 200)), `best 200 for "${query}"`);
    assert.equal(cold.total(query, 200), everything.length);
  }
  console.log('Cold/warm ranking parity: 42 query/limit combinations; one cold download, zero warm downloads');

  const fixture = [...cold.search('defender', 12), ...cold.search('password', 12)];
  const seed = createWorker(undefined, false, fixture);
  await seed.ensure();
  const saved = await seed.written;
  assert.ok(isSearchCache(saved, full.version, fixture.length));
  const expected = seed.search('defender');
  assert.ok(expected.length > 0);
  const valid = createWorker(saved, false, fixture);
  await valid.ensure();
  assert.equal(valid.fetches(), 0);
  const badCaches = [
    { ...saved, version: 'old-version' },
    { ...saved, documents: saved.documents.slice(1) },
    { ...saved, chunks: saved.chunks.slice(1) },
    { ...saved, chunks: saved.chunks.map(([key, value]): [string, string] => [key, key === 'displayName.map' ? '{invalid' : value]) },
    { ...saved, chunks: saved.chunks.map(([key, value]): [string, string] => [key, key === 'displayName.map' ? 'null' : value]) },
    { ...saved, chunks: saved.chunks.map(([key, value]): [string, string] => [key, key === 'reg' ? '{}' : value]) },
  ];
  for (const badCache of badCaches) {
    const recovered = createWorker(badCache, false, fixture);
    await recovered.ensure();
    assert.equal(recovered.fetches(), 1);
    assert.equal(JSON.stringify(recovered.search('defender')), JSON.stringify(expected));
    await recovered.written;
  }
  const unavailable = createWorker(undefined, true, fixture);
  await unavailable.ensure();
  assert.equal(unavailable.fetches(), 1);
  assert.equal(JSON.stringify(unavailable.search('defender')), JSON.stringify(expected));
  await unavailable.written;
  assert.equal(await readSearchCache('', saved.version, fixture.length), null);
  await writeSearchCache('', saved);
  console.log('Stale, incomplete, corrupt and unavailable caches rebuild successfully; failed storage does not break search');

  const names = ['Other setting', 'MyPasswordValue', 'Require password', 'Password length', 'Password'];
  const small = names.map((displayName, position) => ({ ...documents[0], id: `check-${position}`, displayName, description: 'password', keywords: 'password', categoryName: 'Check' }));
  const ranking = createWorker(undefined, false, small);
  await ranking.ensure();
  assert.equal(JSON.stringify(ranking.search('password').map((setting) => setting.id)), JSON.stringify(['check-4', 'check-3', 'check-2', 'check-1', 'check-0']));
  assert.equal(ranking.search(' , ').length, 0);
  const scopedDocuments = Array.from({ length: 205 }, (_, i) => ({
    ...documents[0], id: `scoped-${i}`, displayName: `Password ${i}${i === 204 ? ' (Deprecated)' : ''}`,
    categoryId: i < 204 ? 'other' : 'target', platform: i === 204 ? 'aosp,iOS' : 'windows10',
    rootDefinitionId: i === 204 ? 'eligible-parent' : '', technologies: i === 203 ? 'mdm,microsoftSense' : 'mdm',
  }));
  const scoped = createWorker(undefined, false, scopedDocuments);
  await scoped.ensure();
  assert.equal(scoped.search('password', 1, { categoryIds: ['target'] })[0]?.id, 'scoped-204');
  assert.equal(scoped.search('password', 1, { categoryIds: ['missing'] }).length, 0);
  assert.equal(scoped.search('password', 1, { platforms: ['android'] })[0]?.id, 'scoped-204');
  assert.equal(scoped.search('password', 1, { deprecatedOnly: true })[0]?.id, 'scoped-204');
  assert.equal(scoped.search('password', 1, { endpointRootIds: ['eligible-parent'], platforms: ['android'] })[0]?.id, 'scoped-204');
  assert.equal(scoped.search('password', 1, { endpointRootIds: [] })[0]?.id, 'scoped-203');
  assert.equal(scoped.search('password', 1, { platforms: ['windows10'], deprecatedOnly: true }).length, 0);
  assert.equal(scoped.search('scoped-204', 1, { platforms: ['linux'] }).length, 0);
  assert.equal(scoped.search('password', 1).length, 1);
  await scoped.written;
  await ranking.written;
  console.log('Relevance order: exact, prefix, word, substring, then non-title matches');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});