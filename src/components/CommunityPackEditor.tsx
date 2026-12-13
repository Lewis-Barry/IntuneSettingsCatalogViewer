'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { basePath } from '@/lib/basePath';
import {
  communityHref,
  communityPolicyFile,
  manifestMarkdown,
  normalizeInstance,
  parseImportedPolicy,
  policyFileName,
  PolicyFileSchema,
  type CommunityPackIndex,
  type CommunityPackVersion,
} from '@/lib/community-pack';
import { ensureDefinitions, getDefinition, loadEditorIndex } from '@/lib/community-catalog';
import { isWufbPolicyType } from '@/lib/windows-update-policy';
import {
  draftFromVersion,
  draftStorageKey,
  effectiveId,
  emptyDraft,
  newKey,
  parseDraft,
  toSubmission,
  type Draft,
  type DraftPolicy,
} from '@/lib/community-draft';
import { captureSession } from '@/lib/community-submit-client';
import type { BrowseProps } from '@/lib/data';
import CommunityPackDetailsStep, { primaryButton, secondaryButton } from './CommunityPackDetailsStep';
import type { PolicyScreen } from './CommunityPackPoliciesStep';

const loading = () => <p className="min-h-80 text-sm text-fluent-text-secondary" role="status">Loading…</p>;
const CommunityPackPoliciesStep = dynamic(() => import('./CommunityPackPoliciesStep'), { loading });
const CommunityPackReviewStep = dynamic(() => import('./CommunityPackReviewStep'), { loading });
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

