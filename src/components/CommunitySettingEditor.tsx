'use client';

import { useId, useState } from 'react';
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
  optionChildIds,
  requiredIds,
} from '@/lib/community-pack';
import { getDefinition } from '@/lib/community-catalog';

// Recursive value editor for one Settings Catalog instance in the community pack editor.

type Props = { instance: SettingInstance; onChange: (instance: SettingInstance) => void; onRemove?: () => void; depth?: number; hideHeading?: boolean; optionsAsButtons?: boolean };

const inputClass = 'w-full rounded-md border border-fluent-border bg-fluent-bg px-3 py-1.5 text-sm text-fluent-text focus:border-[#0078d4] focus:outline-none';
const smallButton = 'rounded-md border border-fluent-border px-2 py-1 text-xs font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:opacity-50';
const removeButton = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fluent-text-secondary hover:bg-fluent-bg-alt hover:text-fluent-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue';
const removeIcon = <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="m6 6 12 12M6 18 18 6" /></svg>;

function label(definition: SettingDefinition | undefined, id: string) {
  return definition?.displayName || definition?.name || id;
}

function replaceAt<T>(list: T[], index: number, value: T): T[] {
  return list.map((item, position) => (position === index ? value : item));
}

export default function CommunitySettingEditor({ instance, onChange, onRemove, depth = 0, hideHeading = false, optionsAsButtons = false }: Props) {
  const definition = getDefinition(instance.settingDefinitionId);
  const [showHelp, setShowHelp] = useState(false);
  const helpId = useId();
  const name = label(definition, instance.settingDefinitionId);
  const inlineValue = !hideHeading && (instance['@odata.type'] === INSTANCE.simple || instance['@odata.type'] === INSTANCE.simpleCollection);
  const remove = onRemove && (
    <button
      type="button"
      onClick={onRemove}
      className={`${removeButton} ${inlineValue ? 'col-start-2 row-start-1 sm:col-start-3' : ''}`}
      aria-label={`Remove ${name}`}
      title={`Remove ${name}`}
    >
      {removeIcon}
    </button>
  );
  return (
    <div className={inlineValue ? 'grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_2rem]' : 'min-w-0 space-y-3'}>
      {!hideHeading && <div className={inlineValue ? 'col-start-1 row-start-1 min-w-0 sm:pt-1' : 'flex min-w-0 items-start justify-between gap-3'}>
        <div className="min-w-0">
          <div className="flex items-start gap-1">
            <span className={`min-w-0 break-words text-sm text-fluent-text ${inlineValue ? 'font-medium' : 'font-semibold'}`}>{name}</span>
            {definition?.description && (
              <button
                type="button"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fluent-text-secondary hover:text-fluent-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue"
                onClick={() => setShowHelp(!showHelp)}
                aria-label={`${showHelp ? 'Hide' : 'Show'} description for ${name}`}
                title={`${showHelp ? 'Hide' : 'Show'} description`}
                aria-expanded={showHelp}
                aria-controls={showHelp ? helpId : undefined}
              >
                <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10h.01" /></svg>
              </button>
            )}
          </div>
          {showHelp && <p id={helpId} className="mt-1 whitespace-pre-line text-xs leading-5 text-fluent-text-secondary">{definition?.description}</p>}
        </div>
        {!inlineValue && remove}
      </div>}
      <div className={inlineValue ? 'col-span-2 col-start-1 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1' : hideHeading ? 'min-w-0 pt-2' : 'min-w-0'}>
        {definition ? <ValueEditor instance={instance} definition={definition} onChange={onChange} depth={depth} optionsAsButtons={optionsAsButtons} /> : (
          <p className="text-xs text-fluent-error">This setting is not in the current settings catalog. Remove it before submitting.</p>
        )}
      </div>
      {inlineValue && remove}
    </div>
  );
}

