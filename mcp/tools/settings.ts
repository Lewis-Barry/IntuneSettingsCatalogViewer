import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { settingIndex, categoryById, categoryTree, allBaselineShards, baselineIndex, oibCurrent, endpointProfiles, endpointProfileNames } from '../data.ts';
import { reply, errorReply, capped, moreNote, matchesPlatform, siteUrl, fmtDefault, limitArg, readOnly, oneLine, label } from '../format.ts';
import { getSettingScope, isDeprecated, isDeprecatedOption, type SettingDefinition, type CategoryTreeNode } from '../../src/lib/types.ts';
import { getCspPath } from '../../src/lib/settings-grouping.ts';
import { skuLabel, matchesWindowsCompatibility } from '../../src/lib/sku-labels.ts';
import { flattenOIBSettings } from '../../src/lib/oib-types.ts';
import { fmtValue } from '../../src/lib/oib-export-shared.ts';
import { compact, idQuery } from '../../src/lib/id-query.ts';
import type { BaselineSetting } from '../../src/lib/baseline-types.ts';

// getCspPath joins baseUri + '/' + offsetUri, and offsetUri already starts with '/'.
const cspPath = (s: SettingDefinition) => getCspPath(s).replace(/(?<!^\.)\/{2,}/g, '/');

/** Nearby CSP nodes are leads for investigation, not necessarily dependencies. Deprecated settings are never leads. */
export function relatedSettings(setting: SettingDefinition, all: Iterable<SettingDefinition>): SettingDefinition[] {
  if (!setting.baseUri || !setting.offsetUri || setting.offsetUri.replace(/^\/+/, '').split('/').length < 2) return [];
  const path = cspPath(setting).replace(/\/+$/, '');
  const parent = path.slice(0, path.lastIndexOf('/')).toLowerCase();
  return [...all].filter((other) => {
    if (other.id === setting.id || !other.baseUri || !other.offsetUri || isDeprecated(other)) return false;
    const otherPath = cspPath(other).replace(/\/+$/, '');
    return otherPath.slice(0, otherPath.lastIndexOf('/')).toLowerCase() === parent;
  }).sort((a, b) => label(a).localeCompare(label(b)));
}

/** Deprecated settings are hidden unless asked for; Endpoint Security settings get a one-tier relevance boost. */
export async function searchSettings(args: { query: string; platform?: string; scope?: 'device' | 'user'; limit?: number; includeDeprecated?: boolean }) {
  const [{ all }, profiles] = await Promise.all([settingIndex(), endpointProfiles()]);
  // Collapse repeated slashes like cspPath does, so pasted OMA-URIs still match.
  const terms = args.query.toLowerCase().replace(/(?<!^\.)\/{2,}/g, '/').split(/\s+/).filter(Boolean);
  const scored: Array<{ s: SettingDefinition; score: number; endpoint: number }> = [];
  for (const s of all) {
    if (!matchesPlatform(s.applicability?.platform, args.platform)) continue;
    if (args.scope && getSettingScope(s.baseUri) !== args.scope) continue;
    if (!args.includeDeprecated && isDeprecated(s)) continue;
    const display = label(s).toLowerCase();
    const mid = `${s.name ?? ''} ${(s.keywords ?? []).join(' ')} ${cspPath(s)} ${s.id}`.toLowerCase();
    const desc = (s.description ?? '').toLowerCase();
    const cid = compact(s.id);
    if (!terms.every((t) => display.includes(t) || mid.includes(t) || desc.includes(t) || (idQuery(t) !== null && cid.includes(idQuery(t)!)))) continue;
    const score = display === terms.join(' ') ? 4 : terms.every((t) => display.includes(t)) ? 3 : terms.every((t) => display.includes(t) || mid.includes(t)) ? 2 : 1;
    // An Endpoint Security setting ranks one relevance tier higher, so it can tie with a closer name match and win.
    const endpoint = endpointProfileNames(profiles, s).length ? 1 : 0;
    scored.push({ s, score: score + endpoint, endpoint });
  }
  scored.sort((a, b) => b.score - a.score || b.endpoint - a.endpoint || label(a.s).localeCompare(label(b.s)));
  const { shown, more } = capped(scored.map((x) => x.s), args.limit);
  return { items: shown, more, total: scored.length };
}

