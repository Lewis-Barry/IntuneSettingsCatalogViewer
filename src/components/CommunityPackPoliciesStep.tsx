'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { getDefinition, loadEditorCatalog, type EditorCatalog } from '@/lib/community-catalog';
import { newPolicy, type Draft, type DraftPolicy } from '@/lib/community-draft';
import { buildChildren } from '@/lib/custom-baseline-settings';
import type { BrowseProps } from '@/lib/data';
import type { SettingInstance } from '@/lib/export-schemas';
import { groupBy } from '@/lib/group-by';
import { pillClass } from '@/lib/pill';
import type { BrowseTreeNode, SettingDefinition } from '@/lib/types';
import { inputClass, primaryButton, secondaryButton, type DraftUpdate } from './CommunityPackDetailsStep';
import { settingName } from './CommunityPackReviewStep';
import CommunitySettingEditor from './CommunitySettingEditor';
import { PLATFORM_ICONS } from './PlatformIcons';
import PolicySettingTree from './PolicySettingTree';
import { SettingPickerContext } from './SettingPickerContext';
import SettingsCatalogBrowser from './SettingsCatalogBrowser';

const smallPrimary = 'inline-flex min-h-8 items-center justify-center rounded-md bg-[#0078d4] px-3 text-xs font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50';
const smallSecondary = 'inline-flex min-h-8 items-center justify-center rounded-md border border-fluent-border px-3 text-xs font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:cursor-not-allowed disabled:opacity-50';
const smallEdit = 'inline-flex min-h-8 items-center justify-center rounded-md bg-amber-500 px-3 text-xs font-semibold text-black hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue';
const chevron = <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>;
// The catalog browser's platform filter names Android Enterprise "android"; the others match.
const BROWSER_PLATFORM: Record<CommunityPlatform, string> = { windows10: 'windows10', macOS: 'macOS', iOS: 'iOS', androidEnterprise: 'android', aosp: 'aosp', linux: 'linux', tvOS: 'tvOS', visionOS: 'visionOS' };

export type PolicyScreen = { kind: 'list' } | { kind: 'basics'; index: number; policy: DraftPolicy } | { kind: 'settings'; index: number };

function instanceSettingIds(instance: DraftPolicy['settings'][number]['settingInstance'], ids = new Set<string>()): Set<string> {
  ids.add(instance.settingDefinitionId);
  for (const child of instanceChildren(instance)) instanceSettingIds(child, ids);
  return ids;
}

