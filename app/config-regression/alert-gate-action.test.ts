import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
  jobs: z.record(z.object({ permissions: z.record(z.string()).optional(), steps: z.array(stepSchema) })),
});

const action = actionSchema.parse(parse(read('actions', 'alert-gate', 'action.yml')));

const MONITORS = [
  { workflow: 'prod-health.yml', environment: 'production' },
  { workflow: 'prod-smoke.yml', environment: 'production' },
  { workflow: 'staging-smoke.yml', environment: 'staging' },
  { workflow: 'main-watchdog.yml', environment: 'production' },
] as const;

const monitors = MONITORS.map(({ workflow, environment }) => {
  const parsed = workflowSchema.parse(parse(read('workflows', workflow)));
  const steps = Object.values(parsed.jobs).flatMap((job) => job.steps);
  const gateJobs = Object.values(parsed.jobs)
    .filter((job) => job.steps.some((step) => step.uses === './.github/actions/alert-gate'));
  return {
    workflow,
    environment,
    gateJobPermissions: gateJobs.map((job) => job.permissions ?? parsed.permissions),
    steps,
    gates: steps.filter((step) => step.uses === './.github/actions/alert-gate'),
    alerts: steps.filter((step) => step.uses === './.github/actions/alert-sms'),
  };
});

const archiveBytes = 'zip\n';
const recordedArtifact = {
  id: 123,
  expired: false,
  digest: `sha256:${createHash('sha256').update(archiveBytes).digest('hex')}`,
};
const mismatchedDigest = `sha256:${'0'.repeat(64)}`;

type ArtifactFixture = { id: number; expired: boolean; digest?: string; workflow_run?: { id: number } };

type StateReadCase = {
  readCase: string;
  expected: 'absent' | 'downloaded' | 'unreadable';
  extracted: boolean;
  artifacts?: readonly ArtifactFixture[];
  downloadId?: number;
  listFails?: boolean;
  downloadFails?: boolean;
  checksumFails?: boolean;
  unzipExit?: number;
  stateRunHistory?: boolean;
  stateConclusion?: string;
};

const ghStub = `#!/bin/bash
case "$2" in
  */runs"?"*)
    if [ "$STATE_RUN_HISTORY" = 'true' ]; then exit 3; fi
    printf '%s\\n' success ;;
  */runs/77) printf '%s\\n' "$STATE_CONCLUSION" ;;
  */artifacts"?"*)
    if [ "$LIST_FAILS" = 'true' ]; then exit 1; fi
    if [ "$3" != '--jq' ]; then exit 2; fi
    printf '%s\\n' "$ARTIFACT_LIST" | jq -r "$4" ;;
  */artifacts/*/zip)
    artifact_path="\${2%/zip}"
    printf '%s\\n' "\${artifact_path##*/}" >> "$DOWNLOAD_CALLS"
    if [ "$DOWNLOAD_FAILS" = 'true' ]; then exit 1; fi
    printf '%s' "$ARCHIVE_BYTES" ;;
  *) exit 2 ;;
esac
`;

const unzipStub = `#!/bin/bash
printf '%s\\n' unzip >> "$UNZIP_CALLS"
printf '%s\\n' '{}' > "$5/state.json"
exit "$UNZIP_EXIT"
`;

