'use client';

import { useState } from 'react';
import Link from 'next/link';
import { basePath } from '@/lib/basePath';
import { COMMUNITY_PLATFORMS, PURPOSES, communityDirectory, type CommunityPackIndex } from '@/lib/community-constants';

type Pack = CommunityPackIndex['packs'][number];

function People({ people }: { people: Array<{ login: string }> }) {
  return people.map((person, index) => (
    <span key={person.login}>
      {index > 0 && ', '}
      <a href={`https://github.com/${person.login}`} target="_blank" rel="noopener noreferrer" className="text-fluent-blue hover:underline">@{person.login}</a>
    </span>
  ));
}

export function AuthorLine({ authors, contributors = [] }: { authors: Array<{ login: string }>; contributors?: Array<{ login: string }> }) {
  return (
    <>
      by <People people={authors} />
      {contributors.length > 0 && <> · contributions from <People people={contributors} /></>}
    </>
  );
}

function CommunityPackCard({ pack }: { pack: Pack }) {
  const [selected, setSelected] = useState(pack.versions[0].version);
  const version = pack.versions.find((item) => item.version === selected) ?? pack.versions[0];
  const href = `/policy-packs/community/${pack.id}/${version.version}/`;
  return (
    <article className="flex min-w-0 flex-col rounded-xl border border-fluent-border bg-white dark:bg-[#1c1c1e] p-[16px] sm:p-[24px] shadow-sm">
      <div className="flex flex-wrap items-start gap-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-fluent-blue/10 text-fluent-blue">
          <svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9" r="2.5" /><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5" /></svg>
        </span>
        <div className="min-w-0 flex-1 basis-[10rem] break-words">
          <h2 className="text-[17px] font-semibold leading-6 text-fluent-text"><Link href={href} prefetch={false} className="hover:text-fluent-blue hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue">{pack.title}</Link></h2>
          <p className="mt-1 text-sm leading-6 text-fluent-text-secondary">{pack.summary}</p>
          <p className="mt-1 text-xs text-fluent-text-secondary"><AuthorLine authors={pack.authors} /></p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
        <span className="rounded-full bg-fluent-blue/10 px-2 py-0.5 font-medium text-fluent-blue">{pack.framework ? `${pack.framework.name}${pack.framework.version ? ` ${pack.framework.version}` : ''}` : PURPOSES[pack.purpose]}</span>
        {version.platforms.map((platform) => <span key={platform} className="rounded-full border border-fluent-border px-2 py-0.5 text-fluent-text-secondary">{COMMUNITY_PLATFORMS[platform].label}</span>)}
      </div>
      <p className="mt-4 text-xs font-medium text-fluent-text-secondary">{version.policies} {version.policies === 1 ? 'policy' : 'policies'} · {version.settings} settings</p>
      <div className="mt-auto pt-5 flex flex-wrap items-end gap-2">
        <label className="relative min-w-[min(100%,12rem)] max-w-full flex-[1_1_12rem] text-xs font-medium text-fluent-text-secondary">
          Version{selected === pack.versions[0].version ? ' · latest' : ''}
          <select value={selected} onChange={(event) => setSelected(event.target.value)} aria-label={`${pack.title} version`} className="mt-1.5 block h-10 w-full appearance-none rounded-md border border-fluent-border bg-transparent pl-[8px] pr-[32px] text-sm text-fluent-text focus:outline-none focus:ring-2 focus:ring-fluent-blue">
            {pack.versions.map((item) => <option key={item.version} value={item.version}>{item.version}</option>)}
          </select>
          <svg aria-hidden="true" className="pointer-events-none absolute bottom-3 right-3 h-4 w-4 text-fluent-text-secondary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </label>
        <a href={`${basePath}/policy-pack-downloads/${communityDirectory(pack.id, version.version)}.zip`} download className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue focus-visible:ring-offset-2">
          <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-4-4 4 4 4-4M4 17v3h16v-3" /></svg>
          Download
        </a>
      </div>
    </article>
  );
}

export default function CommunityPackGrid({ packs }: { packs: Pack[] }) {
  return <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">{packs.map((pack) => <CommunityPackCard key={pack.id} pack={pack} />)}</div>;
}
