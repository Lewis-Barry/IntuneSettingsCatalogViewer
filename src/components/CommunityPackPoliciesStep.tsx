'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  COMMUNITY_PLATFORMS,
  COMMUNITY_PLATFORM_IDS,
  LIMITS,
  countInstances,
  createInstance,
  createInstanceWithRequiredChild,
  deploymentKind,
  instanceChildren,
  isCompatible,
  isRedirect,
  policyKind,
  policyTechnologies,
  referencedIds,
  validatePolicy,
  type CommunityPlatform,
} from '@/lib/community-pack';
import { ensureDefinitions, getDefinition, isEndpointSecuritySetting, loadEditorCatalog, settingName, type EditorCatalog } from '@/lib/community-catalog';
import { humanise } from '@/lib/compliance-types';
import { newPolicy, type Draft, type DraftPolicy } from '@/lib/community-draft';
import { buildChildren } from '@/lib/custom-baseline-settings';
import type { BrowseProps } from '@/lib/data';
import type { SettingInstance } from '@/lib/export-schemas';
import { groupBy } from '@/lib/group-by';
import { pillClass } from '@/lib/pill';
import { getScopeBadgeClass, type BrowseTreeNode, type SettingDefinition } from '@/lib/types';
import { createWufbPolicyGraph, getWindowsUpdateTemplate } from '@/lib/windows-update-catalog';
import { isWufbPolicyType, WUFB_POLICY_TYPE } from '@/lib/windows-update-policy';
import { inputClass, primaryButton, secondaryButton, type DraftUpdate } from './CommunityPackDetailsStep';
import { BrowserSearchBar } from './BrowserParts';
import HighlightText from './HighlightText';
import CommunitySettingEditor from './CommunitySettingEditor';
import { PLATFORM_ICONS } from './PlatformIcons';
import PolicySettingTree from './PolicySettingTree';
import { SettingPickerContext } from './SettingPickerContext';
import SettingsCatalogBrowser from './SettingsCatalogBrowser';

const smallPrimary = 'inline-flex min-h-8 items-center justify-center rounded-md bg-[#0078d4] px-3 text-xs font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50';
const smallSecondary = 'inline-flex min-h-8 items-center justify-center rounded-md border border-fluent-border px-3 text-xs font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:cursor-not-allowed disabled:opacity-50';
const smallEdit = 'inline-flex min-h-8 items-center justify-center rounded-md bg-amber-500 px-3 text-xs font-semibold text-black hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue';
const choiceButtonClass = (selected: boolean) => `block w-full rounded-md border px-4 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue ${selected ? 'border-fluent-blue bg-[#0078d4]/15 font-semibold text-fluent-text' : 'border-fluent-border-strong text-fluent-text hover:border-fluent-blue hover:bg-fluent-bg-alt'}`;
const chevron = <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>;
// The catalog browser's platform filter names Android Enterprise "android"; the others match.
const BROWSER_PLATFORM: Record<CommunityPlatform, string> = { windows10: 'windows10', macOS: 'macOS', iOS: 'iOS', androidEnterprise: 'android', aosp: 'aosp', linux: 'linux', tvOS: 'tvOS', visionOS: 'visionOS' };

export type PolicyScreen =
  | { kind: 'list' }
  | { kind: 'basics'; index: number; policy: DraftPolicy }
  | { kind: 'settings'; index: number };

function instanceSettingIds(instance: DraftPolicy['settings'][number]['settingInstance'], ids = new Set<string>()): Set<string> {
  ids.add(instance.settingDefinitionId);
  for (const child of instanceChildren(instance)) instanceSettingIds(child, ids);
  return ids;
}

function findInstance(instance: SettingInstance, id: string): SettingInstance | undefined {
  if (instance.settingDefinitionId === id) return instance;
  for (const child of instanceChildren(instance)) {
    const found = findInstance(child, id);
    if (found) return found;
  }
}

