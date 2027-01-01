import assert from 'node:assert/strict';
import { generateCombinedPackCsv, generateCombinedPackHtml } from '../src/lib/policy-pack-export';
import {
  analyzePolicyPacks,
  buildCombinedPolicies,
  findSettingConflicts,
  findSettingGroups,
  mergeBlockers,
  planCombinedPolicies,
  resolveSettingConflicts,
  settingConflictOwner,
  settingResolutionKey,
  settingConflictValueSource,
  type CombinePolicyFile,
} from '../src/lib/policy-pack-combine';

const parentId = 'device_parent';
const firstChildId = 'device_first_child';
const secondChildId = 'device_second_child';
const shared = (firstValue: string, secondValue: string, uniqueId: string) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance',
  settingDefinitionId: parentId,
  groupSettingCollectionValue: [{
    children: [
      { '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: firstChildId, choiceSettingValue: { value: firstValue, children: [] } },
      { '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: secondChildId, choiceSettingValue: { value: secondValue, children: [] } },
      { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: uniqueId, simpleSettingValue: { value: uniqueId } },
    ],
  }],
});
const source = (directory: string, settingInstance: unknown): CombinePolicyFile => ({
  baseline: directory,
  version: 'v1',
  directory,
  file: 'policy.json',
  policy: { name: directory, settings: [{ settingInstance }] },
});

const sources = [
  source('pack-a', shared('on', 'off', 'device_only_a')),
  source('pack-b', shared('off', 'on', 'device_only_b')),
  source('pack-c', { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: 'device_unrelated', simpleSettingValue: { value: 'yes' } }),
];
const nested = shared('on', 'on', 'unused');
nested.groupSettingCollectionValue[0].children.pop();
const comparison = analyzePolicyPacks([sources[0], source('pack-b', nested)]);
assert.deepEqual(comparison.totals, { overlaps: 2, matching: 1, conflicts: 1, unique: 1 });
assert.equal(comparison.matching[0].row.id, firstChildId);
assert.deepEqual(comparison.conflicting[0].row.ancestors, [parentId]);
assert.equal(comparison.unique[0].row.id, 'device_only_a');

const conflicts = findSettingConflicts(sources);
assert.equal(conflicts.length, 1);
assert.deepEqual(conflicts[0].settingIds, [firstChildId, parentId, secondChildId].sort());
assert.equal(conflicts[0].identical, false);
assert.equal(resolveSettingConflicts(sources, conflicts, {}).unresolved.length, 1);
assert.equal(settingConflictOwner(conflicts[0], {})?.baseline, 'pack-a');
const firstChildRow = conflicts[0].rows.find((row) => row.id === firstChildId);
assert.ok(firstChildRow);
assert.equal(settingConflictValueSource(conflicts[0], firstChildRow, {}), null);
assert.deepEqual(firstChildRow.matchingValues, [false, false]);

const partial = analyzePolicyPacks([
  source('pack-a', shared('on', 'off', 'device_only')),
  source('pack-b', shared('off', 'off', 'device_only')),
  source('pack-c', shared('on', 'off', 'device_only')),
]);
assert.deepEqual(partial.totals, { overlaps: 3, matching: 2, conflicts: 1, unique: 0 });
const partialRows = partial.groups[0].rows;
assert.deepEqual(partialRows.find((row) => row.id === firstChildId)?.matchingValues, [true, false, true]);
assert.deepEqual(partialRows.find((row) => row.id === parentId)?.matchingValues, [false, false, false]);

