import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LINT_SHARDS = ['apps/web', 'core/server', 'core/domain', 'adapters', 'apps/server', 'scripts'] as const;
export const REMAINDER = '.';
export const PRINT_PLAN_FLAG = '--print-plan';

export interface LintProcess {
  label: string;
  args: string[];
}

export type ProcessEnd = { kind: 'exit'; code: number } | { kind: 'signal'; signal: string };

export interface LintArguments {
  printPlan: boolean;
  extraArgs: string[];
}

export const parseLintArguments = (argv: readonly string[]): LintArguments => {
  const passed = argv[0] === '--' ? argv.slice(1) : [...argv];
  return {
    printPlan: passed.includes(PRINT_PLAN_FLAG),
    extraArgs: passed.filter((arg) => arg !== PRINT_PLAN_FLAG),
  };
};

export const ignorePatternFor = (shard: string): string => `${shard}/`;

export const planLintProcesses = (
  shards: readonly string[],
  extraArgs: readonly string[],
): LintProcess[] => [
  ...shards.map((shard) => ({ label: shard, args: [shard, ...extraArgs] })),
  {
    label: `${REMAINDER} (remainder)`,
    args: [REMAINDER, ...shards.flatMap((shard) => ['--ignore-pattern', ignorePatternFor(shard)]), ...extraArgs],
  },
];

export const formatPlan = (plan: readonly LintProcess[]): string =>
  plan.map((entry, index) => `${String(index + 1)}. eslint ${entry.args.join(' ')}\n`).join('');

export const describeEnd = (end: ProcessEnd): string =>
  end.kind === 'exit' ? `exit ${String(end.code)}` : `ended by signal ${end.signal}`;

export const overallExitCode = (ends: readonly ProcessEnd[]): number => {
  for (const end of ends) {
    if (end.kind === 'signal') return 1;
    if (end.code !== 0) return end.code;
  }
  return 0;
};

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const eslintBin = join(appRoot, 'node_modules', '.bin', 'eslint');

export type RunProcess = (args: readonly string[]) => Promise<ProcessEnd>;
type WriteOutput = (text: string) => void;

interface StartProcessOptions {
  stdio?: 'inherit' | 'ignore';
}

export const startProcess = (
  executable: string,
  args: readonly string[],
  options: StartProcessOptions = {},
): Promise<ProcessEnd> =>
  new Promise((resolve) => {
    const child = spawn(executable, args, { cwd: appRoot, stdio: options.stdio ?? 'inherit' });
    child.once('error', (error) => {
      process.stderr.write(`lint-shards: ${error.message}\n`);
      resolve({ kind: 'exit', code: 1 });
    });
    child.once('close', (code, signal) => {
      resolve(signal === null ? { kind: 'exit', code: code ?? 1 } : { kind: 'signal', signal });
    });
  });

export const runLintShards = async (
  argv: readonly string[],
  run: RunProcess,
  write: WriteOutput,
): Promise<number> => {
  const { printPlan, extraArgs } = parseLintArguments(argv);
  const plan = planLintProcesses(LINT_SHARDS, extraArgs);
  if (printPlan) {
    write(formatPlan(plan));
    return 0;
  }
  const ends: ProcessEnd[] = [];
  for (const [index, entry] of plan.entries()) {
    const position = `[${String(index + 1)}/${String(plan.length)}] ${entry.label}`;
    write(`lint-shards: ${position}: eslint ${entry.args.join(' ')}\n`);
    const started = performance.now();
    const end = await run(entry.args);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    write(`lint-shards: ${position}: ${describeEnd(end)} after ${seconds} s\n`);
    ends.push(end);
  }
  return overallExitCode(ends);
};

const main = (argv: readonly string[]): Promise<number> =>
  runLintShards(
    argv,
    (args) => startProcess(eslintBin, args),
    (text) => {
      process.stdout.write(text);
    },
  );

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (cause: unknown) => {
      process.stderr.write(`lint-shards: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      process.exitCode = 1;
    },
  );
}
