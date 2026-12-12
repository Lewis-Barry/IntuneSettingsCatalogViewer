'use client';

import { useEffect, useMemo, useState } from 'react';
import { LIMITS, SubmissionSchema, validatePack, type Issue } from '@/lib/community-pack';
import { getDefinition } from '@/lib/community-catalog';
import { toSubmission, type Draft, type DraftPolicy } from '@/lib/community-draft';
import { isWufbPolicyType } from '@/lib/windows-update-policy';
import { COMMUNITY_API, captureSession, currentUser, getSession, signIn, signOut, submitPack, type CommunityUser } from '@/lib/community-submit-client';
import { primaryButton } from './CommunityPackDetailsStep';

export function settingName(id?: string) {
  if (!id) return '';
  return getDefinition(id)?.displayName || id;
}

export default function CommunityPackReviewStep({ draft, definitionsVersion, idTaken, titleTaken, onDownload, onSubmitted }: {
  draft: Draft;
  definitionsVersion: number;
  idTaken: boolean;
  titleTaken: boolean;
  onDownload: (name: string, value: unknown) => void;
  onSubmitted: (pullRequestUrl: string) => void;
}) {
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
    draft.policies.forEach((policy, index) => {
      if (policy.windowsUpdatePolicy && !isWufbPolicyType(policy.windowsUpdatePolicy.resourceType)) {
        list.push({
          level: 'error',
          policy: index,
          message: 'This saved Windows Update policy type cannot be authored here. Remove it and recreate it as a WUfB client policy or Settings Catalog policy.',
        });
      }
    });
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
      <SubmitPanel submission={submission} disabled={errors.length > 0} previousUrl={draft.pullRequestUrl} onDownload={onDownload} onSubmitted={onSubmitted} />
    </div>
  );
}

function SubmitPanel({ submission, disabled, previousUrl, onDownload, onSubmitted }: {
  submission: ReturnType<typeof toSubmission>;
  disabled: boolean;
  previousUrl?: string;
  onDownload: (name: string, value: unknown) => void;
  onSubmitted: (pullRequestUrl: string) => void;
}) {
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
          <button type="button" className={`${primaryButton} mt-4 w-full`} disabled={disabled} onClick={() => onDownload(`${submission.manifest.id}-${submission.manifest.version}-submission.json`, submission)}>Download submission</button>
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
