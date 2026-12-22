import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { categoryById, changelog, changelogSummaries } from '../data.ts';
import type { ChangelogSettingRef, ChangelogChange, ChangelogCategoryChange } from '../../src/lib/types.ts';
import { reply, errorReply, capped, moreNote, matchesPlatform, limitArg, readOnly, oneLine } from '../format.ts';

const KINDS = ['added', 'removed', 'changed'] as const;
type Kind = (typeof KINDS)[number];
const CATEGORY_LISTS = { added: 'categoriesAdded', removed: 'categoriesRemoved', changed: 'categoriesChanged' } as const;

export async function listChanges(args: { since?: string; until?: string; kind?: Kind; platform?: string; query?: string; limit?: number }) {
  const entries = [...(await changelog())].sort((a, b) => b.date.localeCompare(a.date));
  const dates = entries.map((e) => e.date);
  const bounded = !!(args.since || args.until);
  const inRange = bounded
    ? entries.filter((e) => (!args.since || e.date >= args.since) && (!args.until || e.date <= args.until))
    : entries.slice(0, 1);
  const q = args.query?.toLowerCase();
  const wanted = (r: { id: string; displayName: string; categoryName?: string; platform?: string }) =>
    matchesPlatform(r.platform, args.platform) &&
    (!q || [r.displayName, r.categoryName, r.id].some((x) => x?.toLowerCase().includes(q)));

  // Category ids are reissued over time, so a past parent is often known only from the changelog itself.
  const categoryNames = new Map([
    ...entries.flatMap((e) => KINDS.flatMap((kind) => e[CATEGORY_LISTS[kind]] ?? [])),
    ...(await categoryById()).values(),
  ].map((c) => [`"${c.id}"`, c.displayName]));
  const fieldLines = (fields: ChangelogChange['fields'] = []) => fields.map((f) => {
    const show = (value: string) => oneLine((f.field === 'parentCategoryId' && categoryNames.get(value)) || value, 80);
    return `\n  - ${f.field}: ${show(f.oldValue)} → ${show(f.newValue)}`;
  }).join('');

  // One flat row per setting or category so the cap applies across all dates and kinds.
  const rows: Array<{ date: string; kind: Kind; text: string }> = [];
  const totals: Record<Kind, number> = { added: 0, removed: 0, changed: 0 };
  const categoryTotals: Record<Kind, number> = { added: 0, removed: 0, changed: 0 };
  for (const e of inRange) {
    for (const kind of KINDS) {
      if (args.kind && args.kind !== kind) continue;
      for (const r of (e[kind] as Array<ChangelogSettingRef & Partial<ChangelogChange>>).filter(wanted)) {
        totals[kind]++;
        const where = `${r.platform ?? '?'} · ${r.categoryName ?? r.categoryId}`;
        rows.push({ date: e.date, kind, text: `- **${r.displayName}** — ${where}\n  \`${r.id}\`${fieldLines(r.fields)}` });
      }
      // wanted() drops these when a platform is asked for: the changelog records none for categories.
      for (const c of ((e[CATEGORY_LISTS[kind]] ?? []) as Array<Omit<ChangelogCategoryChange, 'fields'> & Partial<ChangelogCategoryChange>>).filter(wanted)) {
        categoryTotals[kind]++;
        rows.push({ date: e.date, kind, text: `- Category **${c.displayName}**\n  \`${c.id}\`${fieldLines(c.fields)}` });
      }
    }
  }

  if (!rows.length) {
    const window = dates.length ? `${dates[dates.length - 1]} … ${dates[0]}` : 'none';
    return `No changes found${bounded ? ` between ${args.since ?? 'start'} and ${args.until ?? 'now'}` : ''} for these filters.\n\nChangelog coverage: ${window} (${dates.length} dates).\nAvailable dates: ${dates.join(', ')}`;
  }

  const { shown, more } = capped(rows, args.limit);
  const out = [`# Intune Settings Catalog changes`, `${totals.added} settings added · ${totals.removed} removed · ${totals.changed} changed (${inRange.length} date${inRange.length === 1 ? '' : 's'})`];
  if (Object.values(categoryTotals).some(Boolean)) out.push(`${categoryTotals.added} categories added · ${categoryTotals.removed} removed · ${categoryTotals.changed} changed`);
  for (const date of [...new Set(shown.map((r) => r.date))]) {
    out.push('', `## ${date}`);
    for (const kind of KINDS) {
      const mine = shown.filter((r) => r.date === date && r.kind === kind);
      if (mine.length) out.push('', `### ${kind[0].toUpperCase()}${kind.slice(1)}`, ...mine.map((r) => r.text));
    }
  }
  return out.join('\n') + moreNote(more);
}

