import type { BaselineSetting } from '@/lib/baseline-types';

export default function PolicySettingTree({ settings }: { settings: BaselineSetting[] }) {
  return (
    <ul className="divide-y divide-fluent-border">
      {settings.map((setting, index) => (
        <li key={`${setting.settingDefinitionId}-${index}`} className="py-2">
          <div className="grid gap-1 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] sm:gap-4">
            <span className="min-w-0 text-sm text-fluent-text break-words">{setting.displayName}</span>
            {setting.value !== undefined && <span className="min-w-0 text-sm font-semibold text-fluent-text break-words">{setting.value || '(empty)'}</span>}
          </div>
          {setting.children?.length ? <div className="mt-1 border-l-2 border-fluent-blue pl-3"><PolicySettingTree settings={setting.children} /></div> : null}
        </li>
      ))}
    </ul>
  );
}
