import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { endpointTemplates, settingIndex } from '../data.ts';
import { errorReply, fmtDefault, label, oneLine, readOnly } from '../format.ts';
import { relatedSettings } from './settings.ts';
import {
  INSTANCE, createInstanceWithRequiredChild, instanceChildren, isCompatible, isIntegerDefinition, isKnownTechnologies, optionChildIds, parseImportedPolicy,
  requiredIds, validatePolicy,
} from '../../src/lib/community-pack.ts';
import { COMMUNITY_PLATFORM_IDS, COMMUNITY_PLATFORMS, COMMUNITY_TECHNOLOGIES, type CommunityPlatform } from '../../src/lib/community-constants.ts';
import { SettingInstanceSchema, type SettingInstance } from '../../src/lib/export-schemas.ts';
import { hasUsage, isDeprecated, isDeprecatedOption, type SettingDefinition } from '../../src/lib/types.ts';
import { endpointInstance } from '../../src/lib/endpoint-template.ts';

type Selection = { id: string; value: string | number };
export type PolicyType = 'endpointSecurity' | 'settingsCatalog';
type Input = { name: string; description?: string; platform: CommunityPlatform; settings: Selection[]; policyType?: PolicyType };
const deprecatedError = (definition: SettingDefinition) =>
  new Error(`${definition.id} (${definition.displayName || definition.id}) is deprecated. Do not configure it; use search_settings to find the current setting for the same outcome.`);
type EndpointTemplates = Awaited<ReturnType<typeof endpointTemplates>>;

type PolicyBody = { name: string; description: string; platforms: CommunityPlatform; technologies: string; settings: Array<{ settingInstance: SettingInstance }> };
type OutputPolicy = PolicyBody & { templateReference?: { templateId: string; templateFamily: string; templateDisplayName: string; templateDisplayVersion: string | null } };

