import type { BaselineSetting } from './baseline-types';
import { humanise } from './compliance-types';
import { getWindowsUpdateTemplate, type WindowsUpdateField } from './windows-update-catalog';

function setting(name: string, value: unknown, fields: WindowsUpdateField[] = []): BaselineSetting {
  const field = fields.find((item) => item.name === name);
  const displayName = name === '@odata.type' ? 'Type' : field?.label ?? humanise(name);
  if (Array.isArray(value)) {
    return {
      settingDefinitionId: name,
      displayName,
      ...(value.length
        ? { children: value.map((item, index) => setting(`Entry ${index + 1}`, item, field?.children)) }
        : { value: '(empty)' }),
    };
  }
  if (value !== null && typeof value === 'object') {
    const children = Object.entries(value)
      .map(([key, item]) => setting(key, item, field?.children ?? fields))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { settingDefinitionId: name, displayName, ...(children.length ? { children } : { value: '(empty)' }) };
  }
  const text = value === null ? '(empty)'
    : typeof value === 'boolean' ? (value ? 'Yes' : 'No')
    : name === '@odata.type' && typeof value === 'string' ? humanise(value.replace(/^#?microsoft\.graph\./, ''))
    : typeof value === 'string' && field?.options?.includes(value) ? humanise(value)
    : String(value);
  return { settingDefinitionId: name, displayName, value: text };
}

export function windowsUpdateSettings(
  policy: { resourceType: string; graphPolicy: Record<string, unknown> },
  name: string,
  description: string,
): BaselineSetting[] {
  const fields = getWindowsUpdateTemplate(policy.resourceType)?.fields ?? [];
  return Object.entries(policy.graphPolicy)
    .filter(([key, value]) => key !== '@odata.type' &&
      !((key === 'name' || key === 'displayName') && value === name) &&
      !(key === 'description' && value === description))
    .map(([key, value]) => setting(key, value, fields))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}
