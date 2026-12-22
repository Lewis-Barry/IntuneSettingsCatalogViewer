import { getCspPath } from './settings-grouping';
// ─── Microsoft Graph API Types for Intune Settings Catalog ───

/** Platforms supported by Intune */
export type Platform =
  | 'none'
  | 'android'
  | 'iOS'
  | 'macOS'
  | 'windows10X'
  | 'windows10'
  | 'linux'
  | 'androidEnterprise'
  | 'aosp'
  | 'visionOS'
  | 'tvOS';

/** Deployment technologies */
export type Technology =
  | 'none'
  | 'mdm'
  | 'windows10XManagement'
  | 'configManager'
  | 'appleRemoteManagement'
  | 'microsoftSense'
  | 'exchangeOnline'
  | 'mobileApplicationManagement'
  | 'linuxMdm'
  | 'extensibility'
  | 'enrollment'
  | 'endpointPrivilegeManagement'
  | 'windowsOsRecovery'
  | 'android';

/** Setting usage types */
export type SettingUsage = 'none' | 'configuration' | 'compliance' | 'inventory';

/** Visibility contexts */
export type Visibility = 'none' | 'settingsCatalog' | 'template' | 'inventoryCatalog';

/** UX behavior hints */
export type UxBehavior =
  | 'default'
  | 'dropdown'
  | 'smallTextBox'
  | 'largeTextBox'
  | 'toggle'
  | 'multiheaderGrid'
  | 'contextPane';

/** OData discriminator types for setting definitions */
export type SettingDefinitionODataType =
  | '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition'
  | '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition'
  | '#microsoft.graph.deviceManagementConfigurationSettingGroupDefinition'
  | '#microsoft.graph.deviceManagementConfigurationSettingGroupCollectionDefinition'
  | '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionDefinition'
  | '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionDefinition'
  | '#microsoft.graph.deviceManagementConfigurationRedirectSettingDefinition';

// ─── Category ───

export interface SettingCategory {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  categoryDescription?: string;
  helpText?: string;
  platforms?: string;
  technologies?: string;
  settingUsage?: string;
  parentCategoryId: string;
  rootCategoryId?: string;
  childCategoryIds?: string[];
}

/** Category with computed children for tree rendering */
export interface CategoryTreeNode extends SettingCategory {
  children: CategoryTreeNode[];
  settingCount: number;
}

/** The slice of the category tree the browser sidebar needs — page.tsx strips
 *  the rest (descriptions, child id lists) to keep the home page HTML small. */
export interface BrowseTreeNode {
  id: string;
  displayName: string;
  settingCount: number;
  children: BrowseTreeNode[];
}

// ─── Applicability ───

export interface SettingApplicability {
  description?: string;
  platform?: Platform;
  deviceMode?: string;
  technologies?: string;
  windowsSkus?: string[];
}

// ─── Setting Definition (base) ───

export interface SettingDefinition {
  '@odata.type': SettingDefinitionODataType;
  id: string;
  name: string;
  displayName: string;
  description?: string;
  helpText?: string;
  version?: string;
  categoryId: string;
  rootDefinitionId?: string;
  baseUri?: string;
  offsetUri?: string;
  settingUsage?: string;
  visibility?: string;
  uxBehavior?: UxBehavior;
  accessTypes?: string;
  applicability?: SettingApplicability;
  occurrence?: {
    minDeviceOccurrence: number;
    maxDeviceOccurrence: number;
  };
  keywords?: string[];
  infoUrls?: string[];
  referredSettingInformationList?: Array<{
    settingDefinitionId: string;
  }>;

  // ── Choice-specific ──
  options?: ChoiceOption[];
  defaultOptionId?: string;

  // ── Simple-specific ──
  valueDefinition?: ValueDefinition;
  defaultValue?: unknown;

  // ── Group-specific ──
  childIds?: string[];
  minimumCount?: number;
  maximumCount?: number;

  // ── Dependency ──
  dependentOn?: Array<{
    dependentOn: string;
    parentSettingId: string;
  }>;
  dependedOnBy?: Array<{
    dependedOnBy: string;
    required: boolean;
  }>;
}

/**
 * Lightweight subset of SettingDefinition included in the initial changelog
 * page payload. Carries only the fields needed for row display and the
 * search-text filter — the heavy `options` array (with per-option descriptions
 * and helpText) is excluded and lazy-fetched per row on expand.
 */