async function loadDraft(source: Source, saved?: Draft): Promise<Draft> {
  const pack = source.id && `${source.id}/${source.version}`;
  let draft = saved;
  if (!draft && pack) {
    const response = await fetch(`${basePath}/community-packs/${pack}.json`, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Could not load ${source.id} ${source.version}.`);
    draft = draftFromVersion(await response.json() as CommunityPackVersion, source.mode === 'edit' ? 'edit' : 'newVersion');
  }
  if (!draft) return emptyDraft();
  await ensureDefinitions(rootIds(draft.policies), pack);
  return draft;
}

function readFile(file: File): Promise<unknown> {
  return file.text().then((text) => JSON.parse(text.replace(/^\uFEFF/, '')));
}

/** The same ZIP a published pack offers: manifest.md plus one importable JSON file per policy. */
async function downloadZip(draft: Draft) {
  if (draft.policies.some((policy) => policy.windowsUpdatePolicy && !isWufbPolicyType(policy.windowsUpdatePolicy.resourceType))) {
    throw new Error('Remove unsupported legacy Windows Update policies before downloading.');
  }
  const { strToU8, zipSync } = await import('fflate');
  const { manifest, policies: input } = toSubmission(draft, getDefinition);
  const policies = input.map((policy) => PolicyFileSchema.parse(policy));
  const files = policies.map((policy, index) => ({ ...policy, file: policyFileName(index, policy.name) }));
  const zip: Record<string, Uint8Array> = {
    'manifest.md': strToU8(manifestMarkdown({ manifest: { ...manifest, title: manifest.title.trim() || 'Untitled pack', references: manifest.references ?? [] }, policies: files })),
  };
  for (const policy of files) zip[policy.file] = strToU8(`${JSON.stringify(communityPolicyFile(policy), null, 2)}\n`);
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
  return <Editor key={storageKey} browse={browse} source={source} storageKey={storageKey} />;
}

function Editor({ browse, source, storageKey }: { browse: BrowseProps; source: Source; storageKey: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [damaged, setDamaged] = useState(false);
  // Returning from GitHub sign-in lands on the submit step. The editor renders client-side only (useSearchParams).
  const [step, setStep] = useState(() => (typeof window !== 'undefined' && /community-(session|error)=/.test(window.location.hash) ? 2 : 0));
  const [index, setIndex] = useState<CommunityPackIndex | null>(null);
  const [notice, setNotice] = useState(() => (typeof window !== 'undefined' && window.location.hash.includes('community-error=') ? 'GitHub sign-in was cancelled. Your draft is still here.' : ''));
  const [policyScreen, setPolicyScreen] = useState<PolicyScreen>({ kind: 'list' });

  useEffect(() => {
    if (window.location.hash.includes('community-session=')) captureSession();
    if (window.location.hash.includes('community-error=')) window.history.replaceState(null, '', window.location.href.split('#')[0]);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadEditorIndex().then((value) => !cancelled && setIndex(value)).catch((error) => {
      if (!cancelled) setNotice(`Could not check existing pack names and versions. ${String(error)}`);
    });
    (async () => {
      try {
        let saved: Draft | undefined;
        try {
          saved = parseDraft(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
        } catch (error) {
          if (!cancelled) setDamaged(true);
          throw error;
        }
        const next = await loadDraft(source, saved);
        if (cancelled) return;
        setDraft(next);
        if (saved) {
          const hasContent = Object.entries(saved.manifest).some(([key, value]) => key !== 'version' && value.trim())
            || saved.policies.some((policy) => (policy.name !== 'New policy' || policy.description.trim() || policy.settings.length > 0));
          const restored = `Restored your draft from ${saved.savedAt ? new Date(saved.savedAt).toLocaleString() : 'this browser'}.`;
          if (hasContent) setNotice((current) => current || restored);
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { cancelled = true; };
  }, [source, storageKey]);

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
    <CommunityPackPoliciesStep
      draft={draft}
      update={update}
      browse={browse}
      screen={policyScreen}
      setScreen={setPolicyScreen}
    />
  );
  if (policyScreen.kind !== 'list') return policiesStep;

  return (
    <div>
      <Link href="/policy-packs/community/" prefetch={false} className="text-sm text-[#0078d4] hover:underline">← Community packs</Link>
      <h1 className="mt-3 text-3xl sm:text-4xl font-semibold tracking-tight text-fluent-text">Build a community policy pack</h1>
      <p className="mt-3 max-w-3xl text-base leading-7 text-fluent-text-secondary">
        Describe the pack and add Settings Catalog or native Windows Update for Business policies. Your work is saved in this browser; nothing leaves it until you submit.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-fluent-text-secondary">
          {source.mode === 'new' && 'New community pack'}
          {source.mode === 'edit' && <>Editing <Link prefetch={false} className="text-[#0078d4] hover:underline" href={communityHref(source.id!, source.version!)}>{source.id} {source.version}</Link></>}
          {source.mode === 'newVersion' && <>New version of <Link prefetch={false} className="text-[#0078d4] hover:underline" href={communityHref(source.id!, source.version!)}>{source.id} {source.version}</Link></>}
          <span className="ml-2">· Saved in this browser</span>
        </div>
        <DraftActions
          draft={draft}
          onReplace={async (next) => {
            await ensureDefinitions(rootIds(next.policies));
            setDraft(next);
          }}
          onAddPolicies={async (policies) => {
            await ensureDefinitions(rootIds(policies));
            const normalized = policies.map((policy) => ({ ...policy, settings: policy.settings.map(({ settingInstance }) => ({ settingInstance: normalizeInstance(settingInstance, getDefinition) })) }));
            update((current) => ({ ...current, policies: [...current.policies.filter((policy) => policy.settings.length || policy.name !== 'New policy'), ...normalized] }));
            setStep(1);
          }}
          onReset={async () => {
            if (!window.confirm('Discard this draft and start again?')) return;
            try {
              const next = await loadDraft(source);
              localStorage.removeItem(storageKey);
              setNotice('');
              setDraft(next);
            } catch (error) {
              setNotice(`Could not start over. Your draft is unchanged. ${String(error)}`);
            }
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
        {step === 0 && <CommunityPackDetailsStep draft={draft} update={update} idTaken={idTaken} titleTaken={titleTaken} />}
        {step === 1 && policiesStep}
        {/* The draft is kept after submitting: submitting again updates the same pull request. */}
        {step === 2 && <CommunityPackReviewStep draft={draft} idTaken={idTaken} titleTaken={titleTaken} onDownload={download} onSubmitted={(pullRequestUrl) => update((current) => ({ ...current, pullRequestUrl }))} />}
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
      {onDiscard ? <button type="button" className={`${secondaryButton} mt-3`} onClick={onDiscard}>Discard the saved draft and start again</button>
        : <button type="button" className={`${secondaryButton} mt-3`} onClick={() => window.location.reload()}>Retry</button>}
    </div>
  );
}

// ─── Draft actions ────────────────────────────────────────────────────────────

function DraftActions({ draft, onReplace, onAddPolicies, onReset, onNotice }: {
  draft: Draft;
  onReplace: (draft: Draft) => Promise<void>;
  onAddPolicies: (policies: DraftPolicy[]) => Promise<void>;
  onReset: () => void;
  onNotice: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const importFiles = async (files: FileList) => {
    const policies: DraftPolicy[] = [];
    const messages: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const value = await readFile(file);
        const imported = parseDraft(value);
        if (imported) {
          if (window.confirm(`Replace the current draft with ${file.name}?`)) await onReplace({ ...imported, mode: draft.mode, source: draft.source });
          continue;
        }
        const policy = parseImportedPolicy(value, file.name.replace(/\.json$/i, ''));
        if (policy.windowsUpdatePolicy && !isWufbPolicyType(policy.windowsUpdatePolicy.resourceType)) {
          throw new Error('This Windows Update policy type is not supported here. Add WUfB client settings or a standard Settings Catalog policy instead.');
        }
        policies.push({ key: newKey(), ...policy });
      } catch (error) {
        messages.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (policies.length) {
      try {
        await onAddPolicies(policies);
        messages.unshift(`Imported ${policies.length} ${policies.length === 1 ? 'policy' : 'policies'}. Check them on the Review step.`);
      } catch (error) {
        messages.push(`Could not import policies. ${String(error)}`);
      }
    }
    onNotice(messages.join('\n'));
  };
  return (
    <div className="flex flex-wrap gap-2">
      <input ref={input} type="file" accept=".json,application/json" multiple className="hidden" onChange={(event) => { if (event.target.files?.length) importFiles(event.target.files); event.target.value = ''; }} />
      <button type="button" className={secondaryButton} onClick={() => input.current?.click()} title="Import a saved draft or Settings Catalog policy">Import…</button>
      <button type="button" className={secondaryButton} onClick={() => download(`${effectiveId(draft) || 'community-pack'}-draft.json`, draft)} title="One file holding the whole draft. Use Import to open it in this editor again; it cannot be imported into Intune.">Save draft file</button>
      <button type="button" className={secondaryButton} disabled={!draft.policies.length || draft.policies.some((policy) => policy.windowsUpdatePolicy && !isWufbPolicyType(policy.windowsUpdatePolicy.resourceType))} onClick={async () => {
        try {
          await downloadZip(draft);
        } catch (error) {
          onNotice(error instanceof Error ? error.message : String(error));
        }
      }} title="Download Settings Catalog and native WUfB policy files for Intune Management">Download ZIP</button>
      <button type="button" className={secondaryButton} onClick={onReset}>Start over</button>
    </div>
  );
}
