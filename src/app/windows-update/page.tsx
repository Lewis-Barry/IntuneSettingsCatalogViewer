import { loadBrowseProps } from '@/lib/data';
import WindowsUpdateSettingsBrowser from '@/components/WindowsUpdateSettingsBrowser';

export const metadata = {
  title: 'Windows Update Policies | Intune Settings Catalog Viewer',
  description:
    'Browse Windows Update for Business, Autopatch, and Hotpatch policy settings alongside the Windows Update client policy catalog.',
};

export default function WindowsUpdatePage() {
  const { categoryTree, categoryMap, lastUpdated } = loadBrowseProps();

  return (
    <div className="max-w-[1600px] mx-auto">
      <WindowsUpdateSettingsBrowser
        categoryTree={categoryTree}
        categoryMap={categoryMap}
        lastUpdated={lastUpdated}
      />
    </div>
  );
}