function endpointSecurityBrowse(browse: BrowseProps, catalog: EditorCatalog | null, platform: CommunityPlatform) {
  if (!catalog) return browse;
  const counts = new Map<string, number>();
  const endpointRootIds = new Set(catalog.endpointRootIds);
  for (const [id, , category, platforms, technologies] of catalog.roots) {
    if (platforms.split(',').includes(platform) && isEndpointSecuritySetting({ id, applicability: { technologies } }, endpointRootIds)) {
      const name = catalog.categories[category];
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const categoryPath = (id: string) => {
    const names: string[] = [];
    const seen = new Set<string>();
    let current = id;
    while (current && current !== '00000000-0000-0000-0000-000000000000' && !seen.has(current)) {
      seen.add(current);
      if (browse.categoryMap[current]) names.unshift(browse.categoryMap[current]);
      current = browse.categoryParentMap[current];
    }
    return names.join(' › ');
  };
  const visit = (nodes: BrowseTreeNode[]): BrowseTreeNode[] => nodes.flatMap((node) => {
    const children = visit(node.children);
    const ownCount = counts.get(categoryPath(node.id)) ?? 0;
    const settingCount = ownCount + children.reduce((sum, child) => sum + child.settingCount, 0);
    return settingCount ? [{ ...node, settingCount, children }] : [];
  });
  return {
    ...browse,
    categoryTree: visit(browse.categoryTree),
    totalSettings: [...counts.values()].reduce((sum, count) => sum + count, 0),
  };
}

function policySettingCount(policy: DraftPolicy) {
  return policy.settings.reduce((sum, { settingInstance }) => sum + countInstances(settingInstance), 0);
}

function wufbPolicySettingCount(policy: DraftPolicy) {
  const graphPolicy = policy.windowsUpdatePolicy?.graphPolicy;
  return getWindowsUpdateTemplate(WUFB_POLICY_TYPE)?.fields.filter((field) => !field.readOnly && graphPolicy?.[field.name] != null).length ?? 0;
}

function policyMeta(policy: DraftPolicy) {
  if (policy.windowsUpdatePolicy) {
    if (!isWufbPolicyType(policy.windowsUpdatePolicy.resourceType)) return 'Legacy Windows Update policy';
    const count = wufbPolicySettingCount(policy);
    return `Windows Update for Business · ${count} ${count === 1 ? 'setting' : 'settings'}`;
  }
  const count = policySettingCount(policy);
  const template = policy.templateReference?.templateDisplayName;
  return `${template ? `${template} template · ` : ''}${count} ${count === 1 ? 'setting' : 'settings'}`;
}

function formatWufbValue(fieldName: string, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return humanise(value);
  if (fieldName === 'installationSchedule' && value && typeof value === 'object') {
    const schedule = value as Record<string, unknown>;
    const day = typeof schedule.scheduledInstallDay === 'string' ? humanise(schedule.scheduledInstallDay) : '';
    const time = typeof schedule.scheduledInstallTime === 'string' ? schedule.scheduledInstallTime.slice(0, 5) : '';
    return [day, time].filter(Boolean).join(' · ');
  }
  return String(value);
}

function WufbPolicySummary({ policy }: { policy: DraftPolicy }) {
  const template = getWindowsUpdateTemplate(WUFB_POLICY_TYPE);
  const graphPolicy = policy.windowsUpdatePolicy?.graphPolicy ?? {};
  const fields = template?.fields.filter((field) => !field.readOnly && graphPolicy[field.name] != null) ?? [];
  return fields.length ? (
    <dl className="mt-3 divide-y divide-fluent-border rounded-md border border-fluent-border">
      {fields.map((field) => (
        <div key={field.name} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)] sm:gap-4">
          <dt className="font-medium text-fluent-text">{humanise(field.name)}</dt>
          <dd className="text-fluent-text-secondary">{formatWufbValue(field.name, graphPolicy[field.name])}</dd>
        </div>
      ))}
    </dl>
  ) : <p className="mt-3 text-sm text-fluent-text-secondary">No client settings configured.</p>;
}

