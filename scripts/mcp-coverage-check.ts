// Every site page must have an MCP decision: the MCP tools that answer the same questions, or the reason it has none.
// A new page without an entry fails CI, so new features cannot silently skip the MCP (mcp/, published to npm).
// Run: npm run check-mcp-coverage
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

type Decision = string[] | { none: string };

export const COVERAGE: Record<string, Decision> = {
  '/': ['search_settings', 'get_setting', 'list_categories'],
  '/setting/[id]': ['get_setting'],
  '/changelog': ['list_changes', 'changelog_summary'],
  '/compliance': ['compliance_settings'],
  '/windows-update': ['windows_update_settings', 'create_wufb_policy', 'search_settings'],
  '/baseline': ['oib_lookup'],
  '/baseline/changelog': ['oib_lookup'],
  '/baselines': ['list_baselines', 'get_baseline'],
  '/baselines/changelog': ['compare_baseline_versions'],
  '/ent-exclusive': ['windows_sku_availability'],
  '/avd-multisession': ['windows_sku_availability'],
  '/policy-packs': ['list_policy_packs'],
  '/policy-packs/[directory]': ['get_policy_pack'],
  '/policy-packs/combine': ['combine_policy_packs'],
  '/policy-packs/community': ['list_policy_packs'],
  '/policy-packs/community/[id]/[version]': ['get_policy_pack'],
  '/policy-packs/community/editor': { none: 'creates and submits a pack; the MCP is read-only' },
  '/about': { none: 'information about the site, no catalog data' },
  '/mcp': { none: 'install instructions for the MCP itself' },
};

const root = path.resolve(__dirname, '..');

function pageRoutes(dir = path.join(root, 'src', 'app')): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pageRoutes(full);
    if (entry.name !== 'page.tsx') return [];
    const route = path.relative(path.join(root, 'src', 'app'), dir).split(path.sep).join('/');
    return [`/${route}`];
  });
}

function pagesRouterRoutes(dir = path.join(root, 'src', 'pages')): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('_') || (dir === path.join(root, 'src', 'pages') && entry.name === 'api')) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pagesRouterRoutes(full);
    if (!/\.(tsx|ts|jsx|js)$/.test(entry.name)) return [];
    const route = path.relative(path.join(root, 'src', 'pages'), full)
      .replace(/\.(tsx|ts|jsx|js)$/, '')
      .replace(/(^|[/\\])index$/, '')
      .split(path.sep).join('/');
    return [`/${route}`];
  });
}

function registeredTools(): Set<string> {
  const dir = path.join(root, 'mcp', 'tools');
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))
    .flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]));
  return new Set(names);
}

export function problems(routes: string[], tools: Set<string>, coverage: Record<string, Decision> = COVERAGE): string[] {
  const out: string[] = [];
  for (const route of routes) {
    const decision = coverage[route];
    if (!decision) {
      out.push(`${route} has no MCP decision. Add or extend a tool in mcp/tools/ and map the page to it in scripts/mcp-coverage-check.ts, or map it to { none: '<why it does not belong in the MCP>' }.`);
    } else if (Array.isArray(decision)) {
      if (!decision.length) out.push(`${route} lists no tools; use { none: '<reason>' } instead.`);
      for (const tool of decision) if (!tools.has(tool)) out.push(`${route} names MCP tool "${tool}", which no file in mcp/tools/ registers.`);
    } else if (!decision.none.trim()) {
      out.push(`${route} needs a reason why it has no MCP tool.`);
    }
  }
  for (const route of Object.keys(coverage)) if (!routes.includes(route)) out.push(`${route} is listed but the page no longer exists; remove it.`);
  return out;
}

// Negative control: the checker must reject an unmapped page, an unknown tool and a stale entry.
const control = problems(['/', '/new-feature'], new Set(['search_settings']), { '/': ['search_settings', 'gone_tool'], '/old': { none: 'x' } });
assert.equal(control.length, 3, control.join('\n'));

const tools = registeredTools();
assert.ok(tools.size >= 14, `found only ${tools.size} registered MCP tools`);
const found = problems([...pageRoutes(), ...pagesRouterRoutes()], tools);
if (found.length) {
  console.error(`MCP coverage check failed:\n- ${found.join('\n- ')}`);
  process.exit(1);
}
console.log(`✓ mcp coverage: ${Object.keys(COVERAGE).length} pages, ${tools.size} tools`);
