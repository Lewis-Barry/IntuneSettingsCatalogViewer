/** Persist public Endpoint Security template metadata captured by capture-baseline-pack-sources. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';

const sourceSchema = z.object({
  templates: z.array(z.object({
    template: z.object({
      id: z.string().min(1), displayName: z.string().min(1), displayVersion: z.string().nullable(),
      templateFamily: z.string(), platforms: z.string(), technologies: z.string(),
      lifecycleState: z.string(), allowUnmanagedSettings: z.boolean(),
    }),
    settingTemplates: z.array(z.object({
      settingInstanceTemplate: z.looseObject({ settingDefinitionId: z.string().min(1) }),
      settingDefinitions: z.array(z.object({
        id: z.string().min(1), options: z.array(z.object({ itemId: z.string() })).nullish(),
      })),
    })),
  })),
});

export function endpointSnapshot(source: unknown) {
  const captured = z.object({ templates: z.array(z.looseObject({
    template: z.looseObject({ templateFamily: z.string() }),
  })) }).parse(source);
  const parsed = sourceSchema.parse({
    templates: captured.templates.filter(({ template }) => template.templateFamily.startsWith('endpointSecurity')),
  });
  const templates = parsed.templates
    .filter(({ template }) => template.templateFamily.startsWith('endpointSecurity') && template.lifecycleState === 'active')
    .sort((a, b) => a.template.id.localeCompare(b.template.id));
  if (!templates.length || !templates.some(({ settingTemplates }) => settingTemplates.length)) {
    throw new Error('No active Endpoint Security settings in the captured templates.');
  }
  return { templates };
}

if (require.main === module) {
  const source = process.argv[2];
  if (!source || process.argv.length !== 3) throw new Error('Provide exactly one captured source JSON path.');
  const snapshot = endpointSnapshot(JSON.parse(fs.readFileSync(source, 'utf8')));
  const destination = path.resolve(__dirname, '../data/endpoint-security-templates.json');
  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), '.endpoint-templates-'));
  try {
    const file = path.join(temporary, 'snapshot.json');
    fs.writeFileSync(file, JSON.stringify(snapshot) + '\n');
    fs.renameSync(file, destination);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`Captured ${snapshot.templates.length} Endpoint Security templates.`);
}
