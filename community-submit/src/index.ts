import {
  buildManifest,
  COMMUNITY_LICENSE,
  instanceChildren,
  LIMITS,
  ManifestSchema,
  SubmissionSchema,
  validatePack,
  zodMessages,
  type CommunityManifest,
  type Person,
  type Submission,
} from '../../src/lib/community-pack';

type Env = {
  SITE_ORIGIN: string;
  PUBLIC_WORKER_URL: string;
  GITHUB_REPOSITORY: string;
  GITHUB_DEFAULT_BRANCH: string;
  CATALOG_BASE_URL: string;
  GITHUB_APP_ID: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_INSTALLATION_ID: string;
  GITHUB_PRIVATE_KEY: string;
  SESSION_SECRET: string;
};

type User = { login: string; id: number };
type TokenPayload = { purpose: 'oauth' | 'session'; exp: number; returnTo?: string; nonce?: string; user?: User };
type GitHubFile = { name: string; type: string; content?: string; encoding?: string };
type StoredPack = { manifest: CommunityManifest; directory: string };
type GitHubResponse = { number?: number; html_url?: string };

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly details: string[] = []) {
    super(message);
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_OPEN_PRS = 3;
let definitionRootsRequest: Promise<Record<string, string>> | undefined;
let editorCatalogVersion: Promise<string> | undefined;
let loadedCatalogVersion: string | undefined;
let catalogExpiresAt = 0;
let catalogRefresh: Promise<{ version: string; roots: Record<string, string> }> | undefined;
const definitionRequests = new Map<number, Promise<void>>();
const definitions = new Map<string, import('../../src/lib/types').SettingDefinition>();

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers } });
}

function siteOrigin(env: Env): string {
  return new URL(env.SITE_ORIGIN).origin;
}

function cors(request: Request, env: Env, response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('vary', 'Origin');
  if (request.headers.get('origin') === siteOrigin(env)) {
    headers.set('access-control-allow-origin', siteOrigin(env));
    headers.set('access-control-allow-methods', 'GET, POST, OPTIONS');
    headers.set('access-control-allow-headers', 'Authorization, Content-Type');
    headers.set('access-control-max-age', '600');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeB64url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function encodeJson(value: unknown): string {
  return b64url(encoder.encode(JSON.stringify(value)));
}

async function hmac(value: string, env: Env): Promise<Uint8Array> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(503, 'Session signing is not configured.');
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

async function signToken(payload: TokenPayload, env: Env): Promise<string> {
  const encoded = encodeJson(payload);
  return `${encoded}.${b64url(await hmac(encoded, env))}`;
}

async function verifyToken(token: string, env: Env): Promise<TokenPayload> {
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) throw new HttpError(401, 'Invalid or expired session.');
  let actual: Uint8Array;
  try {
    actual = decodeB64url(signature);
  } catch {
    throw new HttpError(401, 'Invalid or expired session.');
  }
  const expected = await hmac(encoded, env);
  if (actual.length !== expected.length || actual.some((byte, index) => byte !== expected[index])) {
    throw new HttpError(401, 'Invalid or expired session.');
  }
  let payload: TokenPayload;
  try {
    payload = JSON.parse(decoder.decode(decodeB64url(encoded))) as TokenPayload;
  } catch {
    throw new HttpError(401, 'Invalid or expired session.');
  }
  if (!Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) throw new HttpError(401, 'Invalid or expired session.');
  return payload;
}

function bearer(request: Request): string {
  const match = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9._-]+)$/);
  if (!match) throw new HttpError(401, 'Sign in with GitHub to continue.');
  return match[1];
}

async function sessionUser(request: Request, env: Env): Promise<User> {
  const payload = await verifyToken(bearer(request), env);
  if (payload.purpose !== 'session' || !payload.user) throw new HttpError(401, 'Invalid or expired session.');
  return payload.user;
}

function callbackUrl(env: Env): string {
  return `${new URL(env.PUBLIC_WORKER_URL).origin}/auth/callback`;
}