export interface ChangelogSettingSummary {
  id: string;
  rootDefinitionId?: string;
  displayName: string;
  name: string;
  description?: string;
  helpText?: string;
  applicability?: { platform?: Platform; technologies?: string };
  defaultValue?: unknown;
  baseUri?: string;
  offsetUri?: string;
}

/** One changelog date as the changelog page loads it: the entry plus the
 *  summaries of the settings it references (and their root definitions). */
export interface ChangelogDay {
  entry: ChangelogEntry;
  settings: ChangelogSettingSummary[];
}

export interface ChoiceOption {
  itemId: string;
  name?: string;
  displayName: string;
  description?: string;
  helpText?: string;
  dependentOn?: Array<{
    dependentOn: string;
    parentSettingId: string;
  }>;
  dependedOnBy?: Array<{
    dependedOnBy: string;
    required: boolean;
  }>;
}

export interface ValueDefinition {
  '@odata.type'?: string;
  minimumValue?: number;
  maximumValue?: number;
  isRequired?: boolean;
  minimumLength?: number;
  maximumLength?: number;
  format?: string;
  isSecret?: boolean;
}

// ─── Scope (derived from baseUri) ───

export type SettingScope = 'device' | 'user' | 'unknown';

// ─── Changelog ───

export interface ChangelogEntry {
  date: string; // ISO date
  added: ChangelogSettingRef[];
  removed: ChangelogSettingRef[];
  changed: ChangelogChange[];
  categoriesAdded?: ChangelogCategoryRef[];
  categoriesRemoved?: ChangelogCategoryRef[];
  categoriesChanged?: ChangelogCategoryChange[];
}

/** AI-generated summary of a changelog entry; stored in changelog-summaries.json
 * keyed by date (YYYY-MM-DD) or, for monthly recaps, by month (YYYY-MM).
 * Monthly recaps are a report instead of bullets: they carry `overview` and
 * per-OS `sections` (and leave `highlights` empty). */
export interface ChangelogSummary {
  headline: string;
  highlights: string[];
  watchOut: string | null;
  /** Monthly recap only: 2-4 sentence executive summary of the month. */
  overview?: string;
  /** Monthly recap only: one prose section per OS, in windows/apple/android/linux order. */
  sections?: Array<{ os: 'windows' | 'apple' | 'android' | 'linux'; body: string }>;
}

export interface ChangelogSettingRef {
  id: string;
  displayName: string;
  categoryId: string;
  categoryName?: string;
  platform?: string;
  windowsServer?: boolean;
}

export interface ChangelogChange extends ChangelogSettingRef {
  fields: Array<{
    field: string;
    oldValue: string;
    newValue: string;
  }>;
}

export interface ChangelogCategoryRef {
  id: string;
  displayName: string;
  parentCategoryId?: string;
}

export interface ChangelogCategoryChange {
  id: string;
  displayName: string;
  fields: Array<{
    field: string;
    oldValue: string;
    newValue: string;
  }>;
}

// ─── Search Index Entry ───

export interface SearchIndexEntry {
  id: string;
  /** Browser-only metadata for grouping and Endpoint Security before loading details. */
  rootDefinitionId?: string;
  technologies?: string;
  displayName: string;
  description: string;
  keywords: string;
  categoryId: string;
  categoryName: string;
  scope: SettingScope;
  platform: string;
  settingType: string;
}

/** The best matches, plus how many settings matched in all. */
export interface SearchResults {
  results: SearchIndexEntry[];
  total: number;
}

/** Catalogs the browser can show. */
export type CatalogUsage = 'configuration' | 'compliance';

/**
 * `settingUsage` is a comma-separated flag set, not a single value — real
 * values include "configuration", "compliance" and "configuration,compliance"
 * (a setting usable in both catalogs, which should appear under both filters).
 * A missing value means 'configuration'.
 */
export function hasUsage(settingUsage: string | undefined, usage: CatalogUsage): boolean {
  if (!settingUsage) return usage === 'configuration';
  return settingUsage.split(',').some((flag) => flag.trim() === usage);
}

/**
 * Marked "(Deprecated)", "[Deprecated]" or "(Obsolete)" in its name, or its description opens with a deprecation
 * notice. A bare "deprecated" in a name usually describes the feature it controls ("deprecated COM objects").
 */
