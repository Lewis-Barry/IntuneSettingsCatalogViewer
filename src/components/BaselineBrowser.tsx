'use client';

import { groupBy } from '@/lib/group-by';
import { loadSettingDefinitions } from '@/lib/browser-data';
import { useShards } from '@/lib/useShards';
import { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from 'react';
import { basePath } from '@/lib/basePath';
import { selectClass } from '@/lib/pill';
import SettingRow from './SettingRow';
import BrowserSidebar, { useBrowserSidebar } from './BrowserSidebar';
import {
  BrowserHeader,
  BrowserSearchBar,
  SectionHeader,
  FolderSidebarTree,
  SidebarLoading,
  PanelLoading,
  NoResults,
  LoadError,
  EmptyState,
} from './BrowserParts';
import ExportMenu, { downloadTextFile, Chevron } from './ExportMenu';
import { useIsDesktop } from '@/lib/useMediaQuery';
import type { SettingDefinition } from '@/lib/types';
import {
  defaultVersion,
  type BaselineIndex,
  type BaselineFamily,
  type BaselineSetting,
  type BaselineShard,
} from '@/lib/baseline-types';
import {
  generateBaselineBrowseCsv,
  generateBaselineBrowseHtml,
  type BaselineBrowseEntry,
} from '@/lib/baseline-export';

// ── Flatten the shard's setting tree into display rows (mirrors OIBBrowser:
// choice children follow their parent flat; group/collection containers become
// collapsible labelled groups, one per pre-populated instance) ──

type Row =
  | { type: 'leaf'; s: BaselineSetting }
  | { type: 'group'; key: string; label: string; members: BaselineSetting[] };

/** Group/groupCollection containers carry children but no value of their own. */
const isContainer = (s: BaselineSetting) =>
  !!s.children?.length && s.value === undefined && !s.optionId && !s.optionIds;

function leafList(list: BaselineSetting[]): BaselineSetting[] {
  const out: BaselineSetting[] = [];
  for (const s of list) {
    if (isContainer(s)) {
      out.push(...leafList(s.children!));
    } else {
      out.push(s);
      if (s.children) out.push(...leafList(s.children));
    }
  }
  return out;
}

function buildRows(settings: BaselineSetting[]): Row[] {
  const rows: Row[] = [];
  for (const s of settings) {
    if (isContainer(s)) {
      // Multi-instance collections (synthetic `#n` children) get one group per
      // instance — e.g. each pre-populated firewall rule under its own name.
      if (s.children!.every((c) => c.settingDefinitionId.includes('#'))) {
        for (const inst of s.children!) {
          rows.push({
            type: 'group',
            key: inst.settingDefinitionId,
            label: inst.displayName,
            members: leafList(inst.children ?? []),
          });
        }
      } else {
        rows.push({ type: 'group', key: s.settingDefinitionId, label: s.displayName, members: leafList(s.children!) });
      }
    } else {
      rows.push({ type: 'leaf', s });
      if (s.children) for (const leaf of leafList(s.children)) rows.push({ type: 'leaf', s: leaf });
    }
  }
  return rows;
}

function matches(s: BaselineSetting, q: string): boolean {
  return (
    s.displayName.toLowerCase().includes(q) ||
    s.settingDefinitionId.toLowerCase().includes(q) ||
    (s.value ?? '').toLowerCase().includes(q) ||
    (s.description ?? '').toLowerCase().includes(q)
  );
}

/** Keep only rows whose setting (or a group member) matches the query. */
function filterRows(rows: Row[], q: string): Row[] {
  const out: Row[] = [];
  for (const row of rows) {
    if (row.type === 'leaf') {
      if (matches(row.s, q)) out.push(row);
    } else {
      const members = row.members.filter((m) => matches(m, q));
      if (members.length > 0) out.push({ ...row, members });
      else if (row.label.toLowerCase().includes(q)) out.push(row);
    }
  }
  return out;
}

const rowCount = (rows: Row[]) =>
  rows.reduce((n, r) => n + (r.type === 'leaf' ? 1 : r.members.length), 0);

/** Fallback row for the rare settings without a catalog definition — same
 *  layout as OIB's unresolved rows, plus an expandable description. */
function FallbackRow({ s }: { s: BaselineSetting }) {
  const [open, setOpen] = useState(false);
  const expandable = !!s.description;
  return (
    <div>
      <div
        className={`flex items-center gap-3 px-4 py-2.5 border-b border-fluent-border/50 ${expandable ? 'cursor-pointer hover:bg-fluent-bg-alt/50' : ''} transition-colors`}
        onClick={() => expandable && setOpen(!open)}
        role="row"
        aria-expanded={expandable ? open : undefined}
      >
        <span className="w-5 flex items-center justify-center text-fluent-text-secondary flex-shrink-0">
          {expandable && <Chevron open={open} />}
        </span>
        <span className="flex-1 min-w-0 text-fluent-base text-fluent-text truncate">{s.displayName}</span>
        <div className="hidden md:flex w-[10rem] justify-end">
          <span className="text-fluent-xs text-fluent-text-secondary break-words leading-snug text-right">
            {s.value ?? ''}
          </span>
        </div>
      </div>
      {open && (
        <div className="border-b border-fluent-border bg-fluent-bg px-4 py-3 pl-12">
          {s.description && (
            <p className="text-fluent-sm text-fluent-text-secondary whitespace-pre-line mb-2">{s.description}</p>
          )}
          <p className="font-mono text-[12px] text-fluent-text-secondary break-all">{s.settingDefinitionId}</p>
        </div>
      )}
    </div>
  );
}

// ── Setting rows list (column header + groups + SettingRows) ─────────────────

interface SettingRowsProps {
  rows: Row[];
  defsMap: Map<string, SettingDefinition>;
  versionLabel: string;
  highlightQuery?: string;
}

function SettingRows({ rows, defsMap, versionLabel, highlightQuery }: SettingRowsProps) {
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const toggleGroup = (key: string) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const renderLeaf = (s: BaselineSetting, i: number) => {
    const def = defsMap.get(s.settingDefinitionId);
    if (!def) return <FallbackRow key={`${s.settingDefinitionId}-${i}`} s={s} />;
    const valueBadge = s.value ? (
      <span className="text-fluent-xs text-fluent-text-secondary break-words leading-snug text-right">
        {s.value}
      </span>
    ) : undefined;
    return (
      <SettingRow
        key={`${s.settingDefinitionId}-${i}`}
        setting={def}
        highlightQuery={highlightQuery}
        valueBadge={valueBadge}
        activeOptionIds={s.optionId ? [s.optionId] : s.optionIds}
        activeSimpleValue={s.optionId || s.optionIds ? undefined : s.value}
        activeLabel={`Baseline ${versionLabel}`}
        hideScope
      />
    );
  };

  return (
    <div role="table" aria-label="Baseline settings">
      {/* Column header — matches main browser (scope omitted) */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-fluent-border bg-fluent-bg-alt text-fluent-sm font-semibold text-fluent-text-secondary">
        <span className="w-5" />
        <span className="flex-1">Setting name</span>
        <div className="hidden md:flex items-center gap-1.5 flex-shrink-0">
          <span className="w-[10rem] text-right">Default value</span>
          <span className="w-[6rem] text-center">Type</span>
          <span className="w-[3.5rem]" />
          <span className="w-5" />
        </div>
      </div>

      {rows.map((row, i) => {
        if (row.type === 'leaf') return renderLeaf(row.s, i);
        // ponytail: during search, matched rows must be visible, so groups
        // default open — invert the toggle set (membership = collapsed).
        const inSet = openGroups.has(row.key);
        const isOpen = highlightQuery ? !inSet : inSet;
        return (
          <div key={row.key} className="border-b border-fluent-border">
            <button
              onClick={() => toggleGroup(row.key)}
              className="flex items-center gap-2 w-full px-4 py-2 text-left hover:bg-fluent-bg-alt/50 transition-colors"
              aria-expanded={isOpen}
            >
              <Chevron open={isOpen} />
              <span className="flex-1 text-fluent-base font-medium text-fluent-text truncate">{row.label}</span>
              <span className="text-fluent-sm text-fluent-text-secondary flex-shrink-0">({row.members.length})</span>
            </button>
            {isOpen && <div className="pl-3">{row.members.map(renderLeaf)}</div>}
          </div>
        );
      })}
    </div>
  );
}

// ── Collapsible section for search results (mirrors OIB's PolicySection) ─────

interface SectionProps {
  title: string;
  breadcrumb?: string;
  count: number;
  children: React.ReactNode;
}

function Section({ title, breadcrumb, count, children }: SectionProps) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="border-b border-fluent-border">
      <SectionHeader
        collapsed={collapsed}
        onToggle={() => setCollapsed(!collapsed)}
        title={title}
        breadcrumb={breadcrumb}
        breadcrumbMaxW="md:max-w-[220px]"
      >
        <span className="text-fluent-sm text-fluent-text-secondary flex-shrink-0">({count})</span>
      </SectionHeader>
      {!collapsed && children}
    </div>
  );
}

