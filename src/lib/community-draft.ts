import type { SettingInstance } from './export-schemas';
import {
  COMMUNITY_PLATFORMS,
  slugify,
  type CommunityPackVersion,
  type CommunityPlatform,
  type Purpose,
  type SubmissionInput,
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
};
export type Draft = {
  kind: 'community-pack-draft';
  schema: 1;
  mode: DraftMode;
  source?: { id: string; version: string };
  idTouched: boolean;
  licenseAccepted: boolean;
  manifest: {
    id: string;
    version: string;
    title: string;
    summary: string;
    description: string;
    justification: string;
    purpose: Purpose;
    frameworkName: string;
    frameworkVersion: string;
    references: string;
    notes: string;
    changeNotes: string;
  };
  policies: DraftPolicy[];
  savedAt?: string;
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
      id: '', version: '1.0', title: '', summary: '', description: '', justification: '', purpose: 'framework',
      frameworkName: '', frameworkVersion: '', references: '', notes: '', changeNotes: '',
    },
    policies: [newPolicy()],
  };
}

/** Starts an edit (same id and version) or a new version (same id, new version label) from a published pack. */
export function draftFromVersion({ manifest, policies }: CommunityPackVersion, mode: 'edit' | 'newVersion'): Draft {
  return {
    kind: 'community-pack-draft',
    schema: 1,
    mode,
    source: { id: manifest.id, version: manifest.version },
    idTouched: true,
    licenseAccepted: false,
    manifest: {
      id: manifest.id,
      version: mode === 'edit' ? manifest.version : '',
      title: manifest.title,
      summary: manifest.summary,
      description: manifest.description,
      justification: manifest.justification,
      purpose: manifest.purpose,
      frameworkName: manifest.framework?.name ?? '',
      frameworkVersion: manifest.framework?.version ?? '',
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
    })),
  };
}

export function draftStorageKey(mode: DraftMode, source?: { id: string; version: string }): string {
  return `community-pack-draft:${mode}${source ? `:${source.id}@${source.version}` : ''}`;
}

export function effectiveId(draft: Draft): string {
  return draft.idTouched ? draft.manifest.id : slugify(draft.manifest.title);
}

export function toSubmission(draft: Draft): SubmissionInput {
  const m = draft.manifest;
  const optional = (value: string) => (value.trim() ? value : undefined);
  return {
    mode: draft.mode,
    licenseAccepted: draft.licenseAccepted,
    ...(draft.source ? { source: draft.source } : {}),
    manifest: {
      id: effectiveId(draft),
      version: m.version.trim(),
      title: m.title,
      summary: m.summary,
      description: m.description,
      justification: m.justification,
      purpose: m.purpose,
      ...(m.frameworkName.trim() ? { framework: { name: m.frameworkName, ...(m.frameworkVersion.trim() ? { version: m.frameworkVersion } : {}) } } : {}),
      references: m.references.split(/\s*\n\s*/).map((item) => item.trim()).filter(Boolean),
      notes: optional(m.notes),
      changeNotes: optional(m.changeNotes),
    },
    policies: draft.policies.map((policy) => ({
      name: policy.name,
      description: policy.description,
      platforms: policy.platforms,
      technologies: policy.technologies,
      settings: policy.settings,
    })),
  };
}

/** Accepts a previously exported draft file. Returns undefined for anything else. */
export function parseDraft(value: unknown): Draft | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const draft = value as Partial<Draft>;
  if (draft.kind !== 'community-pack-draft' || draft.schema !== 1 || !draft.manifest || !Array.isArray(draft.policies)) return undefined;
  const base = emptyDraft();
  return {
    ...base,
    ...draft,
    licenseAccepted: false,
    manifest: { ...base.manifest, ...draft.manifest },
    policies: draft.policies
      .filter((policy) => policy && typeof policy === 'object' && policy.platforms in COMMUNITY_PLATFORMS && Array.isArray(policy.settings))
      .map((policy) => ({ ...policy, key: policy.key || newKey() })),
  } as Draft;
}
