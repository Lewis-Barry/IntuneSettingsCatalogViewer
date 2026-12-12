'use client';

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { loadCategorySettings } from '@/lib/category-data';
import { humanise } from '@/lib/compliance-types';
import { getScopeBadgeClass, type BrowseTreeNode, type SettingDefinition } from '@/lib/types';
import { matchingWindowsUpdateTemplates, type WindowsUpdateFamily, type WindowsUpdateTemplate } from '@/lib/windows-update-catalog';
import BrowserSidebar, { useBrowserSidebar } from './BrowserSidebar';
import { BrowserHeader, BrowserSearchBar } from './BrowserParts';
import HighlightText from './HighlightText';
import { useIsDesktop } from '@/lib/useMediaQuery';
import SettingsList from './SettingsList';
import { pillClass } from '@/lib/pill';

const WINDOWS_UPDATE_CATEGORY_ID = '0e6c9053-73d6-4c56-9147-53513f6eefd8';
const WINDOWS_UPDATE_CLIENT_POLICY = 'windows-update-client-policy';

function categoryIds(nodes: BrowseTreeNode[], targetId: string): string[] {
  for (const node of nodes) {
    if (node.id === targetId) {
      const collect = (current: BrowseTreeNode): string[] => [current.id, ...current.children.flatMap(collect)];
      return collect(node);
    }
    const found = categoryIds(node.children, targetId);
    if (found.length) return found;
  }
  return [];
}

