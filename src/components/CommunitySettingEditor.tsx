'use client';

import { useMemo, useState } from 'react';
import type { SettingInstance } from '@/lib/export-schemas';
import type { SettingDefinition } from '@/lib/types';
import {
  INSTANCE,
  LIMITS,
  createInstance,
  defaultGroupChildren,
  defaultOptionChildren,
  isIntegerDefinition,
  newSimpleValue,
} from '@/lib/community-pack';
import { getDefinition } from '@/lib/community-catalog';

// Recursive value editor for one Settings Catalog instance in the community pack editor.

type Props = { instance: SettingInstance; onChange: (instance: SettingInstance) => void; onRemove?: () => void; depth?: number };

const inputClass = 'w-full rounded-md border border-fluent-border bg-fluent-bg px-3 py-1.5 text-sm text-fluent-text focus:border-[#0078d4] focus:outline-none';
const smallButton = 'rounded-md border border-fluent-border px-2 py-1 text-xs font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:opacity-50';

function label(definition: SettingDefinition | undefined, id: string) {
  return definition?.displayName || definition?.name || id;
}

function replaceAt<T>(list: T[], index: number, value: T): T[] {
  return list.map((item, position) => (position === index ? value : item));
}

export default function CommunitySettingEditor({ instance, onChange, onRemove, depth = 0 }: Props) {
  const definition = getDefinition(instance.settingDefinitionId);
  const [showHelp, setShowHelp] = useState(false);
  return (
    <div className={depth ? 'border-l-2 border-fluent-border pl-3' : ''}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-fluent-text break-words">{label(definition, instance.settingDefinitionId)}</div>
          {definition?.description && (
            <button type="button" className="text-xs text-[#0078d4] hover:underline" onClick={() => setShowHelp(!showHelp)} aria-expanded={showHelp}>
              {showHelp ? 'Hide description' : 'Show description'}
            </button>
          )}
          {showHelp && <p className="mt-1 whitespace-pre-line text-xs leading-5 text-fluent-text-secondary">{definition?.description}</p>}
        </div>
        {onRemove && (
          <button type="button" onClick={onRemove} className={smallButton} aria-label={`Remove ${label(definition, instance.settingDefinitionId)}`}>Remove</button>
        )}
      </div>
      <div className="mt-2">
        {definition ? <ValueEditor instance={instance} definition={definition} onChange={onChange} depth={depth} /> : (
          <p className="text-xs text-red-600">This setting is not in the current settings catalog. Remove it before submitting.</p>
        )}
      </div>
    </div>
  );
}