/** The policy converted to its Endpoint Security template, or undefined when no template contains these settings. */
function endpointPolicy(
  policy: PolicyBody, input: Input, selected: Map<string, string | number>,
  lookup: (id: string) => SettingDefinition | undefined, supported: string[][], templates: EndpointTemplates,
): OutputPolicy | undefined {
  const platformTemplates = templates.filter(({ template }) => template.platforms.split(',').map((flag) => flag.trim()).includes(input.platform));
  const matches = policy.settings.map(({ settingInstance }) => platformTemplates.filter(({ settingTemplates }) =>
    settingTemplates.some((target) => target.settingInstanceTemplate.settingDefinitionId === settingInstance.settingDefinitionId)));
  for (const id of selected.keys()) {
    const rootId = lookup(id)?.rootDefinitionId || id;
    if (rootId === id) continue;
    const rootIndex = policy.settings.findIndex(({ settingInstance }) => settingInstance.settingDefinitionId === rootId);
    if (rootIndex >= 0 && !matches[rootIndex].length && platformTemplates.some(({ settingTemplates }) =>
      settingTemplates.some((target) => target.settingInstanceTemplate.settingDefinitionId === id))) {
      throw new Error(`${id} is available in Endpoint Security, but its catalog parent cannot be converted to that template safely. Use policyType settingsCatalog only if the user wants a Settings Catalog policy.`);
    }
  }
  const isUsable = ({ template, settingTemplates }: EndpointTemplates[number]) =>
    template.allowUnmanagedSettings === false && !/preview/i.test(template.displayName) &&
    isKnownTechnologies(template.technologies) &&
    template.technologies.split(',').some((technology) => supported.every((flags) => flags.includes(technology.trim()))) &&
    settingTemplates.every(({ settingInstanceTemplate }) => settingInstanceTemplate.isRequired !== true);
  const eligible = matches.map((profiles, index) => profiles.filter((profile) => {
    if (!isUsable(profile)) return false;
    const target = profile.settingTemplates.find((item) => item.settingInstanceTemplate.settingDefinitionId === policy.settings[index].settingInstance.settingDefinitionId)!;
    return !!endpointInstance(policy.settings[index].settingInstance, target);
  }));
  for (const [index, profiles] of matches.entries()) {
    if (profiles.length && !eligible[index].length) {
      throw new Error(`${policy.settings[index].settingInstance.settingDefinitionId} exists in Endpoint Security, but no available template safely supports the requested value. Cannot generate this policy; use policyType settingsCatalog only if the user wants a Settings Catalog policy.`);
    }
  }
  if (eligible.some((profiles) => profiles.length) && eligible.some((profiles) => !profiles.length)) {
    const types = eligible.map((profiles, index) => `${policy.settings[index].settingInstance.settingDefinitionId}: ${profiles.length ? profiles.map(({ template }) => template.displayName).join(', ') : 'Settings Catalog'}`);
    throw new Error(`Endpoint Security and Settings Catalog settings need separate policies. Generate one policy for each type, or pass policyType settingsCatalog if the user wants them all in Settings Catalog:\n${types.join('\n')}`);
  }
  if (!eligible[0].length) return undefined;
  const common = eligible[0].filter((profile) => eligible.every((profiles) => profiles.some(({ template }) => template.id === profile.template.id)));
  if (!common.length) {
    const options = eligible.map((profiles, index) => `${policy.settings[index].settingInstance.settingDefinitionId}: ${profiles.map(({ template }) => template.displayName).join(', ')}`);
    throw new Error(`These settings require separate Endpoint Security templates. Generate separate policies:\n${options.join('\n')}`);
  }
  const profile = common.sort((a, b) =>
    Number(b.template.technologies.split(',').includes('mdm')) - Number(a.template.technologies.split(',').includes('mdm')) ||
    a.template.id.localeCompare(b.template.id))[0];
  return {
    ...policy,
    technologies: profile.template.technologies,
    templateReference: {
      templateId: profile.template.id, templateFamily: profile.template.templateFamily,
      templateDisplayName: profile.template.displayName, templateDisplayVersion: profile.template.displayVersion,
    },
    settings: policy.settings.map(({ settingInstance }) => {
      const target = profile.settingTemplates.find((item) => item.settingInstanceTemplate.settingDefinitionId === settingInstance.settingDefinitionId)!;
      const converted = endpointInstance(settingInstance, target);
      if (!converted) throw new Error(`Endpoint Security conversion failed for ${settingInstance.settingDefinitionId}.`);
      return { settingInstance: SettingInstanceSchema.parse(converted) };
    }),
  };
}

