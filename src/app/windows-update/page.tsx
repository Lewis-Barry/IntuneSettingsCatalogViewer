import { getLastUpdated, loadCategoryTree } from '@/lib/data';
import type { CategoryTreeNode } from '@/lib/types';
import WindowsUpdateSettingsBrowser from '@/components/WindowsUpdateSettingsBrowser';

export const metadata = {
  title: 'Windows Update Policies | Intune Settings Catalog Viewer',
  description:
    'Browse Windows Update for Business, Autopatch, and Hotpatch policy settings alongside the Windows Update client policy catalog.',
};

export default function WindowsUpdatePage() {
  const categoryMap: Record<string, string> = {};
  function visit(node: CategoryTreeNode, included = false) {
    const selected = included || node.id === '0e6c9053-73d6-4c56-9147-53513f6eefd8';
    if (selected) categoryMap[node.id] = node.displayName;
    for (const child of node.children) visit(child, selected);
  }
  for (const root of loadCategoryTree()) visit(root);
  if (!Object.keys(categoryMap).length) throw new Error('Missing Windows Update client policy category');

  return (
    <div className="max-w-[1600px] mx-auto">
      <WindowsUpdateSettingsBrowser
        categoryMap={categoryMap}
        lastUpdated={getLastUpdated()}
      />
    </div>
  );
}
