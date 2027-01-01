# Intune Settings Catalog Viewer

Use [GLOSSARY.md](GLOSSARY.md) for domain terms. Find routes and their MCP equivalents in `scripts/mcp-coverage-check.ts`. Component names below refer to `src/components/`, shared helpers to `src/lib/` and generators to `scripts/`.

## Routes and shared UI

- Most routes live in `src/app/`. Setting details use `src/pages/setting/[id].tsx`. For shell changes, check both `src/app/layout.tsx` and the Pages Router’s `_app.tsx` and `_document.tsx`. They share `SiteHeadScripts` and `site-metadata.ts`.
- Change desktop navigation in `SiteChrome` and mobile links in `MobileNav`. `BrowserParts` and `BrowserSidebar` supply the shared browser controls.
- On `/`, `SettingsCatalogBrowser` connects `CategoryTree`, `PlatformFilter` and the virtualized `SettingsList`. Changes to `SettingRow` and `SettingDetail` can affect baseline drilldowns and the Community Pack picker through `SettingPickerContext`.

## Catalog data and search

1. `fetch-settings.ts` uses `graph.ts` for authentication, paging and retries. It merges configuration and compliance definitions by ID into `data/settings.json` alongside `data/categories.json`. Preserve the partial-response checks before overwriting snapshots. Graph refreshes require `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET`.
2. `build-search-index.ts` generates the category tree, indexes, filter counts, compatibility reports and category shards. `data.ts` caches build-time lookups for static generation. `loadCatalogProps()` gives the homepage a slim tree. The editor needs `loadBrowseProps()` for original Graph categories merged in the browse tree.
3. `category-data.ts` selects shards or bundles using `data/category-load-manifest.json`. Use `browser-data.ts` for versioned requests, deduplication and retries. Prefix other public asset requests with `basePath`. Keep `settings-browse.json` build-only.
4. `SearchBar` calls `search.ts` and `search.worker.ts`. The worker reads `public/search-index-v2.json` using `data/search-index-manifest.json`. The committed `public/search-index.json` feed retains original Graph IDs. Preserve ordering through `catalog-wire.ts`. For pasted IDs, check `id-query.ts` and MCP search together. Build CSP paths with `getCspPath` in `settings-grouping.ts`.

### Filters and specialized browsers

- Test comma-separated usage flags with `hasUsage` in `types.ts`. Missing browse usage means configuration. Enterprise and AVD reports require configuration usage. Windows Server includes every matching SKU. All use the catalog compatibility filter and `sku-labels.ts`. The legacy Enterprise and AVD routes redirect there.
- `/compliance` uses `ComplianceBrowser` and `compliance-types.ts`. `fetch-compliance-templates.ts` builds `data/compliance-templates.json` from Graph metadata and Microsoft documentation. Classic properties have no catalog definitions. Account for self-closing EntityTypes when parsing metadata.
- `/windows-update` combines Graph policy schemas from `windows-update-catalog.ts` with catalog client settings from category shards. Check `WindowsUpdateSettingsBrowser`, the editor and `mcp/tools/windows-updates.ts` together.

## History and baselines

- `generate-changelog.ts` compares current and previous snapshots and merges same-day runs. `generate-changelog-settings.ts` writes `public/changelog-days/`. For `/changelog`, inline only the latest day and date list. `ChangelogViewer` loads older days on demand. Keep exports complete across paginated results.
- `/baseline` uses `OIBBrowser` and `public/oib-data.json`. `fetch-oib-data.ts` also writes release shards under `public/oib-versions/`. For policy matching and moves, start in `oib-diff.ts`.
- `/baselines` uses `BaselineBrowser` and the family index and version shards from `fetch-baselines.ts` under `public/baselines/`. For local imports, `export-helper.ts` and `export-schemas.ts` validate JSON before `custom-baseline-settings.ts` converts it for `baseline-diff.ts`. Keep imports in browser memory.
- Both baseline changelog routes share `VersionDiffView` and `useShards.ts`. Their viewers handle value formatting and exports separately. `useResultShards.ts` handles batched loading and retries for Microsoft baseline browsing and catalog history.

## Policy packs

- `/policy-packs` reads generated `baseline-packs/`. `capture-baseline-pack-sources.ts` feeds baseline and Endpoint Security generation. `generate-baseline-packs.ts` shares `data/baseline-pack-groups.json` with MCP grouping. Both policy generators use `endpoint-template.ts` for template compatibility.
- `build-policy-pack-downloads.ts` prepares ZIPs, Community Pack indexes and editor definitions before dev and build. Keep `communityArchiveFiles()` in `community-pack.ts` aligned with `verify-community-archive.ts`. The local loader and MCP verify policy summaries by filename.
- `/policy-packs/community/editor` keeps drafts in local storage. `CommunityPackEditor` and `community-catalog.ts` validate settings against the catalog. `windows-update-policy.ts` sanitizes native policies. Only explicit submission sends a pack to `community-submit/src/index.ts`, where the Worker validates the schema and creates or updates a GitHub pull request. PR checks validate against the catalog.
- `/policy-packs/combine` and MCP share `policy-pack-combine.ts` for overlaps, conflicts and merge blockers. Check `PolicyPackCombiner` and `policy-pack-export.ts` when changing output.

### Community Pack changes

- For picker changes, trace `SettingPickerContext` through `CommunitySettingEditor` to `community-catalog.ts`. Preserve the deployment-kind checks in `community-pack.ts`. The editor loads definitions from a pack-specific subset first, then falls back to buckets under `public/community-editor/`.
- For version changes, check `community-draft.ts` and `community-review.ts`. Resubmitting the same author’s pack version updates the existing pull request. The pack ID stays stable across versions.
- For deprecated settings, start with `npm run scan-community-packs -- --report-only`. Without that flag, `community-pack-freshness.ts` can write a new minor version when a replacement preserves the configured value and the resulting policy validates.

## MCP and deployment

- `mcp/source.ts` caches GitHub raw responses with ETag revalidation and stale fallback. `mcp/data.ts` indexes committed data. Community Pack discovery needs the GitHub tree API because raw URLs cannot list directories.
- `mcp/list-tools.ts` starts `mcp/server.ts` over stdio for coverage. It lists tools without fetching catalog data. The separate `mcp/check.ts` exercises tools against published data.
- In `.github/workflows/`, push and refresh workflows share `publish-pages.yml`. `scripts/pages.mjs` prepares the export and verifies the deployed revision. Keep MCP-only and test-only changes outside Pages deployment triggers. `publish-mcp.yml` compares the rebuilt bundle with npm before publishing.
