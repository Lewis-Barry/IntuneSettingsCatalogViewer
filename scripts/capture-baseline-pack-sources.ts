/**
 * Capture the Graph templates needed to build granular baseline packs.
 *
 * Usage: npx tsx scripts/capture-baseline-pack-sources.ts <output.json> [--build-baselines]
 * Requires the same Azure credentials as fetch-baselines.ts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildFromRaw } from './fetch-baselines';
import { fetchAllPages, getAccessToken } from './graph';

type Raw = Record<string, unknown>;
type FetchPages = (url: string) => Promise<Raw[]>;
type Source = { template: Raw; settingTemplates: Raw[] };

export async function collectPackSources(fetchPages: FetchPages): Promise<{ templates: Source[] }> {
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

  const templates: Source[] = [];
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

export function buildCapturedBaselines(sources: Source[], root?: string) {
  const baselines = sources.filter(({ template }) => String(template.templateFamily).toLowerCase() === 'baseline');
  const items = new Map(baselines.map(({ template, settingTemplates }) => [template.id, settingTemplates]));
  return buildFromRaw(baselines.map(({ template }) => template), ({ id }) => items.get(id)!, root);
}

async function main() {
  const [output, flag] = process.argv.slice(2);
  if (!output || output.startsWith('--') || process.argv.length > 4 ||
      (flag !== undefined && flag !== '--build-baselines')) {
    throw new Error('Provide an output JSON path and optionally --build-baselines.');
  }
  await getAccessToken();
  const result = await collectPackSources((url) => fetchAllPages<Raw>(url));
  if (flag) await buildCapturedBaselines(result.templates);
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
