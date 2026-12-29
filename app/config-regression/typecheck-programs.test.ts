import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import packageJson from '../package.json' with { type: 'json' };
import {
  TYPECHECK_PROGRAMS,
  configFileFor,
  runTypecheckPrograms,
  type CheckProgram,
} from '../scripts/typecheck-programs.js';

const appRoot = join(import.meta.dirname, '..');

const parseConfig = (file: string): { files: string[]; options: ts.CompilerOptions } => {
  const parsed = ts.getParsedCommandLineOfConfigFile(join(appRoot, file), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  if (parsed === undefined) throw new Error(`cannot read ${file}`);
  expect(parsed.errors).toEqual([]);
  return {
    files: parsed.fileNames.map((path) => relative(appRoot, path)),
    options: { ...parsed.options, configFilePath: undefined },
  };
};

const programs = TYPECHECK_PROGRAMS.map((program) => ({
  file: configFileFor(program),
  ...parseConfig(configFileFor(program)),
}));
const checkedFiles = new Set(programs.flatMap(({ files }) => files));
const inNoProgram = (paths: readonly string[]): string[] => paths.filter((path) => !checkedFiles.has(path));

const typescriptFiles = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.mts', '*.cts'],
  { cwd: appRoot, encoding: 'utf8' },
)
  .split('\0')
  .filter((path) => path !== '' && existsSync(join(appRoot, path)));

describe('typecheck programs', () => {
  it('check every TypeScript source and test file of the application', () => {
    expect(typescriptFiles).toContain('config-regression/typecheck-programs.test.ts');
    expect(inNoProgram(typescriptFiles)).toEqual([]);
  });

  it('check every file that tsconfig.json lists', () => {
    expect(inNoProgram(parseConfig('tsconfig.json').files)).toEqual([]);
  });

  it('report a file outside every listed directory', () => {
    expect(inNoProgram(['core/index-probe.ts', 'unlisted/probe.ts'])).toContain('unlisted/probe.ts');
  });

  it('take every compiler option from tsconfig.json', () => {
    const { options } = parseConfig('tsconfig.json');
    for (const program of programs) expect(program.options, program.file).toEqual(options);
  });

  it('are exactly the tsconfig.typecheck files on disk', () => {
    const onDisk = readdirSync(appRoot).filter((name) => /^tsconfig\.typecheck\..+\.json$/.test(name));
    expect(programs.map(({ file }) => file).sort()).toEqual(onDisk.sort());
  });

  it('run behind the typecheck script', () => {
    expect(packageJson.scripts.typecheck).toBe('tsx scripts/typecheck-programs.ts');
    expect(readFileSync(join(appRoot, '../.github/workflows/ci.yml'), 'utf8')).toContain('run: pnpm run typecheck\n');
  });
});

describe('typecheck runner', () => {
  const runWithFailing = async (failing: string | undefined): Promise<{ code: number; checked: string[] }> => {
    const checked: string[] = [];
    const check: CheckProgram = (program) => {
      checked.push(program);
      return Promise.resolve({ end: { kind: 'exit', code: program === failing ? 2 : 0 }, output: '' });
    };
    const code = await runTypecheckPrograms(TYPECHECK_PROGRAMS, check, () => undefined);
    return { code, checked };
  };

  it('succeeds when every program succeeds', async () => {
    expect(await runWithFailing(undefined)).toEqual({ code: 0, checked: [...TYPECHECK_PROGRAMS] });
  });

  it.each(TYPECHECK_PROGRAMS)('fails when only %s fails and still checks the others', async (failing) => {
    expect(await runWithFailing(failing)).toEqual({ code: 2, checked: [...TYPECHECK_PROGRAMS] });
  });

  it('fails when a compiler process is killed', async () => {
    const killed: CheckProgram = () => Promise.resolve({ end: { kind: 'signal', signal: 'SIGABRT' }, output: '' });
    expect(await runTypecheckPrograms(['core'], killed, () => undefined)).toBe(1);
  });
});