function ValueEditor({ instance, definition, onChange, depth, optionsAsButtons }: { instance: SettingInstance; definition: SettingDefinition; onChange: (instance: SettingInstance) => void; depth: number; optionsAsButtons: boolean }) {
  switch (instance['@odata.type']) {
    case INSTANCE.choice: {
      const value = instance.choiceSettingValue;
      return (
        <div className="space-y-3">
          {optionsAsButtons ? (
            <div role="group" aria-label={`Options for ${label(definition, definition.id)}`} className="space-y-2">
              {definition.options?.map((option) => (
                <button
                  key={option.itemId}
                  type="button"
                  aria-pressed={value.value === option.itemId}
                  className={`block w-full rounded-md border px-4 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fluent-blue ${value.value === option.itemId ? 'border-fluent-blue bg-[#0078d4]/15 font-semibold text-fluent-text' : 'border-fluent-border-strong text-fluent-text hover:border-fluent-blue hover:bg-fluent-bg-alt'}`}
                  onClick={() => {
                    if (value.value !== option.itemId) onChange({ ...instance, choiceSettingValue: { ...value, value: option.itemId, children: defaultOptionChildren(definition, option.itemId, getDefinition, depth) } });
                  }}
                >
                  {option.displayName || option.itemId}
                  {definition.defaultOptionId === option.itemId && <span className="ml-2 text-xs text-fluent-text-secondary">(default)</span>}
                </button>
              ))}
            </div>
          ) : <select
            className={inputClass}
            value={value.value}
            aria-label={label(definition, definition.id)}
            onChange={(event) => onChange({ ...instance, choiceSettingValue: { ...value, value: event.target.value, children: defaultOptionChildren(definition, event.target.value, getDefinition, depth) } })}
          >
            {!definition.options?.some((option) => option.itemId === value.value) && <option value={value.value}>Unknown option</option>}
            {definition.options?.map((option) => <option key={option.itemId} value={option.itemId}>{option.displayName || option.itemId}</option>)}
          </select>}
          <GroupChildren
            allowed={optionChildIds(definition, value.value)}
            required={requiredIds(definition.options?.find((option) => option.itemId === value.value)?.dependedOnBy)}
            items={value.children}
            depth={depth}
            optionsAsButtons={optionsAsButtons}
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
                {index >= 0 && (option.dependedOnBy?.length ?? 0) > 0 && (
                  <div className="ml-6 mt-2">
                    <GroupChildren allowed={optionChildIds(definition, option.itemId)} required={requiredIds(option.dependedOnBy)} items={values[index].children} depth={depth} optionsAsButtons={optionsAsButtons} onChange={(children) => onChange({ ...instance, choiceSettingCollectionValue: replaceAt(values, index, { ...values[index], children }) })} />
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
              <button type="button" className={removeButton} onClick={() => onChange({ ...instance, simpleSettingCollectionValue: values.filter((_, position) => position !== index) })} aria-label="Remove value" title="Remove value">{removeIcon}</button>
            </div>
          ))}
          <button type="button" className={smallButton} disabled={values.length >= max} onClick={() => onChange({ ...instance, simpleSettingCollectionValue: [...values, newSimpleValue(definition)] })}>Add value</button>
        </div>
      );
    }
    case INSTANCE.group:
      return <GroupChildren allowed={definition.childIds ?? []} required={requiredIds(definition.dependedOnBy)} items={instance.groupSettingValue.children} depth={depth} optionsAsButtons={optionsAsButtons} onChange={(children) => onChange({ ...instance, groupSettingValue: { ...instance.groupSettingValue, children } })} />;
    case INSTANCE.groupCollection: {
      const groups = instance.groupSettingCollectionValue;
      const max = Math.min(definition.maximumCount || LIMITS.collectionValues, LIMITS.collectionValues);
      const singleton = max === 1 && groups.length === 1;
      return (
        <div role="group" aria-label={`Entries for ${label(definition, definition.id)}`} className="space-y-3">
          {groups.length > 0 && <div className={singleton ? '' : 'divide-y divide-fluent-border overflow-hidden rounded-md border border-fluent-border'}>
            {groups.map((group, index) => (
              <div key={index} role="group" aria-label={`${label(definition, definition.id)} entry ${index + 1}`} className="min-w-0">
                {!singleton && <div className="flex min-h-9 items-center justify-between gap-3 bg-fluent-bg-alt px-3">
                  <span className="text-xs font-semibold text-fluent-text-secondary">Entry {index + 1}</span>
                  <button
                    type="button"
                    className={removeButton}
                    onClick={() => onChange({ ...instance, groupSettingCollectionValue: groups.filter((_, position) => position !== index) })}
                    aria-label={`Remove entry ${index + 1} from ${label(definition, definition.id)}`}
                    title={`Remove entry ${index + 1}`}
                  >
                    {removeIcon}
                  </button>
                </div>}
                <div className={singleton ? '' : 'p-3 sm:p-4'}>
                  <GroupChildren allowed={definition.childIds ?? []} required={requiredIds(definition.dependedOnBy)} items={group.children} depth={depth} optionsAsButtons={optionsAsButtons} onChange={(children) => onChange({ ...instance, groupSettingCollectionValue: replaceAt(groups, index, { ...group, children }) })} />
                </div>
              </div>
            ))}
          </div>}
          {singleton ? (
            <button type="button" className="text-xs text-fluent-text-secondary hover:text-fluent-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue" onClick={() => onChange({ ...instance, groupSettingCollectionValue: [] })}>Clear configuration</button>
          ) : (
            <button type="button" className={smallButton} disabled={groups.length >= max} onClick={() => onChange({ ...instance, groupSettingCollectionValue: [...groups, { children: defaultGroupChildren(definition, getDefinition, depth) }] })}>Add entry</button>
          )}
        </div>
      );
    }
  }
}