function endpointSecurityBrowse(browse: BrowseProps, catalog: EditorCatalog | null) {
  if (!catalog) return browse;
  const counts = new Map<string, number>();
  for (const [, , category, platforms, technologies] of catalog.roots) {
    if (platforms.split(',').includes('windows10') && technologies.split(',').includes('microsoftSense')) {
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

function policyMeta(policy: DraftPolicy) {
  const count = policySettingCount(policy);
  const template = policy.templateReference?.templateDisplayName;
  return `${template ? `${template} template · ` : ''}${count} ${count === 1 ? 'setting' : 'settings'}`;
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

export default function CommunityPackPoliciesStep({ draft, update, loadDefinitions, definitionsVersion, browse, screen, setScreen }: {
  draft: Draft; update: DraftUpdate; loadDefinitions: (ids: string[]) => Promise<void>; definitionsVersion: number; browse: BrowseProps;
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
        loadDefinitions={loadDefinitions}
        definitionsVersion={definitionsVersion}
        browse={browse}
        onBack={() => setScreen({ kind: 'basics', index: screen.index, policy: draft.policies[screen.index] })}
        onDone={() => setScreen({ kind: 'list' })}
      />
    );
  }

  const groupedPolicies = groupBy(draft.policies.map((policy, index) => ({ policy, index })), ({ policy }) => policy.platforms);

  return (
    <div data-definitions={definitionsVersion}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-fluent-text">Policy Configurations in {draft.manifest.title.trim() || 'Untitled pack'}</h2>
          <p className="mt-0.5 text-sm text-fluent-text-secondary">Expand a policy to review its selected settings and configured values.</p>
        </div>
        <button
          type="button"
          className={primaryButton}
          disabled={draft.policies.length >= LIMITS.policies}
          onClick={() => setScreen({ kind: 'basics', index: draft.policies.length, policy: newPolicy(draft.policies.at(-1)?.platforms, '') })}
        >
          + New policy
        </button>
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
                            <button type="button" className={smallSecondary} onClick={() => setScreen({ kind: 'basics', index, policy })}>Edit policy</button>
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
                        {policy.settings.length === 0 ? (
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
          onChange={(event) => {
            const platforms = event.target.value as CommunityPlatform;
            if (policy.settings.length && !window.confirm('Settings that do not exist for the new platform will be flagged on the Review step. Continue?')) return;
            setPolicy({ ...policy, platforms });
          }}
        >
          {COMMUNITY_PLATFORM_IDS.map((id) => <option key={id} value={id}>{COMMUNITY_PLATFORMS[id].label}</option>)}
        </select>
      </div>
      <div className="flex justify-between gap-3 pt-2">
        <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>
        <button type="submit" className={primaryButton} disabled={!policy.name.trim()}>Next: Configuration settings</button>
      </div>
    </form>
  );
}

function PolicySettings({ policy, setPolicy, loadDefinitions, definitionsVersion, browse, onBack, onDone }: {
  policy: DraftPolicy;
  setPolicy: (change: (policy: DraftPolicy) => DraftPolicy) => void;
  loadDefinitions: (ids: string[]) => Promise<void>;
  definitionsVersion: number;
  browse: BrowseProps;
  onBack: () => void;
  onDone: () => void;
}) {
  const [catalog, setCatalog] = useState<EditorCatalog | null>(null);
  const [candidates, setCandidates] = useState<Record<string, SettingInstance>>({});
  const [error, setError] = useState('');
  const showEndpointSecurity = policy.platforms === 'windows10' || policy.platforms === 'macOS';
  const [sourceTab, setSourceTab] = useState<'endpointSecurity' | 'settingsCatalog' | 'selectedSettings'>(showEndpointSecurity ? 'endpointSecurity' : 'settingsCatalog');
  const roots = useMemo(() => new Set(catalog?.roots.map(([id]) => id)), [catalog]);
  const present = useMemo(() => policy.settings.reduce((ids, { settingInstance }) => instanceSettingIds(settingInstance, ids), new Set<string>()), [policy.settings]);
  const endpointRoots = useMemo(() => catalog?.roots.filter(([, , , platforms, technologies]) =>
    platforms.split(',').includes('windows10') && technologies.split(',').includes('microsoftSense')
  ) ?? [], [catalog]);
  const endpointBrowse = useMemo(() => endpointSecurityBrowse(browse, catalog), [browse, catalog]);

  useEffect(() => {
    loadEditorCatalog().then(setCatalog).catch((reason) => setError(String(reason)));
  }, []);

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
        loadDefinitions={loadDefinitions}
        onStage={stage}
        onEdit={present.has(setting.id) ? (next) => { saveSetting(next, true); } : undefined}
      />
    );
  };

  const target = COMMUNITY_PLATFORMS[policy.platforms].label;
  const selectedGroups = [...groupBy(policy.settings, ({ settingInstance }) => {
    let categoryId = getDefinition(settingInstance.settingDefinitionId)?.categoryId ?? '';
    const seen = new Set<string>();
    while (browse.categoryMap[browse.categoryParentMap[categoryId]] && !seen.has(categoryId)) {
      seen.add(categoryId);
      categoryId = browse.categoryParentMap[categoryId];
    }
    return browse.categoryMap[categoryId] ?? 'Other';
  })].sort(([a], [b]) => a.localeCompare(b));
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
    <div className="flex h-[calc(100dvh-120px)] min-h-[480px] flex-col" data-definitions={definitionsVersion}>
      {error && <p className="border border-red-500 p-3 text-sm text-red-600" role="alert">{error}</p>}
      <SettingPickerContext.Provider value={{ action: renderAction, detail: renderDetail }}>
        <SettingsCatalogBrowser
          key={sourceTab}
          {...(sourceTab === 'endpointSecurity' ? endpointBrowse : browse)}
          picker={{
            platform: BROWSER_PLATFORM[policy.platforms],
            endpointSecurity: sourceTab === 'endpointSecurity',
            selectedSettings: sourceTab === 'selectedSettings',
            selectedContent,
            availableCount: catalog ? endpointRoots.length : browse.totalSettings,
            heading: (
              <div>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h1 className="text-fluent-2xl font-semibold text-fluent-text break-words">{policy.name}</h1>
                    <p className="text-fluent-sm text-fluent-text-secondary mt-1">{target} · {policy.settings.length} selected</p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={secondaryButton} onClick={onBack}>Back: Basics</button>
                    <button type="button" className={primaryButton} onClick={onDone}>Done</button>
                  </div>
                </div>
                <div role="tablist" aria-label="Settings source" className="mt-3 flex gap-3 border-b border-fluent-border sm:gap-5">
                  {([
                    ['endpointSecurity', 'Endpoint Security'],
                    ['settingsCatalog', 'Settings Catalog'],
                    ['selectedSettings', 'Selected Settings'],
                  ] as const).filter(([id]) => id !== 'endpointSecurity' || showEndpointSecurity).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={sourceTab === id}
                      onClick={() => { setSourceTab(id); setError(''); }}
                      className={`-mb-px min-h-10 border-b-2 px-1 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue ${id === 'selectedSettings' ? 'ml-auto' : ''} ${id === 'selectedSettings' && policy.settings.length ? 'border-amber-500 text-fluent-text' : sourceTab === id ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
                    >
                      {label}{id === 'selectedSettings' && policy.settings.length > 0 ? ` (${policy.settings.length})` : ''}
                    </button>
                  ))}
                </div>
              </div>
            ),
          }}
        />
      </SettingPickerContext.Provider>
    </div>
  );
}

function CatalogSettingValues({ setting, rootId, saved, loadDefinitions, onStage, onEdit }: {
  setting: SettingDefinition; rootId: string; saved?: SettingInstance;
  loadDefinitions: (ids: string[]) => Promise<void>;
  onStage: (id: string, instance: SettingInstance | null) => void;
  onEdit?: (instance: SettingInstance) => void;
}) {
  const [instance, setInstance] = useState<SettingInstance | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await loadDefinitions([rootId]);
        const definition = getDefinition(rootId);
        if (!definition) throw new Error('The required setting definition could not be loaded.');
        const next = saved && instanceSettingIds(saved).has(setting.id) ? saved
          : setting.id === rootId ? createInstance(definition, getDefinition)
          : createInstanceWithRequiredChild(definition, setting.id, getDefinition, saved);
        if (!cancelled) {
          setInstance(next);
          onStage(setting.id, next);
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => { cancelled = true; onStage(setting.id, null); };
  }, [rootId, setting.id, saved, loadDefinitions, onStage]);

  return (
    <div className="space-y-4 p-4 sm:px-6">
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : instance ? (
        <div>
          <h3 className="text-xs font-semibold text-fluent-text-secondary">{setting.options?.length ? `Options (${setting.options.length})` : 'Configured value'}</h3>
          <CommunitySettingEditor
            instance={instance}
            hideHeading
            optionsAsButtons
            onChange={(next) => { setInstance(next); onStage(setting.id, next); onEdit?.(next); }}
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
