import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
const checks = Object.fromEntries(Object.entries(scripts).flatMap(([name, command]) => {
  const match = /^tsx ((?:scripts\/[^ ]+-check\.tsx?|community-submit\/worker-check\.ts|mcp\/endpoint-policy-check\.ts))/.exec(command);
  return name.startsWith('check-') && match ? [[name, match[1]]] : [];
}));
const buildConfig = /^(next|postcss|tailwind)\.config\.|^(package(-lock)?\.json|tsconfig\.json)$/;

const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;

function dependencies(entry) {
  const found = new Set();
  function visit(file) {
    const absolute = resolve(root, file);
    const name = relative(root, absolute).split(sep).join('/');
    if (found.has(name)) return;
    found.add(name);
    const source = readFileSync(absolute, 'utf8');
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      if (imported.fileName.endsWith('.json')) continue;
      const target = ts.resolveModuleName(imported.fileName, absolute, options, ts.sys).resolvedModule;
      if (!target && (imported.fileName.startsWith('.') || imported.fileName.startsWith('@/'))) {
        throw new Error(`Cannot resolve ${imported.fileName} from ${name}`);
      }
      if (target && !target.isExternalLibraryImport && !target.resolvedFileName.endsWith('.json')) {
        visit(target.resolvedFileName);
      }
    }
  }
  visit(entry);
  return found;
}

export function selectChecks(files) {
  const all = files.some((file) =>
    file.startsWith('.github/workflows/') ||
    buildConfig.test(file) ||
    /^(data|public)\/.*\.json$/.test(file) ||
    (file.startsWith('scripts/') && !/-check\.(ts|tsx)$/.test(file) && !file.startsWith('scripts/check-selection'))
  );
  const selected = Object.entries(checks).filter(([name, entry]) => {
    if (all) return true;
    if (name === 'check-baseline-pack' && files.some((file) => file.startsWith('baseline-packs/') && file !== 'baseline-packs/README.md')) return true;
    if (name === 'check-community-packs' && files.some((file) => file.startsWith('community-packs/') && !file.endsWith('.md'))) return true;
    if (name === 'check-community-submit' && files.some((file) => file.startsWith('community-submit/'))) return true;
    // A new page is not imported by the coverage check, so select it on any page or MCP tool change.
    if (name === 'check-mcp-coverage' && files.some((file) => /^src\/app\/.*page\.tsx$/.test(file) || /^src\/pages\/(?!_)/.test(file) || file.startsWith('mcp/tools/'))) return true;
    const inputs = dependencies(entry);
    // The worker is loaded as text rather than imported by its self-check.
    if (name === 'check-search-worker') dependencies('src/lib/search.worker.ts').forEach((file) => inputs.add(file));
    return files.some((file) => inputs.has(file));
  }).map(([name]) => name);
  const benchmark = files.some((file) =>
    /^tests\/(performance|serve-export)\.mjs$/.test(file) ||
    /^src\/components\/(SettingsCatalogBrowser|SearchBar|SiteChrome|ChangelogViewer|ResultPages|BaselineBrowser|OIBBrowser|CommunityPackEditor)\.tsx$/.test(file)
  ) || selected.some((name) => ['check-browser-data', 'check-search-worker', 'check-search-performance'].includes(name));
  const site = benchmark || files.some((file) =>
    /^(src|public|data)\//.test(file) ||
    (file.startsWith('baseline-packs/') && file !== 'baseline-packs/README.md') ||
    (file.startsWith('community-packs/') && !file.endsWith('.md')) ||
    buildConfig.test(file) || file.startsWith('playwright.config.') ||
    (file.startsWith('scripts/') && !/-check\.(ts|tsx)$/.test(file) && !file.startsWith('scripts/check-selection')) ||
    file.startsWith('.github/workflows/') ||
    file.startsWith('tests/browser')
  );
  return {
    checks: selected,
    dataBuild: site || selected.some((name) => ['check-browser-data', 'check-search-worker', 'check-search-performance', 'check-windows-compatibility'].includes(name)),
    site,
    benchmark,
    mcp: files.some((file) => /^(mcp\/|src\/lib\/|\.github\/workflows\/publish-mcp\.yml)/.test(file)),
    selection: files.some((file) => /^(scripts\/check-selection|community-submit\/|community-packs\/|package(-lock)?\.json|tsconfig\.json|\.github\/workflows\/)/.test(file)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  if (!base) throw new Error('Provide the pull request base commit.');
  const files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const result = selectChecks(files);
  console.log(JSON.stringify({ files, ...result }, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `checks=${result.checks.join(' ')}\ndata_build=${result.dataBuild}\nsite=${result.site}\nbenchmark=${result.benchmark}\nmcp=${result.mcp}\nselection=${result.selection}\n`);
  }
}
