import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import {
  backoffDelayMs as dockerPullBackoff,
  isTransientPullFailure as dockerPullTransient,
  pullImages,
} from './docker-pull.js';
import {
  backoffDelayMs,
  failureAnnotation,
  HEALTH_POLL_MS,
  HEALTH_WAIT_MS,
  isTransientPullFailure,
  MAX_PULL_ATTEMPTS,
  parseContainerState,
  parseServiceSpec,
  runArguments,
  startServiceContainer,
  type CommandResult,
  type ServiceDeps,
} from './service-container.js';

const pinnedDigest = 'sha256:33f923b05f64ca54ac4401c01126a6b92afe839a0aa0a52bc5aeb5cc958e5f20';
const amd64ImageId = 'sha256:88a36c64c1003dad93f56daa12d1f8916ec66d1fa3e5fb1fb0ae7cb77efd56d1';
const arm64ImageId = 'sha256:eb9fe6b5815523ffa3e3d8aee9db3532bd564b857634fcfa36979d76bed6ae10';
const imageId = process.arch === 'x64' ? amd64ImageId : process.arch === 'arm64' ? arm64ImageId : pinnedDigest;
const platformDigest = process.arch === 'x64' ? 'sha256:da8cf245a60506e50a0a8cbb0f39c559ca622d92490605b67fcadc74ca1ea8e4'
  : process.arch === 'arm64' ? 'sha256:7a2dba81d252ccc7db593db5463cec0aee9d123fb931863e08677e73eb3e3847' : pinnedDigest;
const unlistedId = `sha256:${'a'.repeat(64)}`;
const unlistedReference = `registry.example/postgres:16@${unlistedId}`;

const inputs = {
  SERVICE_CONTAINER_NAME: 'postgres',
  SERVICE_CONTAINER_IMAGE: `public.ecr.aws/docker/library/postgres:16@${pinnedDigest}`,
  SERVICE_CONTAINER_PORT: '5432:5432',
  SERVICE_CONTAINER_ENV: 'POSTGRES_USER=together\nPOSTGRES_DB=together\n',
  SERVICE_CONTAINER_HEALTH_CMD: 'pg_isready -U together',
  SERVICE_CONTAINER_HEALTH_INTERVAL: '10s',
  SERVICE_CONTAINER_HEALTH_TIMEOUT: '5s',
  SERVICE_CONTAINER_HEALTH_RETRIES: '5',
};

const spec = parseServiceSpec(inputs);

const healthy = JSON.stringify({ Status: 'running', Health: { Status: 'healthy', Log: [] } });
const starting = JSON.stringify({ Status: 'running', Health: { Status: 'starting', Log: [] } });
const ok = (output = ''): CommandResult => ({ code: 0, output, stdout: output });
const failed = (output: string, code = 1): CommandResult => ({ code, output, stdout: '' });

const harness = (responses: Partial<Record<string, CommandResult[]>>) => {
  let clock = 0;
  const calls: string[][] = [];
  const queues = new Map(Object.entries(responses).map(([command, results]) => [command, [...results ?? []]]));
  const deps: ServiceDeps = {
    docker: vi.fn(async (args: string[]) => {
      calls.push(args);
      const command = args[0] ?? '';
      const queue = queues.get(command) ?? [];
      return (queue.length > 1 ? queue.shift() : queue[0]) ?? (command === 'image' ? ok(imageId) : ok());
    }),
    sleep: vi.fn(async (milliseconds: number) => { clock += milliseconds; }),
    now: () => clock,
    random: () => 0,
    log: vi.fn(),
  };
  return { deps, calls, commands: () => calls.map((args) => args[0]) };
};

describe('service container spec', () => {
  it('reads the inputs from the environment', () => {
    expect(spec).toEqual({
      name: 'postgres',
      image: inputs.SERVICE_CONTAINER_IMAGE,
      port: '5432:5432',
      env: ['POSTGRES_USER=together', 'POSTGRES_DB=together'],
      healthCmd: 'pg_isready -U together',
      healthInterval: '10s',
      healthTimeout: '5s',
      healthRetries: '5',
    });
  });

  it.each([
    ['SERVICE_CONTAINER_IMAGE', '', 'SERVICE_CONTAINER_IMAGE is not set'],
    ['SERVICE_CONTAINER_PORT', '5432', 'SERVICE_CONTAINER_PORT "5432" must match'],
    ['SERVICE_CONTAINER_ENV', 'not a pair', 'SERVICE_CONTAINER_ENV entry "not a pair" must match'],
    ['SERVICE_CONTAINER_HEALTH_RETRIES', '0', 'SERVICE_CONTAINER_HEALTH_RETRIES "0" must match'],
  ])('rejects %s=%j', (key, value, message) => {
    expect(() => parseServiceSpec({ ...inputs, [key]: value })).toThrow(`service-container: ${message}`);
  });

  it.each([
    ['SERVICE_CONTAINER_NAME', 'Postgres'],
    ['SERVICE_CONTAINER_NAME', 'db/postgres'],
    ['SERVICE_CONTAINER_HEALTH_INTERVAL', '0s'],
    ['SERVICE_CONTAINER_HEALTH_TIMEOUT', '5'],
  ])('rejects %s=%j', (key, value) => {
    expect(() => parseServiceSpec({ ...inputs, [key]: value })).toThrow(
      `service-container: ${key} "${value}" must match`,
    );
  });

  it('starts the container detached from the pulled image with the port, environment and health check', () => {
    expect(runArguments(spec)).toEqual([
      'run', '--detach', '--pull', 'never', '--name', 'postgres', '--publish', '5432:5432',
      '--env', 'POSTGRES_USER=together', '--env', 'POSTGRES_DB=together',
      '--health-cmd', 'pg_isready -U together', '--health-interval', '10s', '--health-timeout', '5s',
      '--health-retries', '5', inputs.SERVICE_CONTAINER_IMAGE,
    ]);
  });
});

