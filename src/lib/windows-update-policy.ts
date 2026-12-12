import { z } from 'zod';

export const WINDOWS_UPDATE_POLICY_TYPES = {
  '#microsoft.graph.windowsUpdateForBusinessConfiguration': 'Windows Update for Business configuration',
  '#microsoft.graph.windowsFeatureUpdateProfile': 'Feature update profile',
  '#microsoft.graph.windowsQualityUpdateProfile': 'Quality update profile',
  '#microsoft.graph.windowsDriverUpdateProfile': 'Driver update profile',
  '#microsoft.graph.windowsQualityUpdatePolicy': 'Quality update policy',
  '#microsoft.graph.windowsUpdates.featureUpdatePolicy': 'Autopatch feature update policy',
  '#microsoft.graph.windowsUpdates.qualityUpdatePolicy': 'Autopatch quality update policy',
  '#microsoft.graph.windowsUpdates.driverUpdatePolicy': 'Autopatch driver update policy',
  '#microsoft.graph.windowsUpdates.featureUpdateRing': 'Autopatch feature update ring',
  '#microsoft.graph.windowsUpdates.qualityUpdateRing': 'Autopatch quality update ring',
  '#microsoft.graph.windowsUpdates.driverUpdateRing': 'Autopatch driver update ring',
} as const;

export const WUFB_POLICY_TYPE = '#microsoft.graph.windowsUpdateForBusinessConfiguration';

export type WindowsUpdatePolicyType = keyof typeof WINDOWS_UPDATE_POLICY_TYPES;

export function isWufbPolicyType(resourceType: string): resourceType is typeof WUFB_POLICY_TYPE {
  return resourceType === WUFB_POLICY_TYPE;
}

const JsonValueSchema: z.ZodType = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(),
  z.array(JsonValueSchema),
  z.record(z.string(), JsonValueSchema),
]));

const REMOVED_FIELDS = new Set([
  'id', 'createdDateTime', 'lastModifiedDateTime', 'roleScopeTagIds', 'supportsScopeTags',
  'assignments', 'groupAssignments', 'deviceStatuses', 'userStatuses', 'deviceStatusOverview',
  'userStatusOverview', 'deviceSettingStateSummaries', 'version', 'audience', 'deploymentAudience',
]);
const INVISIBLE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

function isRemovedField(name: string): boolean {
  if (name === '@odata.type') return false;
  return name.startsWith('@odata.') ||
    name.includes('@odata.') ||
    REMOVED_FIELDS.has(name) ||
    /assignment|status|scopeTag/i.test(name) ||
    /Id(s)?$/.test(name);
}

function cleanGraphValue(value: unknown, depth = 0): unknown {
  if (depth > 16) throw new Error('The Windows update policy is nested too deeply.');
  if (Array.isArray(value)) {
    if (value.length > 200) throw new Error('The Windows update policy has too many entries in one collection.');
    return value.map((item) => cleanGraphValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) =>
      isRemovedField(key) ? [] : [[key, cleanGraphValue(item, depth + 1)]]));
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  throw new Error('The Windows update policy contains a value that is not JSON.');
}

export function sanitizeWindowsUpdatePolicy(value: unknown): { resourceType: WindowsUpdatePolicyType; graphPolicy: Record<string, unknown> } {
  const parsed = z.record(z.string(), JsonValueSchema).safeParse(value);
  if (!parsed.success) throw new Error('The Windows update policy must be a JSON object.');
  const resourceType = parsed.data['@odata.type'];
  if (typeof resourceType !== 'string' || !Object.hasOwn(WINDOWS_UPDATE_POLICY_TYPES, resourceType)) {
    throw new Error(`Unsupported Windows update policy type "${String(resourceType ?? 'unknown')}".`);
  }
  const graphPolicy = cleanGraphValue(parsed.data) as Record<string, unknown>;
  if (graphPolicy['@odata.type'] !== resourceType) throw new Error('The Windows update policy type was removed while sanitizing the export.');
  for (const key of ['displayName', 'name', 'description']) {
    if (typeof graphPolicy[key] === 'string') graphPolicy[key] = (graphPolicy[key] as string).replace(/\r\n?/g, '\n').replace(INVISIBLE_TEXT, '').trim();
  }
  if (new TextEncoder().encode(JSON.stringify(graphPolicy)).length > 500_000) {
    throw new Error('The sanitized Windows update policy exceeds the 500 KB limit.');
  }
  return { resourceType: resourceType as WindowsUpdatePolicyType, graphPolicy };
}

export function isSanitizedWindowsUpdatePolicy(value: unknown): boolean {
  try {
    const original = z.record(z.string(), JsonValueSchema).parse(value);
    return JSON.stringify(original) === JSON.stringify(sanitizeWindowsUpdatePolicy(original).graphPolicy);
  } catch {
    return false;
  }
}

export const WindowsUpdatePolicyPayloadSchema = z.object({
  resourceType: z.enum(Object.keys(WINDOWS_UPDATE_POLICY_TYPES) as [WindowsUpdatePolicyType, ...WindowsUpdatePolicyType[]]),
  graphPolicy: z.record(z.string(), JsonValueSchema),
}).strict().superRefine((policy, ctx) => {
  if (policy.graphPolicy['@odata.type'] !== policy.resourceType) {
    ctx.addIssue({ code: 'custom', path: ['graphPolicy', '@odata.type'], message: 'The Graph type does not match the policy type.' });
  }
  if (!isSanitizedWindowsUpdatePolicy(policy.graphPolicy)) {
    ctx.addIssue({ code: 'custom', path: ['graphPolicy'], message: 'Remove assignments, identifiers, timestamps, status details and OData links before saving.' });
  }
});

export function parseImportedWindowsUpdatePolicy(value: unknown, fallbackName: string) {
  if (!value || typeof value !== 'object' || !('@odata.type' in value)) return undefined;
  const sanitized = sanitizeWindowsUpdatePolicy(value);
  const graphName = sanitized.graphPolicy.displayName ?? sanitized.graphPolicy.name;
  const name = typeof graphName === 'string' && graphName.trim() ? graphName.trim() : fallbackName;
  const description = typeof sanitized.graphPolicy.description === 'string' ? sanitized.graphPolicy.description : '';
  return {
    name,
    description,
    platforms: 'windows10' as const,
    technologies: 'mdm',
    settings: [],
    windowsUpdatePolicy: sanitized,
  };
}
