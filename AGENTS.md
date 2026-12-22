<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Repository documentation

Keep `appmap.md` accurate when adding, moving, renaming, or removing routes, components, shared objects/types, data loaders, scripts, or MCP tools. Update the relevant route/component/data sections in the same change rather than leaving the map as historical documentation.

**Every new feature also goes in the MCP.** When a change adds a page or a new kind of data, add or extend a read-only tool in `mcp/tools/` in the same branch so AI assistants can answer the same questions, and map the page in `scripts/mcp-coverage-check.ts`. Only a page that writes or submits something, or has no catalog data, may be mapped to `{ none: '<reason>' }` instead. `npm run check-mcp-coverage` (run in PR CI whenever a page or MCP tool changes) fails on any page without a decision. Keep data the MCP needs committed to the repo; it reads GitHub raw and cannot see files generated at build time.

# Intune Settings Catalog Viewer

Static Next.js 16 (App Router and Pages Router for setting details) + TypeScript + TailwindCSS app. Deployed to GitHub Pages via `output: 'export'`. Browse/read data is baked in at build time; only explicit community-pack sign-in and submission use the optional Worker.

## Architecture

**Data pipeline → static files → Next.js static export → GitHub Pages**

### Data Flow

1. `scripts/fetch-settings.ts` — authenticates with Azure AD, fetches the Intune Settings Catalog via MS Graph API → `data/settings.json` (~45MB, written without indentation to stay well under GitHub's 100MB file limit), `data/categories.json`. Refuses to overwrite when Graph returns >10% fewer settings than are on disk, or when one catalog falls below half of its settings or categories (a partial answer would be logged as mass removals). Auth/retry/paging live in `scripts/graph.ts`, shared with `fetch-baselines.ts`. Pulls **two catalogs** in one loop (`CATALOGS`): `configurationCategories`/`configurationSettings` and `complianceCategories`/`complianceSettings`. Both are the same Graph resource types under the same permission scope, so everything downstream is shared; records are deduped by id and each carries its own `settingUsage`.
   - **Scope note:** `complianceSettings` backs the *settings-catalog-style* compliance engine (`deviceManagement/compliancePolicies`). The **classic** compliance policies (`deviceManagement/deviceCompliancePolicies`, e.g. `windows10CompliancePolicy`) are typed resources with fixed properties — `storageRequireEncryption`, `tpmRequired`, `defenderEnabled` etc. — and have **no setting definitions in any catalog**, so they cannot appear here.
2. `scripts/build-search-index.ts` — reads settings.json → generates `public/search-index.json`, `data/category-tree.json`, `public/settings-by-category/{id}.json` shards, `data/catalog-stats.json` (now `{ totalSettings, byUsage }`). `settingUsage` is emitted on index/browse records **only when it isn't plain `configuration`** — that default is ~95% of the catalog and spelling it out everywhere would add ~600KB; readers treat a missing value as configuration. The Enterprise-only and AVD SKU reports stay configuration-only; the Windows Server report includes all settings with that SKU.
3. `scripts/fetch-oib-data.ts` — fetches OpenIntuneBaseline policies from GitHub → `public/oib-data.json` (current snapshot for `/baseline`) **and** per-release-tag shards `public/oib-versions/<tag>.json` + `index.json` (powers the version diff at `/baseline/changelog`)
4. `scripts/generate-changelog.ts` — diffs current vs previous snapshot → `data/changelog.json` (CI copies the committed `settings.json`/`categories.json` to `*-previous.json` before fetching, and the workflow commits the `-previous` files too. A second run on the same day is merged into that day's entry, never replaces it)
5. `scripts/fetch-baselines.ts` — fetches Microsoft's Intune security baseline templates from Graph beta (`templateFamily eq 'baseline'`, works with zero baselines configured; STIG audit-only templates excluded — not shown in the Intune portal), resolves setting/option/category names from `data/settings.json` → `public/baselines/index.json` (families by baseId) + one shard per version `public/baselines/{id}.json`
6. `scripts/fetch-compliance-templates.ts` — the **classic** compliance policies (`deviceManagement/deviceCompliancePolicies`) are typed Graph resources with fixed properties and **no definition endpoint**, so their catalog is reconstructed from two sources: Graph `$metadata` (types, properties, and **enum members = the possible values**) + Microsoft's doc source on GitHub (each property's description). Nothing is hand-written except the type-to-platform label map, so it regenerates as Microsoft adds settings. Needs **no credentials and reads no tenant data** — a reference catalog of what *can* be set, never what a tenant *has* set. → `data/compliance-templates.json` (11 platforms, 242 settings, 88 distinct). Written to `data/`, not `public/`, so the page loads it at build time as a server-component prop — that is what makes it server-render its full chrome like the main browser instead of flashing a loading state.
   - **Parsing gotcha:** ~240 EntityTypes in `$metadata` are self-closing, so a non-greedy `<EntityType ...>(...)</EntityType>` match silently spans across them and swallows real types (including `windows10CompliancePolicy`). Split on the open tag instead.
7. Next.js static generation reads from `data/` at build time; browser fetches from `public/` at runtime

### Key Source Files

| File | Role |
|------|------|
| `src/app/page.tsx` | Main settings browser — loads category-tree + stats at build time |
| `src/pages/setting/` | Individual setting detail pages (slug-based) |
| `src/app/changelog/` | Changelog viewer. Highlights Windows Server SKU additions/removals and filters changes with recorded Server applicability. New entries record Server applicability; older entries only match when their applicability diff includes it. Inlines **only the newest day** (`loadChangelogDays()[0]`) plus the date list; every other day is fetched from `public/changelog-days/{date}.json` (written by `generate-changelog-settings.ts`) when a date, month, range or "All updates" is picked. Never pass the whole history as props again — that made the page 14 MB |
| `src/app/compliance/` + `src/components/ComplianceBrowser.tsx` | Compliance settings browser. Deliberately shares the main browser's chrome so the two pages read as one site: same `max-w-[1600px]` wrapper, `h-[calc(100dvh-…)]` shell, header/search/platform-filter block, `BrowserSidebar`, and the same `category-item` / `setting-row` / `scope-badge` / `info-icon` CSS classes and `w-[4.5rem]`/`w-[6rem]`/`w-[3.5rem]` column widths. Rows expand to Description / **Possible values** / Graph property. Shows only what *can* be configured; never tenant values |
| `src/lib/compliance-types.ts` | Classic compliance types + `humanise()`/`typeLabel()`/`matchesQuery()`. Self-check: `npm run check-compliance` |
| `src/app/baseline/` | OpenIntuneBaseline (OIB) policy browser |
| `src/app/baseline/changelog/` | OIB Changelog — compare any two OIB versions (grouped under "OIB Lookup" hover menu in nav) |
| `src/app/baselines/` | Microsoft Security Baselines browser — family + version pickers, search, CSV/HTML export (grouped under "MS Baselines" hover menu in nav) |
| `src/app/baselines/changelog/` | Security Baseline Changelog — compare published versions and locally imported policy JSON from a known baseline family |
| `src/components/SettingsCatalogBrowser.tsx` | Main container component. Browses the **whole** settings catalog (configuration + compliance, 18,342 settings) with no catalog filter — the classic compliance settings live on their own `/compliance` page instead. The Windows compatibility selector includes Windows Server, backed by `public/windows-server.json`. |
| `src/components/SettingsList.tsx` | Virtualized list (@tanstack/react-virtual) |
| `src/components/SearchBar.tsx` | Delegates queries to Web Worker |
| `src/components/CategoryTree.tsx` | Hierarchical sidebar |
| `src/components/OIBBrowser.tsx` | OIB policy browser — fetches `public/oib-data.json` at runtime, cross-references settings catalog; Export dropdown (CSV/HTML) via `oib-browse-export.ts` |
| `src/components/OIBChangelogViewer.tsx` | OIB Changelog UI — version pickers, fetches two shards, diffs client-side via `oib-diff.ts`; reuses `SettingRow` for drilldowns; Export dropdown (CSV/HTML) |
| `src/lib/search.ts` + `search.worker.ts` | Flexsearch index loaded/queried in Web Worker; a whitespace-free query (8+ chars, or 3+ if it contains `/` `.` `_`) is also matched against setting ids via `id-query.ts` (slashes/dots/case ignored), so pasted CSP/OMA-URI paths and property names find the setting. Shared with the MCP `search_settings` |
| `src/lib/data.ts` | Build-time JSON loaders with module-level caching |
| `src/lib/types.ts` | Shared TypeScript types + `hasUsage()` — `settingUsage` is a comma-separated **flag set** (`configuration`, `compliance`, `configuration,compliance`, `configuration,reusableSetting`), so catalog membership is a flag test, never an equality check. Used at build time only, to keep the Windows SKU reports configuration-only. Self-check: `npm run check-usage-filter` |
| `src/lib/oib-types.ts` | OIB-specific types and helpers |
| `src/components/BaselineBrowser.tsx` | MS Security Baselines browse UI — mirrors `OIBBrowser`: family/version dropdowns, `BrowserSidebar` category tree, cross-baseline search over active versions, `SettingRow` rows (baseline default highlighted), CSV/HTML export |
| `src/components/BaselineChangelogViewer.tsx` | MS Security Baseline version compare — published versions and local custom policy imports, with stat-tile filters, category-grouped sections, `SettingRow` drilldowns, CSV/HTML export |
| `src/lib/export-helper.ts` + `export-schemas.ts` + `custom-baseline-settings.ts` | Validate exported Intune policy JSON and convert nested setting instances into comparable custom baseline shards; imports stay in browser memory |
| `src/components/VersionDiffView.tsx` | Shared shell for both version-compare pages (pickers + swap, stat-tile filters, search toolbar, `CategorySection`, `ChangeCard`, `ChangeBadge`, `useDiffView` state hook). Each viewer keeps its own loading, diffing and value formatting |
| `src/components/BrowserParts.tsx` | Shared pieces of the OIB, MS baseline, Windows Update and compliance browsers: `FolderSidebarTree`, `SectionHeader`, `BrowserHeader`, `BrowserSearchBar`, loading/empty/error panels |
| `src/lib/baseline-types.ts` | MS baseline types (index/shard/setting) + helpers, mirrors fetch-baselines.ts output |
| `src/lib/baseline-diff.ts` | Baseline version diff — keyed on settingDefinitionId, recursive value compare (template-id noise already stripped at fetch); self-check in `scripts/baseline-diff-check.ts` |
| `src/lib/baseline-export.ts` | CSV/HTML exports for both baseline pages, reuses OIB export plumbing |
| `src/lib/oib-diff.ts` | Version diff engine — 3-tier policy matching (oibId → title → fuzzy) + setting compare, then tags cross-policy moves (`movedTo`/`movedFrom` on settings, `mergedInto` on a removed policy whose settings mostly live on in one other policy). Names are whitespace-collapsed so stray double spaces are not renames; shared by browser & `scripts/oib-diff-check.ts` |
| `src/lib/oib-changelog-types.ts` | Types for the version index, shards, and diff records (`VersionDiff`/`PolicyDiff`/`SettingChange`) |
| `src/lib/oib-export-shared.ts` | Shared plain-text export helpers (`fmtValue`, `settingName`, `kindWord`, `policyDisplayName`) used by both exporters |
| `src/lib/oib-html-export.ts` | Renders a comparison as a self-contained styled HTML report |
| `src/lib/oib-csv-export.ts` | Renders a comparison as CSV (one row per setting change), same content as the HTML report |
| `src/lib/oib-browse-export.ts` | Exports the OIB browse view (policies + configured settings, no change columns) as CSV or styled HTML; reuses `fmtValue` + the HTML `STYLE`/escape helpers. Respects the active platform/category/search filter |
| `src/lib/pill.ts` | Shared segmented-pill class helper (platform filter + version picker) |
| `src/lib/basePath.ts` | Next.js `basePath` constant (build-time inlined) — prefix for all runtime fetches of `public/` assets |
| `src/lib/slug.ts` | URL slug generation |
| `src/lib/settings-grouping.ts` | `groupSettings` + `getCspPath` — the **only** place a CSP path is built (most `offsetUri`s start with `/`, so never join `baseUri`/`offsetUri` by hand) |
| `src/lib/group-by.ts` | `groupBy` — use instead of `Map.groupBy` in browser code (needs Safari 17.4 / Chrome 117) |
| `src/lib/useShards.ts` | Lazy per-version JSON loader for both version-compare pages |
| `src/lib/useResultShards.ts` + `src/components/ResultPages.tsx` | Batched, retryable MS browse and changelog loading; paged changelog and MS/OIB search results, with full filtered exports |

### MCP server (`mcp/`)

Standalone stdio MCP server (own `package.json`; excluded from the Next build via root `tsconfig.json`/`eslint.config.mjs`). Reads this repo's committed data files from GitHub raw (`INTUNE_MCP_REPO`/`INTUNE_MCP_REF`, default `Lewis-Barry/IntuneSettingsCatalogViewer@main`), in memory only, ETag-revalidated after 6 h. Published to npm as `intune-settings-catalog-viewer-mcp` (esbuild bundle `mcp/dist/server.js`, because it bundles `../src/lib`); install instructions for users live on the `/mcp/` page and in `mcp/README.md` — keep the two in sync. Releases are automatic via `.github/workflows/publish-mcp.yml` (on `mcp/**`/`src/lib/**` changes; publishes a patch only when the rebuilt bundle differs from npm's; npm trusted publishing, no token/secret).