const resolutions = {
  [settingResolutionKey(conflicts[0], firstChildId)]: conflicts[0].candidates[1].key,
  [settingResolutionKey(conflicts[0], secondChildId)]: conflicts[0].candidates[0].key,
};
assert.equal(settingConflictOwner(conflicts[0], resolutions)?.baseline, 'pack-a');
assert.equal(settingConflictValueSource(conflicts[0], firstChildRow, resolutions)?.baseline, 'pack-b');
const kept = resolveSettingConflicts(sources, conflicts, resolutions);
assert.equal(kept.unresolved.length, 0);
assert.equal(kept.sources[0].policy.settings.length, 1);
assert.equal(kept.sources[1].policy.settings.length, 0);
assert.equal(kept.sources[2].policy.settings.length, 1);
assert.equal(findSettingConflicts(kept.sources).length, 0);
const mergedRoot = kept.sources[0].policy.settings[0].settingInstance as {
  groupSettingCollectionValue: Array<{ children: Array<{ settingDefinitionId: string; choiceSettingValue?: { value: string } }> }>;
};
const mergedChildren = mergedRoot.groupSettingCollectionValue[0].children;
assert.equal(mergedChildren.find((child) => child.settingDefinitionId === firstChildId)?.choiceSettingValue?.value, 'off');
assert.equal(mergedChildren.find((child) => child.settingDefinitionId === secondChildId)?.choiceSettingValue?.value, 'off');
assert.ok(mergedChildren.some((child) => child.settingDefinitionId === 'device_only_a'));
assert.ok(mergedChildren.some((child) => child.settingDefinitionId === 'device_only_b'));

const identical = [source('pack-a', shared('on', 'off', 'device_only')), source('pack-b', shared('on', 'off', 'device_only'))];
const identicalGroups = findSettingConflicts(identical);
assert.equal(identicalGroups[0].identical, true);
assert.equal(settingConflictOwner(identicalGroups[0], {})?.baseline, 'pack-a');
assert.equal(resolveSettingConflicts(identical, identicalGroups, {}).sources.reduce((count, item) => count + item.policy.settings.length, 0), 1);

const policySource = (directory: string, name: string, templateDisplayName?: string) => {
  const item = source(directory, shared('on', 'off', 'same'));
  return {
    ...item,
    policy: {
      ...item.policy,
      name,
      ...(templateDisplayName ? { templateReference: { templateDisplayName } } : {}),
    },
  };
};
const matchingAreas = findSettingConflicts([
  policySource('pack-a', 'MS - Win - D - Defender - Attack Surface Reduction Rules - 24H1'),
  policySource('pack-b', 'MS - Win - D - Attack Surface Reduction Rules - 26H2'),
])[0];
assert.deepEqual(matchingAreas.candidates.map((candidate) => candidate.policyArea), [
  'Attack Surface Reduction Rules',
  'Attack Surface Reduction Rules',
]);
const templateArea = findSettingConflicts([
  policySource('pack-a', 'Defender policy', 'Attack Surface Reduction Rules'),
  policySource('pack-b', 'Windows policy', 'Attack Surface Reduction Rules'),
])[0];
assert.equal(templateArea.candidates[0].policyArea, 'Attack Surface Reduction Rules');

const rootConflict = findSettingConflicts([
  source('pack-a', { '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: parentId, choiceSettingValue: { value: 'on', children: [] } }),
  source('pack-b', { '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: parentId, choiceSettingValue: { value: 'off', children: [] } }),
])[0];
assert.equal(settingConflictOwner(rootConflict, {}), null);
assert.equal(
  settingConflictOwner(rootConflict, { [settingResolutionKey(rootConflict, parentId)]: rootConflict.candidates[1].key })?.baseline,
  'pack-b'
);

const groupedInputs: CombinePolicyFile[] = [
  { ...source('a', { settingDefinitionId: 'one' }), policy: { name: 'MS - Win - D - Local Security - 26H2', description: 'First source', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: { settingDefinitionId: 'one' } }] } },
  { ...source('b', { settingDefinitionId: 'two' }), policy: { name: 'MS - Win - D - W365 - Local Security - 24H1', description: 'Second source warning', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: { settingDefinitionId: 'two' } }] } },
  { ...source('c', { settingDefinitionId: 'three' }), policy: { name: 'MS - Win - U - Local Security - 24H1', platforms: 'windows10', technologies: 'mdm', settings: [{ settingInstance: { settingDefinitionId: 'three' } }] } },
  { ...source('d', { settingDefinitionId: 'four' }), policy: { name: 'MS - Win - D - Local Security - 24H1', platforms: 'windows10', technologies: 'mdm', templateReference: { templateId: 'different' }, settings: [{ settingInstance: { settingDefinitionId: 'four' } }] } },
];
const plan = planCombinedPolicies(groupedInputs, 'Contoso');
const grouped = buildCombinedPolicies(plan, groupedInputs);
assert.equal(grouped.length, 3);
const merged = grouped.find((group) => group.sources.length === 2);
assert.ok(merged);
assert.equal(merged.name, 'Contoso - Device - Local Security');
assert.equal(merged.policy.settings.length, 2);
assert.equal(merged.policy.description, 'First source\nSecond source warning');
assert.ok(grouped.some((group) => group.name === 'Contoso - User - Local Security'));
assert.ok(grouped.some((group) => group.name === 'Contoso - Device - Local Security (2)'));
assert.equal(buildCombinedPolicies(plan, groupedInputs.map((item) => item.directory === 'a'
  ? { ...item, policy: { ...item.policy, settings: [] } }
  : item)).find((group) => group.name === merged.name)?.policy.settings.length, 1);