function ChildList({ items, depth, onChange, removable, optionsAsButtons }: { items: SettingInstance[]; depth: number; onChange: (items: SettingInstance[]) => void; removable?: (id: string) => boolean; optionsAsButtons: boolean }) {
  if (!items.length) return null;
  return (
    <div className="divide-y divide-fluent-border">
      {items.map((child, index) => (
        <div key={child.settingDefinitionId} className="py-4 first:pt-0 last:pb-0">
          <CommunitySettingEditor
            instance={child}
            depth={depth + 1}
            optionsAsButtons={optionsAsButtons}
            onChange={(next) => onChange(replaceAt(items, index, next))}
            onRemove={removable?.(child.settingDefinitionId) ? () => onChange(items.filter((_, position) => position !== index)) : undefined}
          />
        </div>
      ))}
    </div>
  );
}

/** Children of a group or of a chosen option: required ones stay, optional ones can be added and removed. */
function GroupChildren({ allowed, required, items, depth, onChange, optionsAsButtons }: { allowed: string[]; required: string[]; items: SettingInstance[]; depth: number; onChange: (items: SettingInstance[]) => void; optionsAsButtons: boolean }) {
  const present = new Set(items.map((item) => item.settingDefinitionId));
  const missing = allowed.filter((id) => !present.has(id) && getDefinition(id));
  return (
    <div className="space-y-3">
      <ChildList items={items} depth={depth} optionsAsButtons={optionsAsButtons} onChange={onChange} removable={(id) => !required.includes(id)} />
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
  if (valueDefinition?.isSecret) {
    return (
      <div className="flex w-full items-center gap-2">
        <input type="text" disabled className={inputClass} value="" placeholder="Not shared. Set it when you deploy the pack." aria-label={label(definition, definition.id)} />
        {String(value.value) !== '' && <button type="button" className={smallButton} onClick={() => onChange({ ...newSimpleValue(definition), value: '' } as never)}>Clear secret</button>}
      </div>
    );
  }
  if (isIntegerDefinition(definition)) {
    return <IntegerInput definition={definition} value={value} onChange={onChange} />;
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

function IntegerInput({ definition, value, onChange }: { definition: SettingDefinition; value: SimpleValue; onChange: (value: never) => void }) {
  const valueDefinition = definition.valueDefinition;
  const formatted = typeof value.value === 'number' && Number.isFinite(value.value) ? String(value.value) : '';
  const [draft, setDraft] = useState<string | null>(null);
  const hint = [valueDefinition?.minimumValue !== undefined && `min ${valueDefinition.minimumValue}`, valueDefinition?.maximumValue !== undefined && `max ${valueDefinition.maximumValue}`].filter(Boolean).join(', ');
  return (
    <div className="flex w-full items-center gap-2">
      <input
        type="text"
        inputMode="numeric"
        className={inputClass}
        value={draft ?? formatted}
        aria-label={label(definition, definition.id)}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          if (/^-?\d+$/.test(next.trim())) {
            const parsed = Number(next.trim());
            if (Number.isSafeInteger(parsed)) onChange({ ...newSimpleValue(definition), value: parsed } as never);
          }
        }}
        onBlur={() => setDraft(null)}
      />
      {hint && <span className="shrink-0 text-xs text-fluent-text-secondary">{hint}</span>}
    </div>
  );
}
