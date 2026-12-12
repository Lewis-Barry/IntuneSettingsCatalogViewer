import {
  buildManifest,
  COMMUNITY_LICENSE,
  LIMITS,
  ManifestSchema,
  SubmissionSchema,
  zodMessages,
  type CommunityManifest,
  type Person,
  type Submission,
} from '../../src/lib/community-pack';
import { EDITOR_DIRECTORY, editorBucket, isWrapperGroup, relabelWrapper } from '../../src/lib/community-catalog';
import { PR_BODY_LIMIT, reviewMarkdown, type ReviewPolicy } from '../../src/lib/community-review';
import type { SettingDefinition } from '../../src/lib/types';

type SubmitLockNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: Request | string, init?: RequestInit): Promise<Response> };
};

type Env = {
  SITE_ORIGIN: string;
  PUBLIC_WORKER_URL: string;
  GITHUB_REPOSITORY: string;
  GITHUB_DEFAULT_BRANCH: string;
  /** Optional comma-separated GitHub user ids that may not submit. */
  BLOCKED_USER_IDS?: string;
  SUBMIT_LOCK?: SubmitLockNamespace;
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
type OpenPr = { number: number; html_url: string; head: { ref: string; repo: { full_name: string } | null } };

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly details: string[] = []) {
    super(message);
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_OPEN_PRS = 3;
// shortcut: reads at most 8 of the 64 catalog buckets (about 400 KB of JSON each) to stay inside the free plan's
// 10 ms CPU limit; settings in other buckets show their ids. Raise it if the Worker moves to the paid plan.
const MAX_DEFINITION_BUCKETS = 8;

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

async function hmacKey(env: Env): Promise<CryptoKey> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(503, 'Session signing is not configured.');
  return crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signToken(payload: TokenPayload, env: Env): Promise<string> {
  const encoded = encodeJson(payload);
  return `${encoded}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(encoded))))}`;
}

async function verifyToken(token: string, env: Env): Promise<TokenPayload> {
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) throw new HttpError(401, 'Invalid or expired session.');
  const key = await hmacKey(env);
  let valid = false;
  try {
    valid = await crypto.subtle.verify('HMAC', key, arrayBuffer(decodeB64url(signature)), encoder.encode(encoded));
  } catch {
    // Not base64url: treated as an invalid signature.
  }
  if (!valid) throw new HttpError(401, 'Invalid or expired session.');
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
  if (query.has('error')) {
    // The signed state proves where the user came from, so send them back instead of showing JSON.
    const cancelled = await verifyToken(query.get('state') ?? '', env).catch(() => undefined);
    if (cancelled?.purpose === 'oauth' && cancelled.returnTo && new URL(cancelled.returnTo).origin === siteOrigin(env)) {
      return new Response(null, { status: 302, headers: { 'cache-control': 'no-store', location: `${cancelled.returnTo.split('#')[0]}#community-error=cancelled` } });
    }
    throw new HttpError(401, 'GitHub sign-in was cancelled or denied.');
  }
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

/**
 * Open submissions, read from branch names. Only this Worker can create `community-<user id>-<pack id>--<version>`
 * branches in the repository, so unlike text in a pull request body the name cannot be forged by another user.
 */
async function openSubmissions(token: string, owner: string, repo: string): Promise<OpenPr[]> {
  // shortcut: reads the first 100 open pull requests, page when the repository regularly has more open.
  const pulls = await github<OpenPr[]>(`/repos/${owner}/${repo}/pulls?state=open&per_page=100`, token);
  return pulls.filter((pr) => pr.head.repo?.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase() && pr.head.ref.startsWith('community-'));
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+.!|>~-])/g, '\\$1').replace(/@/g, '&#64;').replace(/</g, '&lt;');
}

/** Fetches JSON the site publishes. Undefined when it cannot be read: the pull request then shows less, but still opens. */
async function siteJson<T>(env: Env, path: string): Promise<T | undefined> {
  try {
    const response = await fetch(`${env.SITE_ORIGIN}/${path}`, { signal: AbortSignal.timeout(5000) });
    return response.ok ? await response.json() as T : undefined;
  } catch {
    return undefined;
  }
}

