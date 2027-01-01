'use client';

import { groupBy } from '@/lib/group-by';
import { browserDataUrl, loadSettingDefinitions } from '@/lib/browser-data';
import { useResultShards } from '@/lib/useResultShards';
import { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from 'react';
import { selectClass } from '@/lib/pill';
import SettingRow from './SettingRow';
import ResultPages, { groupCount, pageGroups, type ResultWindow } from './ResultPages';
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

const rowSize = (row: Row) => row.type === 'leaf' ? 1 : row.members.length;
const rowCount = (rows: Row[]) => rows.reduce((n, row) => n + rowSize(row), 0);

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
  page?: ResultWindow;
}

function SettingRows({ rows, defsMap, versionLabel, highlightQuery, page }: SettingRowsProps) {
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
        activeLabel={`Baseline default · ${versionLabel}`}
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
          <span className="w-[10rem] text-right">Baseline default</span>
          <span className="w-[6rem] text-center">Type</span>
          <span className="w-[3.5rem]" />
          <span className="w-5" />
        </div>
      </div>

      {pageGroups(rows, rowSize, page).map((slice, i) => {
        const { group: row, start, end } = slice;
        if (row.type === 'leaf') return renderLeaf(row.s, (page?.start ?? 0) + i);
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
              <span className="text-fluent-sm text-fluent-text-secondary flex-shrink-0">({groupCount(slice)})</span>
            </button>
            {isOpen && <div className="pl-3">{row.members.slice(start, end).map((s, j) => renderLeaf(s, start + j))}</div>}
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
  count: number | string;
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
  const [loadAttempt, setLoadAttempt] = useState(0);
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
    let cancelled = false;
    const loadIndex = fetch(browserDataUrl('baselines/index.json'))
      .then((r) => {
        if (!r.ok) throw new Error(`baselines/index.json: ${r.status}`);
        return r.json() as Promise<BaselineIndex>;
      })
      .then((idx) => {
        if (cancelled) return;
        setIndex(idx);
        const first = idx.families[0];
        if (first) {
          setBaseId(first.baseId);
          setVersionId(defaultVersion(first)?.id ?? null);
        }
      });

    const loadDefs = loadSettingDefinitions('baselines')
      .then((map) => {
        if (cancelled) return;
        setDefsMap(map);
        setDefsLoaded(true);
      });

    Promise.all([loadIndex, loadDefs]).catch((err) => {
      if (cancelled) return;
      console.error('Baselines load error:', err);
      setLoadError(String(err));
    });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  const isLoading = !loadError && (!index || !defsLoaded);
  const family: BaselineFamily | null = useMemo(
    () => index?.families.find((f) => f.baseId === baseId) ?? null,
    [index, baseId]
  );
  const version = family?.versions.find((v) => v.id === versionId) ?? null;
  const hasQuery = deferredQuery.trim() !== '';
  const crossFamily = hasQuery && !selectedCategory;
  const targets = useMemo(() => {
    if (!crossFamily) return family && versionId ? [{ family, id: versionId }] : [];
    return index?.families.flatMap((family) => {
      const id = defaultVersion(family)?.id;
      return id ? [{ family, id }] : [];
    }) ?? [];
  }, [crossFamily, index, family, versionId]);
  // A non-active version can still be needed by the sidebar, not by search.
  const ids = targets.map((target) => target.id);
  if (versionId && !ids.includes(versionId)) ids.push(versionId);
  const { shards, failed, retry } = useResultShards<BaselineShard>('baselines', ids);
  const shard = versionId ? shards.get(versionId) : undefined;
  const shardFailed = !!versionId && failed.has(versionId);
  const shardLoading = !!versionId && !shard && !shardFailed;
  const resultsFailed = targets.some(({ id }) => failed.has(id));
  const resultsReady = !loadError && !isLoading && targets.every(({ id }) => shards.has(id));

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
  const searchSections = useMemo(() => {
    if (!hasQuery || !resultsReady) return null;
    return targets.map(({ family, id }) => {
      const shard = shards.get(id)!;
      return { family, shard, rows: selectedCategory ? categoryRows : buildRows(shard.settings) };
    });
  }, [hasQuery, resultsReady, targets, shards, selectedCategory, categoryRows]);

  const searchHits = useMemo(() => {
    if (!searchSections) return null;
    const q = deferredQuery.trim().toLowerCase();
    return searchSections.flatMap((section) => {
      const rows = filterRows(section.rows, q);
      return rows.length ? [{ ...section, rows, count: rowCount(rows) }] : [];
    });
  }, [searchSections, deferredQuery]);

  const totalSearchMatches = searchHits?.reduce((n, h) => n + h.count, 0) ?? 0;

  // ── Export ── (reflects what's on screen: search hits → matching settings;
  // a selected category → its settings; otherwise the whole version)
  const exportDisabled = !resultsReady || isSearchPending || (searchHits ? !totalSearchMatches : !shard);
  const downloadExport = useCallback(
    (format: 'csv' | 'html') => {
      if (exportDisabled) return;
      const exportEntries: BaselineBrowseEntry[] = [];
      if (searchHits) {
        for (const hit of searchHits) {
          // Search rows are already flat. Don't recursively export unfiltered
          // or duplicate children of a matched parent.
          const settings = hit.rows.flatMap((row) => row.type === 'leaf' ? [row.s] : row.members)
            .map((s) => s.children ? { ...s, children: undefined } : s);
          exportEntries.push({ shard: hit.shard, settings });
        }
      } else if (shard) {
        exportEntries.push({ shard, settings: selectedCategory ? categorySettings : shard.settings });
      }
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
    [exportDisabled, searchHits, deferredQuery, shard, selectedCategory, categorySettings]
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
          <label htmlFor="baseline-family" className="sr-only">Baseline family</label>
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

          <label htmlFor="baseline-version" className="sr-only">Baseline version</label>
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
            disabled={exportDisabled}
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
          ) : shardFailed && !resultsFailed ? (
            <button type="button" className="fluent-btn-secondary" onClick={retry}>Retry loading categories</button>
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
          {loadError || resultsFailed ? (
            <LoadError
              title="Failed to load baseline data"
              error={loadError ?? (crossFamily ? 'Could not download all baselines for this search.' : 'Could not download this baseline version.')}
              onRetry={() => {
                if (loadError) {
                  setLoadError(null);
                  setLoadAttempt((n) => n + 1);
                }
                retry();
              }}
            />
          ) : !resultsReady ? (
            <PanelLoading />
          ) : searchHits ? (
            searchHits.length === 0 ? (
              <NoResults query={deferredQuery} />
            ) : (
              <div>
                <div className="flex items-center justify-between px-4 py-3 border-b border-fluent-border bg-white dark:bg-[#1c1c1e] sticky top-0 z-10">
                  <div className="text-fluent-base font-semibold text-fluent-blue">
                    {totalSearchMatches.toLocaleString()} matching {totalSearchMatches === 1 ? 'setting' : 'settings'} across {searchHits.length} {searchHits.length === 1 ? 'baseline' : 'baselines'}
                  </div>
                </div>
                <ResultPages results={searchHits} total={totalSearchMatches} scrollRef={mainScrollRef}>
                  {(page) => pageGroups(searchHits, (hit) => hit.count, page).map((slice) => (
                    <Section
                      key={slice.group.shard.id}
                      title={slice.group.family.displayName}
                      breadcrumb={slice.group.shard.displayVersion}
                      count={groupCount(slice)}
                    >
                      <SettingRows
                        rows={slice.group.rows}
                        defsMap={defsMap}
                        versionLabel={slice.group.shard.displayVersion}
                        highlightQuery={deferredQuery}
                        page={slice}
                      />
                    </Section>
                  ))}
                </ResultPages>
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
          ) : (
            <EmptyState title="Select a category to view settings" />
          )}
        </div>
      </BrowserSidebar>
    </div>
  );
}
