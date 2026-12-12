'use client';

import { groupBy } from '@/lib/group-by';
import { useState, useCallback, useMemo, useRef, useEffect, useDeferredValue, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import CategoryTree from './CategoryTree';
import SettingsList from './SettingsList';
import SearchBar from './SearchBar';
import PlatformFilter from './PlatformFilter';
import { ServerIcon } from './PlatformIcons';
import type { BrowseTreeNode, SettingDefinition, SearchIndexEntry } from '@/lib/types';
import { countVisibleSettings, groupSettings } from '@/lib/settings-grouping';
import { matchesWindowsCompatibility, type WindowsCompatibility } from '@/lib/sku-labels';
import { generateProExclusiveCsv, generateProExclusiveHtml } from '@/lib/pro-exclusive-export';
import { useIsDesktop } from '@/lib/useMediaQuery';
import { basePath } from '@/lib/basePath';
import BrowserSidebar, { useBrowserSidebar } from './BrowserSidebar';
import { loadCategorySettings } from '@/lib/category-data';
import { loadBrowserJson } from '@/lib/browser-data';
import { matchesCompatibilitySearch } from '@/lib/setting-search';
import ExportMenu, { downloadTextFile } from './ExportMenu';
import { pillClass } from '@/lib/pill';
import { isEndpointSecuritySetting } from '@/lib/community-catalog';

interface SettingsCatalogBrowserProps {
  categoryTree: BrowseTreeNode[];
  categoryMap: Record<string, string>;
  categoryParentMap: Record<string, string>;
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

/**
 * Map from UI filter value to all raw platform strings that should match it.
 * Platform values in the data can be comma-separated (e.g. "android,iOS") and
 * use variants like "androidEnterprise" / "aosp" for Android.
 */
const PLATFORM_ALIASES: Record<string, string[]> = {
  android: ['android', 'androidEnterprise', 'aosp'],
  windows10: ['windows10'],
  macOS: ['macOS'],
  iOS: ['iOS'],
  linux: ['linux'],
};

/** Check whether a setting's platform value matches any of the selected filter platforms. */
function matchesPlatformFilter(platformValue: string | undefined, selectedPlatforms: string[]): boolean {
  if (!platformValue) return false;
  // The platform field can be comma-separated (e.g. "android,iOS,macOS,windows10")
  const parts = platformValue.split(',');
  return selectedPlatforms.some((sel) => {
    const aliases = PLATFORM_ALIASES[sel] || [sel];
    return parts.some((p) => aliases.includes(p));
  });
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

/** Check whether a setting matches the deprecated filter. */
function matchesDeprecatedFilter(displayName: string | undefined, deprecatedOnly: boolean): boolean {
  if (!deprecatedOnly) return true;
  return !!displayName?.toLowerCase().includes('deprecated');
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
  categoryMap,
  categoryParentMap,
  totalSettings,
  lastUpdated,
  picker,
}: SettingsCatalogBrowserProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedCategoryName, setSelectedCategoryName] = useState<string>('');
  const [searchResults, setSearchResults] = useState<SearchIndexEntry[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(picker ? [picker.platform] : []);
  const endpointRootIds = useMemo(() => new Set(picker?.endpointRootIds), [picker?.endpointRootIds]);
  const [deprecatedOnly, setDeprecatedOnly] = useState(false);
  const [windowsCompatibility, setWindowsCompatibility] = useState<WindowsCompatibility>('');
  const [compatibilityReports, setCompatibilityReports] = useState<Record<string, SettingDefinition[]>>({});
  const [compatibilityError, setCompatibilityError] = useState(false);
  const [retryCompatibility, setRetryCompatibility] = useState(0);
  const [settingsLoadError, setSettingsLoadError] = useState(false);
  const searchParams = useSearchParams();
  const isDesktop = useIsDesktop();

  // ── Client-side settings loading ──
  // The initial page only needs the category tree. Setting details are loaded
  // from per-category shards when the user selects a category or searches;
  // global filters (platform / deprecated) only need the small per-category
  // counts in filter-counts.json to prune the tree.
  const [loadedSettingsByCategory, setSettingsByCategory] = useState<Record<string, SettingDefinition[]>>({});
  const [filterCounts, setFilterCounts] = useState<FilterCounts | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [loadingCategoryId, setLoadingCategoryId] = useState<string | null>(null);
  const loadedCategoryIdsRef = useRef<Set<string>>(new Set());
  const pendingCategoryIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (picker || !searchParams) return;
    const readFilters = () => {
      const compatibility = searchParams.get('compatibility');
      const validCompatibility = compatibility === 'enterprise-only' || compatibility === 'avd-multisession' || compatibility === 'windows-server' ? compatibility : '';
      const platforms = (searchParams.get('platform') || '').split(',').filter((platform) => Object.hasOwn(PLATFORM_ALIASES, platform));
      setWindowsCompatibility(validCompatibility);
      setCompatibilityError(false);
      setSelectedPlatforms(validCompatibility && !platforms.includes('windows10') ? [...platforms, 'windows10'] : platforms);
    };
    readFilters();
  }, [searchParams, picker]);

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
    fetch(`${basePath}/${dataFile}.json`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load compatibility settings: ${response.status}`);
        return response.json() as Promise<{ settings: SettingDefinition[] }>;
      })
      .then(({ settings }) => {
        if (!controller.signal.aborted) {
          setCompatibilityReports((previous) => ({ ...previous, [windowsCompatibility]: settings }));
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

  const mergeSettingsByCategory = useCallback((byCat: Record<string, SettingDefinition[]>) => {
    setSettingsByCategory((prev) => ({ ...prev, ...byCat }));
  }, []);

  const loadSettingsForCategories = useCallback(async (categoryIds: string[]) => {
    const missingIds = Array.from(new Set(categoryIds)).filter((categoryId) => !loadedCategoryIdsRef.current.has(categoryId));
    if (missingIds.length === 0) return true;

    setSettingsLoading(true);
    setSettingsLoadError(false);
    try {
      const byCat = await loadCategorySettings(categoryIds, loadedCategoryIdsRef.current);
      for (const categoryId of Object.keys(byCat)) {
        loadedCategoryIdsRef.current.add(categoryId);
      }
      mergeSettingsByCategory(byCat);
      return true;
    } catch (err) {
      console.error('Failed to load category settings:', err);
      setSettingsLoadError(true);
      return false;
    } finally {
      setSettingsLoading(false);
    }
  }, [mergeSettingsByCategory]);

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
      const categoryIds = collectCategoryIds(categoryTree, categoryId);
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
    [categoryTree, loadSettingsForCategories, selectedCategoryId, windowsCompatibility, searchQuery]
  );

  const handleSearchResults = useCallback((results: SearchIndexEntry[] | null) => {
    if (windowsCompatibility) return;
    setSearchResults(results);
    if (!results) return; // box cleared — back to the category view
    // A category still downloading must not replace these results when it lands.
    pendingCategoryIdRef.current = null;
    setLoadingCategoryId(null);
    void loadSettingsForCategories(results.map((result) => result.categoryId));
  }, [loadSettingsForCategories, windowsCompatibility]);

  useEffect(() => {
    if (selectedCategoryId && !searchQuery.trim() && !windowsCompatibility) {
      void loadSettingsForCategories(collectCategoryIds(categoryTree, selectedCategoryId));
    }
  }, [selectedCategoryId, searchQuery, windowsCompatibility, categoryTree, loadSettingsForCategories]);

  useEffect(() => {
    if (!picker?.custom && !windowsCompatibility && (selectedPlatforms.length > 0 || deprecatedOnly) && !filterCounts) {
      loadBrowserJson<FilterCounts>('filter-counts.json')
        .then(setFilterCounts)
        .catch((err) => {
          console.error('Failed to load filter counts:', err);
          setSettingsLoadError(true);
        });
    }
  }, [picker?.custom, deprecatedOnly, filterCounts, selectedPlatforms.length, windowsCompatibility]);

  const settingsById = useMemo(() => {
    const byId = new Map<string, SettingDefinition>();
    for (const settings of Object.values(settingsByCategory)) {
      for (const setting of settings) byId.set(setting.id, setting);
    }
    return byId;
  }, [settingsByCategory]);

  // Filter the category tree so only categories with settings matching the
  // selected platform(s) are shown.  When no platform filter is active the
  // full tree is returned unchanged.
  const filteredCategoryTree = useMemo(() => {
    if (picker?.endpointSecurity) return categoryTree;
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
            matchesDeprecatedFilter(s.displayName, deprecatedOnly)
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
  }, [categoryTree, selectedPlatforms, deprecatedOnly, settingsByCategory, filterCounts, filterDataLoaded, windowsCompatibility, picker?.endpointSecurity]);

  // Clear selected category when it's removed by a platform filter change
  if (selectedCategoryId && (selectedPlatforms.length > 0 || deprecatedOnly || windowsCompatibility) && filterDataLoaded) {
    const exists = collectCategoryIds(filteredCategoryTree, selectedCategoryId).length > 0;
    if (!exists) {
      setSelectedCategoryId(null);
      setSelectedCategoryName('');
    }
  }

  // When browsing a category: flat list of settings
  const categorySettings = useMemo(() => {
    if (!windowsCompatibility && (!selectedCategoryId || searchQuery.trim())) return [];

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
      settings = settings.filter((s) => matchesDeprecatedFilter(s.displayName, deprecatedOnly));
    }
    if (picker?.endpointSecurity) settings = settings.filter((setting) => isEndpointSecuritySetting(setting, endpointRootIds));

    if (windowsCompatibility && deferredSearchQuery.trim()) {
      const terms = deferredSearchQuery.toLowerCase().split(',').map((term) => term.trim()).filter(Boolean);
      settings = settings.filter((setting) => matchesCompatibilitySearch(setting, terms));
    }

    return settings;
  }, [selectedCategoryId, searchQuery, settingsByCategory, selectedPlatforms, deprecatedOnly, filteredCategoryTree, windowsCompatibility, deferredSearchQuery, picker?.endpointSecurity, endpointRootIds]);

  // When searching: group matched settings by their source category,
  // preserving the relevance order from the search engine so that groups
  // containing the best-matching settings appear first.
  const searchGroups = useMemo((): CategorySettingsGroup[] => {
    if (!searchResults || windowsCompatibility) return [];

    // Build a rank map: setting id → position in search results (lower = better match)
    const rankMap = new Map<string, number>();
    searchResults.forEach((r, i) => rankMap.set(r.id, i));

    // Build a map of categoryId → matched SettingDefinition[]
    const matched = searchResults.flatMap((result) => settingsById.get(result.id) ?? [])
      .filter((setting) => !picker?.endpointSecurity || isEndpointSecuritySetting(setting, endpointRootIds));
    const groupMap = groupBy(matched, (setting) => setting.categoryId);

    // Apply platform + deprecated filters
    const groups: CategorySettingsGroup[] = [];
    for (const [catId, settings] of groupMap) {
      let filtered = settings;
      if (selectedPlatforms.length > 0) {
        filtered = filtered.filter(
          (s) => matchesPlatformFilter(s.applicability?.platform, selectedPlatforms)
        );
      }
      if (deprecatedOnly) {
        filtered = filtered.filter((s) => matchesDeprecatedFilter(s.displayName, deprecatedOnly));
      }
      if (filtered.length > 0) {
        groups.push({
          categoryId: catId,
          categoryName: categoryMap[catId] || 'Unknown Category',
          breadcrumb: buildBreadcrumb(catId, categoryMap, categoryParentMap),
          settings: filtered,
          groupedSettings: groupSettings(filtered),
        });
      }
    }

    // Sort groups by the best (lowest) search rank of any setting within the group,
    // so categories containing exact name matches appear first.
    groups.sort((a, b) => {
      const aBest = rankMap.get(a.settings[0].id) ?? Infinity;
      const bBest = rankMap.get(b.settings[0].id) ?? Infinity;
      if (aBest !== bBest) return aBest - bBest;
      // Tiebreak: alphabetical by category name
      return a.categoryName.localeCompare(b.categoryName);
    });
    return groups;
  }, [searchResults, settingsById, selectedPlatforms, deprecatedOnly, categoryMap, categoryParentMap, windowsCompatibility, picker?.endpointSecurity, endpointRootIds]);

  // Total matched settings count for display — uses the same grouping logic
  // as SettingsList so the banner count matches the actual visible rows.
  const searchResultCount = useMemo(() => {
    let count = 0;
    for (const group of searchGroups) {
      count += group.groupedSettings.rootSettings.length;
    }
    return count;
  }, [searchGroups]);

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

  const isSearching = !windowsCompatibility && !!searchQuery.trim() && !!searchResults?.length;
  const searchCategoryIds = useMemo(
    () => selectedCategoryId ? collectCategoryIds(categoryTree, selectedCategoryId) : undefined,
    [categoryTree, selectedCategoryId],
  );

  const downloadExport = (format: 'csv' | 'html') => {
    if (!categorySettings.length) return;
    const options = {
      settings: categorySettings,
      categoryMap,
      categoryLabel: [selectedCategoryName || compatibilityLabel, deferredSearchQuery.trim(), deprecatedOnly ? 'Deprecated' : ''].filter(Boolean).join(' - '),
      reportTitle: windowsCompatibility === 'enterprise-only' ? 'Enterprise-only Settings (not in Windows Pro)' : windowsCompatibility === 'windows-server' ? 'Settings available on Windows Server' : 'Settings available on Windows AVD Multi-Session',
    };
    const content = format === 'csv' ? generateProExclusiveCsv(options) : generateProExclusiveHtml(options);
    downloadTextFile(`${windowsCompatibility}-settings.${format}`, content, format);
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
              {!picker?.custom && (compatibilityLoading || (!windowsCompatibility && (selectedPlatforms.length > 0 || deprecatedOnly) && !filterCounts && !settingsLoadError) || (!windowsCompatibility && settingsLoading && isSearching))
                ? <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 border-2 border-fluent-blue border-t-transparent rounded-full animate-spin" />
                    Loading settings…
                  </span>
                : compatibilityError && windowsCompatibility && !filterDataLoaded
                  ? <span className="text-fluent-error">Compatibility settings unavailable</span>
                  : <>{displayedSettingsCount.toLocaleString()} settings available</>
              }
              {lastUpdated && (
                <span> · Last updated: {new Date(lastUpdated).toLocaleDateString('en-US', { timeZone: 'UTC' })}</span>
              )}
            </p>}
          </div>
          {windowsCompatibility && filterDataLoaded && (
            <ExportMenu className="relative flex-none" ariaLabel="Export filtered settings" disabled={!categorySettings.length} onExport={downloadExport} />
          )}
        </div>

        {/* Search bar */}
        {!picker?.selectedSettings && <div>
          {picker?.custom ? picker.custom.search : (
            <SearchBar
              onSearchResults={handleSearchResults}
              onQueryChange={setSearchQuery}
              localSearch={!!windowsCompatibility}
              categoryIds={searchCategoryIds}
            />
          )}
        </div>}

        {/* Platform filters */}
        {!picker && <div className="mt-3">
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
        </div>}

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
            <CategoryTree
              categories={filteredCategoryTree}
              selectedCategoryId={selectedCategoryId}
              loadingCategoryId={loadingCategoryId}
              onSelectCategory={handleSelectCategoryMobile}
            />
          )
        }
      >
        {/* Settings list */}
        {picker?.custom ? picker.custom.content : <div ref={settingsScrollRef} aria-busy={searchQuery !== deferredSearchQuery} className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]">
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
          ) : isSearching ? (
            /* Search results: grouped by category */
            <div>
              {/* Search results header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-fluent-border bg-white dark:bg-[#1c1c1e] sticky top-0 z-10">
                <div className="text-fluent-base font-semibold text-fluent-blue">
                  {searchResultCount.toLocaleString()} matching {searchResultCount === 1 ? 'setting' : 'settings'} across {searchGroups.length} {searchGroups.length === 1 ? 'category' : 'categories'}
                </div>
              </div>

              {searchGroups.map((group) => (
                <SettingsList
                  key={group.categoryId}
                  settings={group.settings}
                  categoryName={group.categoryName}
                  breadcrumb={group.breadcrumb}
                  groupedSettings={group.groupedSettings}
                  isSearchResult
                  highlightQuery={deferredSearchQuery}
                  categoryMap={categoryMap}
                />
              ))}
            </div>
          ) : searchQuery.trim() && searchResults?.length === 0 ? (
            <div role="status" className="p-6 text-fluent-base text-fluent-text-secondary">
              No settings match “{searchQuery}”.
            </div>
          ) : selectedCategoryId ? (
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
