import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const version = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);

export function prepare(revision, root = '.') {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Missing commit SHA');
  const buildId = readFileSync(join(root, '.next/BUILD_ID'), 'utf8').trim();
  const out = join(root, 'out');
  if (!buildId || !readFileSync(join(out, 'index.html'), 'utf8').includes(buildId)) {
    throw new Error('Exported homepage does not contain this Next.js build ID');
  }
  const filterCounts = version(readFileSync(join(out, 'filter-counts.json')));
  const marker = JSON.stringify({ revision, buildId, filterCounts });
  writeFileSync(join(out, 'revision.json'), marker);
  unlinkSync(join(out, 'settings-browse.json'));
  return marker;
}

export async function probe(marker, nonce, request = fetch) {
  const { buildId, filterCounts } = JSON.parse(marker);
  const checks = [
    ['/revision.json', (body) => body.trim() === marker],
    ['/', (body) => body.includes('<html') && body.includes(buildId)],
    [`/filter-counts.json?v=${filterCounts}`, (body) => version(body) === filterCounts],
  ];
  const failures = await Promise.all(checks.map(async ([path, matches]) => {
    const url = new URL(path, 'https://intunesettings.app');
    if (nonce) url.searchParams.set('probe', nonce);
    try {
      const response = await request(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
      if (!response.ok) return `${path}: HTTP ${response.status}`;
      if (!matches(await response.text())) return `${path}: stale or unexpected content`;
    } catch (error) {
      return `${path}: ${error.message}`;
    }
  }));
  return failures.filter(Boolean);
}

export async function verify({ MARKER, PUBLISHED_AT, GITHUB_STEP_SUMMARY }, request = fetch) {
  for (let attempt = 1; attempt <= 12; attempt++) {
    const [normal, fresh] = await Promise.all([probe(MARKER, undefined, request), probe(MARKER, Date.now(), request)]);
    const seconds = Math.round(Date.now() / 1000 - Number(PUBLISHED_AT));
    const status = `+${seconds}s — normal: ${normal.join(', ') || 'OK'}; cache-busted: ${fresh.join(', ') || 'OK'}`;
    console.log(status);
    appendFileSync(GITHUB_STEP_SUMMARY, `- ${status}\n`);
    if (!fresh.length) {
      if (normal.length) console.warn(`::warning::Fresh deployment verified; normal CDN requests differ: ${normal.join(', ')}`);
      return;
    }
    if (attempt < 12) await delay(5000);
  }
  throw new Error('Public Pages verification timed out');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'prepare') {
    appendFileSync(process.env.GITHUB_OUTPUT, `marker=${prepare(process.argv[3])}\n`);
  } else if (process.argv[2] === 'verify') {
    await verify(process.env);
  } else {
    throw new Error('Expected prepare <revision> or verify');
  }
}