async function searchMarkdown(items: SettingDefinition[]) {
  const [cats, profiles] = await Promise.all([categoryById(), endpointProfiles()]);
  return items
    .map((s) => {
      const def = fmtDefault(s);
      const endpoint = endpointProfileNames(profiles, s);
      return `- **${label(s)}**${isDeprecated(s) ? ' ⚠ DEPRECATED — do not recommend or configure' : ''} — ${s.applicability?.platform ?? '?'} · ${getSettingScope(s.baseUri)} · ${cats.get(s.categoryId)?.displayName ?? s.categoryId}${endpoint.length ? ` · Endpoint Security: ${endpoint.join(', ')}` : ''}\n  \`${s.id}\`${s.description ? ` — ${oneLine(s.description)}` : ''}${def ? `\n  Catalog default: ${oneLine(def, 120)}` : ''}`;
    })
    .join('\n');
}

function findInBaseline(list: BaselineSetting[] | undefined, id: string): BaselineSetting | undefined {
  for (const b of list ?? []) {
    if (b.settingDefinitionId === id) return b;
    const hit = findInBaseline(b.children, id);
    if (hit) return hit;
  }
  return undefined;
}

async function recommendedBy(s: SettingDefinition): Promise<string[]> {
  const [shards, idx, oib] = await Promise.all([allBaselineShards(), baselineIndex(), oibCurrent()]);
  const familyName = new Map(idx.families.map((f) => [f.baseId, f.displayName]));
  const rows: string[] = [];
  for (const shard of shards) {
    const hit = findInBaseline(shard.settings, s.id);
    if (hit) rows.push(`- Microsoft baseline default **${familyName.get(shard.baseId) ?? shard.displayName} — ${shard.displayVersion}**: ${hit.value ?? '(configured)'}`);
  }
  for (const p of oib.policies) {
    const hit = flattenOIBSettings(p.settings).find((f) => f.definitionId === s.id);
    if (hit) rows.push(`- OIB configured value **${p.name}**: ${fmtValue(hit.value, s) || '(configured)'}`);
  }
  return rows;
}

