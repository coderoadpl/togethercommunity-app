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
  type LintProcess,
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
