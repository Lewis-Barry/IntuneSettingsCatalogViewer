'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import ExportMenu, { downloadTextFile, type ExportFormat } from '@/components/ExportMenu';
import { basePath } from '@/lib/basePath';
import { WINDOWS_UPDATE_POLICY_TYPES } from '@/lib/windows-update-policy';
import { generateCombinedPackCsv, generateCombinedPackHtml } from '@/lib/policy-pack-export';
import {
  buildCombinedPolicies,
  findSettingGroups,
  mergeBlockers,
  planCombinedPolicies,
  resolveSettingConflicts,
  settingConflictRows,
  settingConflictOwner,
  settingConflictValueSource,
  settingDisplayName,
  settingResolutionKey,
  settingValueText,
  type CombinePolicy,
  type CombinePolicyFile,
  type SettingDisplayInfo,
  type SettingConflict,
} from '@/lib/policy-pack-combine';

type PackVersion = {
  baseline: string;
  version: string;
  directory: string;
  included: number;
  exceptions: Array<{ id: string; reason: string; parentId?: string }>;
};

type PackSource = 'microsoft' | 'community';
type PackGroup = { baseline: string; source: PackSource; versions: PackVersion[] };
type TableKind = 'identical' | 'conflicting' | 'added';

function outputRowKey(rootId: string, rowKey: string): string {
  return JSON.stringify([rootId, rowKey]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parsePolicy(value: unknown, file: string): CombinePolicy {
  if (isRecord(value) && typeof value['@odata.type'] === 'string' && Object.hasOwn(WINDOWS_UPDATE_POLICY_TYPES, value['@odata.type'])) {
    throw new Error(`${file} is a Windows update Graph policy. Keep it separate; the Settings Catalog overlap combiner cannot merge these resource types.`);
  }
  if (!isRecord(value) || typeof value.name !== 'string' || !Array.isArray(value.settings) ||
      !value.settings.every((entry) => isRecord(entry) && isRecord(entry.settingInstance))) {
    throw new Error(`Unexpected policy format in ${file}`);
  }
  return value as CombinePolicy;
}

async function loadPack(version: PackVersion): Promise<CombinePolicyFile[]> {
  const response = await fetch(`${basePath}/policy-pack-downloads/${version.directory}.zip`);
  if (!response.ok) throw new Error(`Could not load ${version.baseline} (${response.status}).`);

  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const policies: CombinePolicyFile[] = [];
  for (const [file, contents] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))) {
    if (file === 'manifest.md') continue;
    if (file.includes('/') || file.includes('\\') || !file.toLowerCase().endsWith('.json')) {
      throw new Error(`Unexpected archive entry in ${version.baseline}: ${file}`);
    }
    policies.push({
      baseline: version.baseline,
      version: version.version,
      directory: version.directory,
      file,
      policy: parsePolicy(JSON.parse(strFromU8(contents)), file),
    });
  }
  if (!policies.length) throw new Error(`${version.baseline} contains no policy files.`);
  return policies;
}

const packTints = [
  'bg-blue-100/60 dark:bg-blue-900/30',
  'bg-violet-100/60 dark:bg-violet-900/30',
  'bg-teal-100/60 dark:bg-teal-900/30',
  'bg-amber-100/60 dark:bg-amber-900/30',
  'bg-rose-100/60 dark:bg-rose-900/30',
  'bg-cyan-100/60 dark:bg-cyan-900/30',
  'bg-lime-100/60 dark:bg-lime-900/30',
  'bg-orange-100/60 dark:bg-orange-900/30',
  'bg-fuchsia-100/60 dark:bg-fuchsia-900/30',
];