function WufbPolicyBuilder({ initial, browse, navigation, onBack, onChange, onDone }: {
  initial: DraftPolicy;
  browse: BrowseProps;
  navigation: ReactNode;
  onBack: () => void;
  onChange: (policy: DraftPolicy) => void;
  onDone: () => void;
}) {
  const template = getWindowsUpdateTemplate(WUFB_POLICY_TYPE);
  const fields = useMemo(() => template?.fields.filter((field) => !field.readOnly) ?? [], [template]);
  const initialGraphPolicy = initial.windowsUpdatePolicy?.graphPolicy ?? {};
  const [settings, setSettings] = useState<Record<string, unknown>>(() => Object.fromEntries(
    fields.flatMap((field) => {
      const value = initialGraphPolicy[field.name];
      return value === null || value === undefined ? [] : [[field.name, value]];
    }),
  ));
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const visibleFields = useMemo(() => {
    const terms = deferredQuery.toLowerCase().split(/[,\s]+/).filter(Boolean);
    return fields.filter((field) => {
      const property = `${template?.resourceType.replace('#microsoft.graph.', '') ?? ''}.${field.name}`;
      const searchable = `${humanise(field.name)} ${field.name} ${field.type} ${field.description} ${property} ${field.options?.join(' ') ?? ''}`.toLowerCase();
      return terms.every((term) => searchable.includes(term));
    });
  }, [fields, deferredQuery, template?.resourceType]);
  const configuredCount = fields.filter((field) => settings[field.name] != null).length;
  const saveDraft = (values: Record<string, unknown>) => onChange({
    key: initial.key,
    name: initial.name,
    description: initial.description,
    platforms: 'windows10',
    technologies: 'mdm',
    settings: [],
    windowsUpdatePolicy: { resourceType: WUFB_POLICY_TYPE, graphPolicy: createWufbPolicyGraph(initial.name, initial.description, values) },
  });
  const isValid = (key: string, value: unknown) => {
    try { createWufbPolicyGraph(initial.name, initial.description, { [key]: value }); return true; } catch { return false; }
  };
  const setSetting = (key: string, value: unknown) => {
    const next = { ...settings, [key]: value };
    setSettings(next);
    // Only valid values: a saved draft with an invalid one cannot be opened again.
    saveDraft(Object.fromEntries(Object.entries(next).filter(([name, item]) => isValid(name, item))));
  };

  const save = () => {
    try {
      saveDraft(settings);
      onDone();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const heading = (
    <>
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-fluent-2xl font-semibold text-fluent-text break-words">{initial.name}</h1>
          <p className="text-fluent-sm text-fluent-text-secondary mt-1">
            {COMMUNITY_PLATFORMS.windows10.label} · {configuredCount} selected
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={secondaryButton} onClick={onBack}>Back: Basics</button>
          <button type="button" className={primaryButton} onClick={save}>Done</button>
        </div>
      </div>
      {navigation}
    </>
  );
  const customPicker = {
    search: (
      <>
        <BrowserSearchBar
          hint="Search by setting name, description, possible values, or Graph property"
          value={query}
          onChange={setQuery}
          pending={query !== deferredQuery}
          ariaLabel="Search settings"
          placeholder="Search for a setting"
        />
        {error && <p role="alert" className="mt-2 text-sm text-fluent-error">{error}</p>}
      </>
    ),
    sidebar: (
      <div className="fluent-scroll overflow-y-auto">
        <h3 className="px-2 py-2 text-fluent-sm font-semibold text-fluent-text-secondary uppercase tracking-wide">
          Browse by category
        </h3>
        <button
          type="button"
          className="category-item category-item-active"
          style={{ paddingLeft: '8px' }}
          role="treeitem"
          aria-selected="true"
        >
          <span className="category-chevron-spacer w-4 h-4 flex-shrink-0" />
          <span className="flex-1 truncate text-fluent-base">Windows Update for Business</span>
          <span className="text-fluent-xs text-fluent-text-secondary ml-1 flex-shrink-0">{fields.length}</span>
        </button>
      </div>
    ),
    content: (
      <div aria-busy={query !== deferredQuery} className="flex-1 overflow-y-auto fluent-scroll bg-white dark:bg-[#1c1c1e]">
        {visibleFields.length ? (
          <section>
            <div className="flex items-center gap-2 px-4 py-2.5 border-b border-fluent-border bg-fluent-bg-alt sticky top-0 z-10">
              <span className="text-fluent-base font-semibold text-fluent-text">{template?.name}</span>
              <span className="text-fluent-sm text-fluent-text-secondary ml-1">
                ({visibleFields.length} {visibleFields.length === 1 ? 'setting' : 'settings'})
              </span>
            </div>
            <div role="table" aria-label="Windows Update for Business settings">
              <div className="flex items-center gap-3 px-4 py-2 border-b border-fluent-border bg-fluent-bg-alt text-fluent-sm font-semibold text-fluent-text-secondary">
                <span className="w-5" />
                <span className="flex-1">Setting name</span>
                <div className="hidden md:flex items-center gap-1.5 flex-shrink-0">
                  <span className="w-[4.5rem] text-center">Scope</span>
                  <span className="w-[6rem] text-center">Type</span>
                  <span className="w-[3.5rem] text-center">Status</span>
                  <span className="w-5" />
                </div>
              </div>
              {visibleFields.map((field) => (
                <WufbSettingRow
                  key={field.name}
                  field={field}
                  resourceType={template?.resourceType ?? WUFB_POLICY_TYPE}
                  query={deferredQuery}
                  value={settings[field.name]}
                  onChange={(value) => setSetting(field.name, value)}
                />
              ))}
            </div>
          </section>
        ) : (
          <div role="status" className="p-6 text-fluent-base text-fluent-text-secondary">
            No Windows Update settings match this search.
          </div>
        )}
      </div>
    ),
  };

  return (
    <div className="flex h-[calc(100dvh-120px)] min-h-[480px] flex-col">
      <SettingsCatalogBrowser
        {...browse}
        lastUpdated={null}
        picker={{
          platform: 'windows10',
          heading,
          availableCount: fields.length,
          custom: customPicker,
        }}
      />
    </div>
  );
}

function WufbSettingRow({ field, resourceType, query, value, onChange }: {
  field: NonNullable<ReturnType<typeof getWindowsUpdateTemplate>>['fields'][number];
  resourceType: string;
  query: string;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const configured = value !== undefined && value !== null;
  const property = `${resourceType.replace('#microsoft.graph.', '')}.${field.name}`;
  const schedule = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const dayField = field.children?.find((child) => child.name === 'scheduledInstallDay');
  const timeField = field.children?.find((child) => child.name === 'scheduledInstallTime');

  return (
    <div>
      <div
        className={`setting-row ${expanded ? 'setting-row-expanded' : ''}`}
        onClick={() => setExpanded((current) => !current)}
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
            setExpanded((current) => !current);
          }}
        >
          <svg className={`w-3.5 h-3.5 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
        <div className="flex-1 min-w-0">
          <span className="text-fluent-base md:truncate"><HighlightText text={humanise(field.name)} query={query} /></span>
          <div className="flex md:hidden items-center gap-1.5 mt-1 flex-wrap">
            <span className={`scope-badge whitespace-nowrap ${getScopeBadgeClass('device')}`}>Device</span>
            <span className="scope-badge max-w-[12rem] truncate whitespace-nowrap bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">{field.type}</span>
            <span className={`scope-badge whitespace-nowrap ${configured ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>
              {configured ? 'Configured' : 'Not configured'}
            </span>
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
            <span className={`scope-badge whitespace-nowrap ${configured ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>
              {configured ? 'Set' : '—'}
            </span>
          </div>
          <a
            href={getWindowsUpdateTemplate(resourceType)?.docsUrl}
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
          <div className="space-y-4 p-4 sm:px-6">
            {field.options?.length ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold text-fluent-text-secondary">Possible values ({field.options.length})</h3>
                <div role="group" aria-label={`Options for ${humanise(field.name)}`} className="space-y-2">
                  <button type="button" aria-pressed={!configured} className={choiceButtonClass(!configured)} onClick={() => onChange(undefined)}>
                    Not configured
                  </button>
                  {field.options.map((option) => {
                    const optionValue = field.type === 'Int32' ? Number(option) : option;
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={Object.is(value, optionValue)}
                        className={choiceButtonClass(Object.is(value, optionValue))}
                        onClick={() => onChange(optionValue)}
                      >
                        {humanise(option)}
                        {humanise(option) !== option && <code className="ml-2 text-xs font-normal text-fluent-text-secondary">{option}</code>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {field.type === 'Boolean' ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold text-fluent-text-secondary">Configured value</h3>
                <div role="group" aria-label={`Options for ${humanise(field.name)}`} className="space-y-2">
                  <button type="button" aria-pressed={!configured} className={choiceButtonClass(!configured)} onClick={() => onChange(undefined)}>
                    Not configured
                  </button>
                  <button type="button" aria-pressed={value === true} className={choiceButtonClass(value === true)} onClick={() => onChange(true)}>Yes</button>
                  <button type="button" aria-pressed={value === false} className={choiceButtonClass(value === false)} onClick={() => onChange(false)}>No</button>
                </div>
              </div>
            ) : null}
            {field.name === 'installationSchedule' ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold text-fluent-text-secondary">Configured value</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <select
                    aria-label="Installation schedule"
                    className={inputClass}
                    value={schedule ? 'configured' : ''}
                    onChange={(event) => onChange(event.target.value ? {
                      '@odata.type': field.itemOdataType,
                      scheduledInstallDay: dayField?.options?.[1] ?? 'everyday',
                      scheduledInstallTime: '03:00:00.0000000',
                    } : undefined)}
                  >
                    <option value="">Not configured</option>
                    <option value="configured">Set schedule</option>
                  </select>
                  {schedule && (
                    <>
                      <select
                        aria-label={dayField?.label ?? 'Scheduled install day'}
                        className={inputClass}
                        value={typeof schedule.scheduledInstallDay === 'string' ? schedule.scheduledInstallDay : dayField?.options?.[1] ?? 'everyday'}
                        onChange={(event) => onChange({ ...schedule, scheduledInstallDay: event.target.value })}
                      >
                        {(dayField?.options ?? []).map((option) => <option key={option} value={option}>{humanise(option)}</option>)}
                      </select>
                      <input
                        aria-label={timeField?.label ?? 'Scheduled install time'}
                        className={inputClass}
                        type="time"
                        value={typeof schedule.scheduledInstallTime === 'string' ? schedule.scheduledInstallTime.slice(0, 5) : '03:00'}
                        onChange={(event) => onChange({ ...schedule, scheduledInstallTime: `${event.target.value}:00.0000000` })}
                      />
                    </>
                  )}
                </div>
              </div>
            ) : null}
            {!field.options?.length && field.type !== 'Boolean' && field.name !== 'installationSchedule' ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold text-fluent-text-secondary">Configured value</h3>
                <input
                  aria-label={humanise(field.name)}
                  className={`${inputClass} dark:[color-scheme:dark]`}
                  type="number"
                  step={1}
                  min={field.minimum}
                  max={field.maximum}
                  value={value === undefined ? '' : String(value)}
                  onChange={(event) => onChange(event.target.value === '' ? undefined : Number(event.target.value))}
                />
              </div>
            ) : null}
            {field.description && (
              <div>
                <h3 className="text-xs font-semibold text-fluent-text-secondary">Description</h3>
                <p className="mt-1 whitespace-pre-line text-sm leading-6 text-fluent-text">{field.description}</p>
              </div>
            )}
            {field.children?.length ? (
              <div>
                <h3 className="text-xs font-semibold text-fluent-text-secondary">Schedule fields</h3>
                <div className="mt-1 space-y-2 text-sm text-fluent-text">
                  {field.children.map((child) => (
                    <p key={child.name}>
                      <span className="font-medium">{child.label ?? humanise(child.name)}</span>
                      <code className="ml-2 text-xs text-fluent-text-secondary">{child.name}</code>
                      {child.description && <span className="ml-2 text-fluent-text-secondary">{child.description}</span>}
                      {child.options?.length ? <span className="ml-2 text-xs text-fluent-text-secondary">Possible values: {child.options.map(humanise).join(', ')}</span> : null}
                    </p>
                  ))}
                </div>
              </div>
            ) : null}
            {field.minimum !== undefined || field.maximum !== undefined ? (
              <div className="text-xs text-fluent-text-secondary">
                Range: {field.minimum ?? 'No minimum'} – {field.maximum ?? 'No maximum'}
              </div>
            ) : null}
            <div className="text-xs text-fluent-text-secondary">
              Graph property: <code className="font-mono text-fluent-text">{property}</code>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The read-only name/value summary the pack page shows, built from the loaded definitions. */
function settingSummary(instance: DraftPolicy['settings'][number]['settingInstance']) {
  const baselines = new Map<string, SettingDefinition>();
  for (const id of referencedIds(instance, getDefinition)) {
    const definition = getDefinition(id);
    if (definition) baselines.set(id, definition);
  }
  return buildChildren({ baselines, settings: new Map() }, [instance]).children![0];
}

export default function CommunityPackPoliciesStep({ draft, update, browse, screen, setScreen }: {
  draft: Draft; update: DraftUpdate; browse: BrowseProps;
  screen: PolicyScreen; setScreen: (screen: PolicyScreen) => void;
}) {
  const setPolicy = (index: number) => (change: (policy: DraftPolicy) => DraftPolicy) =>
    update((current) => ({ ...current, policies: current.policies.map((item, position) => {
      if (position !== index) return item;
      const next = change(item);
      return { ...next, technologies: policyTechnologies(next.platforms, next.settings, getDefinition) };
    }) }));

  if (screen.kind === 'basics') {
    const isNew = screen.index >= draft.policies.length;
    return (
      <PolicyBasics
        initial={screen.policy}
        isNew={isNew}
        onCancel={() => setScreen({ kind: 'list' })}
        onNext={(policy) => {
          update((current) => ({ ...current, policies: isNew ? [...current.policies, policy] : current.policies.map((item, position) => (position === screen.index ? policy : item)) }));
          setScreen({ kind: 'settings', index: isNew ? draft.policies.length : screen.index });
        }}
      />
    );
  }
  if (screen.kind === 'settings' && draft.policies[screen.index]) {
    return (
      <PolicySettings
        policy={draft.policies[screen.index]}
        setPolicy={setPolicy(screen.index)}
        browse={browse}
        onBack={() => setScreen({ kind: 'basics', index: screen.index, policy: draft.policies[screen.index] })}
        onDone={() => setScreen({ kind: 'list' })}
      />
    );
  }

  const groupedPolicies = groupBy(draft.policies.map((policy, index) => ({ policy, index })), ({ policy }) => policy.platforms);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-fluent-text">Policy Configurations in {draft.manifest.title.trim() || 'Untitled pack'}</h2>
          <p className="mt-0.5 text-sm text-fluent-text-secondary">Expand a policy to review its selected settings and configured values.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={draft.policies.length >= LIMITS.policies}
            onClick={() => setScreen({ kind: 'basics', index: draft.policies.length, policy: newPolicy(draft.policies.at(-1)?.platforms, '') })}
          >
            + New policy
          </button>
        </div>
      </div>
      {draft.policies.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-fluent-border px-4 py-8 text-center text-sm text-fluent-text-secondary">No policies yet. Create one to start adding settings.</p>
      ) : (
        <div className="mt-3 space-y-4">
          {[...groupedPolicies].map(([platform, policies]) => {
            const Icon = PLATFORM_ICONS[platform === 'aosp' ? 'android' : BROWSER_PLATFORM[platform]];
            return (
              <section key={platform} aria-labelledby={`policy-platform-${platform}`}>
                <h3 id={`policy-platform-${platform}`} className="mb-2">
                  <span className={pillClass(false)}>
                    {Icon && <Icon className="h-4 w-4" />}
                    {COMMUNITY_PLATFORMS[platform].label}
                  </span>
                </h3>
                <div className="overflow-hidden rounded-lg border border-fluent-border-strong">
                  {[...policies].sort(({ policy: a }, { policy: b }) => (a.name || 'Untitled policy').localeCompare(b.name || 'Untitled policy', undefined, { sensitivity: 'base' })).map(({ policy, index }) => (
                    <details key={policy.key} className="group border-b border-fluent-border-strong last:border-b-0">
                      <summary className="flex min-h-11 cursor-pointer list-none items-start gap-3 bg-fluent-bg-alt px-4 py-2.5 text-fluent-text hover:bg-fluent-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue [&::-webkit-details-marker]:hidden">
                        {chevron}
                        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <span className="min-w-0 text-sm font-semibold break-words">{policy.name || 'Untitled policy'}</span>
                          <span className="text-xs text-fluent-text-secondary sm:ml-auto">{policyMeta(policy)}</span>
                        </span>
                      </summary>
                      <div className="border-t border-fluent-border-strong bg-fluent-bg px-4 pb-3">
                        <div className="flex flex-wrap items-start justify-between gap-3 pt-3">
                          <p className="min-w-0 flex-1 whitespace-pre-line text-sm text-fluent-text-secondary">{policy.description || 'No description.'}</p>
                          <div className="flex gap-2">
                            {(!policy.windowsUpdatePolicy || isWufbPolicyType(policy.windowsUpdatePolicy.resourceType)) && <button
                              type="button"
                              className={smallSecondary}
                              onClick={() => setScreen(policy.windowsUpdatePolicy
                                ? { kind: 'settings', index }
                                : { kind: 'basics', index, policy })}
                            >
                              Edit policy
                            </button>}
                            <button
                              type="button"
                              className={smallSecondary}
                              onClick={() => {
                                if (window.confirm(`Delete the policy "${policy.name || 'Untitled policy'}" and its settings?`)) update((current) => ({ ...current, policies: current.policies.filter((item) => item.key !== policy.key) }));
                              }}
                            >
                              Delete policy
                            </button>
                          </div>
                        </div>
                        {policy.windowsUpdatePolicy && isWufbPolicyType(policy.windowsUpdatePolicy.resourceType) ? (
                          <WufbPolicySummary policy={policy} />
                        ) : policy.windowsUpdatePolicy ? (
                          <p className="mt-3 rounded-md border border-fluent-border px-3 py-2 text-sm text-fluent-text-secondary">
                            This saved Windows Update policy type cannot be authored here. Create a WUfB policy or a standard Settings Catalog policy, then remove this one.
                          </p>
                        ) : policy.settings.length === 0 ? (
                          <p className="mt-3 text-sm text-fluent-text-secondary">No settings yet.</p>
                        ) : (
                          <>
                            <div className="mt-2 hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 border-b border-fluent-border-strong py-2 text-xs font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue sm:grid">
                              <span>Setting</span><span>Configured value</span>
                            </div>
                            <ul className="divide-y divide-fluent-border">
                              {policy.settings.map(({ settingInstance }) => {
                                const summary = settingSummary(settingInstance);
                                return (
                                  <li key={settingInstance.settingDefinitionId}>
                                    <PolicySettingTree settings={[summary]} />
                                  </li>
                                );
                              })}
                            </ul>
                          </>
                        )}
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PolicyBasics({ initial, isNew, onCancel, onNext }: { initial: DraftPolicy; isNew: boolean; onCancel: () => void; onNext: (policy: DraftPolicy) => void }) {
  const [policy, setPolicy] = useState(initial);
  const isWufbPolicy = isWufbPolicyType(initial.windowsUpdatePolicy?.resourceType ?? '');
  return (
    <form
      className="max-w-2xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onNext({ ...policy, name: policy.name.trim(), technologies: policyTechnologies(policy.platforms, policy.settings, getDefinition) });
      }}
    >
      <div>
        <h2 className="text-lg font-semibold text-fluent-text">{isNew ? 'New policy' : 'Edit policy'}: basics</h2>
        <p className="mt-0.5 text-sm text-fluent-text-secondary">Name the policy and choose what it targets. Settings come next.</p>
      </div>
      <div>
        <label htmlFor="policy-name" className="block text-sm font-semibold text-fluent-text">Name</label>
        <input id="policy-name" required autoFocus className={`${inputClass} mt-1.5`} value={policy.name} maxLength={LIMITS.policyName} onChange={(event) => setPolicy({ ...policy, name: event.target.value })} />
      </div>
      <div>
        <label htmlFor="policy-description" className="block text-sm font-semibold text-fluent-text">Description <span className="font-normal text-fluent-text-secondary">(optional)</span></label>
        <textarea id="policy-description" rows={3} className={`${inputClass} mt-1.5`} value={policy.description} maxLength={LIMITS.policyDescription} onChange={(event) => setPolicy({ ...policy, description: event.target.value })} />
      </div>
      <div>
        <label htmlFor="policy-platform" className="block text-sm font-semibold text-fluent-text">Platform</label>
        <select
          id="policy-platform"
          className={`${inputClass} mt-1.5`}
          value={policy.platforms}
          disabled={isWufbPolicy}
          onChange={(event) => {
            const platforms = event.target.value as CommunityPlatform;
            if (policy.settings.length && !window.confirm('Settings that do not exist for the new platform will be flagged on the Review step. Continue?')) return;
            setPolicy({ ...policy, platforms });
          }}
        >
          {COMMUNITY_PLATFORM_IDS.map((id) => <option key={id} value={id}>{COMMUNITY_PLATFORMS[id].label}</option>)}
        </select>
        {isWufbPolicy && <p className="mt-1 text-xs text-fluent-text-secondary">Native Windows Update for Business policies target Windows devices.</p>}
      </div>
      <div className="flex justify-between gap-3 pt-2">
        <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>
        <button type="submit" className={primaryButton} disabled={!policy.name.trim()}>Next: Configuration settings</button>
      </div>
    </form>
  );
}

function PolicySettings({ policy, setPolicy, browse, onBack, onDone }: {
  policy: DraftPolicy;
  setPolicy: (change: (policy: DraftPolicy) => DraftPolicy) => void;
  browse: BrowseProps;
  onBack: () => void;
  onDone: () => void;
}) {
  const [catalog, setCatalog] = useState<EditorCatalog | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [candidates, setCandidates] = useState<Record<string, SettingInstance>>({});
  const [error, setError] = useState('');
  const isWufbPolicy = isWufbPolicyType(policy.windowsUpdatePolicy?.resourceType ?? '');
  const showEndpointSecurity = policy.platforms === 'windows10' || policy.platforms === 'macOS';
  const showWindowsUpdate = policy.platforms === 'windows10' || isWufbPolicy;
  const canUseWindowsUpdate = isWufbPolicy || (
    policy.platforms === 'windows10' && !policy.settings.length && !policy.templateReference && !policy.windowsUpdatePolicy
  );
  const [sourceTab, setSourceTab] = useState<'endpointSecurity' | 'settingsCatalog' | 'windowsUpdate' | 'selectedSettings'>(
    isWufbPolicy ? 'windowsUpdate' : showEndpointSecurity ? 'endpointSecurity' : 'settingsCatalog'
  );
  const windowsUpdateMode = isWufbPolicy || sourceTab === 'windowsUpdate';
  const roots = useMemo(() => new Set(catalog?.roots.map(([id]) => id)), [catalog]);
  const present = useMemo(() => policy.settings.reduce((ids, { settingInstance }) => instanceSettingIds(settingInstance, ids), new Set<string>()), [policy.settings]);
  const endpointBrowse = useMemo(() => endpointSecurityBrowse(browse, catalog, policy.platforms), [browse, catalog, policy.platforms]);

  useEffect(() => {
    if (catalog || windowsUpdateMode || sourceTab === 'selectedSettings') return;
    let cancelled = false;
    loadEditorCatalog().then((value) => {
      if (!cancelled) setCatalog(value);
    }).catch((reason) => {
      if (!cancelled) setError(String(reason));
    });
    return () => { cancelled = true; };
  }, [catalog, windowsUpdateMode, sourceTab, catalogAttempt]);

  const stage = useCallback((id: string, instance: SettingInstance | null) => {
    setCandidates((current) => {
      if (instance) return { ...current, [id]: instance };
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  const saveSetting = (instance: SettingInstance, allowInvalid = false) => {
    const settings = [{ settingInstance: instance }];
    const errors = validatePolicy({ platforms: policy.platforms, technologies: policyTechnologies(policy.platforms, settings, getDefinition), settings }, getDefinition).filter((issue) => issue.level === 'error');
    if (errors.length) {
      setError(errors.map((issue) => `${settingName(issue.settingId)}: ${issue.message}`).join(' '));
      if (!allowInvalid) return false;
    } else setError('');
    setPolicy((item) => {
      const exists = item.settings.some((entry) => entry.settingInstance.settingDefinitionId === instance.settingDefinitionId);
      return { ...item, settings: exists
        ? item.settings.map((entry) => entry.settingInstance.settingDefinitionId === instance.settingDefinitionId ? { settingInstance: instance } : entry)
        : [...item.settings, { settingInstance: instance }] };
    });
    return errors.length === 0;
  };

  const remove = (id: string) => {
    setError('');
    setPolicy((item) => ({ ...item, settings: item.settings.filter((entry) => entry.settingInstance.settingDefinitionId !== id) }));
  };

  const rootFor = (setting: SettingDefinition) => roots.has(setting.id) ? setting.id : setting.rootDefinitionId;
  const kind = policyKind(policy.settings, getDefinition);
  const otherKind = (setting: SettingDefinition) => !!kind && !present.has(setting.id) && deploymentKind(setting) !== kind;
  const kindMessage = (setting: SettingDefinition) => `Intune deploys ${deploymentKind(setting)} settings separately from the ${kind} settings in this policy. Add it to its own policy.`;
  const available = (setting: SettingDefinition) => {
    const rootId = rootFor(setting);
    return !!rootId && roots.has(rootId) && isCompatible(setting, policy.platforms) && !otherKind(setting);
  };
  const renderAction = (setting: SettingDefinition, expanded: boolean, expand: () => void) => {
    if (!catalog) return <span className="text-xs text-fluent-text-secondary">Loading…</span>;
    if (isRedirect(setting)) return <span className="text-xs text-fluent-text-secondary" title="Intune configures this with a template policy, not the settings catalog.">Template only</span>;
    if (otherKind(setting)) return <span className="text-xs text-fluent-text-secondary" title={kindMessage(setting)}>Separate policy</span>;
    if (!available(setting)) return <span className="text-xs text-fluent-text-secondary">Not available</span>;
    const selected = present.has(setting.id);
    return (
      <button
        type="button"
        className={selected ? smallEdit : smallPrimary}
        disabled={!selected && expanded && !candidates[setting.id]}
        onClick={() => {
          if (selected || !expanded) expand();
          else if (candidates[setting.id]) saveSetting(candidates[setting.id]);
        }}
        aria-label={`${selected ? 'Edit' : 'Add'} ${setting.displayName}`}
      >
        {selected ? 'Edit' : 'Add'}
      </button>
    );
  };

  const renderDetail = (setting: SettingDefinition) => {
    const rootId = rootFor(setting);
    if (!rootId || !available(setting)) return <p className="p-4 text-sm text-fluent-text-secondary">{isRedirect(setting) ? 'Intune configures this with a template policy, not the settings catalog.' : otherKind(setting) ? kindMessage(setting) : 'This setting is not available for this policy.'}</p>;
    return (
      <CatalogSettingValues
        key={setting.id}
        setting={setting}
        rootId={rootId}
        saved={policy.settings.find((entry) => entry.settingInstance.settingDefinitionId === rootId)?.settingInstance}
        onStage={stage}
        onEdit={present.has(setting.id) ? (next) => { saveSetting(next, true); } : undefined}
      />
    );
  };

  const target = COMMUNITY_PLATFORMS[policy.platforms].label;
  const tabs: ReadonlyArray<readonly ['endpointSecurity' | 'settingsCatalog' | 'windowsUpdate' | 'selectedSettings', string]> = [
    ...(showEndpointSecurity ? [['endpointSecurity', 'Endpoint Security'] as const] : []),
    ['settingsCatalog', 'Settings Catalog'],
    ...(showWindowsUpdate ? [['windowsUpdate', 'Windows Update'] as const] : []),
    ...(!windowsUpdateMode ? [['selectedSettings', 'Selected Settings'] as const] : []),
  ];
  const selectedGroups = [...groupBy(policy.settings, ({ settingInstance }) => {
    let categoryId = getDefinition(settingInstance.settingDefinitionId)?.categoryId ?? '';
    const seen = new Set<string>();
    while (browse.categoryMap[browse.categoryParentMap[categoryId]] && !seen.has(categoryId)) {
      seen.add(categoryId);
      categoryId = browse.categoryParentMap[categoryId];
    }
    return browse.categoryMap[categoryId] ?? 'Other';
  })].sort(([a], [b]) => a.localeCompare(b));
  const navigation = (
    <>
      <div role="tablist" aria-label="Settings and policy types" className="mt-3 flex flex-wrap gap-x-3 border-b border-fluent-border sm:gap-x-5">
        {tabs.map(([id, label]) => {
          const disabled = id === 'windowsUpdate' ? !canUseWindowsUpdate : windowsUpdateMode;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={sourceTab === id}
              disabled={disabled}
              onClick={() => { setSourceTab(id); setError(''); }}
              className={`-mb-px min-h-10 shrink-0 border-b-2 px-1 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue disabled:cursor-not-allowed disabled:opacity-50 ${id === 'selectedSettings' ? 'ml-auto' : ''} ${id === 'selectedSettings' && policy.settings.length ? 'border-amber-500 text-fluent-text' : sourceTab === id ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
            >
              {label}{id === 'selectedSettings' && policy.settings.length > 0 ? ` (${policy.settings.length})` : ''}
            </button>
          );
        })}
      </div>
      {showWindowsUpdate && !canUseWindowsUpdate && !windowsUpdateMode && (
        <p className="mt-2 text-sm text-fluent-text-secondary">
          Native Windows Update settings are a separate policy type and cannot be mixed with Endpoint Security or Settings Catalog settings.
        </p>
      )}
    </>
  );
  const heading = (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-fluent-2xl font-semibold text-fluent-text break-words">{policy.name}</h1>
          <p className="text-fluent-sm text-fluent-text-secondary mt-1">
            {target} · {isWufbPolicy ? wufbPolicySettingCount(policy) : policy.settings.length} selected
          </p>
        </div>
        {!windowsUpdateMode && (
          <div className="flex gap-2">
            <button type="button" className={secondaryButton} onClick={onBack}>Back: Basics</button>
            <button type="button" className={primaryButton} onClick={onDone}>Done</button>
          </div>
        )}
      </div>
      {navigation}
    </div>
  );

  if (sourceTab === 'windowsUpdate') {
    return (
      <WufbPolicyBuilder
        initial={policy}
        browse={browse}
        navigation={navigation}
        onBack={onBack}
        onChange={(next) => setPolicy(() => next)}
        onDone={onDone}
      />
    );
  }

  const selectedContent = (
    <div className="space-y-5 px-4 py-4 sm:px-6">
      {policy.settings.length === 0 ? (
        <p className="rounded-lg border border-dashed border-fluent-border px-4 py-8 text-center text-sm text-fluent-text-secondary">No settings selected yet. Choose settings from the catalog.</p>
      ) : (
        selectedGroups.map(([category, settings]) => (
          <section key={category} aria-label={category}>
            <h2 className="mb-2 text-sm font-semibold text-fluent-text">{category}</h2>
            <div className="overflow-hidden rounded-lg border border-fluent-border-strong">
              {settings.map(({ settingInstance }) => (
                <SelectedSettingEditor
                  key={settingInstance.settingDefinitionId}
                  instance={settingInstance}
                  onConfirm={saveSetting}
                  onRemove={() => remove(settingInstance.settingDefinitionId)}
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
  return (
    <div className="flex h-[calc(100dvh-120px)] min-h-[480px] flex-col">
      {error && <p className="border border-red-500 p-3 text-sm text-red-600" role="alert">
        {error}
        {!catalog && sourceTab !== 'selectedSettings' && (
          <button type="button" className={`${smallSecondary} ml-3`} onClick={() => { setError(''); setCatalogAttempt((attempt) => attempt + 1); }}>Retry</button>
        )}
      </p>}
      <SettingPickerContext.Provider value={{ action: renderAction, detail: renderDetail }}>
        <SettingsCatalogBrowser
          key={sourceTab}
          {...(sourceTab === 'endpointSecurity' ? endpointBrowse : browse)}
          picker={{
            platform: BROWSER_PLATFORM[policy.platforms],
            endpointSecurity: sourceTab === 'endpointSecurity',
            endpointRootIds: catalog?.endpointRootIds,
            selectedSettings: sourceTab === 'selectedSettings',
            selectedContent,
            availableCount: sourceTab === 'endpointSecurity' ? endpointBrowse.totalSettings : undefined,
            heading,
          }}
        />
      </SettingPickerContext.Provider>
    </div>
  );
}

function CatalogSettingValues({ setting, rootId, saved, onStage, onEdit }: {
  setting: SettingDefinition; rootId: string; saved?: SettingInstance;
  onStage: (id: string, instance: SettingInstance | null) => void;
  onEdit?: (instance: SettingInstance) => void;
}) {
  const [instance, setInstance] = useState<SettingInstance | null>(null);
  const [error, setError] = useState('');
  const edited = useRef<SettingInstance | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await ensureDefinitions([rootId]);
        const definition = getDefinition(rootId);
        if (!definition) throw new Error('The required setting definition could not be loaded.');
        const next = saved && instanceSettingIds(saved).has(setting.id) ? saved
          : setting.id === rootId ? createInstance(definition, getDefinition)
          // Adding another setting under the same parent changes `saved`; the value typed here must survive that.
          : createInstanceWithRequiredChild(definition, setting.id, getDefinition, saved, 0, edited.current);
        if (!cancelled) {
          setInstance(next);
          onStage(setting.id, next);
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => { cancelled = true; onStage(setting.id, null); };
  }, [rootId, setting.id, saved, onStage]);

  return (
    <div className="space-y-4 p-4 sm:px-6">
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : instance ? (
        <div>
          <h3 className="text-xs font-semibold text-fluent-text-secondary">{setting.options?.length ? `Options (${setting.options.length})` : 'Configured value'}</h3>
          <CommunitySettingEditor
            instance={instance}
            hideHeading
            optionsAsButtons
            onChange={(next) => { edited.current = findInstance(next, setting.id); setInstance(next); onStage(setting.id, next); onEdit?.(next); }}
          />
        </div>
      ) : <p className="text-sm text-fluent-text-secondary">Loading values…</p>}
      {setting.description && <div>
        <h3 className="text-xs font-semibold text-fluent-text-secondary">Description</h3>
        <p className="mt-1 whitespace-pre-line text-sm leading-6 text-fluent-text">{setting.description}</p>
      </div>}
    </div>
  );
}

function SelectedSettingEditor({ instance, onConfirm, onRemove }: {
  instance: SettingInstance; onConfirm: (instance: SettingInstance) => boolean; onRemove: () => void;
}) {
  const [pending, setPending] = useState(instance);
  const details = useRef<HTMLDetailsElement>(null);
  const summary = settingSummary(instance);
  const definition = getDefinition(instance.settingDefinitionId);
  const inside = countInstances(instance) - 1; // the group itself is not a setting
  return (
    <details ref={details} className="group border-b border-fluent-border-strong last:border-b-0">
      <summary className="flex min-h-12 cursor-pointer list-none items-start gap-3 bg-fluent-bg-alt px-4 py-3 text-fluent-text hover:bg-fluent-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue [&::-webkit-details-marker]:hidden">
        {chevron}
        <span className="min-w-0 flex-1 text-sm font-semibold break-words">{summary.displayName}</span>
        <span className="max-w-[45%] text-right text-sm text-fluent-text-secondary break-words">{summary.value ?? `${inside} ${inside === 1 ? 'setting' : 'settings'}`}</span>
      </summary>
      <form className="space-y-4 border-t border-fluent-border-strong p-4" onSubmit={(event) => {
        event.preventDefault();
        if (onConfirm(pending) && details.current) details.current.open = false;
      }}>
        <div>
          <h3 className="text-xs font-semibold text-fluent-text-secondary">{definition?.options?.length ? `Options (${definition.options.length})` : 'Configured value'}</h3>
          <CommunitySettingEditor instance={pending} hideHeading optionsAsButtons onChange={setPending} />
        </div>
        <div className="flex flex-wrap justify-between gap-3">
          <button type="button" className={smallSecondary} onClick={onRemove} aria-label={`Remove ${summary.displayName}`}>Remove</button>
          <div className="flex gap-2">
            <button type="button" className={smallSecondary} onClick={() => { setPending(instance); if (details.current) details.current.open = false; }}>Cancel</button>
            <button type="submit" className={smallPrimary}>Confirm changes</button>
          </div>
        </div>
        {definition?.description && <div>
          <h3 className="text-xs font-semibold text-fluent-text-secondary">Description</h3>
          <p className="mt-1 whitespace-pre-line text-sm leading-6 text-fluent-text">{definition.description}</p>
        </div>}
      </form>
    </details>
  );
}