function matchesSearch(text: string, query: string): boolean {
  const terms = query.toLowerCase().split(',').map((term) => term.trim()).filter(Boolean);
  const haystack = text.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

interface WindowsUpdateSettingsBrowserProps {
  categoryTree: BrowseTreeNode[];
  categoryMap: Record<string, string>;
  lastUpdated: string | null;
}

export default function WindowsUpdateSettingsBrowser({
  categoryTree,
  categoryMap,
  lastUpdated,
}: WindowsUpdateSettingsBrowserProps) {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [family, setFamily] = useState<WindowsUpdateFamily | 'All'>('All');
  const [catalogSettings, setCatalogSettings] = useState<SettingDefinition[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selectedResource, setSelectedResource] = useState<string | null>(null);
  const settingsScrollRef = useRef<HTMLDivElement>(null);
  const isDesktop = useIsDesktop();
  const { sidebarOpen, setSidebarOpen, sidebarWidth, sidebarHydrated, handleResizeStart } = useBrowserSidebar();

  const ids = useMemo(() => categoryIds(categoryTree, WINDOWS_UPDATE_CATEGORY_ID), [categoryTree]);
  const policyFieldCount = useMemo(
    () => matchingWindowsUpdateTemplates(deferredQuery, family === 'All' ? undefined : family)
      .reduce((count, template) => count + template.fields.length, 0),
    [deferredQuery, family],
  );

  useEffect(() => {
    let cancelled = false;
    loadCategorySettings(ids.length ? ids : [WINDOWS_UPDATE_CATEGORY_ID], new Set())
      .then((byCategory) => {
        if (!cancelled) setCatalogSettings(Object.values(byCategory).flat());
      })
      .catch((error) => {
        console.error('Failed to load Windows Update catalog settings:', error);
        if (!cancelled) setLoadError(true);
      });
    return () => { cancelled = true; };
  }, [ids, retry]);

  const templates = useMemo(
    () => matchingWindowsUpdateTemplates(deferredQuery, family === 'All' ? undefined : family),
    [deferredQuery, family],
  );
  const activeTemplate = selectedResource
    ? templates.find((template) => template.resourceType === selectedResource)
    : undefined;
  const showClientPolicy = family === 'All' || family === 'WUfB';
  const activeClientPolicy = selectedResource === WINDOWS_UPDATE_CLIENT_POLICY && showClientPolicy;
  const loading = catalogSettings === null && !loadError;
  const filteredSettings = useMemo(
    () => (catalogSettings ?? []).filter((setting) => matchesSearch(
      `${setting.displayName ?? ''} ${setting.name ?? ''} ${setting.description ?? ''} ${setting.id}`,
      deferredQuery,
    )),
    [catalogSettings, deferredQuery],
  );
  const visibleTemplates = activeTemplate
    ? [activeTemplate]
    : deferredQuery.trim() ? templates : [];
  const showClientResults = showClientPolicy && (activeClientPolicy || (!activeTemplate && !!deferredQuery.trim()));
  const hasResults = visibleTemplates.length > 0 || (showClientResults && filteredSettings.length > 0);
  const hasSelection = !!activeTemplate || activeClientPolicy;

  const selectResource = (resource: string) => {
    setSelectedResource((current) => current === resource ? null : resource);
    if (!isDesktop) setSidebarOpen(false);
    settingsScrollRef.current?.scrollTo({ top: 0 });
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-56px)] md:h-[calc(100dvh-96px)]">
      <BrowserHeader
        title="Windows Update"
        intro="Browse WUfB, Autopatch, and Hotpatch policies alongside Windows Update client settings."
        stats={
          <>
            {policyFieldCount.toLocaleString()} {deferredQuery.trim() ? 'matching ' : ''}Graph policy fields
            {lastUpdated && <span> · Last updated: {new Date(lastUpdated).toLocaleDateString('en-US', { timeZone: 'UTC' })}</span>}
          </>
        }
        isLoading={false}
      >
        <BrowserSearchBar
          hint="Search policy types, properties, descriptions, or possible values"
          value={query}
          onChange={setQuery}
          pending={query !== deferredQuery}
          ariaLabel="Search Windows Update settings"
          placeholder="Search Windows Update policies and settings"
        />
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2" role="group" aria-label="Windows Update policy family">
          <span className="text-fluent-sm text-fluent-text-secondary font-medium">Policy family:</span>
          {(['All', 'WUfB', 'Autopatch', 'Hotpatch'] as Array<WindowsUpdateFamily | 'All'>).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={family === value}
              onClick={() => setFamily(value)}
              className={`platform-filter-btn ${pillClass(family === value)}`}
            >
              {value}
            </button>
          ))}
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
          <div className="fluent-scroll overflow-y-auto">
            <h3 className="px-2 py-2 text-fluent-sm font-semibold text-fluent-text-secondary uppercase tracking-wide">
              Browse by policy type
            </h3>
            <div className="space-y-0.5">
              {templates.map((template) => (
                <button
                  key={template.resourceType}
                  type="button"
                  className={`category-item ${activeTemplate?.resourceType === template.resourceType ? 'category-item-active' : ''}`}
                  style={{ paddingLeft: '8px' }}
                  role="treeitem"
                  aria-selected={activeTemplate?.resourceType === template.resourceType}
                  onClick={() => selectResource(template.resourceType)}
                >
                  <span className="category-chevron-spacer w-4 h-4 flex-shrink-0" />
                  <span className="flex-1 truncate text-fluent-base">{template.name}</span>
                  <span className="text-fluent-xs text-fluent-text-secondary ml-1 flex-shrink-0">
                    {template.fields.length.toLocaleString()}
                  </span>
                </button>
              ))}
              {showClientPolicy && (
                <button
                  type="button"
                  className={`category-item ${activeClientPolicy ? 'category-item-active' : ''}`}
                  style={{ paddingLeft: '8px' }}
                  role="treeitem"
                  aria-selected={activeClientPolicy}
                  onClick={() => selectResource(WINDOWS_UPDATE_CLIENT_POLICY)}
                >
                  <span className="category-chevron-spacer w-4 h-4 flex-shrink-0" />
                  <span className="flex-1 truncate text-fluent-base">Windows update client policy</span>
                  <span className="text-fluent-xs text-fluent-text-secondary ml-1 flex-shrink-0">
                    {loading ? '…' : loadError ? '!' : (catalogSettings?.length ?? 0).toLocaleString()}
                  </span>
                </button>
              )}
            </div>
          </div>
        }
      >
        <div
          ref={settingsScrollRef}
          aria-busy={loading || query !== deferredQuery}
          className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]"
        >
          {visibleTemplates.map((template) => (
            <WindowsUpdateTemplateRows key={template.resourceType} template={template} query={deferredQuery} />
          ))}

          {showClientResults && (
            loading ? (
              <div role="status" className="p-6 text-fluent-sm text-fluent-text-secondary">
                Loading Windows Update client policy settings…
              </div>
            ) : loadError ? (
              <div role="alert" className="px-4 py-3 border-b border-fluent-border text-fluent-sm text-fluent-error">
                Could not load Windows Update client policy settings.{' '}
                <button
                  type="button"
                  className="text-[#0078d4] hover:underline"
                  onClick={() => {
                    setLoadError(false);
                    setCatalogSettings(null);
                    setRetry((value) => value + 1);
                  }}
                >
                  Retry
                </button>
              </div>
            ) : filteredSettings.length ? (
              <SettingsList
                settings={filteredSettings}
                categoryName="Windows update client policy"
                isSearchResult={!!deferredQuery.trim() && !activeClientPolicy}
                scrollContainerRef={settingsScrollRef}
                highlightQuery={deferredQuery}
                categoryMap={categoryMap}
              />
            ) : activeClientPolicy ? (
              <div role="status" className="p-6 text-fluent-base text-fluent-text-secondary">
                {deferredQuery.trim() ? 'No Windows Update client settings match this search.' : 'No Windows Update client settings are available.'}
              </div>
            ) : null
          )}

        {!hasSelection && !deferredQuery.trim() && (
          <div className="flex flex-col items-center justify-center h-full text-fluent-text-secondary">
            <svg className="w-16 h-16 mb-4 opacity-20" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 6h16M4 10h16M4 14h16M4 18h16" />
            </svg>
            <p className="text-fluent-lg font-medium mb-1">Select a policy type to view settings</p>
            <p className="text-fluent-base">Or search above to find Windows Update fields</p>
          </div>
        )}

        {!!deferredQuery.trim() && !hasResults && !loading && !loadError && (
          <div role="status" className="p-6 text-fluent-base text-fluent-text-secondary">
            No Windows Update settings match “{deferredQuery}”.
          </div>
        )}
        </div>
      </BrowserSidebar>
    </div>
  );
}