export async function getSettingDetail(args: { id?: string; name?: string }): Promise<{ kind: 'found' | 'ambiguous' | 'notFound'; markdown: string }> {
  const { all, byId, children } = await settingIndex();
  let s = args.id ? byId.get(args.id) : undefined;
  if (!s) {
    const needle = (args.name ?? args.id ?? '').toLowerCase();
    const exact = all.filter((x) => x.displayName?.toLowerCase() === needle || x.name?.toLowerCase() === needle);
    if (exact.length > 1) {
      const { shown, more } = capped(exact, 20);
      return { kind: 'ambiguous', markdown: `"${args.name ?? args.id}" matches ${exact.length} settings — call get_setting with one of these ids:\n${await searchMarkdown(shown)}${moreNote(more)}` };
    }
    s = exact[0];
    if (!s) {
      const { items } = await searchSettings({ query: needle, limit: 10 });
      return { kind: 'notFound', markdown: `No setting with that id or exact name.${items.length ? `\nDid you mean:\n${await searchMarkdown(items)}` : ''}` };
    }
  }

  const [cats, profiles] = await Promise.all([categoryById(), endpointProfiles()]);
  const app = (s.applicability ?? {}) as Record<string, unknown> & { windowsSkus?: string[] };
  const vd = (s.valueDefinition ?? {}) as Record<string, unknown>;
  const out: string[] = [`# ${label(s)}`, `\`${s.id}\` · ${siteUrl(s.id)}`, `Category: ${cats.get(s.categoryId)?.displayName ?? s.categoryId} · Scope: ${getSettingScope(s.baseUri)}`];
  if (isDeprecated(s)) out.push('', '## ⚠ Deprecated', 'Microsoft marks this setting deprecated. Do not recommend it or put it in a policy; use search_settings to find the current setting for the same outcome.');
  const endpoint = endpointProfileNames(profiles, s);
  out.push('', '## Policy type', endpoint.length
    ? `Endpoint Security: ${endpoint.join(', ')}. Prefer an Endpoint Security policy unless the user asks for Settings Catalog.`
    : 'Settings Catalog only; no Endpoint Security profile contains this setting.');

  if (s.description) out.push('', '## Description', s.description.trim());
  if (s.helpText && s.helpText.trim() !== s.description?.trim()) out.push('', s.helpText.trim());

  out.push('', '## Catalog default', fmtDefault(s) ?? 'No default defined in the catalog.');
  if (s.options?.length) {
    const { shown, more } = capped(s.options, 50);
    out.push('', `## Options (${s.options.length})`, ...shown.map((o) => `- ${oneLine(o.displayName, 200)}${o.itemId === s.defaultOptionId ? ' ✓ catalog default' : ''}${isDeprecatedOption(o) ? ' ⚠ deprecated — do not use' : ''} — \`${o.itemId}\``), moreNote(more));
  }
  const constraints = [
    vd.minimumValue !== undefined && `min value ${vd.minimumValue}`,
    vd.maximumValue !== undefined && `max value ${vd.maximumValue}`,
    vd.minimumLength !== undefined && `min length ${vd.minimumLength}`,
    vd.maximumLength !== undefined && `max length ${vd.maximumLength}`,
    vd.format && vd.format !== 'none' && `format ${vd.format}`,
    vd.isSecret && 'secret',
  ].filter(Boolean);
  if (constraints.length) out.push('', '## Value constraints', constraints.join(' · '));

  const csp = cspPath(s);
  if (csp) out.push('', '## CSP / OMA-URI path', `\`${csp}\``);

  const skus = app.windowsSkus ?? [];
  out.push('', '## Applicability',
    `Platform: ${app.platform ?? '?'} · Technologies: ${app.technologies ?? '?'}`,
    ...(app.minimumSupportedVersion || app.maximumSupportedVersion ? [`OS version: ${app.minimumSupportedVersion ?? 'any'} – ${app.maximumSupportedVersion ?? 'any'}`] : []),
    ...(skus.length ? [
      `Windows SKUs: ${skus.map(skuLabel).join(', ')}`,
      `Enterprise-only (not on Pro): ${matchesWindowsCompatibility(skus, 'enterprise-only') ? 'yes' : 'no'} · AVD multi-session: ${matchesWindowsCompatibility(skus, 'avd-multisession') ? 'yes' : 'no'}`,
    ] : []),
  );

  const parents = (s.dependentOn ?? []).map((d) => byId.get(d.parentSettingId)).filter((p): p is SettingDefinition => !!p);
  if (parents.length) {
    const unique = [...new Map(parents.map((parent) => [parent.id, parent])).values()];
    out.push('', '## Parent', ...unique.map((parent) => {
      const options = parent.options?.filter((option) =>
        s.dependentOn?.some((dependency) => dependency.parentSettingId === parent.id && dependency.dependentOn === option.itemId) &&
        option.dependedOnBy?.some((child) => child.dependedOnBy === s.id)) ?? [];
      return `- ${label(parent)} — \`${parent.id}\`${options.length ? ` · Available under: ${options.map((option) => `${oneLine(option.displayName, 200)} (\`${option.itemId}\`)`).join(', ')}` : ''}`;
    }));
  }
  const kids = children.get(s.id) ?? [];
  if (kids.length) {
    const { shown, more } = capped(kids, 30);
    out.push('', '## Child settings', ...shown.map((k) => `- ${label(k)} — \`${k.id}\``), moreNote(more));
  }
  const related = relatedSettings(s, all);
  if (related.length) {
    const { shown, more } = capped(related, 15);
    out.push('', '## Nearby CSP settings',
      'These share a CSP path, but are not necessarily prerequisites. Check their details and Microsoft documentation when assessing what the requested behavior needs.',
      ...shown.map((item) => `- ${label(item)} — \`${item.id}\`${item.description ? ` — ${oneLine(item.description, 400)}` : ''}${fmtDefault(item) ? ` · Catalog default: ${oneLine(fmtDefault(item), 120)}` : ''}`),
      moreNote(more));
  }
  if (s.infoUrls?.length) out.push('', '## Learn more', ...s.infoUrls.map((u) => `- ${u}`));

  const rec = await recommendedBy(s);
  out.push('', '## Baseline defaults and OIB configured values', ...(rec.length ? rec : ['No Microsoft security baseline or OpenIntuneBaseline policy includes this setting.']));
  return { kind: 'found', markdown: out.join('\n') };
}

