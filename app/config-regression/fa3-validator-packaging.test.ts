import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import manifest from '../package.json' with { type: 'json' };
import dockerTypescript from '../tsconfig.docker.json' with { type: 'json' };
import vercel from '../vercel.json' with { type: 'json' };
import { generateFa3Schemas } from '../scripts/generate-fa3-schemas.js';

const appRoot = join(import.meta.dirname, '..');
const validator = 'adapters/invoicing/fa3-validator.ts';
const embedded = 'adapters/invoicing/fa3-schemas.generated.ts';
const composition = 'apps/server/src/composition.ts';
const library = 'libxml2-wasm';
const read = (path: string): string => readFileSync(join(appRoot, path), 'utf8');
const imports = (source: string): string[] => ts.preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName);

const compiledSlice = (path: string, modules = new Map<string, string>()): Map<string, string> => {
  const output = path.replace(/\.ts$/u, '.js');
  if (modules.has(output)) return modules;
  const { outputText } = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, verbatimModuleSyntax: true },
    fileName: path,
  });
  modules.set(output, outputText);
  for (const specifier of imports(outputText)) {
    if (specifier === library || specifier === 'zod') continue;
    if (!specifier.endsWith('.js') || (!specifier.startsWith('.') && !specifier.startsWith('#core/'))) {
      throw new Error(`Unexpected FA(3) runtime import: ${specifier}`);
    }
    const sourcePath = specifier.replace(/\.js$/u, '.ts');
    const resolved = sourcePath.startsWith('#') ? sourcePath.slice(1) : relative(appRoot, resolve(appRoot, dirname(path), sourcePath));
    compiledSlice(resolved, modules);
  }
  return modules;
};

const copyLibraryModules = (target: string, source: string): void => {
  const visited = new Set<string>();
  const packageRoot = realpathSync(source);
  const copy = (path: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    const text = readFileSync(join(packageRoot, path), 'utf8');
    const destination = join(target, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, text);
    for (const specifier of imports(text)) {
      if (specifier.startsWith('node:')) continue;
      expect(specifier).toMatch(/^\.[./].*\.mjs$/u);
      copy(relative(packageRoot, resolve(packageRoot, dirname(path), specifier)));
    }
  };
  copy('package.json');
  copy('lib/index.mjs');
  expect(visited).toContain('lib/libxml2raw.mjs');
};

describe('FA(3) validator production packaging', () => {
  it('embeds every committed XSD byte-for-byte', () => {
    expect(read(embedded) === generateFa3Schemas()).toBe(true);
  });

  it('is reachable from each production entry and included in both server builds', () => {
    expect(manifest.dependencies[library]).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(manifest.devDependencies).not.toHaveProperty(library);
    expect(vercel.buildCommand).toBe('pnpm run vercel-build');
    expect(vercel.functions['api/index.ts']).not.toHaveProperty('excludeFiles');
    expect(imports(read('api/index.ts'))).toContain('../apps/server/src/entry.vercel.js');
    for (const entry of ['entry.vercel.ts', 'entry.node.ts']) {
      expect(imports(read(`apps/server/src/${entry}`))).toContain('./composition.js');
    }
    expect(imports(read(composition))).toContain('#adapters/invoicing/fa3-validator.js');
    expect(manifest.scripts['vercel-build']).toBe('tsx scripts/vercel-build.ts');
    expect(read('scripts/vercel-build.ts')).toContain("run('pnpm', ['run', 'build'])");
    expect(dockerTypescript.include).toEqual(expect.arrayContaining(['adapters', 'core', 'apps/server']));
    expect(dockerTypescript.compilerOptions.outDir).toBe('./dist/server');
    const docker = read('Dockerfile');
    expect(docker).toContain('pnpm exec tsc -p tsconfig.docker.json');
    expect(docker).toContain('pnpm install --frozen-lockfile --prod');
    expect(docker).toContain('COPY --from=prod-deps /build/node_modules ./node_modules');
    expect(docker).toContain('COPY --from=builder /build/dist/server/ ./');
  });

  it('validates in Node with only emitted app modules and traceable production JavaScript', () => {
    const files = compiledSlice(validator);
    expect(files.has(embedded.replace(/\.ts$/u, '.js'))).toBe(true);
    expect(imports(files.get(validator.replace(/\.ts$/u, '.js')) ?? '')).toContain(library);
    const runtime = mkdtempSync(join(tmpdir(), 'fa3-runtime-'));
    try {
      writeFileSync(join(runtime, 'package.json'), JSON.stringify({ type: 'module', imports: manifest.imports }));
      for (const [path, content] of files) {
        const destination = join(runtime, path);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, content);
      }
      const installed = join(appRoot, 'node_modules');
      copyLibraryModules(join(runtime, 'node_modules', library), join(installed, library));
      cpSync(realpathSync(join(installed, 'zod')), join(runtime, 'node_modules', 'zod'), { recursive: true });
      const output = execFileSync(process.execPath, [
        '--permission', `--allow-fs-read=${runtime}`, '--input-type=module', '--eval',
        "import { getFa3ValidatorHealth } from './adapters/invoicing/fa3-validator.js'; process.stdout.write(await getFa3ValidatorHealth());",
      ], { cwd: runtime, env: { PATH: '' }, encoding: 'utf8' });
      expect(output).toBe('ok');
    } finally {
      rmSync(runtime, { recursive: true, force: true });
    }
  });
});
