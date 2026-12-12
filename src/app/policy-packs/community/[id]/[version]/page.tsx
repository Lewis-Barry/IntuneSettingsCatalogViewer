import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { basePath } from '@/lib/basePath';
import { getCategoryById, loadSettings } from '@/lib/data';
import { isWrapperGroup, relabelWrapper } from '@/lib/community-catalog';
import { buildChildren } from '@/lib/custom-baseline-settings';
import { SettingInstanceSchema } from '@/lib/export-schemas';
import { loadCommunityPacks } from '@/lib/community-data';
import { COMMUNITY_PLATFORMS, communityDirectory, editorHref, validatePack } from '@/lib/community-pack';
import { WINDOWS_UPDATE_POLICY_TYPES } from '@/lib/windows-update-policy';
import { AuthorLine } from '@/components/CommunityPackGrid';
import CommunityPackDiscussion from '@/components/CommunityPackDiscussion';
import PackVersionSelect from '@/components/PackVersionSelect';
import PolicySettingTree from '@/components/PolicySettingTree';

type Params = { id: string; version: string };

// Static export needs at least one path; the sentinel renders a 404.
const EMPTY = { id: 'none', version: 'none' };

export function generateStaticParams(): Params[] {
  const params = loadCommunityPacks().flatMap((pack) => pack.versions.map(({ manifest }) => ({ id: pack.id, version: manifest.version })));
  return params.length ? params : [EMPTY];
}

function find({ id, version }: Params) {
  const pack = loadCommunityPacks().find((item) => item.id === id);
  const entry = pack?.versions.find((item) => item.manifest.version === version);
  return pack && entry ? { pack, entry } : undefined;
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const found = find(await params);
  if (!found) return { title: 'Community policy pack — Intune Settings Catalog Viewer' };
  const { manifest } = found.entry;
  return { title: `${manifest.title} ${manifest.version} — Community policy pack`, description: manifest.description };
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue">{title}</h2>
      <div className="mt-2 whitespace-pre-line text-sm leading-6 text-fluent-text">{children}</div>
    </section>
  );
}

