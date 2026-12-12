type Raw = Record<string, unknown>;

function object(value: unknown, label: string): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Missing or invalid ${label}`);
  }
  return value as Raw;
}

/** Apply references from the target profile, never from the baseline template. */
export function endpointSetting(instance: Raw, target: unknown): Raw | null {
  const template = object(target, 'endpoint setting template');
  if (template.settingDefinitionId !== instance.settingDefinitionId ||
      template['@odata.type'] !== `${instance['@odata.type']}Template`) return null;
  if (typeof template.settingInstanceTemplateId !== 'string') return null;
  const result: Raw = {
    ...instance,
    settingInstanceTemplateReference: { settingInstanceTemplateId: template.settingInstanceTemplateId },
  };
  for (const [valueKey, templateKey] of [
    ['choiceSettingValue', 'choiceSettingValueTemplate'],
    ['simpleSettingValue', 'simpleSettingValueTemplate'],
  ]) {
    if (!instance[valueKey]) continue;
    const valueTemplate = object(template[templateKey], 'endpoint value template');
    if (typeof valueTemplate.settingValueTemplateId !== 'string') return null;
    if (valueKey === 'simpleSettingValue' &&
        valueTemplate['@odata.type'] !== `${object(instance[valueKey], 'endpoint value')['@odata.type']}Template`) return null;
    result[valueKey] = {
      ...object(instance[valueKey], 'endpoint value'),
      settingValueTemplateReference: {
        settingValueTemplateId: valueTemplate.settingValueTemplateId,
        useTemplateDefault: false,
      },
    };
  }
  for (const [valueKey, templateKey] of [
    ['choiceSettingCollectionValue', 'choiceSettingCollectionValueTemplate'],
    ['simpleSettingCollectionValue', 'simpleSettingCollectionValueTemplate'],
    ['groupSettingCollectionValue', 'groupSettingCollectionValueTemplate'],
  ]) {
    if (!instance[valueKey]) continue;
    if (template.allowUnmanagedValues !== true || !Array.isArray(template[templateKey]) ||
        (template[templateKey] as unknown[]).length === 0) return null;
    if (valueKey === 'simpleSettingCollectionValue') {
      const types = new Set((template[templateKey] as Raw[]).map((value) => value['@odata.type']));
      if (!(instance[valueKey] as Raw[]).every((value) => types.has(`${value['@odata.type']}Template`))) return null;
    }
  }
  return result;
}

/** Match the whole value tree against the endpoint profile's own definitions before applying its references. */
export function endpointInstance(value: unknown, target: Raw): Raw | null {
  const instance = object(value, 'endpoint setting instance');
  if (!Array.isArray(target.settingDefinitions)) return null;
  const definitions = new Map((target.settingDefinitions as Array<{ id: string; options?: Array<{ itemId: string }> }>).map((definition) => [definition.id, definition]));
  const covered = (node: Raw): boolean => {
    const definition = definitions.get(String(node.settingDefinitionId));
    if (!definition) return false;
    const values = [node.choiceSettingValue, ...((node.choiceSettingCollectionValue as unknown[] | undefined) ?? [])];
    for (const value of values) {
      if (!value || typeof value !== 'object') continue;
      const choice = value as Raw;
      if (!definition.options?.some((option) => option.itemId === choice.value)) return false;
      if (!((choice.children as Raw[] | undefined) ?? []).every(covered)) return false;
    }
    return ((node.groupSettingCollectionValue as Raw[] | undefined) ?? [])
      .every((group) => ((group.children as Raw[] | undefined) ?? []).every(covered));
  };
  return covered(instance) ? endpointSetting(instance, target.settingInstanceTemplate) : null;
}