export function createPolicy(input: Input, byId: Map<string, SettingDefinition>, templates: EndpointTemplates) {
  const lookup = (id: string) => byId.get(id);
  const selected = new Map<string, string | number>();
  for (const { id, value } of input.settings) {
    if (selected.has(id)) throw new Error(`Setting ${id} was supplied more than once.`);
    const definition = lookup(id);
    if (!definition) throw new Error(`Setting ${id} was not found in the catalog.`);
    if (isDeprecated(definition)) throw deprecatedError(definition);
    if (!hasUsage(definition.settingUsage, 'configuration')) throw new Error(`${id} is not a configuration setting.`);
    if (!isCompatible(definition, input.platform)) throw new Error(`${id} is not available for ${input.platform}.`);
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
    const options = (parent.options ?? []).filter((option) => !isDeprecatedOption(option) && [...children].every((childId) =>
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
    if (isDeprecated(definition)) throw deprecatedError(definition);
    if (!hasUsage(definition.settingUsage, 'configuration')) throw new Error(`${id} is not a configuration setting.`);
    if (!isCompatible(definition, input.platform)) throw new Error(`${id} is not available for ${input.platform}.`);
    definitions.push(definition);
    const value = values.get(id);
    if (instance['@odata.type'] === INSTANCE.choice) {
      if (typeof value !== 'string') throw new Error(`Specify an option id for ${id}; use get_setting to see its options.`);
      const option = definition.options?.find((item) => item.itemId === value);
      if (!option) throw new Error(`Invalid option ${value} for ${id}.`);
      if (isDeprecatedOption(option)) throw new Error(`Option ${value} for ${id} is deprecated. Choose a current option; use get_setting to see them.`);
      instance.choiceSettingValue.value = value;
      const requiredChildren = requiredIds(option.dependedOnBy);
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
  const rootFlags = [...roots.keys()].flatMap((id) => (lookup(id)?.applicability?.technologies ?? '').split(',').map((flag) => flag.trim()));
  // macOS and iOS policies carry two technologies and a setting needs only one of them; the policy claims those its settings support.
  const apple = COMMUNITY_PLATFORMS[input.platform].technologies[0].split(',');
  const technology = apple.length > 1 && supported.every((flags) => apple.some((item) => flags.includes(item)))
    ? apple.filter((item) => rootFlags.includes(item)).join(',')
    : COMMUNITY_TECHNOLOGIES.find((item) => supported.every((flags) => flags.includes(item)));
  if (!technology) throw new Error('These settings do not share a supported deployment technology; use separate policies.');
  const policy: PolicyBody = {
    name: input.name.trim(), description: input.description?.trim() ?? '', platforms: input.platform,
    technologies: technology, settings: [...roots.values()].map((settingInstance) => ({ settingInstance })),
  };
  if (!policy.name) throw new Error('Provide a policy name.');
  policy.settings.forEach(({ settingInstance }) => SettingInstanceSchema.parse(settingInstance));
  const issues = validatePolicy(policy, lookup);
  const errors = issues.filter((issue) => issue.level === 'error');
  if (errors.length) throw new Error(errors.map((issue) => `${issue.settingId ?? 'Policy'}: ${issue.message}`).join('\n'));

  let output: OutputPolicy = policy;
  if (input.policyType !== 'settingsCatalog') output = endpointPolicy(policy, input, selected, lookup, supported, templates) ?? policy;
  if (!output.templateReference) {
    if (input.policyType === 'endpointSecurity') {
      throw new Error(`No ${input.platform} Endpoint Security profile contains these settings. Generate a Settings Catalog policy (policyType settingsCatalog) only if the user accepts one.`);
    }
    for (const { settingInstance } of policy.settings) {
      const definition = lookup(settingInstance.settingDefinitionId)!;
      if (definition.visibility && !definition.visibility.split(',').map((flag) => flag.trim()).includes('settingsCatalog')) {
        throw new Error(`${definition.id} is not available in the Settings Catalog${input.policyType === 'settingsCatalog' ? '; it can only be configured through Endpoint Security' : ' and no compatible Endpoint Security template was found'}.`);
      }
    }
  }
  const nearby = new Map<string, SettingDefinition>();
  for (const id of selected.keys()) {
    for (const setting of relatedSettings(lookup(id)!, byId.values())) {
      if (!values.has(setting.id) && isCompatible(setting, input.platform) && hasUsage(setting.settingUsage, 'configuration')) {
        nearby.set(setting.id, setting);
      }
    }
  }
  return {
    policy: output,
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
    description: 'Generate one unassigned Intune Settings Catalog or Endpoint Security import policy as JSON for a custom policy pack, including Windows Update client settings represented in the Settings Catalog. For a native WUfB profile in the Intune Windows Update section, use create_wufb_policy instead. For a large request, first use suggest_policy_groups to plan logically related policies, like the Microsoft baseline packs, and call this tool once per group. Track every source control and report unresolved, conflicting or unsupported requirements. On every platform, Endpoint Security is the default: settings an Endpoint Security profile contains are generated as that profile, and mixes with Settings Catalog-only settings are rejected so each type gets its own policy. Pass policyType settingsCatalog only when the user explicitly asks for Settings Catalog, or endpointSecurity to require a profile. Deprecated settings and options are rejected: never recommend them; find the current replacement with search_settings. Call again separately for each policy when instructed. Before calling, search for settings, inspect descriptions, defaults, nearby CSP settings and parent options via get_setting, and consult linked Microsoft documentation when needed and available. Suggest additional settings needed for the requested outcome; distinguish evidence from uncertainty and ask about unspecified choices. Automatically includes a formal parent choice only when exactly one catalog option supports the requested children; reports it. Review nearby settings returned as possible leads and revise if needed. Use exact setting and option ids; save each returned JSON using the client. Supports single-value choice, text and integer settings, including group or choice ancestors; collections, secrets and tenant references are not supported. Review and pilot before deployment.',
    inputSchema: {
      name: z.string().trim().min(1).max(200).describe('Policy name'),
      description: z.string().max(2000).optional(),
      platform: z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]]),
      settings: z.array(z.object({
        id: z.string().min(1).describe('Exact setting definition id'),
        value: z.union([z.string(), z.number()]).describe('Exact option id for a choice, or the text / whole-number value'),
      })).min(1).max(100),
      policyType: z.enum(['endpointSecurity', 'settingsCatalog']).optional().describe('Omit to prefer Endpoint Security. settingsCatalog only when the user explicitly asks for a Settings Catalog policy.'),
    },
    annotations: readOnly,
  }, async (args) => {
    try {
      const [{ byId }, templates] = await Promise.all([settingIndex(), endpointTemplates()]);
      const { policy, warnings, nearby } = createPolicy(args, byId, templates);
      const leads = nearby.slice(0, 15).map((setting) =>
        `- ${label(setting)} — \`${setting.id}\`${setting.description ? ` — ${oneLine(setting.description, 400)}` : ''}${fmtDefault(setting) ? ` · Default: ${oneLine(fmtDefault(setting), 120)}` : ''}`);
      return { content: [
        { type: 'text' as const, text: `The following JSON is an unassigned ${policy.templateReference ? `Endpoint Security ${policy.templateReference.templateDisplayName}` : 'Settings Catalog'} Intune Management policy; review and pilot before deployment.${warnings.length ? `\nWarnings:\n${warnings.join('\n')}` : ''}${leads.length ? `\n\nNearby CSP settings to investigate before saving: these are possible leads, not confirmed prerequisites. Use get_setting and Microsoft documentation to determine whether the requested outcome needs any of them, suggest necessary additions, and regenerate if appropriate.\n${leads.join('\n')}${nearby.length > leads.length ? `\n...and ${nearby.length - leads.length} more nearby settings.` : ''}` : ''}` },
        { type: 'text' as const, text: JSON.stringify(policy, null, 2) },
      ] };
    } catch (error) {
      return errorReply(error instanceof Error ? error.message : String(error));
    }
  });
}

