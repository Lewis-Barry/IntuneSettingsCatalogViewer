import type { BaselineSetting } from './baseline-types';
import type { SettingInstance } from './export-schemas';
import type { SettingDefinition } from './types';

type BaselineLookup = {
  baselines: Map<string, SettingDefinition>;
  settings: Map<string, BaselineSetting>;
};

export function buildChildren(
  lookup: BaselineLookup,
  settings: SettingInstance[],
): { children?: BaselineSetting[] } {
  const children = settings.map((setting): BaselineSetting => {
    const id = setting.settingDefinitionId;
    const definition = lookup.baselines.get(id);
    const baseline = lookup.settings.get(id);
    const name = definition?.displayName?.trim();
    const description = definition?.description || definition?.helpText;
    const commonProps = {
      settingDefinitionId: id,
      displayName: name || id,
      ...(description ? { description } : {}),
      ...(baseline?.category ? { category: baseline.category } : {}),
    };
    const translateOption = (value: string) =>
      definition?.options?.find((option) => option.itemId === value)?.displayName
      || (value.startsWith(`${id}_`) ? value.slice(id.length + 1) : value);

    switch (setting['@odata.type']) {
      case '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance':
        return {
          ...commonProps,
          value: setting.simpleSettingValue.value.toString(),
        };
      case '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance':
        return {
          ...commonProps,
          value: setting.simpleSettingCollectionValue.map((value) => value.value).join(', '),
        };
      case '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance':
        return {
          ...commonProps,
          optionId: setting.choiceSettingValue.value,
          value: translateOption(setting.choiceSettingValue.value),
          ...buildChildren(lookup, setting.choiceSettingValue.children),
        };
      case '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance':
        return {
          ...commonProps,
          optionIds: setting.choiceSettingCollectionValue.map((value) => value.value),
          value: setting.choiceSettingCollectionValue
            .map((value) => translateOption(value.value))
            .join(', '),
          ...buildChildren(
            lookup,
            setting.choiceSettingCollectionValue.flatMap((value) => value.children),
          ),
        };
      case '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance':
        return {
          ...commonProps,
          ...buildChildren(lookup, setting.groupSettingValue.children),
        };
      case '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance':
        switch (setting.groupSettingCollectionValue.length) {
          case 0:
            return commonProps;
          case 1:
            return {
              ...commonProps,
              ...buildChildren(lookup, setting.groupSettingCollectionValue[0].children),
            };
          default:
            return {
              ...commonProps,
              children: setting.groupSettingCollectionValue.map((group, index) => {
                const instanceChildren = buildChildren(lookup, group.children).children ?? [];
                return {
                  settingDefinitionId: `${id}#${index}`,
                  displayName: instanceChildren.find((child) =>
                    child.settingDefinitionId === `${id}_name`
                  )?.value || `Instance ${index + 1}`,
                  children: instanceChildren,
                };
              }),
            };
        }
    }
  });
  return children.length ? { children } : {};
}