export default async function CommunityPackPage({ params }: { params: Promise<Params> }) {
  const found = find(await params);
  if (!found) notFound();
  const { pack, entry } = found;
  const { manifest } = entry;
  const latest = pack.versions[0].manifest.version === manifest.version;
  const settings = loadSettings();
  const definitions = new Map(settings.map((setting) => [setting.id, setting]));
  // Warnings (such as a setting shared by two policies) were already true at approval; only errors mean drift.
  const drift = validatePack(entry.policies, (id) => definitions.get(id)).filter((issue) => issue.level === 'error');
  // Same labels as the editor: a top-level wrapper group shows its category name, not "Provider ID".
  for (const { settingInstance } of entry.policies.flatMap((policy) => policy.settings)) {
    const definition = definitions.get(settingInstance.settingDefinitionId);
    if (definition && isWrapperGroup(definition)) definitions.set(definition.id, relabelWrapper(definition, getCategoryById(definition.categoryId)?.displayName));
  }
  const lookup = { baselines: definitions, settings: new Map() };
  const policies = entry.policies.map((policy) => {
    const instances = policy.settings.map(({ settingInstance }) => SettingInstanceSchema.parse(settingInstance));
    return { ...policy, tree: buildChildren(lookup, instances).children ?? [] };
  });
  const totalSettings = manifest.policies.reduce((sum, policy) => sum + policy.settingCount, 0);
  const windowsUpdateCount = policies.filter((policy) => policy.windowsUpdatePolicy).length;
  const versions = pack.versions.map(({ manifest: item }) => ({ version: item.version, directory: item.version }));

  return (
    <div className="max-w-5xl mx-auto px-[16px] sm:px-[24px] py-6 sm:py-8">
      <Link href="/policy-packs/community/" className="text-sm font-medium text-fluent-blue hover:underline">← Community policy packs</Link>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-fluent-text-secondary">Community pack{manifest.edition ? ` · ${manifest.edition}` : ''}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-fluent-text break-words">{manifest.title}</h1>
          <p className="mt-1 text-sm text-fluent-text-secondary">{manifest.description}</p>
          <p className="mt-1 text-sm text-fluent-text-secondary">
            {policies.length} {policies.length === 1 ? 'policy' : 'policies'} · {totalSettings} {totalSettings === 1 ? 'setting' : 'settings'}
            {windowsUpdateCount ? ` · ${windowsUpdateCount} Windows update ${windowsUpdateCount === 1 ? 'policy' : 'policies'}` : ''}
            {' · '}{manifest.platforms.map((platform) => COMMUNITY_PLATFORMS[platform].label).join(', ')}
          </p>
          <p className="mt-1 text-sm text-fluent-text-secondary"><AuthorLine authors={manifest.authors} contributors={manifest.contributors} /></p>
        </div>
        <div className="flex max-w-full flex-wrap items-end gap-2">
          <PackVersionSelect versions={versions} selected={manifest.version} hrefBase={`/policy-packs/community/${pack.id}/`} />
          <a href={`${basePath}/policy-pack-downloads/${communityDirectory(pack.id, manifest.version)}.zip`} download className="inline-flex min-h-10 items-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe]">Download</a>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {latest ? (
          <Link href={editorHref('edit', pack.id, manifest.version)} className="inline-flex min-h-10 items-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt">Edit</Link>
        ) : (
          <span className="inline-flex min-h-10 items-center text-sm text-fluent-text-secondary">Only the latest version can be edited.</span>
        )}
        <Link href={editorHref('from', pack.id, manifest.version)} className="inline-flex min-h-10 items-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt">Create new version from this</Link>
        <CommunityPackDiscussion id={pack.id} title={manifest.title} version={manifest.version} />
      </div>
      {drift.length > 0 && (
        <div className="mt-6 rounded-lg border border-amber-500/50 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          <p className="font-semibold">The settings catalog has changed since this pack was approved</p>
          <ul className="mt-2 space-y-1 break-words">{drift.slice(0, 20).map((issue, index) => <li key={index}>{issue.policy !== undefined ? `${policies[issue.policy]?.name}: ` : ''}{issue.message}</li>)}</ul>
          {drift.length > 20 && <p className="mt-1">…and {drift.length - 20} more.</p>}
        </div>
      )}
      {manifest.changeNotes && <Section title={`What changed in ${manifest.version}`}>{manifest.changeNotes}</Section>}
      {manifest.basedOn && (
        <Section title="Based on">
          <Link href={`/policy-packs/community/${manifest.basedOn.id}/${manifest.basedOn.version}/`} className="text-fluent-blue hover:underline">{manifest.basedOn.id} {manifest.basedOn.version}</Link>
        </Section>
      )}
      {manifest.notes && <Section title="Notes">{manifest.notes}</Section>}
      <Section title="License">{manifest.license}</Section>
      {manifest.references.length > 0 && (
        <Section title="References">
          <ul className="list-disc space-y-1 pl-5">{manifest.references.map((url) => <li key={url} className="break-all"><a href={url} rel="noopener noreferrer nofollow" target="_blank" className="text-fluent-blue hover:underline">{url}</a></li>)}</ul>
        </Section>
      )}
      <h2 className="mt-8 text-lg font-semibold text-fluent-text">Policies and settings</h2>
      <p className="mt-1 text-sm text-fluent-text-secondary">Expand a policy to see its settings and configured values. Windows update policy exports omit assignments, status data and tenant identifiers.</p>
      <div className="mt-3 overflow-hidden rounded-lg border border-fluent-border-strong">
        {policies.map((policy) => (
          <details key={policy.file} className="group border-b border-fluent-border-strong last:border-b-0">
            <summary className="flex min-h-11 cursor-pointer list-none items-start gap-3 bg-fluent-bg-alt px-4 py-2.5 text-fluent-text hover:bg-fluent-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue [&::-webkit-details-marker]:hidden">
              <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
              <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 text-sm font-semibold break-words">{policy.name}</span>
                <span className="text-xs text-fluent-text-secondary sm:ml-auto">
                  {COMMUNITY_PLATFORMS[policy.platforms].label}
                  {policy.windowsUpdatePolicy
                    ? ` · ${WINDOWS_UPDATE_POLICY_TYPES[policy.windowsUpdatePolicy.resourceType]}`
                    : `${policy.templateReference?.templateDisplayName ? ` · ${policy.templateReference.templateDisplayName} template` : ''} · ${policy.tree.length} top-level ${policy.tree.length === 1 ? 'setting' : 'settings'}`}
                </span>
              </span>
            </summary>
            <div className="border-t border-fluent-border-strong bg-fluent-bg px-4 pb-1">
              {policy.description && <p className="pt-3 text-sm text-fluent-text-secondary whitespace-pre-line">{policy.description}</p>}
              {policy.windowsUpdatePolicy ? (
                <pre className="mt-3 max-h-[36rem] overflow-auto rounded-md border border-fluent-border bg-fluent-bg-alt p-3 text-xs leading-5 text-fluent-text" aria-label="Sanitized Windows update Graph policy JSON">
                  {JSON.stringify(policy.windowsUpdatePolicy.graphPolicy, null, 2)}
                </pre>
              ) : (
                <>
                  <div className="hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 border-b border-fluent-border-strong py-2 text-xs font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue sm:grid">
                    <span>Setting</span><span>Configured value</span>
                  </div>
                  <PolicySettingTree settings={policy.tree} />
                </>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
