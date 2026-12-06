import { csvCell } from './oib-export-shared';
import { STYLE, escapeHtml, formatDefinitionId } from './oib-html-export';
import { settingDisplayName, settingValueText, type CombinedPolicyGroup, type CombinePolicy, type SettingDisplayInfo } from './policy-pack-combine';

type OutputPolicy = Pick<CombinedPolicyGroup, 'sources'> & { policy: CombinePolicy };
type ReportRow = { parent: string; name: string; id: string; value: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function policyRows(policy: CombinePolicy, definitions: Record<string, SettingDisplayInfo>): ReportRow[] {
  const rows: ReportRow[] = [];
  function visit(instance: unknown, parents: string[]) {
    if (!isRecord(instance) || typeof instance.settingDefinitionId !== 'string') {
      throw new Error(`Invalid setting in ${policy.name}.`);
    }
    const id = instance.settingDefinitionId;
    const name = settingDisplayName(id, definitions);
    const type = String(instance['@odata.type'] ?? '');
    rows.push({ parent: parents.join(' › '), name, id, value: settingValueText(instance, definitions) });
    const next = [...parents, name];
    const children = (value: unknown, path: string[]) => {
      if (!isRecord(value) || !Array.isArray(value.children)) throw new Error(`Invalid children for ${id} in ${policy.name}.`);
      value.children.forEach((child) => visit(child, path));
    };
    if (type.endsWith('ChoiceSettingInstance')) {
      children(instance.choiceSettingValue, next);
    } else if (type.endsWith('ChoiceSettingCollectionInstance')) {
      if (!Array.isArray(instance.choiceSettingCollectionValue)) throw new Error(`Invalid choices for ${id} in ${policy.name}.`);
      instance.choiceSettingCollectionValue.forEach((choice) => {
        const label = settingValueText({ '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance', settingDefinitionId: id, choiceSettingValue: choice }, definitions);
        children(choice, [...next, label]);
      });
    } else if (type.endsWith('GroupSettingInstance')) {
      children(instance.groupSettingValue, next);
    } else if (type.endsWith('GroupSettingCollectionInstance')) {
      if (!Array.isArray(instance.groupSettingCollectionValue)) throw new Error(`Invalid groups for ${id} in ${policy.name}.`);
      instance.groupSettingCollectionValue.forEach((group, index) => {
        if (!isRecord(group) || !Array.isArray(group.children)) throw new Error(`Invalid group for ${id} in ${policy.name}.`);
        const key = group.children.find((child) => isRecord(child) && typeof child.settingDefinitionId === 'string' && /_(key|name)$/.test(child.settingDefinitionId));
        const label = key ? settingValueText(key, definitions) : `Entry ${index + 1}`;
        children(group, [...next, label]);
      });
    } else if (!type.endsWith('SimpleSettingInstance') && !type.endsWith('SimpleSettingCollectionInstance')) {
      throw new Error(`Unsupported setting type ${type || '(missing)'} in ${policy.name}.`);
    }
  }
  for (const setting of policy.settings) visit(setting.settingInstance, []);
  return rows;
}

function sourcesOf(policy: OutputPolicy): string {
  return [...new Set(policy.sources.map((source) => `${source.baseline} (${source.version})`))].join(' · ');
}

function safeCsvCell(value: string): string {
  return csvCell(/^[\t\r]/.test(value) || /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value);
}

export function generateCombinedPackCsv(policies: OutputPolicy[], definitions: Record<string, SettingDisplayInfo>, warnings: string[]): string {
  const rows = [['Output policy', 'Source packs', 'Description', 'Parent', 'Setting', 'Definition ID', 'Value', 'Source exceptions']];
  for (const policy of policies) {
    for (const row of policyRows(policy.policy, definitions)) {
      rows.push([policy.policy.name, sourcesOf(policy), String(policy.policy.description ?? ''), row.parent, row.name, row.id, row.value, warnings.join('\n')]);
    }
  }
  return '\uFEFF' + rows.map((row) => row.map(safeCsvCell).join(',')).join('\r\n');
}

export function generateCombinedPackHtml(policies: OutputPolicy[], definitions: Record<string, SettingDisplayInfo>, warnings: string[], generatedAt = new Date()): string {
  const sections = policies.map((policy) => ({ policy, rows: policyRows(policy.policy, definitions) }));
  const timestamp = `${generatedAt.toLocaleDateString()} ${generatedAt.toLocaleTimeString()}`;
  const toc = sections.map(({ policy }, index) => `<a href="#policy-${index + 1}" class="anchor-style">${escapeHtml(policy.policy.name)}</a><br />`).join('');
  const body = sections.map(({ policy, rows }, index) => `
<div class="policy-block">
<h2 id="policy-${index + 1}" class="header-level2">${escapeHtml(policy.policy.name)}</h2>
<div>Grouped from: ${escapeHtml(sourcesOf(policy))}</div>
<div style="white-space:pre-wrap">${escapeHtml(String(policy.policy.description ?? ''))}</div>
<table class="table-settings">
<colgroup><col style="width:auto" /><col style="width:40%" /></colgroup>
<tr><th>Setting</th><th>Value</th></tr>
${rows.map((row) => `<tr><td>${row.parent ? `<span class="meta">${escapeHtml(row.parent)} › </span>` : ''}${escapeHtml(row.name)}<br /><span class="meta mono">${formatDefinitionId(row.id)}</span></td><td style="white-space:pre-wrap">${escapeHtml(row.value)}</td></tr>`).join('')}
</table>
</div>`).join('');
  return `<!DOCTYPE html>
<HTML><HEAD><meta charset="utf-8" /><title>Combined Intune policy pack</title>${STYLE}</HEAD>
<BODY><H1 class="header-level1">Combined Intune policy pack</H1>
<div>Generated: ${escapeHtml(timestamp)}</div>
<div class="summary"><strong>${sections.length} policies</strong> <strong>${sections.reduce((count, section) => count + section.rows.length, 0)} setting entries</strong></div>
${warnings.length ? `<h2 class="header-level2">Source exceptions</h2><ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}
<h2 class="header-level2">Table of Contents</h2>${toc}
${body}</BODY></HTML>`;
}