async function authLogin(request: Request, env: Env): Promise<Response> {
  const returnTo = new URL(request.url).searchParams.get('return');
  if (!returnTo) throw new HttpError(400, 'Missing return URL.');
  let returnUrl: URL;
  try {
    returnUrl = new URL(returnTo);
  } catch {
    throw new HttpError(400, 'Invalid return URL.');
  }
  if (returnUrl.origin !== siteOrigin(env)) throw new HttpError(400, 'Return URL must be on the configured site origin.');
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
  const state = await signToken({
    purpose: 'oauth',
    exp: Math.floor(Date.now() / 1000) + 600,
    returnTo: returnUrl.toString(),
    nonce,
  }, env);
  const authorize = new URL('https://github.com/login/oauth/authorize');
  authorize.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  authorize.searchParams.set('redirect_uri', callbackUrl(env));
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  return new Response(null, {
    status: 302,
    headers: {
      'cache-control': 'no-store',
      location: authorize.toString(),
      'set-cookie': `community-oauth=${nonce}.${verifier}; Path=/auth/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

async function authCallback(request: Request, env: Env): Promise<Response> {
  const query = new URL(request.url).searchParams;
  if (query.has('error')) throw new HttpError(401, 'GitHub sign-in was cancelled or denied.');
  const code = query.get('code');
  const state = query.get('state');
  if (!code || !state) throw new HttpError(400, 'GitHub did not return a sign-in code.');
  const statePayload = await verifyToken(state, env);
  if (statePayload.purpose !== 'oauth' || !statePayload.returnTo || !statePayload.nonce) throw new HttpError(401, 'Invalid sign-in state.');
  const returnUrl = new URL(statePayload.returnTo);
  if (returnUrl.origin !== siteOrigin(env)) throw new HttpError(401, 'Invalid sign-in return URL.');
  const cookie = request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith('community-oauth='));
  const [cookieNonce, verifier] = cookie?.slice('community-oauth='.length).split('.') ?? [];
  if (!verifier || cookieNonce !== statePayload.nonce) throw new HttpError(401, 'GitHub sign-in state expired. Please try again.');

  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: callbackUrl(env), code_verifier: verifier }),
  });
  const tokenBody = await tokenResponse.json() as { access_token?: string; error?: string };
  if (!tokenResponse.ok || !tokenBody.access_token) throw new HttpError(502, `GitHub sign-in failed${tokenBody.error ? `: ${tokenBody.error}` : '.'}`);
  const userResponse = await fetch('https://api.github.com/user', {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${tokenBody.access_token}`, 'user-agent': 'IntuneSettingsCatalogViewer' },
  });
  if (!userResponse.ok) throw new HttpError(502, `Could not read the GitHub account (${userResponse.status}).`);
  const githubUser = await userResponse.json() as { login?: string; id?: number };
  if (!githubUser.login || !Number.isInteger(githubUser.id) || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(githubUser.login)) {
    throw new HttpError(502, 'GitHub returned an invalid account profile.');
  }
  const session = await signToken({ purpose: 'session', exp: Math.floor(Date.now() / 1000) + 4 * 60 * 60, user: { login: githubUser.login, id: githubUser.id! } }, env);
  return new Response(null, {
    status: 302,
    headers: {
      'cache-control': 'no-store',
      location: `${returnUrl.toString()}#community-session=${encodeURIComponent(session)}`,
      'set-cookie': 'community-oauth=; Path=/auth/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
    },
  });
}

function derLength(length: number): number[] {
  if (length < 128) return [length];
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 255);
  return [0x80 | bytes.length, ...bytes];
}

function der(tag: number, content: number[]): number[] {
  return [tag, ...derLength(content.length), ...content];
}

function pkcs8(key: Uint8Array): Uint8Array {
  const prefix = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  return Uint8Array.from(der(0x30, [...der(0x02, [0]), ...prefix, ...der(0x04, [...key])]));
}

function pemBytes(value: string): Uint8Array {
  const clean = value.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s/g, '');
  return Uint8Array.from(atob(clean), (char) => char.charCodeAt(0));
}

function arrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

async function appJwt(env: Env): Promise<string> {
  const pem = env.GITHUB_PRIVATE_KEY;
  if (!pem) throw new HttpError(503, 'GitHub App signing is not configured.');
  const raw = pemBytes(pem);
  const encodedKey = pem.includes('BEGIN RSA PRIVATE KEY') ? pkcs8(raw) : raw;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('pkcs8', arrayBuffer(encodedKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new HttpError(503, 'GitHub App private key must be a valid PKCS#1 or PKCS#8 RSA key.');
  }
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({ iat: now - 60, exp: now + 540, iss: env.GITHUB_APP_ID })}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned)));
  return `${unsigned}.${b64url(signature)}`;
}