export const isDeprecated = (definition: Pick<SettingDefinition, 'displayName' | 'description'>) =>
  /[([]\s*(deprecated|obsolete)\s*[)\]]/i.test(definition.displayName ?? '') ||
  /^\s*(\[?deprecated\b|this policy is deprecated\b)/i.test(definition.description ?? '');

export const isDeprecatedOption = (option: { displayName?: string | null }) => /\bdeprecated\b/i.test(option.displayName ?? '');

// ─── Match Source (where a search query matched) ───

export type MatchSource = 'title' | 'description' | 'csp' | 'keywords' | 'category';

let cachedMatchQuery: string | undefined;
let cachedMatchTokens: string[] = [];

function getMatchTokens(query: string): string[] {
  if (cachedMatchQuery === query) return cachedMatchTokens;
  const terms = query.split(',').map((term) => term.trim()).filter(Boolean);
  const tokens = new Set<string>();
  for (const term of terms) {
    tokens.add(term.toLowerCase());
    for (const word of term.split(/\s+/).filter(Boolean)) tokens.add(word.toLowerCase());
  }
  cachedMatchQuery = query;
  cachedMatchTokens = [...tokens];
  return cachedMatchTokens;
}

/** Detect which fields of a setting match the given search query.
 *  Returns an array of match sources (e.g. ['title', 'description']). */
export function detectMatchSources(
  setting: SettingDefinition,
  query: string,
  /** Optional extra keywords to match against (e.g. ASR rule GUIDs) */
  extraKeywords?: string[],
): MatchSource[] {
  if (!query || !query.trim()) return [];
  const tokens = getMatchTokens(query);
  if (tokens.length === 0) return [];

  const matches = (text: string | undefined): boolean => {
    if (!text) return false;
    const lower = text.toLowerCase();
    return tokens.some(t => lower.includes(t));
  };

  const sources: MatchSource[] = [];
  // Only the user-visible displayName counts as a "title" match.
  // The internal `name` (e.g. "ExploitGuard_ASR_Rules") is treated as a
  // keyword-level match so that the amber contextual-hint border still shows
  // when the displayName itself doesn't contain the search term.
  if (matches(setting.displayName)) sources.push('title');
  if (matches(setting.description)) sources.push('description');
  const cspPath = getCspPath(setting);
  if (cspPath && matches(cspPath)) sources.push('csp');
  const nameMatchesButNotTitle = !sources.includes('title') && matches(setting.name);
  if (setting.keywords && setting.keywords.some(k => matches(k))) sources.push('keywords');
  if (!sources.includes('keywords') && (nameMatchesButNotTitle || (extraKeywords && extraKeywords.some(k => matches(k))))) sources.push('keywords');
  return sources;
}

// ─── Helpers ───

/** Derive scope from baseUri. A CSP path that starts at ./Vendor, with no ./Device or ./User, is device scope. */
export function getSettingScope(baseUri?: string): SettingScope {
  const uri = baseUri?.toLowerCase() ?? '';
  if (uri.includes('/device/')) return 'device';
  if (uri.includes('/user/')) return 'user';
  if (uri.startsWith('./vendor/')) return 'device';
  return 'unknown';
}

/** Get a human-friendly label for the setting type */
export function getSettingTypeLabel(odataType: string): string {
  const map: Record<string, string> = {
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingDefinition': 'Choice',
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingDefinition': 'Simple',
    '#microsoft.graph.deviceManagementConfigurationSettingGroupDefinition': 'Group',
    '#microsoft.graph.deviceManagementConfigurationSettingGroupCollectionDefinition': 'Group Coll.',
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionDefinition': 'Choice Coll.',
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionDefinition': 'Simple Coll.',
    '#microsoft.graph.deviceManagementConfigurationRedirectSettingDefinition': 'Redirect',
  };
  return map[odataType] || 'Unknown';
}

/** Get CSS color class for scope badge */
export function getScopeBadgeClass(scope: SettingScope): string {
  switch (scope) {
    // Device: blue-100/blue-800 light → blue-900/50 + blue-200 dark (11.7:1 on dark bg)
    case 'device': return 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-200';
    // User: green-100/green-800 light → green-900/50 + green-200 dark (9.8:1 on dark bg)
    case 'user': return 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-200';
    default: return 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300';
  }
}

/** Get platform display label */
export function getPlatformLabel(platform?: string): string {
  const map: Record<string, string> = {
    windows10: 'Windows',
    macOS: 'macOS',
    iOS: 'iOS',
    android: 'Android',
    linux: 'Linux',
    androidEnterprise: 'Android Enterprise',
    aosp: 'AOSP',
    visionOS: 'visionOS',
    tvOS: 'tvOS',
  };
  return platform ? (map[platform] || platform) : 'Unknown';
}