assert.equal(buildCombinedPolicies(plan, groupedInputs.map((item) => ({
  ...item, policy: { ...item.policy, settings: [] },
}))).length, 0);

for (const metadata of [
  { platforms: 'other' },
  { technologies: 'other' },
  { templateReference: { templateId: 'other' } },
]) {
  const different = [
    groupedInputs[0],
    { ...groupedInputs[1], policy: { ...groupedInputs[1].policy, ...metadata } },
  ];
  assert.equal(planCombinedPolicies(different).length, 2);
}
const unknownScope = [
  source('unknown-a', { settingDefinitionId: 'a' }),
  source('unknown-b', { settingDefinitionId: 'b' }),
].map((item) => ({ ...item, policy: { ...item.policy, name: 'Unrecognised policy' } }));
assert.equal(planCombinedPolicies(unknownScope).length, 2);
const collision = planCombinedPolicies([
  { ...groupedInputs[0], policy: { ...groupedInputs[0].policy, name: 'MS - Win - D - A/B - 26H2' } },
  { ...groupedInputs[1], policy: { ...groupedInputs[1].policy, name: 'MS - Win - D - A:B - 26H2' } },
]);
assert.equal(new Set(collision.map((group) => group.file.toLowerCase())).size, 2);

const differentTemplate = [
  source('pack-a', shared('on', 'off', 'same')),
  { ...source('pack-b', shared('on', 'off', 'same')), policy: {
    ...source('pack-b', shared('on', 'off', 'same')).policy,
    templateReference: { templateId: 'different' },
  } },
];
assert.throws(
  () => resolveSettingConflicts(differentTemplate, findSettingConflicts(differentTemplate), {}),
  /different scope, platform, technology or template metadata/
);
const differentScope = [
  policySource('pack-a', 'MS - Win - D - Local Security - 26H2'),
  policySource('pack-b', 'MS - Win - U - Local Security - 26H2'),
];
assert.throws(
  () => resolveSettingConflicts(differentScope, findSettingConflicts(differentScope), {}),
  /different scope/
);

const entry = (key: string, value: string) => ({
  children: [
    { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: 'paths_key', simpleSettingValue: { value: key } },
    { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: 'paths_value', simpleSettingValue: { value } },
  ],
});
const paths = (entries: ReturnType<typeof entry>[]) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance',
  settingDefinitionId: 'paths',
  groupSettingCollectionValue: entries,
});
const reversed = [source('a', paths([entry('SYSVOL', 'secure'), entry('NETLOGON', 'secure')])), source('b', paths([entry('NETLOGON', 'secure'), entry('SYSVOL', 'secure')]))];
const reversedGroup = findSettingConflicts(reversed)[0];
assert.equal(reversedGroup.rows.filter((row) => row.needsChoice).length, 0);
const reversedResult = resolveSettingConflicts(reversed, [reversedGroup], {});
assert.deepEqual((reversedResult.sources[0].policy.settings[0].settingInstance as ReturnType<typeof paths>).groupSettingCollectionValue,
  [entry('SYSVOL', 'secure'), entry('NETLOGON', 'secure')]);

