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
    <div className="min-h-[calc(100dvh-3.5rem)] max-w-7xl mx-auto px-[16px] sm:px-[24px] py-8 sm:py-12">
      <Suspense fallback={<p className="mt-8 text-sm text-fluent-text-secondary">Loading the editor…</p>}>
        <CommunityPackEditor browse={loadBrowseProps()} />
      </Suspense>
    </div>
  );
}