function ValueEditor({ instance, definition, onChange, depth }: { instance: SettingInstance; definition: SettingDefinition; onChange: (instance: SettingInstance) => void; depth: number }) {
  switch (instance['@odata.type']) {
    case INSTANCE.choice: {
      const value = instance.choiceSettingValue;
      return (
        <div className="space-y-3">
          <select
            className={inputClass}
            value={value.value}
            aria-label={label(definition, definition.id)}
            onChange={(event) => onChange({ ...instance, choiceSettingValue: { ...value, value: event.target.value, children: defaultOptionChildren(definition, event.target.value, getDefinition, depth) } })}
          >
            {!definition.options?.some((option) => option.itemId === value.value) && <option value={value.value}>Unknown option</option>}
            {definition.options?.map((option) => <option key={option.itemId} value={option.itemId}>{option.displayName || option.itemId}</option>)}
          </select>
          <ChildList
            items={value.children}
            depth={depth}
            onChange={(children) => onChange({ ...instance, choiceSettingValue: { ...value, children } })}
          />
        </div>
      );
    }
    case INSTANCE.choiceCollection: {
      const values = instance.choiceSettingCollectionValue;
      const selected = new Set(values.map((item) => item.value));
      return (
        <div className="space-y-2">
          {definition.options?.map((option) => {
            const index = values.findIndex((item) => item.value === option.itemId);
            return (
              <div key={option.itemId}>
                <label className="flex items-center gap-2 text-sm text-fluent-text">
                  <input
                    type="checkbox"
                    checked={selected.has(option.itemId)}
                    onChange={(event) => onChange({
                      ...instance,
                      choiceSettingCollectionValue: event.target.checked
                        ? [...values, { value: option.itemId, children: defaultOptionChildren(definition, option.itemId, getDefinition, depth) }]
                        : values.filter((item) => item.value !== option.itemId),
                    })}
                  />
                  {option.displayName || option.itemId}
                </label>
                {index >= 0 && values[index].children.length > 0 && (
                  <div className="ml-6 mt-2">
                    <ChildList items={values[index].children} depth={depth} onChange={(children) => onChange({ ...instance, choiceSettingCollectionValue: replaceAt(values, index, { ...values[index], children }) })} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      );
    }
    case INSTANCE.simple:
      return <SimpleInput definition={definition} value={instance.simpleSettingValue} onChange={(simpleSettingValue) => onChange({ ...instance, simpleSettingValue })} />;
    case INSTANCE.simpleCollection: {
      const values = instance.simpleSettingCollectionValue;
      const max = Math.min(definition.maximumCount || LIMITS.collectionValues, LIMITS.collectionValues);
      return (
        <div className="space-y-2">
          {values.map((item, index) => (
            <div key={index} className="flex items-center gap-2">
              <SimpleInput definition={definition} value={item} onChange={(next) => onChange({ ...instance, simpleSettingCollectionValue: replaceAt(values, index, next) })} />
              <button type="button" className={smallButton} onClick={() => onChange({ ...instance, simpleSettingCollectionValue: values.filter((_, position) => position !== index) })} aria-label="Remove value">✕</button>
            </div>
          ))}
          <button type="button" className={smallButton} disabled={values.length >= max} onClick={() => onChange({ ...instance, simpleSettingCollectionValue: [...values, newSimpleValue(definition)] })}>Add value</button>
        </div>
      );
    }
    case INSTANCE.group:
      return <GroupChildren definition={definition} items={instance.groupSettingValue.children} depth={depth} onChange={(children) => onChange({ ...instance, groupSettingValue: { ...instance.groupSettingValue, children } })} />;
    case INSTANCE.groupCollection: {
      const groups = instance.groupSettingCollectionValue;
      const max = Math.min(definition.maximumCount || LIMITS.collectionValues, LIMITS.collectionValues);
      return (
        <div className="space-y-3">
          {groups.map((group, index) => (
            <div key={index} className="rounded-md border border-fluent-border p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-fluent-text-secondary">Entry {index + 1}</span>
                <button type="button" className={smallButton} onClick={() => onChange({ ...instance, groupSettingCollectionValue: groups.filter((_, position) => position !== index) })}>Remove entry</button>
              </div>
              <GroupChildren definition={definition} items={group.children} depth={depth} onChange={(children) => onChange({ ...instance, groupSettingCollectionValue: replaceAt(groups, index, { ...group, children }) })} />
            </div>
          ))}
          <button type="button" className={smallButton} disabled={groups.length >= max} onClick={() => onChange({ ...instance, groupSettingCollectionValue: [...groups, { children: defaultGroupChildren(definition, getDefinition, depth) }] })}>Add entry</button>
        </div>
      );
    }
  }
}

function ChildList({ items, depth, onChange, removable }: { items: SettingInstance[]; depth: number; onChange: (items: SettingInstance[]) => void; removable?: (id: string) => boolean }) {
  if (!items.length) return null;
  return (
    <div className="space-y-3">
      {items.map((child, index) => (
        <CommunitySettingEditor
          key={child.settingDefinitionId}
          instance={child}
          depth={depth + 1}
          onChange={(next) => onChange(replaceAt(items, index, next))}
          onRemove={removable?.(child.settingDefinitionId) ? () => onChange(items.filter((_, position) => position !== index)) : undefined}
        />
      ))}
    </div>
  );
}

/** Group children: required ones stay, optional ones can be added and removed. */
function GroupChildren({ definition, items, depth, onChange }: { definition: SettingDefinition; items: SettingInstance[]; depth: number; onChange: (items: SettingInstance[]) => void }) {
  const required = useMemo(() => new Set((definition.dependedOnBy ?? []).filter((item) => item.required).map((item) => item.dependedOnBy)), [definition]);
  const present = new Set(items.map((item) => item.settingDefinitionId));
  const missing = (definition.childIds ?? []).filter((id) => !present.has(id) && getDefinition(id));
  return (
    <div className="space-y-3">
      <ChildList items={items} depth={depth} onChange={onChange} removable={(id) => !required.has(id)} />
      {missing.length > 0 && (
        <select
          className={inputClass}
          value=""
          aria-label="Add a setting to this group"
          onChange={(event) => {
            const child = getDefinition(event.target.value);
            if (child) onChange([...items, createInstance(child, getDefinition, depth + 1)]);
          }}
        >
          <option value="">Add a setting to this group…</option>
          {missing.map((id) => <option key={id} value={id}>{label(getDefinition(id), id)}</option>)}
        </select>
      )}
    </div>
  );
}

type SimpleValue = ReturnType<typeof newSimpleValue> | { '@odata.type': string; value: string | number };

function SimpleInput({ definition, value, onChange }: { definition: SettingDefinition; value: SimpleValue; onChange: (value: never) => void }) {
  const valueDefinition = definition.valueDefinition;
  if (value['@odata.type'].endsWith('SecretSettingValue') || value['@odata.type'].endsWith('ReferenceSettingValue')) {
    return <p className="text-xs text-red-600">Secret and reference values cannot be shared. Remove this setting.</p>;
  }
  if (isIntegerDefinition(definition)) {
    const hint = [valueDefinition?.minimumValue !== undefined && `min ${valueDefinition.minimumValue}`, valueDefinition?.maximumValue !== undefined && `max ${valueDefinition.maximumValue}`].filter(Boolean).join(', ');
    return (
      <div className="flex w-full items-center gap-2">
        <input
          type="number"
          step={1}
          className={inputClass}
          value={Number.isFinite(value.value) ? String(value.value) : ''}
          min={valueDefinition?.minimumValue}
          max={valueDefinition?.maximumValue}
          aria-label={label(definition, definition.id)}
          onChange={(event) => onChange({ ...newSimpleValue(definition), value: Math.trunc(Number(event.target.value)) } as never)}
        />
        {hint && <span className="shrink-0 text-xs text-fluent-text-secondary">{hint}</span>}
      </div>
    );
  }
  const max = Math.min(valueDefinition?.maximumLength || LIMITS.stringValue, LIMITS.stringValue);
  return (
    <input
      type="text"
      className={inputClass}
      value={String(value.value ?? '')}
      maxLength={max}
      aria-label={label(definition, definition.id)}
      onChange={(event) => onChange({ ...newSimpleValue(definition), value: event.target.value } as never)}
    />
  );
}
