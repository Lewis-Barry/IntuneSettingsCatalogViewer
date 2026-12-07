import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker, { testHelpers } from './src/index';

assert.deepEqual(testHelpers.derLength(127), [127]);
assert.deepEqual(testHelpers.derLength(128), [0x81, 128]);
assert.deepEqual(testHelpers.derLength(256), [0x82, 1, 0]);
assert.equal(testHelpers.bucketFor('abc'), 11);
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
  console.log('Community submission Worker checks passed.');
}

void main();