async function github<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'IntuneSettingsCatalogViewer',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(502, `GitHub returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'message' in body ? String(body.message) : 'request failed';
    throw new HttpError(502, `GitHub API request failed (${response.status}): ${message}`);
  }
  return body as T;
}

async function installationToken(env: Env): Promise<string> {
  const jwt = await appJwt(env);
  const result = await github<{ token: string }>(
    `/app/installations/${encodeURIComponent(env.GITHUB_INSTALLATION_ID)}/access_tokens`,
    jwt,
    { method: 'POST', body: '{}' },
  );
  return result.token;
}

function repoParts(env: Env): { owner: string; repo: string } {
  const [owner, repo, extra] = env.GITHUB_REPOSITORY.split('/');
  if (!owner || !repo || extra) throw new HttpError(503, 'GITHUB_REPOSITORY must be owner/repository.');
  return { owner, repo };
}

async function readLimitedBody(request: Request): Promise<string> {
  const announced = Number(request.headers.get('content-length') ?? 0);
  const limit = LIMITS.submissionBytes;
  if (announced > limit) throw new HttpError(413, 'Submission exceeds the 2 MB limit.');
  if (!request.body) throw new HttpError(400, 'Request body is required.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new HttpError(413, 'Submission exceeds the 2 MB limit.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return decoder.decode(bytes);
  } catch {
    throw new HttpError(400, 'Request body must be valid UTF-8 JSON.');
  }
}

async function catalogJson<T>(file: string, env: Env): Promise<T> {
  const base = env.CATALOG_BASE_URL.replace(/\/+$/, '');
  const response = await fetch(`${base}/${file}`);
  if (!response.ok) throw new HttpError(503, `Settings catalog data could not be loaded (${response.status}).`);
  return response.json() as Promise<T>;
}

async function loadCatalog(env: Env): Promise<{ version: string; roots: Record<string, string> }> {
  if (Date.now() < catalogExpiresAt && editorCatalogVersion && definitionRootsRequest) {
    return { version: await editorCatalogVersion, roots: await definitionRootsRequest };
  }
  catalogRefresh ??= Promise.all([
    catalogJson<{ version: string }>('roots.json', env),
    catalogJson<Record<string, string>>('definition-roots.json', env),
  ]).then(([catalog, roots]) => {
    if (loadedCatalogVersion && catalog.version !== loadedCatalogVersion) {
      definitions.clear();
      definitionRequests.clear();
    }
    loadedCatalogVersion = catalog.version;
    editorCatalogVersion = Promise.resolve(catalog.version);
    definitionRootsRequest = Promise.resolve(roots);
    catalogExpiresAt = Date.now() + 5 * 60 * 1000;
    return { version: catalog.version, roots };
  }).catch((error) => {
    editorCatalogVersion = undefined;
    definitionRootsRequest = undefined;
    catalogExpiresAt = 0;
    throw error;
  }).finally(() => { catalogRefresh = undefined; });
  return catalogRefresh;
}

function bucketFor(rootId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < rootId.length; index++) {
    hash ^= rootId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 64;
}

async function loadDefinitions(submission: Submission, env: Env): Promise<void> {
  const { roots, version } = await loadCatalog(env);
  const ids = new Set<string>();
  const visit = (instance: Submission['policies'][number]['settings'][number]['settingInstance']) => {
    ids.add(instance.settingDefinitionId);
    for (const child of instanceChildren(instance)) visit(child);
  };
  for (const policy of submission.policies) for (const entry of policy.settings) visit(entry.settingInstance);
  const buckets = new Set<number>();
  for (const id of ids) {
    const rootId = roots[id];
    if (rootId) buckets.add(bucketFor(rootId));
  }
  await Promise.all([...buckets].map((bucket) => {
    let request = definitionRequests.get(bucket);
    if (!request) {
      request = catalogJson<import('../../src/lib/types').SettingDefinition[]>(`defs-${bucket}.json?v=${version}`, env)
        .then((list) => { for (const definition of list) definitions.set(definition.id, definition); })
        .catch((error) => {
          definitionRequests.delete(bucket);
          throw error;
        });
      definitionRequests.set(bucket, request);
    }
    return request;
  }));
}

async function getDirectory(path: string, token: string): Promise<GitHubFile[]> {
  try {
    const result = await github<GitHubFile[] | GitHubFile>(path, token);
    if (!Array.isArray(result)) throw new HttpError(502, `GitHub expected a directory at ${path}.`);
    return result;
  } catch (error) {
    if (error instanceof HttpError && error.message.includes('(404)')) return [];
    throw error;
  }
}

async function readManifest(path: string, token: string): Promise<CommunityManifest> {
  const file = await github<GitHubFile>(path, token);
  if (!file.content || file.encoding !== 'base64') throw new HttpError(502, `GitHub returned no manifest content for ${path}.`);
  const manifest = JSON.parse(decoder.decode(Uint8Array.from(atob(file.content.replace(/\s/g, '')), (char) => char.charCodeAt(0)))) as unknown;
  const parsed = ManifestSchema.safeParse(manifest);
  if (!parsed.success) throw new HttpError(409, `The stored manifest is invalid: ${path}`, zodMessages(parsed.error));
  return parsed.data;
}

async function findStoredPack(id: string, token: string, owner: string, repo: string): Promise<StoredPack[]> {
  const base = `/repos/${owner}/${repo}/contents/community-packs/${id}`;
  const versions = await getDirectory(base, token);
  const directories = versions.filter((item) => item.type === 'dir').sort((a, b) => a.name.localeCompare(b.name));
  return Promise.all(directories.map(async ({ name }) => {
    const manifest = await readManifest(`${base}/${encodeURIComponent(name)}/manifest.json`, token);
    return { manifest, directory: `community-packs/${id}/${name}` };
  }));
}

async function countOpenSubmissions(user: User, token: string, owner: string, repo: string): Promise<void> {
  const marker = `Community submitter ID: ${user.id}`;
  const query = encodeURIComponent(`repo:${owner}/${repo} is:pr is:open in:body "${marker}"`);
  const results = await github<{ total_count: number; items: Array<{ body?: string | null }> }>(`/search/issues?q=${query}&per_page=100`, token);
  const count = results.items.filter((item) => item.body?.includes(marker)).length;
  if (count >= MAX_OPEN_PRS) throw new HttpError(429, `You already have ${MAX_OPEN_PRS} open community-pack pull requests. Wait for review before submitting another.`);
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+.!|>~-])/g, '\\$1').replace(/@/g, '&#64;');
}

async function submit(request: Request, env: Env, user: User): Promise<Response> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type must be application/json.');
  }
  const raw = await readLimitedBody(request);
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
  const result = SubmissionSchema.safeParse(input);
  if (!result.success) throw new HttpError(422, 'Submission is invalid.', zodMessages(result.error));
  const submission = result.data;
  await loadDefinitions(submission, env);
  const catalogIssues = validatePack(submission.policies, (id) => definitions.get(id)).filter((issue) => issue.level === 'error');
  if (catalogIssues.length) throw new HttpError(422, 'Settings do not match the current catalog.', catalogIssues.map((issue) => `${issue.settingId ?? 'setting'}: ${issue.message}`));

  const { owner, repo } = repoParts(env);
  const token = await installationToken(env);
  await countOpenSubmissions(user, token, owner, repo);
  const stored = await findStoredPack(submission.manifest.id, token, owner, repo);
  const source = submission.source ? stored.find((item) => item.manifest.version === submission.source!.version) : undefined;
  const latest = [...stored].sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt) || b.manifest.version.localeCompare(a.manifest.version))[0];
  if (submission.mode === 'new' && stored.length) throw new HttpError(409, 'That pack id already exists. Choose another.');
  if (submission.mode === 'edit' && (!source || source !== latest)) throw new HttpError(409, 'Only the latest published version can be edited. Reload the community pack and try again.');
  if (submission.mode === 'newVersion' && !source) throw new HttpError(409, 'The source pack version no longer exists.');
  if (submission.mode === 'newVersion' && stored.some((item) => item.manifest.version === submission.manifest.version)) {
    throw new HttpError(409, 'That version already exists for this pack.');
  }

  const now = new Date().toISOString();
  const original = source?.manifest;
  const author = { login: user.login, id: user.id };
  const authors: Person[] = original?.authors ?? [author];
  const contributors: Person[] = original ? [...original.contributors] : [];
  if (original && ![...authors, ...contributors].some((person) => person.id === user.id)) contributors.push(author);
  const baseMeta = {
    authors,
    contributors,
    createdAt: original?.createdAt ?? now,
    updatedAt: now,
    ...(submission.mode === 'newVersion' && submission.source ? { basedOn: submission.source } : original?.basedOn ? { basedOn: original.basedOn } : {}),
  };
  let built: ReturnType<typeof buildManifest>;
  try {
    built = buildManifest(submission, baseMeta);
  } catch (error) {
    throw new HttpError(422, 'Could not build the pack manifest.', [error instanceof Error ? error.message : String(error)]);
  }
  const targetDir = `community-packs/${submission.manifest.id}/${submission.manifest.version}`;
  const oldPolicyFiles = submission.mode === 'edit' && source
    ? await getDirectory(`/repos/${owner}/${repo}/contents/${source.directory}/policies`, token)
    : [];
  const policyEntries = await Promise.all(built.files.map(async ({ file, policy }) => ({
    path: `${targetDir}/policies/${file}`,
    mode: '100644',
    type: 'blob',
    content: JSON.stringify({ name: policy.name, description: policy.description, platforms: policy.platforms, technologies: policy.technologies, settings: policy.settings }),
  })));
  const entries = [
    { path: `${targetDir}/manifest.json`, mode: '100644', type: 'blob', content: JSON.stringify(built.manifest, null, 2) },
    ...policyEntries,
    ...oldPolicyFiles
      .filter(({ type, name }) => type === 'file' && name.endsWith('.json') && !built.files.some((item) => item.file === name))
      .map(({ name }) => ({ path: `${targetDir}/policies/${name}`, mode: '100644', type: 'blob', sha: null })),
  ];

  const branchInfo = await github<{ object: { sha: string } }>(
    `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(env.GITHUB_DEFAULT_BRANCH)}`,
    token,
  );
  const baseCommit = await github<{ tree: { sha: string } }>(`/repos/${owner}/${repo}/git/commits/${branchInfo.object.sha}`, token);
  const tree = await github<{ sha: string }>(`/repos/${owner}/${repo}/git/trees`, token, {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: entries }),
  });
  const branch = `community-${user.id}-${submission.manifest.id}-${Date.now()}-${b64url(crypto.getRandomValues(new Uint8Array(5)))}`;
  const commit = await github<{ sha: string }>(`/repos/${owner}/${repo}/git/commits`, token, {
    method: 'POST',
    body: JSON.stringify({
      message: `${submission.mode === 'edit' ? 'Update' : 'Add'} community pack ${submission.manifest.id} ${submission.manifest.version}`,
      tree: tree.sha,
      parents: [branchInfo.object.sha],
    }),
  });
  await github(`/repos/${owner}/${repo}/git/refs`, token, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
  });
  const action = submission.mode === 'edit' ? 'Update' : 'Add';
  const pr = await github<GitHubResponse>(`/repos/${owner}/${repo}/pulls`, token, {
    method: 'POST',
    body: JSON.stringify({
      title: `${action} community pack: ${built.manifest.title} ${built.manifest.version}`,
      head: branch,
      base: env.GITHUB_DEFAULT_BRANCH,
      body: [
        `Community submitter ID: ${user.id}`,
        `Submitted by @${user.login}`,
        '',
        `## Why this pack should be added`,
        escapeMarkdown(submission.justification ?? (submission.mode === 'new' ? '' : 'Update to an existing pack.')),
        '',
        `## Description`,
        escapeMarkdown(built.manifest.description),
        built.manifest.changeNotes ? `\n## What changed\n${escapeMarkdown(built.manifest.changeNotes)}` : '',
        '',
        `Pack: \`${built.manifest.id}\` · version \`${built.manifest.version}\`${built.manifest.edition ? ` · edition ${escapeMarkdown(built.manifest.edition)}` : ''}`,
        `License: \`${COMMUNITY_LICENSE}\``,
        submission.mode === 'edit' ? `Editing the latest version of \`${built.manifest.id}\`.` : '',
        '',
        `## Maintainer review`,
        `- [ ] Verify the stated audience and purpose.`,
        `- [ ] Review configured values, platforms and potential conflicts.`,
        `- [ ] Check references, deployment notes and licensing.`,
      ].filter(Boolean).join('\n'),
    }),
  });
  if (!pr.html_url || !pr.number) throw new HttpError(502, 'GitHub created a pull request but returned no URL or number.');
  return json({ pullRequestUrl: pr.html_url, number: pr.number });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    if (request.headers.get('origin') !== siteOrigin(env)) throw new HttpError(403, 'Origin is not allowed.');
    return new Response(null, { status: 204 });
  }
  if (url.pathname === '/auth/login' && request.method === 'GET') return authLogin(request, env);
  if (url.pathname === '/auth/callback' && request.method === 'GET') return authCallback(request, env);
  if (!['/me', '/submit'].includes(url.pathname)) throw new HttpError(404, 'Not found.');
  if (request.headers.get('origin') !== siteOrigin(env)) throw new HttpError(403, 'Origin is not allowed.');
  if (url.pathname === '/me' && request.method === 'GET') {
    const user = await sessionUser(request, env);
    return json({ login: user.login, id: user.id });
  }
  if (url.pathname === '/submit' && request.method === 'POST') {
    return submit(request, env, await sessionUser(request, env));
  }
  throw new HttpError(405, 'Method not allowed.');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return cors(request, env, await route(request, env));
    } catch (error) {
      if (error instanceof HttpError) return cors(request, env, json({ error: error.message, ...(error.details.length ? { details: error.details } : {}) }, error.status));
      console.error('Community pack submission failed.', error);
      return cors(request, env, json({ error: 'The submission service encountered an unexpected error.' }, 500));
    }
  },
};

export const testHelpers = { derLength, pkcs8, bucketFor };
