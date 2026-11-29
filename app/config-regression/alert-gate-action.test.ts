import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const githubDir = join(import.meta.dirname, '..', '..', '.github');

const read = (...segments: string[]): string =>
  readFileSync(join(githubDir, ...segments), 'utf8');

const stepSchema = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const actionSchema = z.object({
  inputs: z.record(z.object({ required: z.boolean().optional(), default: z.string().optional() })),
  outputs: z.record(z.object({ value: z.string() })),
  runs: z.object({
    steps: z.array(stepSchema.extend({ run: z.string().optional(), env: z.record(z.string()).optional() })),
  }),
});

const workflowSchema = z.object({
  permissions: z.record(z.string()),
  jobs: z.record(z.object({ steps: z.array(stepSchema) })),
});

const action = actionSchema.parse(parse(read('actions', 'alert-gate', 'action.yml')));

const MONITORS = [
  { workflow: 'prod-health.yml', environment: 'production' },
  { workflow: 'prod-smoke.yml', environment: 'production' },
  { workflow: 'staging-smoke.yml', environment: 'staging' },
] as const;

const monitors = MONITORS.map(({ workflow, environment }) => {
  const parsed = workflowSchema.parse(parse(read('workflows', workflow)));
  const steps = Object.values(parsed.jobs).flatMap((job) => job.steps);
  return {
    workflow,
    environment,
    permissions: parsed.permissions,
    steps,
    gates: steps.filter((step) => step.uses === './.github/actions/alert-gate'),
    alerts: steps.filter((step) => step.uses === './.github/actions/alert-sms'),
  };
});

const ghStub = `#!/bin/bash
case "$2" in
  */runs"?"*) printf '%s\\n' success ;;
  */artifacts"?"*)
    case "$STATE_READ_CASE" in
      list-fails) exit 1 ;;
      list-empty) exit 0 ;;
      *) printf '%s\\n' 123 ;;
    esac ;;
  */artifacts/123/zip)
    if [ "$STATE_READ_CASE" = 'download-fails' ]; then exit 1; fi
    printf '%s\\n' zip ;;
  *) exit 2 ;;
esac
`;

const unzipStub = `#!/bin/bash
if [ "$STATE_READ_CASE" = 'unzip-fails' ]; then exit 9; fi
printf '%s\\n' '{}' > "$5/state.json"
if [ "$STATE_READ_CASE" = 'unzip-warns' ]; then exit 1; fi
`;

function readRecordedState(readCase: string) {
  const script = action.runs.steps.find((step) => step.id === 'previous')?.run;
  if (script === undefined) throw new Error('Alert gate read step is missing');
  const directory = mkdtempSync(join(tmpdir(), 'alert-gate-action-'));
  try {
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), ghStub, { mode: 0o755 });
    writeFileSync(join(bin, 'unzip'), unzipStub, { mode: 0o755 });
    const output = join(directory, 'github-output');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        REPOSITORY: 'owner/repo',
        MONITOR: 'prod-health.yml',
        ENVIRONMENT: 'production',
        BRANCH: '',
        RUNNER_TEMP: directory,
        GITHUB_OUTPUT: output,
        STATE_READ_CASE: readCase,
      },
    });
    if (result.error !== undefined) throw result.error;
    return {
      status: result.status,
      stderr: result.stderr,
      outputs: readFileSync(output, 'utf8'),
      extractedStateFiles: globSync('alert-gate-*/previous/state.json', { cwd: directory })
        .map((path) => join(directory, path)),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('alert-gate composite action', () => {
  it('decides from the previous completed run and the failing set, and records the next state', () => {
    const [previous, decide, record] = action.runs.steps.slice(1);

    expect(previous?.run).toContain('actions/workflows/$MONITOR/runs?$query');
    expect(previous?.run).toContain('status=completed&per_page=1');
    expect(previous?.run).toContain('actions/artifacts?name=$artifact');
    expect(decide?.run).toContain('app/scripts/alert-gate.ts');
    expect(record?.uses).toContain('actions/upload-artifact@');
    expect(record?.with?.['overwrite']).toBe(true);
    expect(Object.keys(action.outputs))
      .toEqual(['should_page', 'recovered', 'observe_only', 'pageable', 'reason']);
  });

  it.each([
    { readCase: 'list-fails', expected: 'unreadable', extracted: false },
    { readCase: 'list-empty', expected: 'absent', extracted: false },
    { readCase: 'download-fails', expected: 'unreadable', extracted: false },
    { readCase: 'unzip-fails', expected: 'downloaded', extracted: false },
    { readCase: 'unzip-warns', expected: 'downloaded', extracted: true },
    { readCase: 'all-succeed', expected: 'downloaded', extracted: true },
  ])('reports $expected when $readCase', ({ readCase, expected, extracted }) => {
    const result = readRecordedState(readCase);

    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toMatch(/^conclusion=success$/m);
    const outputs = result.outputs.split('\n');
    expect(outputs).toContain(`state_read=${expected}`);
    expect(result.extractedStateFiles).toHaveLength(extracted ? 1 : 0);
    if (extracted) expect(outputs).toContain(`state_file=${result.extractedStateFiles[0]}`);
  });

  it('passes the state read outcome to the decision and uploads only a written state', () => {
    const [, decide, record] = action.runs.steps.slice(1);

    expect(decide?.env?.['ALERT_GATE_STATE_READ']).toBe('${{ steps.previous.outputs.state_read }}');
    expect(record?.if).toBe("steps.decide.outputs.state_written == 'true'");
  });

  it('keys its recorded state by monitor and environment', () => {
    const previous = action.runs.steps[1];

    expect(previous?.run).toContain('artifact="alert-gate-${MONITOR%.yml}-$ENVIRONMENT"');
    for (const input of ['monitor', 'environment', 'github-token']) {
      expect(action.inputs[input]?.required).toBe(true);
    }
  });

  it.each(monitors)('routes every page of $workflow through the gate', (monitor) => {
    expect(monitor.gates).toHaveLength(1);
    expect(monitor.gates[0]?.with).toMatchObject({
      monitor: monitor.workflow,
      environment: monitor.environment,
      'github-token': '${{ github.token }}',
    });
    expect(monitor.permissions['actions']).toBe('read');

    for (const alert of monitor.alerts) {
      expect(alert.if ?? '')
        .toMatch(/steps\.alert\.outputs\.(should_page|recovered) == 'true'|inputs\.test_sms/);
    }
  });

  it.each(monitors)('lets $workflow announce its own recovery', (monitor) => {
    const recovery = monitor.alerts
      .filter((alert) => (alert.if ?? '').includes("steps.alert.outputs.recovered == 'true'"));

    expect(recovery).toHaveLength(1);
    expect(String(recovery[0]?.with?.['message'])).toContain('RECOVERED');
  });
});
