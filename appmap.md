# Application Map

Use this file to locate code quickly. Paths are relative to the repository root.

## App at a glance

- **Framework:** Next.js 16 App Router plus Pages Router for setting details, TypeScript, Tailwind CSS
- **Output:** Static export (`output: 'export'`)
- **Main shell:** `src/app/layout.tsx` and `src/pages/_app.tsx`, sharing `src/components/SiteChrome.tsx`
- **Main catalog page:** `src/app/page.tsx`
- **Browser chrome:** Desktop/mobile navigation and footer in `src/components/SiteChrome.tsx`; theme and analytics bootstrap in `src/components/SiteHeadScripts.tsx`
- **Data loading:** Build-time data from `data/`; browser-only/public data from `public/`
- **Search:** Flexsearch runs in `src/lib/search.worker.ts`; client orchestration is in `src/lib/search.ts`

## Routes

| Route | Page file | Main component(s) | Purpose |
|---|---|---|---|
| `/` | `src/app/page.tsx` | `src/components/SettingsCatalogBrowser.tsx` | Full Settings Catalog browse/search and platform/compatibility filters |
| `/setting/[id]/` | `src/pages/setting/[id].tsx` | `src/components/SettingDetail.tsx`, `src/components/SettingRow.tsx` | Generated page for one catalog setting |
| `/compliance/` | `src/app/compliance/page.tsx` | `src/components/ComplianceBrowser.tsx` | Classic compliance settings, build-time loaded |
| `/windows-update/` | `src/app/windows-update/page.tsx` | `src/components/WindowsUpdateSettingsBrowser.tsx` | WUfB, Autopatch, Hotpatch, and Windows Update client-policy browser |
| `/changelog/` | `src/app/changelog/page.tsx` | `src/components/ChangelogViewer.tsx` | Settings Catalog snapshot changelog |
| `/baseline/` | `src/app/baseline/page.tsx` | `src/components/OIBBrowser.tsx` | OpenIntuneBaseline policy browser |
| `/baseline/changelog/` | `src/app/baseline/changelog/page.tsx` | `src/components/OIBChangelogViewer.tsx` | Compare two OIB releases |
| `/baselines/` | `src/app/baselines/page.tsx` | `src/components/BaselineBrowser.tsx` | Microsoft Security Baselines browser |
| `/baselines/changelog/` | `src/app/baselines/changelog/page.tsx` | `src/components/BaselineChangelogViewer.tsx` | Compare Microsoft security baseline versions or imports |
| `/policy-packs/` | `src/app/policy-packs/page.tsx` | `src/components/PolicyPackGrid.tsx` | Download baseline packs by version |
| `/policy-packs/community/` | `src/app/policy-packs/community/page.tsx` | `src/components/CommunityPackGrid.tsx` | Browse approved community packs and their versions; includes a static OpenIntuneBaseline link card |
| `/policy-packs/community/[id]/[version]/` | `src/app/policy-packs/community/[id]/[version]/page.tsx` | `src/components/PolicySettingTree.tsx`, `src/components/PackVersionSelect.tsx` | Browse a community pack version, description, authors, configured settings and sanitized Windows update Graph policies |
| `/policy-packs/community/editor/` | `src/app/policy-packs/community/editor/page.tsx` | `src/components/CommunityPackEditor.tsx`, `CommunityPackDetailsStep.tsx`, `CommunityPackPoliciesStep.tsx`, `CommunityPackReviewStep.tsx`, `CommunitySettingEditor.tsx`, `SettingPickerContext.tsx` | Create, edit or version a community pack; add Settings Catalog settings or native Windows Update for Business policies; drafts stay in localStorage until explicit submission |
| `/policy-packs/combine/` | `src/app/policy-packs/combine/page.tsx` | `src/components/PolicyPackCombiner.tsx` | Resolve overlapping settings, review neutral output policies and download a combined ZIP |
| `/policy-packs/[directory]/` | `src/app/policy-packs/[directory]/page.tsx` | `src/components/PackVersionSelect.tsx` | Browse a pack version's generated policies, nested settings and configured values |
| `/mcp/` | `src/app/mcp/page.tsx` | `src/components/McpInstallGuide.tsx` | MCP installation and usage guide |
| `/about/` | `src/app/about/page.tsx` | Inline in page | Project overview and feature links |
| `/ent-exclusive/` | `src/app/ent-exclusive/page.tsx` | Redirect page | Redirect to Enterprise-only Windows catalog filter |
| `/avd-multisession/` | `src/app/avd-multisession/page.tsx` | Redirect page | Redirect to AVD multi-session Windows catalog filter |

