import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { settingIndex } from '../data.ts';
import { errorReply, fmtDefault, label, oneLine, readOnly } from '../format.ts';
import { relatedSettings } from './settings.ts';
import {
  INSTANCE, createInstanceWithRequiredChild, deploymentKind, instanceChildren, isCompatible, isIntegerDefinition, optionChildIds, parseImportedPolicy,
  requiredIds, validatePolicy,
} from '../../src/lib/community-pack.ts';
import { COMMUNITY_PLATFORM_IDS, COMMUNITY_TECHNOLOGIES, type CommunityPlatform } from '../../src/lib/community-constants.ts';
import { SettingInstanceSchema, type SettingInstance } from '../../src/lib/export-schemas.ts';
import { hasUsage, type SettingDefinition } from '../../src/lib/types.ts';

type Selection = { id: string; value: string | number };
type Input = { name: string; description?: string; platform: CommunityPlatform; settings: Selection[] };

export function createPolicy(input: Input, byId: Map<string, SettingDefinition>) {
  const lookup = (id: string) => byId.get(id);
  const selected = new Map<string, string | number>();
  for (const { id, value } of input.settings) {
    if (selected.has(id)) throw new Error(`Setting ${id} was supplied more than once.`);
    const definition = lookup(id);
    if (!definition) throw new Error(`Setting ${id} was not found in the catalog.`);
    if (!hasUsage(definition.settingUsage, 'configuration')) throw new Error(`${id} is not a configuration setting.`);
    if (!isCompatible(definition, input.platform)) throw new Error(`${id} is not available for ${input.platform}.`);
    if (deploymentKind(definition) !== 'Device configuration') throw new Error(`${id} requires a different policy type, which is not supported.`);
    if (definition.visibility && !definition.visibility.split(',').map((flag) => flag.trim()).includes('settingsCatalog')) {
      throw new Error(`${id} is not available in the Settings Catalog.`);
    }
    if (definition['@odata.type'] !== '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition' &&
        definition['@odata.type'] !== '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition') {
      throw new Error(`${id} is not a supported single-value choice or simple setting.`);
    }
    if (definition.valueDefinition?.isSecret || definition.valueDefinition?.['@odata.type']?.includes('Reference')) {
      throw new Error(`${id} requires a secret or tenant reference and cannot be generated.`);
    }
    selected.set(id, value);
  }
  if (!selected.size) throw new Error('Provide at least one setting and its value.');

  const dependencies = new Map<string, Set<string>>();
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const depths = new Map<string, number>();
  function collect(id: string): number {
    if (visiting.has(id)) throw new Error(`Circular setting dependency involving ${id}.`);
    if (visited.has(id)) return depths.get(id)!;
    visiting.add(id);
    const definition = lookup(id);
    if (!definition) throw new Error(`Parent setting ${id} was not found in the catalog.`);
    let depth = 0;
    for (const parentId of new Set((definition.dependentOn ?? []).map((dependency) => dependency.parentSettingId))) {
      const parent = lookup(parentId);
      if (!parent) throw new Error(`Parent setting ${parentId} was not found in the catalog.`);
      if (parent['@odata.type'] === '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition') {
        const children = dependencies.get(parentId) ?? new Set<string>();
        children.add(id);
        dependencies.set(parentId, children);
      }
      depth = Math.max(depth, collect(parentId) + 1);
    }
    visiting.delete(id);
    visited.add(id);
    depths.set(id, depth);
    return depth;
  }
  for (const id of selected.keys()) collect(id);

  const inferred = new Map<string, string>();
  for (const [parentId, children] of dependencies) {
    const parent = lookup(parentId)!;
    const options = (parent.options ?? []).filter((option) => [...children].every((childId) =>
      optionChildIds(parent, option.itemId).includes(childId) &&
      lookup(childId)?.dependentOn?.some((dependency) => dependency.parentSettingId === parentId && dependency.dependentOn === option.itemId)));
    const requested = selected.get(parentId);
    if (requested !== undefined) {
      if (!options.some((option) => option.itemId === requested)) throw new Error(`Selected option for ${parentId} does not support its requested child settings.`);
    } else if (options.length === 1) {
      inferred.set(parentId, options[0].itemId);
    } else {
      const choices = options.map((option) => `${option.displayName} (\`${option.itemId}\`)`).join(', ');
      throw new Error(options.length
        ? `Choose a parent option for ${parentId}: ${choices}.`
        : `No parent option for ${parentId} supports all requested child settings.`);
    }
  }
  const values = new Map([...selected, ...inferred]);
  const buildLookup = (id: string) => {
    const definition = lookup(id);
    const value = values.get(id);
    return definition?.options && typeof value === 'string'
      ? { ...definition, options: definition.options.filter((option) => option.itemId === value) }
      : definition;
  };
  const roots = new Map<string, SettingInstance>();
  for (const { id } of [...input.settings].sort((a, b) => depths.get(b.id)! - depths.get(a.id)!)) {
    const definition = lookup(id)!;
    const rootId = definition.rootDefinitionId || id;
    const root = buildLookup(rootId);
    if (!root) throw new Error(`Parent setting ${rootId} was not found in the catalog.`);
    roots.set(rootId, createInstanceWithRequiredChild(root, id, buildLookup, roots.get(rootId)));
  }

  const seen = new Set<string>();
  const definitions: SettingDefinition[] = [];
  function apply(instance: SettingInstance) {
    const id = instance.settingDefinitionId;
    const definition = lookup(id);
    if (!definition) throw new Error(`Setting ${id} was not found in the catalog.`);
    if (!hasUsage(definition.settingUsage, 'configuration')) throw new Error(`${id} is not a configuration setting.`);
    if (!isCompatible(definition, input.platform)) throw new Error(`${id} is not available for ${input.platform}.`);
    definitions.push(definition);
    const value = values.get(id);
    if (instance['@odata.type'] === INSTANCE.choice) {
      if (typeof value !== 'string') throw new Error(`Specify an option id for ${id}; use get_setting to see its options.`);
      if (!definition.options?.some((option) => option.itemId === value)) throw new Error(`Invalid option ${value} for ${id}.`);
      instance.choiceSettingValue.value = value;
      const requiredChildren = requiredIds(definition.options.find((option) => option.itemId === value)?.dependedOnBy);
      const requestedWithin = (child: SettingInstance): boolean =>
        values.has(child.settingDefinitionId) || instanceChildren(child).some(requestedWithin);
      instance.choiceSettingValue.children = instance.choiceSettingValue.children.filter((child) =>
        optionChildIds(definition, value).includes(child.settingDefinitionId) &&
        (requiredChildren.includes(child.settingDefinitionId) || requestedWithin(child)));
      seen.add(id);
    } else if (instance['@odata.type'] === INSTANCE.simple) {
      if (value === undefined) throw new Error(`Specify a value for required setting ${id}.`);
      if (isIntegerDefinition(definition)) {
        if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`${id} requires a whole number.`);
        instance.simpleSettingValue = { '@odata.type': '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue', value };
      } else {
        if (typeof value !== 'string' || definition.valueDefinition?.isSecret ||
            definition.valueDefinition?.['@odata.type'] !== '#microsoft.graph.deviceManagementConfigurationStringSettingValueDefinition') {
          throw new Error(`${id} requires a supported text value, not a secret or reference.`);
        }
        instance.simpleSettingValue = { '@odata.type': '#microsoft.graph.deviceManagementConfigurationStringSettingValue', value };
      }
      seen.add(id);
    } else if (instance['@odata.type'] !== INSTANCE.group && instance['@odata.type'] !== INSTANCE.groupCollection) {
      throw new Error(`${id} uses an unsupported collection type.`);
    }
    const required = instance['@odata.type'] === INSTANCE.choice
      ? requiredIds(definition.options?.find((option) => option.itemId === instance.choiceSettingValue.value)?.dependedOnBy)
      : instance['@odata.type'] === INSTANCE.group || instance['@odata.type'] === INSTANCE.groupCollection
        ? requiredIds(definition.dependedOnBy) : [];
    for (const child of required) {
      if (!lookup(child)) throw new Error(`Required setting ${child} is missing from the catalog.`);
    }
    instanceChildren(instance).forEach(apply);
  }
  for (const root of roots.values()) apply(root);
  for (const id of values.keys()) if (!seen.has(id)) throw new Error(`${id} is not available under the selected parent options.`);

  const supported = definitions.map((definition) => (definition.applicability?.technologies ?? '').split(',').map((flag) => flag.trim()));
  const technology = COMMUNITY_TECHNOLOGIES.find((item) => supported.every((flags) => flags.includes(item)));
  if (!technology) throw new Error('These settings do not share a supported deployment technology; use separate policies.');
  const policy = {
    name: input.name.trim(), description: input.description?.trim() ?? '', platforms: input.platform,
    technologies: technology, settings: [...roots.values()].map((settingInstance) => ({ settingInstance })),
  };
  if (!policy.name) throw new Error('Provide a policy name.');
  policy.settings.forEach(({ settingInstance }) => SettingInstanceSchema.parse(settingInstance));
  const issues = validatePolicy(policy, lookup);
  const errors = issues.filter((issue) => issue.level === 'error');
  if (errors.length) throw new Error(errors.map((issue) => `${issue.settingId ?? 'Policy'}: ${issue.message}`).join('\n'));
  const nearby = new Map<string, SettingDefinition>();
  for (const id of selected.keys()) {
    for (const setting of relatedSettings(lookup(id)!, byId.values())) {
      if (!values.has(setting.id) && isCompatible(setting, input.platform) && hasUsage(setting.settingUsage, 'configuration')) {
        nearby.set(setting.id, setting);
      }
    }
  }
  return {
    policy,
    nearby: [...nearby.values()],
    warnings: [
      ...[...inferred].map(([id, value]) => `Required parent ${lookup(id)?.displayName || id}: ${lookup(id)?.options?.find((option) => option.itemId === value)?.displayName || value} (\`${value}\`).`),
      ...issues.filter((issue) => issue.level === 'warning').map((issue) => `${issue.settingId}: ${issue.message}`),
    ],
  };
}

