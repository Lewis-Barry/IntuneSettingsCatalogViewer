import type { BaselineIndex, BaselineSetting, BaselineShard } from './baseline-types';
import { loadBrowserJson, loadSettingDefinitions } from './browser-data';
import { ConfigurationPolicySchema } from './export-schemas';
import { buildChildren } from './custom-baseline-settings';

export const CUSTOM_BASELINE_PREFIX = 'prefix:';

export class CustomBaselineError extends Error {}

async function loadJson(file: File): Promise<unknown> {
  try {
    return JSON.parse(await file.text());
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new CustomBaselineError('Policy file is not valid JSON.');
    }
    throw error;
  }
}

export async function loadCustomBaseline(
  index: BaselineIndex,
  file: File,
): Promise<BaselineShard> {
  const parseResult = ConfigurationPolicySchema.safeParse(await loadJson(file));
  if (!parseResult.success) {
    console.warn('Policy file validation issues:', parseResult.error.issues);
    throw new CustomBaselineError('Policy file is invalid.');
  }

  const policy = parseResult.data;
  const templateRef = policy.templateReference;
  if (!templateRef?.templateId) {
    throw new CustomBaselineError('Policy file is not based on a template.');
  }
  if (templateRef.templateFamily !== 'baseline') {
    throw new CustomBaselineError('Policy file is not based on a baseline template.');
  }

  const templateId = templateRef.templateId.toLowerCase();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}_\d+$/.test(templateId)) {
    throw new CustomBaselineError('Policy file contains an invalid baseline template ID.');
  }

  const baseId = templateId.slice(0, templateId.lastIndexOf('_'));
  const family = index.families.find((item) => item.baseId.toLowerCase() === baseId);
  if (!family) {
    throw new CustomBaselineError(
      `Policy file is based on ${templateRef.templateDisplayName ?? 'an unknown baseline'}.`,
    );
  }
  const version = family.versions.find((item) => item.id.toLowerCase() === templateId);
  if (!version) {
    throw new CustomBaselineError(
      `Policy file is based on ${templateRef.templateDisplayVersion ?? 'an unknown version'} of ${family.displayName}.`,
    );
  }

  const [template, baselines] = await Promise.all([
    loadBrowserJson<BaselineShard>(`baselines/${version.id}.json`),
    loadSettingDefinitions('baselines'),
  ]);
  const settings = new Map(template.settings.map((setting) => [setting.settingDefinitionId, setting]));

  return {
    id: `${CUSTOM_BASELINE_PREFIX}${policy.id}_${policy.lastModifiedDateTime}`,
    baseId,
    displayName: policy.name,
    displayVersion: policy.lastModifiedDateTime,
    lifecycleState: 'custom',
    settings: buildChildren(
      { baselines, settings },
      policy.settings.map((item) => item.settingInstance),
    ).children ?? [],
  };
}
