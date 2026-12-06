import assert from 'node:assert/strict';
import {
  findSettingConflicts,
  resolveSettingConflicts,
  settingConflictOwner,
  settingConflictRows,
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
const conflicts = findSettingConflicts(sources);
assert.equal(conflicts.length, 1);
assert.deepEqual(conflicts[0].settingIds, [firstChildId, parentId, secondChildId].sort());
assert.equal(conflicts[0].identical, false);
assert.equal(resolveSettingConflicts(sources, conflicts, {}).unresolved.length, 1);
assert.equal(settingConflictOwner(conflicts[0], {})?.baseline, 'pack-a');
const firstChildRow = settingConflictRows(conflicts[0]).find((row) => row.id === firstChildId);
assert.ok(firstChildRow);
assert.equal(settingConflictValueSource(conflicts[0], firstChildRow, {}), null);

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
const identicalConflicts = findSettingConflicts(identical);
assert.equal(identicalConflicts[0].identical, true);
assert.equal(settingConflictOwner(identicalConflicts[0], {})?.baseline, 'pack-a');
assert.equal(resolveSettingConflicts(identical, identicalConflicts, {}).sources.reduce((count, item) => count + item.policy.settings.length, 0), 1);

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

console.log('Policy pack combine checks passed.');
