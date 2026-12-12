import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { baselineGroupTopics, categoryById, settingIndex } from '../data.ts';
import { errorReply, label, oneLine, readOnly, reply } from '../format.ts';
import { deploymentKind } from '../../src/lib/community-pack.ts';
import { getSettingScope, type SettingCategory, type SettingDefinition } from '../../src/lib/types.ts';

type GroupHint =
  | { id: string; error: string }
  | {
    id: string; name: string; category: string; categoryDescription?: string;
    scope: ReturnType<typeof getSettingScope>; platform?: string; technologies?: string;
    deploymentKind: string; rootId: string; baselineTopics: string[]; topicFromRoot?: boolean;
  };

export function policyGroupHints(
  ids: string[],
  definitions: Map<string, SettingDefinition>,
  categories: Map<string, SettingCategory>,
  topics: Map<string, Set<string>>,
): GroupHint[] {
  return ids.map((id) => {
    const setting = definitions.get(id);
    if (!setting) return { id, error: 'Setting not found in the catalog.' };
    const rootId = setting.rootDefinitionId || id;
    const direct = topics.get(id);
    const inherited = direct ? undefined : topics.get(rootId);
    const category = categories.get(setting.categoryId);
    return {
      id, name: label(setting), category: category?.displayName ?? setting.categoryId,
      categoryDescription: category?.description ? oneLine(category.description, 300) : undefined,
      scope: getSettingScope(setting.baseUri),
      platform: setting.applicability?.platform, technologies: setting.applicability?.technologies,
      deploymentKind: deploymentKind(setting), rootId,
      baselineTopics: [...(direct ?? inherited ?? [])].sort(),
      ...(inherited ? { topicFromRoot: true } : {}),
    };
  });
}

export function candidateGroups(hints: GroupHint[]) {
  const grouped = new Map<string, { topic: string; scope: string; deploymentKind: string; ids: string[] }>();
  const needsReview: string[] = [];
  for (const hint of hints) {
    if ('error' in hint || hint.baselineTopics.length !== 1 || hint.scope === 'unknown') {
      needsReview.push(hint.id);
      continue;
    }
    const topic = hint.baselineTopics[0];
    const key = JSON.stringify([topic, hint.scope, hint.deploymentKind]);
    const group = grouped.get(key) ?? { topic, scope: hint.scope, deploymentKind: hint.deploymentKind, ids: [] };
    group.ids.push(hint.id);
    grouped.set(key, group);
  }
  return { groups: [...grouped.values()], needsReview };
}

export function register(server: McpServer): void {
  server.registerTool('suggest_policy_groups', {
    title: 'Plan logical policy groups',
    description: 'For a large custom policy pack, pass resolved catalog setting ids to get tentative policy groups based on Microsoft baseline pack topics, plus category, scope, platform, deployment kind and root for each setting. Review and refine these candidates using setting descriptions and the user’s instructions; assign needsReview settings to related topics where appropriate. Hints are not definitive and missing topics do not mean a setting is unsupported. Separate incompatible platforms, scopes, deployment types, technologies and Endpoint Security templates; keep dependent settings together. Use get_setting to resolve values and prerequisites, then call create_settings_policy once per group. Account for all source controls, including ambiguous, conflicting, unsupported or unmatched ones; never silently drop or invent a requirement.',
    inputSchema: {
      ids: z.array(z.string().trim().min(1)).min(1).max(500).describe('Resolved setting definition ids; batch larger requests.'),
    },
    annotations: readOnly,
  }, async ({ ids }) => {
    try {
      const [{ byId }, categories, topics] = await Promise.all([settingIndex(), categoryById(), baselineGroupTopics()]);
      const hints = policyGroupHints(ids, byId, categories, topics);
      return reply(`Tentative groups and hints, not a finished policy plan. Review needsReview and validate platforms, values, dependencies, Endpoint Security templates and compatibility using get_setting and create_settings_policy. Report unmatched or unsupported source controls.\n\n${JSON.stringify({ ...candidateGroups(hints), settings: hints }, null, 2)}`);
    } catch (error) {
      return errorReply((error as Error).message);
    }
  });
}

export async function selfCheck(): Promise<void> {
  const [{ byId }, categories, topics] = await Promise.all([settingIndex(), categoryById(), baselineGroupTopics()]);
  const known = 'device_vendor_msft_policy_config_browser_allowautofill';
  const definition = byId.get(known);
  assert.ok(definition);
  const hints = policyGroupHints([known, 'missing'], byId, categories, topics);
  assert.ok(!('error' in hints[0]) && hints[0].baselineTopics.includes('Browser'));
  assert.ok('error' in hints[1]);
  assert.equal(hints[1].error, 'Setting not found in the catalog.');
  const child = { ...definition, id: 'test-child', rootDefinitionId: known };
  const inherited = policyGroupHints([child.id], new Map([[child.id, child]]), categories, topics)[0];
  assert.ok(!('error' in inherited) && inherited.baselineTopics.includes('Browser'));
  assert.equal(inherited.topicFromRoot, true);
  const unmapped = policyGroupHints([known], byId, categories, new Map())[0];
  assert.ok(!('error' in unmapped));
  assert.deepEqual(unmapped.baselineTopics, []);
  const plan = candidateGroups([hints[0], inherited, hints[1], unmapped]);
  assert.deepEqual(plan.groups[0].ids, [known, child.id]);
  assert.deepEqual(plan.needsReview, ['missing', known]);
  assert.deepEqual(candidateGroups([{ ...hints[0], baselineTopics: ['Browser', 'Security'] }]).needsReview, [known]);
  const separate = candidateGroups([
    hints[0],
    { ...hints[0], id: 'user', scope: 'user' },
    { ...hints[0], id: 'enrollment', deploymentKind: 'Enrollment configuration' },
    { ...hints[0], id: 'unknown', scope: 'unknown' },
  ]);
  assert.deepEqual(separate.groups.map((group) => group.ids), [[known], ['user'], ['enrollment']]);
  assert.deepEqual(separate.needsReview, ['unknown']);
}
