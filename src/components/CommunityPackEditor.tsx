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
  PURPOSES,
  SubmissionSchema,
  TECHNOLOGY_LABELS,
  communityHref,
  countInstances,
  createInstance,
  normalizeInstance,
  parseImportedPolicy,
  validatePack,
  type CommunityPackIndex,
  type CommunityPackVersion,
  type CommunityPlatform,
  type Issue,
  type Purpose,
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

export default function CommunityPackEditor() {
  const params = useSearchParams();
  const source = useMemo(() => parseSource(new URLSearchParams(params.toString())), [params]);
  const storageKey = draftStorageKey(source.mode, source.id ? { id: source.id, version: source.version! } : undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState('');
  // Returning from GitHub sign-in lands on the submit step. The editor renders client-side only (useSearchParams).
  const [step, setStep] = useState(() => (typeof window !== 'undefined' && window.location.hash.includes('community-session=') ? 2 : 0));
  const [selected, setSelected] = useState(0);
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
    setSelected(0);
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
          onReplace={(next) => { setDraft(next); setSelected(0); loadDefinitions(rootIds(next.policies)).catch(() => undefined); }}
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
      <ol className="mt-6 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((name, position) => (
          <li key={name}>
            <button
              type="button"
              aria-current={step === position ? 'step' : undefined}
              onClick={() => setStep(position)}
              className={`rounded-full px-4 py-1.5 text-sm font-semibold ${step === position ? 'bg-[#0078d4] text-white' : 'border border-fluent-border text-fluent-text hover:bg-fluent-bg-alt'}`}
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
            selected={Math.min(selected, draft.policies.length - 1)}
            setSelected={setSelected}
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

function Field({ label, hint, value, max, min, multiline, onChange, rows = 4, placeholder, disabled }: {
  label: string; hint?: string; value: string; max: number; min?: number; multiline?: boolean; rows?: number; placeholder?: string; disabled?: boolean; onChange: (value: string) => void;
}) {
  const id = `field-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const short = min !== undefined && value.trim().length < min;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-fluent-text">{label}</label>
      {hint && <p className="mt-0.5 text-xs leading-5 text-fluent-text-secondary">{hint}</p>}
      {multiline ? (
        <textarea id={id} className={`${inputClass} mt-1.5`} rows={rows} value={value} maxLength={max} placeholder={placeholder} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input id={id} className={`${inputClass} mt-1.5`} value={value} maxLength={max} placeholder={placeholder} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      )}
      <p className={`mt-1 text-right text-xs ${short ? 'text-amber-600' : 'text-fluent-text-secondary'}`}>
        {short ? `${min - value.trim().length} more characters needed · ` : ''}{value.length}/{max}
      </p>
    </div>
  );
}

function DetailsStep({ draft, update, idTaken }: { draft: Draft; update: Update; idTaken: boolean }) {
  const m = draft.manifest;
  const set = (field: keyof Draft['manifest']) => (value: string) => update((current) => ({ ...current, manifest: { ...current.manifest, [field]: value } }));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-5">
        <Field label="Title" value={m.title} min={MIN_LENGTH.title} max={LIMITS.title} placeholder="Cyber Essentials" onChange={set('title')} />
        <div>
          <label htmlFor="field-pack-id" className="block text-sm font-semibold text-fluent-text">Pack id</label>
          <p className="mt-0.5 text-xs leading-5 text-fluent-text-secondary">Used in the URL and folder name. It cannot change after the pack is published.</p>
          <input
            id="field-pack-id"
            className={`${inputClass} mt-1.5 font-mono`}
            value={effectiveId(draft)}
            maxLength={50}
            disabled={draft.mode !== 'new'}
            onChange={(event) => update((current) => ({ ...current, idTouched: true, manifest: { ...current.manifest, id: event.target.value.toLowerCase() } }))}
          />
          {idTaken && <p className="mt-1 text-xs text-red-600">A community pack with this id already exists. Open it and choose &quot;Create new version from this&quot; instead, or pick another id.</p>}
        </div>
        <div>
          <label htmlFor="field-version" className="block text-sm font-semibold text-fluent-text">Version</label>
          <p className="mt-0.5 text-xs leading-5 text-fluent-text-secondary">{draft.mode === 'edit' ? 'Edits update this version in place.' : 'For example 1.0, 2026.1 or v3. Earlier versions stay available.'}</p>
          <input id="field-version" className={`${inputClass} mt-1.5`} value={m.version} maxLength={32} disabled={draft.mode === 'edit'} placeholder={draft.source ? `Newer than ${draft.source.version}` : '1.0'} onChange={(event) => set('version')(event.target.value)} />
        </div>
        <Field label="Summary" hint="One sentence shown on the pack card." value={m.summary} min={MIN_LENGTH.summary} max={LIMITS.summary} onChange={set('summary')} />
        <div>
          <label htmlFor="field-purpose" className="block text-sm font-semibold text-fluent-text">Purpose</label>
          <select id="field-purpose" className={`${inputClass} mt-1.5`} value={m.purpose} onChange={(event) => set('purpose')(event.target.value as Purpose)}>
            {Object.entries(PURPOSES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Framework (optional)" hint="For example Cyber Essentials, CIS, NIST." value={m.frameworkName} max={LIMITS.frameworkName} onChange={set('frameworkName')} />
          <Field label="Framework version (optional)" hint="For example Montpellier (v3.2)." value={m.frameworkVersion} max={LIMITS.frameworkVersion} onChange={set('frameworkVersion')} />
        </div>
        <Field label="References (optional)" hint={`https:// links, one per line, up to ${LIMITS.references}.`} value={m.references} max={LIMITS.references * (LIMITS.referenceLength + 1)} multiline rows={3} onChange={set('references')} />
      </div>
      <div className="space-y-5">
        <Field label="Description" hint="What the pack configures and who it is for." value={m.description} min={MIN_LENGTH.description} max={LIMITS.description} multiline rows={6} onChange={set('description')} />
        <Field
          label="Why should this pack be added?"
          hint="Why should this pack sit alongside the Microsoft baselines? What purpose does it serve that other admins would find useful? The reviewer reads this before approving."
          value={m.justification}
          min={MIN_LENGTH.justification}
          max={LIMITS.justification}
          multiline
          rows={6}
          onChange={set('justification')}
        />
        {draft.mode !== 'new' && <Field label="What changed?" hint="Required for edits and new versions. Shown on the pack page." value={m.changeNotes} min={1} max={LIMITS.changeNotes} multiline onChange={set('changeNotes')} />}
        <Field label="Notes (optional)" hint="Deployment advice, known conflicts or exclusions." value={m.notes} max={LIMITS.notes} multiline onChange={set('notes')} />
      </div>
      <label htmlFor="license-accepted" className="flex items-start gap-3 rounded-md border border-fluent-border p-3 text-sm text-fluent-text lg:col-span-2">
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

function policySettingCount(policy: DraftPolicy) {
  return policy.settings.reduce((sum, { settingInstance }) => sum + countInstances(settingInstance), 0);
}

function PoliciesStep({ draft, update, selected, setSelected, loadDefinitions, definitionsVersion }: {
  draft: Draft; update: Update; selected: number; setSelected: (index: number) => void; loadDefinitions: (ids: string[]) => Promise<void>; definitionsVersion: number;
}) {
  const policy = draft.policies[selected];
  const setPolicy = (change: (policy: DraftPolicy) => DraftPolicy) => update((current) => ({ ...current, policies: current.policies.map((item, index) => (index === selected ? change(item) : item)) }));
  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <aside>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-fluent-text-secondary">Policies</h2>
        <ul className="mt-2 space-y-1">
          {draft.policies.map((item, index) => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => setSelected(index)}
                aria-current={index === selected ? 'true' : undefined}
                className={`w-full rounded-md px-3 py-2 text-left text-sm ${index === selected ? 'bg-fluent-bg-alt font-semibold text-fluent-text' : 'text-fluent-text hover:bg-fluent-bg-alt'}`}
              >
                <span className="block truncate">{item.name || 'Untitled policy'}</span>
                <span className="block text-xs font-normal text-fluent-text-secondary">{COMMUNITY_PLATFORMS[item.platforms].label} · {policySettingCount(item)} settings</span>
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={`${secondaryButton} mt-3 w-full`}
          disabled={draft.policies.length >= LIMITS.policies}
          onClick={() => { update((current) => ({ ...current, policies: [...current.policies, newPolicy(policy?.platforms)] })); setSelected(draft.policies.length); }}
        >
          Add policy
        </button>
      </aside>
      {policy ? (
        <section className="min-w-0 space-y-5">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="policy-name" className="block text-sm font-semibold text-fluent-text">Policy name</label>
              <input id="policy-name" className={`${inputClass} mt-1.5`} value={policy.name} maxLength={LIMITS.policyName} onChange={(event) => setPolicy((item) => ({ ...item, name: event.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="policy-platform" className="block text-sm font-semibold text-fluent-text">Platform</label>
                <select
                  id="policy-platform"
                  className={`${inputClass} mt-1.5`}
                  value={policy.platforms}
                  onChange={(event) => {
                    const platforms = event.target.value as CommunityPlatform;
                    if (policy.settings.length && !window.confirm('Settings that do not exist for the new platform will be flagged on the Review step. Continue?')) return;
                    setPolicy((item) => ({ ...item, platforms, technologies: COMMUNITY_PLATFORMS[platforms].technologies[0] }));
                  }}
                >
                  {COMMUNITY_PLATFORM_IDS.map((id) => <option key={id} value={id}>{COMMUNITY_PLATFORMS[id].label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="policy-technologies" className="block text-sm font-semibold text-fluent-text">Technologies</label>
                <select id="policy-technologies" className={`${inputClass} mt-1.5`} value={policy.technologies} onChange={(event) => setPolicy((item) => ({ ...item, technologies: event.target.value }))}>
                  {COMMUNITY_PLATFORMS[policy.platforms].technologies.map((value) => <option key={value} value={value}>{TECHNOLOGY_LABELS[value] ?? value}</option>)}
                </select>
              </div>
            </div>
          </div>
          <div>
            <label htmlFor="policy-description" className="block text-sm font-semibold text-fluent-text">Policy description (optional)</label>
            <textarea id="policy-description" rows={2} className={`${inputClass} mt-1.5`} value={policy.description} maxLength={LIMITS.policyDescription} onChange={(event) => setPolicy((item) => ({ ...item, description: event.target.value }))} />
          </div>
          <SettingPicker policy={policy} loadDefinitions={loadDefinitions} onAdd={(settingInstance) => setPolicy((item) => ({ ...item, settings: [...item.settings, { settingInstance }] }))} />
          <div className="space-y-3" data-definitions={definitionsVersion}>
            {policy.settings.length === 0 && <p className="rounded-md border border-dashed border-fluent-border px-4 py-6 text-center text-sm text-fluent-text-secondary">No settings yet. Search the catalog above to add some.</p>}
            {policy.settings.map(({ settingInstance }, index) => (
              <div key={settingInstance.settingDefinitionId} className="rounded-lg border border-fluent-border p-4">
                <CommunitySettingEditor
                  instance={settingInstance}
                  onChange={(next) => setPolicy((item) => ({ ...item, settings: item.settings.map((entry, position) => (position === index ? { settingInstance: next } : entry)) }))}
                  onRemove={() => setPolicy((item) => ({ ...item, settings: item.settings.filter((_, position) => position !== index) }))}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              className="text-sm font-semibold text-red-600 hover:underline disabled:opacity-50"
              disabled={draft.policies.length === 1}
              onClick={() => {
                if (!window.confirm(`Delete "${policy.name}"?`)) return;
                update((current) => ({ ...current, policies: current.policies.filter((_, index) => index !== selected) }));
                setSelected(Math.max(0, selected - 1));
              }}
            >
              Delete policy
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function flags(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function SettingPicker({ policy, loadDefinitions, onAdd }: { policy: DraftPolicy; loadDefinitions: (ids: string[]) => Promise<void>; onAdd: (instance: ReturnType<typeof createInstance>) => void }) {
  const [catalog, setCatalog] = useState<EditorCatalog | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    loadEditorCatalog().then(setCatalog).catch((reason) => setError(String(reason)));
  }, []);

  const results = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!catalog || !terms.length) return [];
    const present = new Set(policy.settings.map(({ settingInstance }) => settingInstance.settingDefinitionId));
    const technologies = flags(policy.technologies);
    const matches = [];
    for (const root of catalog.roots) {
      const [id, name, category, platforms, rootTechnologies] = root;
      if (present.has(id) || !flags(platforms).includes(policy.platforms) || !flags(rootTechnologies).some((item) => technologies.includes(item))) continue;
      const haystack = `${name} ${catalog.categories[category]} ${id}`.toLowerCase();
      if (terms.every((term) => haystack.includes(term))) matches.push(root);
      if (matches.length >= 50) break;
    }
    return matches;
  }, [catalog, policy, query]);

  const add = async (id: string) => {
    setBusy(id);
    setError('');
    try {
      await loadDefinitions([id]);
      const definition = getDefinition(id);
      if (!definition) throw new Error('This setting could not be loaded.');
      onAdd(createInstance(definition, getDefinition));
      setQuery('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="rounded-lg border border-fluent-border p-4">
      <label htmlFor="setting-search" className="block text-sm font-semibold text-fluent-text">Add a setting</label>
      <p className="mt-0.5 text-xs text-fluent-text-secondary">Only settings available for {COMMUNITY_PLATFORMS[policy.platforms].label} ({TECHNOLOGY_LABELS[policy.technologies] ?? policy.technologies}) are shown.</p>
      <input id="setting-search" type="search" className={`${inputClass} mt-2`} placeholder={catalog ? 'Search settings by name, category or id' : 'Loading the settings catalog…'} disabled={!catalog} value={query} onChange={(event) => setQuery(event.target.value)} />
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      {query.trim() && catalog && (
        <ul className="mt-2 max-h-80 divide-y divide-fluent-border overflow-y-auto rounded-md border border-fluent-border">
          {results.length === 0 && <li className="px-3 py-2 text-sm text-fluent-text-secondary">No matching settings for this platform.</li>}
          {results.map(([id, name, category]) => (
            <li key={id}>
              <button type="button" disabled={!!busy} onClick={() => add(id)} className="w-full px-3 py-2 text-left hover:bg-fluent-bg-alt disabled:opacity-60">
                <span className="block text-sm text-fluent-text">{name}{busy === id ? ' — adding…' : ''}</span>
                <span className="block truncate text-xs text-fluent-text-secondary">{catalog.categories[category]}</span>
              </button>
            </li>
          ))}
        </ul>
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