export function register(server: McpServer): void {
  server.registerTool('create_settings_policy', {
    title: 'Create a Settings Catalog policy JSON',
    description: 'Generate one unassigned Intune Management import policy as JSON for a custom policy pack. Before calling, search for settings, inspect their descriptions, defaults, nearby CSP settings and parent options via get_setting, and consult linked Microsoft documentation when needed and available. Identify and suggest additional settings needed for the requested outcome, including related settings that are not formal catalog dependencies; distinguish evidence from uncertainty and ask the user about unspecified choices. Do not guess or silently include unrelated settings. Automatically includes a formal parent choice only when exactly one catalog option supports the requested children; reports it. After calling, review any nearby settings returned as possible leads and revise the policy if needed before saving it. Use exact setting and option ids. Call once per policy and save each returned JSON using the client. Supports single-value choice, text and integer settings, including group or choice ancestors; collections, secrets, tenant references and template policies are not supported. Review and pilot before deployment.',
    inputSchema: {
      name: z.string().trim().min(1).max(200).describe('Policy name'),
      description: z.string().max(2000).optional(),
      platform: z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]]),
      settings: z.array(z.object({
        id: z.string().min(1).describe('Exact setting definition id'),
        value: z.union([z.string(), z.number()]).describe('Exact option id for a choice, or the text / whole-number value'),
      })).min(1).max(100),
    },
    annotations: readOnly,
  }, async (args) => {
    try {
      const { byId } = await settingIndex();
      const { policy, warnings, nearby } = createPolicy(args, byId);
      const leads = nearby.slice(0, 15).map((setting) =>
        `- ${label(setting)} — \`${setting.id}\`${setting.description ? ` — ${oneLine(setting.description, 400)}` : ''}${fmtDefault(setting) ? ` · Default: ${oneLine(fmtDefault(setting), 120)}` : ''}`);
      return { content: [
        { type: 'text' as const, text: `The following JSON is an unassigned Intune Management policy; review and pilot before deployment.${warnings.length ? `\nWarnings:\n${warnings.join('\n')}` : ''}${leads.length ? `\n\nNearby CSP settings to investigate before saving: these are possible leads, not confirmed prerequisites. Use get_setting and Microsoft documentation to determine whether the requested outcome needs any of them, suggest necessary additions, and regenerate if appropriate.\n${leads.join('\n')}${nearby.length > leads.length ? `\n...and ${nearby.length - leads.length} more nearby settings.` : ''}` : ''}` },
        { type: 'text' as const, text: JSON.stringify(policy, null, 2) },
      ] };
    } catch (error) {
      return errorReply(error instanceof Error ? error.message : String(error));
    }
  });
}