describe('startServiceContainer', () => {
  it.each([
    ['x64', amd64ImageId, amd64ImageId],
    ['arm64', arm64ImageId, arm64ImageId],
    ['x64', arm64ImageId, spec.image],
    ['arm64', amd64ImageId, spec.image],
    ['ppc64', amd64ImageId, spec.image],
    ['ppc64', arm64ImageId, spec.image],
    ['ppc64', pinnedDigest, pinnedDigest],
  ] as const)('on %s runs pulled image id %s as %s only when accepted', async (arch, id, expectedImage) => {
    const { deps, calls } = harness({ image: [ok(id)], inspect: [ok(healthy)] });

    expect(await startServiceContainer(spec, deps, undefined, arch)).toEqual({ ok: true, pullAttempts: 1 });
    expect(calls).toContainEqual(runArguments({ ...spec, image: expectedImage }));
    expect(calls.some(([command]) => command === 'tag')).toBe(false);
  });

  it('retries a throttled pull and then waits until the container is healthy', async () => {
    const { deps, commands } = harness({
      pull: [failed('Error response from daemon: toomanyrequests: Rate exceeded'), ok('pulled')],
      inspect: [ok(starting), ok(healthy)],
    });

    expect(await startServiceContainer(spec, deps)).toEqual({ ok: true, pullAttempts: 2 });
    expect(commands()).toEqual(['pull', 'pull', 'image', 'run', 'inspect', 'inspect']);
    expect(vi.mocked(deps.sleep).mock.calls).toEqual([[2000], [HEALTH_POLL_MS]]);
    expect(deps.log).toHaveBeenCalledWith('service-container: postgres pulled (attempt 2)');
  });

  it('wraps a throttled pull retry message in a matching stop-commands block', async () => {
    const { deps, calls } = harness({
      pull: [failed('Pulling image\n::error::toomanyrequests: Rate exceeded'), ok('pulled')],
      inspect: [ok(healthy)],
    });

    expect(await startServiceContainer(spec, deps)).toEqual({ ok: true, pullAttempts: 2 });
    expect(calls.filter(([command]) => command === 'pull')).toEqual([['pull', spec.image], ['pull', spec.image]]);
    expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toMatch(
      /^::stop-commands::([0-9a-f]{32})\ndocker pull failed with a transient error \(attempt 1\/\d+\): ::error::toomanyrequests: Rate exceeded; retrying in 2 s\n::\1::$/m,
    );
  });

  it('does not retry a non-transient pull error and reports the registry message', async () => {
    const { deps, commands } = harness({ pull: [failed('Pulling\nmanifest unknown: manifest unknown\n')] });

    expect(await startServiceContainer(spec, deps)).toEqual({
      ok: false,
      infrastructure: false,
      problem: `could not pull ${spec.image} after 1 attempt(s)`,
      lastMessage: 'manifest unknown: manifest unknown',
    });
    expect(commands()).toEqual(['pull']);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('stops after a bounded number of throttled pulls with a bounded total wait', async () => {
    const { deps, commands } = harness({ pull: [failed('toomanyrequests: You have reached your pull rate limit')] });

    const result = await startServiceContainer(spec, deps);

    expect(result).toEqual({
      ok: false,
      infrastructure: true,
      problem: `could not pull ${spec.image} after ${String(MAX_PULL_ATTEMPTS)} attempt(s) (registry throttling or a network error)`,
      lastMessage: 'toomanyrequests: You have reached your pull rate limit',
    });
    expect(!result.ok && failureAnnotation(result)).toContain('::error title=CI infrastructure::');
    expect(commands()).toEqual(Array.from({ length: MAX_PULL_ATTEMPTS }, () => 'pull'));
    const waits = vi.mocked(deps.sleep).mock.calls.map(([milliseconds]) => milliseconds);
    expect(waits).toEqual([2000, 4000, 8000, 16000, 30000]);
    expect(waits.reduce((total, wait) => total + wait, 0)).toBeLessThanOrEqual(3 * 60_000);
  });

  it('fails when docker cannot start the container', async () => {
    const { deps, commands } = harness({ run: [failed('docker: Error response from daemon: port is already allocated.')] });

    expect(await startServiceContainer(spec, deps)).toEqual({
      ok: false,
      infrastructure: false,
      problem: 'could not start container postgres',
      lastMessage: 'docker: Error response from daemon: port is already allocated.',
    });
    expect(commands()).toEqual(['pull', 'image', 'run']);
  });

  it('logs the full output of a failed docker run and reports the daemon error, not the help hint', async () => {
    const output = [
      'docker: Error response from daemon: Conflict. The container name "/postgres" is already in use.',
      '',
      "Run 'docker run --help' for more information",
      '',
    ].join('\n');
    const { deps } = harness({ run: [failed(output, 125)] });

    expect(await startServiceContainer(spec, deps)).toEqual({
      ok: false,
      infrastructure: false,
      problem: 'could not start container postgres',
      lastMessage: 'docker: Error response from daemon: Conflict. The container name "/postgres" is already in use.',
    });
    expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toContain(output);
  });

  it('logs the full output of a failed pull', async () => {
    const output = 'Error response from daemon: manifest for postgres:16 not found\nSee \'docker pull --help\'.\n';
    const { deps } = harness({ pull: [failed(output)] });

    const result = await startServiceContainer(spec, deps);

    expect(result).toMatchObject({ ok: false, lastMessage: 'Error response from daemon: manifest for postgres:16 not found' });
    expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toContain(output);
  });

  it('gives up at once on an unhealthy container and prints its logs', async () => {
    const unhealthy = JSON.stringify({
      Status: 'running',
      Health: { Status: 'unhealthy', Log: [{ Output: 'no response\n' }] },
    });
    const { deps, commands } = harness({ inspect: [ok(unhealthy)], logs: [ok('FATAL: bad config\n')] });

    expect(await startServiceContainer(spec, deps)).toEqual({
      ok: false,
      infrastructure: false,
      problem: 'container postgres did not become healthy within 180 s (state: running, health unhealthy)',
      lastMessage: 'no response',
    });
    expect(commands()).toEqual(['pull', 'image', 'run', 'inspect', 'logs']);
    expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toContain('FATAL: bad config\n');
  });

  it('reports an exited container as a service container failure', async () => {
    const exited = JSON.stringify({ Status: 'exited' });
    const { deps } = harness({ inspect: [ok(exited)], logs: [ok('initdb: invalid locale\n')] });

    expect(await startServiceContainer(spec, deps)).toEqual({
      ok: false,
      infrastructure: false,
      problem: 'container postgres did not become healthy within 180 s (state: exited, health none)',
      lastMessage: 'initdb: invalid locale',
    });
  });

  it('stops polling immediately when the container is dead', async () => {
    const { deps, commands } = harness({ inspect: [ok(JSON.stringify({ Status: 'dead' })), ok(healthy)] });

    expect(await startServiceContainer(spec, deps)).toMatchObject({
      ok: false,
      infrastructure: false,
      problem: expect.stringContaining('state: dead'),
    });
    expect(commands()).toEqual(['pull', 'image', 'run', 'inspect', 'logs']);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('reports healthy after an inspect failure and a non-JSON state', async () => {
    const { deps, calls } = harness({ inspect: [failed('no such container'), ok('not JSON'), ok(healthy)] });
    const inspectState = ['inspect', '--format', '{{json .State}}', spec.name];

    expect(await startServiceContainer(spec, deps)).toEqual({ ok: true, pullAttempts: 1 });
    expect(calls).toEqual([
      ['pull', spec.image],
      ['image', 'inspect', '--format', '{{.Id}}', spec.image],
      runArguments({ ...spec, image: imageId }),
      inspectState,
      inspectState,
      inspectState,
    ]);
    expect(vi.mocked(deps.sleep).mock.calls).toEqual([[HEALTH_POLL_MS], [HEALTH_POLL_MS]]);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('postgres is healthy, published on localhost as 5432:5432'));
  });

  it('reports an unknown state when no health poll yields a state before the deadline', async () => {
    const { deps, calls, commands } = harness({
      inspect: [failed('no such container'), ok('not JSON')],
      logs: [ok('no state available')],
    });

    expect(await startServiceContainer(spec, deps)).toMatchObject({
      ok: false,
      infrastructure: false,
      problem: expect.stringContaining('state: unknown'),
      lastMessage: 'no state available',
    });
    expect(deps.now()).toBe(HEALTH_WAIT_MS);
    expect(calls.filter(([command]) => command === 'inspect')).toHaveLength(HEALTH_WAIT_MS / HEALTH_POLL_MS + 1);
    expect(commands().at(-1)).toBe('logs');
  });

  it('stops waiting for health after a bounded time', async () => {
    const { deps, calls } = harness({ inspect: [ok(starting)], logs: [ok('still starting\n')] });

    const result = await startServiceContainer(spec, deps);

    expect(result).toEqual({
      ok: false,
      infrastructure: false,
      problem: 'container postgres did not become healthy within 180 s (state: running, health starting)',
      lastMessage: 'still starting',
    });
    expect(calls.filter((args) => args[0] === 'inspect')).toHaveLength(HEALTH_WAIT_MS / HEALTH_POLL_MS + 1);
  });
});

describe('pull retry policy', () => {
  it.each([
    'toomanyrequests: pull rate limit exceeded',
    'Rate exceeded',
    'net/http: TLS handshake timeout',
    'unexpected EOF',
    'read: connection reset by peer',
    'manifest unknown',
    'permission denied',
    '',
  ])('classifies %j like the docker-pull script', (output) => {
    expect(isTransientPullFailure(output)).toBe(dockerPullTransient(output));
  });

  it('stops after the same number of transient failures as the docker-pull script', async () => {
    const error = 'toomanyrequests: Rate exceeded';
    const runner = vi.fn().mockResolvedValue({ code: 1, stdout: '', stderr: error });
    const { deps, commands } = harness({ pull: [failed(error)] });

    await expect(pullImages([spec.image], { runner, sleep: vi.fn().mockResolvedValue(undefined), random: () => 0 }))
      .rejects.toThrow(error);
    expect(await startServiceContainer(spec, deps)).toMatchObject({ ok: false, infrastructure: true });
    expect(runner).toHaveBeenCalledTimes(commands().filter((command) => command === 'pull').length);
  });

  it('backs off like the docker-pull script', () => {
    for (const attempt of [1, 2, 3, 4, 5, 6]) {
      for (const random of [0, 0.5, 0.999]) {
        expect(backoffDelayMs(attempt, () => random)).toBe(dockerPullBackoff(attempt, () => random));
      }
    }
  });
});

describe('container state', () => {
  it.each([
    ['not JSON', 'nope', null],
    ['no health check', JSON.stringify({ Status: 'exited' }), { status: 'exited', health: null, lastProbe: null }],
    ['a probe log', JSON.stringify({ Status: 'running', Health: { Status: 'starting', Log: [{ Output: 'a\nb\n' }] } }),
      { status: 'running', health: 'starting', lastProbe: 'b' }],
  ])('parses %s', (_label, output, expected) => {
    expect(parseContainerState(output)).toEqual(expected);
  });
});

describe('failure annotation', () => {
  it('says a pull that exhausted its retries on throttling is CI infrastructure, not a test failure', () => {
    expect(failureAnnotation({
      infrastructure: true,
      problem: 'could not pull image after 6 attempt(s) (registry throttling or a network error)',
      lastMessage: 'toomanyrequests: Rate exceeded',
    })).toBe(
      '::error title=CI infrastructure::CI infrastructure failure (image pull), not a test failure: could not pull image after 6 attempt(s) (registry throttling or a network error). Last message: toomanyrequests: Rate exceeded',
    );
  });

  it.each([
    ['a non-transient pull error', 'could not pull image after 1 attempt(s)', 'manifest unknown'],
    ['a failed docker run', 'could not start container postgres', 'port is already allocated'],
    ['an unhealthy container', 'container postgres did not become healthy within 180 s (state: running, health unhealthy)', 'no response'],
  ])('names %s neutrally and points at the image, environment and health command', (_label, problem, message) => {
    const text = failureAnnotation({ infrastructure: false, problem, lastMessage: message });

    expect(text).toBe(
      `::error title=Service container::Service container failure: ${problem}. Last message: ${message}. If this pull request changed the image reference, the container environment or the health command, check them.`,
    );
    expect(text).not.toContain('infrastructure');
    expect(text).not.toContain('not a test failure');
  });

  it('encodes percent signs, carriage returns and newlines in a failure annotation', () => {
    const text = failureAnnotation({ infrastructure: false, problem: 'could not start container', lastMessage: '50%\r\nno response' });

    expect(text).toContain('Last message: 50%25%0D%0Ano response.');
    expect(text).not.toMatch(/[\r\n]/);
  });

  it('keeps a multi-line message on one annotation line', () => {
    expect(failureAnnotation({ infrastructure: false, problem: 'problem', lastMessage: 'a\nb' })).not.toContain('\n');
  });
});

describe('service container entry point', () => {
  const warning = '::warning title=Service container cache::';
  const inspectImage = (image: string): string => `image inspect --format {{.Id}} ${image}`;
  const acceptedIds = [...new Set([platformDigest, imageId, pinnedDigest])];
  const initialInspections = acceptedIds.map(inspectImage);
  const listArchive = (file: string): string => `tar -tf ${file}`;
  const readArchive = (file: string, member = 'manifest.json'): string => `tar -xOf ${file} ${member}`;
  const archiveCheck = (file: string): string[] => [listArchive(file), readArchive(file)];
  const listImages = 'image ls --all --no-trunc --format {{.Repository}}\t{{.Tag}}\t{{.Digest}}\t{{.ID}}';
  const loadCheckedArchive = (file: string): string[] => [listImages, `load --input ${file}`, listImages];
  const dockerStub = [
    '#!/bin/sh',
    'echo "$*" >> "$STUB_LOG"',
    'if [ "$1" = load ]; then : > "$STUB_LOG.load-attempted"; fi',
    'if [ "$1" = "$STUB_HANG_COMMAND" ]; then',
    '  trap "" TERM',
    '  printf "%s\\n" "$$" > "$STUB_LOG.hanging"',
    '  exec sleep 10',
    'fi',
    'case "$1" in',
    '  load) if [ -n "$STUB_LOAD_ERROR" ]; then echo "$STUB_LOAD_ERROR" >&2; exit 1; fi; : > "$STUB_LOG.loaded" ;;',
    '  image)',
    '    case "$2" in',
    '      ls)',
    '        if [ -f "$STUB_LOG.load-attempted" ]; then',
    '          list_error=$STUB_AFTER_LIST_ERROR',
    '          rows=$STUB_AFTER_LIST',
    '        else',
    '          list_error=$STUB_BEFORE_LIST_ERROR',
    '          rows=$STUB_BEFORE_LIST',
    '        fi',
    '        if [ -n "$list_error" ]; then printf "%s\\n" "$list_error" >&2; exit 1; fi',
    '        if [ -n "$STUB_LIST_WARNING" ]; then printf "%s\\n" "$STUB_LIST_WARNING" >&2; fi',
    '        printf "%s\\n" "$rows"; exit 0 ;;',
    '      rm)',
    '        if [ -n "$STUB_RM_ERROR" ]; then printf "%s\\n" "$STUB_RM_ERROR" >&2; exit 1; fi',
    '        exit 0 ;;',
    '      inspect) ;;',
    '      *) exit 2 ;;',
    '    esac',
    '    if [ "$5" = "$SERVICE_CONTAINER_IMAGE" ]; then',
    '      if [ -n "$STUB_PULLED_IMAGE_ERROR" ]; then echo "$STUB_PULLED_IMAGE_ERROR" >&2; exit 1; fi',
    '      echo "$STUB_PULLED_ID"',
    '    elif [ "$5" = "$STUB_SECOND_REFERENCE" ]; then',
    '      echo "$STUB_SECOND_PULLED_ID"',
    '    elif [ "$5" = "$STUB_PRESENT_ID" ]; then',
    '      echo "$STUB_PRESENT_ID"',
    '    elif [ -f "$STUB_LOG.loaded" ] && [ -n "$STUB_INSPECTED_ID" ]; then',
    '      echo "$STUB_INSPECTED_ID"',
    '    elif [ -f "$STUB_LOG.loaded" ] && [ "$5" = "$STUB_CACHED_ID" ]; then',
    '      echo "$STUB_CACHED_ID"',
    '    else',
    '      echo "no such image" >&2; exit 1',
    '    fi ;;',
    '  pull) if [ -n "$STUB_PULL_ERROR" ]; then echo "$STUB_PULL_ERROR" >&2; exit 1; fi; echo pulled ;;',
    '  save)',
    '    if [ -n "$STUB_SAVE_ERROR" ]; then echo "$STUB_SAVE_ERROR" >&2; exit 1; fi',
    '    if [ -n "$(ls -A -- "${3%/*}")" ]; then echo "cache directory was not empty" >&2; exit 1; fi',
    '    if [ "$4" = "$STUB_SECOND_PULLED_ID" ]; then printf "second fresh image" > "$3"; else printf "fresh image" > "$3"; fi',
    '    : > "$STUB_LOG.saved" ;;',
    '  tag) if [ -n "$STUB_TAG_ERROR" ]; then printf "%s\\n" "$STUB_TAG_ERROR" >&2; exit 1; fi ;;',
    '  run) if [ -n "$STUB_RUN_ERROR" ]; then echo "$STUB_RUN_ERROR" >&2; echo >&2; echo "See \'docker run --help\'." >&2; exit 125; fi; echo container-id ;;',
    `  inspect) echo '${healthy}' ;;`,
    'esac',
    '',
  ].join('\n');
  const tarStub = [
    '#!/bin/sh',
    'echo "tar $*" >> "$STUB_LOG"',
    'case "$1:$3" in',
    '  -tf:)',
    '    if [ -f "$STUB_LOG.saved" ]; then printf "%s\\n" "$STUB_SAVED_ARCHIVE_LIST"; exit 0; fi',
    '    if [ -n "$STUB_TAR_LIST_ERROR" ]; then printf "%s\\n" "$STUB_TAR_LIST_ERROR" >&2; exit 1; fi',
    '    if [ -n "$STUB_TAR_LIST_OVERFLOW" ]; then exec dd if=/dev/zero bs=1048576 count=9 status=none; fi',
    '    printf "%s\\n" "$STUB_ARCHIVE_LIST" ;;',
    '  -xOf:manifest.json)',
    '    if [ -f "$STUB_LOG.saved" ]; then printf "%s" "$STUB_SAVED_ARCHIVE_MANIFEST"; exit 0; fi',
    '    if [ -n "$STUB_TAR_ERROR" ]; then printf "%s\\n" "$STUB_TAR_ERROR" >&2; exit 1; fi',
    '    printf "%s" "$STUB_ARCHIVE_MANIFEST" ;;',
    '  -xOf:index.json) printf "%s" "$STUB_ARCHIVE_INDEX" ;;',
    '  *) exit 2 ;;',
    'esac',
    '',
  ].join('\n');

  type JobCacheFixture = 'stray-entries' | 'blocked-parent' | 'linked-index';
  type JobCommand = { command: 'job-images-plan' | 'job-images-load'; manifest: string | null; missingDocker?: boolean; fixture?: JobCacheFixture };
  type ClockAdvance = { afterCalls: number; elapsedMs: number };

  const skipBackoff = `data:text/javascript,${encodeURIComponent(`
    import { syncBuiltinESMExports } from 'node:module';
    import timers from 'node:timers/promises';
    timers.setTimeout = async () => {};
    syncBuiltinESMExports();
  `)}`;

  const fakeClock = ({ afterCalls, elapsedMs }: ClockAdvance): string => `data:text/javascript,${encodeURIComponent(String.raw`
    import { readFileSync } from 'node:fs';
    Object.defineProperty(performance, 'now', { value: () => {
      const calls = readFileSync(process.env.STUB_LOG, 'utf8').split('\n').filter(Boolean).length;
      return calls >= ${String(afterCalls)} ? ${String(elapsedMs)} : 0;
    } });
  `)}`;

  const runEntry = (
    extra: Record<string, string | undefined>,
    cache?: 'empty' | 'restored' | 'directory' | 'symbolic link' | 'blocked parent',
    imageIds?: string | null,
    dockerCacheTimeoutMs?: number,
    options: { arch?: NodeJS.Architecture; outputIsDirectory?: boolean; job?: JobCommand; clock?: ClockAdvance; skipBackoff?: boolean } = {},
  ) => {
    const { job } = options;
    const directory = mkdtempSync(join(tmpdir(), 'service-container-'));
    try {
      if (job?.missingDocker !== true) writeFileSync(join(directory, 'docker'), dockerStub, { mode: 0o755 });
      writeFileSync(join(directory, 'tar'), tarStub, { mode: 0o755 });
      const originalEntry = join(import.meta.dirname, 'service-container.ts');
      let entry = originalEntry;
      if (imageIds !== undefined || job !== undefined) {
        const scriptsDir = join(directory, 'scripts');
        mkdirSync(scriptsDir);
        entry = join(scriptsDir, 'service-container.ts');
        copyFileSync(originalEntry, entry);
        const ciDir = join(directory, 'ci');
        mkdirSync(ciDir);
        if (imageIds !== null) {
          const target = join(ciDir, 'service-images.json');
          if (imageIds === undefined) copyFileSync(join(import.meta.dirname, '../ci/service-images.json'), target);
          else writeFileSync(target, imageIds);
        }
        if (job?.manifest != null) writeFileSync(join(ciDir, 'job-images.json'), job.manifest);
      }
      const log = join(directory, 'calls.log');
      const output = join(directory, 'output');
      const blockedParent = cache === 'blocked parent' || job?.fixture === 'blocked-parent';
      const cacheParent = blockedParent ? join(directory, 'cache-parent') : directory;
      const cacheDir = join(cacheParent, 'cache');
      const outsideDir = join(directory, 'outside');
      const strayFile = join(cacheDir, 'stray');
      const imageFile = job === undefined ? join(cacheDir, 'image.tar') : join(cacheDir, '0', 'image.tar');
      writeFileSync(log, '');
      if (options.outputIsDirectory === true) mkdirSync(output);
      else writeFileSync(output, '');
      if (blockedParent) writeFileSync(cacheParent, 'not a directory');
      if (cache === 'restored') {
        mkdirSync(job === undefined ? cacheDir : join(cacheDir, '0'), { recursive: true });
        writeFileSync(imageFile, 'restored image');
        writeFileSync(join(cacheDir, 'stray'), 'restored file');
      } else if (cache === 'directory') {
        mkdirSync(imageFile, { recursive: true });
      } else if (cache === 'symbolic link') {
        const target = join(directory, 'target');
        mkdirSync(cacheDir);
        writeFileSync(target, 'restored image');
        symlinkSync(target, imageFile);
      }
      if (job?.fixture === 'stray-entries' || job?.fixture === 'linked-index') {
        mkdirSync(outsideDir);
        mkdirSync(cacheDir);
        if (job.fixture === 'stray-entries') writeFileSync(strayFile, 'stray file');
        else writeFileSync(join(outsideDir, 'image.tar'), 'restored image');
        symlinkSync(outsideDir, join(cacheDir, '0'), 'dir');
      }
      const args = dockerCacheTimeoutMs === undefined ? [entry] : [
        '--input-type=module', '--eval',
        `import { main } from ${JSON.stringify(pathToFileURL(entry).href)};
         process.exitCode = await main(process.env, { dockerCacheTimeoutMs: ${String(dockerCacheTimeoutMs)} });`,
      ];
      const architecture = options.arch === undefined ? [] : [
        '--import',
        `data:text/javascript,Object.defineProperty(process,'arch',{value:${JSON.stringify(options.arch)}})`,
      ];
      const clock = options.clock === undefined ? [] : ['--import', fakeClock(options.clock)];
      const backoff = options.skipBackoff === true ? ['--import', skipBackoff] : [];
      const command = job === undefined ? [] : [job.command];
      const result = spawnSync(process.execPath, [...architecture, ...clock, ...backoff, ...args, ...command], {
        encoding: 'utf8',
        timeout: dockerCacheTimeoutMs === undefined ? 20_000 : 5_000,
        env: {
          ...inputs,
          STUB_CACHED_ID: imageId,
          STUB_PULLED_ID: imageId,
          STUB_ARCHIVE_LIST: 'manifest.json\nblobs/sha256/1234',
          STUB_ARCHIVE_MANIFEST: JSON.stringify([{ RepoTags: null }]),
          STUB_SAVED_ARCHIVE_LIST: 'manifest.json',
          STUB_SAVED_ARCHIVE_MANIFEST: JSON.stringify([{ RepoTags: null }]),
          ...extra,
          PATH: job?.missingDocker === true ? directory : `${directory}:${process.env['PATH'] ?? ''}`,
          STUB_LOG: log,
          GITHUB_OUTPUT: output,
          ...(cache === undefined || job !== undefined ? {} : { SERVICE_CONTAINER_CACHE_DIR: cacheDir }),
          ...(job === undefined ? {} : { GITHUB_JOB: extra['GITHUB_JOB'] ?? 'check', SERVICE_CONTAINER_JOB_IMAGES_DIR: cacheDir }),
        },
      });
      if (result.error !== undefined) throw result.error;
      const hangingPidFile = `${log}.hanging`;
      return {
        result,
        hangingPid: existsSync(hangingPidFile) ? Number.parseInt(readFileSync(hangingPidFile, 'utf8'), 10) : undefined,
        calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
        output: options.outputIsDirectory === true ? undefined : readFileSync(output, 'utf8'),
        imageFile,
        image: existsSync(cacheDir) && lstatSync(imageFile, { throwIfNoEntry: false })?.isFile() === true
          ? readFileSync(imageFile, 'utf8') : undefined,
        cacheEntries: existsSync(cacheDir) ? readdirSync(cacheDir) : [],
        ...(job?.fixture === 'stray-entries' ? { outsideEntries: readdirSync(outsideDir), strayExists: existsSync(strayFile) } : {}),
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it('reports one entry-point error and exits when SERVICE_CONTAINER_NAME is unset', () => {
    const { result, calls } = runEntry({ SERVICE_CONTAINER_NAME: undefined });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('::error title=service-container::service-container: SERVICE_CONTAINER_NAME is not set\n');
    expect(calls).toEqual([]);
  });

  it('refuses a start without a port before calling Docker', () => {
    const { result, calls } = runEntry({ SERVICE_CONTAINER_MODE: 'start', SERVICE_CONTAINER_PORT: '' });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('::error title=service-container::service-container: SERVICE_CONTAINER_PORT is not set\n');
    expect(calls).toEqual([]);
  });

  const invalidModeAnnotation = '::error title=service-container::service-container: SERVICE_CONTAINER_MODE must be empty, "start" or "warm"\n';

  it.each(['Warm', 'Start', 'warm ', 'unknown'])('rejects service mode %j before calling Docker', (mode) => {
    const { result, calls, output } = runEntry({ SERVICE_CONTAINER_MODE: mode });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(invalidModeAnnotation);
    expect(calls).toEqual([]);
    expect(output).toBe('');
  });

  describe('service cache warm-up', () => {
    const warm = {
      SERVICE_CONTAINER_MODE: 'warm',
      SERVICE_CONTAINER_PORT: undefined,
      SERVICE_CONTAINER_ENV: undefined,
      SERVICE_CONTAINER_HEALTH_CMD: undefined,
      SERVICE_CONTAINER_HEALTH_INTERVAL: undefined,
      SERVICE_CONTAINER_HEALTH_TIMEOUT: undefined,
      SERVICE_CONTAINER_HEALTH_RETRIES: undefined,
    };
    const warnings = (stdout: string) => stdout.split('\n').filter((line) => line.startsWith('::warning'));
    const fallback = 'The jobs will pull the image themselves.';
    const pullAndVerify = [`pull ${spec.image}`, inspectImage(spec.image)];

    it('logs an exact hit without calling Docker or reading an archive', () => {
      const { result, calls, output } = runEntry({ ...warm, SERVICE_CONTAINER_CACHE_HIT: 'true' }, 'empty');

      expect(result.status).toBe(0);
      expect(result.stdout).toBe('service-container: postgres cache entry present\n');
      expect(calls).toEqual([]);
      expect(output).toBe('');
    });

    it('pulls, verifies, and checks the saved archive on a miss without starting a container', () => {
      const { result, calls, output, imageFile, image, cacheEntries } = runEntry(warm, 'restored');

      expect(result.status).toBe(0);
      expect(calls).toEqual([...pullAndVerify, `save --output ${imageFile} ${imageId}`, ...archiveCheck(imageFile)]);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('saved=true\n');
      expect(image).toBe('fresh image');
      expect(cacheEntries).toEqual(['image.tar']);
    });

    it('warns once and exits successfully when all bounded retries fail', () => {
      const { result, calls, output } = runEntry({ ...warm, STUB_PULL_ERROR: 'toomanyrequests: Rate exceeded' },
        'empty', undefined, undefined, { skipBackoff: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual(Array.from({ length: MAX_PULL_ATTEMPTS }, () => `pull ${spec.image}`));
      expect(warnings(result.stdout)).toEqual([
        expect.stringMatching(new RegExp(`^${warning}.*after ${String(MAX_PULL_ATTEMPTS)} attempt`)),
      ]);
      expect(result.stdout).toContain(fallback);
      expect(output).toBe('');
    });

    it.each([
      ['rejects the pulled id', { STUB_PULLED_ID: unlistedId }, 'id not accepted', []],
      ['cannot save', { STUB_SAVE_ERROR: 'write failed' }, 'write failed', ['save']],
      ['rejects the saved archive', { STUB_SAVED_ARCHIVE_MANIFEST: '[]' }, 'saved archive failed its check', ['save', 'tar', 'tar']],
    ] as const)('warns once and does not mark the cache saved when it %s', (_case, extra, reason, laterCalls) => {
      const { result, calls, output } = runEntry({ ...warm, ...extra }, 'empty');

      expect(result.status).toBe(0);
      expect(calls.slice(0, 2)).toEqual(pullAndVerify);
      expect(calls.slice(2).map((line) => line.split(' ')[0])).toEqual(laterCalls);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(`${warning}`)]);
      expect(warnings(result.stdout)[0]).toContain(reason);
      expect(warnings(result.stdout)[0]).toContain(fallback);
      expect(output).toBe('');
    });
  });

  it.each([undefined, '', 'start'])('pulls, starts and reports a healthy container without saving in mode %j when no cache directory is set', (mode) => {
    const { result, calls, output } = runEntry({ SERVICE_CONTAINER_MODE: mode });

    expect(result.status).toBe(0);
    expect(calls.map((line) => line.split(' ')[0])).toEqual(['pull', 'image', 'run', 'inspect']);
    expect(calls[1]).toBe(inspectImage(spec.image));
    expect(calls[2]).toContain('--publish 5432:5432');
    expect(calls[2]).toBe(runArguments({ ...spec, image: imageId }).join(' '));
    expect(result.stdout).toContain('postgres is healthy');
    expect(result.stdout).toContain('service-container: postgres pulled (attempt 1)');
    expect(output).toBe('');
  });

  it.each([
    [imageId, { RepoTags: null }],
    [pinnedDigest, {}],
    [imageId, { RepoTags: [] }],
  ] as const)('runs a single untagged cached image by the accepted id %s (manifest entry %j)', (id, entry) => {
    const { result, calls, output, imageFile, image } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_CACHED_ID: id,
      STUB_ARCHIVE_MANIFEST: JSON.stringify([entry]),
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      ...acceptedIds.slice(0, acceptedIds.indexOf(id) + 1).map(inspectImage),
      runArguments({ ...spec, image: id }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres from cache');
    expect(result.stdout).not.toContain(warning);
    expect(output).toBe('');
    expect(image).toBe('restored image');
  });

  it.each([
    ['two images', { STUB_ARCHIVE_MANIFEST: '[{}, {}]' }],
    ['a repository tag', { STUB_ARCHIVE_MANIFEST: '[{"RepoTags":["example:latest"]}]' }],
    ['an invalid entry', { STUB_ARCHIVE_MANIFEST: '[null]' }],
    ['malformed JSON', { STUB_ARCHIVE_MANIFEST: 'not JSON' }],
    ['a failed tar command', { STUB_TAR_ERROR: 'invalid tar archive' }],
  ] as const)('warns and pulls without loading the archive on %s', (_case, extra) => {
    const { result, calls, imageFile } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true', ...extra }, 'restored');

    expect(result.status).toBe(0);
    const expected = [...initialInspections, ...archiveCheck(imageFile), `pull ${spec.image}`];
    expect(calls.slice(0, expected.length)).toEqual(expected);
    expect(calls.some((line) => line.startsWith('load '))).toBe(false);
    expect(calls).toContain(runArguments({ ...spec, image: imageId }).join(' '));
    expect(result.stdout).toContain(`${warning}The cached image for postgres was unusable`);
  });

  it.each([
    ['a string', 'example:latest'],
    ['an object', { tag: 'example:latest' }],
  ] as const)('rejects archive RepoTags given as %s', (_case, tags) => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_ARCHIVE_MANIFEST: JSON.stringify([{ RepoTags: tags }]),
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout.split('\n').filter((line) => line.startsWith(warning))).toEqual([
      expect.stringContaining('manifest.json must not include repository tags'),
    ]);
  });

  it.each([
    ['a current-directory prefix', 'manifest.json\n./manifest.json', ''],
    ['a missing manifest', 'blobs/sha256/1234', ''],
    ['a duplicate manifest', 'manifest.json\nmanifest.json', ''],
    ['a parent path component', 'manifest.json\nblobs/../other', ''],
    ['an absolute path', 'manifest.json\n/other', ''],
    ['an empty member name', 'manifest.json\n', ''],
    ['a duplicate index', 'manifest.json\nindex.json\nindex.json', ''],
    ['a containerd image name', 'manifest.json\nindex.json', '{"manifests":[{"annotations":{"io.containerd.image.name":"example"}}]}'],
    ['an OCI reference name', 'manifest.json\nindex.json', '{"manifests":[{"annotations":{"org.opencontainers.image.ref.name":"example"}}]}'],
    ['malformed index JSON', 'manifest.json\nindex.json', 'not JSON'],
    ['a missing index manifests array', 'manifest.json\nindex.json', '{}'],
  ])('warns and pulls without loading on %s', (_case, list, index) => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_ARCHIVE_LIST: list, STUB_ARCHIVE_INDEX: index,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(listArchive(imageFile));
    expect(calls).not.toContain(`load --input ${imageFile}`);
    expect(calls).toContain(`pull ${spec.image}`);
    expect(calls).toContain(runArguments({ ...spec, image: imageId }).join(' '));
    expect(result.stdout).toContain(`${warning}The cached image for postgres was unusable`);
  });

  it.each([
    ['an index with unnamed entries', 'manifest.json\nindex.json', '{"manifests":[{}, {"annotations":{"example":"value"}}]}', true],
    ['no index', 'manifest.json', '', false],
  ] as const)('checks the archive and runs the accepted id with %s', (_case, list, index, hasIndex) => {
    const { result, calls, output, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_ARCHIVE_LIST: list, STUB_ARCHIVE_INDEX: index,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...(hasIndex ? [readArchive(imageFile, 'index.json')] : []),
      ...loadCheckedArchive(imageFile),
      ...acceptedIds.slice(0, acceptedIds.indexOf(imageId) + 1).map(inspectImage),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres from cache');
    expect(result.stdout).not.toContain(warning);
    expect(result.stdout).not.toContain('no such image');
    expect(output).toBe('');
  });

  it.each([
    ['before', 'fails', 'STUB_BEFORE_LIST_ERROR', 'daemon could not list images'],
    ['after', 'fails', 'STUB_AFTER_LIST_ERROR', 'daemon could not list images'],
    ['before', 'returns a malformed row', 'STUB_BEFORE_LIST', 'app\t1\t<none>'],
    ['after', 'returns a malformed row', 'STUB_AFTER_LIST', 'app\t1\t<none>'],
  ])('falls back when the listing %s loading %s', (phase, _problem, variable, value) => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      [variable]: value,
      STUB_CACHED_ID: pinnedDigest,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...(phase === 'before' ? [listImages] : loadCheckedArchive(imageFile)),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`could not list images ${phase} loading the archive`);
    expect(result.stdout).not.toContain('from cache');
  });

  it.each([
    ['tagged', `example/loaded\tlatest\t<none>\t${pinnedDigest}`, 'example/loaded:latest'],
    ['digest-only', `example/loaded\t<none>\t${platformDigest}\t${pinnedDigest}`, `example/loaded@${platformDigest}`],
  ])('removes a new %s reference and runs the pulled verified id', (_kind, row, reference) => {
    const existing = `example/existing\tstable\t<none>\t${unlistedId}`;
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_BEFORE_LIST: existing,
      STUB_AFTER_LIST: `${existing}\n${row}`,
      STUB_CACHED_ID: pinnedDigest,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      `image rm ${reference}`,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the archive registered 1 new image name; removed 1 of 1');
    expect(result.stdout).not.toContain(reference);
    expect(result.stdout).not.toContain('from cache');
  });

  it.each([
    ['', 1],
    ['could not restore app:1', 0],
  ] as const)('tries to restore a moved tag before pulling (re-tag error: %j)', (error, restored) => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_BEFORE_LIST: `app\t1\t<none>\t${unlistedId}`,
      STUB_AFTER_LIST: `app\t1\t<none>\t${pinnedDigest}`,
      STUB_TAG_ERROR: error,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      'image rm app:1',
      `tag ${unlistedId} app:1`,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`removed 1 of 1; restored ${String(restored)} of 1 moved names`);
    if (error !== '') {
      expect(result.stdout).toMatch(/::stop-commands::([0-9a-f]{32})\ndocker tag exited with 1:\ncould not restore app:1\n::\1::/);
    }
  });

  it('removes a moved digest-only reference without re-tagging it', () => {
    const { result, calls } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_BEFORE_LIST: `app\t<none>\t${platformDigest}\t${unlistedId}`,
      STUB_AFTER_LIST: `app\t<none>\t${platformDigest}\t${pinnedDigest}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(`image rm app@${platformDigest}`);
    expect(calls.some((line) => line.startsWith('tag '))).toBe(false);
    expect(calls).toContain(`pull ${spec.image}`);
    expect(result.stdout.split('\n').find((line) => line.startsWith(warning)))
      .toContain('removed 1 of 1; restored 0 of 1 moved names');
  });

  it.each(['-example', ''])('counts but never removes a new name with repository %j', (repository) => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_AFTER_LIST: `${repository}\tlatest\t<none>\t${pinnedDigest}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the archive registered 1 new image name; removed 0 of 1');
  });

  it('logs a failed name removal inside a stop-commands block and still pulls', () => {
    const reference = 'example/loaded:latest';
    const error = `could not remove ${reference}`;
    const { result, calls } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_AFTER_LIST: `example/loaded\tlatest\t<none>\t${pinnedDigest}`,
      STUB_RM_ERROR: error,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(`image rm ${reference}`);
    expect(calls).toContain(`pull ${spec.image}`);
    expect(result.stdout).toMatch(/::stop-commands::([0-9a-f]{32})\ndocker image rm exited with 1:\ncould not remove example\/loaded:latest\n::\1::/);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the archive registered 1 new image name; removed 0 of 1');
    expect(warnings[0]).not.toContain(reference);
  });

  it('accepts a checked load that adds only an untagged image row', () => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_AFTER_LIST: `<none>\t<none>\t<none>\t${imageId}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      ...acceptedIds.slice(0, acceptedIds.indexOf(imageId) + 1).map(inspectImage),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres from cache');
    expect(result.stdout).not.toContain(warning);
  });

  it('accepts a clean load when a tag keeps its image id but gains a digest', () => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_BEFORE_LIST: `app\t1\t<none>\t${unlistedId}`,
      STUB_AFTER_LIST: `app\t1\t${platformDigest}\t${unlistedId}\n<none>\t<none>\t<none>\t${imageId}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      ...acceptedIds.slice(0, acceptedIds.indexOf(imageId) + 1).map(inspectImage),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres from cache');
    expect(result.stdout).not.toContain(warning);
  });

  it('accepts a clean load when Docker warns on stderr while listing images', () => {
    const row = `app\t1\t<none>\t${unlistedId}`;
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_BEFORE_LIST: row,
      STUB_AFTER_LIST: row,
      STUB_LIST_WARNING: 'WARNING: legacy image format',
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      ...acceptedIds.slice(0, acceptedIds.indexOf(imageId) + 1).map(inspectImage),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres from cache');
    expect(result.stdout).not.toContain(warning);
  });

  it('reports the first specific tar listing error in the cache warning', () => {
    const details = 'tar: This does not look like a tar archive';
    const generic = 'tar: Exiting with failure status due to previous errors';
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_TAR_LIST_ERROR: `${details}\n${generic}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(listArchive(imageFile));
    expect(calls).not.toContain(`load --input ${imageFile}`);
    expect(calls).toContain(`pull ${spec.image}`);
    const message = result.stdout.split('\n').find((line) => line.startsWith(warning));
    expect(message).toContain(details);
    expect(message).not.toContain(generic);
  });

  it('warns and pulls without loading when the tar listing exceeds its output buffer', () => {
    const { result, calls, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_TAR_LIST_OVERFLOW: 'yes',
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(listArchive(imageFile));
    expect(calls).not.toContain(readArchive(imageFile));
    expect(calls).not.toContain(`load --input ${imageFile}`);
    expect(calls).toContain(`pull ${spec.image}`);
    expect(result.stdout.split('\n').find((line) => line.startsWith(warning))).toContain('stdout maxBuffer length exceeded');
  });

  it.each([{}, { SERVICE_CONTAINER_CACHE_HIT: 'true' }] as const)('runs an already present accepted id without touching the archive or pulling (hit environment: %j)', (hitEnv) => {
    const { result, calls, output, image } = runEntry({
      ...hitEnv, STUB_PRESENT_ID: pinnedDigest, STUB_TAR_ERROR: 'unexpected archive read',
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      runArguments({ ...spec, image: pinnedDigest }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain('service-container: postgres already present');
    expect(result.stdout).not.toContain(warning);
    expect(result.stdout).not.toContain('no such image');
    expect(output).toBe('');
    expect(image).toBe('restored image');
  });

  it('pulls but does not save on an exact hit with an unusable archive', () => {
    const { result, calls, output, image } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_ARCHIVE_MANIFEST: '[]',
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toContain(`pull ${spec.image}`);
    expect(calls.some((line) => line.startsWith('save '))).toBe(false);
    expect(result.stdout).toContain(`${warning}The cached image for postgres was unusable`);
    expect(output).toBe('');
    expect(image).toBe('restored image');
  });

  it.each([
    ['load', { STUB_LOAD_ERROR: 'invalid image archive' }, 'invalid image archive'],
    ['image inspect', { STUB_CACHED_ID: '' }, 'no such image'],
    ['image inspect', { STUB_INSPECTED_ID: unlistedId }, `image id ${unlistedId} is not accepted`],
  ] as const)('warns and pulls without saving when docker %s makes an exact hit unusable: %j', (failedCommand, extra, error) => {
    const { result, calls, output, imageFile, image } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true', ...extra }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      ...(failedCommand === 'load' ? [] : initialInspections),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain(`${warning}The cached image for postgres was unusable (docker ${failedCommand}):`);
    expect(result.stdout.split('\n').find((line) => line.startsWith(warning))).toContain(error);
    expect(result.stdout).toContain('Raise the cache generation for the service-image-v… keys in .github/actions/service-container/action.yml to retire the entry.');
    expect(result.stdout).toContain('service-container: postgres pulled (attempt 1)');
    expect(output).toBe('');
    expect(image).toBe('restored image');
  });

  it('removes a new tag and restores a moved tag even when the load fails', () => {
    const moved = `app\t1\t<none>\t${unlistedId}`;
    const { result, calls, output, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true',
      STUB_LOAD_ERROR: 'invalid image archive',
      STUB_BEFORE_LIST: moved,
      STUB_AFTER_LIST: `example/loaded\tlatest\t<none>\t${pinnedDigest}\napp\t1\t<none>\t${pinnedDigest}`,
    }, 'restored');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      'image rm example/loaded:latest',
      'image rm app:1',
      `tag ${unlistedId} app:1`,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout.split('\n').filter((line) => line.startsWith(warning))).toEqual([
      expect.stringContaining('docker load): invalid image archive; the archive registered 2 new image names; removed 2 of 2; restored 1 of 1 moved names'),
    ]);
    expect(output).toBe('');
  });

  it.each([
    ['an unlisted id', spec.image, { STUB_PULLED_ID: unlistedId }, 'empty', unlistedId],
    ['a failed inspect', spec.image, { STUB_PULLED_IMAGE_ERROR: 'no such image' }, 'empty', '(no such image)'],
    ['a reference missing from the manifest', unlistedReference, { STUB_PULLED_ID: unlistedId }, 'restored', unlistedId],
  ] as const)('pulls and runs by the pinned reference without caching on %s', (_case, reference, extra, cache, reportedId) => {
    const { result, calls, output, image } = runEntry({ ...extra, SERVICE_CONTAINER_IMAGE: reference }, cache);

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...(reference === spec.image ? initialInspections : []),
      `pull ${reference}`,
      inspectImage(reference),
      runArguments({ ...spec, image: reference }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).toContain(`service-container: postgres image id ${reportedId}\n`);
    expect(result.stdout).toContain(`${warning}${reference} reported image id ${reportedId}`);
    expect(result.stdout).toContain('app/ci/service-images.json');
    expect(output).toBe('');
    expect(image).toBe(cache === 'restored' ? 'restored image' : undefined);
  });

  it.each([
    ['id not accepted on this runner', spec.image, { STUB_PULLED_ID: unlistedId }],
    ['docker image inspect failed', spec.image, { STUB_PULLED_IMAGE_ERROR: 'no such image' }],
    ['reference not listed', unlistedReference, { STUB_PULLED_ID: unlistedId }],
  ] as const)('explains an unverified pull with %j', (reason, reference, extra) => {
    const { result, calls } = runEntry({ ...extra, SERVICE_CONTAINER_IMAGE: reference });

    expect(result.status).toBe(0);
    expect(calls.slice(0, 2)).toEqual([`pull ${reference}`, inspectImage(reference)]);
    expect(result.stdout.split('\n').filter((line) => line.startsWith(warning))).toEqual([
      expect.stringContaining(`(${reason})`),
    ]);
  });

  it.each([
    ['missing', null, 'ENOENT'],
    ['unparsable', '{\n  broken\n}', 'Expected property name'],
    ['invalid for this image', JSON.stringify({ [spec.image]: { amd64: ['not an id'] } }), 'invalid image id'],
  ] as const)('warns once and bypasses the cache when service-images.json is %s', (_case, imageIds, cause) => {
    const { result, calls, output, image } = runEntry({}, 'restored', imageIds);

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      `pull ${spec.image}`,
      runArguments(spec).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('app/ci/service-images.json');
    expect(warnings[0]).toContain(cause);
    expect(output).toBe('');
    expect(image).toBe('restored image');
  });

  it.each([
    ['a JSON array', [], 'expected an object'],
    ['missing the amd64 key', { [spec.image]: { arm64: [arm64ImageId] } }, 'expected an amd64 list'],
    ['an empty amd64 list', { [spec.image]: { amd64: [] } }, 'invalid platform amd64'],
    ['an unsupported platform', { [spec.image]: { amd64: [amd64ImageId], ppc64: [pinnedDigest] } }, 'invalid platform ppc64'],
    ['an invalid arm64 digest', { [spec.image]: { amd64: [amd64ImageId], arm64: ['not a digest'] } }, '(arm64)'],
  ] as const)('warns once and runs the pinned pull on x64 when service-images.json has %s', (_case, manifest, cause) => {
    const { result, calls, output } = runEntry(
      { SERVICE_CONTAINER_CACHE_HIT: 'true' }, 'restored', JSON.stringify(manifest), undefined, { arch: 'x64' },
    );

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      `pull ${spec.image}`,
      runArguments(spec).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Cannot use app/ci/service-images.json');
    expect(warnings[0]).toContain(cause);
    expect(output).toBe('');
  });

  it('ignores invalid metadata for another image', () => {
    const imageIds = JSON.stringify({
      [spec.image]: { amd64: [amd64ImageId], arm64: [arm64ImageId] },
      [unlistedReference]: { amd64: ['not an id'] },
    });
    const { result, calls, imageFile } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true' }, 'restored', imageIds);

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...[...new Set([imageId, pinnedDigest])].map(inspectImage),
      ...archiveCheck(imageFile),
      ...loadCheckedArchive(imageFile),
      inspectImage(imageId),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout).not.toContain(warning);
  });

  it.each(['directory', 'symbolic link'] as const)('warns and pulls without reading or overwriting an exact-hit archive path that is a %s', (kind) => {
    const { result, calls, output } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true' }, kind);

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`image.tar is a ${kind}`);
    expect(output).toBe('');
  });

  it.each([
    ['before the archive check', 0, 110_000],
    ['between archive reads', 1, 80_001],
    ['before the pre-load listing', 2, 80_001],
    ['before the load', 3, 15_001],
  ] as const)('warns, pulls and starts when the service cache budget runs out %s', (_phase, cacheCalls, elapsedMs) => {
    const { result, calls, output, imageFile } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true' }, 'restored', undefined, undefined, {
      clock: { afterCalls: initialInspections.length + cacheCalls, elapsedMs },
    });

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      ...[...archiveCheck(imageFile), listImages].slice(0, cacheCalls),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(result.stdout.split('\n').filter((line) => line.startsWith(warning))).toEqual([
      `${warning}Time budget is used up for postgres; skipping the cached image.`,
    ]);
    expect(result.stdout).toContain('postgres is healthy');
    expect(output).toBe('');
  });

  it('warns and pulls without loading when the tar read times out', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'service-container-'));
    try {
      const file = join(directory, 'image.tar');
      writeFileSync(file, 'restored image');
      writeFileSync(join(directory, 'tar'), '#!/bin/sh\ntrap "" TERM\nexec sleep 5\n', { mode: 0o755 });
      vi.stubEnv('PATH', `${directory}:${process.env['PATH'] ?? ''}`);
      const { deps, calls, commands } = harness({
        image: [...acceptedIds.map(() => failed('no such image')), ok(imageId)],
        inspect: [ok(healthy)],
      });

      const result = await startServiceContainer(spec, { ...deps, archiveTimeoutMs: 50 }, {
        file, hit: true, outputFile: undefined,
      });

      expect(result).toEqual({ ok: true, pullAttempts: 1 });
      expect(commands()).not.toContain('load');
      expect(calls).toContainEqual(['pull', spec.image]);
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`${warning}The cached image for postgres was unusable (archive): tar could not list archive members: read timed out after 0.05 seconds`));
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('bounds image listings, inspections, removal and re-tagging without blocking fallback', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'service-container-'));
    try {
      const file = join(directory, 'image.tar');
      writeFileSync(join(directory, 'manifest.json'), '[{}]');
      const tar = spawnSync('tar', ['-cf', file, '-C', directory, 'manifest.json'], { encoding: 'utf8' });
      expect(tar.error).toBeUndefined();
      expect(tar.status).toBe(0);
      const { deps, calls } = harness({
        image: [
          ...acceptedIds.map(() => failed('docker image timed out')),
          ok(`app\t1\t<none>\t${unlistedId}`),
          ok(`app\t1\t<none>\t${pinnedDigest}`),
          failed('docker image timed out'),
          ok(imageId),
        ],
        tag: [failed('docker tag timed out')],
        inspect: [ok(healthy)],
      });

      expect(await startServiceContainer(spec, deps, { file, hit: true, outputFile: undefined })).toEqual({ ok: true, pullAttempts: 1 });
      expect(deps.docker).toHaveBeenCalledWith(['load', '--input', file], 60_000);
      const dockerCalls = vi.mocked(deps.docker).mock.calls;
      const metadataCalls = dockerCalls.filter(([[command]]) => command === 'image' || command === 'tag');
      expect(metadataCalls.map(([[command, subcommand]]) => command === 'image' ? subcommand : command)).toEqual([
        ...acceptedIds.map(() => 'inspect'), 'ls', 'ls', 'rm', 'tag', 'inspect',
      ]);
      expect(metadataCalls.map(([, deadline]) => deadline)).toEqual(metadataCalls.map(() => 30_000));
      expect(dockerCalls.filter(([[command]]) => command !== 'image' && command !== 'tag' && command !== 'load'))
        .toEqual([[['pull', spec.image]], [runArguments({ ...spec, image: imageId })], [['inspect', '--format', '{{json .State}}', spec.name]]]);
      expect(calls).toContainEqual(['tag', unlistedId, 'app:1']);
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('removed 0 of 1; restored 0 of 1 moved names'));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['load', 'restored', 'The cached image for postgres was unusable (docker load)'],
    ['save', 'empty', 'postgres could not write image cache'],
  ] as const)('kills a hung docker %s and keeps the service healthy using the pulled verified id', (command, cache, warningPrefix) => {
    const { result, hangingPid, calls, output, imageFile } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: String(command === 'load'),
      STUB_HANG_COMMAND: command,
    }, cache, undefined, 500);

    expect(result.status).toBe(0);
    if (hangingPid === undefined) throw new Error('Docker stub did not start waiting');
    expect(() => process.kill(hangingPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    expect(calls).toEqual([
      ...initialInspections,
      ...(command === 'load' ? [...archiveCheck(imageFile), ...loadCheckedArchive(imageFile)] : []),
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
      ...(command === 'save' ? [`save --output ${imageFile} ${imageId}`] : []),
    ]);
    const timeoutWarning = `${warning}${warningPrefix}: docker ${command} timed out after 0.5 seconds`;
    expect(result.stdout).toContain(timeoutWarning);
    expect(result.stdout).toContain('postgres is healthy');
    if (command === 'save') expect(result.stdout.indexOf('postgres is healthy')).toBeLessThan(result.stdout.indexOf(timeoutWarning));
    expect(output).toBe('');
  });

  it('warns and pulls without saving when an exact cache hit has no archive', () => {
    const { result, calls, output } = runEntry({ SERVICE_CONTAINER_CACHE_HIT: 'true' }, 'empty');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
    ]);
    expect(output).toBe('');
    expect(result.stdout).toContain(`${warning}The cached image for postgres was unusable`);
    expect(result.stdout).toContain('image.tar is missing');
    expect(result.stdout).toContain('Raise the cache generation for the service-image-v… keys in .github/actions/service-container/action.yml to retire the entry.');
  });

  it.each([
    ['a plain miss', { SERVICE_CONTAINER_CACHE_HIT: 'false' }, 'empty'],
    ['an archive left without a hit flag', {}, 'restored'],
  ] as const)('pulls before any tar read and saves to an empty cache directory after health with %s', (_case, hitEnv, cache) => {
    const { result, calls, output, imageFile, image, cacheEntries } = runEntry(hitEnv, cache);

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
      `save --output ${imageFile} ${imageId}`,
      ...archiveCheck(imageFile),
    ]);
    expect(result.stdout).toContain(`service-container: postgres image id ${imageId}\n`);
    expect(result.stdout).not.toContain(warning);
    expect(output).toBe('saved=true\n');
    expect(image).toBe('fresh image');
    expect(cacheEntries).toEqual(['image.tar']);
  });

  it('does not save a verified pull when the container never becomes healthy', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'service-container-'));
    try {
      const outputFile = join(directory, 'output');
      writeFileSync(outputFile, '');
      const { deps, calls, commands } = harness({
        image: [...acceptedIds.map(() => failed('no such image')), ok(imageId)],
        inspect: [ok(starting)],
        logs: [ok('still starting\n')],
      });

      expect(await startServiceContainer(spec, deps, {
        file: join(directory, 'cache', 'image.tar'), hit: false, outputFile,
      })).toEqual({
        ok: false,
        infrastructure: false,
        problem: 'container postgres did not become healthy within 180 s (state: running, health starting)',
        lastMessage: 'still starting',
      });
      expect(deps.now()).toBe(HEALTH_WAIT_MS);
      expect(calls).toContainEqual(runArguments({ ...spec, image: imageId }));
      expect(commands()).not.toContain('save');
      expect(readFileSync(outputFile, 'utf8')).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('warns and starts by the verified id without saving when the cache directory cannot be prepared', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'service-container-'));
    try {
      const blockedParent = join(directory, 'file');
      const outputFile = join(directory, 'output');
      writeFileSync(blockedParent, 'not a directory');
      writeFileSync(outputFile, '');
      const { deps, calls, commands } = harness({
        image: [...acceptedIds.map(() => failed('no such image')), ok(imageId)],
        inspect: [ok(healthy)],
      });

      expect(await startServiceContainer(spec, deps, {
        file: join(blockedParent, 'cache', 'image.tar'), hit: false, outputFile,
      })).toEqual({ ok: true, pullAttempts: 1 });
      expect(commands()).not.toContain('save');
      expect(calls).toContainEqual(['pull', spec.image]);
      expect(calls).toContainEqual(runArguments({ ...spec, image: imageId }));
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`${warning}postgres could not write image cache`));
      expect(readFileSync(outputFile, 'utf8')).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['the cache parent is a file', 'blocked parent', false, 'ENOTDIR'],
    ['GITHUB_OUTPUT is a directory', 'empty', true, 'EISDIR'],
  ] as const)('warns once and starts by the verified id when %s', (_case, cache, outputIsDirectory, errorCode) => {
    const { result, calls, output, imageFile } = runEntry({}, cache, undefined, undefined, { outputIsDirectory });

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
      ...(outputIsDirectory ? [`save --output ${imageFile} ${imageId}`, ...archiveCheck(imageFile)] : []),
    ]);
    expect(result.stdout.split('\n').filter((line) => line.startsWith(warning))).toEqual([
      expect.stringContaining(`${warning}postgres could not write image cache: ${errorCode}`),
    ]);
    expect(result.stdout).toContain('postgres is healthy');
    if (!outputIsDirectory) expect(output).toBe('');
  });

  it('warns once and starts by the verified id without marking a saved archive that fails its check', () => {
    const { result, calls, output, imageFile, image } = runEntry({ STUB_SAVED_ARCHIVE_MANIFEST: '[]' }, 'empty');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
      `save --output ${imageFile} ${imageId}`,
      ...archiveCheck(imageFile),
    ]);
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith(warning));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('saved archive failed its check');
    expect(warnings[0]).toContain('manifest.json must describe exactly one image');
    expect(warnings[0]).toContain('not cached');
    expect(output).toBe('');
    expect(image).toBe('fresh image');
  });

  it('warns and starts by the verified id without marking the cache when docker save fails', () => {
    const error = 'could not write image';
    const { result, calls, output, imageFile, image } = runEntry({ STUB_SAVE_ERROR: error }, 'empty');

    expect(result.status).toBe(0);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
      'inspect --format {{json .State}} postgres',
      `save --output ${imageFile} ${imageId}`,
    ]);
    expect(result.stdout).toContain('docker save exited with 1:');
    expect(result.stdout).toContain(`${warning}postgres could not write image cache: ${error}`);
    expect(output).toBe('');
    expect(image).toBeUndefined();
  });

  it('logs a cache read error and a docker error inside distinct stop-commands blocks', () => {
    const tarError = '::error::tar output';
    const dockerError = '::error::docker output';
    const { result } = runEntry({
      SERVICE_CONTAINER_CACHE_HIT: 'true', STUB_TAR_ERROR: tarError, STUB_RUN_ERROR: dockerError,
    }, 'restored');

    expect(result.status).toBe(1);
    const lines = result.stdout.split('\n');
    const tokens = [tarError, dockerError].map((message) => {
      const index = lines.indexOf(message);
      const start = lines.findLastIndex((line, at) => at < index && line.startsWith('::stop-commands::'));
      const token = lines[start]?.slice('::stop-commands::'.length) ?? '';
      expect(token).toMatch(/^[0-9a-f]{32}$/);
      const end = lines.indexOf(`::${token}::`, start + 1);
      expect(end).toBeGreaterThan(index);
      expect(lines.slice(start, end).some((line) => line.startsWith(warning) || line.startsWith('::error title='))).toBe(false);
      return token;
    });
    expect(new Set(tokens).size).toBe(2);
    expect(lines.findIndex((line) => line.startsWith('::error title=Service container::')))
      .toBeGreaterThan(lines.indexOf(`::${tokens[1] ?? ''}::`));
  });

  it.each(['registry.example/postgres:16', 'registry.example/postgres@sha256:abc', `registry.example/postgres@sha256:${'z'.repeat(64)}`])(
    'fails before Docker with the neutral annotation for an invalid or missing digest in %s',
    (image) => {
      const { result, calls, output } = runEntry({ SERVICE_CONTAINER_IMAGE: image }, 'restored');

      expect(result.status).toBe(1);
      expect(calls).toEqual([]);
      expect(result.stdout).toContain('::error title=Service container::Service container failure:');
      expect(result.stdout).toContain('Last message: expected an @sha256: digest with 64 hexadecimal characters');
      expect(result.stdout).not.toContain('CI infrastructure');
      expect(output).toBe('');
    },
  );

  it('fails with the neutral service container annotation on a non-transient pull error', () => {
    const { result, calls } = runEntry({ STUB_PULL_ERROR: 'manifest unknown' });

    expect(result.status).toBe(1);
    expect(calls).toHaveLength(1);
    expect(result.stdout).toContain('::error title=Service container::Service container failure: could not pull');
    expect(result.stdout).not.toContain('CI infrastructure');
    expect(result.stdout).toContain('Last message: manifest unknown');
  });

  it('does not save a verified pull when the container fails to start', () => {
    const { result, calls, output } = runEntry({ STUB_RUN_ERROR: 'port is already allocated' }, 'empty');

    expect(result.status).toBe(1);
    expect(calls).toEqual([
      ...initialInspections,
      `pull ${spec.image}`,
      inspectImage(spec.image),
      runArguments({ ...spec, image: imageId }).join(' '),
    ]);
    expect(result.stdout).toContain('::error title=Service container::Service container failure: could not start');
    expect(output).toBe('');
  });

  it('prints the whole docker run output before the annotation and names the daemon error in it', () => {
    const conflict = 'docker: Error response from daemon: Conflict. The container name "/postgres" is already in use.';
    const { result, calls } = runEntry({ STUB_RUN_ERROR: conflict });
    const annotationAt = result.stdout.indexOf('::error ');

    expect(result.status).toBe(1);
    expect(calls.map((line) => line.split(' ')[0])).toEqual(['pull', 'image', 'run']);
    expect(result.stdout.indexOf(conflict)).toBeGreaterThanOrEqual(0);
    expect(result.stdout.indexOf(conflict)).toBeLessThan(annotationAt);
    expect(result.stdout.indexOf("See 'docker run --help'.")).toBeLessThan(annotationAt);
    expect(result.stdout.slice(annotationAt)).toContain(`Last message: ${conflict}`);
    expect(result.stdout.slice(annotationAt)).not.toContain('--help');
  });
  describe('job image commands', () => {
    const jobWarning = '::warning title=Job image cache::';
    const warnings = (stdout: string) => stdout.split('\n').filter((line) => line.startsWith('::warning'));
    const manifest = (images: string[]) => JSON.stringify({ check: images });
    const plan = (value: string | null, extra: Record<string, string> = {}) =>
      runEntry(extra, undefined, undefined, undefined, { job: { command: 'job-images-plan', manifest: value } });
    const load = (extra: Record<string, string> = {}, options: {
      hit?: boolean; restored?: boolean; images?: string[]; imageIds?: string | null; missingDocker?: boolean;
      fixture?: JobCacheFixture; arch?: NodeJS.Architecture; clock?: ClockAdvance;
    } = {}) => runEntry({ SERVICE_CONTAINER_JOB_IMAGES_HIT: String(options.hit === true), ...extra },
      options.restored === true ? 'restored' : 'empty', options.imageIds, undefined, {
        ...(options.arch === undefined ? {} : { arch: options.arch }),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        job: {
          command: 'job-images-load',
          manifest: manifest(options.images ?? [spec.image]),
          ...(options.missingDocker === true ? { missingDocker: true } : {}),
          ...(options.fixture === undefined ? {} : { fixture: options.fixture }),
        },
      });
    const keyFor = (images: string[]) => createHash('sha256').update(images.join('\n')).digest('hex').slice(0, 16);
    const platformIds = process.arch === 'x64' || process.arch === 'arm64' ? [platformDigest, imageId] : [pinnedDigest];
    const jobInspections = platformIds.map(inspectImage);

    it('plans a nonempty list and keys it by the references in file order', () => {
      const first = [spec.image, unlistedReference];
      const second = [unlistedReference, spec.image];
      const count = plan(manifest(first));
      const changed = plan(manifest(second));

      expect(count.result.status).toBe(0);
      expect(count.output).toMatch(/^count=2\nkey=[a-f0-9]{16}\n$/);
      expect(count.output).toBe(`count=2\nkey=${keyFor(first)}\n`);
      expect(changed.result.status).toBe(0);
      expect(changed.output).toBe(`count=2\nkey=${keyFor(second)}\n`);
      expect(changed.output).not.toBe(count.output);
      expect(count.calls).toEqual([]);
    });

    it('plans the same image list and key in warm mode with the check override as with GITHUB_JOB=check', () => {
      const value = JSON.stringify({ plan: [unlistedReference], check: [spec.image] });
      const override = plan(value, { GITHUB_JOB: 'plan', SERVICE_CONTAINER_JOB_IMAGES_JOB: 'check', SERVICE_CONTAINER_MODE: 'warm' });
      const fallback = plan(value, { GITHUB_JOB: 'check', SERVICE_CONTAINER_JOB_IMAGES_JOB: '' });

      expect(override.result.status).toBe(0);
      expect(override.output).toBe(`count=1\nkey=${keyFor([spec.image])}\n`);
      expect(override.output).toBe(fallback.output);
      expect(override.calls).toEqual([]);
    });

    it.each(['Warm', 'Start', 'warm ', 'unknown'])('plans zero job images with an error for mode %j', (mode) => {
      const { result, calls, output } = plan(manifest([spec.image]), { SERVICE_CONTAINER_MODE: mode });

      expect(result.status).toBe(0);
      expect(result.stdout).toBe(invalidModeAnnotation);
      expect(calls).toEqual([]);
      expect(output).toBe('count=0\n');
    });

    it.each(['Warm', 'Start', 'warm ', 'unknown'])('does not load or change the cache and reports an error for mode %j', (mode) => {
      const { result, calls, output, image, cacheEntries } = load({ SERVICE_CONTAINER_MODE: mode }, { restored: true });

      expect(result.status).toBe(0);
      expect(result.stdout).toBe(invalidModeAnnotation);
      expect(calls).toEqual([]);
      expect(output).toBe('');
      expect(image).toBe('restored image');
      expect(cacheEntries.sort()).toEqual(['0', 'stray']);
    });

    it('does nothing on an exact job-image warm hit, even without a manifest or archive', () => {
      const { result, calls, output } = runEntry({
        SERVICE_CONTAINER_MODE: 'warm', SERVICE_CONTAINER_JOB_IMAGES_HIT: 'true',
      }, 'empty', undefined, undefined, { job: { command: 'job-images-load', manifest: null } });

      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
      expect(calls).toEqual([]);
      expect(output).toBe('');
    });

    it('plans a zero count without warning for a job without a list', () => {
      const { result, calls, output } = plan(manifest([spec.image]), { GITHUB_JOB: 'smoke' });

      expect(result.status).toBe(0);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('count=0\n');
      expect(calls).toEqual([]);
    });

    it.each([null, '{', '[]', 'null', '{"check": 1}', JSON.stringify({ check: [spec.image, 1] }), manifest([spec.image, 'caddy:latest'])])(
      'plans a zero count and warns once when the job manifest is %j', (value) => {
        const { result, calls, output } = plan(value);

        expect(result.status).toBe(0);
        expect(warnings(result.stdout)).toEqual([expect.stringContaining(`${jobWarning}Cannot use app/ci/job-images.json`)]);
        expect(output).toBe('count=0\n');
        expect(calls).toEqual([]);
      },
    );

    it('uses an already present id without tar, load or pull', () => {
      const { result, calls, output } = load({ STUB_PRESENT_ID: imageId }, { hit: true, restored: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual(jobInspections);
      expect(result.stdout).toContain(`job-image: ${spec.image} already present`);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('');
    });

    it('stops at the first platform id if it is already present', () => {
      const { result, calls, output } = load({ STUB_PRESENT_ID: platformDigest }, { hit: true, restored: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([inspectImage(platformDigest)]);
      expect(result.stdout).toContain(`job-image: ${spec.image} already present`);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('');
    });

    it('pulls instead of treating a local reference digest as a platform image id', () => {
      const { result, calls, output } = load({ STUB_PRESENT_ID: pinnedDigest }, { hit: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(result.stdout).not.toContain('already present');
      expect(result.stdout).toContain(`job-image: ${spec.image} pulled`);
      expect(warnings(result.stdout)).toEqual([
        `${jobWarning}The cached image for ${spec.image} was unusable (archive): image.tar is missing. Raise the cache generation for the job-images-v… keys in .github/actions/service-container/action.yml to retire the entry.`,
      ]);
      expect(output).toBe('');
    });

    it('checks and loads an exact cache hit and verifies the id without pulling or saving', () => {
      const { result, calls, output, imageFile } = load({}, { hit: true, restored: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, ...archiveCheck(imageFile), ...loadCheckedArchive(imageFile), ...jobInspections]);
      expect(result.stdout).toContain(`job-image: ${spec.image} from cache`);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('');
    });

    it('warns and pulls when the job image load and its listing no longer fit', () => {
      const { result, calls, output, imageFile } = load({}, {
        hit: true, restored: true, clock: { afterCalls: jobInspections.length + 3, elapsedMs: 15_001 },
      });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, ...archiveCheck(imageFile), listImages, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(warnings(result.stdout)).toEqual([
        `${jobWarning}Time budget is used up for ${spec.image}; skipping the cached image.`,
      ]);
      expect(output).toBe('');
    });

    it('still compares names after an attempted load when there is no time left', () => {
      const { result, calls, output, imageFile } = load({ STUB_AFTER_LIST: `app\t1\t<none>\t${unlistedId}` }, {
        hit: true, restored: true, clock: { afterCalls: jobInspections.length + 4, elapsedMs: 110_000 },
      });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, ...archiveCheck(imageFile), ...loadCheckedArchive(imageFile)]);
      expect(warnings(result.stdout)).toEqual([
        expect.stringContaining(`${jobWarning}The cached image for ${spec.image} was unusable (docker load): the archive registered 1 new image name; removed 0 of 1.`),
        `${jobWarning}Time budget is used up for ${spec.image}: skipping the pull attempt. The job will pull it itself.`,
      ]);
      expect(output).toBe('');
    });

    it.each([
      ['after lookup', jobInspections.length, 95_001],
      ['after exhaustion', jobInspections.length, 110_000],
      ['after slow startup', 0, 110_000],
    ] as const)('warns and leaves the pull to the job %s', (_phase, afterCalls, elapsedMs) => {
      const { result, calls, output } = load({}, { clock: { afterCalls, elapsedMs } });

      expect(result.status).toBe(0);
      expect(calls).toEqual(jobInspections.slice(0, afterCalls));
      expect(warnings(result.stdout)).toEqual([
        `${jobWarning}Time budget is used up for ${spec.image}: skipping the pull attempt. The job will pull it itself.`,
      ]);
      expect(output).toBe('');
    });

    it('does not retry a throttled pull when time for another attempt runs out', () => {
      const { result, calls, output } = load({ STUB_PULL_ERROR: 'toomanyrequests: Rate exceeded' }, {
        clock: { afterCalls: jobInspections.length + 1, elapsedMs: 95_001 },
      });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`]);
      expect(warnings(result.stdout)).toEqual([
        `${jobWarning}Time budget is used up for ${spec.image}: skipping the pull attempt. The job will pull it itself.`,
      ]);
      expect(output).toBe('');
    });

    it('pulls and verifies without saving when the save and archive check no longer fit', () => {
      const { result, calls, output } = load({}, { clock: { afterCalls: jobInspections.length + 2, elapsedMs: 20_001 } });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(result.stdout).toContain(`job-image: ${spec.image} pulled`);
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('');
    });

    it('warns and pulls on an unusable exact hit without replacing the cache', () => {
      const tarError = '::error::invalid archive';
      const { result, calls, output, imageFile } = load({ STUB_TAR_ERROR: tarError }, { hit: true, restored: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, ...archiveCheck(imageFile), `pull ${spec.image}`, inspectImage(spec.image)]);
      const cacheWarnings = warnings(result.stdout);
      expect(cacheWarnings).toEqual([expect.stringContaining(`${jobWarning}The cached image for ${spec.image} was unusable`)]);
      expect(cacheWarnings[0]).toContain('Raise the cache generation for the job-images-v… keys in .github/actions/service-container/action.yml to retire the entry.');
      expect(result.stdout).toMatch(/::stop-commands::([a-f0-9]{32})\ntar exited with 1:\n::error::invalid archive\n::\1::/);
      expect(result.stdout).toContain(`job-image: ${spec.image} pulled`);
      expect(output).toBe('');
    });

    it('warns and pulls without reading an exact hit in a linked index directory', () => {
      const { result, calls, output, image } = load({}, { hit: true, fixture: 'linked-index' });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(warnings(result.stdout)).toEqual([
        expect.stringContaining(`${jobWarning}The cached image for ${spec.image} was unusable (archive): the index directory is a symbolic link.`),
      ]);
      expect(output).toBe('');
      expect(image).toBe('restored image');
    });

    it('ignores a nonexact restore, then pulls, verifies, saves by id and checks the archive', () => {
      const { result, calls, output, imageFile, image } = load({}, { restored: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([
        ...jobInspections, `pull ${spec.image}`, inspectImage(spec.image), `save --output ${imageFile} ${imageId}`,
        ...archiveCheck(imageFile),
      ]);
      expect(result.stdout).toContain(`job-image: ${spec.image} pulled`);
      expect(warnings(result.stdout)).toEqual([]);
      expect(image).toBe('fresh image');
      expect(output).toBe('saved=true\n');
    });

    it.each([
      ['docker save fails', { STUB_SAVE_ERROR: 'could not write image' }, 'could not write image cache', false],
      ['the saved archive is rejected', { STUB_SAVED_ARCHIVE_MANIFEST: '[]' }, 'The saved archive failed its check', true],
    ] as const)('does not mark a cache miss as saved when %s', (_case, extra, message, checked) => {
      const { result, calls, output, imageFile } = load(extra);

      expect(result.status).toBe(0);
      expect(calls).toEqual([
        ...jobInspections, `pull ${spec.image}`, inspectImage(spec.image), `save --output ${imageFile} ${imageId}`,
        ...(checked ? archiveCheck(imageFile) : []),
      ]);
      expect(warnings(result.stdout)).toEqual([expect.stringMatching(new RegExp(`^${jobWarning}.*${message}`))]);
      expect(output).toBe('');
    });

    it('removes stray entries and replaces a linked index directory on a miss', () => {
      const { result, output, image, outsideEntries, strayExists } = load({}, { fixture: 'stray-entries' });

      expect(result.status).toBe(0);
      expect(warnings(result.stdout)).toEqual([]);
      expect(strayExists).toBe(false);
      expect(outsideEntries).toEqual([]);
      expect(image).toBe('fresh image');
      expect(output).toBe('saved=true\n');
    });

    it('still pulls and verifies without saving when the cache parent is a file', () => {
      const { result, calls, output, image } = load({}, { fixture: 'blocked-parent' });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(result.stdout).toContain(`job-image: ${spec.image} pulled`);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(`${jobWarning}Could not reset the job images directory`)]);
      expect(image).toBeUndefined();
      expect(output).toBe('');
    });

    it('gives up after exactly two throttled pulls and leaves the job to pull the image itself', () => {
      const { result, calls, output } = load({ STUB_PULL_ERROR: 'toomanyrequests: Rate exceeded' });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, `pull ${spec.image}`]);
      expect(warnings(result.stdout)).toEqual([expect.stringMatching(new RegExp(`^${jobWarning}.*will pull it itself\\.`))]);
      expect(warnings(result.stdout)[0]).toContain(spec.image);
      expect(output).toBe('');
    });

    it('does not save when the pulled id is not accepted', () => {
      const { result, calls, output, image } = load({ STUB_PULLED_ID: unlistedId });

      expect(result.status).toBe(0);
      expect(calls).toEqual([...jobInspections, `pull ${spec.image}`, inspectImage(spec.image)]);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(`${jobWarning}${spec.image} reported image id ${unlistedId}`)]);
      expect(image).toBeUndefined();
      expect(output).toBe('');
    });

    it.each([null, '{}', '{'])('skips the reference if its ids are unavailable in %j', (imageIds) => {
      const { result, calls, output } = load({}, { imageIds });

      expect(result.status).toBe(0);
      expect(calls).toEqual([]);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(jobWarning)]);
      expect(warnings(result.stdout)[0]).toContain(spec.image);
      expect(output).toBe('');
    });

    it('warns without calling Docker when a listed image has no ids for the runner architecture', () => {
      const imageIds = JSON.stringify({ [spec.image]: { amd64: [amd64ImageId] } });
      const { result, calls, output } = load({}, { arch: 'arm64', imageIds });

      expect(result.status).toBe(0);
      expect(calls).toEqual([]);
      expect(warnings(result.stdout)).toEqual([
        `${jobWarning}No image ids for ${spec.image} on this runner in app/ci/service-images.json; the job will pull it itself.`,
      ]);
      expect(output).toBe('');
    });

    it('saves and checks both indexed archives before marking the cache once', () => {
      const imageIds = JSON.stringify({
        [spec.image]: { amd64: [platformDigest, imageId] },
        [unlistedReference]: { amd64: [unlistedId] },
      });
      const { result, calls, output, imageFile, image, cacheEntries } = load({
        STUB_SECOND_REFERENCE: unlistedReference, STUB_SECOND_PULLED_ID: unlistedId,
      }, { arch: 'x64', images: [spec.image, unlistedReference], imageIds });
      const cacheDir = dirname(dirname(imageFile));
      const firstArchive = join(cacheDir, '0', 'image.tar');
      const secondArchive = join(cacheDir, '1', 'image.tar');

      expect(result.status).toBe(0);
      expect(calls).toEqual([
        inspectImage(platformDigest), inspectImage(imageId), `pull ${spec.image}`, inspectImage(spec.image),
        `save --output ${firstArchive} ${imageId}`, ...archiveCheck(firstArchive),
        inspectImage(unlistedId), `pull ${unlistedReference}`, inspectImage(unlistedReference),
        `save --output ${secondArchive} ${unlistedId}`, ...archiveCheck(secondArchive),
      ]);
      expect(cacheEntries.sort()).toEqual(['0', '1']);
      expect(image).toBe('fresh image');
      expect(warnings(result.stdout)).toEqual([]);
      expect(output).toBe('saved=true\n');
    });

    it('warms every image of the overridden job on a miss, including images already in Docker', () => {
      const { result, calls, output, imageFile, cacheEntries } = load({
        GITHUB_JOB: 'plan',
        SERVICE_CONTAINER_MODE: 'warm',
        SERVICE_CONTAINER_JOB_IMAGES_JOB: 'check',
        STUB_PRESENT_ID: amd64ImageId,
        STUB_PULLED_ID: amd64ImageId,
        STUB_SECOND_REFERENCE: unlistedReference,
        STUB_SECOND_PULLED_ID: unlistedId,
      }, {
        arch: 'x64', images: [spec.image, unlistedReference], imageIds: JSON.stringify({
          [spec.image]: { amd64: [amd64ImageId] }, [unlistedReference]: { amd64: [unlistedId] },
        }),
      });
      const secondArchive = join(dirname(dirname(imageFile)), '1', 'image.tar');

      expect(result.status).toBe(0);
      expect(calls).toEqual([
        `pull ${spec.image}`, inspectImage(spec.image), `save --output ${imageFile} ${amd64ImageId}`, ...archiveCheck(imageFile),
        `pull ${unlistedReference}`, inspectImage(unlistedReference), `save --output ${secondArchive} ${unlistedId}`, ...archiveCheck(secondArchive),
      ]);
      expect(warnings(result.stdout)).toEqual([]);
      expect(cacheEntries.sort()).toEqual(['0', '1']);
      expect(output).toBe('saved=true\n');
    });

    it('does not mark a partial archive set for upload', () => {
      const { result, calls, output, imageFile } = load({}, { images: [spec.image, unlistedReference] });

      expect(result.status).toBe(0);
      expect(calls).toContain(`save --output ${imageFile} ${imageId}`);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(unlistedReference)]);
      expect(output).toBe('');
    });

    it('warns and exits zero if Docker is missing', () => {
      const { result, calls, output } = load({}, { missingDocker: true });

      expect(result.status).toBe(0);
      expect(calls).toEqual([]);
      expect(warnings(result.stdout)).toEqual([expect.stringContaining(jobWarning)]);
      expect(output).toBe('');
    });
  });
});