const differentPaths = [
  source('a', paths([entry('SYSVOL', 'first'), entry('ONLY-A', 'a')])),
  source('b', paths([entry('SYSVOL', 'second'), entry('ONLY-B', 'b')])),
];
const pathConflict = findSettingConflicts(differentPaths)[0];
const pathRow = pathConflict.rows.find((row) => row.entryLabel === 'SYSVOL');
assert.ok(pathRow?.needsChoice);
const pathDecisions = { [settingResolutionKey(pathConflict, pathRow.key)]: pathConflict.candidates[1].key };
const pathResult = resolveSettingConflicts(differentPaths, [pathConflict], pathDecisions);
assert.deepEqual((pathResult.sources[0].policy.settings[0].settingInstance as ReturnType<typeof paths>).groupSettingCollectionValue,
  [entry('SYSVOL', 'second'), entry('ONLY-A', 'a'), entry('ONLY-B', 'b')]);
const twoConflicts = [
  source('a', paths([entry('SYSVOL', 'keep-sys'), entry('NETLOGON', 'discard-net')])),
  source('b', paths([entry('NETLOGON', 'keep-net'), entry('SYSVOL', 'discard-sys')])),
];
const twoConflict = findSettingConflicts(twoConflicts)[0];
const twoRows = twoConflict.rows.filter((row) => row.needsChoice);
assert.equal(twoRows.length, 2);
const twoDecisions = Object.fromEntries(twoRows.map((row) => [
  settingResolutionKey(twoConflict, row.key),
  twoConflict.candidates[row.entryLabel === 'SYSVOL' ? 0 : 1].key,
]));
const twoResult = resolveSettingConflicts(twoConflicts, [twoConflict], twoDecisions);
assert.deepEqual((twoResult.sources[0].policy.settings[0].settingInstance as ReturnType<typeof paths>).groupSettingCollectionValue,
  [entry('SYSVOL', 'keep-sys'), entry('NETLOGON', 'keep-net')]);
const reports = buildCombinedPolicies(planCombinedPolicies(twoConflicts, 'Policy <test>'), twoResult.sources);
const reportDefinitions = {
  paths: { displayName: 'Paths & rules', options: {} },
  paths_key: { displayName: 'Name', options: {} },
  paths_value: { displayName: 'Value', options: {} },
};
const reportCsv = generateCombinedPackCsv(reports, reportDefinitions, ['Warning, "<review>"']);
const reportHtml = generateCombinedPackHtml(reports, reportDefinitions, ['Warning, "<review>"'], new Date('2026-01-01T00:00:00Z'));
assert.ok(reportCsv.startsWith('\uFEFFOutput policy,'));
assert.ok(reportCsv.includes('"Warning, ""<review>"""'));
assert.ok(reportHtml.includes('Warning, &quot;&lt;review&gt;&quot;'));
assert.ok(reportHtml.includes('Paths &amp; rules'));
for (const report of [reportCsv, reportHtml]) {
  assert.ok(report.includes('SYSVOL'));
  assert.ok(report.includes('NETLOGON'));
  assert.ok(report.includes('Value'));
  assert.ok(report.includes('keep-sys'));
  assert.ok(report.includes('keep-net'));
  assert.ok(!report.includes('discard-sys'));
  assert.ok(!report.includes('discard-net'));
}
const formulaPolicy = source('a', { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: 'formula', simpleSettingValue: { value: '=1+1' } });
const formulaOutput = buildCombinedPolicies(planCombinedPolicies([formulaPolicy]), [formulaPolicy]);
assert.ok(generateCombinedPackCsv(formulaOutput, {}, []).includes("'=1+1"));
const duplicatePaths = [source('a', paths([entry('SYSVOL', 'a'), entry('SYSVOL', 'b')])), source('b', paths([entry('SYSVOL', 'c')]))];
assert.throws(() => analyzePolicyPacks(duplicatePaths), /Duplicate entry/);
const unkeyed = [source('a', paths([{ children: [] }, { children: [] }])), source('b', paths([{ children: [] }]))];
assert.throws(() => analyzePolicyPacks(unkeyed), /multiple unkeyed entries/);
assert.equal(planCombinedPolicies([groupedInputs[0]])[0].name, 'Device - Local Security');

