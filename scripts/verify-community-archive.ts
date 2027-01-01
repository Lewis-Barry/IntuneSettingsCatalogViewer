import { unzipSync } from 'fflate';

export function verifyCommunityArchive(
  manifest: { id: string; version: string; policies: { file: string }[] },
  files: Record<string, Uint8Array>,
  archive: Uint8Array,
) {
  const label = `Failed to verify ${manifest.id} ${manifest.version}`;
  const expected = new Set(['manifest.md']);
  for (const { file } of manifest.policies) {
    if (expected.has(file)) throw new Error(`${label}: duplicate manifest entry ${file}`);
    expected.add(file);
  }

  let entry: string | undefined;
  let extracted;
  try {
    // Check names during extraction because unzipSync collapses duplicate entries.
    extracted = unzipSync(archive, {
      filter: ({ name }) => {
        entry = name;
        if (!expected.delete(name)) throw new Error('Unexpected or duplicate file');
        return true;
      },
    });
  } catch (cause) {
    throw new Error(`${label}${entry ? `: ${entry}` : ''}: ${cause}`, { cause });
  }
  if (expected.size) throw new Error(`${label}: missing ${[...expected].join(', ')}`);
  for (const [name, bytes] of Object.entries(extracted)) {
    if (!files[name] || Buffer.compare(files[name], bytes) !== 0) throw new Error(`${label}: contents differ for ${name}`);
  }
}