There is no separate Windows Server route. It is a compatibility filter in `SettingsCatalogBrowser`; see `windows-server` handling in `src/lib/sku-labels.ts`.

## Shared application shell

### Navigation and theme

- `src/app/layout.tsx`
  - App Router root `<html>`, `<body>` and metadata
- `src/pages/_app.tsx` and `src/pages/_document.tsx`
  - Pages Router shell, metadata, document and styles for setting details
- `src/components/SiteChrome.tsx`
  - Desktop `<nav>` links and dropdown menus
  - Footer and last-updated text
- `src/components/SiteHeadScripts.tsx`
  - Shared theme, mobile-device and analytics bootstrap scripts
- `src/lib/site-metadata.ts`
  - Author and keyword metadata shared by both routers
- `src/components/MobileNav.tsx`
  - Mobile hamburger/menu behavior
- `src/components/PolicyPackGrid.tsx`
  - Version-selectable policy pack cards, detail links and downloads
- `src/components/CommunityPackGrid.tsx`, `src/app/policy-packs/community/[id]/[version]/page.tsx`, `src/components/CommunityPackDiscussion.tsx`
  - Community pack list (with a static OpenIntuneBaseline link card) and version detail UI; loads static data built from `community-packs/`. Policies are sorted by name; `src/lib/windows-update-display.ts` presents sanitized Windows update policies as setting/value trees. Discussion checks GitHub for a pack-wide issue or opens a prefilled issue form.
- `src/components/CommunityPackEditor.tsx`, `CommunityPackDetailsStep.tsx`, `CommunityPackPoliciesStep.tsx`, `CommunityPackReviewStep.tsx`, `CommunitySettingEditor.tsx`
  - LocalStorage-backed pack editor with a read-only expandable policy list and separate create/edit screens (pack steps are hidden while building a policy). New pack IDs are suggested from the pack name only (the ID is shared by every version); an explicit custom ID remains available. Policies can be deleted from the list. The draft is kept after submitting and records the pull request, so submitting again updates it; a damaged saved draft is refused with an option to discard it. Endpoint Security shows only for Windows and macOS; other platforms (including Linux, Android AOSP, tvOS and visionOS) start on Settings Catalog. Windows Update client settings remain available in the standard Settings Catalog picker (97 roots), and a dedicated WUfB builder creates native `windowsUpdateForBusinessConfiguration` policies with typed controls for configurable fields. Imported WUfB policies can be edited; other saved Graph policy types remain recoverable as read-only entries and block submission until removed. WUfB exports contain the native policy body without assignments or read-only Graph metadata. Every catalog root for the policy's platform is selectable regardless of technology or usage, except template-only redirect definitions (labelled "Template only"); the policy's `technologies` are derived from its settings (`policyTechnologies` in `src/lib/community-pack.ts`). A policy holds one Intune deployment kind (`deploymentKind`: device configuration, compliance, Exchange Online, enrollment, app management, EPM, Linux MDM, etc.); once it has settings, catalog rows of another kind show "Separate policy" and `validatePolicy` rejects mixes. Expanded catalog rows stage clickable options or inputs before Add confirms them, without platform/technology chips or CSP paths; descriptions sit below values. The amber Edit action expands an already selected catalog row; changes save immediately to the draft, with validation errors shown. The Selected Settings tab has an amber underline once settings are added, groups settings under alphabetically sorted top-level catalog category headings, and provides the same option cards with Confirm changes/Cancel. Review shows name, version and edition alongside theme-aware validation checks and submission.
  - The policy list groups policies under platform headings styled with the browser's OS pills; editing keeps the original draft policy order. Nested value forms use aligned label/input rows, inline description controls and shared collection entry regions instead of recursively indented cards. Single-entry wrappers are flattened visually; Clear configuration and Add entry preserve their editing controls.
