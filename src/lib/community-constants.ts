// Lightweight community-pack constants with no zod imports, safe for small client bundles.

export const COMMUNITY_PLATFORMS = {
  windows10: { label: 'Windows', technologies: ['mdm', 'mdm,microsoftSense'] },
  macOS: { label: 'macOS', technologies: ['mdm,appleRemoteManagement'] },
  iOS: { label: 'iOS/iPadOS', technologies: ['mdm,appleRemoteManagement'] },
  androidEnterprise: { label: 'Android Enterprise', technologies: ['android'] },
  aosp: { label: 'Android (AOSP)', technologies: ['android'] },
  linux: { label: 'Linux', technologies: ['linuxMdm'] },
  tvOS: { label: 'tvOS', technologies: ['enrollment'] },
  visionOS: { label: 'visionOS', technologies: ['enrollment'] },
} as const;

/** Every technology flag a catalog setting can carry; a policy's `technologies` is a comma list of these. */
export const COMMUNITY_TECHNOLOGIES = [
  'mdm', 'microsoftSense', 'appleRemoteManagement', 'android', 'linuxMdm', 'enrollment', 'exchangeOnline',
  'mobileApplicationManagement', 'endpointPrivilegeManagement', 'configManager', 'windowsOsRecovery', 'intuneOpenExtensibility',
] as const;
export type CommunityPlatform = keyof typeof COMMUNITY_PLATFORMS;
export const COMMUNITY_PLATFORM_IDS = Object.keys(COMMUNITY_PLATFORMS) as CommunityPlatform[];

export const TECHNOLOGY_LABELS: Record<string, string> = {
  mdm: 'MDM',
  'mdm,microsoftSense': 'MDM + Microsoft Defender for Endpoint',
  'mdm,appleRemoteManagement': 'MDM + Apple declarative management',
  android: 'Android Enterprise',
};

export const COMMUNITY_LICENSE = 'GPL-3.0-only';

export type Person = { login: string; id: number };

export type CommunityPackIndex = {
  packs: Array<{
    id: string;
    title: string;
    description: string;
    edition?: string;
    authors: Person[];
    versions: Array<{ version: string; createdAt: string; updatedAt: string; policies: number; settings: number; platforms: CommunityPlatform[] }>;
  }>;
};

/** Directory name used for the ZIP download and the combine page (never collides with Microsoft packs). */
export function communityDirectory(id: string, version: string): string {
  return `community--${id}--${version}`;
}

/** Site route of a pack version. */
export function communityHref(id: string, version: string): string {
  return `/policy-packs/community/${id}/${version}/`;
}

export function editorHref(mode: 'edit' | 'from', id: string, version: string): string {
  return `/policy-packs/community/editor/?${mode}=${encodeURIComponent(`${id}/${version}`)}`;
}