export async function selfCheck(): Promise<void> {
  const { byId } = await settingIndex();
  const prefix = 'device_vendor_msft_dmclient_provider_{providerid}_configrefresh_';
  const enabled = `${prefix}enabled`;
  const cadence = `${prefix}cadence`;
  const input: Input = { name: 'Config refresh', platform: 'windows10', settings: [
    { id: enabled, value: `${enabled}_true` }, { id: cadence, value: 60 },
  ] };
  const { policy } = createPolicy(input, byId);
  assert.equal(parseImportedPolicy(policy, 'fallback').name, input.name);
  const root = policy.settings[0].settingInstance;
  assert.equal(root['@odata.type'], INSTANCE.groupCollection);
  if (root['@odata.type'] !== INSTANCE.groupCollection) throw new Error('Expected group collection.');
  assert.deepEqual(root.groupSettingCollectionValue[0].children.map((child) => child.settingDefinitionId), [enabled, cadence]);
  assert.equal(root.groupSettingCollectionValue[0].children[0]['@odata.type'], INSTANCE.choice);
  const [choice, interval] = root.groupSettingCollectionValue[0].children;
  assert.ok(choice['@odata.type'] === INSTANCE.choice && choice.choiceSettingValue.value === `${enabled}_true`);
  assert.ok(interval['@odata.type'] === INSTANCE.simple && interval.simpleSettingValue.value === 60);
  assert.throws(() => createPolicy({ ...input, settings: [{ id: cadence, value: 29 }] }, byId), /at least 30/);
  const cadenceOnly = createPolicy({ ...input, settings: [{ id: cadence, value: 60 }] }, byId);
  assert.ok(cadenceOnly.nearby.some((setting) => setting.id === enabled), 'cadence suggests investigating the enablement setting');
  assert.ok(!createPolicy(input, byId).nearby.some((setting) => setting.id === enabled), 'already included settings are not suggested');
  assert.throws(() => createPolicy({ ...input, settings: [{ id: enabled, value: 'invalid' }] }, byId), /Invalid option/);
  assert.throws(() => createPolicy({ ...input, platform: 'macOS' }, byId), /not available/);
  assert.throws(() => createPolicy({ ...input, settings: [input.settings[0], input.settings[0]] }, byId), /more than once/);
  assert.throws(() => createPolicy({ ...input, settings: [{ id: 'missing', value: 'x' }] }, byId), /not found/);

  const parent = 'user_vendor_msft_policy_config_access16v2~policy~l_microsoftofficeaccess~l_applicationsettings~l_security~l_cryptography_l_setcngpasswordspincount';
  const child = `${parent}_l_setcngpasswordspincountspinid`;
  const childInput: Input = { name: 'Password spin count', platform: 'windows10', settings: [{ id: child, value: 1000 }] };
  const inferred = createPolicy(childInput, byId);
  const instance = inferred.policy.settings[0].settingInstance;
  assert.ok(instance['@odata.type'] === INSTANCE.choice && instance.choiceSettingValue.value === `${parent}_1`);
  assert.ok(instance['@odata.type'] === INSTANCE.choice && instance.choiceSettingValue.children[0].settingDefinitionId === child);
  assert.match(inferred.warnings.join('\n'), /Required parent.*Enabled/);
  const explicit = { id: parent, value: `${parent}_1` };
  assert.deepEqual(createPolicy({ ...childInput, settings: [explicit, ...childInput.settings] }, byId).policy, inferred.policy);
  assert.throws(() => createPolicy({ ...childInput, settings: [{ id: parent, value: `${parent}_0` }, ...childInput.settings] }, byId), /does not support/);

  const ambiguous = new Map(byId);
  const parentDef = byId.get(parent)!;
  const childDef = byId.get(child)!;
  const enabledOption = parentDef.options!.find((option) => option.itemId === `${parent}_1`)!;
  ambiguous.set(parent, { ...parentDef, options: [...parentDef.options!, { ...enabledOption, itemId: `${parent}_other`, displayName: 'Other' }] });
  ambiguous.set(child, { ...childDef, dependentOn: [...childDef.dependentOn!, { parentSettingId: parent, dependentOn: `${parent}_other` }] });
  assert.throws(() => createPolicy(childInput, ambiguous), /Choose a parent option/);
  assert.doesNotThrow(() => createPolicy({ ...childInput, settings: [explicit, ...childInput.settings] }, ambiguous));
}
