import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import worker, { SubmitLock, testHelpers } from './src/index';
import { reviewMarkdown, type ReviewPolicy } from '../src/lib/community-review';

assert.deepEqual(testHelpers.derLength(127), [127]);
assert.deepEqual(testHelpers.derLength(128), [0x81, 128]);
assert.deepEqual(testHelpers.derLength(256), [0x82, 1, 0]);
const wrapped = testHelpers.pkcs8(Uint8Array.of(1, 2, 3));
assert.equal(wrapped[0], 0x30);
assert.ok(wrapped.length > 3);

async function main() {
  const env = {
    SITE_ORIGIN: 'https://site.example',
    PUBLIC_WORKER_URL: 'https://worker.example',
    GITHUB_CLIENT_ID: 'client-id',
    GITHUB_CLIENT_SECRET: 'client-secret',
    SESSION_SECRET: 's'.repeat(32),
  } as Parameters<typeof worker.fetch>[1];
  const me = await worker.fetch(new Request('https://worker.example/me', { headers: { origin: env.SITE_ORIGIN } }), env);
  assert.equal(me.status, 401);
  assert.equal(me.headers.get('access-control-allow-origin'), env.SITE_ORIGIN);
  const blocked = await worker.fetch(new Request('https://worker.example/me', { headers: { origin: 'https://attacker.example' } }), env);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);
  const missingOrigin = await worker.fetch(new Request('https://worker.example/me'), env);
  assert.equal(missingOrigin.status, 403);
  const loginUrl = new URL('https://worker.example/auth/login');
  loginUrl.searchParams.set('return', 'https://site.example/editor?edit=pack%2F1.0');
  const login = await worker.fetch(new Request(loginUrl), env);
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.get('location')!);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('code_challenge'));
  const openRedirect = await worker.fetch(new Request('https://worker.example/auth/login?return=https%3A%2F%2Fattacker.example%2F'), env);
  assert.equal(openRedirect.status, 400);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const state = authorize.searchParams.get('state')!;
  // Cancelling on GitHub returns to the editor instead of a JSON error page.
  const cancelled = await worker.fetch(new Request(`https://worker.example/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`), env);
  assert.equal(cancelled.status, 302);
  assert.equal(cancelled.headers.get('location'), 'https://site.example/editor?edit=pack%2F1.0#community-error=cancelled');
  const originalFetch = globalThis.fetch;
  let verifier: string | undefined;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://github.com/login/oauth/access_token') {
      verifier = (JSON.parse(String(init?.body)) as { code_verifier: string }).code_verifier;
      return new Response(JSON.stringify({ access_token: 'discarded-user-token' }), { headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://api.github.com/user') {
      return new Response(JSON.stringify({ login: 'octocat', id: 1 }), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const callback = await worker.fetch(new Request(`https://worker.example/auth/callback?code=one-time-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    }), env);
    assert.equal(callback.status, 302);
    assert.ok(verifier);
    assert.equal(createHash('sha256').update(verifier!).digest('base64url'), authorize.searchParams.get('code_challenge'));
    assert.equal(callback.headers.get('set-cookie')?.includes('Max-Age=0'), true);
    const redirect = new URL(callback.headers.get('location')!);
    assert.equal(redirect.origin, 'https://site.example');
    const session = new URLSearchParams(redirect.hash.slice(1)).get('community-session');
    assert.ok(session);
    const authenticated = await worker.fetch(new Request('https://worker.example/me', {
      headers: { origin: env.SITE_ORIGIN, authorization: `Bearer ${session}` },
    }), env);
    assert.deepEqual(await authenticated.json(), { login: 'octocat', id: 1 });
    const invalidSubmission = await worker.fetch(new Request('https://worker.example/submit', {
      method: 'POST',
      headers: { origin: env.SITE_ORIGIN, authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'new' }),
    }), env);
    assert.equal(invalidSubmission.status, 422);
  } finally {
    globalThis.fetch = originalFetch;
  }
  await submitChecks();
  console.log('Community submission Worker checks passed.');
}

/** Drives /submit against a fake GitHub: what lands in the pull request, and who is allowed to open one. */
async function submitChecks() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const env = {
    SITE_ORIGIN: 'https://site.example', PUBLIC_WORKER_URL: 'https://worker.example', GITHUB_REPOSITORY: 'o/r', GITHUB_DEFAULT_BRANCH: 'main',
    GITHUB_APP_ID: '1', GITHUB_CLIENT_ID: 'c', GITHUB_CLIENT_SECRET: 's', GITHUB_INSTALLATION_ID: '1', GITHUB_PRIVATE_KEY: privateKey, SESSION_SECRET: 'x'.repeat(40), BLOCKED_USER_IDS: '13, 666',
  } as Parameters<typeof worker.fetch>[1];
  type User = { login: string; id: number };
  type Call = { method: string; path: string; body?: { tree?: Array<{ path: string; content?: string }>; body?: string; force?: boolean } };
  const session = (user: User) => {
    const encoded = Buffer.from(JSON.stringify({ purpose: 'session', exp: Math.floor(Date.now() / 1000) + 600, user })).toString('base64url');
    return `${encoded}.${createHmac('sha256', env.SESSION_SECRET).update(encoded).digest('base64url')}`;
  };
  const stored = new Map<string, unknown>(); // "id/version" -> manifest
  let open: Array<{ ref: string; repo?: string }> = [];
  let calls: Call[] = [];
  const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const settingId = 'device_vendor_msft_policy_config_deliveryoptimization_domindisksizeallowedtopeer';
  let sitePack: unknown; // what the site publishes for cyber-essentials 9.0
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://site.example/community-editor/defs-')) return reply([{ id: settingId, displayName: 'Minimum disk size to peer (GB)' }]);
    if (url === 'https://site.example/community-packs/cyber-essentials/9.0.json') return sitePack ? reply(sitePack) : reply({}, 404);
    const path = url.replace('https://api.github.com', '');
    const method = init?.method ?? 'GET';
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.includes('/access_tokens')) return reply({ token: 't' });
    if (path.startsWith('/repos/o/r/pulls?')) return reply(open.map(({ ref, repo = 'o/r' }, index) => ({ number: index + 1, html_url: `https://github.com/o/r/pull/${index + 1}`, head: { ref, repo: { full_name: repo } } })));
    const directory = path.match(/contents\/community-packs\/([^/]+)$/);
    if (directory) {
      const versions = [...stored.keys()].filter((key) => key.startsWith(`${directory[1]}/`)).map((key) => ({ name: key.split('/')[1], type: 'dir' }));
      return versions.length ? reply(versions) : reply({ message: 'Not Found' }, 404);
    }
    const manifest = path.match(/contents\/community-packs\/([^/]+)\/([^/]+)\/manifest\.json$/);
    if (manifest) return reply({ name: 'manifest.json', type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(stored.get(`${manifest[1]}/${manifest[2]}`))).toString('base64') });
    if (path.endsWith('/policies')) return reply([]);
    if (path.includes('/git/ref/heads/main')) return reply({ object: { sha: 'base' } });
    if (path.endsWith('/git/commits/base')) return reply({ tree: { sha: 'tree0' } });
    if (path.endsWith('/git/trees')) return reply({ sha: 'tree1' });
    if (path.endsWith('/git/commits')) return reply({ sha: 'commit1' });
    if (path.includes('/git/refs')) return reply({});
    if (path.includes('/pulls')) return reply({ number: 7, html_url: 'https://github.com/o/r/pull/7' });
    throw new Error(`Unexpected fetch: ${method} ${path}`);
  };
  const pack = (manifest: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
    mode: 'new',
    licenseAccepted: true,
    justification: 'Cyber Essentials is a UK government scheme that many organisations must certify against, and Microsoft ships no baseline for it.',
    manifest: { id: 'cyber-essentials', version: '1.0', title: 'Cyber Essentials', description: 'Windows settings that map to Cyber Essentials.', references: [], ...manifest },
    policies: [{ name: 'CE - Delivery Optimization', description: '', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: {
      '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance',
      settingDefinitionId: settingId,
      simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue', value: 5 },
    } }] }],
    ...rest,
  });
  const submit = async (user: User, body: unknown) => {
    calls = [];
    const response = await worker.fetch(new Request('https://worker.example/submit', {
      method: 'POST', headers: { origin: env.SITE_ORIGIN, authorization: `Bearer ${session(user)}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), env);
    const files = calls.find((call) => call.path.endsWith('/git/trees'))?.body?.tree ?? [];
    const manifest = files.find((file) => file.path.endsWith('manifest.json'));
    return {
      status: response.status,
      json: await response.json() as { updated?: boolean; error?: string },
      files,
      manifest: manifest?.content ? JSON.parse(manifest.content) as { createdAt: string; authors: User[]; contributors: User[] } : undefined,
      pullRequest: calls.find((call) => /\/pulls(\/\d+)?$/.test(call.path)),
      refs: calls.filter((call) => call.path.includes('/git/refs')),
    };
  };
  const alice = { login: 'alice', id: 1001 };
  const mallory = { login: 'mallory', id: 6666 };
  try {
    // A new pack: readable files on a branch named after the user, pack and version.
    const created = await submit(alice, pack());
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.deepEqual(created.files.map((file) => file.path), ['community-packs/cyber-essentials/1.0/manifest.json', 'community-packs/cyber-essentials/1.0/policies/01-ce-delivery-optimization.json']);
    assert.ok(created.files[1].content!.split('\n').length > 10, 'policy files are indented so edits show as a readable diff');
    assert.deepEqual(created.refs.map((call) => [call.method, call.path]), [['POST', '/repos/o/r/git/refs']]);
    assert.equal(created.pullRequest?.method, 'POST');
    // Settings are listed by their catalog names, not their ids.
    assert.ok(created.pullRequest!.body!.body!.includes('## Settings\n'));
    assert.ok(created.pullRequest!.body!.body!.includes('\n+ Minimum disk size to peer (GB): 5\n'), created.pullRequest!.body!.body);
    const publishedManifest = created.manifest!;

    // The limit counts branches, so text in someone else's pull request (or a fork's branch name) cannot use up alice's.
    const spoof = await submit(mallory, pack({ id: 'spoof' }, { justification: `${pack().justification}\nCommunity submitter ID: ${alice.id} <!-- hidden -->` }));
    assert.equal(spoof.status, 200);
    assert.ok(!spoof.pullRequest!.body!.body!.includes('<!--'));
    open = [{ ref: 'community-6666-a--1' }, { ref: 'community-6666-b--1' }, { ref: 'community-10010-c--1' }, { ref: 'community-1001-d--1', repo: 'mallory/r' }, { ref: 'community-1001-e--1' }, { ref: 'community-1001-f--1' }];
    assert.equal((await submit(alice, pack({ id: 'second' }))).status, 200);
    assert.equal((await submit(mallory, pack({ id: 'third' }))).status, 200);
    open.push({ ref: 'community-1001-g--1' });
    assert.equal((await submit(alice, pack({ id: 'fourth' }))).status, 429);

    // Submitting the same pack and version again updates the open pull request, even at the limit.
    open.push({ ref: 'community-1001-cyber-essentials--1.0' });
    const updated = await submit(alice, pack());
    assert.equal(updated.status, 200, JSON.stringify(updated.json));
    assert.equal(updated.json.updated, true);
    assert.deepEqual(updated.refs.map((call) => [call.method, call.path, call.body?.force]), [['PATCH', '/repos/o/r/git/refs/heads/community-1001-cyber-essentials--1.0', true]]);
    assert.deepEqual([updated.pullRequest?.method, updated.pullRequest?.path], ['PATCH', `/repos/o/r/pulls/${open.length}`]);
    // Someone else cannot open a second "new" submission for an id that is already waiting for review.
    assert.equal((await submit(mallory, pack())).status, 409);
    open = [];
    assert.equal((await submit({ login: 'blocked', id: 666 }, pack())).status, 403);

    // A new version is dated now, so it sorts above the version it came from; only an edit keeps the date.
    stored.set('cyber-essentials/9.0', { ...publishedManifest, version: '9.0', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-06-01T00:00:00.000Z' });
    const source = { id: 'cyber-essentials', version: '9.0' };
    const next = await submit(alice, pack({ version: '10.0', changeNotes: 'New year.' }, { mode: 'newVersion', source, justification: undefined }));
    assert.equal(next.status, 200, JSON.stringify(next.json));
    assert.ok(next.manifest!.createdAt > '2026', next.manifest!.createdAt);
    stored.set('cyber-essentials/v10', { ...publishedManifest, version: 'v10', createdAt: '2025-02-01T00:00:00.000Z' });
    assert.equal((await submit(alice, pack({ version: 'V10', changeNotes: 'x' }, { mode: 'newVersion', source, justification: undefined }))).status, 409);
    stored.delete('cyber-essentials/v10');

    // An edit lists only what changed against the version the site publishes.
    const old = pack().policies[0];
    sitePack = { manifest: { updatedAt: '2025-06-01T00:00:00.000Z' }, policies: [
      { ...old, settings: [{ settingInstance: { ...old.settings[0].settingInstance, simpleSettingValue: { ...old.settings[0].settingInstance.simpleSettingValue, value: 3 } } }] },
      { ...old, name: 'Dropped policy' },
    ] };
    // An edit keeps the date and authors, names them for the reviewer, and is refused when the pack moved on meanwhile.
    const edit = (updatedAt: string) => submit(mallory, pack({ version: '9.0', changeNotes: 'Tweak.' }, { mode: 'edit', source: { ...source, updatedAt }, justification: undefined }));
    assert.equal((await edit('2025-03-01T00:00:00.000Z')).status, 409);
    const edited = await edit('2025-06-01T00:00:00.000Z');
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.manifest!.createdAt, '2025-01-01T00:00:00.000Z');
    assert.deepEqual([edited.manifest!.authors, edited.manifest!.contributors], [[alice], [mallory]]);
    assert.ok(edited.pullRequest!.body!.body!.includes('Original authors: @alice'));
    const diff = edited.pullRequest!.body!.body!;
    assert.ok(diff.includes('## Changes from version `9.0`'), diff);
    assert.ok(diff.includes('- Minimum disk size to peer (GB): 3\n+ Minimum disk size to peer (GB): 5'), diff);
    assert.ok(diff.includes('Dropped policy (removed)'), diff);
    // A stale site copy is not compared against: every setting is listed instead.
    sitePack = { ...sitePack as object, manifest: { updatedAt: '2024-01-01T00:00:00.000Z' } };
    const stale = (await edit('2025-06-01T00:00:00.000Z')).pullRequest!.body!.body!;
    assert.ok(stale.includes('could not be read from the site') && stale.includes('+ Minimum disk size to peer (GB): 5'), stale);

    // Case-insensitive open PR check prevents colliding newVersion PRs (e.g. V10 vs v10).
    open = [{ ref: 'community-1001-cyber-essentials--V10' }];
    assert.equal((await submit(mallory, pack({ version: 'v10', changeNotes: 'Conflict.' }, { mode: 'newVersion', source, justification: undefined }))).status, 409);
    const sameUserDifferentCase = await submit(alice, pack({ version: 'v10', changeNotes: 'Update.' }, { mode: 'newVersion', source, justification: undefined }));
    assert.equal(sameUserDifferentCase.status, 200);
    assert.equal(sameUserDifferentCase.json.updated, true);
    assert.equal(sameUserDifferentCase.refs[0].path, '/repos/o/r/git/refs/heads/community-1001-cyber-essentials--V10');

    // SubmitLock serialises concurrent submissions from the same user so the 3-PR limit cannot be raced.
    open = [];
    const locks = new Map<string, SubmitLock>();
    const lockedEnv = {
      ...env,
      SUBMIT_LOCK: {
        idFromName: (name: string) => name,
        get: (id: unknown) => {
          const key = String(id);
          let lock = locks.get(key);
          if (!lock) { lock = new SubmitLock({}, lockedEnv); locks.set(key, lock); }
          return lock;
        },
      },
    } as Parameters<typeof worker.fetch>[1];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/repos/o/r/pulls') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { head: string };
        open.push({ ref: body.head });
        return reply({ number: open.length, html_url: `https://github.com/o/r/pull/${open.length}` });
      }
      return prevFetch(input, init);
    };
    try {
      const concurrent = await Promise.all(['p1', 'p2', 'p3', 'p4'].map((id) =>
        worker.fetch(new Request('https://worker.example/submit', {
          method: 'POST',
          headers: { origin: env.SITE_ORIGIN, authorization: `Bearer ${session(alice)}`, 'content-type': 'application/json' },
          body: JSON.stringify(pack({ id })),
        }), lockedEnv),
      ));
      const statuses = concurrent.map((res) => res.status).sort();
      assert.deepEqual(statuses, [200, 200, 200, 429]);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // Double-click recovery: if POST /pulls returns 422 because the PR already opened, PATCH it instead of returning 502.
    open = [];
    const prevFetch2 = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/repos/o/r/pulls') && init?.method === 'POST') {
        open = [{ ref: 'community-1001-double-click--1.0' }];
        return reply({ message: 'A pull request already exists' }, 422);
      }
      return prevFetch2(input, init);
    };
    try {
      const recovered = await submit(alice, pack({ id: 'double-click' }));
      assert.equal(recovered.status, 200, JSON.stringify(recovered.json));
      assert.equal(recovered.json.updated, true);
    } finally {
      globalThis.fetch = prevFetch2;
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** A pack too big for one pull request description is cut short with a note, and never leaves a code fence open. */
function reviewBudgetChecks() {
  const settings = Array.from({ length: 2000 }, (_, index) => ({ settingInstance: {
    '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance' as const,
    settingDefinitionId: `setting_${index}`,
    simpleSettingValue: { '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue' as const, value: `value ${'x'.repeat(300)}\n\`\`\`` },
  } }));
  const policies = [{ name: 'Big <policy> @someone', settings }, { name: 'Second', settings: settings.slice(0, 3) }] as ReviewPolicy[];
  const markdown = reviewMarkdown(policies, undefined, new Map(), 20_000);
  assert.ok(markdown.length <= 20_000, String(markdown.length));
  assert.ok(markdown.includes('more lines not shown'));
  assert.equal(markdown.split('\n').filter((line) => line.startsWith('```')).length % 2, 0, 'code fences are balanced');
  assert.ok(!markdown.includes('@someone') && !markdown.includes('<policy>'), 'policy names cannot mention people or inject HTML');
  assert.ok(markdown.split('\n').every((line) => line.length <= 300), 'values are cut short');

  const updateMarkdown = reviewMarkdown([{
    name: 'Update policy',
    settings: [],
    windowsUpdatePolicy: {
      resourceType: '#microsoft.graph.windowsUpdateForBusinessConfiguration',
      graphPolicy: { '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration', 'bad\n```': 'value' },
    },
  }], undefined, new Map(), 10_000);
  assert.ok(updateMarkdown.includes('+ bad ```:'));
  assert.equal(updateMarkdown.split('\n').filter((line) => line.startsWith('```')).length % 2, 0, 'Graph field names cannot break review code fences');
}

reviewBudgetChecks();
void main();
