import { detectMatchSources, type MatchSource, type SettingDefinition } from './types';
import { getCspPath } from './settings-grouping';
import { getAsrRuleInfo } from './asr-rules';

const normalizedFields = new WeakMap<SettingDefinition, string>();

export function compatibilityMatcher(query: string) {
  const terms = query.toLowerCase().split(',').map((term) => term.split(/\s+/).filter(Boolean)).filter((words) => words.length);
  return (setting: SettingDefinition) => {
    let hay = normalizedFields.get(setting);
    if (hay === undefined) {
      hay = [setting.displayName, setting.name, setting.description, setting.helpText, getCspPath(setting), ...(setting.keywords || [])]
        .join(' ').toLowerCase();
      normalizedFields.set(setting, hay);
    }
    return terms.some((words) => words.every((word) => hay.includes(word)));
  };
}

export function createMatchSourceMatcher(query?: string) {
  const matches = new WeakMap<SettingDefinition, MatchSource[]>();
  return (setting: SettingDefinition): MatchSource[] | undefined => {
    if (!query) return undefined;
    let sources = matches.get(setting);
    if (!sources) {
      const asr = getAsrRuleInfo(setting.id);
      sources = detectMatchSources(setting, query, asr ? [asr.guid] : undefined);
      matches.set(setting, sources);
    }
    return sources;
  };
}