export async function listCategories(args: { parentId?: string; platform?: string }): Promise<CategoryTreeNode[]> {
  const tree = await categoryTree();
  let nodes = tree;
  if (args.parentId) {
    const find = (list: CategoryTreeNode[]): CategoryTreeNode | undefined => {
      for (const n of list) { if (n.id === args.parentId) return n; const hit = find(n.children); if (hit) return hit; }
      return undefined;
    };
    nodes = find(tree)?.children ?? [];
  }
  return nodes.filter((n) => matchesPlatform(n.platforms, args.platform));
}

export function register(server: McpServer): void {
  const annotations = readOnly;

  server.registerTool('search_settings', {
    title: 'Search Intune settings',
    description: 'Search the Microsoft Intune Settings Catalog across all platforms, including Windows Update for Business client settings. Setting usage can include configuration, compliance or both. For classic compliance settings use compliance_settings. Matches display name, name, keywords, CSP path and description; every word must match. Deprecated settings are hidden unless includeDeprecated is true; never recommend or configure one. Settings in an Endpoint Security profile rank first and name their profile: recommend those over Settings Catalog equivalents unless the user asks for Settings Catalog. Use this to find a setting id, call get_setting for details, or create_settings_policy to build an importable policy.',
    inputSchema: {
      query: z.string().trim().min(1).describe('Keywords, e.g. "bitlocker startup pin"'),
      platform: z.string().optional().describe('Platform filter, e.g. windows10, macOS, iOS, android, linux'),
      scope: z.enum(['device', 'user']).optional(),
      includeDeprecated: z.boolean().optional().describe('Include deprecated settings, only to look up or replace an existing deprecated setting'),
      limit: limitArg,
    },
    annotations,
  }, async (args) => {
    const { items, more, total } = await searchSettings(args);
    if (!total) return reply(`No settings match "${args.query}".`);
    return reply(`${total} settings match "${args.query}":\n${await searchMarkdown(items)}${moreNote(more)}`);
  });

  server.registerTool('get_setting', {
    title: 'Get Intune setting details',
    description: 'Full details for one Intune Settings Catalog setting: deprecation status, whether an Endpoint Security profile contains it, description, default value/option, all options, value constraints, CSP/OMA-URI path, platform, Windows SKUs, OS versions, parent/child and nearby CSP settings, documentation links, Microsoft security baseline defaults and OIB configured values. Never recommend a deprecated setting or option. Nearby settings are leads, not confirmed dependencies. Pass the setting id (from search_settings) or its exact display name.',
    inputSchema: {
      id: z.string().trim().optional().describe('Setting definition id'),
      name: z.string().trim().optional().describe('Exact display name, if the id is unknown'),
    },
    annotations,
  }, async (args) => {
    if (!args.id && !args.name) return errorReply('Provide either id or name.');
    const d = await getSettingDetail(args);
    return d.kind === 'notFound' ? errorReply(d.markdown) : reply(d.markdown);
  });

  server.registerTool('list_categories', {
    title: 'List Intune setting categories',
    description: 'Browse the Settings Catalog category tree. Without parentId returns the top-level categories; with parentId returns that category\'s subcategories. Each row shows its setting count.',
    inputSchema: {
      parentId: z.string().optional().describe('Category id to list the children of'),
      platform: z.string().optional().describe('Platform filter, e.g. windows10, macOS'),
    },
    annotations,
  }, async (args) => {
    const nodes = await listCategories(args);
    if (!nodes.length) return reply('No categories found.');
    return reply(nodes.map((n) => `- ${n.displayName} — \`${n.id}\` · ${n.settingCount} settings${n.children.length ? `, ${n.children.length} sub` : ''}`).join('\n'));
  });
}

