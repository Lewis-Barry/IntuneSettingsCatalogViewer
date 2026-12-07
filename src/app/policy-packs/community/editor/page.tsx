import Link from 'next/link';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import CommunityPackEditor from '@/components/CommunityPackEditor';
import { loadBrowseProps } from '@/lib/data';

export const metadata: Metadata = {
  title: 'Community Policy Pack Editor — Intune Settings Catalog Viewer',
  description: 'Build an Intune Settings Catalog policy pack in the browser and submit it to the community.',
  robots: { index: false },
};

export const dynamic = 'force-static';

export default function CommunityPackEditorPage() {
  return (
    <div className="max-w-7xl mx-auto px-[16px] sm:px-[24px] py-8 sm:py-12">
      <Link href="/policy-packs/community/" className="text-sm text-[#0078d4] hover:underline">← Community packs</Link>
      <h1 className="mt-3 text-3xl sm:text-4xl font-semibold tracking-tight text-fluent-text">Build a community policy pack</h1>
      <p className="mt-3 max-w-3xl text-base leading-7 text-fluent-text-secondary">
        Describe the pack, add Settings Catalog policies and choose their values, then submit it for review.
        Your work is saved in this browser as you go. Nothing leaves the browser until you submit.
      </p>
      <Suspense fallback={<p className="mt-8 text-sm text-fluent-text-secondary">Loading the editor…</p>}>
        <CommunityPackEditor browse={loadBrowseProps()} />
      </Suspense>
    </div>
  );
}
