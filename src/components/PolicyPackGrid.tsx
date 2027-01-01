'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { basePath } from '@/lib/basePath';
import { useHydrated } from '@/lib/useHydrated';

type PackVersion = {
  version: string;
  directory: string;
  settings: number;
  policies: number;
  exceptions: Array<{ id: string; reason: string; parentId?: string }>;
};
export type PolicyPack = { name: string; versions: PackVersion[] };

function packInfo(name: string): { title: string; description: string; icon: 'windows' | 'edge' | 'office' | 'defender' | 'shield' | 'headset' | 'sparkle' } {
  if (name.includes('Windows 365 for Agents')) return { title: 'Windows 365 for Agents', description: 'Security recommendations for Windows 365 environments running agents.', icon: 'sparkle' };
  if (name.includes('Windows 365')) return { title: 'Windows 365', description: 'Security settings for Windows 365 Cloud PCs.', icon: 'windows' };
  if (name.includes('HoloLens')) return { title: name.startsWith('Advanced') ? 'HoloLens 2 · Advanced' : 'HoloLens 2 · Standard', description: name.startsWith('Advanced') ? 'Advanced security recommendations for HoloLens 2 devices.' : 'Standard security recommendations for HoloLens 2 devices.', icon: 'headset' };
  if (name.includes('Microsoft 365 Apps')) return { title: 'Microsoft 365 Apps', description: 'Security settings for Office apps, including Word, Excel and Outlook.', icon: 'office' };
  if (name.includes('Microsoft Edge')) return { title: 'Microsoft Edge', description: 'Browser security and privacy settings for Microsoft Edge.', icon: 'edge' };
  if (name.includes('Defender for Endpoint')) return { title: 'Microsoft Defender', description: 'Recommended Microsoft Defender for Endpoint security settings.', icon: 'defender' };
  if (name.includes('Local AI Agent')) return { title: 'Local AI Agent · OpenClaw', description: 'Security recommendations for the OpenClaw local AI agent.', icon: 'sparkle' };
  if (name.includes('Windows 10 and later')) return { title: 'Windows', description: 'A broad security baseline for Windows 10 and later devices.', icon: 'windows' };
  return { title: name, description: 'Microsoft security baseline settings grouped into manageable policies.', icon: 'shield' };
}

function PackIcon({ icon }: { icon: ReturnType<typeof packInfo>['icon'] }) {
  const logos: Partial<Record<typeof icon, string>> = {
    windows: 'windows.svg',
    edge: 'edge.svg',
    office: 'office.svg',
    defender: 'defender.svg',
    headset: 'hololens.png',
    sparkle: 'copilot.svg',
  };
  if (logos[icon]) {
    const wide = icon === 'headset' || icon === 'office';
    return (
      <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl ${wide ? 'h-12 w-[88px]' : 'h-12 w-12 bg-fluent-blue/10 p-2'} ${icon === 'office' ? 'bg-white px-1' : ''}`}>
        <Image src={`${basePath}/policy-pack-icons/${logos[icon]}`} alt="" width={wide ? 88 : 32} height={wide ? 48 : 32} className="h-full w-full object-contain" />
      </span>
    );
  }
  return <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-fluent-blue/10 text-fluent-blue"><svg aria-hidden="true" className="w-7 h-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 4.5 6v5.5c0 4.5 3 7.7 7.5 9.5 4.5-1.8 7.5-5 7.5-9.5V6L12 3Z" /><path d="m9 12 2 2 4-4" /></svg></span>;
}

function PackCard({ pack }: { pack: PolicyPack }) {
  const hydrated = useHydrated();
  const [selected, setSelected] = useState(pack.versions[0].directory);
  const version = pack.versions.find((item) => item.directory === selected) ?? pack.versions[0];
  const info = packInfo(pack.name);
  return (
    <article className="flex min-w-0 flex-col rounded-xl border border-fluent-border bg-white dark:bg-[#1c1c1e] p-[12px] sm:p-[24px] shadow-sm [container-type:inline-size]">
      <div className="flex flex-wrap items-start gap-4">
        <PackIcon icon={info.icon} />
        <div className="min-w-0 flex-1 basis-[10rem] break-words">
          <h2 className="text-[17px] font-semibold leading-6 text-fluent-text"><Link href={`/policy-packs/${version.directory}/`} prefetch={false} className="hover:text-fluent-blue hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue">{info.title}</Link></h2>
          <p className="mt-1 text-sm leading-6 text-fluent-text-secondary">{info.description}</p>
        </div>
      </div>
      <p className="mt-5 text-xs font-medium text-fluent-text-secondary">{version.policies} {version.policies === 1 ? 'policy' : 'policies'} · {version.settings} top-level settings</p>
      {version.exceptions.length > 0 && (
        <details className="mt-3 text-xs leading-5 text-amber-700 dark:text-amber-400">
          <summary className="cursor-pointer font-semibold">{version.exceptions.length} exception{version.exceptions.length === 1 ? '' : 's'} — pack incomplete</summary>
          <ul className="mt-2 space-y-2 break-words">
            {version.exceptions.map((exception) => <li key={`${exception.parentId ?? ''}:${exception.id}`}><span className="font-medium">{exception.id}</span>: {exception.reason}</li>)}
          </ul>
        </details>
      )}
      <div className="mt-auto pt-5 flex flex-wrap items-end gap-2">
        <label className="relative min-w-[min(100%,12rem)] max-w-full flex-[1_1_12rem] text-xs font-medium text-fluent-text-secondary">
          Version{selected === pack.versions[0].directory ? ' · latest' : ''}
          <select disabled={!hydrated} value={selected} onChange={(event) => setSelected(event.target.value)} aria-label={`${info.title} version`} className="mt-1.5 block h-10 w-full appearance-none rounded-md border border-fluent-border bg-transparent pl-[8px] pr-[32px] text-sm [@container(max-width:12rem)]:text-xs text-fluent-text focus:outline-none focus:ring-2 focus:ring-fluent-blue">
            {pack.versions.map((item) => <option key={item.directory} value={item.directory} className="bg-fluent-bg text-fluent-text">{item.version}</option>)}
          </select>
          <svg aria-hidden="true" className="pointer-events-none absolute bottom-3 right-3 h-4 w-4 text-fluent-text-secondary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </label>
        <a href={`${basePath}/policy-pack-downloads/${version.directory}.zip`} download className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue focus-visible:ring-offset-2">
          <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-4-4 4 4 4-4M4 17v3h16v-3" /></svg>
          Download
        </a>
      </div>
    </article>
  );
}

export default function PolicyPackGrid({ packs }: { packs: PolicyPack[] }) {
  return <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">{packs.map((pack) => <PackCard key={pack.name} pack={pack} />)}</div>;
}