| File | Role |
|------|------|
| `mcp/source.ts` | GitHub raw fetch + in-memory memo + ETag revalidation + stale fallback |
| `mcp/data.ts` | Typed loaders + memoised indexes for every dataset (the MCP's counterpart of `src/lib/data.ts`) |
| `mcp/format.ts` | Shared output helpers: footer, limits, platform filter, labels |
| `mcp/tools/*.ts` | 14 read-only tools (settings, changelog, baselines, oib, extras, packs); each exports `register` + `selfCheck` |
| `mcp/tools/packs.ts` | `list_policy_packs`, `get_policy_pack`, `combine_policy_packs`: Microsoft baseline packs (`baseline-packs/`) and community packs (`community-packs/`, listed through one GitHub API tree call because GitHub raw cannot list a folder); overlap check reuses `policy-pack-combine.ts` |
| `scripts/mcp-coverage-check.ts` | Maps every site page to its MCP tools or a reason it has none; fails CI on a page without a decision |
| `mcp/check.ts` | Self-check (`cd mcp && npm run check`, needs network) |
| `src/app/mcp/` + `src/components/McpInstallGuide.tsx` | "MCP" nav page: per-client install steps (Claude Desktop, Claude Code, VS Code/Cursor one-click links, Codex), copy buttons, example questions |

Reuses `src/lib` read-only (types, `baseline-diff`, `oib-diff`, `compliance-types`, `sku-labels`, `slug`, `settings-grouping`, `policy-pack-combine`, `custom-baseline-settings`, `export-schemas`, `community-pack`, `community-constants`, `community-catalog`) — keep those files free of browser/React imports. Never write to stdout in server code (it's the MCP channel).

### Performance

- Web Worker search (Flexsearch off main thread) uses `public/search-index-v2.json`, not the committed Graph feed. `catalog-wire.ts` restores the original search and SKU order after compression-friendly sorting.
- Virtual scrolling for large lists
- Per-category JSON shards (lazy-loaded, not the full 62MB)
- Platform / deprecated filters prune the category tree from `public/filter-counts.json` (~60KB, per-category `[visible, total]` counts keyed by `platform|deprecated`, built by `build-search-index.ts`) — the browser never downloads `settings-browse.json` (28MB); that file is only a build input
- Changelog page ships one day, not the history (see `src/app/changelog/`)
- Home page passes a slimmed category tree (`BrowseTreeNode`: id, name, count, children)
- No icon font or third-party CSS — icons are inline SVG
- Module-level JSON caching during static generation
- Indexed lookups in `data.ts` (`getSettingBySlug`/`getChildSettings`/`getCategoryById`) — built once, so generating the ~17.7k setting pages is O(n), not O(n²)
- CI caches `.next/cache` between runs (compile/bundle reuse)

## Dev Commands

```bash
npm run dev                  # Start dev server
npm run build                # Static export to out/
npm run build-search-index   # Regenerate search index + shards from data/settings.json
npm run refresh              # Full data refresh (requires Azure credentials in env)
npm run fetch-oib            # Refresh OIB data: current snapshot + per-version shards (run on new OIB release)
npm run check-oib-diff       # Self-check for the OIB version diff engine (src/lib/oib-diff.ts)
npm run fetch-baselines      # Refresh MS security baseline data (requires Azure credentials in env)
npm run check-baseline-diff  # Self-check for the baseline diff engine (needs fetched baseline data)
npm run check-custom-baseline  # Self-check for imported policy validation and child setting names
npm run check-changelog-export  # Self-check for the changelog CSV/HTML exporters (src/lib/changelog-export.ts)
npm run check-usage-filter   # Self-check for the configuration/compliance catalog filter (settingUsage flag parsing)
npm run fetch-compliance-templates  # Rebuild the classic compliance catalog (no credentials needed)
npm run check-compliance     # Self-check for the classic compliance catalog (parsing, enum values, no tenant data)
npm run check-selection      # Check the PR test-selection rules
npm run check-browser        # Smoke tests against out/; requires npx playwright install chromium
npm run benchmark            # Chromium lab against the gzip static export; selected PRs, not push builds
cd mcp && npm install && npm run check   # MCP server self-check (reads live data from GitHub raw)
npm run check-mcp-coverage   # Every site page has an MCP tool or a stated reason it has none
npm run scan-community-packs # Writes a new minor pack version for deprecated settings with a safe replacement and reports the rest; --report-only writes nothing
```

## Validation Scope

- Do not run the full test/build suite for minor front-end-only presentation changes such as layout, styling, spacing, labels, or menu structure.
- Use the smallest relevant check (for example, a focused component check or local TypeScript/Next validation) unless the change alters application behavior or data logic.
- Run the appropriate existing `check-*` command or build for changes to state, filtering, search, exports, diffing, data transforms, or other logic.
- PR CI selects self-checks by transitive imports; data, generator, dependency and workflow changes select all checks. Site changes also build and run the Chromium smoke tests. Every PR it runs on is linted. Documentation-only PRs skip CI. PRs that touch only `community-packs/` run just `check-community-packs` (`check-community-packs.yml`); the review itself is by hand.
- Before running browser smoke tests locally, generate the search index and changelog assets, then build the static export.
- Refresh workflows check generated data and build before committing or deploying. The MCP self-check reads live GitHub data, not uncommitted PR data.
- `check-search-performance` checks correctness and logs timings; it does not enforce a performance threshold.

## Env Vars

- Data refresh: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
- OIB fetch (optional): `GITHUB_TOKEN` — raises GitHub API rate limit from 60/hr to 5,000/hr
- MCP (optional): `GITHUB_TOKEN` — sent only to api.github.com for the community pack listing; CI passes it to the MCP self-check. The MCP needs the repo-root `node_modules` too, because shared `src/lib` modules import `zod` (`publish-mcp.yml` installs both; the build aliases `zod` to `mcp/node_modules` so the bundle carries one copy)
