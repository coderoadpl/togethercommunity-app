import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  LINT_SHARDS,
  PRINT_PLAN_FLAG,
  REMAINDER,
  formatPlan,
  ignorePatternFor,
  overallExitCode,
  parseLintArguments,
  planLintProcesses,
  runLintShards,
  startProcess,
  type LintProcess,
  type ProcessEnd,
  type RunProcess,
} from './lint-shards.js';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const remainderOf = (plan: readonly LintProcess[]): LintProcess => {
  const last = plan.at(-1);
  if (last === undefined) throw new Error('empty plan');
  return last;
};

const ignoredBy = (entry: LintProcess): string[] =>
  entry.args.flatMap((arg, index) => (entry.args[index - 1] === '--ignore-pattern' ? [arg] : []));

describe('lint shard plan', () => {
  const plan = planLintProcesses(LINT_SHARDS, []);

  it('runs one process per listed directory, in list order, then the remainder', () => {
    expect(plan).toHaveLength(LINT_SHARDS.length + 1);
    expect(plan.slice(0, -1).map((entry) => entry.args)).toEqual(LINT_SHARDS.map((shard) => [shard]));
    expect(remainderOf(plan).args[0]).toBe(REMAINDER);
  });

  it('makes the remainder ignore exactly the listed directories', () => {
    const remainder = remainderOf(plan);
    expect(ignoredBy(remainder)).toEqual(LINT_SHARDS.map(ignorePatternFor));
    expect(remainder.args).toHaveLength(1 + 2 * LINT_SHARDS.length);
  });

  it('lists no directory inside another listed directory', () => {
    for (const outer of LINT_SHARDS) {
      for (const inner of LINT_SHARDS) {
        if (inner !== outer) expect(inner.startsWith(`${outer}/`), `${inner} inside ${outer}`).toBe(false);
      }
    }
    expect(new Set(LINT_SHARDS).size).toBe(LINT_SHARDS.length);
  });

  it('lists only directories that exist in the application', () => {
    for (const shard of LINT_SHARDS) {
      expect(statSync(join(appRoot, shard), { throwIfNoEntry: false })?.isDirectory(), shard).toBe(true);
    }
  });

  it('passes extra arguments to every process', () => {
    const extra = ['--fix', '--max-warnings', '0'];
    for (const entry of planLintProcesses(LINT_SHARDS, extra)) {
      expect(entry.args.slice(-extra.length)).toEqual(extra);
    }
  });

  it('is the same on every call', () => {
    expect(planLintProcesses(LINT_SHARDS, ['--fix'])).toEqual(planLintProcesses(LINT_SHARDS, ['--fix']));
    expect(formatPlan(plan)).toBe(formatPlan(planLintProcesses(LINT_SHARDS, [])));
  });
});

describe('lint shard arguments', () => {
  it('drops the leading separator and keeps the rest for eslint', () => {
    expect(parseLintArguments(['--', '--fix'])).toEqual({ printPlan: false, extraArgs: ['--fix'] });
    expect(parseLintArguments(['--max-warnings', '0'])).toEqual({ printPlan: false, extraArgs: ['--max-warnings', '0'] });
  });

  it('takes the plan flag for itself and never hands it to eslint', () => {
    const parsed = parseLintArguments(['--', PRINT_PLAN_FLAG, '--fix']);
    expect(parsed).toEqual({ printPlan: true, extraArgs: ['--fix'] });
    expect(formatPlan(planLintProcesses(LINT_SHARDS, parsed.extraArgs))).not.toContain(PRINT_PLAN_FLAG);
  });

  it('prints one numbered eslint line per process', () => {
    const lines = formatPlan(planLintProcesses(['apps/web', 'scripts'], [])).trimEnd().split('\n');
    expect(lines).toEqual([
      '1. eslint apps/web',
      '2. eslint scripts',
      '3. eslint . --ignore-pattern apps/web/ --ignore-pattern scripts/',
    ]);
  });
});

describe('lint shard exit status', () => {
  it('is zero only when every process exits zero', () => {
    expect(overallExitCode([{ kind: 'exit', code: 0 }, { kind: 'exit', code: 0 }])).toBe(0);
    expect(overallExitCode([])).toBe(0);
  });

  it('is the first non-zero exit code', () => {
    expect(overallExitCode([{ kind: 'exit', code: 0 }, { kind: 'exit', code: 2 }, { kind: 'exit', code: 1 }])).toBe(2);
  });

  it('is one when a process ends by a signal first', () => {
    expect(overallExitCode([{ kind: 'signal', signal: 'SIGKILL' }, { kind: 'exit', code: 2 }])).toBe(1);
  });
});