// Policies that can never be merged are named before anyone is asked to choose values.
const onTemplate = (item: CombinePolicyFile, templateId: string): CombinePolicyFile => ({ ...item, policy: { ...item.policy, templateReference: { templateId } } });
const clash = [onTemplate(sources[0], 'template-1'), sources[1]];
const clashConflicts = findSettingConflicts(clash);
assert.deepEqual(mergeBlockers(sources, conflicts), []);
assert.equal(mergeBlockers(clash, clashConflicts).length, 1);
assert.match(mergeBlockers(clash, clashConflicts)[0], /"pack-a" \(pack-a v1\) and "pack-b" \(pack-b v1\).*template/);
assert.throws(() => resolveSettingConflicts(clash, clashConflicts, {
  [settingResolutionKey(clashConflicts[0], firstChildId)]: clashConflicts[0].candidates[0].key,
  [settingResolutionKey(clashConflicts[0], secondChildId)]: clashConflicts[0].candidates[0].key,
}), /"pack-a"/);
const underOtherParent = [sources[0], source('pack-b', { '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: firstChildId, choiceSettingValue: { value: 'off', children: [] } })];
const differentParents = analyzePolicyPacks(underOtherParent);
assert.match(differentParents.blockers[0], /pack-a.*pack-b.*different parent settings/);
assert.equal(differentParents.totals.overlaps, 1);
const nestedParent = (id: string) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance',
  settingDefinitionId: 'common_root',
  groupSettingValue: { children: [{ ...shared('on', 'off', 'same'), settingDefinitionId: id }] },
});
const nestedMismatch = analyzePolicyPacks([
  source('pack-a', nestedParent('parent_a')),
  source('pack-b', nestedParent('parent_b')),
]);
assert.equal(nestedMismatch.totals.matching, 3);
assert.deepEqual(nestedMismatch.matching[0].row.sourceAncestors, [
  ['common_root', 'parent_a'], ['common_root', 'parent_b'],
]);
assert.deepEqual(nestedMismatch.matching[0].row.ancestors, []);
assert.match(nestedMismatch.blockers[0], /pack-a.*pack-b.*different parent settings/);
const blockedMatch = analyzePolicyPacks([onTemplate(identical[0], 'other'), identical[1]]);
assert.equal(blockedMatch.totals.conflicts, 0);
assert.equal(blockedMatch.totals.matching, 3);
assert.match(blockedMatch.blockers[0], /pack-a.*pack-b.*template/);
const update = source('update', shared('on', 'off', 'unused'));
update.policy['@odata.type'] = '#microsoft.graph.windowsFeatureUpdateProfile';
assert.throws(() => analyzePolicyPacks([sources[0], update]), /Windows update Graph/);
assert.throws(() => analyzePolicyPacks([differentPaths[0], unkeyed[1]]), /safely match entries/);

const singleton = findSettingGroups([sources[2]])[0];
assert.equal(singleton.candidates.length, 1);
assert.equal(singleton.rows[0].id, 'device_unrelated');
assert.equal(findSettingConflicts([sources[2]]).length, 0);
const samePack = [
  source('pack-a', shared('on', 'off', 'device_only_a')),
  { ...source('pack-a', shared('off', 'on', 'device_only_b')), file: 'other-policy.json' },
];
assert.equal(findSettingConflicts(samePack).length, 0);
assert.ok(findSettingGroups(samePack).every((group) => group.candidates.length === 1));
assert.equal(analyzePolicyPacks(samePack).totals.overlaps, 0);
assert.equal(analyzePolicyPacks([...samePack, sources[1]]).totals.conflicts, 2);
const singleUnkeyed = findSettingGroups([unkeyed[0]])[0];
assert.deepEqual(singleUnkeyed.rows.filter((row) => row.entryLabel).map((row) => row.entryLabel), ['Entry 1', 'Entry 2']);
const choiceParent = (value: string, child: string) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance',
  settingDefinitionId: 'parent_choice',
  choiceSettingValue: { value, children: [
    { '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance', settingDefinitionId: child, simpleSettingValue: { value: child } },
  ] },
});
const choices = [source('a', choiceParent('on', 'on_child')), source('b', choiceParent('off', 'off_child'))];
const parentAnalysis = analyzePolicyPacks(choices);
assert.deepEqual(parentAnalysis.totals, { overlaps: 1, matching: 0, conflicts: 1, unique: 2 });
const choiceGroup = parentAnalysis.groups[0];
const rowsBefore = choiceGroup.rows;
assert.ok(rowsBefore.some((row) => row.id === 'on_child' && !row.repeated && row.ancestors.includes('parent_choice')));
assert.ok(rowsBefore.some((row) => row.id === 'off_child' && !row.repeated));
const selectedParent = { [settingResolutionKey(choiceGroup, 'parent_choice')]: choiceGroup.candidates[0].key };
const choiceOutput = resolveSettingConflicts(choices, [choiceGroup], selectedParent);
const rowsAfter = findSettingGroups(choiceOutput.sources)[0].rows;
assert.ok(rowsAfter.some((row) => row.id === 'on_child'));
assert.ok(!rowsAfter.some((row) => row.id === 'off_child'));
const choicePolicies = buildCombinedPolicies(planCombinedPolicies(choices), choiceOutput.sources);
const choiceDefinitions = { parent_choice: { displayName: 'Parent', options: { on: 'Enabled <yes>' } } };
const choiceCsv = generateCombinedPackCsv(choicePolicies, choiceDefinitions, []);
const choiceHtml = generateCombinedPackHtml(choicePolicies, choiceDefinitions, []);
assert.ok(choiceCsv.includes('Enabled <yes>'));
assert.ok(choiceHtml.includes('Enabled &lt;yes&gt;'));
assert.ok(choiceCsv.includes('on_child'));
assert.ok(!choiceCsv.includes('off_child'));