/** Setting names from the editor catalog the site publishes, the same definitions the editor used. */
async function siteDefinitions(env: Env, rootIds: string[]): Promise<Map<string, SettingDefinition> | undefined> {
  const buckets = [...new Set(rootIds.map(editorBucket))].slice(0, MAX_DEFINITION_BUCKETS);
  const lists = await Promise.all(buckets.map((bucket) => siteJson<SettingDefinition[]>(env, `${EDITOR_DIRECTORY}/defs-${bucket}.json`)));
  if (lists.some((list) => !Array.isArray(list))) return undefined;
  const definitions = new Map<string, SettingDefinition>();
  for (const definition of lists.flat() as SettingDefinition[]) definitions.set(definition.id, isWrapperGroup(definition) ? relabelWrapper(definition) : definition);
  return definitions;
}

async function submit(request: Request, env: Env, user: User): Promise<Response> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type must be application/json.');
  }
  if ((env.BLOCKED_USER_IDS ?? '').split(',').map((id) => id.trim()).includes(String(user.id))) {
    throw new HttpError(403, 'This account cannot submit community packs.');
  }
  const raw = await readLimitedBody(request);
  let result: ReturnType<typeof SubmissionSchema.safeParse>;
  try {
    result = SubmissionSchema.safeParse(JSON.parse(raw));
  } catch (error) {
    // Deeply nested settings overflow the stack before the schema can reject them.
    throw new HttpError(error instanceof SyntaxError ? 400 : 422, error instanceof SyntaxError ? 'Request body must be valid JSON.' : 'Settings are nested too deeply.');
  }
  if (!result.success) throw new HttpError(422, 'Submission is invalid.', zodMessages(result.error));
  const submission = result.data;
  // Settings are checked against the catalog by the editor before submitting; no workflow runs on the pull request, so the maintainer runs check-community-packs by hand.

  const { owner, repo } = repoParts(env);
  const token = await installationToken(env);
  const { id, version } = submission.manifest;
  const branch = `community-${user.id}-${id}--${version}`;
  const open = await openSubmissions(token, owner, repo);
  const mine = open.filter((pr) => pr.head.ref.startsWith(`community-${user.id}-`));
  // Submitting the same pack and version again (ignoring letter case) updates the contributor's open pull request.
  const existing = mine.find((pr) => pr.head.ref.toLowerCase() === branch.toLowerCase());
  const targetBranch = existing?.head.ref ?? branch;
  if (!existing && mine.length >= MAX_OPEN_PRS) throw new HttpError(429, `You already have ${MAX_OPEN_PRS} open community-pack pull requests. Wait for review before submitting another.`);
  const openPackSlug = (pr: OpenPr) => pr.head.ref.replace(/^community-\d+-/, '').toLowerCase();
  if (submission.mode === 'new' && open.some((pr) => pr !== existing && openPackSlug(pr).startsWith(`${id.toLowerCase()}--`))) {
    throw new HttpError(409, 'An open submission already uses that pack id. Choose another id, or wait for that submission to be reviewed.');
  }
  if (submission.mode === 'newVersion' && open.some((pr) => pr !== existing && openPackSlug(pr) === `${id.toLowerCase()}--${version.toLowerCase()}`)) {
    throw new HttpError(409, 'An open submission already uses that pack version. Choose another version, or wait for that submission to be reviewed.');
  }
  const stored = await findStoredPack(id, token, owner, repo);
  const source = submission.source ? stored.find((item) => item.manifest.version === submission.source!.version) : undefined;
  const latest = [...stored].sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt) || b.manifest.version.localeCompare(a.manifest.version))[0];
  if (submission.mode === 'new' && stored.length) throw new HttpError(409, 'That pack id already exists. Choose another.');
  if (submission.mode === 'edit' && (!source || source !== latest)) throw new HttpError(409, 'Only the latest published version can be edited. Reload the community pack and try again.');
  if (submission.mode === 'edit' && submission.source?.updatedAt && source && source.manifest.updatedAt !== submission.source.updatedAt) {
    throw new HttpError(409, 'This pack version was changed after you started editing, and submitting would undo that change. Export your draft, choose Start over to load the current version, then re-apply your changes.');
  }
  if (submission.mode === 'newVersion' && !source) throw new HttpError(409, 'The source pack version no longer exists.');
  // Compared without case: "V2" and "v2" are one folder on Windows and macOS.
  if (submission.mode === 'newVersion' && stored.some((item) => item.manifest.version.toLowerCase() === version.toLowerCase())) {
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
    // A new version is new: only an edit keeps the date, which is what the site sorts versions by.
    createdAt: submission.mode === 'edit' && original ? original.createdAt : now,
    updatedAt: now,
    ...(submission.mode === 'newVersion' && submission.source
      ? { basedOn: { id: submission.source.id, version: submission.source.version } }
      : original?.basedOn ? { basedOn: original.basedOn } : {}),
  };
  let built: ReturnType<typeof buildManifest>;
  try {
    built = buildManifest(submission, baseMeta);
  } catch (error) {
    throw new HttpError(422, 'Could not build the pack manifest.', [error instanceof Error ? error.message : String(error)]);
  }
  const targetDir = `community-packs/${id}/${version}`;
  const oldPolicyFiles = submission.mode === 'edit' && source
    ? await getDirectory(`/repos/${owner}/${repo}/contents/${source.directory}/policies`, token)
    : [];
  // Indented so a reviewer sees which values an edit changed.
  const file = (path: string, value: unknown) => ({ path, mode: '100644', type: 'blob', content: `${JSON.stringify(value, null, 2)}\n` });
  const entries = [
    file(`${targetDir}/manifest.json`, built.manifest),
    ...built.files.map(({ file: name, policy }) => file(`${targetDir}/policies/${name}`, {
      name: policy.name,
      description: policy.description,
      platforms: policy.platforms,
      technologies: policy.technologies,
      settings: policy.settings,
      ...(policy.templateReference ? { templateReference: policy.templateReference } : {}),
      ...(policy.windowsUpdatePolicy ? { windowsUpdatePolicy: policy.windowsUpdatePolicy } : {}),
    })),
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
  const action = submission.mode === 'edit' ? 'Update' : 'Add';
  const commit = await github<{ sha: string }>(`/repos/${owner}/${repo}/git/commits`, token, {
    method: 'POST',
    body: JSON.stringify({ message: `${action} community pack ${id} ${version}`, tree: tree.sha, parents: [branchInfo.object.sha] }),
  });
  const moveBranch = () => github(`/repos/${owner}/${repo}/git/refs/heads/${targetBranch}`, token, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: true }) });
  if (existing) await moveBranch();
  else {
    // A 422 means the branch is left over from a closed pull request; reuse it.
    await github(`/repos/${owner}/${repo}/git/refs`, token, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${targetBranch}`, sha: commit.sha }) })
      .catch((error) => {
        if (error instanceof HttpError && error.message.includes('(422)')) return moveBranch();
        throw error;
      });
  }
  const otherAuthors = original ? authors.filter((person) => person.id !== user.id) : [];
  // The site's copy of the source version, unless it is older than GitHub's (the site deploys after a merge).
  const published = source
    ? await siteJson<{ manifest: { updatedAt: string }; policies: ReviewPolicy[] }>(env, `community-packs/${encodeURIComponent(id)}/${encodeURIComponent(source.manifest.version)}.json`)
    : undefined;
  const previous = published?.manifest.updatedAt === source?.manifest.updatedAt ? published?.policies : undefined;
  const policies: ReviewPolicy[] = built.files.map(({ policy }) => policy);
  const rootIds = [...policies, ...previous ?? []].flatMap((policy) => policy.settings.map(({ settingInstance }) => settingInstance.settingDefinitionId));
  const definitions = await siteDefinitions(env, rootIds);
  const settingsNotes = [
    source && !previous ? `_Version \`${source.manifest.version}\` could not be read from the site to compare, so every setting is listed._` : '',
    definitions ? '' : '_Setting names could not be loaded from the site, so setting ids are shown._',
  ].filter(Boolean);
  const intro = [
    `Submitted by @${user.login} (GitHub user ID ${user.id})`,
    otherAuthors.length ? `Original authors: ${otherAuthors.map((person) => `@${person.login}`).join(', ')}` : '',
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
  ].filter(Boolean).join('\n');
  const review = [
    `## Maintainer review`,
    `- [ ] Verify the stated audience and purpose.`,
    `- [ ] Review configured values, platforms and potential conflicts.`,
    `- [ ] Check references, deployment notes and licensing.`,
    `- [ ] \`check-community-packs\` passes when run locally on this branch (settings match the catalog; no checks run on this pull request).`,
  ].join('\n');
  const heading = [previous ? `## Changes from version \`${source!.manifest.version}\`` : '## Settings', ...settingsNotes, ''].join('\n');
  let settings: string;
  try {
    // What is left once the rest of the description is in, less a margin for the joins.
    const budget = PR_BODY_LIMIT - intro.length - review.length - heading.length - 100;
    settings = reviewMarkdown(policies, previous, definitions ?? new Map(), budget);
  } catch {
    settings = 'The settings could not be summarised. See **Files changed**.';
  }
  const description = {
    title: `${action} community pack: ${built.manifest.title} ${built.manifest.version}`,
    body: [intro, '', heading, settings, '', review].join('\n'),
  };
  let updated = !!existing;
  let pr: GitHubResponse;
  if (existing) {
    pr = await github<GitHubResponse>(`/repos/${owner}/${repo}/pulls/${existing.number}`, token, { method: 'PATCH', body: JSON.stringify(description) });
  } else {
    try {
      pr = await github<GitHubResponse>(`/repos/${owner}/${repo}/pulls`, token, { method: 'POST', body: JSON.stringify({ ...description, head: targetBranch, base: env.GITHUB_DEFAULT_BRANCH }) });
    } catch (error) {
      // A double-click can open the PR between openSubmissions() and POST /pulls; update it instead of returning 502.
      if (!(error instanceof HttpError && error.message.includes('(422)'))) throw error;
      const raced = (await openSubmissions(token, owner, repo)).find((item) => item.head.ref.toLowerCase() === targetBranch.toLowerCase());
      if (!raced) throw error;
      updated = true;
      pr = await github<GitHubResponse>(`/repos/${owner}/${repo}/pulls/${raced.number}`, token, { method: 'PATCH', body: JSON.stringify(description) });
    }
  }
  if (!pr.html_url || !pr.number) throw new HttpError(502, 'GitHub created a pull request but returned no URL or number.');
  return json({ pullRequestUrl: pr.html_url, number: pr.number, updated });
}

function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) return json({ error: error.message, ...(error.details.length ? { details: error.details } : {}) }, error.status);
  console.error('Community pack submission failed.', error);
  return json({ error: 'The submission service encountered an unexpected error.' }, 500);
}

/** Per-user Durable Object that serialises concurrent /submit calls so the 3-PR limit cannot be raced. */
export class SubmitLock {
  private tail: Promise<void> = Promise.resolve();

  constructor(_state: unknown, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const user = await sessionUser(request, this.env);
      return await submit(request, this.env, user);
    } catch (error) {
      return errorResponse(error);
    } finally {
      release();
    }
  }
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
    const user = await sessionUser(request, env);
    if (env.SUBMIT_LOCK) {
      const stub = env.SUBMIT_LOCK.get(env.SUBMIT_LOCK.idFromName(String(user.id)));
      return stub.fetch(request);
    }
    return submit(request, env, user);
  }
  throw new HttpError(405, 'Method not allowed.');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return cors(request, env, await route(request, env));
    } catch (error) {
      return cors(request, env, errorResponse(error));
    }
  },
};

export const testHelpers = { derLength, pkcs8 };