const fakeRun = (endFor: (call: number) => ProcessEnd) => {
  const calls: string[][] = [];
  const run: RunProcess = (args) => {
    calls.push([...args]);
    return Promise.resolve(endFor(calls.length - 1));
  };
  return { calls, run };
};

const collectOutput = () => {
  let text = '';
  return {
    write: (chunk: string) => {
      text += chunk;
    },
    text: () => text,
  };
};

describe('lint shard runner', () => {
  const plan = planLintProcesses(LINT_SHARDS, []);

  it('runs every process of the plan in order after the first one fails', async () => {
    const { calls, run } = fakeRun((call) => ({ kind: 'exit', code: call === 0 ? 1 : 0 }));
    const output = collectOutput();

    await expect(runLintShards([], run, output.write)).resolves.toBe(1);
    expect(calls).toEqual(plan.map((entry) => entry.args));
  });

  it('runs every later process after one ends by a signal', async () => {
    const middle = 3;
    const { calls, run } = fakeRun((call) =>
      call === middle ? { kind: 'signal', signal: 'SIGKILL' } : { kind: 'exit', code: 0 },
    );

    await expect(runLintShards([], run, collectOutput().write)).resolves.toBe(1);
    expect(calls).toEqual(plan.map((entry) => entry.args));
  });

  it('keeps the first failure as the result when a signal ends a later process', async () => {
    const { calls, run } = fakeRun((call) => {
      if (call === 1) return { kind: 'exit', code: 2 };
      if (call === 3) return { kind: 'signal', signal: 'SIGTERM' };
      return { kind: 'exit', code: 0 };
    });

    await expect(runLintShards([], run, collectOutput().write)).resolves.toBe(2);
    expect(calls).toHaveLength(plan.length);
  });

  it('passes extra arguments after the separator to every process', async () => {
    const { calls, run } = fakeRun(() => ({ kind: 'exit', code: 0 }));

    await expect(runLintShards(['--', '--max-warnings', '0'], run, collectOutput().write)).resolves.toBe(0);
    expect(calls).toEqual(planLintProcesses(LINT_SHARDS, ['--max-warnings', '0']).map((entry) => entry.args));
  });

  it('prints the plan and starts nothing with the plan flag', async () => {
    const { calls, run } = fakeRun(() => ({ kind: 'exit', code: 0 }));
    const output = collectOutput();

    await expect(runLintShards(['--', PRINT_PLAN_FLAG], run, output.write)).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(output.text()).toBe(formatPlan(plan));
  });

  it('names position, shard and outcome before and after each process', async () => {
    const { run } = fakeRun((call) =>
      call === 1 ? { kind: 'signal', signal: 'SIGTERM' } : { kind: 'exit', code: call === 0 ? 1 : 0 },
    );
    const output = collectOutput();

    await runLintShards([], run, output.write);
    const lines = output.text().trimEnd().split('\n');
    expect(lines).toHaveLength(2 * plan.length);
    for (const [index, entry] of plan.entries()) {
      const position = `lint-shards: [${String(index + 1)}/${String(plan.length)}] ${entry.label}: `;
      const outcome = index === 0 ? 'exit 1' : index === 1 ? 'ended by signal SIGTERM' : 'exit 0';
      expect(lines[2 * index]).toBe(`${position}eslint ${entry.args.join(' ')}`);
      expect(lines[2 * index + 1]?.startsWith(`${position}${outcome} after `), lines[2 * index + 1]).toBe(true);
      expect(lines[2 * index + 1]?.endsWith(' s'), lines[2 * index + 1]).toBe(true);
    }
  });
});

describe('lint shard process', () => {
  it('ends with exit code 1 when the executable does not exist', async () => {
    await expect(startProcess(`${process.execPath}-missing`, [], { stdio: 'ignore' })).resolves.toEqual({
      kind: 'exit',
      code: 1,
    });
  }, 5_000);

  it('ends with the exit code of the child', async () => {
    await expect(startProcess(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' })).resolves.toEqual({
      kind: 'exit',
      code: 3,
    });
  }, 10_000);

  it('ends with the signal that ended the child', async () => {
    await expect(
      startProcess(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"], { stdio: 'ignore' }),
    ).resolves.toEqual({ kind: 'signal', signal: 'SIGTERM' });
  }, 10_000);
});