export async function selfCheck(): Promise<void> {
  const { byId } = await settingIndex();
  const templates: EndpointTemplates = [];
  const wufbClientId = 'device_vendor_msft_policy_config_update_allowmuupdateservice';
  const wufbClientOption = `${wufbClientId}_1`;
  const wufbClientPolicy = createPolicy({
    name: 'WUfB client setting',
    platform: 'windows10',
    settings: [{ id: wufbClientId, value: wufbClientOption }],
  }, byId, templates).policy.settings[0].settingInstance;
  assert.ok(wufbClientPolicy['@odata.type'] === INSTANCE.choice);
  assert.equal(wufbClientPolicy.choiceSettingValue.value, wufbClientOption);

  const prefix = 'device_vendor_msft_dmclient_provider_{providerid}_configrefresh_';
  const enabled = `${prefix}enabled`;
  const cadence = `${prefix}cadence`;
  const input: Input = { name: 'Config refresh', platform: 'windows10', settings: [
    { id: enabled, value: `${enabled}_true` }, { id: cadence, value: 60 },
  ] };
  const { policy } = createPolicy(input, byId, templates);
  assert.equal(parseImportedPolicy(policy, 'fallback').name, input.name);
  const root = policy.settings[0].settingInstance;
  assert.equal(root['@odata.type'], INSTANCE.groupCollection);
  if (root['@odata.type'] !== INSTANCE.groupCollection) throw new Error('Expected group collection.');
  assert.deepEqual(root.groupSettingCollectionValue[0].children.map((child) => child.settingDefinitionId), [enabled, cadence]);
  assert.equal(root.groupSettingCollectionValue[0].children[0]['@odata.type'], INSTANCE.choice);
  const [choice, interval] = root.groupSettingCollectionValue[0].children;
  assert.ok(choice['@odata.type'] === INSTANCE.choice && choice.choiceSettingValue.value === `${enabled}_true`);
  assert.ok(interval['@odata.type'] === INSTANCE.simple && interval.simpleSettingValue.value === 60);
  assert.throws(() => createPolicy({ ...input, settings: [{ id: cadence, value: 29 }] }, byId, templates), /at least 30/);
  const cadenceOnly = createPolicy({ ...input, settings: [{ id: cadence, value: 60 }] }, byId, templates);
  assert.ok(cadenceOnly.nearby.some((setting) => setting.id === enabled), 'cadence suggests investigating the enablement setting');
  assert.ok(!createPolicy(input, byId, templates).nearby.some((setting) => setting.id === enabled), 'already included settings are not suggested');
  assert.throws(() => createPolicy({ ...input, settings: [{ id: enabled, value: 'invalid' }] }, byId, templates), /Invalid option/);
  assert.throws(() => createPolicy({ ...input, platform: 'macOS' }, byId, templates), /not available/);
  assert.throws(() => createPolicy({ ...input, settings: [input.settings[0], input.settings[0]] }, byId, templates), /more than once/);
  assert.throws(() => createPolicy({ ...input, settings: [{ id: 'missing', value: 'x' }] }, byId, templates), /not found/);

  const parent = 'user_vendor_msft_policy_config_access16v2~policy~l_microsoftofficeaccess~l_applicationsettings~l_security~l_cryptography_l_setcngpasswordspincount';
  const child = `${parent}_l_setcngpasswordspincountspinid`;
  const childInput: Input = { name: 'Password spin count', platform: 'windows10', settings: [{ id: child, value: 1000 }] };
  const inferred = createPolicy(childInput, byId, templates);
  const instance = inferred.policy.settings[0].settingInstance;
  assert.ok(instance['@odata.type'] === INSTANCE.choice && instance.choiceSettingValue.value === `${parent}_1`);
  assert.ok(instance['@odata.type'] === INSTANCE.choice && instance.choiceSettingValue.children[0].settingDefinitionId === child);
  assert.match(inferred.warnings.join('\n'), /Required parent.*Enabled/);
  const explicit = { id: parent, value: `${parent}_1` };
  assert.deepEqual(createPolicy({ ...childInput, settings: [explicit, ...childInput.settings] }, byId, templates).policy, inferred.policy);
  assert.throws(() => createPolicy({ ...childInput, settings: [{ id: parent, value: `${parent}_0` }, ...childInput.settings] }, byId, templates), /does not support/);

  const ambiguous = new Map(byId);
  const parentDef = byId.get(parent)!;
  const childDef = byId.get(child)!;
  const enabledOption = parentDef.options!.find((option) => option.itemId === `${parent}_1`)!;
  ambiguous.set(parent, { ...parentDef, options: [...parentDef.options!, { ...enabledOption, itemId: `${parent}_other`, displayName: 'Other' }] });
  ambiguous.set(child, { ...childDef, dependentOn: [...childDef.dependentOn!, { parentSettingId: parent, dependentOn: `${parent}_other` }] });
  assert.throws(() => createPolicy(childInput, ambiguous, templates), /Choose a parent option/);
  assert.doesNotThrow(() => createPolicy({ ...childInput, settings: [explicit, ...childInput.settings] }, ambiguous, templates));
}
