import * as fs from 'node:fs';
import * as path from 'node:path';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { basePath } from '@/lib/basePath';
import { loadSettings } from '@/lib/data';
import { buildChildren } from '@/lib/custom-baseline-settings';
import { SettingInstanceSchema } from '@/lib/export-schemas';
import type { BaselineSetting, BaselineShard } from '@/lib/baseline-types';
import PackVersionSelect from '@/components/PackVersionSelect';

type PackEntry = { baseline: string; version: string; directory: string; included: number };
type PackReport = {
  templateId: string;
  policyDetails: Array<{ file: string; scope: string; note?: string }>;
  exceptions: Array<{ id: string; reason: string; parentId?: string }>;
};

const root = path.join(process.cwd(), 'baseline-packs');
function entries(): PackEntry[] {
  const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')) as { status: string; baselines: PackEntry[] };
  if (index.status !== 'ready') throw new Error('Policy packs are not ready.');
  return index.baselines;
}

export function generateStaticParams() {
  return entries().map(({ directory }) => ({ directory }));
}

function SettingTree({ settings }: { settings: BaselineSetting[] }) {
  return (
    <ul className="divide-y divide-fluent-border">
      {settings.map((setting, index) => (
        <li key={`${setting.settingDefinitionId}-${index}`} className="py-2">
          <div className="grid gap-1 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] sm:gap-4">
            <span className="min-w-0 text-sm text-fluent-text break-words">{setting.displayName}</span>
            {setting.value !== undefined && <span className="min-w-0 text-sm font-semibold text-fluent-text break-words">{setting.value || '(empty)'}</span>}
          </div>
          {setting.children?.length ? <div className="mt-1 border-l-2 border-fluent-blue pl-3"><SettingTree settings={setting.children} /></div> : null}
        </li>
      ))}
    </ul>
  );
}

export default async function PolicyPackPage({ params }: { params: Promise<{ directory: string }> }) {
  const { directory } = await params;
  const all = entries();
  const entry = all.find((item) => item.directory === directory);
  if (!entry) notFound();
  const report = JSON.parse(fs.readFileSync(path.join(root, 'reports', `${directory}.json`), 'utf8')) as PackReport;
  const baseline = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'baselines', `${report.templateId}.json`), 'utf8')) as BaselineShard;
  const lookup = {
    baselines: new Map(loadSettings().map((setting) => [setting.id, setting])),
    settings: new Map(baseline.settings.map((setting) => [setting.settingDefinitionId, setting])),
  };
  const policies = report.policyDetails.map((detail) => {
    const policy = JSON.parse(fs.readFileSync(path.join(root, directory, detail.file), 'utf8')) as { name: string; settings: Array<{ settingInstance: unknown }> };
    const instances = policy.settings.map(({ settingInstance }) => SettingInstanceSchema.parse(settingInstance));
    return { ...detail, name: policy.name, settings: buildChildren(lookup, instances).children ?? [] };
  });
  const versions = all.filter((item) => item.baseline === entry.baseline);

  return (
    <div className="max-w-5xl mx-auto px-[16px] sm:px-[24px] py-6 sm:py-8">
      <Link href="/policy-packs/" className="text-sm font-medium text-fluent-blue hover:underline">← All policy packs</Link>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-fluent-text">{entry.baseline}</h1>
          <p className="mt-1 text-sm text-fluent-text-secondary">{policies.length} {policies.length === 1 ? 'policy' : 'policies'} · {entry.included} top-level {entry.included === 1 ? 'setting' : 'settings'}</p>
        </div>
        <div className="flex max-w-full flex-wrap items-end gap-2">
          <PackVersionSelect versions={versions} selected={directory} />
          <a href={`${basePath}/policy-pack-downloads/${directory}.zip`} download className="inline-flex min-h-10 items-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe]">Download</a>
        </div>
      </div>
      {report.exceptions.length > 0 && (
        <div className="mt-6 rounded-lg border border-amber-500/50 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          <p className="font-semibold">{report.exceptions.length} exception{report.exceptions.length === 1 ? '' : 's'} — pack incomplete</p>
          <ul className="mt-2 space-y-2 break-words">{report.exceptions.map((exception) => <li key={`${exception.parentId ?? ''}:${exception.id}`}>{exception.id}: {exception.reason}</li>)}</ul>
        </div>
      )}
      <h2 className="mt-6 text-lg font-semibold text-fluent-text">Policies and settings</h2>
      <p className="mt-1 text-sm text-fluent-text-secondary">Expand a policy to see its settings and configured values.</p>
      <div className="mt-3 overflow-hidden rounded-lg border border-fluent-border-strong">
        {policies.map((policy) => (
          <details key={policy.file} className="group border-b border-fluent-border-strong last:border-b-0">
            <summary className="flex min-h-11 cursor-pointer list-none items-start gap-3 bg-fluent-bg-alt px-4 py-2.5 text-fluent-text hover:bg-fluent-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue [&::-webkit-details-marker]:hidden">
              <svg aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-fluent-text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
              <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 text-sm font-semibold break-words">{policy.name}</span>
                <span className="grid w-full min-w-0 grid-cols-[minmax(0,6rem)_minmax(0,10rem)] gap-x-2 text-xs text-fluent-text-secondary sm:ml-auto sm:w-auto sm:shrink-0">
                  <span>{policy.scope} scope</span>
                  <span>{policy.settings.length} top-level {policy.settings.length === 1 ? 'setting' : 'settings'}</span>
                </span>
              </span>
            </summary>
            <div className="border-t border-fluent-border-strong bg-fluent-bg px-4 pb-1">
              {policy.note && <p className="pt-3 text-sm text-fluent-text-secondary">{policy.note}</p>}
              <div className="hidden grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4 border-b border-fluent-border-strong py-2 text-xs font-semibold uppercase tracking-wide text-[#005a9e] dark:text-fluent-blue sm:grid">
                <span>Setting</span><span>Configured value</span>
              </div>
              <SettingTree settings={policy.settings} />
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