- `communityArchiveFiles()` in `src/lib/community-pack.ts` encodes manifest.md and importable policy JSON for editor drafts and published downloads. Each caller prepares filenames and metadata and compresses the files.
- `src/lib/community-pack.ts` derives policy summaries and distinct platforms for publication and refresh. The local loader and MCP verify summaries by filename, including nested setting counts and Windows Update kind.
- `windows-update-policy.ts`, `community-data.ts`, `community-draft.ts`, `community-catalog.ts`, `community-submit-client.ts`, `community-review.ts` (pull request settings summary: friendly names, `diff` of changes on an edit, cut to GitHub's description limit; used by the Worker)
  - Shared schema and catalog validation, Windows update Graph JSON sanitization, build-time pack loader, editor draft/catalog helpers, and optional submission Worker client
  - Catalog validation (editor and `check-community-packs`; the Worker checks the schema only) also rejects missing required children, plain text on secret settings and technologies no setting supports. Policies may carry a `templateReference` (and settings their template ids) so Endpoint Security exports round-trip. Pack titles are unique; ids and versions exclude Windows device names.
  - Endpoint Security category and available-setting counts target the policy platform. `build-policy-pack-downloads.ts` derives `community-editor/roots.json`'s `endpointRootIds` from every active profile in committed `data/endpoint-security-templates.json`, resolving profile definitions to current catalog roots. `community-catalog.ts` shares that membership test with sidebar counts and category/search rows, including each root's children; Sense settings remain available when the catalog is ahead of the captured profiles. This includes MDM-only FileVault and recovery escrow, BitLocker, Personal Data Encryption, LAPS, account protection, app control, exploit protection, EPM and macOS antivirus preferences. macOS Firewall is one selectable root group with its child settings, not the 13 Windows Firewall roots.
  - The editor catalog labels wrapper top-level groups with their catalog category name and omits the wrapper's description; stored setting IDs are unchanged. A wrapper (`isWrapperGroup`) is a synthetic group (AirPlay) or a single-instance group named after a CSP path placeholder or payload key (" Provider ID" → Config Refresh, `com.apple.font` → Font).
  - `loadEditorIndex()` reads the `editor` version and pack hashes from `community-packs/index.json`. `ensureDefinitions()` prefers one `community-editor/pack-{hash}.json` with the pack's definition families and dependencies. Missing or stale subsets, imports and added settings use the versioned buckets for uncovered roots. The picker requests `roots.json` on demand; the policies/review steps and ZIP writer are lazy imports.
- `community-submit/`
  - Standalone Cloudflare Worker for GitHub identity sign-in and maintainer-reviewed PR submission; requires a configured GitHub App and `NEXT_PUBLIC_COMMUNITY_API`
  - One branch per user, pack and version (`community-<user id>-<pack id>--<version>`): resubmitting updates the open pull request, and the three-open-PR limit and duplicate-id check read these branch names
- `src/components/PolicyPackCombiner.tsx`
  - Browser-side ZIP combiner with Microsoft/community pack tabs, cross-tab selections, expandable matching/conflicting/unique setting tables (read-only with reasons when merging is blocked), conflict choices, optional output-name prefix, output-policy summary and finalized CSV/HTML report exports
- `src/lib/policy-pack-combine.ts`
  - Shared browser and MCP analysis of setting groups, overlap totals, conflicts, unique values and merge blockers, keyed collection entry merging, policy-area grouping, value-source attribution and compatible container planning/building for combining policy pack setting trees; self-check: `npm run check-policy-pack-combine`
- `src/lib/policy-pack-export.ts`
  - CSV/HTML reports of finalized combined policies, source exceptions and nested settings, sharing existing export styling
- `src/components/PackVersionSelect.tsx`
  - Version navigation on generated policy pack detail pages
- `public/policy-pack-icons/`
  - Product logos used by the policy pack cards
- `src/components/ThemeToggle.tsx`
  - Theme switch UI
- `src/lib/theme.ts`
  - Theme types and localStorage application

For navbar changes:
- Desktop navbar hierarchy: `src/components/SiteChrome.tsx` — Browse contains Settings Catalog, Windows Update, and Classic Compliance. OIB and Microsoft Security Baselines link directly to Lookup, with Changelog as the right-side hover option
- Mobile navbar hierarchy: `src/components/MobileNav.tsx` — mirrors the Browse and nested Baselines dropdown structure
- Theme control: `src/components/ThemeToggle.tsx`

## Settings Catalog browser

The main browse/search feature spans these files:

| File | Responsibility |
|---|---|
| `src/app/page.tsx` | Prerenders the catalog shell using `loadCatalogProps()` (slim tree, count and date); only `FilterUrlSync` needs a Suspense boundary |
| `src/lib/data.ts` | Build-time loaders; `loadBrowseProps()` adds raw Graph category maps for the community editor, including IDs merged away in the browse tree |
| `src/components/SettingsCatalogBrowser.tsx` | Category selection, platform/deprecated/compatibility filters, lazy shards, exports and editor picker modes. `CatalogSearchResults` progressively loads eight ranked categories at a time with individual retries and a load-more button |
| `src/components/WindowsUpdateSettingsBrowser.tsx` | Dedicated Windows Update page with shared browser header/sidebar, search and family filters, expandable Graph policy rows, and Settings Catalog client-policy settings |
| `src/components/BrowserParts.tsx` | Shared browser header and search bar used by the baseline, Windows Update and compliance pages |
| `src/components/SearchBar.tsx` | Debounced worker queries, scope changes and retry |
| `src/lib/useHydrated.ts` | Keeps prerendered inputs and selectors disabled until React can handle their changes |
| `src/components/CategoryTree.tsx` | Hierarchical desktop/mobile category tree |
| `src/components/BrowserSidebar.tsx` | Shared sidebar shell, mobile drawer, resize state |
| `src/components/SettingsList.tsx` | Virtualized browse/search result list and setting grouping |
| `src/components/SettingRow.tsx` | Expandable setting row shared by catalog and baseline-style browsers; supports optional picker actions and editable detail panels through `SettingPickerContext` without changing the read-only catalog |
| `src/components/SettingDetail.tsx` | Expanded setting fields, options, descriptions, CSP information |
| `src/components/PlatformFilter.tsx` | Platform and deprecated-setting filter UI |
| `src/components/PlatformIcons.tsx` | Platform icon and label mappings |
| `src/components/HighlightText.tsx` | Search-query highlighting |
| `src/components/ExportMenu.tsx` | Shared export dropdown/format primitives |

Change targets:

- **Catalog search behavior:** `src/components/SearchBar.tsx`, `src/lib/search.ts`, `src/lib/search.worker.ts`; `src/lib/catalog-filters.ts` shares platform aliases and deprecation matching with the browser. Scope filters run before the worker's result cutoff.
- **CSP/property/id search matching:** `src/lib/id-query.ts`, `src/lib/setting-search.ts`
- **Search result matching metadata:** `src/lib/types.ts` (`MatchSource`, `detectMatchSources`)
- **Category/setting grouping and CSP paths:** `src/lib/settings-grouping.ts`
- **Platform or SKU compatibility filtering:** `src/lib/sku-labels.ts`
- **Filter counts or lazy category loading:** `src/lib/category-data.ts`, `src/lib/browser-data.ts`
- **Expandable row layout/details:** `src/components/SettingRow.tsx`, `src/components/SettingDetail.tsx`
- **Windows edition chips:** `src/components/SettingDetail.tsx` shows recorded editions only in expanded setting rows and changelog details
- **Virtualized list behavior:** `src/components/SettingsList.tsx`
- **Category sidebar UI:** `src/components/CategoryTree.tsx`, `src/components/BrowserSidebar.tsx`
- **Enterprise-only/AVD/Server exports:** `src/lib/pro-exclusive-export.ts`

## Setting detail pages

- Route implementation: `src/pages/setting/[id].tsx` (Pages Router static generation avoids duplicated App Router payloads)
- Slug generation: `src/lib/slug.ts`
- Build-time setting lookup: `src/lib/data.ts`
- Static HTML/route JSON and compatibility report projection: `src/lib/setting-display.ts` (`displayDefinition`)
- Expanded/detail rendering: `src/components/SettingDetail.tsx`
- ASR rule metadata: `src/lib/asr-rules.ts`
- Child-setting and category lookup: `src/lib/data.ts`

Generated URLs use `settingSlug(setting.id)`. Setting links from App Router pages use normal anchors to avoid requesting an App Router payload for the Pages Router route.

## Compliance browser

- Route: `src/app/compliance/page.tsx`
- Browser: `src/components/ComplianceBrowser.tsx`
- Build-time loader: `src/lib/data.ts` (`loadComplianceTemplates`)
- Types/helpers: `src/lib/compliance-types.ts`
- Source catalog: `data/compliance-templates.json`

The compliance page is intentionally server-rendered at build time. Do not move the templates catalog into `public/` unless the loading behavior is deliberately changed.

## Windows Update browser

- Route: `src/app/windows-update/page.tsx`
- Browser: `src/components/WindowsUpdateSettingsBrowser.tsx`
- Build-time browse props: the page extracts only Windows Update subtree IDs and labels from `loadCategoryTree()`
- Graph policy reference schema (read-only): `src/lib/windows-update-catalog.ts`
- Existing client-policy settings load from the Windows Update category shards
- MCP coverage: `windows_update_settings`, `create_wufb_policy` and `search_settings` in `scripts/mcp-coverage-check.ts`

The page is linked under Browse in both desktop and mobile navigation; it is separate from the main Settings Catalog platform filters.

## Changelog

### Settings Catalog changelog

- Route: `src/app/changelog/page.tsx`
- Viewer: `src/components/ChangelogViewer.tsx`
- Feed helpers: `src/lib/changelog-feed.ts`
- Build-time loaders: `src/lib/data.ts`
- Export logic: `src/lib/changelog-export.ts`
- Summary parsing: `src/lib/changelog-summary.ts`

Only the newest changelog day is inlined. `loadChangelogDays()` removes version-only changes and deduplicates references at build time, preserving feed order and the original snapshots. Older days are loaded from `public/changelog-days/{date}.json` using per-day content versions. Custom dates stay pending until Apply range. Incomplete or failed scopes cannot export. Change the page or viewer together with `scripts/generate-changelog-settings.ts` if the day/shard shape changes.

### OIB changelog

- Route: `src/app/baseline/changelog/page.tsx`
- Viewer: `src/components/OIBChangelogViewer.tsx`
- Diff engine: `src/lib/oib-diff.ts`
- Types: `src/lib/oib-changelog-types.ts`
- Shared shell: `src/components/VersionDiffView.tsx`
- CSV/HTML: `src/lib/oib-csv-export.ts`, `src/lib/oib-html-export.ts`

### Microsoft security baseline changelog

- Route: `src/app/baselines/changelog/page.tsx`
- Viewer: `src/components/BaselineChangelogViewer.tsx`
- Diff engine: `src/lib/baseline-diff.ts`
- Types: `src/lib/baseline-types.ts`
- Import conversion/validation: `src/lib/custom-baseline-settings.ts`, `src/lib/export-schemas.ts`
- Shared shell: `src/components/VersionDiffView.tsx`

## OIB and Microsoft security baseline browsers

| Area | OIB | Microsoft Security Baselines |
|---|---|---|
| Route | `/baseline/` | `/baselines/` |
| Browser | `src/components/OIBBrowser.tsx` | `src/components/BaselineBrowser.tsx` |
| Types/helpers | `src/lib/oib-types.ts` | `src/lib/baseline-types.ts` |
| Browse exports | `src/lib/oib-browse-export.ts` | `src/lib/baseline-export.ts` |
| Browse data | `public/oib-data.json` | `src/lib/useResultShards.ts`: chosen version for scoped search, active versions for global search |

Shared browser pieces live in:

- `src/components/BrowserParts.tsx` — headers, search box, folder sidebar, loading/error/empty states
- `src/components/BrowserSidebar.tsx` — sidebar/drawer/resize shell
- `src/components/SettingRow.tsx` — expandable setting row
- `src/components/VersionDiffView.tsx` — shared version-compare shell
- `src/components/ResultPages.tsx` — 100-row windows for broad baseline searches and the catalog changelog, with grouped slices and keyboard navigation. Exports use the complete filtered results, not the current page.
- `src/components/ExportMenu.tsx` — export menu

## Shared types and objects

Start in these files when a change crosses multiple screens:

| File | Key shared objects |
|---|---|
| `src/lib/types.ts` | `SettingDefinition`, `SettingCategory`, `CategoryTreeNode`, `BrowseTreeNode`, `SearchIndexEntry`, `SettingApplicability`, `Changelog*`, `MatchSource`, `SettingScope`, `hasUsage` |
| `src/lib/settings-grouping.ts` | `getCspPath`, `groupSettings`, `countVisibleSettings` |
| `src/lib/sku-labels.ts` | `WindowsCompatibility`, `matchesWindowsCompatibility`, SKU display labels |
| `src/lib/compliance-types.ts` | `ComplianceTemplate`, `ComplianceProperty`, `ComplianceRow`, `matchesQuery`, `humanise`, `typeLabel` |
| `src/lib/windows-update-catalog.ts` | WUfB, Autopatch, and Hotpatch Graph resource/property reference catalog shared by the Windows Update page and MCP |
| `src/lib/baseline-types.ts` | `BaselineIndex`, `BaselineFamily`, `BaselineVersionMeta`, `BaselineShard`, `BaselineSetting` |
| `src/lib/oib-types.ts` | `OIBPolicy`, `OIBSetting`, `OIBVersion`, `OIBFolderNode`, `buildSidebarTree`, policy flatten/parse helpers |
| `src/lib/oib-changelog-types.ts` | `VersionDiff`, `PolicyDiff`, `SettingChange`, version shard types |
| `src/lib/asr-rules.ts` | ASR rule GUID/note lookup |
| `src/lib/slug.ts` | `settingSlug` |
| `src/lib/pill.ts` | Shared platform/version segmented-pill classes |
| `src/lib/basePath.ts` | Static-export base path for runtime public asset fetches |
| `src/lib/group-by.ts` | `groupBy` compatibility helper |

`SettingDefinition` is the central catalog object. `SearchIndexEntry` is the lightweight search-only representation. `BaselineSetting` and `OIBSetting` are baseline/OIB-specific representations, not catalog replacements.

## Shared data loading

- `src/lib/data.ts`
  - Build-time loaders for settings, categories, category tree, catalog stats, compliance templates, changelog
  - Indexed `getSettingBySlug`, `getChildSettings`, `getCategoryById`
- `src/lib/category-data.ts`
  - Plans individual shards or complete bundles from `data/category-load-manifest.json`; filtered browsing excludes categories with no eligible settings
- `src/lib/browser-data.ts`
  - `browserDataUrl()` applies `basePath` and hashes from `data/browser-versions.json`; `loadBrowserJson()` deduplicates requests and evicts failures
- `src/lib/useShards.ts`
  - Lazy per-version JSON loading used by the two comparison pages
- `src/lib/useResultShards.ts`
  - Batches MS browser versions and changelog days, retaining successful shards on retry
- `src/lib/catalog-wire.ts`
  - Dictionary-encodes search fields and places similar search, SKU and changelog summary records close together for compression. `restoreOrder` recovers original search and SKU ordering before indexing or grouping.
- `src/lib/search.ts`
  - Flexsearch index loading/query orchestration
- `src/lib/search.worker.ts`
  - Worker-side index/query implementation

Data boundaries:

- `data/settings.json`, `data/categories.json`, `data/compliance-templates.json`, `data/changelog.json`: build input
- `public/search-index.json`: committed public document feed with original Graph category IDs
- `public/search-index-v2.json`: compact worker payload with merged browse IDs, parent IDs for progressive result counts and technologies for Endpoint Security filtering; content and FlexSearch version in `data/search-index-manifest.json`
- `public/settings-by-category/*.json`: lazy catalog category shards
- `public/filter-counts.json`: platform/deprecated category counts
- `public/pro-exclusive.json`, `public/avd-multisession.json`, `public/windows-server.json`: compatibility reports
- `public/baselines/*`: Microsoft security baseline index/shards
- `baseline-packs/`: generated importable baseline policy folders, markdown manifests and machine-readable reports
- `data/baseline-pack-groups.json`: stable setting-to-topic mappings used when regenerating baseline packs and suggesting MCP policy groups
- `public/oib-data.json`, `public/oib-versions/*`: OIB current and versioned snapshots
- `public/changelog-days/*.json`: per-day Settings Catalog changelog shards

## Data pipeline and generation scripts

| Script | Output/role |
|---|---|
| `scripts/fetch-settings.ts` | Fetch configuration/compliance catalogs from Graph into `data/settings.json`, `data/categories.json` |
| `scripts/graph.ts` | Shared Graph auth, paging, retry helpers |
| `scripts/build-search-index.ts` | Build both search formats, category tree/stats, shards, bundles, definition subsets, filter counts, SKU reports and content manifests |
| `scripts/generate-changelog.ts` | Generate catalog changelog snapshots |
| `scripts/generate-changelog-settings.ts` | Generate per-day changelog shards |
| `scripts/ai-model.ts` | Shared DeepSeek/OpenAI call used by `generate-summaries.ts`, `generate-baseline-packs.ts` and `community-pack-freshness.ts` |
| `scripts/fetch-oib-data.ts` | Fetch OIB current snapshot and version shards |
| `scripts/fetch-baselines.ts` | Fetch Microsoft security baseline templates into baseline index/shards |
| `scripts/capture-baseline-pack-sources.ts` | Capture raw baseline and Endpoint Security Graph templates; `--build-baselines` also feeds the same capture into `fetch-baselines.ts` for the daily refresh |
| `scripts/generate-endpoint-templates.ts` | Save compact Endpoint Security template metadata from the captured Graph templates for MCP policy generation |
| `mcp/endpoint-policy-check.ts` | Check Endpoint Security preference, template references and policy separation (`npm run check-endpoint-policy`) |
| `scripts/baseline-pack-convert.ts` | Convert typed Graph baseline defaults into policy setting instances |
| `src/lib/endpoint-template.ts` | Validate Endpoint Security profile compatibility and attach the target template references; shared by baseline pack and MCP generation |
| `scripts/generate-baseline-packs.ts` | Generate policy packs grouped by category hierarchy and product, plus exception manifests; classify new settings with DeepSeek |
| `scripts/build-policy-pack-downloads.ts` | Build policy-pack ZIPs (verify Community Pack inventory and bytes with `scripts/verify-community-archive.ts` before writing), community pack shards/index, and the community editor definition catalog before dev/build |
| `scripts/community-pack-check.ts` | Validate community pack manifests/policies against the Settings Catalog; `npm run check-community-packs`. With `BASE_SHA` set (pull requests) only the pack versions the PR touches must match the catalog; others only warn |
| `scripts/community-pack-freshness.ts` | Monthly scan (`.github/workflows/community-pack-freshness.yml`, `npm run scan-community-packs`, `--report-only` to write nothing): checks the latest version of each community pack for settings the catalog no longer accepts or marks deprecated, and templates Intune has superseded or removed (Graph template list with Azure credentials, else `public/baselines/index.json`). A deprecated top-level choice or simple setting is swapped for its replacement (same name in the same category, else a `DEEPSEEK_API_KEY` suggestion that must be a real catalog id) only if the value carries over and the policy stays valid; the result is a new minor version (`basedOn`, same authors, `changeNotes` saying it was updated by AI and not tested in production). New versions go to one bot pull request; anything else goes to one "Community packs need updating" issue |
| `scripts/fetch-compliance-templates.ts` | Rebuild classic compliance reference catalog |
| `scripts/data-pipeline-check.ts` | Self-check for changelog diffing/same-day merges, OIB loose-JSON/URL fetching, and settings mass-removal guard (`npm run check-data-pipeline`) |
| `scripts/check-selection.mjs` | Select PR self-checks from changed files and transitive TypeScript imports; data and build configuration changes select all checks |
| `community-submit/src/index.ts` | Cloudflare Worker routes for GitHub OAuth/PKCE, session validation, per-user `SubmitLock` Durable Object serialisation, schema checks and pull-request creation or update; the description lists settings by name (or only the changes on an edit) via `src/lib/community-review.ts` |
| `public/community-editor/` | Generated picker roots, per-pack subsets and fallback definition buckets |

Use `package.json` for the exact refresh/check/build commands.

## GitHub Actions and deployment

- `.github/workflows/check-community-packs.yml` — checks community pack PRs against the catalog
- `.github/workflows/check-pull-request.yml` — lints, runs affected self-checks on PRs, and builds and smoke-tests the static site for site-affecting changes; MCP changes run its network self-check
- `.github/workflows/deploy-on-push.yml` — builds site-affecting main pushes, cancelling only superseded first-attempt push builds. Runs the offline checks alongside Next after generation; both must pass before packaging.
- `.github/workflows/publish-pages.yml` — shared publication job, serialized with refresh writers. Checks the committed revision against main before deployment; probes the public site outside the lock.
- `scripts/pages.mjs` — `prepare` checks the export's build ID, writes `out/revision.json`, and removes only `out/settings-browse.json`. `verify` compares the marker, homepage and versioned filter counts with and without a cache-busting query. Offline test: `node --test scripts/pages.test.mjs`.
- `.github/workflows/refresh-and-deploy.yml` — scheduled/manual catalog refresh, data checks, build and deployment
- `.github/workflows/refresh-oib-data.yml` — manual OIB refresh, data checks, build and deployment
- `.github/workflows/publish-mcp.yml` — checks and publishes the standalone MCP package

The push deploy filters exclude repository documentation, agent instructions, `.github/**`, `mcp/**`, test-only files, generated data, and data-refresh-only public assets. Keep application source, generators, `package.json`, and site-facing files under `public/` outside the exclusion list; MCP-only and test-only changes must not trigger a Pages deployment.

CI runs the full index generator once, then `npm run build-policy-pack-downloads && npm --ignore-scripts run build` to avoid repeating browser-data generation. Local `npm run build` retains the normal prebuild.

`tests/serve-export.mjs` serves `out/` over loopback with gzip and browser caching. `npm run check-browser` covers the catalog and Windows Update (`catalog.spec.ts`), detail navigation (`setting.spec.ts`), pack downloads and authoring (`policy-packs.spec.ts`), and paged results, retries and complete exports (`results.spec.ts`). `npm run benchmark` runs the Chromium lab in `tests/performance.mjs` locally or on relevant PRs selected by `scripts/check-selection.mjs`, never on the push deployment path.

## MCP server

The standalone server is under `mcp/` and must not be treated as a Next.js route.

- `mcp/source.ts` — GitHub raw data fetching, ETag revalidation, stale fallback
- `mcp/data.ts` — loaders and in-memory indexes
- `data/endpoint-security-templates.json` — committed Endpoint Security profile metadata and setting templates, refreshed from Graph for MCP policy generation
- `mcp/format.ts` — shared MCP output formatting
- `mcp/tools/*.ts` — non-mutating MCP tools (`windows-updates.ts`: search the Windows Update page's WUfB/Autopatch/Hotpatch schema reference and generate native WUfB policy JSON; `settings.ts`: search the Settings Catalog, hiding deprecated settings (`isDeprecated` in `src/lib/types.ts`) and ranking Endpoint Security settings higher; `packs.ts`: list Community Packs from manifests alone, verify complete versions before retrieval or combination and inspect previously published Windows update Graph policy files; `policy-groups.ts`: baseline topic and compatibility hints for grouping custom policies; `create-policy.ts`: generate unassigned Intune Management policy JSON from explicit catalog values, rejecting deprecated settings/options and preferring Endpoint Security unless `policyType: "settingsCatalog"`)
- `scripts/mcp-coverage-check.ts` — maps every site page to its MCP tools or a reason it has none; `npm run check-mcp-coverage`
- `mcp/community-pack-check.ts` — offline Community Pack listing, retrieval and combination checks against local fixtures
- `mcp/check.ts` — live MCP self-check
- `mcp/dist/server.js` — bundled npm entry
- `src/app/mcp/page.tsx`, `src/components/McpInstallGuide.tsx` — installation guide, with an optional per-client step for the Microsoft Learn MCP; `mcp/server.ts` sends instructions telling assistants to use Learn tools for documentation and this server for setting ids/values

MCP reuse rules:

- Reuse browser-safe helpers from `src/lib/types.ts`, `src/lib/baseline-diff.ts`, `src/lib/oib-diff.ts`, `src/lib/compliance-types.ts`, `src/lib/sku-labels.ts`, `src/lib/slug.ts`, `src/lib/settings-grouping.ts`, `src/lib/policy-pack-combine.ts`, `src/lib/custom-baseline-settings.ts`, `src/lib/export-schemas.ts` and the community pack schema/constants/catalog helpers
- Keep `src/lib` modules free of React/browser imports
- Never write server messages to stdout

## Pointed change recipes

- **Change navbar or header:** `src/components/SiteChrome.tsx`, then `src/components/MobileNav.tsx`
- **Change settings catalog search:** `src/components/SearchBar.tsx` + `src/lib/search.ts` + `src/lib/search.worker.ts`
- **Change browse category/search list:** `src/components/SettingsCatalogBrowser.tsx` + `src/components/SettingsList.tsx`
- **Change each catalog row:** `src/components/SettingRow.tsx` + `src/components/SettingDetail.tsx`
- **Change individual setting page:** `src/pages/setting/[id].tsx`
- **Change category sidebar:** `src/components/CategoryTree.tsx` + `src/components/BrowserSidebar.tsx`
- **Change platform filters:** `src/components/PlatformFilter.tsx` + `src/lib/sku-labels.ts`
- **Change compliance browser:** `src/components/ComplianceBrowser.tsx` + `src/lib/compliance-types.ts`
- **Change OIB browse:** `src/components/OIBBrowser.tsx` + `src/lib/oib-types.ts`
- **Change OIB compare:** `src/components/OIBChangelogViewer.tsx` + `src/lib/oib-diff.ts`
- **Change Microsoft security baseline browse:** `src/components/BaselineBrowser.tsx` + `src/lib/baseline-types.ts`
- **Change Microsoft security baseline compare:** `src/components/BaselineChangelogViewer.tsx` + `src/lib/baseline-diff.ts`
- **Change Settings Catalog changelog:** `src/components/ChangelogViewer.tsx` + `src/app/changelog/page.tsx`
- **Change MCP tools:** `mcp/tools/*.ts` and `mcp/data.ts`; map any new page in `scripts/mcp-coverage-check.ts`
