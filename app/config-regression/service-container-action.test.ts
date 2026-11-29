import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { loadManifest } from '../scripts/dispatch-ci.js';

const githubDir = join(import.meta.dirname, '..', '..', '.github');
const read = (...segments: string[]): string => readFileSync(join(githubDir, ...segments), 'utf8');

const stepSchema = z.object({
  name: z.string().optional(),
  if: z.union([z.string(), z.boolean()]).optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string()).optional(),
  with: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const workflowSchema = z.object({
  jobs: z.record(z.object({
    services: z.unknown().optional(),
    env: z.record(z.string()).optional(),
    steps: z.array(stepSchema),
  }).passthrough()),
});

const actionSchema = z.object({
  inputs: z.record(z.object({ required: z.boolean().optional(), default: z.string().optional() })),
  runs: z.object({
    using: z.literal('composite'),
    steps: z.array(stepSchema.extend({
      id: z.string().optional(),
      shell: z.string().optional(),
      'continue-on-error': z.boolean().optional(),
    }).strict()),
  }),
});

const manifest = loadManifest();
const ci = workflowSchema.parse(parse(read('workflows', manifest.workflow)));
const action = actionSchema.parse(parse(read('actions', 'service-container', 'action.yml')));
const actionPath = './.github/actions/service-container';

const SERVICE_JOBS = [
  { job: 'check', service: 'postgres', port: '5432:5432', url: ['DATABASE_URL', 'localhost:5432'] },
  { job: 'smoke', service: 'postgres', port: '5432:5432', url: ['DATABASE_URL', 'localhost:5432'] },
  { job: 'e2e', service: 'postgres', port: '5432:5432', url: ['E2E_DATABASE_URL', 'localhost:5432'] },
  { job: 'telemetry-mongodb', service: 'mongodb', port: '27017:27017', url: ['MONGODB_TEST_URL', '127.0.0.1:27017'] },
] as const;

const jobOf = (id: string) => {
  const found = ci.jobs[id];
  if (found === undefined) throw new Error(`${manifest.workflow} has no job "${id}"`);
  return found;
};

const usesPnpmScript = (run: string | undefined): boolean =>
  run !== undefined && /\bpnpm (run|exec)\b/.test(run);

describe('service containers in ci.yml', () => {
  it('declares no job-level services, so no job can die before its first step on a registry error', () => {
    const withServices = Object.entries(ci.jobs).filter(([, entry]) => entry.services !== undefined).map(([id]) => id);

    expect(withServices).toEqual([]);
  });

  it('starts a service container only in the jobs that need a database', () => {
    const starters = Object.entries(ci.jobs)
      .filter(([, entry]) => entry.steps.some((step) => step.uses === actionPath && step.with?.['mode'] !== 'warm'))
      .map(([id]) => id);

    expect(starters.sort()).toEqual(SERVICE_JOBS.map((entry) => entry.job).sort());
  });

  it.each(SERVICE_JOBS)('starts $service in $job through the action before any step that uses it', ({ job, service, port, url }) => {
    const { steps, env } = jobOf(job);
    const index = steps.findIndex((step) => step.uses === actionPath);
    const start = steps[index];
    const nodeSetup = steps.findIndex((step) => step.uses?.startsWith('actions/setup-node@') === true);
    const firstScript = steps.findIndex((step) => usesPnpmScript(step.run));

    expect(steps.filter((step) => step.uses === actionPath)).toHaveLength(1);
    expect(start?.name).toBe(`${manifest.serviceContainerStepPrefix}: ${service}`);
    expect(start?.if).toBeUndefined();
    expect(start?.with?.['name']).toBe(service);
    expect(start?.with?.['port']).toBe(port);
    expect(nodeSetup).toBeGreaterThanOrEqual(0);
    expect(index).toBeGreaterThan(nodeSetup);
    expect(firstScript).toBeGreaterThan(index);

    const [variable, address] = url;
    const declared = env?.[variable] ?? steps.find((step) => step.env?.[variable] !== undefined)?.env?.[variable];
    expect(declared).toContain(address);
  });

  it('keeps the postgres credentials the jobs connect with', () => {
    for (const { job } of SERVICE_JOBS.filter((entry) => entry.service === 'postgres')) {
      const start = jobOf(job).steps.find((step) => step.uses === actionPath);

      expect(String(start?.with?.['container-env']).trim().split('\n')).toEqual([
        'POSTGRES_USER=together',
        'POSTGRES_PASSWORD=together',
        'POSTGRES_DB=together',
      ]);
      expect(start?.with?.['health-cmd']).toBe('pg_isready -U together');
    }
  });
});

describe('service-container composite action', () => {
  const cachePath = '${{ runner.temp }}/service-container/${{ inputs.name }}';
  const serviceSteps = action.runs.steps.slice(0, 5);
  const [modeStep, store, restore, start, save] = serviceSteps;
  const lookupOnly = "${{ steps.mode.outputs.mode == 'warm' }}";
  const serviceCondition = "${{ steps.mode.outputs.service == 'true' }}";
  const jobOverride = '${{ inputs.job-images-job }}';
  const mode = '${{ inputs.mode }}';

  it('validates the mode in Node before checking Docker or restoring an archive', () => {
    expect(modeStep).toEqual({
      id: 'mode', shell: 'bash', run: 'node "$GITHUB_WORKSPACE/app/scripts/service-container.ts" action-mode',
      env: {
        SERVICE_CONTAINER_MODE: mode,
        SERVICE_CONTAINER_NAME: '${{ inputs.name }}',
        SERVICE_CONTAINER_IMAGE: '${{ inputs.image }}',
        SERVICE_CONTAINER_JOB_IMAGES_JOB: jobOverride,
      },
    });
    expect(store?.if).toBe("${{ steps.mode.outputs.mode != '' }}");
  });

  it.each([
    { mode: '', name: 'postgres', image: '', target: '', status: 0, outputs: 'mode=start\nservice=true\n' },
    { mode: 'start', name: '', image: '', target: 'check', status: 0, outputs: 'mode=start\nservice=true\n' },
    { mode: 'warm', name: 'postgres', image: '', target: '', status: 0, outputs: 'mode=warm\nservice=true\n' },
    { mode: 'warm', name: '', image: '', target: 'check', status: 0, outputs: 'mode=warm\nservice=false\n' },
    { mode: 'Warm', name: '', image: 'postgres', target: 'check', status: 1, outputs: '' },
    { mode: 'Warm', name: '', image: '', target: 'check', status: 0, outputs: '' },
  ])('routes mode $mode with service $name/$image and target $target', ({ mode, name, image, target, status, outputs }) => {
    if (modeStep?.run === undefined) throw new Error('Missing mode step');
    const directory = mkdtempSync(join(tmpdir(), 'service-container-mode-'));
    try {
      const output = join(directory, 'output');
      writeFileSync(output, '');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', modeStep.run], {
        encoding: 'utf8',
        timeout: 5_000,
        env: {
          ...process.env,
          GITHUB_WORKSPACE: join(githubDir, '..'),
          GITHUB_OUTPUT: output,
          SERVICE_CONTAINER_MODE: mode,
          SERVICE_CONTAINER_NAME: name,
          SERVICE_CONTAINER_IMAGE: image,
          SERVICE_CONTAINER_JOB_IMAGES_JOB: target,
        },
      });
      if (result.error !== undefined) throw result.error;
      expect(result.status).toBe(status);
      expect(readFileSync(output, 'utf8')).toBe(outputs);
      if (status === 1) expect(result.stdout).toMatch(/^::error title=service-container::.*SERVICE_CONTAINER_MODE/);
      else expect(result.stdout).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('detects the storage driver before restore, starts the service, then saves only on a cache miss', () => {
    const cache = {
      path: cachePath,
      key: expect.stringMatching(/^service-image-v[1-9]\d*-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ steps\.store\.outputs\.driver \}\}-\$\{\{ inputs\.image \}\}$/),
    };
    const restorePin = /^actions\/cache\/restore@([0-9a-f]{40})$/.exec(restore?.uses ?? '')?.[1];

    expect(serviceSteps).toHaveLength(5);
    expect(store).toMatchObject({ id: 'store', shell: 'bash' });
    expect(restorePin).toBe('55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
    expect(restore).toEqual({
      id: 'restore', if: serviceCondition, uses: `actions/cache/restore@${restorePin ?? ''}`, 'continue-on-error': true,
      with: { ...cache, 'lookup-only': lookupOnly },
    });
    expect(start?.run).toBeDefined();
    expect(save).toEqual({
      if: `\${{ steps.${restore?.id ?? ''}.outputs.cache-hit != 'true' && steps.${start?.id ?? ''}.outputs.saved == 'true' }}`,
      uses: `actions/cache/save@${restorePin ?? ''}`,
      'continue-on-error': true,
      with: cache,
    });
    expect(save?.with?.['key']).toBe(restore?.with?.['key']);
  });

  it('adds a best-effort job-image plan, restore, load and save after the service steps', () => {
    const path = '${{ runner.temp }}/service-container-job-images';
    const key = "job-images-v2-${{ runner.os }}-${{ runner.arch }}-${{ steps.store.outputs.driver }}-${{ inputs.job-images-job || github.job }}-${{ steps.job-images.outputs.key }}";
    const count = "steps.job-images.outputs.count != '0' && steps.job-images.outputs.count != ''";
    const condition = `\${{ ${count} }}`;
    const pin = '55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
    const [plan, jobRestore, load, jobSave] = action.runs.steps.slice(serviceSteps.length);

    expect(action.runs.steps).toHaveLength(9);
    expect(plan).toEqual({
      id: 'job-images',
      shell: 'bash',
      env: { SERVICE_CONTAINER_JOB_IMAGES_JOB: jobOverride, SERVICE_CONTAINER_MODE: mode },
      run: 'if ! timeout --signal=KILL 20 node "$GITHUB_WORKSPACE/app/scripts/service-container.ts" job-images-plan; then\n'
        + "  printf '%s\\n' '::warning title=Job image cache::Planning failed; the job will pull its images itself.' || true\n"
        + `  printf 'count=0\\n' >> "$GITHUB_OUTPUT" || true\nfi\n`,
    });
    expect(jobRestore).toEqual({
      id: 'job-images-restore',
      if: condition,
      uses: `actions/cache/restore@${pin}`,
      'continue-on-error': true,
      with: { path, key, 'lookup-only': lookupOnly },
    });
    expect(load).toEqual({
      id: 'job-images-load',
      if: condition,
      shell: 'bash',
      env: {
        SERVICE_CONTAINER_JOB_IMAGES_DIR: path,
        SERVICE_CONTAINER_JOB_IMAGES_HIT: '${{ steps.job-images-restore.outputs.cache-hit }}',
        SERVICE_CONTAINER_JOB_IMAGES_JOB: jobOverride,
        SERVICE_CONTAINER_MODE: mode,
      },
      run: 'timeout --signal=KILL 120 node "$GITHUB_WORKSPACE/app/scripts/service-container.ts" job-images-load || '
        + "printf '%s\\n' '::warning title=Job image cache::Loading failed; the job will pull its images itself.' || true\n",
    });
    expect(jobSave).toEqual({
      if: `\${{ ${count} && steps.job-images-restore.outputs.cache-hit != 'true' && steps.job-images-load.outputs.saved == 'true' }}`,
      uses: `actions/cache/save@${pin}`,
      'continue-on-error': true,
      with: { path, key },
    });
    expect(jobSave?.with?.['key']).toBe(jobRestore?.with?.['key']);
    expect(action.runs.steps.filter((step) => step['continue-on-error'] !== undefined)).toEqual([restore, save, jobRestore, jobSave]);
  });

  it.each([
    { id: 'job-images', warning: 'Planning failed', output: 'count=0\n' },
    { id: 'job-images-load', warning: 'Loading failed', output: '' },
  ])('keeps the $id shell step successful after a timeout', ({ id, warning, output }) => {
    const script = action.runs.steps.find((step) => step.id === id)?.run;
    if (script === undefined) throw new Error(`Missing shell script for ${id}`);
    const directory = mkdtempSync(join(tmpdir(), 'job-images-step-'));
    try {
      const outputFile = join(directory, 'output');
      writeFileSync(outputFile, '');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `timeout() { return 137; }\n${script}`], {
        encoding: 'utf8',
        timeout: 5_000,
        env: { ...process.env, GITHUB_WORKSPACE: directory, GITHUB_OUTPUT: outputFile },
      });
      if (result.error !== undefined) throw result.error;

      expect(result.status).toBe(0);
      expect(result.stdout).toBe(`::warning title=Job image cache::${warning}; the job will pull its images itself.\n`);
      expect(readFileSync(outputFile, 'utf8')).toBe(output);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['succeeds', 'printf "overlay2\\n"', 'overlay2'],
    ['fails', 'printf "partial\\n"; exit 1', ''],
    ['times out', 'printf "partial\\n"; exec sleep 10', ''],
    ['prints more than one line', 'printf "overlay2\\nextra line\\n"', ''],
    ['prints a value with a space', 'printf "over lay\\n"', ''],
  ])('writes the storage driver output and exits successfully when docker info %s', (_case, body, driver) => {
    if (store?.run === undefined) throw new Error('Missing storage driver step');
    const directory = mkdtempSync(join(tmpdir(), 'service-container-driver-'));
    try {
      const output = join(directory, 'output');
      const args = join(directory, 'args');
      writeFileSync(output, 'existing=value\n');
      writeFileSync(join(directory, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$@" > "$DOCKER_ARGS"\n${body}\n`, { mode: 0o755 });

      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', store.run], {
        encoding: 'utf8',
        timeout: 2_000,
        env: {
          PATH: `${directory}:${process.env['PATH'] ?? ''}`,
          DOCKER_ARGS: args,
          GITHUB_OUTPUT: output,
          SERVICE_CONTAINER_DRIVER_TIMEOUT: '0.2',
        },
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(readFileSync(args, 'utf8')).toBe('info\n--format\n{{.Driver}}\n');
      expect(readFileSync(output, 'utf8')).toBe(`existing=value\ndriver=${driver}\n`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('continues on cache restore and save errors, but not on service start errors', () => {
    expect(restore?.['continue-on-error']).toBe(true);
    expect(save?.['continue-on-error']).toBe(true);
    expect(start?.['continue-on-error']).toBeUndefined();
  });

  it('does not set a segment timeout on the cache restore', () => {
    expect(restore?.env?.['SEGMENT_DOWNLOAD_TIMEOUT_MINS']).toBeUndefined();
  });

  it('passes the restore hit to the script through the environment', () => {
    expect(start?.env?.['SERVICE_CONTAINER_CACHE_HIT']).toBe(`\${{ steps.${restore?.id ?? ''}.outputs.cache-hit }}`);
  });

  it('passes every input to the script through the environment, never through shell text', () => {
    expect(serviceSteps.filter((entry) => entry.run !== undefined)).toEqual([modeStep, store, start]);
    expect(modeStep?.run).not.toContain('${{');
    expect(store?.run).not.toContain('${{');
    expect(start?.uses).toBeUndefined();
    expect(start).toEqual({
      id: 'start',
      if: serviceCondition,
      shell: 'bash',
      run: 'node "$GITHUB_WORKSPACE/app/scripts/service-container.ts"',
      env: {
        SERVICE_CONTAINER_CACHE_DIR: cachePath,
        SERVICE_CONTAINER_CACHE_HIT: `\${{ steps.${restore?.id ?? ''}.outputs.cache-hit }}`,
        SERVICE_CONTAINER_NAME: '${{ inputs.name }}',
        SERVICE_CONTAINER_IMAGE: '${{ inputs.image }}',
        SERVICE_CONTAINER_PORT: '${{ inputs.port }}',
        SERVICE_CONTAINER_MODE: mode,
        SERVICE_CONTAINER_ENV: '${{ inputs.container-env }}',
        SERVICE_CONTAINER_HEALTH_CMD: '${{ inputs.health-cmd }}',
        SERVICE_CONTAINER_HEALTH_INTERVAL: '${{ inputs.health-interval }}',
        SERVICE_CONTAINER_HEALTH_TIMEOUT: '${{ inputs.health-timeout }}',
        SERVICE_CONTAINER_HEALTH_RETRIES: '${{ inputs.health-retries }}',
      },
    });
    expect(start?.run).not.toContain('${{');
    expect(Object.values(start?.env ?? {}).sort()).toEqual([
      ...Object.keys(action.inputs).filter((input) => input !== 'job-images-job').map((input) => `\${{ inputs.${input} }}`), cachePath,
      `\${{ steps.${restore?.id ?? ''}.outputs.cache-hit }}`,
    ].sort());
  });

  it('defaults to starting the service and selecting job images for the calling job', () => {
    expect(action.inputs['mode']).toEqual({ required: false, default: 'start' });
    expect(action.inputs['job-images-job']).toEqual({ required: false, default: '' });
  });

  it('allows omitting service inputs for job-image-only warm-up or start settings for a service warm-up', () => {
    for (const input of ['name', 'image', 'port', 'health-cmd', 'container-env']) {
      expect(action.inputs[input]).toEqual({ required: false, default: '' });
    }
    for (const input of ['health-interval', 'health-timeout', 'health-retries']) {
      expect(action.inputs[input]?.required).toBe(false);
    }
  });
});
