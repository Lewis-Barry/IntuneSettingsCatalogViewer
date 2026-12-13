import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepare, probe, verify } from './pages.mjs';

test('the Pages marker identifies the committed revision, homepage and runtime asset', async (t) => {
  const root = mkdtempSync(join(process.cwd(), '.pages-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const revision = 'b'.repeat(40);
  const files = {
    '.next/BUILD_ID': 'this-build',
    'out/index.html': '<html>this-build</html>',
    'out/filter-counts.json': '{"counts":[1,2]}',
    'out/settings-browse.json': 'build only',
    'public/settings-browse.json': 'build only',
  };
  for (const directory of ['out', '.next', 'public']) mkdirSync(join(root, directory));
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(root, name), contents);
  const marker = prepare(revision, root);
  assert.equal(readFileSync(join(root, 'out/revision.json'), 'utf8'), marker);
  assert.equal(JSON.parse(marker).revision, revision);
  assert.equal(existsSync(join(root, 'out/settings-browse.json')), false);
  assert.equal(readFileSync(join(root, 'public/settings-browse.json'), 'utf8'), 'build only');

  const request = async (url) => {
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!url.searchParams.has('probe') && file === 'revision.json') return new Response('old revision');
    return new Response(readFileSync(join(root, 'out', file)));
  };
  const summary = join(root, 'summary');
  const warning = t.mock.method(console, 'warn', () => {});
  await verify({ MARKER: marker, PUBLISHED_AT: Date.now() / 1000, GITHUB_STEP_SUMMARY: summary }, request);
  assert.match(warning.mock.calls[0].arguments[0], /::warning::.*revision.json/);
  assert.match(readFileSync(summary, 'utf8'), /normal: \/revision.json: stale.*cache-busted: OK/);
  writeFileSync(join(root, 'out/index.html'), '<html>old build</html>');
  writeFileSync(join(root, 'out/filter-counts.json'), '{}');
  const errors = await probe(marker, 'bust', request);
  assert.equal(errors.length, 2);
  assert.match(errors.join(), /filter-counts.json/);
});
