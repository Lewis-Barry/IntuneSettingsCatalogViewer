import type { BaselineSetting } from './baseline-types';
import { buildChildren } from './custom-baseline-settings';
import type { SettingInstance } from './export-schemas';
import { escapeHtml as escapeMarkup } from './oib-html-export';
import type { SettingDefinition } from './types';

// The settings section of a community pack pull request: friendly names, and on an edit only what changed.
// Used by the submission Worker (community-submit/); keep it free of browser, Node and React imports.

export type ReviewPolicy = {
  name: string;
  settings: Array<{ settingInstance: SettingInstance }>;
  windowsUpdatePolicy?: { resourceType: string; graphPolicy: Record<string, unknown> };
};

/** GitHub refuses a pull request body over 65,536 characters. */
export const PR_BODY_LIMIT = 65_536;
const VALUE_LENGTH = 200;
const OPEN_POLICIES = 5;

function oneLine(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > VALUE_LENGTH ? `${text.slice(0, VALUE_LENGTH)}…` : text;
}

const escapeHtml = (value: string) => escapeMarkup(value).replace(/@/g, '&#64;');

/** Each configured value as `Name › Child: value`, keyed by definition ids so two versions compare like with like. */
export function settingLines(policy: ReviewPolicy, definitions: Map<string, SettingDefinition>): Map<string, string> {
  const lines = new Map<string, string>();
  if (policy.windowsUpdatePolicy) {
    lines.set('@odata.type', policy.windowsUpdatePolicy.resourceType);
    for (const [name, value] of Object.entries(policy.windowsUpdatePolicy.graphPolicy)) {
      if (name === '@odata.type') continue;
      const serialized = JSON.stringify(value);
      lines.set(name, `${escapeHtml(oneLine(name))}: ${escapeHtml(oneLine(serialized ?? ''))}`);
    }
    return lines;
  }
  const walk = (nodes: BaselineSetting[] = [], keys: string[], names: string[]) => {
    for (const node of nodes) {
      const key = [...keys, node.settingDefinitionId];
      const name = [...names, oneLine(node.displayName)];
      // A group with children is only a heading; its children carry the values.
      if (node.value !== undefined || !node.children?.length) lines.set(key.join('/'), `${name.join(' › ')}: ${oneLine(node.value ?? '') || '(empty)'}`);
      walk(node.children, key, name);
    }
  };
  walk(buildChildren({ baselines: definitions, settings: new Map() }, policy.settings.map(({ settingInstance }) => settingInstance)).children, [], []);
  return lines;
}

/** `diff` lines: GitHub colours `+` green and `-` red. Every line starts with one, so a value cannot close the code fence. */
function diffLines(before: Map<string, string>, after: Map<string, string>): { lines: string[]; counts: string } {
  const lines: string[] = [];
  const count = { added: 0, changed: 0, removed: 0 };
  for (const [key, line] of after) {
    const old = before.get(key);
    if (old === undefined) {
      lines.push(`+ ${line}`);
      count.added++;
    } else if (old !== line) {
      lines.push(`- ${old}`, `+ ${line}`);
      count.changed++;
    }
  }
  for (const [key, line] of before) {
    if (after.has(key)) continue;
    lines.push(`- ${line}`);
    count.removed++;
  }
  return { lines, counts: Object.entries(count).filter(([, value]) => value).map(([name, value]) => `${value} ${name}`).join(', ') };
}

/**
 * Markdown listing every setting of a new pack, or only the changes against `previous`, cut to `budget` characters.
 * Policies are matched by name, so a renamed policy shows as removed and added.
 */
export function reviewMarkdown(next: ReviewPolicy[], previous: ReviewPolicy[] | undefined, definitions: Map<string, SettingDefinition>, budget: number): string {
  const policyKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();
  const before = new Map((previous ?? []).map((policy) => [policyKey(policy.name), policy]));
  const blocks: Array<{ title: string; lines: string[]; counts: string }> = [];
  const unchanged: string[] = [];
  for (const policy of next) {
    const old = before.get(policyKey(policy.name));
    before.delete(policyKey(policy.name));
    const diff = diffLines(old ? settingLines(old, definitions) : new Map(), settingLines(policy, definitions));
    const counts = previous ? diff.counts : `${diff.lines.length} setting${diff.lines.length === 1 ? '' : 's'}`;
    if (diff.lines.length) blocks.push({ title: previous && !old ? `${policy.name} (new policy)` : policy.name, lines: diff.lines, counts });
    else unchanged.push(policy.name);
  }
  for (const old of before.values()) blocks.push({ title: `${old.name} (removed)`, ...diffLines(settingLines(old, definitions), new Map()) });

  const out: string[] = [];
  let size = 0;
  let hidden = 0;
  // Room for the closing fence and the "not shown" note.
  const limit = budget - 300;
  const fits = (lines: string[]) => size + lines.reduce((sum, line) => sum + line.length + 1, 0) <= limit;
  const add = (...lines: string[]) => {
    out.push(...lines);
    size += lines.reduce((sum, line) => sum + line.length + 1, 0);
  };
  if (!blocks.length) add(previous ? 'No setting changes.' : 'No settings.', '');
  if (unchanged.length && previous) {
    const line = `Unchanged policies: ${unchanged.map(escapeHtml).join(', ')}`;
    if (fits([line])) add(line, '');
  }
  for (const block of blocks) {
    const open = [`<details${blocks.length <= OPEN_POLICIES ? ' open' : ''}><summary>${escapeHtml(block.title)} (${block.counts})</summary>`, '', '```diff'];
    if (!fits([...open, block.lines[0]])) {
      hidden += block.lines.length;
      continue;
    }
    add(...open);
    for (const line of block.lines) {
      if (fits([line])) add(line);
      else hidden++;
    }
    add('```', '</details>', '');
  }
  if (hidden) out.push(`…and ${hidden} more lines not shown, because GitHub limits a pull request description to ${PR_BODY_LIMIT.toLocaleString('en-US')} characters. See **Files changed**.`);
  return out.join('\n').trim();
}
