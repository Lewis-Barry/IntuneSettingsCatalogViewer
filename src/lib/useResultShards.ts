import { useEffect, useState } from 'react';
import { loadBrowserJson } from './browser-data';

/** Load the requested result set in one batch. Keep successes across scopes
 *  and retries without rebuilding large feeds on every response. */
export function useResultShards<T>(dir: string, ids: string[], initial?: [string, T], versions?: Record<string, string>) {
  const [shards, setShards] = useState(() => new Map(initial ? [initial] : []));
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const missingKey = ids.filter((id) => !shards.has(id) && !failed.has(id)).join(',');

  useEffect(() => {
    if (!missingKey) return;
    let cancelled = false;
    const missing = missingKey.split(',');
    Promise.allSettled(missing.map((id) => loadBrowserJson<T>(
      `${dir}/${id}.json${versions?.[id] ? `?v=${versions[id]}` : ''}`,
    ))).then((results) => {
      if (cancelled) return;
      const loaded: [string, T][] = [];
      const errors: string[] = [];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') loaded.push([missing[i], result.value]);
        else errors.push(missing[i]);
      });
      if (loaded.length) setShards((prev) => new Map([...prev, ...loaded]));
      if (errors.length) setFailed((prev) => new Set([...prev, ...errors]));
    });
    return () => { cancelled = true; };
  }, [dir, missingKey, versions]);

  return { shards, failed, retry: () => setFailed(new Set()) };
}