// Reordered ChoiceSettingCollectionInstance entries are identical (not a conflict) and merge children by option value.
const simpleChild = (id: string, value: string) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance',
  settingDefinitionId: id,
  simpleSettingValue: { value },
});
const choiceCollectionPolicy = (entries: Array<{ value: string; children: unknown[] }>) => ({
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance',
  settingDefinitionId: 'multi_choice',
  choiceSettingCollectionValue: entries,
});
const reordered = [
  source('a', choiceCollectionPolicy([
    { value: 'opt_b', children: [simpleChild('child_b', 'from-a')] },
    { value: 'opt_a', children: [simpleChild('child_a', 'only-a')] },
  ])),
  source('b', choiceCollectionPolicy([
    { value: 'opt_a', children: [simpleChild('child_a_extra', 'only-b')] },
    { value: 'opt_b', children: [simpleChild('child_b', 'from-a')] },
  ])),
];
const reorderedGroup = findSettingGroups(reordered)[0];
const reorderedRows = reorderedGroup.rows;
assert.ok(reorderedRows.some((row) => row.id === 'multi_choice' && row.identical && !row.needsChoice));
const reorderedOut = resolveSettingConflicts(reordered, [reorderedGroup], {});
assert.equal(reorderedOut.unresolved.length, 0);
const mergedCollection = (reorderedOut.sources[0].policy.settings[0].settingInstance as {
  choiceSettingCollectionValue: Array<{ value: string; children: Array<{ settingDefinitionId: string }> }>;
}).choiceSettingCollectionValue;
const optA = mergedCollection.find((entry) => entry.value === 'opt_a')!;
assert.deepEqual(optA.children.map((child) => child.settingDefinitionId).sort(), ['child_a', 'child_a_extra']);

console.log('Policy pack combine checks passed.');
