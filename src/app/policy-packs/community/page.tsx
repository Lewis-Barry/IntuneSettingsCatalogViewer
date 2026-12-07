import Link from 'next/link';
import type { Metadata } from 'next';
import CommunityPackGrid from '@/components/CommunityPackGrid';
import PolicyPackTabs from '@/components/PolicyPackTabs';
import { buildCommunityIndex, loadCommunityPacks } from '@/lib/community-data';

export const metadata: Metadata = {
  title: 'Community Policy Packs — Intune Settings Catalog Viewer',
  description: 'Intune Settings Catalog policy packs built and shared by the community.',
};

export const dynamic = 'force-static';

export default function CommunityPolicyPacksPage() {
  const { packs } = buildCommunityIndex(loadCommunityPacks());
  return (
    <div className="max-w-7xl mx-auto px-[16px] sm:px-[24px] py-8 sm:py-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-fluent-text">Policy packs</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/policy-packs/combine/" className="inline-flex min-h-10 items-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt">
            Combine packs
          </Link>
          <Link href="/policy-packs/community/editor/" className="inline-flex min-h-10 items-center gap-2 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe]">
            <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
            Add community baseline
          </Link>
        </div>
      </div>
      <PolicyPackTabs active="community" />
      <p className="mt-4 max-w-3xl text-base leading-7 text-fluent-text-secondary">
        Policy packs built by Intune admins for frameworks and scenarios Microsoft does not cover, such as Cyber Essentials.
        Anyone can build a pack in the browser and submit it for review. Approved packs appear here.
      </p>
      <div className="mt-6 rounded-lg border border-amber-500/50 px-5 py-4 text-sm leading-6 text-fluent-text-secondary">
        Community packs are checked against the settings catalog before they are approved, but they are not written or endorsed by Microsoft.
        Read the pack&apos;s description and justification, and test it with a pilot group first.
      </div>
      {packs.length ? (
        <CommunityPackGrid packs={packs} />
      ) : (
        <div className="mt-8 rounded-xl border border-dashed border-fluent-border px-6 py-12 text-center">
          <h2 className="text-lg font-semibold text-fluent-text">No community packs yet</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-fluent-text-secondary">Build the first one. Pick settings from the catalog, set their values and explain why other admins would find the pack useful.</p>
          <Link href="/policy-packs/community/editor/" className="mt-5 inline-flex min-h-10 items-center rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe]">Add community baseline</Link>
        </div>
      )}
    </div>
  );
}
