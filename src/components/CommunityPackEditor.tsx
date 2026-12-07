'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { basePath } from '@/lib/basePath';
import {
  COMMUNITY_PLATFORMS,
  COMMUNITY_PLATFORM_IDS,
  COMMUNITY_LICENSE,
  LIMITS,
  MIN_LENGTH,
  SubmissionSchema,
  communityHref,
  countInstances,
  createInstance,
  createInstanceWithRequiredChild,
  instanceChildren,
  isCompatible,
  normalizeInstance,
  parseImportedPolicy,
  referencedIds,
  validatePack,
  type CommunityPackIndex,
  type CommunityPackVersion,
  type CommunityPlatform,
  type Issue,
} from '@/lib/community-pack';
import { ensureDefinitions, getDefinition, loadEditorCatalog, type EditorCatalog } from '@/lib/community-catalog';
import {
  draftFromVersion,
  draftStorageKey,
  effectiveId,
  emptyDraft,
  newPolicy,
  parseDraft,
  toSubmission,
  type Draft,
  type DraftPolicy,
} from '@/lib/community-draft';
import { COMMUNITY_API, captureSession, currentUser, getSession, signIn, signOut, submitPack, type CommunityUser } from '@/lib/community-submit-client';
import CommunitySettingEditor from './CommunitySettingEditor';
import SettingsCatalogBrowser from './SettingsCatalogBrowser';
import { SettingPickerContext } from './SettingPickerContext';
import { buildChildren } from '@/lib/custom-baseline-settings';
import type { BrowseProps } from '@/lib/data';
import type { BrowseTreeNode } from '@/lib/types';
import type { SettingDefinition } from '@/lib/types';
import PolicySettingTree from './PolicySettingTree';

const inputClass = 'w-full rounded-md border border-fluent-border bg-fluent-bg px-3 py-2 text-sm text-fluent-text focus:border-[#0078d4] focus:outline-none';
const primaryButton = 'inline-flex min-h-10 items-center justify-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButton = 'inline-flex min-h-10 items-center justify-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:cursor-not-allowed disabled:opacity-50';
const STEPS = ['Details', 'Policies', 'Review and submit'] as const;

type Source = { mode: Draft['mode']; id?: string; version?: string };

function parseSource(params: URLSearchParams): Source {
  for (const [param, mode] of [['edit', 'edit'], ['from', 'newVersion']] as const) {
    const value = params.get(param);
    const match = value?.match(/^([a-z0-9-]+)\/([0-9A-Za-z.-]+)$/);
    if (match) return { mode, id: match[1], version: match[2] };
  }
  return { mode: 'new' };
}

function rootIds(policies: DraftPolicy[]): string[] {
  return policies.flatMap((policy) => policy.settings.map(({ settingInstance }) => settingInstance.settingDefinitionId));
}

function instanceSettingIds(instance: DraftPolicy['settings'][number]['settingInstance'], ids = new Set<string>()): Set<string> {
  ids.add(instance.settingDefinitionId);
  for (const child of instanceChildren(instance)) instanceSettingIds(child, ids);
  return ids;
}

function readFile(file: File): Promise<unknown> {
  return file.text().then((text) => JSON.parse(text.replace(/^\uFEFF/, '')));
}