function readRecordedState({
  artifacts = [recordedArtifact], listFails = false, downloadFails = false,
  checksumFails = false, unzipExit = 0, stateRunHistory = false, stateConclusion = 'failure',
}: StateReadCase) {
  const script = action.runs.steps.find((step) => step.id === 'previous')?.run;
  if (script === undefined) throw new Error('Alert gate read step is missing');
  const directory = mkdtempSync(join(tmpdir(), 'alert-gate-action-'));
  try {
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), ghStub, { mode: 0o755 });
    writeFileSync(join(bin, 'unzip'), unzipStub, { mode: 0o755 });
    if (checksumFails) writeFileSync(join(bin, 'sha256sum'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
    const output = join(directory, 'github-output');
    const downloadCalls = join(directory, 'download-calls');
    const unzipCalls = join(directory, 'unzip-calls');
    writeFileSync(downloadCalls, '');
    writeFileSync(unzipCalls, '');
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
        STATE_RUN_HISTORY: String(stateRunHistory),
        STATE_CONCLUSION: stateConclusion,
        RUNNER_TEMP: directory,
        GITHUB_OUTPUT: output,
        ARCHIVE_BYTES: archiveBytes,
        ARTIFACT_LIST: JSON.stringify({ artifacts }),
        DOWNLOAD_CALLS: downloadCalls,
        DOWNLOAD_FAILS: String(downloadFails),
        LIST_FAILS: String(listFails),
        UNZIP_CALLS: unzipCalls,
        UNZIP_EXIT: String(unzipExit),
      },
    });
    if (result.error !== undefined) throw result.error;
    return {
      status: result.status,
      stderr: result.stderr,
      outputs: readFileSync(output, 'utf8'),
      downloadCalls: readFileSync(downloadCalls, 'utf8'),
      unzipCalls: readFileSync(unzipCalls, 'utf8'),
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
    expect(previous?.run).toContain('actions/artifacts?name=$artifact&per_page=100');
    expect(previous?.run).not.toContain('--paginate');
    expect(previous?.run).toContain('actions/artifacts?name=$artifact');
    expect(decide?.run).toContain('app/scripts/alert-gate.ts');
    expect(record?.uses).toContain('actions/upload-artifact@');
    expect(record?.with?.['overwrite']).toBe(true);
    expect(Object.keys(action.outputs))
      .toEqual(['should_page', 'recovered', 'observe_only', 'pageable', 'reason']);
  });

  it.each<StateReadCase>([
    { readCase: 'list-fails', expected: 'unreadable', extracted: false, listFails: true },
    { readCase: 'list-empty', expected: 'absent', extracted: false, artifacts: [] },
    { readCase: 'list-expired', expected: 'absent', extracted: false, artifacts: [{ id: 456, expired: true }] },
    {
      readCase: 'list-starts-with-an-expired-artifact', expected: 'downloaded', extracted: true,
      artifacts: [{ id: 456, expired: true }, recordedArtifact, { id: 12, expired: false }], downloadId: 123,
    },
    { readCase: 'download-fails', expected: 'unreadable', extracted: false, downloadId: 123, downloadFails: true },
    {
      readCase: 'digest-mismatch', expected: 'unreadable', extracted: false, downloadId: 123,
      artifacts: [{ ...recordedArtifact, digest: mismatchedDigest }],
    },
    {
      readCase: 'digest-mismatch-in-uppercase', expected: 'unreadable', extracted: false, downloadId: 123,
      artifacts: [{ ...recordedArtifact, digest: `sha256:${'A'.repeat(64)}` }],
    },
    {
      readCase: 'digest-matches-in-uppercase', expected: 'downloaded', extracted: true, downloadId: 123,
      artifacts: [{ ...recordedArtifact, digest: recordedArtifact.digest.toUpperCase() }],
    },
    { readCase: 'checksum-fails', expected: 'unreadable', extracted: false, downloadId: 123, checksumFails: true },
    {
      readCase: 'digest-malformed', expected: 'downloaded', extracted: true, downloadId: 123,
      artifacts: [{ ...recordedArtifact, digest: ` ${mismatchedDigest}` }], checksumFails: true,
    },
    {
      readCase: 'unzip-warns', expected: 'downloaded', extracted: true, downloadId: 123, unzipExit: 1,
      artifacts: [{ id: 123, expired: false }], checksumFails: true,
    },
    { readCase: 'all-succeed', expected: 'downloaded', extracted: true, downloadId: 123 },
    ...[2, 3, 9, 51, 81, 82].map((unzipExit) => ({
      readCase: `unzip-reports-a-bad-archive-${unzipExit}`, expected: 'downloaded' as const,
      extracted: false, downloadId: 123, unzipExit,
    })),
    ...[50, 127].map((unzipExit) => ({
      readCase: `unzip-cannot-complete-${unzipExit}`, expected: 'unreadable' as const,
      extracted: false, downloadId: 123, unzipExit,
    })),
  ])('reports $expected when $readCase', (scenario) => {
    const { expected, extracted, downloadId, unzipExit } = scenario;
    const result = readRecordedState(scenario);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.outputs).toMatch(/^conclusion=success$/m);
    const outputs = result.outputs.split('\n');
    expect(outputs.filter((line) => line.startsWith('state_read='))).toEqual([`state_read=${expected}`]);
    expect(result.downloadCalls).toBe(downloadId === undefined ? '' : `${downloadId}\n`);
    expect(result.unzipCalls).toBe(expected === 'downloaded' || unzipExit !== undefined ? 'unzip\n' : '');
    expect(result.extractedStateFiles).toHaveLength(extracted ? 1 : 0);
    if (extracted) expect(outputs).toContain(`state_file=${result.extractedStateFiles[0]}`);
  });

  it('keeps the previous measuring failure visible across successful no-op ticks', () => {
    const result = readRecordedState({
      readCase: 'state-run', expected: 'downloaded', extracted: true,
      stateRunHistory: true,
      artifacts: [{ ...recordedArtifact, workflow_run: { id: 77 } }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toMatch(/^conclusion=failure$/m);
    expect(result.outputs).toMatch(/^state_read=downloaded$/m);
    expect(action.inputs['state-run-history']?.default).toBe('false');
  });

  it.each([
    { artifacts: [{ ...recordedArtifact }], stateConclusion: 'failure' },
    { artifacts: [{ ...recordedArtifact, workflow_run: { id: 77 } }], stateConclusion: '' },
  ])('holds alert state when measuring-run history is unavailable: %j', (scenario) => {
    const result = readRecordedState({
      readCase: 'missing-state-run', expected: 'unreadable', extracted: true,
      stateRunHistory: true, ...scenario,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toMatch(/^state_read=unreadable$/m);
    expect(result.outputs).toMatch(/^conclusion=$/m);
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
    expect(monitor.gateJobPermissions.map((permissions) => permissions['actions'])).toEqual(['read']);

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
