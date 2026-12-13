import { loadCatalogProps } from '@/lib/data';
import SettingsCatalogBrowser from '@/components/SettingsCatalogBrowser';

export default function HomePage() {
  // Lightweight data only; setting details load client-side by category shard.
  return (
    <div className="max-w-[1600px] mx-auto">
      <SettingsCatalogBrowser {...loadCatalogProps()} />
    </div>
  );
}
