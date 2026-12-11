import { loadBrowseProps } from '@/lib/data';
import SettingsCatalogBrowser from '@/components/SettingsCatalogBrowser';
import { Suspense } from 'react';

export default function HomePage() {
  // Lightweight data only; setting details load client-side by category shard.
  return (
    <div className="max-w-[1600px] mx-auto">
      <Suspense fallback={<div role="status" className="p-6 text-fluent-text-secondary">Loading catalog...</div>}>
        <SettingsCatalogBrowser {...loadBrowseProps()} />
      </Suspense>
    </div>
  );
}
