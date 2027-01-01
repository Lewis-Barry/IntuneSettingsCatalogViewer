import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { selectChecks } from './check-selection.mjs';

test('selects a check and its transitive dependencies without selecting unrelated checks', () => {
  const selected = selectChecks(['src/lib/oib-diff.ts']);
  assert.ok(selected.checks.includes('check-oib-diff'));
  assert.ok(!selected.checks.includes('check-compliance'));
  assert.equal(selected.site, true);
  assert.equal(selected.mcp, true);
});

test('recognizes the worker loaded as text and directly changed checks', () => {
  assert.ok(selectChecks(['src/lib/search.worker.ts']).checks.includes('check-search-worker'));
  assert.ok(selectChecks(['src/lib/policy-pack-combine.ts']).checks.includes('check-policy-pack-combine'));
  assert.deepEqual(selectChecks(['scripts/custom-baseline-check.ts']).checks, ['check-custom-baseline']);
  assert.ok(selectChecks(['mcp/endpoint-policy-check.ts']).checks.includes('check-endpoint-policy'));
  assert.ok(selectChecks(['mcp/tools/create-policy.ts']).checks.includes('check-endpoint-policy'));
  assert.ok(selectChecks(['src/lib/endpoint-template.ts']).checks.includes('check-endpoint-policy'));
});

test('selects conservatively for data and build configuration', () => {
  assert.equal(selectChecks(['data/settings.json']).checks.length, 21);
  assert.equal(selectChecks(['package-lock.json']).checks.length, 21);
  assert.equal(selectChecks(['tailwind.config.js']).checks.length, 21);
  assert.ok(selectChecks(['baseline-packs/index.json']).checks.includes('check-baseline-pack'));
  assert.equal(selectChecks(['baseline-packs/index.json']).site, true);
  assert.equal(selectChecks(['postcss.config.js']).site, true);
  assert.equal(selectChecks(['mcp/tools/settings.ts']).mcp, true);
  assert.ok(selectChecks(['src/app/new-feature/page.tsx']).checks.includes('check-mcp-coverage'));
  assert.ok(selectChecks(['src/pages/new-route.tsx']).checks.includes('check-mcp-coverage'));
  assert.ok(!selectChecks(['src/pages/_app.tsx']).checks.includes('check-mcp-coverage'));
  for (const file of ['mcp/tools/packs.ts', 'mcp/server.ts', 'mcp/list-tools.ts']) {
    assert.ok(selectChecks([file]).checks.includes('check-mcp-coverage'), file);
  }
  assert.ok(!selectChecks(['src/components/SearchBar.tsx']).checks.includes('check-mcp-coverage'));
  assert.equal(selectChecks(['README.md']).site, false);
  assert.deepEqual(selectChecks(['README.md']).checks, []);
  assert.equal(selectChecks(['baseline-packs/README.md']).site, false);
  assert.deepEqual(selectChecks(['baseline-packs/README.md']).checks, []);
  assert.ok(selectChecks(['community-packs/example/1.0/manifest.json']).checks.includes('check-community-packs'));
  assert.equal(selectChecks(['community-packs/example/1.0/manifest.json']).site, true);
  assert.ok(selectChecks(['community-submit/src/index.ts']).checks.includes('check-community-submit'));
  assert.equal(selectChecks(['community-submit/src/index.ts']).selection, true);
});

test('selection works before ignored generated manifests exist', () => {
  const fileExists = ts.sys.fileExists;
  ts.sys.fileExists = (file) => file.endsWith('-manifest.json') ? false : fileExists(file);
  try {
    assert.ok(selectChecks(['src/lib/search.worker.ts']).checks.includes('check-search-worker'));
  } finally {
    ts.sys.fileExists = fileExists;
  }
});

test('the browser benchmark requires an export and runs only for relevant changes', () => {
  for (const file of ['tests/performance.mjs', 'tests/serve-export.mjs', 'src/lib/search.worker.ts', 'src/components/ChangelogViewer.tsx']) {
    const selected = selectChecks([file]);
    assert.ok(selected.benchmark && selected.site && selected.dataBuild, file);
  }
  assert.equal(selectChecks(['src/app/mcp/page.tsx']).benchmark, false);
  assert.equal(selectChecks(['mcp/tools/settings.ts']).benchmark, false);
});
