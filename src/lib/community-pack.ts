import { z } from 'zod';
import { SettingInstanceSchema, type SettingInstance } from './export-schemas';
import type { SettingDefinition } from './types';
import {
  parseImportedWindowsUpdatePolicy,
  WINDOWS_UPDATE_POLICY_TYPES,
  WindowsUpdatePolicyPayloadSchema,
  type WindowsUpdatePolicyType,
} from './windows-update-policy';
import { COMMUNITY_LICENSE, COMMUNITY_PLATFORMS, COMMUNITY_PLATFORM_IDS, COMMUNITY_TECHNOLOGIES, type CommunityPlatform, type Person } from './community-constants';

export * from './community-constants';

// Shared by the editor, the submission Worker (community-submit/), the build and CI.
// Keep this file free of browser, Node and React imports.

export const COMMUNITY_SCHEMA_VERSION = 1;

export const LIMITS = {
  title: 60,
  edition: 40,
  // Shown on the pack card, so it stays short.
  description: 200,
  justification: 2000,
  notes: 2000,
  changeNotes: 1000,
  references: 10,
  referenceLength: 300,
  policies: 40,
  policyName: 120,
  policyDescription: 1000,
  settings: 2000,
  stringValue: 4000,
  collectionValues: 200,
  depth: 12,
  submissionBytes: 2_000_000,
} as const;

export const MIN_LENGTH = { title: 3, description: 20, justification: 80 } as const;

// Control, bidi-override and invisible (zero-width, soft hyphen) characters.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** Strips control, bidi-override and invisible characters, normalises newlines and trims. */
export function cleanText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').trim();
}

const text = (max: number, min = 0) => z.string().transform(cleanText).pipe(z.string().min(min).max(max));
const line = (max: number, min = 0) => z.string().transform((value) => cleanText(value).replace(/\s+/g, ' ')).pipe(z.string().min(min).max(max));

export const PACK_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
export const VERSION_PATTERN = /^[0-9A-Za-z](?:[0-9A-Za-z.-]{0,30}[0-9A-Za-z])?$/;
export const POLICY_FILE_PATTERN = /^\d{2}-[a-z0-9-]{1,60}\.json$/;
/** Ids that collide with routes under /policy-packs/community/. */
const RESERVED_IDS = new Set(['editor', 'index', 'none']);
/** Folder names Windows cannot create ("nul", "aux.1"); one merged pack would break every Windows checkout. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

export const PackIdSchema = z.string().regex(PACK_ID_PATTERN, 'Use 1-50 lowercase letters, numbers and single hyphens.').refine((id) => !id.includes('--'), 'Use single hyphens.')
  .refine((id) => !RESERVED_IDS.has(id) && !WINDOWS_DEVICE.test(id), 'This id is reserved. Choose another.');
// The version is also a folder and a branch name: no doubled punctuation, ".lock" ending or Windows device names.
export const VersionSchema = z.string().regex(VERSION_PATTERN, 'Use 1-32 letters, numbers, dots or hyphens.')
  .refine((version) => !/[.-]{2}|\.lock$/i.test(version) && !WINDOWS_DEVICE.test(version), 'Use single dots or hyphens, and avoid reserved names such as "con" or "nul".');

const ReferenceSchema = z.string().trim().max(LIMITS.referenceLength).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}, 'References must be https:// links.').transform((value) => new URL(value).href);

/** Fields the contributor edits. Everything else in the manifest is derived server-side. */
export const ManifestInputSchema = z.object({
  id: PackIdSchema,
  version: VersionSchema,
  title: line(LIMITS.title, MIN_LENGTH.title),
  edition: line(LIMITS.edition, 1).optional(),
  description: line(LIMITS.description, MIN_LENGTH.description),
  references: z.array(ReferenceSchema).max(LIMITS.references).default([]),
  notes: text(LIMITS.notes).optional(),
  changeNotes: text(LIMITS.changeNotes).optional(),
  catalogSnapshot: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
}).strict();
export type ManifestInput = z.input<typeof ManifestInputSchema>;

const SettingEntrySchema = z.object({ settingInstance: SettingInstanceSchema });

/** Present on Endpoint Security policies; without it Intune imports the policy as a plain Settings Catalog policy. */
export const TemplateReferenceSchema = z.object({
  templateId: z.string().min(1).max(100),
  templateFamily: z.string().max(100),
  templateDisplayName: z.string().max(200).nullish(),
  templateDisplayVersion: z.string().max(100).nullish(),
});
export type TemplateReference = z.output<typeof TemplateReferenceSchema>;

export const PolicyInputSchema = z.object({
  name: line(LIMITS.policyName, 1),
  description: text(LIMITS.policyDescription).default(''),
  platforms: z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]]),
  technologies: z.string(),
  settings: z.array(SettingEntrySchema),
  templateReference: TemplateReferenceSchema.optional(),
  windowsUpdatePolicy: WindowsUpdatePolicyPayloadSchema.optional(),
}).strict().superRefine((policy, ctx) => {
  if (policy.windowsUpdatePolicy ? policy.settings.length > 0 : policy.settings.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['settings'],
      message: policy.windowsUpdatePolicy ? 'A Windows update policy cannot also contain Settings Catalog settings.' : 'Add at least one setting.',
    });
  }
  if (!isKnownTechnologies(policy.technologies)) {
    ctx.addIssue({ code: 'custom', path: ['technologies'], message: `Unsupported technologies for ${COMMUNITY_PLATFORMS[policy.platforms].label}.` });
  }
  if (policy.windowsUpdatePolicy && policy.platforms !== 'windows10') {
    ctx.addIssue({ code: 'custom', path: ['platforms'], message: 'Windows update policies must target Windows 10/11.' });
  }
});
export type PolicyInput = z.input<typeof PolicyInputSchema>;

