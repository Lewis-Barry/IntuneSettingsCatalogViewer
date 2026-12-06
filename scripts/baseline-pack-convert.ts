import { SettingInstanceSchema } from '../src/lib/export-schemas';

type Raw = Record<string, unknown>;

function object(value: unknown, label: string): Raw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Missing or invalid ${label}`);
  }
  return value as Raw;
}

function list(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Missing or invalid ${label}`);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`Missing or invalid ${label}`);
  return value;
}

/** Convert Graph's typed template defaults without stringifying values or flattening groups. */
export function convertTemplate(value: unknown): Raw {
  const instance = object(value, 'setting instance template');
  const id = text(instance.settingDefinitionId, 'setting definition ID');
  const type = text(instance['@odata.type'], 'setting instance type');
  if (!type.endsWith('InstanceTemplate')) throw new Error(`${id}: unsupported instance type ${type}`);
  const out: Raw = {
    '@odata.type': type.slice(0, -'Template'.length),
    settingDefinitionId: id,
  };
  const children = (value: unknown) =>
    list(value, `${id} children`).map(convertTemplate);
  const choice = (value: unknown): Raw => {
    const template = object(value, `${id} choice template`);
    const def = object(template.defaultValue, `${id} choice default`);
    return {
      value: text(def.settingDefinitionOptionId, `${id} choice option`),
      children: children(def.children),
    };
  };
  const simple = (value: unknown): Raw => {
    const template = object(value, `${id} simple value template`);
    const def = object(template.defaultValue, `${id} simple default`);
    const valueType = text(template['@odata.type'], `${id} simple value type`);
    if (!valueType.endsWith('ValueTemplate')) throw new Error(`${id}: unsupported value type ${valueType}`);
    const constant = def.constantValue;
    if (typeof constant !== 'string' && typeof constant !== 'number') {
      throw new Error(`${id}: missing or unsupported constant value`);
    }
    return { '@odata.type': valueType.slice(0, -'Template'.length), value: constant };
  };

  if (type.endsWith('ChoiceSettingInstanceTemplate')) {
    out.choiceSettingValue = choice(instance.choiceSettingValueTemplate);
  } else if (type.endsWith('ChoiceSettingCollectionInstanceTemplate')) {
    out.choiceSettingCollectionValue = list(instance.choiceSettingCollectionValueTemplate, `${id} choice collection`).map(choice);
  } else if (type.endsWith('SimpleSettingInstanceTemplate')) {
    out.simpleSettingValue = simple(instance.simpleSettingValueTemplate);
  } else if (type.endsWith('SimpleSettingCollectionInstanceTemplate')) {
    out.simpleSettingCollectionValue = list(instance.simpleSettingCollectionValueTemplate, `${id} simple collection`).map(simple);
  } else if (type.endsWith('GroupSettingCollectionInstanceTemplate')) {
    out.groupSettingCollectionValue = list(instance.groupSettingCollectionValueTemplate, `${id} group collection`)
      .map((entry) => ({ children: children(object(entry, `${id} group`).children) }));
  } else {
    throw new Error(`${id}: unsupported instance type ${type}`);
  }
  const parsed = SettingInstanceSchema.safeParse(out);
  if (!parsed.success) throw new Error(`${id}: invalid converted instance: ${parsed.error.message}`);
  return out;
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
