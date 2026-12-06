import * as fs from 'node:fs';
import * as path from 'node:path';
import Link from 'next/link';
import type { Metadata } from 'next';
import PolicyPackGrid, { type PolicyPack } from '@/components/PolicyPackGrid';

export const metadata: Metadata = {
  title: 'Policy Packs — Intune Settings Catalog Viewer',
  description: 'Download Microsoft security baselines as manageable Intune policy packs.',
};

export const dynamic = 'force-static';

type PackEntry = { baseline: string; version: string; directory: string; included: number; exceptions: number };
type PackReport = { policies: string[]; exceptions: Array<{ id: string; reason: string; parentId?: string }> };

function packOrder(name: string): number {
  if (name.includes('Windows 10 and later')) return 0;
  if (name === 'Windows 365 Security Baseline') return 1;
  if (name.includes('Windows 365 for Agents')) return 2;
  if (name.includes('Local AI Agent')) return 2.5;
  if (name.includes('Microsoft Defender')) return 3;
  if (name.includes('Microsoft Edge')) return 4;
  if (name.includes('Microsoft 365 Apps')) return 5;
  if (name.startsWith('Standard') && name.includes('HoloLens')) return 6;
  if (name.startsWith('Advanced') && name.includes('HoloLens')) return 7;
  return 8;
}

export default function PolicyPacksPage() {
  const root = path.join(process.cwd(), 'baseline-packs');
  const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')) as { status: string; baselines: PackEntry[] };
  if (index.status !== 'ready') throw new Error('Policy packs are not ready.');
  const packs = new Map<string, PolicyPack>();
  for (const entry of index.baselines) {
    const report = JSON.parse(fs.readFileSync(path.join(root, 'reports', `${entry.directory}.json`), 'utf8')) as PackReport;
    if (!packs.has(entry.baseline)) packs.set(entry.baseline, { name: entry.baseline, versions: [] });
    packs.get(entry.baseline)!.versions.push({
      version: entry.version,
      directory: entry.directory,
      settings: entry.included,
      policies: report.policies.length,
      exceptions: report.exceptions,
    });
  }

  return (
    <div className="max-w-7xl mx-auto px-[16px] sm:px-[24px] py-8 sm:py-12">
      <p className="text-xs font-semibold tracking-[0.12em] uppercase text-fluent-blue">Microsoft security baselines</p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-fluent-text">Policy Packs</h1>
        <Link href="/policy-packs/combine/" className="inline-flex min-h-10 items-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe]">
          Deploy multiple packs without conflicts
        </Link>
      </div>
      <div className="max-w-3xl">
        <p className="mt-4 text-base leading-7 text-fluent-text-secondary">
          Microsoft&apos;s security baselines, broken into manageable Settings Catalog and Endpoint Security policies.
          Download a pack and import its unassigned policies with{' '}
          <a className="text-fluent-blue hover:underline" href="https://github.com/Micke-K/IntuneManagement" target="_blank" rel="noopener noreferrer">Intune Management by Micke K</a>.
        </p>
        <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">
          Packs are regenerated during the daily baseline refresh. New settings are grouped automatically; any that cannot be converted safely are flagged for review.
        </p>
      </div>
      <div className="mt-8 rounded-lg border border-fluent-border bg-white dark:bg-[#1c1c1e] px-5 py-4 text-sm leading-6 text-fluent-text-secondary">
        <strong className="text-fluent-text">Before importing:</strong> Extract the ZIP, review its manifest and import the folder using the <strong>Settings Catalog</strong> object type.
        Policies are unassigned; review applicability, conflicts and any exceptions before piloting.
      </div>
      <PolicyPackGrid packs={[...packs.values()].sort((a, b) => packOrder(a.name) - packOrder(b.name))} />
    </div>
  );
}