export default function PolicyPackCombiner({ packs, settingDefinitions }: {
  packs: PackGroup[];
  settingDefinitions: Record<string, SettingDisplayInfo>;
}) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<CombinePolicyFile[] | null>(null);
  const [groups, setGroups] = useState<SettingConflict[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [prefix, setPrefix] = useState('');
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [finalPolicies, setFinalPolicies] = useState<ReturnType<typeof buildCombinedPolicies> | null>(null);
  const [policySummary, setPolicySummary] = useState<Array<{ name: string; count: number; sources: string[] }> | null>(null);
  const [outputRowKeys, setOutputRowKeys] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<TableKind, boolean>>({ identical: false, conflicting: true, added: false });
  const [moreColumns, setMoreColumns] = useState<Record<TableKind, boolean>>({ identical: false, conflicting: false, added: false });
  const [activeSource, setActiveSource] = useState<PackSource>('microsoft');
  const tableScrollRefs = useRef<Partial<Record<TableKind, HTMLDivElement | null>>>({});

  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    };
  }, [downloadUrl]);

  const selectedPacks = useMemo(
    () => packs.flatMap((group) => {
      const version = group.versions.find((item) => item.directory === selected[group.baseline]);
      return version ? [version] : [];
    }),
    [packs, selected]
  );
  const visiblePacks = packs.filter((pack) => pack.source === activeSource);
  const selectedVisibleCount = visiblePacks.filter((pack) => selected[pack.baseline]).length;
  const selectedHiddenCount = selectedPacks.length - selectedVisibleCount;
  const tintByBaseline = new Map(packs.map((pack, index) => [pack.baseline, packTints[index % packTints.length]]));
  const conflicts = useMemo(() => groups.filter((group) => group.candidates.length > 1), [groups]);
  const policyPlan = useMemo(() => planCombinedPolicies(sources ?? [], prefix), [sources, prefix]);
  const groupBySource = new Map<string, (typeof policyPlan)[number]>(policyPlan.flatMap((group) =>
    group.sources.map((source) => [`${source.directory}/${source.file}`, group] as const)
  ));
  const rowsByConflict = useMemo(
    () => new Map(groups.map((group) => [group.key, settingConflictRows(group)])),
    [groups]
  );
  const manualConflicts = conflicts.filter((conflict) =>
    rowsByConflict.get(conflict.key)?.some((row) => row.needsChoice)
  );
  const conflictRows = groups.flatMap((conflict) =>
    (rowsByConflict.get(conflict.key) ?? []).map((row) => ({ conflict, row }))
  );
  const ownerByConflict = new Map(groups.map((conflict) => [
    conflict.key,
    settingConflictOwner(conflict, resolutions),
  ]));
  const rowsByKind: Record<TableKind, Map<string, typeof conflictRows>> = {
    identical: new Map(), conflicting: new Map(), added: new Map(),
  };
  for (const item of conflictRows) {
    if (item.row.structural) continue;
    const kind = item.row.needsChoice ? 'conflicting' : item.row.repeated ? 'identical' : 'added';
    const rootId = item.conflict.candidates[0].settingDefinitionId;
    if (kind === 'added' && outputRowKeys && !outputRowKeys.has(outputRowKey(rootId, item.row.key))) continue;
    const area = item.conflict.candidates[0]?.policyArea ?? 'Other settings';
    const rowsByPolicyArea = rowsByKind[kind];
    rowsByPolicyArea.set(area, [...(rowsByPolicyArea.get(area) ?? []), item]);
  }
  useEffect(() => {
    const cleanups = (Object.keys(expanded) as TableKind[]).flatMap((kind) => {
      const element = tableScrollRefs.current[kind];
      if (!element) return [];
      const update = () => setMoreColumns((current) => ({ ...current, [kind]: element.scrollLeft + element.clientWidth < element.scrollWidth - 1 }));
      const observer = new ResizeObserver(update);
      observer.observe(element);
      if (element.firstElementChild) observer.observe(element.firstElementChild);
      element.addEventListener('scroll', update);
      update();
      return [() => { observer.disconnect(); element.removeEventListener('scroll', update); }];
    });
    return () => {
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [groups, selectedPacks.length, expanded]);
  const manualRowCount = manualConflicts.reduce(
    (count, conflict) => count + (rowsByConflict.get(conflict.key) ?? []).filter((row) => row.needsChoice).length,
    0
  );
  const identicalRowCount = conflicts.reduce(
    (count, conflict) => count + (rowsByConflict.get(conflict.key) ?? []).filter((row) => row.repeated && row.identical && !row.structural).length,
    0
  );
  const structuralRowCount = conflicts.reduce(
    (count, conflict) => count + (rowsByConflict.get(conflict.key) ?? []).filter((row) => row.repeated && row.structural).length,
    0
  );
  const unresolvedRows = manualConflicts.flatMap((conflict) =>
    (rowsByConflict.get(conflict.key) ?? []).filter((row) =>
      row.needsChoice && !resolutions[settingResolutionKey(conflict, row.key)]
    )
  );

  function resetResults() {
    setSources(null);
    setGroups([]);
    setResolutions({});
    setDownloadUrl(null);
    setFinalPolicies(null);
    setPolicySummary(null);
    setOutputRowKeys(null);
    setExpanded({ identical: false, conflicting: true, added: false });
    setError(null);
  }

  function selectPack(baseline: string, directory: string | null) {
    const next = { ...selected };
    if (directory) next[baseline] = directory;
    else delete next[baseline];
    setSelected(next);
    resetResults();
  }

  function chooseResolution(conflict: SettingConflict, id: string, choice: string) {
    setResolutions((current) => ({ ...current, [settingResolutionKey(conflict, id)]: choice }));
    setDownloadUrl(null);
    setFinalPolicies(null);
    setPolicySummary(null);
    setOutputRowKeys(null);
    setError(null);
  }

  async function analyze() {
    setBusy(true);
    resetResults();
    try {
      const loaded = (await Promise.all(selectedPacks.map(loadPack))).flat();
      const found = findSettingGroups(loaded);
      found.forEach(settingConflictRows);
      const blockers = mergeBlockers(loaded, found);
      if (blockers.length) throw new Error(['These packs cannot be combined. Deselect one of them:', ...blockers].join('\n'));
      setSources(loaded);
      setGroups(found);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function buildArchive() {
    if (!sources) return;
    try {
      const result = resolveSettingConflicts(sources, conflicts, resolutions);
      if (result.unresolved.length) return;

      const output: Record<string, Uint8Array> = {};
      const outputPolicies = buildCombinedPolicies(policyPlan, result.sources);
      for (const policy of outputPolicies) {
        output[policy.file] = strToU8(`${JSON.stringify(policy.policy, null, 2)}\n`);
      }
      if (!outputPolicies.length) {
        setError('No policies remain after resolving the overlaps.');
        return;
      }

      const resolutionLines = conflicts.flatMap((conflict) =>
        (rowsByConflict.get(conflict.key) ?? [])
          .filter((row) => row.repeated)
          .map((row) => {
            const owner = settingConflictOwner(conflict, resolutions);
            if (!owner) throw new Error(`Could not determine which policy should contain ${row.id}.`);
            const group = groupBySource.get(owner.key.slice(0, owner.key.lastIndexOf(':')));
            if (!group) throw new Error(`Could not determine the output policy for ${row.id}.`);
            const candidate = settingConflictValueSource(conflict, row, resolutions);
            if (!candidate) throw new Error(`Could not determine which source supplies ${row.id}.`);
            const resolution = row.structural
              ? 'merged as a setting container'
              : row.identical
                ? 'identical values; deduplicated'
                : `kept ${candidate.baseline} · ${candidate.version}`;
            return `- ${settingDisplayName(row.id, settingDefinitions)}${row.entryLabel ? ` — ${row.entryLabel}` : ''} (\`${row.id}\`): ${resolution}; value from: ${candidate.baseline} - ${candidate.policyName}; output policy: ${group.name}`;
          })
      );
      const sourceExceptionLines = selectedPacks.flatMap((pack) => pack.exceptions.map((exception) =>
        `- ${pack.baseline} — \`${exception.id}\`${exception.parentId ? ` (child of \`${exception.parentId}\`)` : ''}: ${exception.reason}`
      ));
      const manifest = [
        '# Combined Intune policy pack',
        '',
        '## Selected source packs',
        '',
        ...selectedPacks.map((pack) => `- ${pack.baseline} — ${pack.version}${pack.exceptions.length ? `; ${pack.exceptions.length} source exception(s)` : ''}`),
        '',
        '## Source exceptions',
        '',
        ...(sourceExceptionLines.length ? sourceExceptionLines : ['None.']),
        '',
        '## Source policy descriptions',
        '',
        ...sources.flatMap((source) => typeof source.policy.description === 'string' && source.policy.description
          ? [`- ${source.baseline} (${source.version}) — ${source.policy.name}: ${source.policy.description}`]
          : []),
        '',
        '## Overlap resolutions',
        '',
        ...(resolutionLines.length ? resolutionLines : ['No repeated setting definition IDs found.']),
        '',
        'Different values are selected per setting; nested settings are merged within compatible policy containers.',
        'This checks exact setting definition IDs, including nested settings; semantic overlaps represented by different IDs are not detected.',
        '',
        '## Policies',
        '',
        ...outputPolicies.flatMap((policy) => [
          `- \`${policy.file}\` — ${policy.name}; ${policy.policy.settings.length} top-level settings`,
          ...policy.sources.map((source) => `  - Grouped from: ${source.baseline} (${source.version}): ${source.policy.name}`),
        ]),
        '',
        'Each file is an Intune policy container. Compatible source policies are grouped by area and scope; some grouped sources may have no remaining settings after deduplication. Review assignments, scope, platform, source exceptions and policy applicability before deployment.',
        '',
      ].join('\n');
      output['manifest.md'] = strToU8(manifest);

      const archive = zipSync(output, { level: 6 });
      const retainedRows = findSettingGroups(result.sources).flatMap((group) =>
        settingConflictRows(group).map((row) => outputRowKey(group.candidates[0].settingDefinitionId, row.key))
      );
      setError(null);
      setFinalPolicies(outputPolicies);
      setOutputRowKeys(new Set(retainedRows));
      setPolicySummary(outputPolicies.map((policy) => ({
        name: policy.name,
        count: policy.policy.settings.length,
        sources: [...new Set(policy.sources.map((source) => `${source.baseline} (${source.version})`))],
      })));
      setDownloadUrl(URL.createObjectURL(new Blob([archive], { type: 'application/zip' })));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function exportReport(format: ExportFormat) {
    if (!finalPolicies) return;
    try {
      const warnings = selectedPacks.flatMap((pack) => pack.exceptions.map((exception) =>
        `${pack.baseline} (${pack.version}) — ${exception.id}${exception.parentId ? ` (child of ${exception.parentId})` : ''}: ${exception.reason}`
      ));
      const content = format === 'csv'
        ? generateCombinedPackCsv(finalPolicies, settingDefinitions, warnings)
        : generateCombinedPackHtml(finalPolicies, settingDefinitions, warnings);
      downloadTextFile(`combined-policy-pack.${format}`, content, format);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <div className="max-w-5xl mx-auto px-[16px] sm:px-[24px] py-6 sm:py-8">
      <a href={`${basePath}/policy-packs/`} className="text-sm font-medium text-fluent-blue hover:underline">← All policy packs</a>
      <div className="mt-4 max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight text-fluent-text">Combine packs</h1>
        <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">
          Combine packs you&apos;ll assign to the same devices or users. Pick a version of each pack,
          then choose one value for every setting the packs configure differently. Settings with matching values are kept once.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-fluent-text">{selectedPacks.length} of {packs.length} packs selected</p>
      </div>

      <div role="tablist" aria-label="Policy pack source" className="mt-3 flex gap-5 border-b border-fluent-border">
        {([
          ['microsoft', 'Microsoft baselines'],
          ['community', 'Community packs'],
        ] as const).map(([source, label]) => {
          const count = packs.filter((pack) => pack.source === source).length;
          return (
            <button
              key={source}
              id={`pack-source-${source}-tab`}
              type="button"
              role="tab"
              aria-selected={activeSource === source}
              aria-controls={`pack-source-${source}-panel`}
              onClick={() => setActiveSource(source)}
              className={`-mb-px min-h-10 border-b-2 px-1 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue ${activeSource === source ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
            >
              {label} ({count})
            </button>
          );
        })}
      </div>

      <div
        id={`pack-source-${activeSource}-panel`}
        role="tabpanel"
        aria-labelledby={`pack-source-${activeSource}-tab`}
        className="mt-3 divide-y divide-fluent-border rounded-lg border border-fluent-border bg-white dark:bg-[#1c1c1e]"
      >
        {visiblePacks.map((group) => {
          const current = selected[group.baseline];
          return (
            <div key={group.baseline} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <input
                type="checkbox"
                checked={!!current}
                disabled={busy}
                onChange={(event) => selectPack(group.baseline, event.target.checked ? group.versions[0].directory : null)}
                aria-label={`Select ${group.baseline}`}
                className="h-4 w-4 accent-[#0078d4]"
              />
              <span className="min-w-0 flex-1 text-sm font-medium text-fluent-text">{group.baseline}</span>
              <select
                aria-label={`${group.baseline} version`}
                disabled={!current || busy}
                value={current ?? group.versions[0].directory}
                onChange={(event) => selectPack(group.baseline, event.target.value)}
                className="min-h-9 max-w-full rounded-md border border-fluent-border bg-transparent px-2 text-sm text-fluent-text disabled:opacity-50"
              >
                {group.versions.map((version) => (
                  <option key={version.directory} value={version.directory}>
                    {version.version}{version.exceptions.length ? ` · ${version.exceptions.length} exception(s)` : ''}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
      {selectedHiddenCount > 0 && (
        <p className="mt-2 text-sm text-fluent-text-secondary">
          {selectedHiddenCount} selected pack{selectedHiddenCount === 1 ? '' : 's'} in the other tab will also be compared.
        </p>
      )}

      {selectedPacks.some((pack) => pack.exceptions.length > 0) && (
        <p className="mt-3 rounded-md border border-amber-500/40 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          Some selected packs have settings that couldn&apos;t be converted. The combined pack leaves them out and lists them in its manifest.
        </p>
      )}
      {selectedPacks.length > 1 && selectedPacks.some((pack) => /^Windows 365\b/i.test(pack.baseline)) && (
        <p className="mt-3 rounded-md border border-amber-500/40 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          Read <a href="https://learn.microsoft.com/en-us/windows-365/enterprise/security" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Microsoft Learn’s Windows 365 security guidance</a> before you combine packs for Cloud PCs. Some settings don&apos;t apply to Cloud PCs. For example, Cloud PCs can&apos;t use BitLocker for encryption.
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={analyze}
          disabled={!selectedPacks.length || busy}
          className="min-h-10 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? 'Comparing…' : sources ? 'Compare again' : 'Compare selected packs'}
        </button>
        {error && !sources && <p role="alert" className="whitespace-pre-line text-sm text-red-700 dark:text-red-400">{error}</p>}
      </div>

      {sources && (
        <section className="mt-8" aria-labelledby="overlaps-heading">
          <label htmlFor="policy-prefix" className="block text-sm font-semibold text-fluent-text">Policy name prefix (optional)</label>
          <input
            id="policy-prefix"
            type="text"
            value={prefix}
            onChange={(event) => {
              setPrefix(event.target.value);
              setDownloadUrl(null);
              setFinalPolicies(null);
              setPolicySummary(null);
              setOutputRowKeys(null);
              setError(null);
            }}
            placeholder="e.g. Contoso - Security"
            className="mt-2 w-full max-w-md rounded-md border border-fluent-border bg-transparent px-3 py-2 text-sm text-fluent-text"
          />
          <p className="mt-1 mb-6 text-sm text-fluent-text-secondary">Goes before the scope and policy area in each policy name.</p>
          <h2 id="overlaps-heading" className="text-xl font-semibold text-fluent-text">
            {manualConflicts.length
              ? `${manualRowCount} setting${manualRowCount === 1 ? '' : 's'} with different values`
              : 'No settings with different values'}
          </h2>
          {identicalRowCount > 0 && <p className="mt-1 text-sm text-green-700 dark:text-green-400">{identicalRowCount} setting{identicalRowCount === 1 ? '' : 's'} with matching values will be kept once.</p>}
          {structuralRowCount > 0 && <p className="mt-1 text-sm text-fluent-text-secondary">{structuralRowCount} nested setting container{structuralRowCount === 1 ? '' : 's'} will be merged.</p>}
          {conflicts.length > 0 && (
            <p className="mt-1 text-sm text-fluent-text-secondary">
              The Output policy column shows which policy each setting ends up in.
            </p>
          )}
          {([
            { kind: 'identical', title: 'Identical settings' },
            { kind: 'conflicting', title: 'Conflicting values' },
            { kind: 'added', title: 'Unique settings' },
          ] as const).map(({ kind, title }) => {
            const policyAreaGroups = [...rowsByKind[kind]].sort(([a], [b]) => a.localeCompare(b));
            const count = policyAreaGroups.reduce((total, [, rows]) => total + rows.length, 0);
            return (
            <details key={kind} open={expanded[kind]} onToggle={(event) => {
              const open = event.currentTarget.open;
              setExpanded((current) => current[kind] === open ? current : { ...current, [kind]: open });
            }} className="mt-4 rounded-lg border border-fluent-border">
              <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-fluent-text">
                {title} ({count})
              </summary>
              {kind === 'added' && !outputRowKeys && (
                <p className="px-4 pb-2 text-sm text-fluent-text-secondary">
                  Nested settings stay only if the parent value you choose keeps them. Build the pack to see the final list.
                </p>
              )}
              {expanded[kind] && (count === 0 ? (
                <p className="px-4 pb-4 text-sm text-fluent-text-secondary">No settings in this section.</p>
              ) : (
            <>
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const element = tableScrollRefs.current[kind];
                    element?.scrollTo({ left: element.scrollWidth });
                  }}
                  className={`rounded-md border border-fluent-border bg-fluent-bg-alt px-3 py-1.5 text-sm font-semibold text-fluent-blue hover:underline ${moreColumns[kind] ? '' : 'invisible'}`}
                >
                  Show output policy →
                </button>
              </div>
            <div ref={(element) => { tableScrollRefs.current[kind] = element; }} tabIndex={0} aria-label={`${title} comparison, scroll to see more settings and columns`} className="mt-3 max-h-[70dvh] overflow-auto rounded-lg border border-fluent-border">
              <table className="w-full table-fixed border-collapse text-sm" style={{ minWidth: `${560 + selectedPacks.length * 220}px` }}>
                <colgroup>
                  <col style={{ width: '300px' }} />
                  {selectedPacks.map((pack) => <col key={pack.baseline} style={{ width: '220px' }} />)}
                  <col style={{ width: '260px' }} />
                </colgroup>
                <thead className="sticky top-0 z-20 bg-fluent-bg-alt text-left text-sm text-fluent-text">
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 border-b border-r border-fluent-border bg-fluent-bg-alt px-3 py-3">Setting</th>
                    {selectedPacks.map((pack) => (
                      <th key={pack.baseline} scope="col" className={`border-b border-fluent-border px-3 py-3 font-semibold leading-5 break-words ${tintByBaseline.get(pack.baseline)}`}>
                        {pack.baseline}
                      </th>
                    ))}
                    <th scope="col" className="border-b border-fluent-border px-3 py-3 font-semibold leading-5">Output policy</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-fluent-border">
                  {policyAreaGroups.map(([area, rows]) => (
                    <Fragment key={area}>
                      <tr>
                        <th scope="rowgroup" colSpan={selectedPacks.length + 2} className="border-y border-fluent-border bg-fluent-bg-alt px-3 py-2 text-left font-semibold text-fluent-text">
                          <span className="sticky left-3 inline-block">{area}</span>
                        </th>
                      </tr>
                      {rows.map(({ conflict, row }) => {
                        const resolutionKey = settingResolutionKey(conflict, row.key);
                        const chosen = resolutions[resolutionKey];
                        const unresolved = row.needsChoice && !chosen;
                        const owner = ownerByConflict.get(conflict.key);
                        const outputGroup = owner && groupBySource.get(owner.key.slice(0, owner.key.lastIndexOf(':')));
                        const rootId = conflict.candidates[0]?.settingDefinitionId;
                        const rootRow = (rowsByConflict.get(conflict.key) ?? []).find((item) => item.id === rootId);
                        const destination = outputGroup
                          ? outputGroup.name
                          : rootRow?.needsChoice
                            ? 'Choose a value for the parent setting'
                            : 'Unavailable';
                        return (
                          <tr key={`${conflict.key}:${row.key}`} className={`align-top ${unresolved ? 'bg-red-50 dark:bg-[#302022]' : ''}`}>
                        <th scope="row" title={row.id} className={`sticky left-0 z-10 overflow-hidden break-all border-r border-fluent-border px-3 py-3 text-left font-medium text-fluent-text ${unresolved ? 'bg-red-50 dark:bg-[#302022]' : 'bg-white dark:bg-[#1c1c1e]'}`} style={{ paddingLeft: `${12 + Math.min(row.depth, 4) * 14}px` }}>
                          {row.ancestors.length > 0 && (
                            <span className="mb-1 block text-xs font-normal text-fluent-text-secondary break-words">
                              {row.ancestors.map((id) => settingDisplayName(id, settingDefinitions)).join(' › ')}
                            </span>
                          )}
                          {row.entryLabel ?? settingDisplayName(row.id, settingDefinitions)}
                        </th>
                        {selectedPacks.map((pack) => {
                          const values = conflict.candidates.flatMap((candidate, candidateIndex) => {
                            const instance = row.instances[candidateIndex];
                            return candidate.baseline === pack.baseline && instance !== null && instance !== undefined
                              ? [{ candidate, instance, matches: row.matchingValues[candidateIndex] }]
                              : [];
                          });
                          return (
                            <td key={pack.baseline} className="px-3 py-3 text-fluent-text">
                              {values.length ? (
                                <div className="flex min-w-0 flex-col items-start gap-3">
                                  {values.map(({ candidate, instance, matches }) => {
                                    const isChosen = chosen === candidate.key;
                                    return (
                                      <div key={candidate.key} className="flex w-full min-w-0 flex-col items-start gap-2">
                                        {values.length > 1 && (
                                          <span className="w-full break-words text-xs font-medium text-fluent-text-secondary">
                                            {candidate.policyName}
                                          </span>
                                        )}
                                        <span className={`w-full whitespace-pre-wrap break-all ${matches ? 'text-green-700 dark:text-green-400' : ''}`}>{settingValueText(instance, settingDefinitions)}</span>
                                        {row.needsChoice && (
                                          <button
                                            type="button"
                                            aria-pressed={isChosen}
                                            onClick={() => chooseResolution(conflict, row.key, candidate.key)}
                                            className={`min-h-8 rounded-md border px-2.5 py-1 text-xs font-semibold ${isChosen ? 'border-green-600 bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-300' : 'border-fluent-border text-fluent-blue hover:bg-fluent-bg-alt'}`}
                                          >
                                            {isChosen ? 'Selected' : 'Use this value'}
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : <span className="text-fluent-text-secondary">—</span>}
                            </td>
                          );
                        })}
                        <td className="min-w-0 overflow-hidden break-words px-3 py-3 text-sm text-fluent-text-secondary">
                          {owner && outputGroup ? (
                            <span className={`block w-full max-w-full overflow-hidden break-words rounded-md px-2 py-1 ${new Set(outputGroup.sources.map((source) => source.baseline)).size === 1 ? tintByBaseline.get(owner.baseline) : 'bg-fluent-bg-alt'}`}>{destination}</span>
                          ) : destination}
                        </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            </>
              ))}
            </details>
            );
          })}
          {unresolvedRows.length > 0 && (
            <p className="mt-4 text-sm text-amber-700 dark:text-amber-400" role="status">Choose a value for {unresolvedRows.length} more setting{unresolvedRows.length === 1 ? '' : 's'} to build the pack.</p>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={buildArchive}
              disabled={unresolvedRows.length > 0}
              className="min-h-10 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Build combined pack
            </button>
            {downloadUrl && <a href={downloadUrl} download="combined-policy-pack.zip" className="text-sm font-semibold text-fluent-blue hover:underline">Download combined ZIP</a>}
            {finalPolicies && <ExportMenu ariaLabel="Export finalized policies" disabled={false} onExport={exportReport} />}
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
          </div>
          {policySummary && (
            <section className="mt-6" aria-labelledby="output-policies-heading">
              <h3 id="output-policies-heading" className="text-lg font-semibold text-fluent-text">
                Output policies ({policySummary.length})
              </h3>
              <p className="mt-1 text-sm text-fluent-text-secondary">
                Policies with the same area and scope are merged into one. Counts include top-level settings only. A listed source pack may add no settings once duplicates are removed.
              </p>
              <ul className="mt-3 divide-y divide-fluent-border rounded-lg border border-fluent-border">
                {policySummary.map((policy) => (
                  <li key={policy.name} className="px-4 py-3 text-sm">
                    <div className="flex flex-wrap justify-between gap-2 font-medium text-fluent-text">
                      <span>{policy.name}</span>
                      <span>{policy.count} settings</span>
                    </div>
                    <p className="mt-1 text-fluent-text-secondary">Grouped from: {policy.sources.join(' · ')}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </section>
      )}
    </div>
  );
}