function download(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CommunityPackEditor({ browse }: { browse: BrowseProps }) {
  const params = useSearchParams();
  const source = useMemo(() => parseSource(new URLSearchParams(params.toString())), [params]);
  const storageKey = draftStorageKey(source.mode, source.id ? { id: source.id, version: source.version! } : undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState('');
  // Returning from GitHub sign-in lands on the submit step. The editor renders client-side only (useSearchParams).
  const [step, setStep] = useState(() => (typeof window !== 'undefined' && window.location.hash.includes('community-session=') ? 2 : 0));
  const [definitionsVersion, setDefinitionsVersion] = useState(0);
  const [index, setIndex] = useState<CommunityPackIndex | null>(null);
  const [notice, setNotice] = useState('');

  const loadDefinitions = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    await ensureDefinitions(ids);
    setDefinitionsVersion((value) => value + 1);
  }, []);

  const loadPublished = useCallback(async () => {
    if (!source.id || !source.version) return;
    const response = await fetch(`${basePath}/community-packs/${source.id}/${source.version}.json`);
    if (!response.ok) throw new Error(`Could not load ${source.id} ${source.version}.`);
    const next = draftFromVersion(await response.json() as CommunityPackVersion, source.mode === 'edit' ? 'edit' : 'newVersion');
    setDraft(next);
    await loadDefinitions(rootIds(next.policies));
  }, [loadDefinitions, source]);

  useEffect(() => {
    if (window.location.hash.includes('community-session=')) captureSession();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = parseDraft(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
        if (saved) {
          if (cancelled) return;
          setDraft(saved);
          const hasContent = Object.entries(saved.manifest).some(([key, value]) => !['version', 'purpose'].includes(key) && value.trim())
            || saved.policies.some((policy) => (policy.name !== 'New policy' || policy.description.trim() || policy.settings.length > 0));
          if (hasContent) setNotice(`Restored your draft from ${saved.savedAt ? new Date(saved.savedAt).toLocaleString() : 'this browser'}.`);
          await loadDefinitions(rootIds(saved.policies));
        } else if (source.mode === 'new') {
          setDraft(emptyDraft());
        } else {
          await loadPublished();
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      }
    })();
    fetch(`${basePath}/community-packs/index.json`).then((response) => (response.ok ? response.json() : null)).then((value) => !cancelled && setIndex(value)).catch(() => undefined);
    return () => { cancelled = true; };
  }, [loadDefinitions, loadPublished, source.mode, storageKey]);

  // Autosave
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ ...draft, savedAt: new Date().toISOString() }));
      } catch {
        setNotice('This browser could not save the draft. Use Export draft to keep a copy.');
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [draft, storageKey]);

  const update = useCallback((change: (draft: Draft) => Draft) => setDraft((current) => (current ? change(current) : current)), []);

  if (loadError) {
    return <ErrorPanel message={loadError} />;
  }
  if (!draft) {
    return <p className="mt-8 text-sm text-fluent-text-secondary">Loading the editor…</p>;
  }

  const existing = index?.packs.find((pack) => pack.id === (source.id ?? effectiveId(draft)));
  const latest = existing?.versions[0]?.version;

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-fluent-text-secondary">
          {source.mode === 'new' && 'New community pack'}
          {source.mode === 'edit' && <>Editing <Link className="text-[#0078d4] hover:underline" href={communityHref(source.id!, source.version!)}>{source.id} {source.version}</Link></>}
          {source.mode === 'newVersion' && <>New version of <Link className="text-[#0078d4] hover:underline" href={communityHref(source.id!, source.version!)}>{source.id} {source.version}</Link></>}
          <span className="ml-2">· Saved in this browser</span>
        </div>
        <DraftActions
          draft={draft}
          onReplace={(next) => { setDraft(next); loadDefinitions(rootIds(next.policies)).catch(() => undefined); }}
          onAddPolicies={async (policies) => {
            await loadDefinitions(rootIds(policies));
            const normalized = policies.map((policy) => ({ ...policy, settings: policy.settings.map(({ settingInstance }) => ({ settingInstance: normalizeInstance(settingInstance, getDefinition) })) }));
            update((current) => ({ ...current, policies: [...current.policies.filter((policy) => policy.settings.length || policy.name !== 'New policy'), ...normalized] }));
            setStep(1);
          }}
          onReset={async () => {
            if (!window.confirm('Discard this draft and start again?')) return;
            localStorage.removeItem(storageKey);
            setNotice('');
            if (source.mode === 'new') setDraft(emptyDraft());
            else await loadPublished().catch((error) => setLoadError(String(error)));
          }}
          onNotice={setNotice}
        />
      </div>
      {notice && <p className="mt-3 rounded-md border border-fluent-border px-4 py-2 text-sm text-fluent-text-secondary" role="status">{notice}</p>}
      {source.mode === 'edit' && latest && latest !== source.version && (
        <p className="mt-3 rounded-md border border-amber-500/50 px-4 py-2 text-sm text-fluent-text-secondary">
          {source.version} is not the latest version ({latest}). Only the latest version can be edited. Start a new version instead.
        </p>
      )}
      <ol className="mt-6 flex flex-wrap gap-x-1 border-b border-fluent-border" aria-label="Steps">
        {STEPS.map((name, position) => (
          <li key={name}>
            <button
              type="button"
              aria-current={step === position ? 'step' : undefined}
              onClick={() => setStep(position)}
              className={`-mb-px inline-flex min-h-10 items-center border-b-2 px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue ${step === position ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
            >
              {position + 1}. {name}
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-6">
        {step === 0 && <DetailsStep draft={draft} update={update} idTaken={source.mode === 'new' && !!existing} />}
        {step === 1 && (
          <PoliciesStep
            draft={draft}
            update={update}
            browse={browse}
            loadDefinitions={loadDefinitions}
            definitionsVersion={definitionsVersion}
          />
        )}
        {step === 2 && <ReviewStep draft={draft} definitionsVersion={definitionsVersion} idTaken={source.mode === 'new' && !!existing} onSubmitted={() => localStorage.removeItem(storageKey)} />}
      </div>
      <div className="mt-8 flex justify-between">
        <button type="button" className={secondaryButton} disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
        {step < STEPS.length - 1 && <button type="button" className={primaryButton} onClick={() => setStep(step + 1)}>Next: {STEPS[step + 1]}</button>}
      </div>
    </div>
  );
}

function ErrorPanel({ message }: { message: string }) {
  return (
    <div className="mt-8 rounded-lg border border-red-500/50 px-5 py-4 text-sm text-fluent-text">
      <p className="font-semibold">The editor could not start.</p>
      <p className="mt-1 whitespace-pre-line text-fluent-text-secondary">{message}</p>
    </div>
  );
}

// ─── Draft actions ────────────────────────────────────────────────────────────

function DraftActions({ draft, onReplace, onAddPolicies, onReset, onNotice }: {
  draft: Draft;
  onReplace: (draft: Draft) => void;
  onAddPolicies: (policies: DraftPolicy[]) => Promise<void>;
  onReset: () => void;
  onNotice: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const importFiles = async (files: FileList) => {
    const policies: DraftPolicy[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const value = await readFile(file);
        const imported = parseDraft(value);
        if (imported) {
          if (window.confirm(`Replace the current draft with ${file.name}?`)) onReplace({ ...imported, mode: draft.mode, source: draft.source });
          continue;
        }
        const policy = parseImportedPolicy(value, file.name.replace(/\.json$/i, ''));
        policies.push({ key: Math.random().toString(36).slice(2, 10), ...policy });
      } catch (error) {
        errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (policies.length) await onAddPolicies(policies);
    onNotice([policies.length ? `Imported ${policies.length} ${policies.length === 1 ? 'policy' : 'policies'}. Check them on the Review step.` : '', ...errors].filter(Boolean).join('\n'));
  };
  return (
    <div className="flex flex-wrap gap-2">
      <input ref={input} type="file" accept=".json,application/json" multiple className="hidden" onChange={(event) => { if (event.target.files?.length) importFiles(event.target.files); event.target.value = ''; }} />
      <button type="button" className={secondaryButton} onClick={() => input.current?.click()} title="Import a saved draft, or Settings Catalog policies exported from Intune, Graph or IntuneManagement">Import…</button>
      <button type="button" className={secondaryButton} onClick={() => download(`${effectiveId(draft) || 'community-pack'}-draft.json`, draft)}>Export draft</button>
      <button type="button" className={secondaryButton} onClick={onReset}>Start over</button>
    </div>
  );
}

// ─── Step 1: details ──────────────────────────────────────────────────────────

type Update = (change: (draft: Draft) => Draft) => void;

function Field({ label, hint, value, max, min, multiline, onChange, rows = 3, placeholder, disabled, mono, id: fieldId }: {
  label: string; hint?: string; value: string; max: number; min?: number; multiline?: boolean; rows?: number; placeholder?: string; disabled?: boolean; mono?: boolean; id?: string; onChange: (value: string) => void;
}) {
  const id = fieldId ?? `field-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const short = min !== undefined && value.trim().length < min;
  const props = {
    id,
    value,
    maxLength: max,
    placeholder,
    disabled,
    'aria-describedby': hint ? `${id}-hint` : undefined,
    className: `${inputClass} mt-1${mono ? ' font-mono' : ''}`,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-fluent-text">{label}</label>
        {!disabled && <span className={`text-xs tabular-nums ${short ? 'text-amber-600' : 'text-fluent-text-secondary'}`}>{short ? `${min - value.trim().length} more · ` : ''}{value.length}/{max}</span>}
      </div>
      {multiline ? <textarea rows={rows} {...props} /> : <input {...props} />}
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-fluent-text-secondary">{hint}</p>}
    </div>
  );
}

function DetailsStep({ draft, update, idTaken }: { draft: Draft; update: Update; idTaken: boolean }) {
  const m = draft.manifest;
  const set = (field: keyof Draft['manifest']) => (value: string) => update((current) => ({ ...current, manifest: { ...current.manifest, [field]: value } }));
  return (
    <div className="max-w-3xl space-y-4">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem_10rem]">
        <Field label="Name" id="field-title" value={m.title} min={MIN_LENGTH.title} max={LIMITS.title} placeholder="Cyber Essentials" onChange={set('title')} />
        <Field
          label="Version"
          value={m.version}
          max={32}
          disabled={draft.mode === 'edit'}
          placeholder={draft.source ? `After ${draft.source.version}` : '1.0'}
          onChange={set('version')}
        />
        <Field label="Edition (optional)" id="field-edition" value={m.edition} max={LIMITS.edition} placeholder="Montpellier" onChange={set('edition')} />
      </div>
      <div>
        <Field
          label="Pack ID"
          id="field-pack-id"
          mono
          value={effectiveId(draft)}
          max={50}
          placeholder="cyber-essentials"
          disabled={draft.mode !== 'new'}
          hint={draft.mode === 'new' ? 'Suggested from the name. Used in the URL; it cannot change after publishing.' : undefined}
          // Clearing the field goes back to the suggestion.
          onChange={(value) => update((current) => ({ ...current, idTouched: value !== '', manifest: { ...current.manifest, id: value.toLowerCase() } }))}
        />
        {idTaken && <p className="mt-1 text-xs text-red-600">A community pack with this ID already exists. Open it and choose &quot;Create new version from this&quot;, or pick another ID.</p>}
      </div>
      <Field label="Description" hint="Shown on the pack card. What it configures and who it is for." value={m.description} min={MIN_LENGTH.description} max={LIMITS.description} multiline rows={2} onChange={set('description')} />
      {draft.mode === 'new' ? (
        <Field
          label="Why should this pack be added?"
          hint="Only goes in the pull request for the reviewer. What does it offer that the Microsoft baselines do not?"
          value={m.justification}
          min={MIN_LENGTH.justification}
          max={LIMITS.justification}
          multiline
          rows={4}
          onChange={set('justification')}
        />
      ) : (
        <Field label="What changed?" hint="Shown on the pack page." value={m.changeNotes} min={1} max={LIMITS.changeNotes} multiline onChange={set('changeNotes')} />
      )}
      <details className="group rounded-md border border-fluent-border" open={Boolean(m.references || m.notes) || undefined}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold text-fluent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue [&::-webkit-details-marker]:hidden">
          <svg aria-hidden="true" className="h-4 w-4 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
          References and notes (optional)
        </summary>
        <div className="space-y-4 border-t border-fluent-border p-3">
          <Field label="References" hint={`https:// links, one per line, up to ${LIMITS.references}.`} value={m.references} max={LIMITS.references * (LIMITS.referenceLength + 1)} multiline onChange={set('references')} />
          <Field label="Deployment notes" hint="Known conflicts, exclusions or rollout advice." value={m.notes} max={LIMITS.notes} multiline onChange={set('notes')} />
        </div>
      </details>
      <label htmlFor="license-accepted" className="flex items-start gap-3 rounded-md border border-fluent-border p-3 text-sm text-fluent-text">
        <input
          id="license-accepted"
          type="checkbox"
          className="mt-1 h-4 w-4 accent-[#0078d4]"
          checked={draft.licenseAccepted}
          onChange={(event) => update((current) => ({ ...current, licenseAccepted: event.target.checked }))}
        />
        <span>I confirm I have the right to contribute this pack and agree it is distributed under <a href="https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer/blob/main/LICENSE" target="_blank" rel="noopener noreferrer" className="text-fluent-blue underline">{COMMUNITY_LICENSE}</a>, the repository license.</span>
      </label>
    </div>
  );
}

// ─── Step 2: policies ─────────────────────────────────────────────────────────

const smallPrimary = 'inline-flex min-h-8 items-center justify-center rounded-md bg-[#0078d4] px-3 text-xs font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50';
const smallSecondary = 'inline-flex min-h-8 items-center justify-center rounded-md border border-fluent-border px-3 text-xs font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:cursor-not-allowed disabled:opacity-50';
const chevron = <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>;
// The catalog browser's platform filter names Android "android"; the others match.
const BROWSER_PLATFORM: Record<CommunityPlatform, string> = { windows10: 'windows10', macOS: 'macOS', iOS: 'iOS', androidEnterprise: 'android' };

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
  return `${COMMUNITY_PLATFORMS[policy.platforms].label} · ${count} ${count === 1 ? 'setting' : 'settings'}`;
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

type Screen = { kind: 'list' } | { kind: 'basics'; index: number; policy: DraftPolicy } | { kind: 'settings'; index: number };

function PoliciesStep({ draft, update, loadDefinitions, definitionsVersion, browse }: {
  draft: Draft; update: Update; loadDefinitions: (ids: string[]) => Promise<void>; definitionsVersion: number; browse: BrowseProps;
}) {
  const [screen, setScreen] = useState<Screen>({ kind: 'list' });
  const setPolicy = (index: number) => (change: (policy: DraftPolicy) => DraftPolicy) =>
    update((current) => ({ ...current, policies: current.policies.map((item, position) => (position === index ? change(item) : item)) }));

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

  return (
    <div data-definitions={definitionsVersion}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-fluent-text">Policies</h2>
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
        <div className="mt-3 overflow-hidden rounded-lg border border-fluent-border-strong">
          {draft.policies.map((policy) => (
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
                </div>
                {policy.settings.length === 0 ? (
                  <p className="mt-3 text-sm text-fluent-text-secondary">No settings yet.</p>
                ) : (
                  <>
                    <div className="mt-2 hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 border-b border-fluent-border-strong py-2 pl-7 text-xs font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue sm:grid">
                      <span>Setting</span><span>Configured value</span>
                    </div>
                    <ul className="divide-y divide-fluent-border">
                      {policy.settings.map(({ settingInstance }, settingIndex) => {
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
        const technologies = policy.platforms === 'windows10'
          ? 'mdm,microsoftSense'
          : COMMUNITY_PLATFORMS[policy.platforms].technologies[0];
        onNext({ ...policy, name: policy.name.trim(), technologies });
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
  const [picking, setPicking] = useState(false);
  const [catalog, setCatalog] = useState<EditorCatalog | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [sourceTab, setSourceTab] = useState<'endpointSecurity' | 'settingsCatalog' | 'selectedSettings'>('endpointSecurity');
  const roots = useMemo(() => new Set(catalog?.roots.map(([id]) => id)), [catalog]);
  const topLevel = useMemo(() => new Set(policy.settings.map(({ settingInstance }) => settingInstance.settingDefinitionId)), [policy.settings]);
  const present = useMemo(() => policy.settings.reduce((ids, { settingInstance }) => instanceSettingIds(settingInstance, ids), new Set<string>()), [policy.settings]);
  const endpointRoots = useMemo(() => catalog?.roots.filter(([, , , platforms, technologies]) =>
    platforms.split(',').includes('windows10') && technologies.split(',').includes('microsoftSense')
  ) ?? [], [catalog]);
  const endpointBrowse = useMemo(() => endpointSecurityBrowse(browse, catalog), [browse, catalog]);

  useEffect(() => {
    loadEditorCatalog().then(setCatalog).catch((reason) => setError(String(reason)));
  }, []);

  useEffect(() => {
    if (!picking) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setPicking(false); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', close);
    return () => { document.body.style.overflow = overflow; window.removeEventListener('keydown', close); };
  }, [picking]);

  const add = useCallback(async (id: string, rootId: string) => {
    setBusy(id);
    setError('');
    try {
      await loadDefinitions([rootId]);
      const definition = getDefinition(id);
      const rootDefinition = getDefinition(rootId);
      if (!definition) throw new Error('This setting could not be loaded.');
      if (!rootDefinition) throw new Error('The required parent setting could not be loaded.');
      const settingInstance = id === rootId
        ? createInstance(definition, getDefinition)
        : createInstanceWithRequiredChild(rootDefinition, id, getDefinition);
      setPolicy((item) => (item.settings.some((entry) => entry.settingInstance.settingDefinitionId === rootId) ? item : { ...item, settings: [...item.settings, { settingInstance }] }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy('');
    }
  }, [loadDefinitions, setPolicy]);

  const remove = useCallback((id: string) => setPolicy((item) => ({ ...item, settings: item.settings.filter((entry) => entry.settingInstance.settingDefinitionId !== id) })), [setPolicy]);

  const renderAction = useCallback((setting: SettingDefinition) => {
    if (topLevel.has(setting.id)) return <button type="button" className={smallSecondary} onClick={() => remove(setting.id)} aria-label={`Remove ${setting.displayName}`}>Remove</button>;
    if (present.has(setting.id)) return <span className="inline-flex min-h-8 items-center text-xs text-fluent-text-secondary">Selected with parent</span>;
    if (!catalog) return <span className="text-xs text-fluent-text-secondary">Loading…</span>;
    const rootId = roots.has(setting.id) ? setting.id : setting.rootDefinitionId;
    if (rootId && topLevel.has(rootId)) return <span className="inline-flex min-h-8 items-center text-xs text-fluent-text-secondary">Add from selected parent</span>;
    if (!rootId || !roots.has(rootId) || !isCompatible(setting, policy.platforms, policy.technologies)) {
      return <span className="inline-flex min-h-8 items-center text-xs text-fluent-text-tertiary" title={`Not available for ${COMMUNITY_PLATFORMS[policy.platforms].label} Settings Catalog policies`}>Not available</span>;
    }
    return <button type="button" className={smallPrimary} disabled={!!busy} onClick={() => add(setting.id, rootId)} aria-label={`Add ${setting.displayName}`}>{busy === setting.id ? 'Adding…' : 'Add'}</button>;
  }, [add, busy, catalog, policy.platforms, policy.technologies, present, remove, roots, topLevel]);

  const target = COMMUNITY_PLATFORMS[policy.platforms].label;
  const selectedContent = (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-fluent-text-secondary">Selected settings</h3>
      {policy.settings.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-fluent-border px-4 py-8 text-center text-sm text-fluent-text-secondary">No settings selected yet. Choose settings from either catalog tab.</p>
      ) : (
        <ul className="mt-2 divide-y divide-fluent-border">
          {policy.settings.map(({ settingInstance }, index) => {
            const summary = settingSummary(settingInstance);
            return (
              <li key={settingInstance.settingDefinitionId} className="py-2">
                <PolicySettingTree settings={[summary]} />
                <details className="mb-2 ml-7">
                  <summary className="cursor-pointer py-1 text-xs font-semibold text-fluent-blue hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue">
                    Set value
                  </summary>
                  <div className="mt-2 rounded-lg border border-fluent-border bg-fluent-bg p-4">
                    <CommunitySettingEditor
                      instance={settingInstance}
                      onChange={(next) => setPolicy((item) => ({ ...item, settings: item.settings.map((entry, position) => (position === index ? { settingInstance: next } : entry)) }))}
                      onRemove={() => remove(settingInstance.settingDefinitionId)}
                    />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <div className="space-y-4" data-definitions={definitionsVersion}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-fluent-text break-words">{policy.name}: configuration settings</h2>
          <p className="mt-0.5 text-sm text-fluent-text-secondary">{target}</p>
        </div>
        <button type="button" className={primaryButton} onClick={() => setPicking(true)}>+ Add settings</button>
      </div>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      {policy.settings.length === 0 && (
        <p className="rounded-lg border border-dashed border-fluent-border px-4 py-8 text-center text-sm text-fluent-text-secondary">No settings yet. Use Add settings to browse the Settings Catalog.</p>
      )}
      {policy.settings.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-fluent-border-strong px-4">
          <div className="hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 border-b border-fluent-border-strong py-2 text-xs font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue sm:grid">
            <span>Setting</span><span>Configured value</span>
          </div>
          <PolicySettingTree settings={policy.settings.map(({ settingInstance }) => settingSummary(settingInstance))} />
        </div>
      )}
      <div className="flex justify-between gap-3 pt-2">
        <button type="button" className={secondaryButton} onClick={onBack}>Back: Basics</button>
        <button type="button" className={primaryButton} onClick={onDone}>Done</button>
      </div>
      {picking && (
        <div role="dialog" aria-modal="true" aria-label={`Add settings to ${policy.name}`} className="fixed inset-0 z-50 bg-white dark:bg-[#1c1c1e]">
          <SettingPickerContext.Provider value={renderAction}>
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
                        <h2 className="text-fluent-2xl font-semibold text-fluent-text break-words">{sourceTab === 'selectedSettings' ? `Selected settings for ${policy.name}` : `Add settings to ${policy.name}`}</h2>
                        <p className="text-fluent-sm text-fluent-text-secondary mt-1">{target} · {policy.settings.length} selected</p>
                      </div>
                      <button type="button" className={primaryButton} onClick={() => setPicking(false)}>Done</button>
                    </div>
                    <div role="tablist" aria-label="Settings source" className="mt-3 flex gap-5 border-b border-fluent-border">
                      {([
                        ['endpointSecurity', 'Endpoint Security'],
                        ['settingsCatalog', 'Settings Catalog'],
                        ['selectedSettings', 'Selected Settings'],
                      ] as const).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={sourceTab === id}
                          onClick={() => setSourceTab(id)}
                          className={`-mb-px min-h-10 border-b-2 px-1 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue ${sourceTab === id ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                ),
              }}
            />
          </SettingPickerContext.Provider>
        </div>
      )}
    </div>
  );
}

// ─── Step 3: review and submit ────────────────────────────────────────────────

function settingName(id?: string) {
  if (!id) return '';
  return getDefinition(id)?.displayName || id;
}

function ReviewStep({ draft, definitionsVersion, idTaken, onSubmitted }: { draft: Draft; definitionsVersion: number; idTaken: boolean; onSubmitted: () => void }) {
  const submission = useMemo(() => toSubmission(draft), [draft]);
  const issues = useMemo(() => {
    const list: Issue[] = [];
    const parsed = SubmissionSchema.safeParse(submission);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const [first, position, field] = issue.path;
        const where = first === 'policies' && typeof position === 'number'
          ? `Policy ${position + 1}${field ? ` ${String(field)}` : ''}`
          : issue.path.filter((part) => part !== 'manifest').join(' ');
        list.push({ level: 'error', message: `${where ? `${where}: ` : ''}${issue.message}` });
      }
    }
    if (idTaken) list.push({ level: 'error', message: 'A community pack with this id already exists.' });
    const bytes = new TextEncoder().encode(JSON.stringify(submission)).length;
    if (bytes > LIMITS.submissionBytes) list.push({ level: 'error', message: `The pack is too large (${Math.round(bytes / 1000)} KB, limit ${LIMITS.submissionBytes / 1000} KB).` });
    list.push(...validatePack(draft.policies, getDefinition));
    return list;
    // definitionsVersion re-runs validation once catalog buckets arrive
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submission, idTaken, definitionsVersion]);
  const errors = issues.filter((issue) => issue.level === 'error');
  const total = draft.policies.reduce((sum, policy) => sum + policySettingCount(policy), 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <section>
        <h2 className="text-lg font-semibold text-fluent-text">{draft.manifest.title || 'Untitled pack'} <span className="font-normal text-fluent-text-secondary">{draft.manifest.version}</span></h2>
        <p className="mt-1 text-sm text-fluent-text-secondary">{draft.policies.length} {draft.policies.length === 1 ? 'policy' : 'policies'} · {total} settings</p>
        <ul className="mt-3 space-y-1 text-sm text-fluent-text">
          {draft.policies.map((policy, index) => <li key={policy.key}>{index + 1}. {policy.name} <span className="text-fluent-text-secondary">— {COMMUNITY_PLATFORMS[policy.platforms].label}, {policySettingCount(policy)} settings</span></li>)}
        </ul>
        <h3 className="mt-6 text-sm font-semibold uppercase tracking-wide text-fluent-text-secondary">Checks</h3>
        {issues.length === 0 ? (
          <p className="mt-2 text-sm text-green-700 dark:text-green-400">Everything checks out against the current settings catalog.</p>
        ) : (
          <ul className="mt-2 space-y-1.5 text-sm">
            {issues.map((issue, index) => (
              <li key={index} className={issue.level === 'error' ? 'text-red-600' : 'text-amber-600'}>
                {issue.level === 'error' ? 'Error' : 'Warning'}: {issue.policy !== undefined ? `Policy ${issue.policy + 1}, ` : ''}{issue.settingId ? `${settingName(issue.settingId)}: ` : ''}{issue.message}
              </li>
            ))}
          </ul>
        )}
      </section>
      <SubmitPanel submission={submission} disabled={errors.length > 0} onSubmitted={onSubmitted} />
    </div>
  );
}

function SubmitPanel({ submission, disabled, onSubmitted }: { submission: ReturnType<typeof toSubmission>; disabled: boolean; onSubmitted: () => void }) {
  const [user, setUser] = useState<CommunityUser | null>(null);
  const [state, setState] = useState<{ status: 'idle' | 'busy' | 'done' | 'error'; message?: string; url?: string }>({ status: 'idle' });

  useEffect(() => {
    captureSession();
    if (COMMUNITY_API && getSession()) currentUser().then(setUser).catch(() => setUser(null));
  }, []);

  const submit = async () => {
    setState({ status: 'busy' });
    try {
      const result = await submitPack(submission);
      onSubmitted();
      setState({ status: 'done', url: result.pullRequestUrl });
    } catch (error) {
      setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <aside className="h-fit rounded-lg border border-fluent-border p-5">
      <h2 className="text-base font-semibold text-fluent-text">Submit for review</h2>
      <p className="mt-1 text-sm leading-6 text-fluent-text-secondary">
        Submitting opens a pull request on GitHub. The pack appears on the site once the maintainer approves and merges it.
      </p>
      {!COMMUNITY_API ? (
        <>
          <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">Online submission is not configured on this site. Download the submission file and attach it to a GitHub issue instead.</p>
          <button type="button" className={`${primaryButton} mt-4 w-full`} disabled={disabled} onClick={() => download(`${submission.manifest.id}-${submission.manifest.version}-submission.json`, submission)}>Download submission</button>
        </>
      ) : state.status === 'done' ? (
        <p className="mt-4 text-sm text-fluent-text" role="status">
          Submitted. <a className="font-semibold text-[#0078d4] hover:underline" href={state.url} target="_blank" rel="noreferrer">View your pull request</a>.
        </p>
      ) : user ? (
        <>
          <p className="mt-3 text-sm text-fluent-text">Signed in as <strong>@{user.login}</strong>. <button type="button" className="text-[#0078d4] hover:underline" onClick={() => { signOut(); setUser(null); }}>Sign out</button></p>
          <button type="button" className={`${primaryButton} mt-4 w-full`} disabled={disabled || state.status === 'busy'} onClick={submit}>{state.status === 'busy' ? 'Submitting…' : 'Submit pull request'}</button>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">Sign in with GitHub so the reviewer knows who submitted the pack. Your draft stays saved in this browser.</p>
          <button type="button" className={`${primaryButton} mt-4 w-full`} onClick={signIn}>Sign in with GitHub</button>
        </>
      )}
      {disabled && state.status !== 'done' && <p className="mt-3 text-xs text-red-600">Fix the errors before submitting.</p>}
      {state.status === 'error' && <p className="mt-3 whitespace-pre-line text-sm text-red-600" role="alert">{state.message}</p>}
    </aside>
  );
}
