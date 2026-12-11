'use client';

import type React from 'react';
import { COMMUNITY_LICENSE, LIMITS, MIN_LENGTH } from '@/lib/community-pack';
import { effectiveId, type Draft } from '@/lib/community-draft';

export const inputClass = 'w-full rounded-md border border-fluent-border bg-fluent-bg px-3 py-2 text-sm text-fluent-text focus:border-[#0078d4] focus:outline-none';
export const primaryButton = 'inline-flex min-h-10 items-center justify-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50';
export const secondaryButton = 'inline-flex min-h-10 items-center justify-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:cursor-not-allowed disabled:opacity-50';

export type DraftUpdate = (change: (draft: Draft) => Draft) => void;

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

export default function CommunityPackDetailsStep({ draft, update, idTaken, titleTaken }: {
  draft: Draft; update: DraftUpdate; idTaken: boolean; titleTaken: boolean;
}) {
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