export async function changelogSummary(args: { date?: string; month?: string }): Promise<{ ok: boolean; markdown: string }> {
  const all = await changelogSummaries();
  const keys = Object.keys(all).sort().reverse();
  const key = args.date ?? args.month ?? keys.find((k) => /^\d{4}-\d{2}-\d{2}$/.test(k));
  const s = key ? all[key] : undefined;
  if (!key || !s) {
    const near = key ? [...keys].sort((a, b) => Math.abs(Date.parse(a) - Date.parse(key)) - Math.abs(Date.parse(b) - Date.parse(key))).slice(0, 8) : keys.slice(0, 8);
    return { ok: false, markdown: `No summary for "${key ?? ''}". Nearest available: ${near.join(', ')}` };
  }
  const out = [`# ${key}: ${s.headline}`];
  if (s.overview) out.push('', s.overview);
  if (s.highlights.length) out.push('', '## Highlights', ...s.highlights.map((h) => `- ${h}`));
  for (const sec of s.sections ?? []) out.push('', `## ${sec.os}`, sec.body);
  if (s.watchOut) out.push('', '## Watch out', s.watchOut);
  return { ok: true, markdown: out.join('\n') };
}

export function register(server: McpServer): void {
  const ro = readOnly;
  server.registerTool('list_changes', {
    title: 'List Settings Catalog changes',
    description: 'Use for "what was added/removed/changed in Intune Settings Catalog" over a period, e.g. "what was released last week": convert to ISO since/until (inclusive). No dates = latest entry only. Includes category changes, except with a platform filter (categories carry no platform). Filters: kind, platform, query (setting/category name or id).',
    inputSchema: {
      since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('ISO date YYYY-MM-DD, inclusive'),
      until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('ISO date YYYY-MM-DD, inclusive'),
      kind: z.enum(KINDS).optional(),
      platform: z.string().optional().describe('e.g. windows10, macOS, iOS, android, linux (substring match)'),
      query: z.string().trim().optional().describe('Substring of setting name, category name or id'),
      limit: limitArg,
    },
    annotations: ro,
  }, async (args) => reply(await listChanges(args)));

  server.registerTool('changelog_summary', {
    title: 'Changelog summary',
    description: 'AI-written headline and highlights for one changelog date (YYYY-MM-DD) or a monthly recap (YYYY-MM). Use for "summarise what changed in August". Default: most recent date.',
    inputSchema: {
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    },
    annotations: ro,
  }, async (args) => {
    const r = await changelogSummary(args);
    return r.ok ? reply(r.markdown) : errorReply(r.markdown);
  });
}

export async function selfCheck(): Promise<void> {
  const r = await listChanges({ since: '2026-09-22', until: '2026-09-22', limit: 100 });
  assert.match(r, /Agent execution/);
  // 2026-03-02 holds category changes only.
  const day0302 = { since: '2026-03-02', until: '2026-03-02', limit: 100 };
  const cats = await listChanges(day0302);
  assert.match(cats, /3 categories added · 0 removed · 10 changed/);
  assert.match(cats, /Category \*\*Microsoft One Note 2016\*\*/);
  assert.match(cats, /parentCategoryId: [^\n]*→ Microsoft One Note 2016/, 'parent ids are shown by name');
  assert.doesNotMatch(await listChanges({ ...day0302, kind: 'changed' }), /3 categories added/);
  assert.match(await listChanges({ ...day0302, query: 'onenote options' }), /0 categories added · 0 removed · 1 changed/);
  assert.match(await listChanges({ ...day0302, platform: 'windows10' }), /No changes found/, 'category changes carry no platform');
  const none = await listChanges({ since: '1999-01-01', until: '1999-01-02' });
  assert.match(none, /Available dates/);
  const day = await changelogSummary({ date: '2026-09-22' });
  assert.ok(day.ok && day.markdown.includes((await changelogSummaries())['2026-09-22'].headline));
  const month = await changelogSummary({ month: '2026-08' });
  assert.ok(month.ok && month.markdown.includes((await changelogSummaries())['2026-08'].overview!));
}