export const SubmissionSchema = z.object({
  mode: z.enum(['new', 'edit', 'newVersion']),
  licenseAccepted: z.boolean(),
  // updatedAt is the source manifest's timestamp when the edit started; the Worker rejects the edit if it has moved on.
  source: z.object({ id: PackIdSchema, version: VersionSchema, updatedAt: z.string().max(40).optional() }).optional(),
  manifest: ManifestInputSchema,
  // Goes into the pull request body only; never published in the manifest.
  justification: text(LIMITS.justification).optional(),
  policies: z.array(PolicyInputSchema).min(1, 'Add at least one policy.').max(LIMITS.policies),
}).strict().superRefine((submission, ctx) => {
  if (submission.mode === 'new' && (submission.justification?.length ?? 0) < MIN_LENGTH.justification) {
    ctx.addIssue({ code: 'custom', path: ['justification'], message: `Explain why this pack should be added (at least ${MIN_LENGTH.justification} characters).` });
  }
  if (!submission.licenseAccepted) {
    ctx.addIssue({ code: 'custom', path: ['licenseAccepted'], message: `Agree to the ${COMMUNITY_LICENSE} license before submitting.` });
  }
  if (submission.mode !== 'new' && !submission.source) {
    ctx.addIssue({ code: 'custom', path: ['source'], message: 'Missing the pack being edited.' });
  }
  if (submission.mode === 'edit' && submission.source && (submission.source.id !== submission.manifest.id || submission.source.version !== submission.manifest.version)) {
    ctx.addIssue({ code: 'custom', path: ['manifest', 'version'], message: 'An edit cannot change the pack id or version.' });
  }
  if (submission.mode === 'newVersion' && submission.source && submission.source.id !== submission.manifest.id) {
    ctx.addIssue({ code: 'custom', path: ['manifest', 'id'], message: 'A new version keeps the pack id.' });
  }
  if (submission.mode === 'newVersion' && submission.source?.version.toLowerCase() === submission.manifest.version.toLowerCase()) {
    ctx.addIssue({ code: 'custom', path: ['manifest', 'version'], message: 'Choose a new version label.' });
  }
  if (submission.mode !== 'new' && !submission.manifest.changeNotes) {
    ctx.addIssue({ code: 'custom', path: ['manifest', 'changeNotes'], message: 'Describe what changed.' });
  }
  const names = new Set<string>();
  let settings = 0;
  submission.policies.forEach((policy, index) => {
    const key = policy.name.toLowerCase();
    if (names.has(key)) ctx.addIssue({ code: 'custom', path: ['policies', index, 'name'], message: 'Policy names must be unique.' });
    names.add(key);
    for (const { settingInstance } of policy.settings) settings += countInstances(settingInstance);
  });
  if (settings > LIMITS.settings) {
    ctx.addIssue({ code: 'custom', path: ['policies'], message: `A pack can contain at most ${LIMITS.settings} settings.` });
  }
});
export type Submission = z.output<typeof SubmissionSchema>;
export type SubmissionInput = z.input<typeof SubmissionSchema>;

const PersonSchema: z.ZodType<Person> = z.object({ login: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/), id: z.number().int().positive() });

export const ManifestSchema = ManifestInputSchema.extend({
  schemaVersion: z.literal(COMMUNITY_SCHEMA_VERSION),
  license: z.literal(COMMUNITY_LICENSE),
  authors: z.array(PersonSchema).min(1),
  contributors: z.array(PersonSchema).default([]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  basedOn: z.object({ id: PackIdSchema, version: VersionSchema }).optional(),
  platforms: z.array(z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]])).min(1),
  policies: z.array(z.object({
    file: z.string().regex(POLICY_FILE_PATTERN),
    name: z.string(),
    platforms: z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]]),
    technologies: z.string(),
    settingCount: z.number().int().nonnegative(),
    kind: z.literal('windowsUpdate').optional(),
  })).min(1),
}).strict();
export type CommunityManifest = z.output<typeof ManifestSchema>;

export const PolicyFileSchema = PolicyInputSchema;
export type CommunityPolicy = z.output<typeof PolicyInputSchema>;

/** Returns the standalone Graph body for update policies and the existing import format for catalog policies. */
export function communityPolicyFile(policy: {
  name: string;
  description?: string;
  platforms: CommunityPlatform;
  technologies: string;
  settings: Array<{ settingInstance: unknown }>;
  templateReference?: TemplateReference;
  windowsUpdatePolicy?: { resourceType: WindowsUpdatePolicyType; graphPolicy: Record<string, unknown> };
}): unknown {
  if (policy.windowsUpdatePolicy) return policy.windowsUpdatePolicy.graphPolicy;
  return {
    name: policy.name,
    description: policy.description ?? '',
    platforms: policy.platforms,
    technologies: policy.technologies,
    settings: policy.settings,
    ...(policy.templateReference ? { templateReference: policy.templateReference } : {}),
  };
}

/** One pack version as the site serves it (`public/community-packs/<id>/<version>.json`). */
export type CommunityPackVersion = { manifest: CommunityManifest; policies: Array<CommunityPolicy & { file: string }> };

export function slugify(value: string, max = 50): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

export function policyFileName(index: number, name: string): string {
  return `${String(index + 1).padStart(2, '0')}-${slugify(name, 60) || 'policy'}.json`;
}

export function countInstances(instance: SettingInstance): number {
  return 1 + instanceChildren(instance).reduce((sum, child) => sum + countInstances(child), 0);
}

export function instanceChildren(instance: SettingInstance): SettingInstance[] {
  switch (instance['@odata.type']) {
    case '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance':
      return instance.choiceSettingValue.children;
    case '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance':
      return instance.choiceSettingCollectionValue.flatMap((value) => value.children);
    case '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance':
      return instance.groupSettingValue.children;
    case '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance':
      return instance.groupSettingCollectionValue.flatMap((value) => value.children);
    default:
      return [];
  }
}

