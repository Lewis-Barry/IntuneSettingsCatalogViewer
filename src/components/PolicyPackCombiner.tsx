'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { basePath } from '@/lib/basePath';
import {
  buildCombinedPolicies,
  findSettingConflicts,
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

type PackGroup = { baseline: string; versions: PackVersion[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parsePolicy(value: unknown, file: string): CombinePolicy {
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
  const [conflicts, setConflicts] = useState<SettingConflict[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [prefix, setPrefix] = useState('');
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [policySummary, setPolicySummary] = useState<Array<{ name: string; count: number; sources: string[] }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreColumns, setMoreColumns] = useState(false);
  const tableScrollRef = useRef<HTMLDivElement>(null);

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
  const tintByBaseline = new Map(packs.map((pack, index) => [pack.baseline, packTints[index % packTints.length]]));
  const policyPlan = useMemo(() => planCombinedPolicies(sources ?? [], prefix), [sources, prefix]);
  const groupBySource = new Map<string, (typeof policyPlan)[number]>(policyPlan.flatMap((group) =>
    group.sources.map((source) => [`${source.directory}/${source.file}`, group] as const)
  ));
  const rowsByConflict = useMemo(
    () => new Map(conflicts.map((conflict) => [conflict.key, settingConflictRows(conflict)])),
    [conflicts]
  );
  const manualConflicts = conflicts.filter((conflict) =>
    rowsByConflict.get(conflict.key)?.some((row) => row.needsChoice)
  );
  const conflictRows = conflicts.flatMap((conflict) =>
    (rowsByConflict.get(conflict.key) ?? []).map((row) => ({ conflict, row }))
  );
  const ownerByConflict = new Map(conflicts.map((conflict) => [
    conflict.key,
    settingConflictOwner(conflict, resolutions),
  ]));
  const rowsByPolicyArea = new Map<string, typeof conflictRows>();
  for (const item of conflictRows) {
    const area = ownerByConflict.get(item.conflict.key)?.policyArea ??
      item.conflict.candidates[0]?.policyArea ??
      'Other settings';
    const rootId = item.conflict.candidates[0]?.settingDefinitionId;
    if (
      item.row.id === rootId &&
      item.row.structural &&
      settingDisplayName(item.row.id, settingDefinitions) === area
    ) continue;
    rowsByPolicyArea.set(area, [...(rowsByPolicyArea.get(area) ?? []), item]);
  }
  const policyAreaGroups = [...rowsByPolicyArea].sort(([a], [b]) => a.localeCompare(b));
  useEffect(() => {
    const element = tableScrollRef.current;
    if (!element) return;
    const update = () => setMoreColumns(element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [conflicts, selectedPacks.length, policyAreaGroups.length]);
  const manualRowCount = manualConflicts.reduce(
    (count, conflict) => count + (rowsByConflict.get(conflict.key) ?? []).filter((row) => row.needsChoice).length,
    0
  );
  const identicalRowCount = conflicts.reduce(
    (count, conflict) => count + (rowsByConflict.get(conflict.key) ?? []).filter((row) => row.repeated && row.identical).length,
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
    setConflicts([]);
    setResolutions({});
    setDownloadUrl(null);
    setPolicySummary(null);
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
    setPolicySummary(null);
    setError(null);
  }

  async function analyze() {
    setBusy(true);
    resetResults();
    try {
      const loaded = (await Promise.all(selectedPacks.map(loadPack))).flat();
      const found = findSettingConflicts(loaded);
      found.forEach(settingConflictRows);
      setSources(loaded);
      setConflicts(found);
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
      setError(null);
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

  return (
    <div className="max-w-5xl mx-auto px-[16px] sm:px-[24px] py-6 sm:py-8">
      <a href={`${basePath}/policy-packs/`} className="text-sm font-medium text-fluent-blue hover:underline">← All policy packs</a>
      <div className="mt-4 max-w-3xl">
        <p className="text-xs font-semibold tracking-[0.12em] uppercase text-fluent-blue">Policy Packs</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-fluent-text">Combine packs</h1>
        <p className="mt-3 text-sm leading-6 text-fluent-text-secondary">
          Use this tool to combine policies you intend to target to the same devices or users.
          {' '}
          Select one version per pack, compare overlapping settings, and confirm a value for each conflict.
          Identical values are deduplicated automatically.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-fluent-text">{selectedPacks.length} of {packs.length} packs selected</p>
      </div>

      <div className="mt-3 divide-y divide-fluent-border rounded-lg border border-fluent-border bg-white dark:bg-[#1c1c1e]">
        {packs.map((group) => {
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

      {selectedPacks.some((pack) => pack.exceptions.length > 0) && (
        <p className="mt-3 rounded-md border border-amber-500/40 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          One or more selected source packs already have conversion exceptions. The combined manifest will retain those warnings; combining does not restore omitted settings.
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={analyze}
          disabled={!selectedPacks.length || busy}
          className="min-h-10 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? 'Analyzing…' : sources ? 'Re-analyze packs' : 'Analyze selected packs'}
        </button>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
      </div>

      {sources && (
        <section className="mt-8" aria-labelledby="overlaps-heading">
          <label htmlFor="policy-prefix" className="block text-sm font-semibold text-fluent-text">Output policy name prefix (optional)</label>
          <input
            id="policy-prefix"
            type="text"
            value={prefix}
            onChange={(event) => {
              setPrefix(event.target.value);
              setDownloadUrl(null);
              setPolicySummary(null);
              setError(null);
            }}
            placeholder="e.g. Contoso - Security"
            className="mt-2 w-full max-w-md rounded-md border border-fluent-border bg-transparent px-3 py-2 text-sm text-fluent-text"
          />
          <p className="mt-1 mb-6 text-sm text-fluent-text-secondary">The prefix appears before the scope and policy area.</p>
          <h2 id="overlaps-heading" className="text-xl font-semibold text-fluent-text">
            {manualConflicts.length
              ? `${manualRowCount} setting value${manualRowCount === 1 ? '' : 's'} need confirmation`
              : 'No differing exact-ID values'}
          </h2>
          {identicalRowCount > 0 && <p className="mt-1 text-sm text-green-700 dark:text-green-400">{identicalRowCount} identical setting value{identicalRowCount === 1 ? '' : 's'} will be deduplicated automatically.</p>}
          {structuralRowCount > 0 && <p className="mt-1 text-sm text-fluent-text-secondary">{structuralRowCount} nested setting container{structuralRowCount === 1 ? '' : 's'} will be merged.</p>}
          {conflicts.length > 0 && (
            <p className="mt-1 text-sm text-fluent-text-secondary">
              Choose a value in each differing row. Settings are grouped by policy area; the Output policy column shows where each one will end up.
            </p>
          )}
          {policyAreaGroups.length > 0 && (
            <>
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => tableScrollRef.current?.scrollTo({ left: tableScrollRef.current.scrollWidth })}
                  className={`rounded-md border border-fluent-border bg-fluent-bg-alt px-3 py-1.5 text-sm font-semibold text-fluent-blue hover:underline ${moreColumns ? '' : 'invisible'}`}
                >
                  More columns: show output policy →
                </button>
              </div>
            <div ref={tableScrollRef} tabIndex={0} aria-label="Settings comparison, scroll horizontally to see more columns" className="mt-3 overflow-x-auto rounded-lg border border-fluent-border">
              <table className="w-full table-fixed border-collapse text-sm" style={{ minWidth: `${560 + selectedPacks.length * 220}px` }}>
                <colgroup>
                  <col style={{ width: '300px' }} />
                  {selectedPacks.map((pack) => <col key={pack.baseline} style={{ width: '220px' }} />)}
                  <col style={{ width: '260px' }} />
                </colgroup>
                <thead className="bg-fluent-bg-alt text-left text-sm text-fluent-text">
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
                            ? 'Choose a root value'
                            : 'Unavailable';
                        return (
                          <tr key={`${conflict.key}:${row.key}`} className={`align-top ${unresolved ? 'bg-red-50 dark:bg-[#302022]' : ''}`}>
                        <th scope="row" title={row.id} className={`sticky left-0 z-10 border-r border-fluent-border px-3 py-3 text-left font-medium text-fluent-text ${unresolved ? 'bg-red-50 dark:bg-[#302022]' : 'bg-white dark:bg-[#1c1c1e]'}`} style={{ paddingLeft: `${12 + Math.min(row.depth, 4) * 14}px` }}>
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
                        <td className="px-3 py-3 text-sm text-fluent-text-secondary break-words">
                          {owner && outputGroup ? (
                            <span className={`inline-block rounded-md px-2 py-1 ${new Set(outputGroup.sources.map((source) => source.baseline)).size === 1 ? tintByBaseline.get(owner.baseline) : 'bg-fluent-bg-alt'}`}>{destination}</span>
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
          )}
          {unresolvedRows.length > 0 && (
            <p className="mt-4 text-sm text-amber-700 dark:text-amber-400" role="status">{unresolvedRows.length} setting value(s) still need confirmation.</p>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={buildArchive}
              disabled={unresolvedRows.length > 0}
              className="min-h-10 rounded-md bg-[#0078d4] px-4 py-2 text-sm font-semibold text-white hover:bg-[#106ebe] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Finalize combined pack
            </button>
            {downloadUrl && <a href={downloadUrl} download="combined-policy-pack.zip" className="text-sm font-semibold text-fluent-blue hover:underline">Download combined ZIP</a>}
          </div>
          {policySummary && (
            <section className="mt-6" aria-labelledby="output-policies-heading">
              <h3 id="output-policies-heading" className="text-lg font-semibold text-fluent-text">
                Output policies ({policySummary.length})
              </h3>
              <p className="mt-1 text-sm text-fluent-text-secondary">
                Compatible policies in the same area and scope are combined. Counts are top-level settings; grouped source packs may include policies emptied by deduplication.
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
