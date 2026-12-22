'use client';

import { groupBy } from '@/lib/group-by';
import { Suspense, useState, useCallback, useMemo, useRef, useEffect, useDeferredValue, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import CategoryTree from './CategoryTree';
import SettingsList from './SettingsList';
import SearchBar from './SearchBar';
import PlatformFilter from './PlatformFilter';
import { ServerIcon } from './PlatformIcons';
import type { BrowseTreeNode, SettingDefinition, SearchResults } from '@/lib/types';
import { countVisibleSettings, groupSettings } from '@/lib/settings-grouping';
import { matchesWindowsCompatibility, type WindowsCompatibility } from '@/lib/sku-labels';
import { countSearchRoots, matchesDeprecatedFilter, matchesPlatformFilter, PLATFORM_ALIASES } from '@/lib/catalog-filters';
import { useIsDesktop } from '@/lib/useMediaQuery';
import BrowserSidebar, { useBrowserSidebar } from './BrowserSidebar';
import { browserDataUrl, loadBrowserJson } from '@/lib/browser-data';
import { compatibilityMatcher } from '@/lib/setting-search';
import { restoreOrder } from '@/lib/catalog-wire';
import ExportMenu, { downloadTextFile } from './ExportMenu';
import { pillClass } from '@/lib/pill';
import { isEndpointSecuritySetting } from '@/lib/community-catalog';

interface SettingsCatalogBrowserProps {
  categoryTree: BrowseTreeNode[];
  totalSettings: number;
  lastUpdated: string | null;
  /** Picker mode (community pack editor): fixed platform, no URL state, custom heading, fills its container. */
  picker?: {
    platform: string;
    heading: ReactNode;
    selectedSettings?: boolean;
    selectedContent?: ReactNode;
    endpointSecurity?: boolean;
    endpointRootIds?: string[];
    availableCount?: number;
    custom?: { search: ReactNode; sidebar: ReactNode; content: ReactNode };
  };
}

/** A group of settings from a single category, used when displaying search results */
interface CategorySettingsGroup {
  categoryId: string;
  categoryName: string;
  /** Ancestor path from root → parent (excludes this category itself). Empty for root categories. */
  breadcrumb: string[];
  settings: SettingDefinition[];
  groupedSettings: ReturnType<typeof groupSettings>;
}

const ROOT_CATEGORY_ID = '00000000-0000-0000-0000-000000000000';

function catalogMaps(tree: BrowseTreeNode[]) {
  const categoryMap: Record<string, string> = {};
  const categoryParentMap: Record<string, string> = {};
  function visit(nodes: BrowseTreeNode[], parentId: string) {
    for (const node of nodes) {
      categoryMap[node.id] = node.displayName;
      categoryParentMap[node.id] = parentId;
      visit(node.children, node.id);
    }
  }
  visit(tree, ROOT_CATEGORY_ID);
  return { categoryMap, categoryParentMap };
}

/** public/filter-counts.json: categoryId → `${platform}|${deprecated 0/1}` → [visible, total]. */
type FilterCounts = Record<string, Record<string, [number, number]>>;

/** Sum a category's [visible, total] counts over the keys matching the active filters. */
function countMatching(byKey: FilterCounts[string] | undefined, selectedPlatforms: string[], deprecatedOnly: boolean): [number, number] {
  let visible = 0;
  let total = 0;
  for (const [key, count] of Object.entries(byKey ?? {})) {
    const split = key.lastIndexOf('|');
    if (deprecatedOnly && key.slice(split + 1) !== '1') continue;
    if (selectedPlatforms.length > 0 && !matchesPlatformFilter(key.slice(0, split), selectedPlatforms)) continue;
    visible += count[0];
    total += count[1];
  }
  return [visible, total];
}

function FilterUrlSync({ onChange }: { onChange: (platforms: string[], compatibility: WindowsCompatibility) => void }) {
  const params = useSearchParams();
  useEffect(() => {
    if (!params) return;
    const value = params.get('compatibility');
    const compatibility = value === 'enterprise-only' || value === 'avd-multisession' || value === 'windows-server' ? value : '';
    const platforms = (params.get('platform') || '').split(',').filter((platform) => Object.hasOwn(PLATFORM_ALIASES, platform));
    if (compatibility && !platforms.includes('windows10')) platforms.push('windows10');
    onChange(platforms, compatibility);
  }, [params, onChange]);
  return null;
}

/** Build an ancestor breadcrumb path (root → parent) for a given category. */
function buildBreadcrumb(
  categoryId: string,
  categoryMap: Record<string, string>,
  categoryParentMap: Record<string, string>,
): string[] {
  const crumbs: string[] = [];
  let current = categoryParentMap[categoryId];
  const visited = new Set<string>();
  while (current && current !== ROOT_CATEGORY_ID && !visited.has(current)) {
    visited.add(current);
    crumbs.unshift(categoryMap[current] || 'Unknown Category');
    current = categoryParentMap[current];
  }
  return crumbs;
}

export default function SettingsCatalogBrowser({
  categoryTree,
  totalSettings,
  lastUpdated,
  picker,
}: SettingsCatalogBrowserProps) {
  const maps = useMemo(() => catalogMaps(categoryTree), [categoryTree]);
  const { categoryMap } = maps;
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedCategoryName, setSelectedCategoryName] = useState<string>('');
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(picker ? [picker.platform] : []);
  const { endpointSecurity, endpointRootIds: pickerRootIds } = picker ?? {};
  const endpointRootIds = useMemo(() => new Set(pickerRootIds), [pickerRootIds]);
  const [deprecatedOnly, setDeprecatedOnly] = useState(false);
  const [windowsCompatibility, setWindowsCompatibility] = useState<WindowsCompatibility>('');
  const [compatibilityReports, setCompatibilityReports] = useState<Record<string, SettingDefinition[]>>({});
  const [compatibilityError, setCompatibilityError] = useState(false);
  const [retryCompatibility, setRetryCompatibility] = useState(0);
  const [settingsLoadError, setSettingsLoadError] = useState(false);
  const [exportError, setExportError] = useState(false);
  const isDesktop = useIsDesktop();

  // ── Client-side settings loading ──
  // The initial page only needs the category tree. Setting details are loaded
  // from per-category shards when the user selects a category or searches;
  // global filters (platform / deprecated) only need the small per-category
  // counts in filter-counts.json to prune the tree.
  const [loadedSettingsByCategory, setSettingsByCategory] = useState<Record<string, SettingDefinition[]>>({});
  const [filterCounts, setFilterCounts] = useState<FilterCounts | null>(null);
  const [countsFailed, setCountsFailed] = useState(false);
  const [loadingCategoryId, setLoadingCategoryId] = useState<string | null>(null);
  const loadedCategoryIdsRef = useRef<Set<string>>(new Set());
  const pendingCategoryIdRef = useRef<string | null>(null);

  const readFilters = useCallback((platforms: string[], compatibility: WindowsCompatibility) => {
    setWindowsCompatibility(compatibility);
    setCompatibilityError(false);
    setSelectedPlatforms((prev) => prev.join(',') === platforms.join(',') ? prev : platforms);
  }, []);

  const updateFilterUrl = (platforms: string[], compatibility: WindowsCompatibility) => {
    const url = new URL(window.location.href);
    if (platforms.length) url.searchParams.set('platform', platforms.join(','));
    else url.searchParams.delete('platform');
    if (compatibility) url.searchParams.set('compatibility', compatibility);
    else url.searchParams.delete('compatibility');
    window.history.replaceState(null, '', url);
  };

  const handlePlatformsChange = (platforms: string[]) => {
    const compatibility = platforms.includes('windows10') ? windowsCompatibility : '';
    setSelectedPlatforms(platforms);
    setWindowsCompatibility(compatibility);
    setCompatibilityError(false);
    updateFilterUrl(platforms, compatibility);
  };

  const handleCompatibilityChange = (compatibility: WindowsCompatibility, platforms = selectedPlatforms) => {
    pendingCategoryIdRef.current = null;
    setLoadingCategoryId(null);
    setSearchResults(null);
    setSelectedPlatforms(platforms);
    setWindowsCompatibility(compatibility);
    setCompatibilityError(false);
    updateFilterUrl(platforms, compatibility);
  };

  useEffect(() => {
    if (!windowsCompatibility || compatibilityReports[windowsCompatibility]) return;
    const controller = new AbortController();
    const dataFile = windowsCompatibility === 'enterprise-only' ? 'pro-exclusive' : windowsCompatibility;
    fetch(browserDataUrl(`${dataFile}.json`), { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load compatibility settings: ${response.status}`);
        return response.json() as Promise<{ settings: SettingDefinition[]; order: number[] }>;
      })
      .then(({ settings, order }) => {
        if (!controller.signal.aborted) {
          const definitions = restoreOrder(settings, order);
          setCompatibilityReports((previous) => ({ ...previous, [windowsCompatibility]: definitions }));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setCompatibilityError(true);
      });
    return () => controller.abort();
  }, [windowsCompatibility, compatibilityReports, retryCompatibility]);

  const settingsByCategory = useMemo(() => {
    if (!windowsCompatibility) return loadedSettingsByCategory;
    const byCategory: Record<string, SettingDefinition[]> = {};
    for (const setting of compatibilityReports[windowsCompatibility] || []) {
      if (!matchesWindowsCompatibility(setting.applicability?.windowsSkus, windowsCompatibility)) continue;
      (byCategory[setting.categoryId] ??= []).push(setting);
    }
    return byCategory;
  }, [windowsCompatibility, compatibilityReports, loadedSettingsByCategory]);
  const filterDataLoaded = windowsCompatibility ? !!compatibilityReports[windowsCompatibility] : !!filterCounts;
  const compatibilityLoading = !!windowsCompatibility && !filterDataLoaded && !compatibilityError;
  const compatibilityLabel = windowsCompatibility === 'enterprise-only' ? 'Enterprise-only settings' : windowsCompatibility === 'windows-server' ? 'Windows Server settings' : 'AVD multi-session settings';
  const pickerAvailableCount = picker?.availableCount;

  const browseIds = useCallback((id: string) => {
    const ids = collectCategoryIds(categoryTree, id);
    if (!selectedPlatforms.length && !deprecatedOnly) return ids;
    if (!filterCounts) return [];
    return ids.filter((key) => countMatching(filterCounts[key], selectedPlatforms, deprecatedOnly)[1] > 0);
  }, [categoryTree, selectedPlatforms, deprecatedOnly, filterCounts]);

  const loadSettingsForCategories = useCallback(async (categoryIds: string[]) => {
    const missingIds = Array.from(new Set(categoryIds)).filter((categoryId) => !loadedCategoryIdsRef.current.has(categoryId));
    if (missingIds.length === 0) return true;

    setSettingsLoadError(false);
    try {
      const { loadCategorySettings } = await import('@/lib/category-data');
      const byCat = await loadCategorySettings(categoryIds, loadedCategoryIdsRef.current);
      for (const categoryId of Object.keys(byCat)) {
        loadedCategoryIdsRef.current.add(categoryId);
      }
      setSettingsByCategory((prev) => ({ ...prev, ...byCat }));
      return true;
    } catch (err) {
      console.error('Failed to load category settings:', err);
      setSettingsLoadError(true);
      return false;
    }
  }, []);

  const { sidebarOpen, setSidebarOpen, sidebarWidth, sidebarHydrated, handleResizeStart } = useBrowserSidebar();
  const settingsScrollRef = useRef<HTMLDivElement>(null);

  const handleSelectCategory = useCallback(
    (categoryId: string, categoryName: string) => {
      // Click the selected category again to deselect it.
      if (categoryId === selectedCategoryId) {
        pendingCategoryIdRef.current = null;
        setSelectedCategoryId(null);
        setSelectedCategoryName('');
        setLoadingCategoryId(null);
        return;
      }
      const categoryIds = browseIds(categoryId);
      const hasMissingSettings = categoryIds.some((id) => !loadedCategoryIdsRef.current.has(id));

      // Searches load only matching settings; browsing loads the whole category.
      if (windowsCompatibility || searchQuery.trim() || !hasMissingSettings) {
        pendingCategoryIdRef.current = categoryId;
        setSelectedCategoryId(categoryId);
        setSelectedCategoryName(categoryName);
        setLoadingCategoryId(null);
        return;
      }

      // Data needs fetching: keep the current right-pane content and only
      // show the spinner on the clicked item in the sidebar. Commit the
      // selection swap once the fetch resolves, so the new content appears
      // in one go with no empty-state flash.
      pendingCategoryIdRef.current = categoryId;
      setLoadingCategoryId(categoryId);
      void loadSettingsForCategories(categoryIds).then((loaded) => {
        // Ignore stale loads if the user has since clicked a different category or searched.
        if (pendingCategoryIdRef.current !== categoryId) return;
        setLoadingCategoryId(null);
        // Failed download: keep the current pane (the error banner shows) so
        // clicking the category again retries instead of showing "0 settings".
        if (!loaded) {
          pendingCategoryIdRef.current = null;
          return;
        }
        setSelectedCategoryId(categoryId);
        setSelectedCategoryName(categoryName);
      });
    },
    [browseIds, loadSettingsForCategories, selectedCategoryId, windowsCompatibility, searchQuery]
  );

  const handleSearchResults = useCallback((search: SearchResults | null) => {
    if (windowsCompatibility) return;
    setSearchResults(search);
    // A category still downloading must not replace these results when it lands.
    pendingCategoryIdRef.current = null;
    setLoadingCategoryId(null);
    settingsScrollRef.current?.scrollTo({ top: 0 });
  }, [windowsCompatibility]);

  useEffect(() => {
    if (selectedCategoryId && !searchQuery.trim() && !windowsCompatibility) {
      void loadSettingsForCategories(browseIds(selectedCategoryId));
    }
  }, [selectedCategoryId, searchQuery, windowsCompatibility, browseIds, loadSettingsForCategories]);

  useEffect(() => {
    if (!picker?.custom && !windowsCompatibility && (selectedPlatforms.length > 0 || deprecatedOnly) && !filterCounts && !countsFailed) {
      loadBrowserJson<FilterCounts>('filter-counts.json')
        .then(setFilterCounts)
        .catch((err) => {
          console.error('Failed to load filter counts:', err);
          setCountsFailed(true);
        });
    }
  }, [picker?.custom, deprecatedOnly, filterCounts, selectedPlatforms.length, windowsCompatibility, countsFailed]);

  // Filter the category tree so only categories with settings matching the
  // selected platform(s) are shown.  When no platform filter is active the
  // full tree is returned unchanged.
  const filteredCategoryTree = useMemo(() => {
    if (endpointSecurity) return categoryTree;
    if (selectedPlatforms.length === 0 && !deprecatedOnly && !windowsCompatibility) return categoryTree;
    if (!filterDataLoaded) return windowsCompatibility ? [] : categoryTree;

    function filterNode(node: BrowseTreeNode): BrowseTreeNode | null {
      // Recursively filter children first
      const filteredChildren = node.children
        .map(filterNode)
        .filter((c): c is BrowseTreeNode => c !== null);

      // Count visible settings in *this* category that match the filters. The
      // prebuilt counts already exclude child settings whose CSP path is
      // identical to their parent (hidden duplicates in the UI).
      let matchingCount: number;
      if (windowsCompatibility) {
        matchingCount = countVisibleSettings((settingsByCategory[node.id] || []).filter(
          (s) =>
            (selectedPlatforms.length === 0 || matchesPlatformFilter(s.applicability?.platform, selectedPlatforms)) &&
            matchesDeprecatedFilter(s, deprecatedOnly)
        ));
      } else {
        matchingCount = countMatching(filterCounts?.[node.id], selectedPlatforms, deprecatedOnly)[0];
      }

      // Total = own matching + all descendants' matching
      const descendantCount = filteredChildren.reduce((sum, c) => sum + c.settingCount, 0);
      const totalCount = matchingCount + descendantCount;

      // Drop the node entirely when it has nothing relevant
      if (totalCount === 0 && filteredChildren.length === 0) return null;

      return {
        ...node,
        children: filteredChildren,
        settingCount: totalCount,
      };
    }

    return categoryTree
      .map(filterNode)
      .filter((c): c is BrowseTreeNode => c !== null);
  }, [categoryTree, selectedPlatforms, deprecatedOnly, settingsByCategory, filterCounts, filterDataLoaded, windowsCompatibility, endpointSecurity]);

  // Clear selected category when it's removed by a platform filter change
  if (selectedCategoryId && (selectedPlatforms.length > 0 || deprecatedOnly || windowsCompatibility) && filterDataLoaded) {
    const exists = collectCategoryIds(filteredCategoryTree, selectedCategoryId).length > 0;
    if (!exists) {
      setSelectedCategoryId(null);
      setSelectedCategoryName('');
    }
  }

  // When browsing a category: flat list of settings
  const catalogSearching = !windowsCompatibility && !!searchQuery.trim();
  const categorySettings = useMemo(() => {
    if (!windowsCompatibility && (!selectedCategoryId || catalogSearching)) return [];

    let settings: SettingDefinition[] = [];
    const categoryIds = selectedCategoryId ? collectCategoryIds(filteredCategoryTree, selectedCategoryId) : Object.keys(settingsByCategory);
    for (const catId of categoryIds) {
      const catSettings = settingsByCategory[catId];
      if (catSettings) {
        settings.push(...catSettings);
      }
    }

    // Apply platform + deprecated filters
    if (selectedPlatforms.length > 0) {
      settings = settings.filter(
        (s) => matchesPlatformFilter(s.applicability?.platform, selectedPlatforms)
      );
    }
    if (deprecatedOnly) {
      settings = settings.filter((s) => matchesDeprecatedFilter(s, deprecatedOnly));
    }
    if (endpointSecurity) settings = settings.filter((setting) => isEndpointSecuritySetting(setting, endpointRootIds));

    if (windowsCompatibility && deferredSearchQuery.trim()) {
      settings = settings.filter(compatibilityMatcher(deferredSearchQuery));
    }

    return settings;
  }, [selectedCategoryId, catalogSearching, settingsByCategory, selectedPlatforms, deprecatedOnly, filteredCategoryTree, windowsCompatibility, deferredSearchQuery, endpointSecurity, endpointRootIds]);

  // Compute the displayed settings count based on active platform filter
  const displayedSettingsCount = pickerAvailableCount ?? (
    windowsCompatibility
      ? filteredCategoryTree.reduce((count, category) => count + category.settingCount, 0)
      : selectedPlatforms.length === 0 && !deprecatedOnly
        ? totalSettings
        : !filterCounts
          ? totalSettings
          : Object.values(filterCounts).reduce(
            (count, byKey) => count + countMatching(byKey, selectedPlatforms, deprecatedOnly)[1], 0)
  );

  const filters = useMemo(() => ({
    categoryIds: selectedCategoryId ? collectCategoryIds(categoryTree, selectedCategoryId) : undefined,
    endpointRootIds: endpointSecurity ? pickerRootIds ?? [] : undefined,
    platforms: selectedPlatforms, deprecatedOnly,
  }), [categoryTree, selectedCategoryId, selectedPlatforms, deprecatedOnly, endpointSecurity, pickerRootIds]);

  const downloadExport = async (format: 'csv' | 'html') => {
    if (!categorySettings.length) return;
    const options = {
      settings: categorySettings,
      categoryMap,
      categoryLabel: [selectedCategoryName || compatibilityLabel, deferredSearchQuery.trim(), deprecatedOnly ? 'Deprecated' : ''].filter(Boolean).join(' - '),
      reportTitle: windowsCompatibility === 'enterprise-only' ? 'Enterprise-only Settings (not in Windows Pro)' : windowsCompatibility === 'windows-server' ? 'Settings available on Windows Server' : 'Settings available on Windows AVD Multi-Session',
    };
    setExportError(false);
    try {
      const { generateProExclusiveCsv, generateProExclusiveHtml } = await import('@/lib/pro-exclusive-export');
      const content = format === 'csv' ? generateProExclusiveCsv(options) : generateProExclusiveHtml(options);
      downloadTextFile(`${windowsCompatibility}-settings.${format}`, content, format);
    } catch (error) {
      console.error('Failed to export compatibility settings:', error);
      setExportError(true);
    }
  };

  // Close mobile drawer when a category is selected
  const handleSelectCategoryMobile = useCallback(
    (categoryId: string, categoryName: string) => {
      handleSelectCategory(categoryId, categoryName);
      if (!isDesktop) {
        setSidebarOpen(false);
      }
    },
    [handleSelectCategory, isDesktop, setSidebarOpen]
  );

  return (
    <div className={`flex flex-col ${picker ? 'h-full' : 'h-[calc(100dvh-56px)] md:h-[calc(100dvh-96px)]'}`}>
      {!picker && <Suspense fallback={null}><FilterUrlSync onChange={readFilters} /></Suspense>}
      {/* Top section: title + search + filters */}
      <div className="flex-none px-4 sm:px-6 py-3 md:py-4 border-b border-fluent-border bg-white dark:bg-[#1c1c1e]">
        <div className="flex items-start justify-between gap-4 mb-3">
          <div className="min-w-0 flex-1">
            {picker ? picker.heading : (
              <h1 className="text-fluent-2xl font-semibold text-fluent-text">
                Settings Catalog
              </h1>
            )}
            {!picker?.selectedSettings && <p className="text-fluent-sm text-fluent-text-secondary mt-1">
              {!picker?.custom && (compatibilityLoading || (!windowsCompatibility && (selectedPlatforms.length > 0 || deprecatedOnly) && !filterCounts && !countsFailed))
                ? <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 border-2 border-fluent-blue border-t-transparent rounded-full animate-spin" />
                    Loading settings…
                  </span>
                : compatibilityError && windowsCompatibility && !filterDataLoaded
                  ? <span className="text-fluent-error">Compatibility settings unavailable</span>
                  : <>{displayedSettingsCount.toLocaleString('en-US')} settings available</>
              }
              {lastUpdated && (
                <span> · Last updated: {new Date(lastUpdated).toLocaleDateString('en-US', { timeZone: 'UTC' })}</span>
              )}
            </p>}
          </div>
          {windowsCompatibility && filterDataLoaded && (
            <ExportMenu className="relative flex-none" ariaLabel="Export filtered settings" disabled={!categorySettings.length || deferredSearchQuery !== searchQuery} onExport={downloadExport} />
          )}
        </div>

        {exportError && windowsCompatibility && <p role="alert">Could not export settings. Please retry.</p>}
        {/* Search bar */}
        {!picker?.selectedSettings && <div>
          {picker?.custom ? picker.custom.search : (
            <SearchBar
              onSearchResults={handleSearchResults}
              onQueryChange={setSearchQuery}
              localSearch={!!windowsCompatibility}
              filters={filters}
            />
          )}
        </div>}

        {/* Platform filters */}
        {!picker && <fieldset disabled={!sidebarHydrated} className="mt-3 min-w-0">
          <PlatformFilter
            selectedPlatforms={selectedPlatforms}
            onPlatformsChange={handlePlatformsChange}
            deprecatedOnly={deprecatedOnly}
            onDeprecatedChange={setDeprecatedOnly}
            windowsServerButton={
              <button
                type="button"
                aria-pressed={windowsCompatibility === 'windows-server'}
                onClick={() => handleCompatibilityChange(
                  windowsCompatibility === 'windows-server' ? '' : 'windows-server',
                  selectedPlatforms.includes('windows10') ? selectedPlatforms : [...selectedPlatforms, 'windows10'],
                )}
                className={`platform-filter-btn ${pillClass(windowsCompatibility === 'windows-server')}`}
              >
                <ServerIcon />
                Windows Server
              </button>
            }
          />
          {selectedPlatforms.includes('windows10') && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-3 pt-3 border-t border-fluent-border">
              <label htmlFor="windows-compatibility" className="text-fluent-sm text-fluent-text-secondary font-medium">Windows compatibility:</label>
              <select
                id="windows-compatibility"
                value={windowsCompatibility}
                onChange={(event) => handleCompatibilityChange(event.target.value as WindowsCompatibility)}
                className="max-w-full min-w-0 rounded border border-fluent-border-strong bg-white dark:bg-[#2c2c2e] px-2 py-1.5 text-fluent-sm text-fluent-text focus:outline-none focus:border-fluent-blue focus:ring-1 focus:ring-fluent-blue"
              >
                <option value="">All Windows settings</option>
                <option value="enterprise-only">Enterprise-only (not in Pro)</option>
                <option value="avd-multisession">AVD multi-session</option>
                <option value="windows-server">Windows Server</option>
              </select>
            </div>
          )}
        </fieldset>}

      </div>

      {picker?.selectedSettings ? (
        <div className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]">{picker.selectedContent}</div>
      ) : <BrowserSidebar
        isDesktop={isDesktop}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpen}
        sidebarWidth={sidebarWidth}
        sidebarHydrated={sidebarHydrated}
        handleResizeStart={handleResizeStart}
        sidebarBody={
          picker?.custom ? picker.custom.sidebar : (
            <fieldset disabled={!sidebarHydrated} className="min-w-0">
              <CategoryTree
                categories={filteredCategoryTree}
                selectedCategoryId={selectedCategoryId}
                loadingCategoryId={loadingCategoryId}
                onSelectCategory={handleSelectCategoryMobile}
              />
            </fieldset>
          )
        }
      >
        {/* Settings list */}
        {picker?.custom ? picker.custom.content : <div ref={settingsScrollRef} aria-busy={searchQuery !== deferredSearchQuery} className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]">
          {countsFailed && !windowsCompatibility && (selectedPlatforms.length > 0 || deprecatedOnly) && (
            <div role="alert" className="px-4 py-3 text-fluent-sm text-fluent-error">
              Could not load category counts. <button className="underline" onClick={() => setCountsFailed(false)}>Retry</button>
            </div>
          )}
          {settingsLoadError && !windowsCompatibility && (
            <div role="alert" className="px-4 py-3 border-b border-fluent-border text-fluent-sm text-fluent-error">
              Could not load some settings. Check your connection, then select the category or search again.
            </div>
          )}
          {windowsCompatibility ? (
            compatibilityLoading ? (
              <div role="status" className="p-6 text-fluent-sm text-fluent-text-secondary">Loading compatibility settings...</div>
            ) : compatibilityError && !filterDataLoaded ? (
              <div role="alert" className="p-6 text-fluent-sm text-fluent-text-secondary">
                <p className="mb-3">Could not load compatibility settings.</p>
                <button className="fluent-btn-secondary" onClick={() => {
                  setCompatibilityError(false);
                  setRetryCompatibility((value) => value + 1);
                }}>Retry</button>
              </div>
            ) : (
              <SettingsList
                settings={categorySettings}
                categoryName={selectedCategoryName || compatibilityLabel}
                scrollContainerRef={settingsScrollRef}
                highlightQuery={deferredSearchQuery}
                categoryMap={categoryMap}
              />
            )
          ) : searchQuery.trim() && searchResults?.total ? (
            <CatalogSearchResults
              {...searchResults}
              query={searchQuery}
              maps={maps}
              loaded={loadedSettingsByCategory}
            />
          ) : searchQuery.trim() && searchResults ? (
            <div role="status" className="p-6 text-fluent-base text-fluent-text-secondary">
              No settings match “{searchQuery}”.
            </div>
          ) : searchQuery.trim() ? null : selectedCategoryId ? (
            <SettingsList
              settings={categorySettings}
              categoryName={selectedCategoryName}
              scrollContainerRef={settingsScrollRef}
              categoryMap={categoryMap}
            />
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-fluent-text-secondary">
              <svg className="w-16 h-16 mb-4 opacity-20" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 6h16M4 10h16M4 14h16M4 18h16" />
              </svg>
              <p className="text-fluent-lg font-medium mb-1">Select a category to view settings</p>
              <p className="text-fluent-base">
                Or use the search bar above to find specific settings
              </p>
            </div>
          )}
        </div>}
      </BrowserSidebar>}
    </div>
  );
}

const SEARCH_BATCH = 8;

/** One complete category per request, in the order of its highest-ranked hit.
 * The parent clears results on any query/scope change, cancelling this batch. */
function CatalogSearchResults({ results, total, query, maps, loaded }: SearchResults & {
  query: string;
  maps: ReturnType<typeof catalogMaps>;
  loaded: Record<string, SettingDefinition[]>;
}) {
  const ranked = useMemo(() => [...groupBy(results, (result) => result.categoryId)], [results]);
  const count = useMemo(() => ranked.reduce((sum, [, hits]) => sum + countSearchRoots(hits), 0), [ranked]);
  const [limit, setLimit] = useState(SEARCH_BATCH);
  const [groups, setGroups] = useState<Record<string, CategorySettingsGroup | null>>({});
  const more = useRef<HTMLButtonElement>(null);
  const visible = ranked.slice(0, limit);
  const missing = visible.filter(([id]) => !(id in groups)).map(([id]) => id).join(',');
  const ready = visible.filter(([id]) => groups[id]).length;
  const hasMore = limit < ranked.length;

  useEffect(() => {
    if (!missing) return;
    let cancelled = false;
    const ids = new Set(missing.split(','));
    for (const [id, hits] of ranked) {
      if (!ids.has(id)) continue;
      const fetchGroup = async () => {
        if (loaded[id]) return loaded[id];
        const { loadCategorySettings } = await import('@/lib/category-data');
        return (await loadCategorySettings([id], new Set()))[id];
      };
      void fetchGroup().then((definitions) => {
        if (cancelled) return;
        const byId = new Map(definitions.map((setting) => [setting.id, setting]));
        const settings = hits.map((hit) => {
          const setting = byId.get(hit.id);
          if (!setting) throw new Error(`Missing setting ${hit.id} in ${id}`);
          return setting;
        });
        const group = {
          categoryId: id, categoryName: maps.categoryMap[id] || hits[0].categoryName,
          breadcrumb: buildBreadcrumb(id, maps.categoryMap, maps.categoryParentMap),
          settings, groupedSettings: groupSettings(settings),
        };
        setGroups((prev) => ({ ...prev, [id]: group }));
      }).catch((error) => {
        if (cancelled) return;
        console.error('Failed to load search results:', error);
        setGroups((prev) => ({ ...prev, [id]: null }));
      });
    }
    return () => { cancelled = true; };
  }, [ranked, missing, loaded, maps]);

  useEffect(() => {
    if (!more.current || missing || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit(limit + SEARCH_BATCH);
    }, { root: more.current.closest('.fluent-scroll'), rootMargin: '300px' });
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [missing, limit]);

  return (
    <div>
      <div role="status" className="px-4 py-3 border-b border-fluent-border bg-white dark:bg-[#1c1c1e] sticky top-0 z-10 text-fluent-base font-semibold text-fluent-blue">
        {total > results.length
          ? `Best ${results.length} of ${total.toLocaleString()} matching settings`
          : `${count.toLocaleString()} matching ${count === 1 ? 'setting' : 'settings'}`} across {ranked.length} {ranked.length === 1 ? 'category' : 'categories'}
        {ready < ranked.length && ` · ${ready} loaded${missing ? '…' : ''}`}
      </div>
      {visible.map(([id]) => {
        const group = groups[id];
        if (group === null) return (
          <div key={id} role="alert" className="px-4 py-3 text-fluent-error">
            Could not load {maps.categoryMap[id]}. <button className="underline" onClick={() => setGroups((prev) => {
              const next = { ...prev };
              delete next[id];
              return next;
            })}>Retry</button>
          </div>
        );
        return group?.settings.length ? (
          <SettingsList key={id} {...group} isSearchResult highlightQuery={query} categoryMap={maps.categoryMap} />
        ) : null;
      })}
      {hasMore && <button ref={more} className="fluent-btn-secondary m-4" disabled={!!missing}
        onClick={() => setLimit(limit + SEARCH_BATCH)}>Load more categories</button>}
    </div>
  );
}

/** Recursively collect a category ID and all its descendant IDs */
function collectCategoryIds(tree: BrowseTreeNode[], targetId: string): string[] {
  const ids: string[] = [];

  function find(nodes: BrowseTreeNode[]): BrowseTreeNode | null {
    for (const node of nodes) {
      if (node.id === targetId) return node;
      const found = find(node.children);
      if (found) return found;
    }
    return null;
  }

  function collect(node: BrowseTreeNode) {
    ids.push(node.id);
    for (const child of node.children) {
      collect(child);
    }
  }

  const target = find(tree);
  if (target) {
    collect(target);
  }

  return ids;
}
