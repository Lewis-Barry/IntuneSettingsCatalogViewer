import assert from 'node:assert/strict';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createWufbPolicyGraph, matchingWindowsUpdateTemplates, WINDOWS_UPDATE_TEMPLATES, type WindowsUpdateFamily } from '../../src/lib/windows-update-catalog.ts';
import { WUFB_POLICY_TYPE } from '../../src/lib/windows-update-policy.ts';
import { capped, limitArg, moreNote, oneLine, readOnly, reply } from '../format.ts';

export function searchWindowsUpdateSettings(args: {
  query?: string;
  family?: WindowsUpdateFamily;
  resourceType?: string;
  limit?: number;
}) {
  const templates = matchingWindowsUpdateTemplates(args.query ?? '', args.family)
    .filter((template) => !args.resourceType || template.resourceType === args.resourceType);
  const rows = templates.flatMap((template) => template.fields.map((field) => ({ template, field })));
  return { ...capped(rows, args.limit), total: rows.length };
}

export function register(server: McpServer): void {
  server.registerTool('windows_update_settings', {
    title: 'Search Windows Update policy settings',
    description: 'Search the reference schema for Intune WUfB profiles, Autopatch Graph policies/rings, and Hotpatch. Use create_wufb_policy to generate a native Windows Update for Business configuration. Settings Catalog client settings are searchable with search_settings. This tool does not read or change tenant policy data; Autopatch APIs are beta.',
    inputSchema: {
      query: z.string().trim().optional().describe('Search a property, policy type, value, or description'),
      family: z.enum(['WUfB', 'Autopatch', 'Hotpatch']).optional().describe('Limit results to a policy family'),
      resourceType: z.string().optional().describe('Exact Graph @odata.type'),
      limit: limitArg,
    },
    annotations: readOnly,
  }, async (args) => {
    const { shown, more, total } = searchWindowsUpdateSettings(args);
    if (!total) return reply('No Windows Update policy fields match those filters.');
    const grouped = new Map<string, typeof shown>();
    for (const row of shown) grouped.set(row.template.resourceType, [...(grouped.get(row.template.resourceType) ?? []), row]);
    const markdown = [...grouped.values()].map((items) => {
      const { template } = items[0];
      return [
        `## ${template.name} · ${[template.family, ...(template.alsoIn ?? [])].join(' · ')}`,
        `Graph type: \`${template.resourceType}\` · [Microsoft documentation](${template.docsUrl})`,
        oneLine(template.description, 400),
        ...items.flatMap(({ field }) => [
          `- **${field.name}** (\`${field.type}\`) — ${oneLine(field.description, 400)}${field.options?.length ? ` · Values: ${field.options.join(', ')}` : ''}${field.minimum !== undefined || field.maximum !== undefined ? ` · Range: ${field.minimum ?? '—'}–${field.maximum ?? '—'}` : ''}${field.maxItems !== undefined ? ` · Maximum entries: ${field.maxItems}` : ''}${field.expectedItems !== undefined ? ` · Expected in Microsoft UI: ${field.expectedItems}` : ''}${field.itemOdataType ? ` · Item type: \`${field.itemOdataType}\`` : ''}${field.docsUrl ? ` · [Field docs](${field.docsUrl})` : ''}${field.readOnly ? ' · Read only' : ''}${field.deploymentOnly ? ' · Set at deployment; omitted from shared packs' : ''}`,
          ...(field.children ?? []).map((child) =>
            `  - **${child.label ?? child.name}** (\`${child.name}\`; \`${child.type}\`) — ${oneLine(child.description, 400)}${child.options?.length ? ` · Values: ${child.options.join(', ')}` : ''}${child.minimum !== undefined || child.maximum !== undefined ? ` · Range: ${child.minimum ?? '—'}–${child.maximum ?? '—'}` : ''}`),
        ]),
      ].join('\n');
    }).join('\n\n');
    return reply(`${total} Windows Update policy fields match:\n\n${markdown}${moreNote(more)}`);
  });

  server.registerTool('create_wufb_policy', {
    title: 'Create a Windows Update for Business policy JSON',
    description: 'Generate an unassigned native Intune Windows Update for Business configuration policy body (`windowsUpdateForBusinessConfiguration`) for import through IntuneManagement or Microsoft Graph. Use windows_update_settings to inspect fields and allowed values first. This generates JSON only; it does not assign or deploy the policy.',
    inputSchema: {
      displayName: z.string().trim().min(1).max(120).describe('Policy name shown in Intune'),
      description: z.string().max(1000).optional().default(''),
      settings: z.record(z.string(), z.unknown()).optional().default({}).describe('Optional configurable client settings keyed by their Microsoft Graph property names'),
    },
    annotations: readOnly,
  }, async (args) => {
    try {
      const policy = createWufbPolicyGraph(args.displayName, args.description, args.settings);
      return { content: [
        { type: 'text' as const, text: `Native Intune WUfB configuration (${WUFB_POLICY_TYPE}). JSON only; review and assign it in Intune.` },
        { type: 'text' as const, text: JSON.stringify(policy, null, 2) },
      ] };
    } catch (error) {
      return reply(`Could not create the WUfB policy: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

export async function selfCheck(): Promise<void> {
  assert.ok(WINDOWS_UPDATE_TEMPLATES.some((template) =>
    template.resourceType === '#microsoft.graph.windowsUpdates.qualityUpdateRing' &&
    template.fields.some((field) => field.name === 'isHotpatchEnabled')));
  const hits = searchWindowsUpdateSettings({ query: 'hotpatch', limit: 100 });
  assert.ok(hits.shown.some(({ field }) => field.name === 'hotpatchEnabled'));
  assert.ok(hits.shown.some(({ field }) => field.name === 'isHotpatchEnabled'));
  assert.ok(searchWindowsUpdateSettings({ query: 'hotpatch', family: 'Autopatch', limit: 100 })
    .shown.some(({ field }) => field.name === 'isHotpatchEnabled'));
  assert.ok(searchWindowsUpdateSettings({ query: 'hotpatch', family: 'Hotpatch', limit: 100 })
    .shown.some(({ field }) => field.name === 'isHotpatchEnabled'));
  const approvalSettings = WINDOWS_UPDATE_TEMPLATES
    .find((template) => template.resourceType === '#microsoft.graph.windowsQualityUpdatePolicy')
    ?.fields.find((field) => field.name === 'approvalSettings');
  assert.deepEqual(approvalSettings?.children?.map((field) => field.name), [
    'windowsQualityUpdateCadence',
    'windowsQualityUpdateCategory',
    'approvalMethodType',
    'deferredDeploymentInDay',
  ]);
  assert.equal(approvalSettings?.maxItems, 6);
  assert.equal(approvalSettings?.expectedItems, 4);
  assert.ok(approvalSettings?.children?.find((field) => field.name === 'windowsQualityUpdateCategory')
    ?.options?.includes('quickMachineRecovery'));
  assert.match(
    approvalSettings?.children?.find((field) => field.name === 'deferredDeploymentInDay')?.description ?? '',
    /not applicable to manual approval/,
  );
  const policy = createWufbPolicyGraph('WUfB Ring 1', '', {
    qualityUpdatesDeferralPeriodInDays: 0,
    driversExcluded: false,
    installationSchedule: { scheduledInstallDay: 'everyday', scheduledInstallTime: '03:00:00.0000000' },
  });
  assert.equal(policy['@odata.type'], WUFB_POLICY_TYPE);
  assert.equal(policy.qualityUpdatesDeferralPeriodInDays, 0);
  assert.equal((policy.installationSchedule as Record<string, unknown>)['@odata.type'], 'microsoft.graph.windowsUpdateScheduledInstall');
  assert.equal(createWufbPolicyGraph('Broad ring', '', { featureUpdatesDeferralPeriodInDays: 365 }).featureUpdatesDeferralPeriodInDays, 365);
  assert.throws(() => createWufbPolicyGraph('Bad policy', '', { featureUpdatesDeferralPeriodInDays: 366 }), /supported integer/);
  assert.throws(() => createWufbPolicyGraph('Bad policy', '', { audience: 'group' }), /not a configurable/);
  assert.throws(() => createWufbPolicyGraph('Bad policy', '', { qualityUpdatesDeferralPeriodInDays: 31 }), /supported integer/);
}