// ── Main Component ───────────────────────────────────────────────────────────

export default function BaselineBrowser() {
  const [index, setIndex] = useState<BaselineIndex | null>(null);
  const [defsMap, setDefsMap] = useState<Map<string, SettingDefinition>>(new Map());
  const { shards, ensure: ensureShard, hasFailed } = useShards<BaselineShard>('baselines');
  const [indexLoaded, setIndexLoaded] = useState(false);
  const [defsLoaded, setDefsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [baseId, setBaseId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredQuery = useDeferredValue(searchQuery);
  const isSearchPending = searchQuery !== deferredQuery;

  const isDesktop = useIsDesktop();
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const { sidebarOpen, setSidebarOpen, sidebarWidth, sidebarHydrated, handleResizeStart } = useBrowserSidebar();

  // ── Load data ──
  useEffect(() => {
    const loadIndex = fetch(`${basePath}/baselines/index.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`baselines/index.json: ${r.status}`);
        return r.json() as Promise<BaselineIndex>;
      })
      .then((idx) => {
        setIndex(idx);
        setIndexLoaded(true);
        const first = idx.families[0];
        if (first) {
          setBaseId(first.baseId);
          setVersionId(defaultVersion(first)?.id ?? null);
        }
      });

    const loadDefs = loadSettingDefinitions('baselines')
      .then((map) => {
        setDefsMap(map);
        setDefsLoaded(true);
      });

    Promise.all([loadIndex, loadDefs]).catch((err) => {
      console.error('Baselines load error:', err);
      setLoadError(String(err));
      setIndexLoaded(true);
      setDefsLoaded(true);
    });
  }, []);

  const isLoading = !indexLoaded || !defsLoaded;

  // A failed download must end the spinner (and must not blame the selected
  // version when it was another baseline's search fetch that failed).
  const shardFailed = hasFailed(versionId);
  const shardLoading = !!versionId && !shards.has(versionId) && !shardFailed;

  // Fetch the selected version's shard.
  useEffect(() => {
    ensureShard(versionId);
  }, [versionId, ensureShard]);

  // Search spans the active version of every family — fetch those lazily on
  // first search (OIB has all data in one file; baselines are sharded).
  const hasQuery = deferredQuery.trim() !== '';
  useEffect(() => {
    if (!hasQuery || !index || selectedCategory) return;
    for (const f of index.families) ensureShard(defaultVersion(f)?.id);
  }, [hasQuery, index, ensureShard, selectedCategory]);

  const family: BaselineFamily | null = useMemo(
    () => index?.families.find((f) => f.baseId === baseId) ?? null,
    [index, baseId]
  );
  const version = family?.versions.find((v) => v.id === versionId) ?? null;
  const shard = versionId ? shards.get(versionId) : undefined;

  const selectFamily = useCallback(
    (id: string) => {
      setBaseId(id);
      const fam = index?.families.find((f) => f.baseId === id);
      setVersionId(fam ? (defaultVersion(fam)?.id ?? null) : null);
      setSelectedCategory(null);
      mainScrollRef.current?.scrollTo({ top: 0 });
    },
    [index]
  );

  const selectVersion = useCallback((id: string) => {
    setVersionId(id);
    setSelectedCategory(null);
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const handleSelectCategory = useCallback(
    (_folder: string, category: string) => {
      setSelectedCategory((previous) => previous === category ? null : category);
      mainScrollRef.current?.scrollTo({ top: 0 });
      if (!isDesktop) setSidebarOpen(false);
    },
    [isDesktop, setSidebarOpen]
  );

  // ── Selected version's settings grouped by settings-catalog category ──
  const categoryMap = useMemo(
    () => groupBy(shard?.settings ?? [], (s) => s.category ?? 'Other'),
    [shard]
  );

  // One-folder tree: the selected baseline and its categories.
  const sidebarTree = useMemo(
    () => [
      {
        folder: baseId ?? '',
        label: family?.displayName ?? '',
        categories: [...categoryMap.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          // Same count as the panel header (leaf rows, not top-level settings).
          .map(([category, settings]) => ({ category, count: rowCount(buildRows(settings)) })),
      },
    ],
    [baseId, family, categoryMap]
  );

  const categorySettings = useMemo(
    () => (selectedCategory ? categoryMap.get(selectedCategory) ?? [] : []),
    [categoryMap, selectedCategory]
  );
  const categoryRows = useMemo(() => buildRows(categorySettings), [categorySettings]);

  // ── Search results: matching settings per family (active version) ──
  const searchHits = useMemo(() => {
    if (!hasQuery || !index) return null;
    const q = deferredQuery.trim().toLowerCase();
    const hits: Array<{ family: BaselineFamily; shard: BaselineShard; rows: Row[] }> = [];
    if (selectedCategory) {
      if (!family || !shard) return hits;
      const rows = filterRows(buildRows(categorySettings), q);
      if (rows.length) hits.push({ family, shard, rows });
      return hits;
    }
    for (const f of index.families) {
      const active = defaultVersion(f);
      const activeShard = active ? shards.get(active.id) : undefined;
      if (!activeShard) continue; // still loading — appears when fetched
      const rows = filterRows(buildRows(activeShard.settings), q);
      if (rows.length > 0) hits.push({ family: f, shard: activeShard, rows });
    }
    return hits;
  }, [hasQuery, index, shards, deferredQuery, selectedCategory, family, shard, categorySettings]);

  const totalSearchMatches = searchHits?.reduce((n, h) => n + rowCount(h.rows), 0) ?? 0;

  // ── Export ── (reflects what's on screen: search hits → matching settings;
  // a selected category → its settings; otherwise the whole version)
  const exportEntries = useMemo((): BaselineBrowseEntry[] => {
    if (searchHits) {
      return searchHits.map((h) => ({
        shard: h.shard,
        settings: h.rows.flatMap((r) => (r.type === 'leaf' ? [r.s] : r.members)),
      }));
    }
    if (shard && selectedCategory) return [{ shard, settings: categorySettings }];
    if (shard) return [{ shard, settings: shard.settings }];
    return [];
  }, [searchHits, shard, selectedCategory, categorySettings]);

  const downloadExport = useCallback(
    (format: 'csv' | 'html') => {
      if (exportEntries.length === 0) return;
      const scope = selectedCategory
        ? `${shard?.displayName} ${shard?.displayVersion} ${selectedCategory}${searchHits ? ` search ${deferredQuery}` : ''}`
        : searchHits ? `search ${deferredQuery}` : `${shard?.displayName} ${shard?.displayVersion}`;
      const title = selectedCategory
        ? `${shard?.displayName} — ${shard?.displayVersion} › ${selectedCategory}${searchHits ? ` › search "${deferredQuery}"` : ''}`
        : searchHits ? `Microsoft Security Baselines — search "${deferredQuery}"` : `${shard?.displayName} — ${shard?.displayVersion}`;
      const content =
        format === 'csv'
          ? generateBaselineBrowseCsv(exportEntries)
          : generateBaselineBrowseHtml(exportEntries, title);
      downloadTextFile(`ms-baseline-${scope.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${format}`, content, format);
    },
    [exportEntries, searchHits, deferredQuery, shard, selectedCategory]
  );

  // ── Display metadata ──
  const fetchedDate = index
    ? new Date(index.generatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
  const totalVersions = index?.families.reduce((n, f) => n + f.versions.length, 0) ?? 0;

  return (
    <div className="flex flex-col h-[calc(100dvh-56px)] md:h-[calc(100dvh-96px)]">
      {/* ── Header ── */}
      <BrowserHeader
        title="Microsoft Security Baselines"
        intro={
          <>
            Microsoft&apos;s recommended security defaults for Intune-managed devices, straight from the Graph API.{' '}
            <a
              href="https://learn.microsoft.com/en-us/intune/intune-service/protect/security-baselines"
              target="_blank"
              rel="noopener noreferrer"
              className="text-fluent-blue hover:underline"
            >
              Learn more →
            </a>
          </>
        }
        isLoading={isLoading}
        stats={
          <>
            {index?.families.length} baselines · {totalVersions} versions
            {fetchedDate && <>{' · '}fetched {fetchedDate}</>}
          </>
        }
      >
        <BrowserSearchBar
          hint="Search baseline settings by name, description, value, or definition ID"
          value={searchQuery}
          onChange={setSearchQuery}
          pending={isSearchPending}
        />

        {/* Filter row: baseline + version pickers (OIB's platform-pill slot) */}
        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <label htmlFor="baseline-family" className="sr-only">Baseline</label>
          <select
            id="baseline-family"
            value={baseId ?? ''}
            onChange={(e) => selectFamily(e.target.value)}
            className={`${selectClass} max-w-full`}
            disabled={isLoading}
          >
            {(index?.families ?? []).map((f) => (
              <option key={f.baseId} value={f.baseId}>
                {f.displayName}
              </option>
            ))}
          </select>

          <label htmlFor="baseline-version" className="sr-only">Version</label>
          <select
            id="baseline-version"
            value={versionId ?? ''}
            onChange={(e) => selectVersion(e.target.value)}
            className={`${selectClass} max-w-full`}
            disabled={isLoading || !family}
          >
            {(family?.versions ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.displayVersion}
              </option>
            ))}
          </select>

          {/* Export — click dropdown (native <details>), mirrors the OIB browser */}
          <ExportMenu
            className="relative group/export ml-auto"
            disabled={isLoading || exportEntries.length === 0}
            onExport={downloadExport}
          />
        </div>
      </BrowserHeader>

      <BrowserSidebar
        isDesktop={isDesktop}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpen}
        sidebarWidth={sidebarWidth}
        sidebarHydrated={sidebarHydrated}
        handleResizeStart={handleResizeStart}
        sidebarBody={
          isLoading || shardLoading ? (
            <SidebarLoading />
          ) : (
            <FolderSidebarTree
              tree={sidebarTree}
              selectedFolder={baseId}
              selectedCategory={selectedCategory}
              onSelect={handleSelectCategory}
            />
          )
        }
      >
        {/* ── Settings panel ── */}
        <div ref={mainScrollRef} className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]">
          {searchHits ? (
            searchHits.length === 0 ? (
              // The other baselines download on first search — not "no results" until they are in.
              index?.families.some((f) => {
                const id = defaultVersion(f)?.id;
                return !!id && !shards.has(id) && !hasFailed(id);
              }) ? <PanelLoading /> : <NoResults query={deferredQuery} />
            ) : (
              <div>
                <div className="flex items-center justify-between px-4 py-3 border-b border-fluent-border bg-white dark:bg-[#1c1c1e] sticky top-0 z-10">
                  <div className="text-fluent-base font-semibold text-fluent-blue">
                    {totalSearchMatches.toLocaleString()} matching {totalSearchMatches === 1 ? 'setting' : 'settings'} across {searchHits.length} {searchHits.length === 1 ? 'baseline' : 'baselines'}
                  </div>
                </div>
                {searchHits.map((hit) => (
                  <Section
                    key={hit.shard.id}
                    title={hit.family.displayName}
                    breadcrumb={hit.shard.displayVersion}
                    count={rowCount(hit.rows)}
                  >
                    <SettingRows
                      rows={hit.rows}
                      defsMap={defsMap}
                      versionLabel={hit.shard.displayVersion}
                      highlightQuery={deferredQuery}
                    />
                  </Section>
                ))}
              </div>
            )
          ) : selectedCategory && shard ? (
            <div>
              <div className="flex items-center gap-2 px-4 py-2.5 border-b border-fluent-border bg-fluent-bg-alt sticky top-0 z-10">
                <span className="text-fluent-sm text-fluent-text-secondary">
                  {family?.displayName} › {version?.displayVersion} ›
                </span>
                <span className="text-fluent-base font-semibold text-fluent-text">
                  {selectedCategory}
                </span>
                <span className="text-fluent-sm text-fluent-text-secondary">
                  ({rowCount(categoryRows)} {rowCount(categoryRows) === 1 ? 'setting' : 'settings'})
                </span>
              </div>
              <SettingRows
                rows={categoryRows}
                defsMap={defsMap}
                versionLabel={shard.displayVersion}
              />
            </div>
          ) : isLoading || shardLoading ? (
            <PanelLoading />
          ) : loadError || shardFailed ? (
            <LoadError
              title="Failed to load baseline data"
              error={loadError ?? 'Could not download this baseline version. Pick it again to retry.'}
              command="npm run fetch-baselines"
              output="data files"
            />
          ) : (
            <EmptyState title="Select a category to view settings" />
          )}
        </div>
      </BrowserSidebar>
    </div>
  );
}