export function communitySummaries(policies: CommunityPackVersion['policies']) {
  return {
    platforms: [...new Set(policies.map((policy) => policy.platforms))],
    policies: policies.map((policy) => ({
      file: policy.file,
      name: policy.name,
      platforms: policy.platforms,
      technologies: policy.technologies,
      settingCount: policy.settings.reduce((sum, { settingInstance }) => sum + countInstances(settingInstance), 0),
      ...(policy.windowsUpdatePolicy ? { kind: 'windowsUpdate' as const } : {}),
    })),
  };
}

export function communitySummaryProblems(manifest: CommunityManifest, policies: CommunityPackVersion['policies']): string[] {
  const actual = communitySummaries(policies);
  const byFile = new Map(actual.policies.map(summary => [summary.file, summary]));
  const problems: string[] = [];
  for (const summary of manifest.policies) {
    const policy = byFile.get(summary.file);
    if (!policy) continue; // The reader reports missing or malformed files.
    const fields = (['name', 'platforms', 'technologies', 'settingCount', 'kind'] as const)
      .filter(field => policy[field] !== summary[field]);
    if (fields.length) problems.push(`policies/${summary.file} does not match its manifest summary: ${fields.join(', ')}`);
  }
  if (actual.platforms.sort().join() !== [...manifest.platforms].sort().join()) {
    problems.push('manifest.json platforms do not match the policies');
  }
  return problems;
}

/** Builds the stored manifest. Identity and timestamps come from the caller (the Worker), never the browser. */
export function buildManifest(submission: Submission, meta: {
  authors: Person[];
  contributors: Person[];
  createdAt: string;
  updatedAt: string;
  basedOn?: { id: string; version: string };
}): { manifest: CommunityManifest; files: Array<{ file: string; policy: CommunityPolicy }> } {
  const files = submission.policies.map((policy, index) => ({ file: policyFileName(index, policy.name), policy }));
  if (new Set(files.map(({ file }) => file)).size !== files.length) throw new Error('Two policies produce the same file name. Rename one of them.');
  const manifest = ManifestSchema.parse({
    ...submission.manifest,
    license: COMMUNITY_LICENSE,
    schemaVersion: COMMUNITY_SCHEMA_VERSION,
    ...meta,
    ...communitySummaries(files.map(({ file, policy }) => ({ ...policy, file }))),
  });
  return { manifest, files };
}

// ─── Catalog validation ───────────────────────────────────────────────────────

export type Issue = { level: 'error' | 'warning'; policy?: number; settingId?: string; message: string };
export type DefinitionLookup = (id: string) => SettingDefinition | undefined;

const T = {
  choice: '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition',
  choiceCollection: '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionDefinition',
  simple: '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition',
  simpleCollection: '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionDefinition',
  group: '#microsoft.graph.deviceManagementConfigurationSettingGroupDefinition',
  groupCollection: '#microsoft.graph.deviceManagementConfigurationSettingGroupCollectionDefinition',
} as const;

export const INSTANCE = {
  choice: '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance',
  choiceCollection: '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance',
  simple: '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance',
  simpleCollection: '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance',
  group: '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance',
  groupCollection: '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance',
} as const;

const VALUE = {
  integer: '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue',
  string: '#microsoft.graph.deviceManagementConfigurationStringSettingValue',
  secret: '#microsoft.graph.deviceManagementConfigurationSecretSettingValue',
  reference: '#microsoft.graph.deviceManagementConfigurationReferenceSettingValue',
} as const;

