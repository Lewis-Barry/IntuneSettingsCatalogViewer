/**
 * Capture the Graph templates needed to build granular baseline packs.
 *
 * Usage: npx tsx scripts/capture-baseline-pack-sources.ts <output.json>
 * Requires the same Azure credentials as fetch-baselines.ts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fetchAllPages, getAccessToken } from './graph';

type Raw = Record<string, unknown>;
type FetchPages = (url: string) => Promise<Raw[]>;

export async function collectPackSources(fetchPages: FetchPages): Promise<{
  templates: Array<{ template: Raw; settingTemplates: Raw[] }>;
}> {
  const all = await fetchPages('/deviceManagement/configurationPolicyTemplates?$top=100');
  const selected = all.filter((template) => {
    const family = template.templateFamily;
    return typeof family === 'string' &&
      (family.toLowerCase() === 'baseline' || family.toLowerCase().startsWith('endpointsecurity'));
  });
  if (!selected.some((t) => String(t.templateFamily).toLowerCase() === 'baseline')) {
    throw new Error('Graph returned no baseline templates.');
  }
  if (!selected.some((t) => String(t.templateFamily).toLowerCase().startsWith('endpointsecurity'))) {
    throw new Error('Graph returned no Endpoint Security templates.');
  }

  const templates: Array<{ template: Raw; settingTemplates: Raw[] }> = [];
  for (const template of selected) {
    const id = template.id;
    if (typeof id !== 'string' || !/^[a-z0-9_-]+$/i.test(id)) {
      throw new Error('Graph returned a template with an invalid ID.');
    }
    const expand = String(template.templateFamily).toLowerCase().startsWith('endpointsecurity')
      ? '$expand=settingDefinitions&' : '';
    const settingTemplates = await fetchPages(
      `/deviceManagement/configurationPolicyTemplates('${id}')/settingTemplates?${expand}$top=50`
    );
    if (typeof template.settingTemplateCount === 'number' &&
        settingTemplates.length < template.settingTemplateCount) {
      throw new Error(`Graph returned ${settingTemplates.length} of ${template.settingTemplateCount} settings for template ${id}.`);
    }
    templates.push({ template, settingTemplates });
  }
  return { templates };
}

async function main() {
  const output = process.argv[2];
  if (!output || process.argv.length !== 3) {
    throw new Error('Provide exactly one output JSON path.');
  }
  await getAccessToken();
  const result = await collectPackSources((url) => fetchAllPages<Raw>(url));
  const destination = path.resolve(output);
  const tempDir = fs.mkdtempSync(path.join(path.dirname(destination), '.baseline-pack-sources-'));
  try {
    const tempFile = path.join(tempDir, 'sources.json');
    fs.writeFileSync(tempFile, JSON.stringify(result));
    fs.renameSync(tempFile, destination);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  console.log(`Captured ${result.templates.length} templates to ${destination}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Fatal error:', error);
    process.exitCode = 1;
  });
}