function WindowsUpdateTemplateRows({ template, query }: { template: WindowsUpdateTemplate; query: string }) {
  return (
    <section>
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-fluent-border bg-fluent-bg-alt sticky top-0 z-10">
        <span className="text-fluent-base font-semibold text-fluent-text">{template.name}</span>
        <span className="text-fluent-sm text-fluent-text-secondary ml-1">
          ({template.fields.length} {template.fields.length === 1 ? 'setting' : 'settings'})
        </span>
      </div>
      <div role="table" aria-label={`${template.name} settings`}>
        <div className="flex items-center gap-3 px-4 py-2 border-b border-fluent-border bg-fluent-bg-alt text-fluent-sm font-semibold text-fluent-text-secondary">
          <span className="w-5" />
          <span className="flex-1">Setting name</span>
          <div className="hidden md:flex items-center gap-1.5 flex-shrink-0">
            <span className="w-[4.5rem] text-center">Scope</span>
            <span className="w-[6rem] text-center">Type</span>
            <span className="w-[3.5rem]" />
            <span className="w-5" />
          </div>
        </div>
        {template.fields.map((field) => (
          <WindowsUpdateFieldRow key={field.name} template={template} field={field} query={query} />
        ))}
      </div>
    </section>
  );
}

function WindowsUpdateFieldRow({
  template,
  field,
  query,
}: {
  template: WindowsUpdateTemplate;
  field: WindowsUpdateTemplate['fields'][number];
  query: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const detail = `${template.resourceType.replace('#microsoft.graph.', '')}.${field.name}`;

  return (
    <div>
      <div
        className={`setting-row ${expanded ? 'setting-row-expanded' : ''}`}
        onClick={() => setExpanded((value) => !value)}
        role="row"
        aria-expanded={expanded}
      >
        <button
          type="button"
          className="setting-expand-btn w-5 h-5 flex items-center justify-center flex-shrink-0 text-fluent-text-secondary hover:text-fluent-text"
          aria-label={expanded ? 'Collapse setting' : 'Expand setting'}
          aria-expanded={expanded}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
        >
          <svg
            className={`w-3.5 h-3.5 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>

        <div className="flex-1 min-w-0">
          <span className="text-fluent-base md:truncate">
            <HighlightText text={humanise(field.name)} query={query} />
          </span>
          <div className="flex md:hidden items-center gap-1.5 mt-1 flex-wrap">
            <span className={`scope-badge whitespace-nowrap ${getScopeBadgeClass('device')}`}>Device</span>
            <span className="scope-badge max-w-[12rem] truncate whitespace-nowrap bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300" title={field.type}>{field.type}</span>
            {field.readOnly && <span className="scope-badge whitespace-nowrap bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">Read only</span>}
            {field.deploymentOnly && <span className="scope-badge whitespace-nowrap bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">Set at deployment</span>}
          </div>
        </div>

        <div className="hidden md:flex items-center gap-1.5 flex-shrink-0">
          <div className="w-[4.5rem] flex justify-center">
            <span className={`scope-badge whitespace-nowrap ${getScopeBadgeClass('device')}`}>Device</span>
          </div>
          <div className="w-[6rem] min-w-0 flex justify-center overflow-hidden">
            <span className="scope-badge max-w-full truncate whitespace-nowrap bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300" title={field.type}>{field.type}</span>
          </div>
          <div className="w-[3.5rem] flex justify-center">
            {field.readOnly ? (
              <span className="scope-badge whitespace-nowrap bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">Read only</span>
            ) : field.deploymentOnly ? (
              <span className="scope-badge whitespace-nowrap bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">Target</span>
            ) : field.options ? (
              <span className="text-fluent-xs text-fluent-text-secondary" title={`${field.options.length} possible values`}>({field.options.length})</span>
            ) : null}
          </div>
          <a
            href={template.docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="info-icon flex-shrink-0"
            title="View this policy type on Microsoft Learn"
            onClick={(event) => event.stopPropagation()}
          >
            i
          </a>
        </div>
      </div>

      {expanded && (
        <div className="border-b border-fluent-border bg-fluent-bg">
          <div className="px-4 md:px-6 py-4 space-y-4">
            <div>
              <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-1">Description</h4>
              <p className="text-fluent-base text-fluent-text whitespace-pre-wrap">{field.description}</p>
            </div>
            {(field.maxItems !== undefined || field.expectedItems !== undefined || field.itemOdataType) && (
              <div>
                <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-1">Array details</h4>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fluent-sm text-fluent-text">
                  {field.maxItems !== undefined && <span>Maximum entries: {field.maxItems}</span>}
                  {field.expectedItems !== undefined && <span>Expected in Microsoft UI: {field.expectedItems}</span>}
                  {field.itemOdataType && <span>Item type: <code className="font-mono">{field.itemOdataType}</code></span>}
                </div>
              </div>
            )}
            {field.children?.length ? (
              <div>
                <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-2">
                  Fields in each approval setting ({field.children.length})
                </h4>
                <div className="border border-gray-200 dark:border-gray-700 rounded-md overflow-hidden divide-y divide-gray-200 dark:divide-gray-700">
                  {field.children.map((child) => (
                    <div key={child.name} className="grid gap-1 px-3 py-2 text-fluent-sm bg-gray-50/50 dark:bg-gray-800/50 sm:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)] sm:gap-4">
                      <div className="min-w-0">
                        <div className="font-medium text-fluent-text">{child.label ?? humanise(child.name)}</div>
                        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <code className="break-all text-fluent-xs text-fluent-text-secondary">{child.name}</code>
                          <span className="scope-badge max-w-full truncate bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-300 border border-blue-100 dark:border-blue-900" title={child.type}>{child.type}</span>
                        </div>
                      </div>
                      <div className="leading-5 text-fluent-text-secondary">
                        <p>{child.description}</p>
                        {child.options?.length ? <p className="mt-0.5 text-fluent-xs">Values: {child.options.join(', ')}</p> : null}
                        {child.minimum !== undefined || child.maximum !== undefined ? (
                          <p className="mt-0.5 text-fluent-xs">Range: {child.minimum ?? 'No minimum'} – {child.maximum ?? 'No maximum'}</p>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {field.options?.length ? (
              <div>
                <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-2">
                  Possible values ({field.options.length})
                </h4>
                <div className="border border-gray-200 dark:border-gray-700 rounded-md overflow-hidden divide-y divide-gray-200 dark:divide-gray-700">
                  {field.options.map((option) => (
                    <div key={option} className="px-3 py-2 text-fluent-sm bg-gray-50/50 dark:bg-gray-800/50">
                      <code className="font-mono text-fluent-text">{option}</code>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {field.minimum !== undefined || field.maximum !== undefined ? (
              <div>
                <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-1">Range</h4>
                <p className="text-fluent-base text-fluent-text">
                  {field.minimum ?? 'No minimum'} – {field.maximum ?? 'No maximum'}
                </p>
              </div>
            ) : null}
            <div>
              <h4 className="text-fluent-sm font-semibold text-fluent-text-secondary mb-1.5">Graph property</h4>
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-fluent-sm text-fluent-text bg-fluent-bg-alt border border-fluent-border rounded px-2 py-1">{detail}</code>
                {field.readOnly && <span className="scope-badge bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">Read only</span>}
                {field.deploymentOnly && <span className="scope-badge bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">Set at deployment</span>}
              </div>
            </div>
            {field.docsUrl && (
              <a href={field.docsUrl} target="_blank" rel="noopener noreferrer" className="text-fluent-sm text-[#0078d4] hover:underline">
                Microsoft Graph approval setting documentation
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