function flags(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

export function isRedirect(definition: SettingDefinition): boolean {
  return definition['@odata.type'] === '#microsoft.graph.deviceManagementConfigurationRedirectSettingDefinition';
}

/**
 * Whether a catalog setting can live in a policy for this platform. Every technology and usage is allowed, so
 * anything the catalog browser lists can be added; only redirects (Intune says "use a template") are excluded.
 */
export function isCompatible(definition: SettingDefinition, platform: CommunityPlatform): boolean {
  if (isRedirect(definition)) return false;
  const platforms = flags(definition.applicability?.platform);
  // Exchange Online (Outlook quiet time) settings are tagged "android" rather than "androidEnterprise".
  return platforms.includes(platform) || (platform === 'androidEnterprise' && platforms.includes('android'));
}

// Technologies Intune deploys as their own policy type; any other mix (mdm, Defender, Apple DDM, Android) shares one profile.
const SEPARATE_TECHNOLOGIES: Record<string, string> = {
  exchangeOnline: 'Exchange Online',
  enrollment: 'Enrollment',
  mobileApplicationManagement: 'App management',
  endpointPrivilegeManagement: 'Endpoint Privilege Management',
  windowsOsRecovery: 'Windows recovery',
  intuneOpenExtensibility: 'Open extensibility',
  linuxMdm: 'Linux MDM',
};

/** The Intune policy type a setting deploys as, e.g. "Device configuration". Settings of different kinds cannot share a policy. */
export function deploymentKind(definition: Pick<SettingDefinition, 'applicability' | 'settingUsage'>): string {
  const technologies = flags(definition.applicability?.technologies);
  const usage = flags(definition.settingUsage);
  const special = technologies.map((technology) => SEPARATE_TECHNOLOGIES[technology]).find(Boolean);
  const base = special ?? (technologies.length === 1 && technologies[0] === 'configManager' ? 'Configuration Manager' : 'Device');
  return `${base} ${usage.includes('compliance') && !usage.includes('configuration') ? 'compliance' : 'configuration'}`;
}

/** Kind of the first top-level setting whose definition is known, or undefined for an empty policy. */
export function policyKind(settings: Array<{ settingInstance: SettingInstance }>, lookup: DefinitionLookup): string | undefined {
  for (const { settingInstance } of settings) {
    const definition = lookup(settingInstance.settingDefinitionId);
    if (definition) return deploymentKind(definition);
  }
}

export function isKnownTechnologies(value: string): boolean {
  const list = flags(value);
  return list.length > 0 && list.every((technology) => (COMMUNITY_TECHNOLOGIES as readonly string[]).includes(technology));
}

/** A policy's `technologies`: every technology its top-level settings use, or the platform default when empty. */
export function policyTechnologies(platform: CommunityPlatform, settings: Array<{ settingInstance: SettingInstance }>, lookup: DefinitionLookup): string {
  const used = new Set(settings.flatMap(({ settingInstance }) => flags(lookup(settingInstance.settingDefinitionId)?.applicability?.technologies)));
  return COMMUNITY_TECHNOLOGIES.filter((technology) => used.has(technology)).join(',') || COMMUNITY_PLATFORMS[platform].technologies[0];
}

export function isIntegerDefinition(definition: SettingDefinition): boolean {
  return definition.valueDefinition?.['@odata.type']?.includes('Integer') ?? false;
}

function expectedInstanceTypes(definition: SettingDefinition): string[] {
  switch (definition['@odata.type']) {
    case T.choice: return [INSTANCE.choice];
    case T.choiceCollection: return [INSTANCE.choiceCollection];
    case T.simple: return [INSTANCE.simple];
    case T.simpleCollection: return [INSTANCE.simpleCollection];
    case T.group: return [INSTANCE.group, INSTANCE.groupCollection];
    case T.groupCollection: return [INSTANCE.groupCollection, INSTANCE.group];
    default: return [];
  }
}

function checkSimpleValue(value: { '@odata.type': string; value: string | number }, definition: SettingDefinition, report: (message: string) => void, warn: (message: string) => void) {
  if (value['@odata.type'] === VALUE.secret) return report('Secret values cannot be shared in a community pack.');
  if (value['@odata.type'] === VALUE.reference) return report('Reference values point to tenant objects and cannot be shared.');
  const valueDefinition = definition.valueDefinition;
  // Secret settings (some are required children) stay in the pack empty; whoever deploys it supplies the value.
  if (valueDefinition?.isSecret) {
    if (String(value.value) !== '') report('This setting holds a secret such as a password, which cannot be shared. Leave it empty.');
    return;
  }
  if (isIntegerDefinition(definition)) {
    if (value['@odata.type'] !== VALUE.integer || typeof value.value !== 'number' || !Number.isInteger(value.value)) return report('Expected a whole number.');
    if (valueDefinition?.minimumValue !== undefined && value.value < valueDefinition.minimumValue) report(`Must be at least ${valueDefinition.minimumValue}.`);
    if (valueDefinition?.maximumValue !== undefined && value.value > valueDefinition.maximumValue) report(`Must be at most ${valueDefinition.maximumValue}.`);
    return;
  }
  if (value['@odata.type'] !== VALUE.string || typeof value.value !== 'string') return report('Expected text.');
  const length = value.value.length;
  if (length > LIMITS.stringValue) return report(`Text is longer than ${LIMITS.stringValue} characters.`);
  if (!length) warn('The text value is empty.');
  if (valueDefinition?.minimumLength && length < valueDefinition.minimumLength) report(`Must be at least ${valueDefinition.minimumLength} characters.`);
  if (valueDefinition?.maximumLength && length > valueDefinition.maximumLength) report(`Must be at most ${valueDefinition.maximumLength} characters.`);
}

/** Ids marked required in a group's or option's dependency list. */
export function requiredIds(list?: Array<{ dependedOnBy: string; required?: boolean }>): string[] {
  return (list ?? []).filter((item) => item.required).map((item) => item.dependedOnBy);
}

/** Ids a choice option allows as children. */
export function optionChildIds(definition: SettingDefinition, optionId: string): string[] {
  return definition.options?.find((option) => option.itemId === optionId)?.dependedOnBy?.map((item) => item.dependedOnBy) ?? [];
}

function checkChildren(children: SettingInstance[], allowed: string[], required: string[], parent: SettingDefinition, report: (message: string, settingId?: string) => void, visit: (child: SettingInstance) => void) {
  const seen = new Set<string>();
  for (const id of required) {
    if (!children.some((child) => child.settingDefinitionId === id)) report(`Required by ${parent.displayName || parent.id} but missing.`, id);
  }
  for (const child of children) {
    if (seen.has(child.settingDefinitionId)) report('Appears more than once in the same parent.', child.settingDefinitionId);
    seen.add(child.settingDefinitionId);
    if (!allowed.includes(child.settingDefinitionId)) report(`Not a valid child of ${parent.displayName || parent.id}.`, child.settingDefinitionId);
    else visit(child);
  }
}

/** Checks one policy against the catalog: definitions exist, types and values are valid, platform matches. */
export function validatePolicy(policy: Pick<CommunityPolicy, 'platforms' | 'technologies' | 'settings' | 'windowsUpdatePolicy'>, lookup: DefinitionLookup, policyIndex?: number): Issue[] {
  if (policy.windowsUpdatePolicy) return [];
  const issues: Issue[] = [];
  const topLevel = new Set<string>();

  const visit = (instance: SettingInstance, depth: number, root: boolean) => {
    const id = instance.settingDefinitionId;
    const error = (message: string, settingId = id) => issues.push({ level: 'error', policy: policyIndex, settingId, message });
    const warn = (message: string) => issues.push({ level: 'warning', policy: policyIndex, settingId: id, message });
    // Required children the catalog knows; the editor cannot add ones it has no definition for.
    const required = (list?: Array<{ dependedOnBy: string; required?: boolean }>) => requiredIds(list).filter((childId) => lookup(childId));
    if (depth > LIMITS.depth) return error('Settings are nested too deeply.');
    const definition = lookup(id);
    if (!definition) return error('Not found in the current settings catalog.');
    if (!expectedInstanceTypes(definition).includes(instance['@odata.type'])) return error('Value type does not match the catalog definition.');
    if (root) {
      if (definition.rootDefinitionId && definition.rootDefinitionId !== id) error('This is a child setting. Add its parent setting instead.');
      if (isRedirect(definition)) error('Intune configures this with a template policy, not the settings catalog.');
      else if (!isCompatible(definition, policy.platforms)) error(`Not available for ${COMMUNITY_PLATFORMS[policy.platforms].label} policies.`);
    }
    const descend = (child: SettingInstance) => visit(child, depth + 1, false);

    switch (instance['@odata.type']) {
      case INSTANCE.choice: {
        const value = instance.choiceSettingValue.value;
        if (!definition.options?.some((option) => option.itemId === value)) return error('Selected option does not exist.');
        checkChildren(instance.choiceSettingValue.children, optionChildIds(definition, value), required(definition.options?.find((option) => option.itemId === value)?.dependedOnBy), definition, error, descend);
        break;
      }
      case INSTANCE.choiceCollection: {
        const values = instance.choiceSettingCollectionValue;
        if (!values.length) error('Select at least one option.');
        if (new Set(values.map((value) => value.value)).size !== values.length) error('Options are selected more than once.');
        for (const value of values) {
          if (!definition.options?.some((option) => option.itemId === value.value)) error('Selected option does not exist.');
          else checkChildren(value.children, optionChildIds(definition, value.value), required(definition.options?.find((option) => option.itemId === value.value)?.dependedOnBy), definition, error, descend);
        }
        break;
      }
      case INSTANCE.simple:
        checkSimpleValue(instance.simpleSettingValue, definition, error, warn);
        break;
      case INSTANCE.simpleCollection: {
        const values = instance.simpleSettingCollectionValue;
        if (!values.length) error('Add at least one value.');
        if (values.length > LIMITS.collectionValues) error(`At most ${LIMITS.collectionValues} values.`);
        if (definition.maximumCount && values.length > definition.maximumCount) error(`At most ${definition.maximumCount} values.`);
        values.forEach((value) => checkSimpleValue(value, definition, error, warn));
        break;
      }
      case INSTANCE.group:
        checkChildren(instance.groupSettingValue.children, definition.childIds ?? [], required(definition.dependedOnBy), definition, error, descend);
        break;
      case INSTANCE.groupCollection: {
        const groups = instance.groupSettingCollectionValue;
        if (!groups.length) error('Add at least one entry.');
        if (definition.maximumCount && groups.length > definition.maximumCount) error(`At most ${definition.maximumCount} entries.`);
        if (groups.length > LIMITS.collectionValues) error(`At most ${LIMITS.collectionValues} entries.`);
        const entryKeys = new Set<string>();
        for (const group of groups) {
          if (!group.children.length) error('An entry has no settings.');
          let key: string | undefined;
          let keyCount = 0;
          for (const child of group.children) {
            if (child.settingDefinitionId.endsWith('_key') && child['@odata.type'] === INSTANCE.simple &&
                typeof child.simpleSettingValue.value === 'string') {
              key = child.simpleSettingValue.value;
              keyCount++;
            }
          }
          if (keyCount === 1 && key !== undefined) {
            if (entryKeys.has(key)) error(`Collection entry key "${key}" appears more than once.`);
            entryKeys.add(key);
          }
          checkChildren(group.children, definition.childIds ?? [], required(definition.dependedOnBy), definition, error, descend);
        }
        break;
      }
    }
  };

  const kind = policyKind(policy.settings, lookup);
  for (const { settingInstance } of policy.settings) {
    if (topLevel.has(settingInstance.settingDefinitionId)) {
      issues.push({ level: 'error', policy: policyIndex, settingId: settingInstance.settingDefinitionId, message: 'Configured more than once in this policy.' });
    }
    topLevel.add(settingInstance.settingDefinitionId);
    const definition = lookup(settingInstance.settingDefinitionId);
    if (definition && kind && deploymentKind(definition) !== kind) {
      issues.push({ level: 'error', policy: policyIndex, settingId: settingInstance.settingDefinitionId, message: `Intune deploys ${deploymentKind(definition)} settings separately from ${kind} settings. Move it to its own policy.` });
    }
    visit(settingInstance, 0, true);
  }
  // A real policy lists fewer technologies than its settings support (an "mdm" policy holds "mdm,configManager"
  // settings), so the check is only that every technology the policy claims is one its settings support.
  if (policy.settings.every(({ settingInstance }) => lookup(settingInstance.settingDefinitionId))) {
    const supported = new Set(policy.settings.flatMap(({ settingInstance }) => flags(lookup(settingInstance.settingDefinitionId)?.applicability?.technologies)));
    const unsupported = flags(policy.technologies).filter((technology) => !supported.has(technology));
    if (unsupported.length) issues.push({ level: 'error', policy: policyIndex, message: `None of these settings support the "${unsupported.join(',')}" technology this policy claims.` });
  }
  return issues;
}

/** Catalog checks for a whole pack, plus cross-policy duplicate warnings. */
export function validatePack(policies: Array<Pick<CommunityPolicy, 'platforms' | 'technologies' | 'settings' | 'windowsUpdatePolicy'>>, lookup: DefinitionLookup): Issue[] {
  const issues = policies.flatMap((policy, index) => validatePolicy(policy, lookup, index));
  const owners = new Map<string, number>();
  policies.forEach((policy, index) => {
    for (const { settingInstance } of policy.settings) {
      const key = `${policy.platforms}|${settingInstance.settingDefinitionId}`;
      const owner = owners.get(key);
      if (owner !== undefined && owner !== index) {
        issues.push({ level: 'warning', policy: index, settingId: settingInstance.settingDefinitionId, message: `Setting overlap with policy ${owner + 1}. Compare the configured values before assigning both policies to the same devices.` });
      } else owners.set(key, index);
    }
  });
  return issues;
}

// ─── Default instances (editor) ───────────────────────────────────────────────

function defaultSimpleValue(definition: SettingDefinition) {
  if (isIntegerDefinition(definition)) {
    const raw = (definition.defaultValue as { value?: unknown } | undefined)?.value;
    const min = definition.valueDefinition?.minimumValue;
    const max = definition.valueDefinition?.maximumValue;
    let value = typeof raw === 'number' && Number.isInteger(raw) ? raw : (min ?? 0);
    if (min !== undefined && value < min) value = min;
    if (max !== undefined && value > max) value = max;
    return { '@odata.type': VALUE.integer, value } as const;
  }
  // A secret's catalog default is a placeholder (the Defender connector blob's is "DefaultString"); Intune fills it on deploy.
  const raw = definition.valueDefinition?.isSecret ? undefined : (definition.defaultValue as { value?: unknown } | undefined)?.value;
  return { '@odata.type': VALUE.string, value: typeof raw === 'string' ? raw : '' } as const;
}

/** Children Intune adds when an option is chosen: all of the option's dependents that the catalog knows. */
export function defaultOptionChildren(definition: SettingDefinition, optionId: string, lookup: DefinitionLookup, depth = 0): SettingInstance[] {
  return optionChildIds(definition, optionId).flatMap((childId) => {
    const child = lookup(childId);
    return child ? [createInstance(child, lookup, depth + 1)] : [];
  });
}

/** Group children start with the required ones, or all non-collection children when none are marked required. */
export function defaultGroupChildren(definition: SettingDefinition, lookup: DefinitionLookup, depth = 0): SettingInstance[] {
  const required = new Set(requiredIds(definition.dependedOnBy));
  const ids = definition.childIds ?? [];
  const chosen = required.size ? ids.filter((id) => required.has(id)) : ids.filter((id) => {
    const type = lookup(id)?.['@odata.type'];
    return type !== T.simpleCollection && type !== T.choiceCollection;
  });
  return chosen.flatMap((childId) => {
    const child = lookup(childId);
    return child ? [createInstance(child, lookup, depth + 1)] : [];
  });
}

export function createInstance(definition: SettingDefinition, lookup: DefinitionLookup, depth = 0): SettingInstance {
  const id = definition.id;
  if (depth > LIMITS.depth) throw new Error('Settings are nested too deeply.');
  switch (definition['@odata.type']) {
    case T.choice: {
      const optionId = definition.options?.some((option) => option.itemId === definition.defaultOptionId)
        ? definition.defaultOptionId!
        : definition.options?.[0]?.itemId ?? '';
      return { '@odata.type': INSTANCE.choice, settingDefinitionId: id, choiceSettingValue: { value: optionId, children: defaultOptionChildren(definition, optionId, lookup, depth) } };
    }
    case T.choiceCollection:
      return { '@odata.type': INSTANCE.choiceCollection, settingDefinitionId: id, choiceSettingCollectionValue: [] };
    case T.simple:
      return { '@odata.type': INSTANCE.simple, settingDefinitionId: id, simpleSettingValue: defaultSimpleValue(definition) };
    case T.simpleCollection:
      return { '@odata.type': INSTANCE.simpleCollection, settingDefinitionId: id, simpleSettingCollectionValue: [] };
    case T.group:
      return { '@odata.type': INSTANCE.group, settingDefinitionId: id, groupSettingValue: { children: defaultGroupChildren(definition, lookup, depth) } };
    case T.groupCollection:
      return { '@odata.type': INSTANCE.groupCollection, settingDefinitionId: id, groupSettingCollectionValue: [{ children: defaultGroupChildren(definition, lookup, depth) }] };
    default:
      throw new Error(`${definition.displayName || id} cannot be added to a policy.`);
  }
}

function childDefinitionIds(definition: SettingDefinition): string[] {
  switch (definition['@odata.type']) {
    case T.choice:
    case T.choiceCollection:
      return definition.options?.flatMap((option) => option.dependedOnBy?.map((item) => item.dependedOnBy) ?? []) ?? [];
    case T.group:
    case T.groupCollection:
      return definition.childIds ?? [];
    default:
      return [];
  }
}

function containsDefinition(definition: SettingDefinition, targetId: string, lookup: DefinitionLookup, visited = new Set<string>()): boolean {
  if (definition.id === targetId) return true;
  if (visited.has(definition.id)) return false;
  visited.add(definition.id);
  return childDefinitionIds(definition).some((id) => {
    const child = lookup(id);
    return !!child && containsDefinition(child, targetId, lookup, visited);
  });
}

/** Builds the required ancestor path plus required siblings when a user selects a nested setting. `target` is that setting's own value, if it already has one. */
export function createInstanceWithRequiredChild(
  definition: SettingDefinition,
  targetId: string,
  lookup: DefinitionLookup,
  existing?: SettingInstance,
  depth = 0,
  target?: SettingInstance,
): SettingInstance {
  if (depth > LIMITS.depth) throw new Error('Settings are nested too deeply.');
  if (definition.id === targetId) return target ?? existing ?? createInstance(definition, lookup, depth);

  let savedChildren = existing?.['@odata.type'] === INSTANCE.groupCollection
    ? existing.groupSettingCollectionValue[0]?.children ?? []
    : existing ? instanceChildren(existing) : [];

  const includesTarget = (id: string) => {
    const child = lookup(id);
    return !!child && containsDefinition(child, targetId, lookup);
  };
  const requireDefinition = (id: string) => {
    const child = lookup(id);
    if (!child) throw new Error(`Required setting ${id} could not be loaded.`);
    const saved = savedChildren.find((item) => item.settingDefinitionId === id);
    return includesTarget(id)
      ? createInstanceWithRequiredChild(child, targetId, lookup, saved, depth + 1, target)
      : saved ?? createInstance(child, lookup, depth + 1);
  };

  switch (definition['@odata.type']) {
    case T.group:
    case T.groupCollection: {
      const required = new Set(requiredIds(definition.dependedOnBy));
      const children = (definition.childIds ?? []).filter((id) => required.has(id) || includesTarget(id) || savedChildren.some((item) => item.settingDefinitionId === id)).map(requireDefinition);
      if (!children.some((child) => {
        const childDefinition = lookup(child.settingDefinitionId);
        return child.settingDefinitionId === targetId || (!!childDefinition && containsDefinition(childDefinition, targetId, lookup));
      })) {
        throw new Error(`${targetId} is not a child of ${definition.displayName || definition.id}.`);
      }
      if (definition['@odata.type'] === T.group) return { '@odata.type': INSTANCE.group, settingDefinitionId: definition.id, groupSettingValue: { children } };
      return { '@odata.type': INSTANCE.groupCollection, settingDefinitionId: definition.id, groupSettingCollectionValue: [{ children }, ...(existing?.['@odata.type'] === INSTANCE.groupCollection ? existing.groupSettingCollectionValue.slice(1) : [])] };
    }
    case T.choice: {
      const savedValue = existing?.['@odata.type'] === INSTANCE.choice ? existing.choiceSettingValue : undefined;
      const supportsTarget = (item: NonNullable<SettingDefinition['options']>[number]) => item.dependedOnBy?.some((child) => includesTarget(child.dependedOnBy));
      const option = definition.options?.find((item) => item.itemId === savedValue?.value && supportsTarget(item))
        ?? definition.options?.find(supportsTarget);
      if (!option) throw new Error(`${targetId} is not available under ${definition.displayName || definition.id}.`);
      savedChildren = savedValue?.value === option.itemId ? savedValue.children : [];
      const required = new Set(requiredIds(option.dependedOnBy));
      const children = (option.dependedOnBy ?? [])
        .map((item) => item.dependedOnBy)
        .filter((id) => required.has(id) || includesTarget(id) || savedChildren.some((item) => item.settingDefinitionId === id))
        .map(requireDefinition);
      return { '@odata.type': INSTANCE.choice, settingDefinitionId: definition.id, choiceSettingValue: { value: option.itemId, children } };
    }
    case T.choiceCollection: {
      const savedValues = existing?.['@odata.type'] === INSTANCE.choiceCollection ? existing.choiceSettingCollectionValue : [];
      const supportsTarget = (item: NonNullable<SettingDefinition['options']>[number]) => item.dependedOnBy?.some((child) => includesTarget(child.dependedOnBy));
      const option = definition.options?.find((item) => savedValues.some((value) => value.value === item.itemId) && supportsTarget(item))
        ?? definition.options?.find(supportsTarget);
      if (!option) throw new Error(`${targetId} is not available under ${definition.displayName || definition.id}.`);
      savedChildren = savedValues.find((item) => item.value === option.itemId)?.children ?? [];
      const required = new Set(requiredIds(option.dependedOnBy));
      const children = (option.dependedOnBy ?? [])
        .map((item) => item.dependedOnBy)
        .filter((id) => required.has(id) || includesTarget(id) || savedChildren.some((item) => item.settingDefinitionId === id))
        .map(requireDefinition);
      return { '@odata.type': INSTANCE.choiceCollection, settingDefinitionId: definition.id, choiceSettingCollectionValue: [...savedValues.filter((item) => item.value !== option.itemId), { value: option.itemId, children }] };
    }
    default:
      throw new Error(`${targetId} cannot be nested under ${definition.displayName || definition.id}.`);
  }
}

export function newSimpleValue(definition: SettingDefinition) {
  return defaultSimpleValue(definition);
}

/** All definition ids the catalog may need to render or extend an instance tree. */
export function referencedIds(instance: SettingInstance, lookup: DefinitionLookup, out = new Set<string>()): Set<string> {
  out.add(instance.settingDefinitionId);
  const definition = lookup(instance.settingDefinitionId);
  for (const id of definition?.childIds ?? []) out.add(id);
  for (const option of definition?.options ?? []) for (const item of option.dependedOnBy ?? []) out.add(item.dependedOnBy);
  for (const child of instanceChildren(instance)) referencedIds(child, lookup, out);
  return out;
}

// ─── Import (Graph / IntuneManagement exports) ─────────────────────────────────

const ImportedPolicySchema = z.object({
  name: z.string().optional(),
  displayName: z.string().optional(),
  description: z.string().nullable().optional(),
  platforms: z.string().optional(),
  technologies: z.string().optional(),
  settings: z.array(z.object({ settingInstance: SettingInstanceSchema })),
  templateReference: z.object({ templateId: z.string().nullish(), templateFamily: z.string().nullish(), templateDisplayName: z.string().nullish(), templateDisplayVersion: z.string().nullish() }).nullish(),
});

export type ImportedPolicy = {
  name: string;
  description: string;
  platforms: CommunityPlatform;
  technologies: string;
  settings: Array<{ settingInstance: SettingInstance }>;
  templateReference?: TemplateReference;
  windowsUpdatePolicy?: { resourceType: WindowsUpdatePolicyType; graphPolicy: Record<string, unknown> };
};

/** Parses a Settings Catalog policy exported from Graph, Intune or Micke K's IntuneManagement. */
export function parseImportedPolicy(value: unknown, fallbackName: string): ImportedPolicy {
  const parsed = ImportedPolicySchema.safeParse(value);
  if (!parsed.success) {
    const graphPolicy = parseImportedWindowsUpdatePolicy(value, fallbackName);
    if (!graphPolicy) {
      if (value && typeof value === 'object' && 'settings' in value && Array.isArray(value.settings)) {
        throw new Error('This file is not a valid Settings Catalog policy export.');
      }
      throw new Error('This file is not a Settings Catalog or supported Windows update policy export.');
    }
    return {
      ...graphPolicy,
      name: cleanText(graphPolicy.name).slice(0, LIMITS.policyName) || fallbackName,
      description: cleanText(graphPolicy.description).slice(0, LIMITS.policyDescription),
    };
  }
  const policy = parsed.data;
  const platform = flags(policy.platforms).find((item): item is CommunityPlatform => item in COMMUNITY_PLATFORMS)
    ?? (flags(policy.platforms).includes('android') ? 'androidEnterprise' : undefined);
  if (!platform) throw new Error(`Platform "${policy.platforms ?? 'unknown'}" is not supported in community packs.`);
  const technologies = isKnownTechnologies(policy.technologies ?? '') ? policy.technologies! : COMMUNITY_PLATFORMS[platform].technologies[0];
  return {
    name: cleanText(policy.name || policy.displayName || fallbackName).slice(0, LIMITS.policyName) || fallbackName,
    description: cleanText(policy.description ?? '').slice(0, LIMITS.policyDescription),
    platforms: platform,
    technologies,
    settings: policy.settings.map(({ settingInstance }) => ({ settingInstance })),
    // Plain Settings Catalog exports carry an empty templateId.
    ...(policy.templateReference?.templateId ? { templateReference: TemplateReferenceSchema.parse({ ...policy.templateReference, templateFamily: policy.templateReference.templateFamily ?? 'none' }) } : {}),
  };
}

/** Fixes harmless export quirks: whole numbers exported as text for integer settings. */
export function normalizeInstance(instance: SettingInstance, lookup: DefinitionLookup): SettingInstance {
  const definition = lookup(instance.settingDefinitionId);
  const fix = <V extends { '@odata.type': string; value: string | number }>(value: V) =>
    definition && isIntegerDefinition(definition) && value['@odata.type'] === VALUE.string && /^-?\d{1,15}$/.test(String(value.value).trim())
      ? { '@odata.type': VALUE.integer, value: Number(String(value.value).trim()) } as const
      : value;
  const children = (list: SettingInstance[]) => list.map((child) => normalizeInstance(child, lookup));
  switch (instance['@odata.type']) {
    case INSTANCE.simple:
      return { ...instance, simpleSettingValue: fix(instance.simpleSettingValue) };
    case INSTANCE.simpleCollection:
      return { ...instance, simpleSettingCollectionValue: instance.simpleSettingCollectionValue.map(fix) };
    case INSTANCE.choice:
      return { ...instance, choiceSettingValue: { ...instance.choiceSettingValue, children: children(instance.choiceSettingValue.children) } };
    case INSTANCE.choiceCollection:
      return { ...instance, choiceSettingCollectionValue: instance.choiceSettingCollectionValue.map((value) => ({ ...value, children: children(value.children) })) };
    case INSTANCE.group:
      return { ...instance, groupSettingValue: { ...instance.groupSettingValue, children: children(instance.groupSettingValue.children) } };
    case INSTANCE.groupCollection:
      return { ...instance, groupSettingCollectionValue: instance.groupSettingCollectionValue.map((value) => ({ ...value, children: children(value.children) })) };
  }
}

type CommunityArchive = {
  manifest: Pick<CommunityManifest, 'id' | 'title' | 'version' | 'description' | 'references'> & Partial<Pick<CommunityManifest, 'edition' | 'changeNotes' | 'notes' | 'authors' | 'contributors'>>;
  policies: CommunityPackVersion['policies'];
};

export function communityArchiveFiles(pack: CommunityArchive): Record<string, Uint8Array> {
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = { 'manifest.md': encoder.encode(manifestMarkdown(pack)) };
  for (const policy of pack.policies) {
    files[policy.file] = encoder.encode(JSON.stringify(communityPolicyFile(policy), null, 2) + '\n');
  }
  return files;
}

export function manifestMarkdown({ manifest, policies }: CommunityArchive): string {
  const authors = manifest.authors ?? [];
  const contributors = manifest.contributors ?? [];
  const people = (list: Person[]) => list.map((person) => `@${person.login}`).join(', ');
  const lines = [
    `# ${manifest.title} — Version ${manifest.version}`,
    '',
    `Community pack \`${manifest.id}\`. ${authors.length ? `Contributed by ${people(authors)}${contributors.length ? `, with changes from ${people(contributors)}` : ''}.` : 'Unpublished draft: not reviewed.'}`,
    '',
    '**Community packs are reviewed for format and catalog validity, not endorsed by Microsoft. Test in a pilot group before broad deployment.**',
    '',
    manifest.description,
    '',
    `License: ${COMMUNITY_LICENSE} (https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer/blob/main/LICENSE)`,
  ];
  if (manifest.edition) lines.push('', `Edition: ${manifest.edition}`);
  if (manifest.changeNotes) lines.push('', '## Changes in this version', '', manifest.changeNotes);
  if (manifest.notes) lines.push('', '## Deployment notes', '', manifest.notes);
  if (manifest.references.length) lines.push('', '## References', '', ...manifest.references.map((reference) => `- ${reference}`));
  lines.push('', '## Policy files', '', ...policies.map((policy) =>
    `- ${policy.file} — ${policy.name}; ${COMMUNITY_PLATFORMS[policy.platforms].label}; ${
      policy.windowsUpdatePolicy ? WINDOWS_UPDATE_POLICY_TYPES[policy.windowsUpdatePolicy.resourceType] : `${policy.settings.length} top-level settings`
    }`), '');
  if (policies.some((policy) => policy.windowsUpdatePolicy)) {
    lines.push(
      'Windows update JSON files are sanitized Microsoft Graph policy bodies. Intune WUfB profiles can be imported through IntuneManagement; Autopatch policy and ring templates use Microsoft Graph beta APIs.',
      'Assignments, audiences, scope tags, status data, resource identifiers and OData links are excluded. Supply tenant-specific audiences and groups during deployment.',
      '',
    );
  }
  return lines.join('\n');
}

export function issueText(issues: Issue[]): string {
  return issues.map((issue) => `${issue.level}${issue.policy !== undefined ? ` policy ${issue.policy + 1}` : ''}${issue.settingId ? ` ${issue.settingId}` : ''}: ${issue.message}`).join('\n');
}

export function zodMessages(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || 'submission'}: ${issue.message}`);
}
