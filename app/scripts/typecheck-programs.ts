import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeEnd, overallExitCode, type ProcessEnd } from './lint-shards.js';

export const TYPECHECK_PROGRAMS = ['scripts', 'adapters', 'web', 'server', 'tooling', 'core'] as const;
const PROGRAMS_AT_ONCE = 2;
const HEAP_LIMIT_MB = 4096;

export const configFileFor = (program: string): string => `tsconfig.typecheck.${program}.json`;

interface ProgramResult {
  end: ProcessEnd;
  output: string;
}

export type CheckProgram = (program: string) => Promise<ProgramResult>;

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const compiler = join(appRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const compilerArguments = (program: string): string[] => [
  `--max-old-space-size=${String(HEAP_LIMIT_MB)}`,
  compiler,
  '--noEmit',
  '--diagnostics',
  ...(process.stdout.isTTY ? ['--pretty'] : []),
  '-p',
  configFileFor(program),
];

const checkWithCompiler: CheckProgram = (program) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, compilerArguments(program), {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const collect = (chunk: string): void => {
      output += chunk;
    };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    child.once('error', (error) => {
      resolve({ end: { kind: 'exit', code: 1 }, output: `${output}${error.message}\n` });
    });
    child.once('close', (code, signal) => {
      resolve({ end: signal === null ? { kind: 'exit', code: code ?? 1 } : { kind: 'signal', signal }, output });
    });
  });

export const runTypecheckPrograms = async (
  programs: readonly string[],
  check: CheckProgram,
  write: (text: string) => void,
): Promise<number> => {
  const waiting = [...programs];
  const ends: ProcessEnd[] = [];
  const checkUntilNoneWait = async (): Promise<void> => {
    for (let program = waiting.shift(); program !== undefined; program = waiting.shift()) {
      const { end, output } = await check(program);
      write(`typecheck: ${configFileFor(program)}: ${describeEnd(end)}\n${output}`);
      ends.push(end);
    }
  };
  await Promise.all(Array.from({ length: PROGRAMS_AT_ONCE }, checkUntilNoneWait));
  return overallExitCode(ends);
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  process.exitCode = await runTypecheckPrograms(TYPECHECK_PROGRAMS, checkWithCompiler, (text) => {
    process.stdout.write(text);
  });
}