export async function selfCheck(): Promise<void> {
  const id = 'device_vendor_msft_policy_config_devicelock_preventenablinglockscreencamera';
  const hits = await searchSettings({ query: 'lock screen camera' });
  assert.ok(hits.items.some((s) => s.id === id), 'search finds lock screen camera');
  const wufbClientId = 'device_vendor_msft_policy_config_update_allowmuupdateservice';
  const wufbClientSettings = await searchSettings({ query: 'Allow MU Update Service', platform: 'windows10' });
  assert.ok(wufbClientSettings.items.some((s) => s.id === wufbClientId), 'search finds a WUfB client setting');
  const d = await getSettingDetail({ id });
  assert.equal(d.kind, 'found');
  assert.match(d.markdown, /## Catalog default\n\S/);
  assert.match(d.markdown, /Microsoft baseline default \*\*Security Baseline for Windows/);
  assert.match(d.markdown, /`\.\/Device\/Vendor\/MSFT\/Policy\/Config\/DeviceLock\/PreventEnablingLockScreenCamera`/);
  const sloppy = await searchSettings({ query: './Device/Vendor/MSFT/Policy//Config/DeviceLock/PreventEnablingLockScreenCamera' });
  assert.ok(sloppy.items.some((s) => s.id === id), 'search tolerates double slashes in a pasted path');
  for (const [q, want] of [
    ['./Device/Vendor/MSFT/Policy//Config/Maps/EnableOfflineMapsAutoUpdate', 'device_vendor_msft_policy_config_maps_enableofflinemapsautoupdate'],
    ['EnableOfflineMapsAutoUpdate', 'device_vendor_msft_policy_config_maps_enableofflinemapsautoupdate'],
    ['/com.android.deviceRestrictionPolicy///networkEscapeHatchAllowed/', 'com.android.devicerestrictionpolicy.networkescapehatchallowed'],
    ['config/maps/enableoffline', 'device_vendor_msft_policy_config_maps_enableofflinemapsautoupdate'],
  ] as const) {
    assert.ok((await searchSettings({ query: q })).items.some((s) => s.id === want), `search finds ${want} from "${q}"`);
  }
  const maps = await searchSettings({ query: 'EnableOfflineMapsAutoUpdate' });
  assert.match(await searchMarkdown(maps.items), /Catalog default: Not configured\. User's choice\. \(65535\)/, 'search lists the numeric default');
  const child = 'user_vendor_msft_policy_config_access16v2~policy~l_microsoftofficeaccess~l_applicationsettings~l_security~l_cryptography_l_setcngpasswordspincount_l_setcngpasswordspincountspinid';
  assert.match((await getSettingDetail({ id: child })).markdown, /Available under: Enabled \(`/);
  const refresh = (await getSettingDetail({ id: 'device_vendor_msft_dmclient_provider_{providerid}_configrefresh_cadence' })).markdown;
  assert.match(refresh, /## Nearby CSP settings/);
  assert.match(refresh, /Config refresh.*configrefresh_enabled.*periodic settings refresh/);
  assert.equal((await getSettingDetail({ name: 'Value' })).kind, 'ambiguous');
  assert.ok((await listCategories({})).length > 5);

  const deprecated = 'com.apple.security.firewall_enablelogging';
  assert.ok(!(await searchSettings({ query: 'firewall logging', platform: 'macOS' })).items.some((s) => s.id === deprecated), 'search hides deprecated settings');
  const withDeprecated = await searchSettings({ query: 'firewall logging', platform: 'macOS', includeDeprecated: true });
  assert.ok(withDeprecated.items.some((s) => s.id === deprecated), 'search can include deprecated settings on request');
  assert.match(await searchMarkdown(withDeprecated.items), /DEPRECATED/);
  assert.match((await getSettingDetail({ id: deprecated })).markdown, /## ⚠ Deprecated/);
  const profiles = await endpointProfiles();
  const fileVault = await searchSettings({ query: 'filevault', platform: 'macOS' });
  const firstEndpoint = fileVault.items.findIndex((s) => endpointProfileNames(profiles, s).length);
  const nameOnly = fileVault.items.findIndex((s) => s.displayName === 'FileVault Policy');
  assert.ok(firstEndpoint >= 0 && firstEndpoint < nameOnly, 'Endpoint Security settings outrank equally relevant Settings Catalog-only settings');
  assert.match((await getSettingDetail({ id: 'com.apple.mcx.filevault2_enable' })).markdown, /Endpoint Security: MacOS Filevault/);
  assert.match((await getSettingDetail({ id: 'device_vendor_msft_bitlocker_requiredeviceencryption' })).markdown, /Endpoint Security: BitLocker/);
  assert.match((await getSettingDetail({ id: id })).markdown, /Settings Catalog only/);
}
