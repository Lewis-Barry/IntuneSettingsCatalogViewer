import { isDeprecated } from './types';

export const PLATFORM_ALIASES: Record<string, string[]> = {
  android: ['android', 'androidEnterprise', 'aosp'],
  windows10: ['windows10'],
  macOS: ['macOS'],
  iOS: ['iOS'],
  linux: ['linux'],
};

export interface SearchFilters {
  categoryIds?: string[];
  endpointRootIds?: string[];
  platforms?: string[];
  deprecatedOnly?: boolean;
}

// The index excludes structural group definitions, so only a matching parent
// in the same category can hide or nest a hit before the shards arrive.
export function countSearchRoots(hits: { id: string; rootDefinitionId?: string }[]) {
  const ids = new Set(hits.map((hit) => hit.id));
  return hits.filter((hit) => !hit.rootDefinitionId || !ids.has(hit.rootDefinitionId)).length;
}

export function matchesPlatformFilter(platform: string | undefined, selected: string[]): boolean {
  if (!selected.length) return true;
  const parts = platform?.split(',');
  return !!parts && selected.some((key) => parts.some((part) => (PLATFORM_ALIASES[key] ?? [key]).includes(part)));
}

export function matchesDeprecatedFilter(setting: Parameters<typeof isDeprecated>[0], deprecatedOnly: boolean): boolean {
  return !deprecatedOnly || isDeprecated(setting);
}
