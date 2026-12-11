'use client';

import { useRouter } from 'next/navigation';

/** Navigates to `${hrefBase}${directory}/` when another version is picked. */
export default function PackVersionSelect({ versions, selected, hrefBase = '/policy-packs/' }: {
  versions: Array<{ version: string; directory: string }>;
  selected: string;
  hrefBase?: string;
}) {
  const router = useRouter();
  return (
    <label className="min-w-0 max-w-full flex-[1_0_auto] text-xs font-medium text-fluent-text-secondary">
      Version{selected === versions[0].directory ? ' · latest' : ''}
      <select aria-label="Version" value={selected} onChange={(event) => router.push(`${hrefBase}${event.target.value}/`)} className="mt-1.5 block min-h-10 w-full rounded-md border border-fluent-border bg-transparent pl-[8px] pr-[32px] py-2 text-sm text-fluent-text focus:outline-none focus:ring-2 focus:ring-fluent-blue">
        {versions.map((version) => <option key={version.directory} value={version.directory}>{version.version}</option>)}
      </select>
    </label>
  );
}
