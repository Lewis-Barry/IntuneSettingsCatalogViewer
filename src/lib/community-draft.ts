import { z } from 'zod';
import { SettingInstanceSchema, type SettingInstance } from './export-schemas';
import { WindowsUpdatePolicyPayloadSchema, type WindowsUpdatePolicyType } from './windows-update-policy';
import {
  COMMUNITY_PLATFORMS,
  COMMUNITY_PLATFORM_IDS,
  TemplateReferenceSchema,
  policyTechnologies,
  slugify,
  type CommunityPackVersion,
  type CommunityPlatform,
  type DefinitionLookup,
  type SubmissionInput,
  type TemplateReference,
} from './community-pack';

// Editor draft: the in-progress pack, autosaved in localStorage and exportable as a file.

export type DraftMode = 'new' | 'edit' | 'newVersion';
export type DraftPolicy = {
  key: string;
  name: string;
  description: string;
  platforms: CommunityPlatform;
  technologies: string;
  settings: Array<{ settingInstance: SettingInstance }>;
  templateReference?: TemplateReference;
  windowsUpdatePolicy?: { resourceType: WindowsUpdatePolicyType; graphPolicy: Record<string, unknown> };
};
export type Draft = {
  kind: 'community-pack-draft';
  schema: 1;
  mode: DraftMode;
  source?: { id: string; version: string; updatedAt?: string };
  idTouched: boolean;
  licenseAccepted: boolean;
  manifest: {
    id: string;
    version: string;
    title: string;
    edition: string;
    description: string;
    justification: string;
    references: string;
    notes: string;
    changeNotes: string;
  };
  policies: DraftPolicy[];
  savedAt?: string;
  /** Set after a submit; submitting the same pack and version again updates this pull request. */
  pullRequestUrl?: string;
};

export function newKey(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function newPolicy(platform: CommunityPlatform = 'windows10', name = 'New policy'): DraftPolicy {
  return { key: newKey(), name, description: '', platforms: platform, technologies: COMMUNITY_PLATFORMS[platform].technologies[0], settings: [] };
}

export function emptyDraft(): Draft {
  return {
    kind: 'community-pack-draft',
    schema: 1,
    mode: 'new',
    idTouched: false,
    licenseAccepted: false,
    manifest: {
      id: '', version: '1.0', title: '', edition: '', description: '', justification: '', references: '', notes: '', changeNotes: '',
    },
    policies: [],
  };
}

/** Starts an edit (same id and version) or a new version (same id, new version label) from a published pack. */
export function draftFromVersion({ manifest, policies }: CommunityPackVersion, mode: 'edit' | 'newVersion'): Draft {
  return {
    kind: 'community-pack-draft',
    schema: 1,
    mode,
    source: { id: manifest.id, version: manifest.version, ...(mode === 'edit' ? { updatedAt: manifest.updatedAt } : {}) },
    idTouched: true,
    licenseAccepted: false,
    manifest: {
      id: manifest.id,
      version: mode === 'edit' ? manifest.version : '',
      title: manifest.title,
      edition: manifest.edition ?? '',
      description: manifest.description,
      justification: '',
      references: manifest.references.join('\n'),
      notes: manifest.notes ?? '',
      changeNotes: '',
    },
    policies: policies.map((policy) => ({
      key: newKey(),
      name: policy.name,
      description: policy.description,
      platforms: policy.platforms,
      technologies: policy.technologies,
      settings: policy.settings,
      ...(policy.templateReference ? { templateReference: policy.templateReference } : {}),
      ...(policy.windowsUpdatePolicy ? { windowsUpdatePolicy: policy.windowsUpdatePolicy } : {}),
    })),
  };
}

export function draftStorageKey(mode: DraftMode, source?: { id: string; version: string }): string {
  return `community-pack-draft:${mode}${source ? `:${source.id}@${source.version}` : ''}`;
}

export function effectiveId(draft: Draft): string {
  // The id is permanent and shared by every version, so the suggestion uses the name only.
  return draft.idTouched ? draft.manifest.id : slugify(draft.manifest.title);
}

/** With a lookup, each policy's technologies are derived from its settings instead of trusted from the draft. */
export function toSubmission(draft: Draft, lookup?: DefinitionLookup): SubmissionInput {
  const m = draft.manifest;
  const optional = (value: string) => (value.trim() ? value : undefined);
  return {
    mode: draft.mode,
    licenseAccepted: draft.licenseAccepted,
    ...(draft.source ? { source: draft.source } : {}),
    justification: optional(m.justification),
    manifest: {
      id: effectiveId(draft),
      version: m.version.trim(),
      title: m.title,
      edition: optional(m.edition),
      description: m.description,
      references: m.references.split(/\s*\n\s*/).map((item) => item.trim()).filter(Boolean),
      notes: optional(m.notes),
      changeNotes: optional(m.changeNotes),
    },
    policies: draft.policies.map((policy) => ({
      name: policy.name,
      description: policy.description,
      platforms: policy.platforms,
      technologies: !policy.windowsUpdatePolicy && lookup && policy.settings.every(({ settingInstance }) => lookup(settingInstance.settingDefinitionId))
        ? policyTechnologies(policy.platforms, policy.settings, lookup)
        : policy.technologies,
      settings: policy.settings,
      ...(policy.templateReference ? { templateReference: policy.templateReference } : {}),
      ...(policy.windowsUpdatePolicy ? { windowsUpdatePolicy: policy.windowsUpdatePolicy } : {}),
    })),
  };
}

const text = z.string().catch('');
const DraftSchema = z.object({
  mode: z.enum(['new', 'edit', 'newVersion']).catch('new'),
  source: z.object({ id: z.string(), version: z.string(), updatedAt: z.string().optional() }).optional(),
  idTouched: z.boolean().catch(false),
  manifest: z.object({ id: text, version: text, title: text, edition: text, description: text, justification: text, references: text, notes: text, changeNotes: text }),
  policies: z.array(z.object({
    key: z.string().min(1).catch(newKey),
    name: text,
    description: text,
    platforms: z.enum(COMMUNITY_PLATFORM_IDS as [CommunityPlatform, ...CommunityPlatform[]]),
    technologies: text,
    settings: z.array(z.object({ settingInstance: SettingInstanceSchema })),
    templateReference: TemplateReferenceSchema.optional().catch(undefined),
    windowsUpdatePolicy: WindowsUpdatePolicyPayloadSchema.optional(),
  })),
  savedAt: z.string().optional().catch(undefined),
  pullRequestUrl: z.string().startsWith('https://github.com/').optional().catch(undefined),
});

/** Accepts a saved or exported draft. Returns undefined for other files and throws for a draft that is damaged. */
export function parseDraft(value: unknown): Draft | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const draft = value as Partial<Draft>;
  if (draft.kind !== 'community-pack-draft' || draft.schema !== 1) return undefined;
  let parsed: ReturnType<typeof DraftSchema.safeParse>;
  try {
    parsed = DraftSchema.safeParse(value);
  } catch {
    throw new Error('This draft is nested too deeply to open.');
  }
  if (!parsed.success) throw new Error('This draft is damaged and cannot be opened (its policies or settings are not valid).');
  return { kind: 'community-pack-draft', schema: 1, licenseAccepted: false, ...parsed.data };
}
