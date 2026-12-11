'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { strToU8, zipSync } from 'fflate';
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
  deploymentKind,
  policyKind,
  isRedirect,
  manifestMarkdown,
  normalizeInstance,
  parseImportedPolicy,
  policyFileName,
  policyTechnologies,
  referencedIds,
  validatePack,
  validatePolicy,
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
  newKey,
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
import type { SettingInstance } from '@/lib/export-schemas';
import { groupBy } from '@/lib/group-by';
import { pillClass } from '@/lib/pill';
import PolicySettingTree from './PolicySettingTree';
import { PLATFORM_ICONS } from './PlatformIcons';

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

/** The same ZIP a published pack offers: manifest.md plus one importable JSON file per policy. */
function downloadZip(draft: Draft) {
  const { manifest, policies } = toSubmission(draft, getDefinition);
  const files = policies.map((policy, index) => ({ ...policy, file: policyFileName(index, policy.name) }));
  const zip: Record<string, Uint8Array> = {
    'manifest.md': strToU8(manifestMarkdown({ manifest: { ...manifest, title: manifest.title.trim() || 'Untitled pack', references: manifest.references ?? [] }, policies: files })),
  };
  for (const { file, ...policy } of files) zip[file] = strToU8(`${JSON.stringify(policy, null, 2)}\n`);
  download(`${manifest.id || 'community-pack'}${manifest.version ? `-${manifest.version}` : ''}.zip`, new Blob([zipSync(zip, { level: 6 }) as BlobPart], { type: 'application/zip' }));
}

