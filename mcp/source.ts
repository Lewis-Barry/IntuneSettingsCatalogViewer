// Fetches repo data files from GitHub raw and keeps them in memory for the life of the
// process. ponytail: memory only, no disk cache — an opt-in disk cache is the upgrade
// path if offline use is ever needed.
export const REPO = process.env.INTUNE_MCP_REPO ?? 'Lewis-Barry/IntuneSettingsCatalogViewer';
export const REF = process.env.INTUNE_MCP_REF ?? 'main';
const MAX_AGE_MS = 6 * 3600e3;
// Generous: settings.json is ~5 MB gzip; this only guards against a stalled connection.
const TIMEOUT_MS = 120_000;

interface Entry { data: unknown; etag: string | null; checkedAt: number }

export function createSource(fetchFn: typeof fetch = fetch, now: () => number = Date.now) {
  const memo = new Map<string, Entry>();
  const inflight = new Map<string, Promise<unknown>>();
  const stalePaths = new Set<string>();
  // A full https URL (the GitHub API folder listing for community packs) is fetched as is.
  const api = (path: string) => path.startsWith('https://api.github.com/');
  const url = (path: string) => path.startsWith('https://') ? path : `https://raw.githubusercontent.com/${REPO}/${REF}/${path}`;

  async function load(path: string): Promise<unknown> {
    const hit = memo.get(path);
    if (hit && now() - hit.checkedAt < MAX_AGE_MS) return hit.data;
    try {
      const res = await fetchFn(url(path), {
        headers: {
          ...(hit?.etag ? { 'If-None-Match': hit.etag } : {}),
          // Only the GitHub API needs it (rate limit); never sent to any other host.
          ...(api(path) && process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 304 && hit) {
        hit.checkedAt = now();
        stalePaths.delete(path);
        return hit.data;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      memo.set(path, { data, etag: res.headers.get('etag'), checkedAt: now() });
      stalePaths.delete(path);
      return data;
    } catch (err) {
      if (hit) {
        // Serve the old copy and wait 5 minutes before trying GitHub again,
        // instead of re-downloading (and maybe hanging) on every tool call.
        hit.checkedAt = now() - MAX_AGE_MS + 5 * 60e3;
        stalePaths.add(path);
        return hit.data;
      }
      const msg = (err as Error).message;
      throw new Error(api(path)
        ? `failed to load ${path} from the GitHub API: ${msg}${msg === 'HTTP 403' ? ' (rate limit; set GITHUB_TOKEN to raise it)' : ''}`
        : `failed to load ${path} from GitHub raw: ${msg}`);
    }
  }

  return {
    stalePaths,
    json<T>(path: string): Promise<T> {
      let p = inflight.get(path);
      if (!p) { p = load(path).finally(() => inflight.delete(path)); inflight.set(path, p); }
      return p as Promise<T>;
    },
  };
}

export const source = createSource();
