import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import { source } from './source.ts';
import { combinePolicyPacks, getPolicyPack, listPolicyPacks } from './tools/packs.ts';
import type { CommunityManifest } from '../src/lib/community-pack.ts';

const fixture = (path: string) => JSON.parse(readFileSync(new URL(
  `../scripts/fixtures/community-packs/cyber-essentials-example/2026.1/${path}`, import.meta.url), 'utf8'));
const manifest: CommunityManifest = fixture('manifest.json');
const pack = manifest.id;
const other = 'another-pack';
const valid = { ...manifest, id: other, platforms: [...manifest.platforms].reverse() };
const [first, ...rest] = manifest.policies;
const original = fixture(`policies/${first.file}`);
let policy = original;
let current = manifest;
let policyReads = 0;
mock.method(source, 'json', async (path: string) => {
  if (path === 'baseline-packs/index.json') return { status: 'ready', baselines: [] };
  if (path.startsWith('https://api.github.com/')) {
    return { tree: [pack, other].map(id => ({ path: `${id}/2026.1/manifest.json` })) };
  }
  const [, id, , folder, file] = path.split('/');
  if (folder === 'manifest.json') return id === pack ? current : valid;
  assert.equal(folder, 'policies');
  policyReads++;
  return id === pack && file === first.file ? policy : fixture(`policies/${file}`);
});

assert.ok((await listPolicyPacks({ source: 'community' })).includes(pack));
assert.equal(policyReads, 0);
async function expectMismatch(field: string) {
  for (const result of [
    await getPolicyPack({ pack }),
    await getPolicyPack({ pack, policy: 'Dock', query: 'size' }),
    await combinePolicyPacks({ packs: [other, pack] }),
  ]) {
    assert.ok(!result.ok);
    assert.ok(result.error.includes(`${pack}/2026.1`) && result.error.includes(first.file) && result.error.includes(field));
    assert.ok(!result.error.includes('Different'));
  }
}
for (const [field, change] of Object.entries({
  name: { name: 'Different' },
  platforms: { platforms: 'macOS' },
  technologies: { technologies: 'mdm,appleRemoteManagement' },
  settingCount: { settings: original.settings.slice(1) },
})) {
  policy = { ...original, ...change };
  await expectMismatch(field);
}
policy = original;
current = { ...manifest, policies: [{ ...first, kind: 'windowsUpdate' }, ...rest] };
await expectMismatch('kind');
current = { ...manifest, platforms: ['macOS'] };
const aggregate = await getPolicyPack({ pack });
assert.ok(!aggregate.ok && aggregate.error.includes('manifest.json') && aggregate.error.includes('platforms'));
assert.ok((await getPolicyPack({ pack: other })).ok);
console.log('✓ community pack fixtures');