function download(name: string, value: unknown) {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CommunityPackEditor({ browse }: { browse: BrowseProps }) {
  const params = useSearchParams();
  const source = useMemo(() => {
    if (!params) throw new Error('Community pack editor search parameters are unavailable');
    return parseSource(new URLSearchParams(params.toString()));
  }, [params]);
  const storageKey = draftStorageKey(source.mode, source.id ? { id: source.id, version: source.version! } : undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [damaged, setDamaged] = useState(false);
  // Returning from GitHub sign-in lands on the submit step. The editor renders client-side only (useSearchParams).
  const [step, setStep] = useState(() => (typeof window !== 'undefined' && /community-(session|error)=/.test(window.location.hash) ? 2 : 0));
  const [definitionsVersion, setDefinitionsVersion] = useState(0);
  const [index, setIndex] = useState<CommunityPackIndex | null>(null);
  const [notice, setNotice] = useState(() => (typeof window !== 'undefined' && window.location.hash.includes('community-error=') ? 'GitHub sign-in was cancelled. Your draft is still here.' : ''));
  const [policyScreen, setPolicyScreen] = useState<Screen>({ kind: 'list' });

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
    if (window.location.hash.includes('community-error=')) window.history.replaceState(null, '', window.location.href.split('#')[0]);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let saved: Draft | undefined;
        try {
          saved = parseDraft(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
        } catch (error) {
          if (!cancelled) setDamaged(true);
          throw error;
        }
        if (saved) {
          if (cancelled) return;
          setDraft(saved);
          const hasContent = Object.entries(saved.manifest).some(([key, value]) => key !== 'version' && value.trim())
            || saved.policies.some((policy) => (policy.name !== 'New policy' || policy.description.trim() || policy.settings.length > 0));
          const restored = `Restored your draft from ${saved.savedAt ? new Date(saved.savedAt).toLocaleString() : 'this browser'}.`;
          if (hasContent) setNotice((current) => current || restored);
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
        setNotice('This browser could not save the draft. Use Save draft file to keep a copy.');
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [draft, storageKey]);

  const update = useCallback((change: (draft: Draft) => Draft) => setDraft((current) => (current ? change(current) : current)), []);

  if (loadError) {
    // Only a damaged saved draft offers the discard: a network error must not cost someone a good draft.
    return <ErrorPanel message={loadError} onDiscard={damaged ? () => { localStorage.removeItem(storageKey); window.location.reload(); } : undefined} />;
  }
  if (!draft) {
    return <p className="mt-8 text-sm text-fluent-text-secondary">Loading the editor…</p>;
  }

  const existing = index?.packs.find((pack) => pack.id === (source.id ?? effectiveId(draft)));
  const latest = existing?.versions[0]?.version;
  const idTaken = source.mode === 'new' && !!existing;
  // Titles label packs on the Combine page, so two packs cannot share one.
  const title = draft.manifest.title.trim().toLowerCase();
  const titleTaken = !!title && !!index?.packs.some((pack) => pack.id !== existing?.id && pack.title.toLowerCase() === title);

  const policiesStep = (
    <PoliciesStep
      draft={draft}
      update={update}
      browse={browse}
      loadDefinitions={loadDefinitions}
      definitionsVersion={definitionsVersion}
      screen={policyScreen}
      setScreen={setPolicyScreen}
    />
  );
  if (policyScreen.kind !== 'list') return policiesStep;

  return (
    <div>
      <Link href="/policy-packs/community/" className="text-sm text-[#0078d4] hover:underline">← Community packs</Link>
      <h1 className="mt-3 text-3xl sm:text-4xl font-semibold tracking-tight text-fluent-text">Build a community policy pack</h1>
      <p className="mt-3 max-w-3xl text-base leading-7 text-fluent-text-secondary">
        Describe the pack, add Settings Catalog policies and choose their values, then submit it for review.
        Your work is saved in this browser as you go. Nothing leaves the browser until you submit.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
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
        {step === 0 && <DetailsStep draft={draft} update={update} idTaken={idTaken} titleTaken={titleTaken} />}
        {step === 1 && policiesStep}
        {/* The draft is kept after submitting: submitting again updates the same pull request. */}
        {step === 2 && <ReviewStep draft={draft} definitionsVersion={definitionsVersion} idTaken={idTaken} titleTaken={titleTaken} onSubmitted={(pullRequestUrl) => update((current) => ({ ...current, pullRequestUrl }))} />}
      </div>
      <div className="mt-8 flex justify-between">
        <button type="button" className={secondaryButton} disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
        {step < STEPS.length - 1 && <button type="button" className={primaryButton} onClick={() => setStep(step + 1)}>Next: {STEPS[step + 1]}</button>}
      </div>
    </div>
  );
}

function ErrorPanel({ message, onDiscard }: { message: string; onDiscard?: () => void }) {
  return (
    <div className="mt-8 rounded-lg border border-red-500/50 px-5 py-4 text-sm text-fluent-text">
      <p className="font-semibold">The editor could not start.</p>
      <p className="mt-1 whitespace-pre-line text-fluent-text-secondary">{message}</p>
      {onDiscard && <button type="button" className={`${secondaryButton} mt-3`} onClick={onDiscard}>Discard the saved draft and start again</button>}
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
        policies.push({ key: newKey(), ...policy });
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
      <button type="button" className={secondaryButton} onClick={() => download(`${effectiveId(draft) || 'community-pack'}-draft.json`, draft)} title="One file holding the whole draft. Use Import to open it in this editor again; it cannot be imported into Intune.">Save draft file</button>
      <button type="button" className={secondaryButton} disabled={!draft.policies.length} onClick={() => downloadZip(draft)} title="A ZIP with manifest.md and one JSON file per policy, each ready to import into Intune as its own policy">Download ZIP</button>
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

function DetailsStep({ draft, update, idTaken, titleTaken }: { draft: Draft; update: Update; idTaken: boolean; titleTaken: boolean }) {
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
      {titleTaken && <p className="text-xs text-red-600">Another community pack already uses this name. Choose a different name.</p>}
      <div>
        <Field
          label="Pack ID"
          id="field-pack-id"
          mono
          value={effectiveId(draft)}
          max={50}
          placeholder="cyber-essentials"
          disabled={draft.mode !== 'new'}
          hint={draft.mode === 'new' ? 'Suggested from the name. Used in the URL and shared by every version; it cannot change after publishing.' : undefined}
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
const smallEdit = 'inline-flex min-h-8 items-center justify-center rounded-md bg-amber-500 px-3 text-xs font-semibold text-black hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue';
const chevron = <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>;
// The catalog browser's platform filter names Android Enterprise "android"; the others match.
const BROWSER_PLATFORM: Record<CommunityPlatform, string> = { windows10: 'windows10', macOS: 'macOS', iOS: 'iOS', androidEnterprise: 'android', aosp: 'aosp', linux: 'linux', tvOS: 'tvOS', visionOS: 'visionOS' };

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

type Screen = { kind: 'list' } | { kind: 'basics'; index: number; policy: DraftPolicy } | { kind: 'settings'; index: number };

function PoliciesStep({ draft, update, loadDefinitions, definitionsVersion, browse, screen, setScreen }: {
  draft: Draft; update: Update; loadDefinitions: (ids: string[]) => Promise<void>; definitionsVersion: number; browse: BrowseProps;
  screen: Screen; setScreen: (screen: Screen) => void;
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
                  {policies.map(({ policy, index }) => (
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

// ─── Step 3: review and submit ────────────────────────────────────────────────

function settingName(id?: string) {
  if (!id) return '';
  return getDefinition(id)?.displayName || id;
}

function ReviewStep({ draft, definitionsVersion, idTaken, titleTaken, onSubmitted }: { draft: Draft; definitionsVersion: number; idTaken: boolean; titleTaken: boolean; onSubmitted: (pullRequestUrl: string) => void }) {
  // definitionsVersion: technologies are derived from the definitions once their buckets arrive.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const submission = useMemo(() => toSubmission(draft, getDefinition), [draft, definitionsVersion]);
  const issues = useMemo(() => {
    const list: Issue[] = [];
    const fieldNames: Record<string, string> = {
      id: 'Pack ID', title: 'Name', version: 'Version', edition: 'Edition', description: 'Description',
      references: 'References', notes: 'Deployment notes', changeNotes: 'What changed?',
      justification: 'Why should this pack be added?', licenseAccepted: 'License', policies: 'Policies',
      name: 'Name', platforms: 'Platform', technologies: 'Technology', settings: 'Settings', source: 'Source pack',
    };
    const parsed = SubmissionSchema.safeParse(submission);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const [first, position, field] = issue.path;
        const where = first === 'policies' && typeof position === 'number'
          ? `Policy ${position + 1}${field ? ` ${fieldNames[String(field)] ?? String(field)}` : ''}`
          : issue.path.filter((part) => part !== 'manifest').map((part) => fieldNames[String(part)] ?? String(part)).join(' ');
        list.push({ level: 'error', message: `${where ? `${where}: ` : ''}${issue.message}` });
      }
    }
    if (idTaken) list.push({ level: 'error', message: 'A community pack with this id already exists.' });
    if (titleTaken) list.push({ level: 'error', message: 'Another community pack already uses this name.' });
    const bytes = new TextEncoder().encode(JSON.stringify(submission)).length;
    if (bytes > LIMITS.submissionBytes) list.push({ level: 'error', message: `The pack is too large (${Math.round(bytes / 1000)} KB, limit ${LIMITS.submissionBytes / 1000} KB).` });
    list.push(...validatePack(submission.policies as DraftPolicy[], getDefinition));
    return list;
    // definitionsVersion re-runs validation once catalog buckets arrive
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submission, idTaken, titleTaken, definitionsVersion]);
  const errors = issues.filter((issue) => issue.level === 'error');

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section aria-label="Pack summary" className="min-w-0">
        <dl className="grid gap-4 rounded-lg border border-fluent-border bg-fluent-bg-alt p-4 text-sm sm:grid-cols-[minmax(0,1fr)_5rem_minmax(0,1fr)]">
          <div className="min-w-0">
            <dt className="text-fluent-text-secondary">Name</dt>
            <dd className="mt-1 break-words font-semibold text-fluent-text">{draft.manifest.title.trim() || 'Untitled pack'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-fluent-text-secondary">Version</dt>
            <dd className="mt-1 break-words font-semibold text-fluent-text">{draft.manifest.version.trim() || 'Not specified'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-fluent-text-secondary">Edition</dt>
            <dd className="mt-1 break-words font-semibold text-fluent-text">{draft.manifest.edition.trim() || 'Not specified'}</dd>
          </div>
        </dl>
        <section aria-labelledby="community-validation-heading" className="mt-6 overflow-hidden rounded-lg border border-fluent-border">
          <h2 id="community-validation-heading" className="bg-fluent-bg-alt px-4 py-3 text-sm font-semibold text-fluent-text">Validation checks</h2>
          {issues.length === 0 ? (
            <div role="status" className="grid gap-1 border-t border-fluent-border px-4 py-3 text-sm sm:grid-cols-[4rem_minmax(0,1fr)]">
              <span className="font-semibold text-fluent-success">Passed</span>
              <p className="text-fluent-text">Everything checks out against the current settings catalog.</p>
            </div>
          ) : (
            <ul className="divide-y divide-fluent-border border-t border-fluent-border">
              {issues.map((issue, index) => (
                <li key={index} className={`grid gap-1 border-l-2 px-4 py-3 text-sm sm:grid-cols-[4rem_minmax(0,1fr)] ${issue.level === 'error' ? 'border-l-fluent-error' : 'border-l-fluent-warning'}`}>
                  <span className={`font-semibold ${issue.level === 'error' ? 'text-fluent-error' : 'text-fluent-warning'}`}>{issue.level === 'error' ? 'Error' : 'Warning'}</span>
                  <p className="min-w-0 break-words text-fluent-text">
                    {issue.policy !== undefined ? `Policy ${issue.policy + 1}, ` : ''}{issue.settingId ? `${settingName(issue.settingId)}: ` : ''}{issue.message}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>
      <SubmitPanel submission={submission} disabled={errors.length > 0} previousUrl={draft.pullRequestUrl} onSubmitted={onSubmitted} />
    </div>
  );
}

function SubmitPanel({ submission, disabled, previousUrl, onSubmitted }: { submission: ReturnType<typeof toSubmission>; disabled: boolean; previousUrl?: string; onSubmitted: (pullRequestUrl: string) => void }) {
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
      onSubmitted(result.pullRequestUrl);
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
          If the reviewer asks for changes, edit this draft and submit again to update it.
        </p>
      ) : user ? (
        <>
          <p className="mt-3 text-sm text-fluent-text">Signed in as <strong>@{user.login}</strong>. <button type="button" className="text-[#0078d4] hover:underline" onClick={() => { signOut(); setUser(null); }}>Sign out</button></p>
          {previousUrl && <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">You already submitted this draft as a <a className="font-semibold text-[#0078d4] hover:underline" href={previousUrl} target="_blank" rel="noreferrer">pull request</a>. While it is open, submitting again updates it.</p>}
          <button type="button" className={`${primaryButton} mt-4 w-full`} disabled={disabled || state.status === 'busy'} onClick={submit}>{state.status === 'busy' ? 'Submitting…' : previousUrl ? 'Update pull request' : 'Submit pull request'}</button>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">Sign in with GitHub so the reviewer knows who submitted the pack. Your draft stays saved in this browser.</p>
          <button type="button" className={`${primaryButton} mt-4 w-full`} onClick={signIn}>Sign in with GitHub</button>
        </>
      )}
      {disabled && state.status !== 'done' && <p className="mt-3 text-xs text-fluent-error">Fix the errors before submitting.</p>}
      {state.status === 'error' && <p className="mt-3 whitespace-pre-line text-sm text-fluent-error" role="alert">{state.message}</p>}
    </aside>
  );
}
