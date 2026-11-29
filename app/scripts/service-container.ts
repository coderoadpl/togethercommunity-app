import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

type Env = Readonly<Record<string, string | undefined>>;

export interface CommandResult {
  code: number;
  output: string;
  stdout: string;
}

export interface ServiceSpec {
  name: string;
  image: string;
  port: string;
  env: string[];
  healthCmd: string;
  healthInterval: string;
  healthTimeout: string;
  healthRetries: string;
}

export interface ServiceDeps {
  docker: (args: string[], timeoutMs?: number) => Promise<CommandResult>;
  sleep: (milliseconds: number) => Promise<void>;
  now: () => number;
  random: () => number;
  log: (line: string) => void;
  archiveTimeoutMs?: number;
  dockerCacheTimeoutMs?: number;
}

interface ImageCache {
  file: string;
  hit: boolean;
  outputFile: string | undefined;
}

export interface StartFailure {
  infrastructure: boolean;
  problem: string;
  lastMessage: string;
}

export type StartResult =
  | { ok: true; pullAttempts: number }
  | ({ ok: false } & StartFailure);

export const MAX_PULL_ATTEMPTS = 6;
export const HEALTH_WAIT_MS = 180_000;
export const HEALTH_POLL_MS = 2_000;
const DOCKER_CACHE_TIMEOUT_MS = 60_000;
const DOCKER_IMAGE_METADATA_TIMEOUT_MS = 30_000;
const ARCHIVE_READ_TIMEOUT_MS = 30_000;
const CACHE_BUDGET_MS = 110_000;
const WARM_SERVICE_BUDGET_MS = 180_000;
const LOAD_RESERVATION_MS = DOCKER_CACHE_TIMEOUT_MS + DOCKER_IMAGE_METADATA_TIMEOUT_MS + 5_000;
const SAVE_RESERVATION_MS = DOCKER_CACHE_TIMEOUT_MS + ARCHIVE_READ_TIMEOUT_MS;
const MIN_JOB_PULL_TIME_MS = 15_000;
const CACHE_BUDGET_USED_UP = Symbol('cache budget used up');

type TimeRemaining = () => number;

const timeRemaining = (deps: ServiceDeps, deadline: number): TimeRemaining =>
  () => Math.max(0, Math.floor(deadline - deps.now()));

export const isTransientPullFailure = (output: string): boolean =>
  /toomanyrequests|Rate exceeded|TLS handshake timeout|unexpected EOF|connection reset/i.test(output);

export const backoffDelayMs = (attempt: number, random: () => number): number =>
  Math.min(2000 * 2 ** (attempt - 1), 30_000) + Math.floor(random() * 1000);

const required = (env: Env, key: string): string => {
  const value = env[key]?.trim() ?? '';
  if (value === '') throw new Error(`service-container: ${key} is not set`);
  return value;
};

type Mode = 'start' | 'warm';

const parseMode = (env: Env): Mode | undefined => {
  const mode = env['SERVICE_CONTAINER_MODE'] || 'start';
  return mode === 'start' || mode === 'warm' ? mode : undefined;
};

const modeError = 'service-container: SERVICE_CONTAINER_MODE must be empty, "start" or "warm"';

const matching = (value: string, key: string, pattern: RegExp): string => {
  if (!pattern.test(value)) throw new Error(`service-container: ${key} "${value}" must match ${String(pattern)}`);
  return value;
};

const duration = /^[1-9][0-9]*(ms|s|m)$/;
const pinnedReference = /^[^@\s]+@sha256:([0-9a-fA-F]{64})$/;
const imageIdsPath = 'app/ci/service-images.json';
const jobImagesPath = 'app/ci/job-images.json';
const pinnedJobReference = /^[a-zA-Z0-9][^@\s]*@sha256:[0-9a-fA-F]{64}$/;

export const parseServiceSpec = (env: Env): ServiceSpec => {
  const pairs = (env['SERVICE_CONTAINER_ENV'] ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  for (const pair of pairs) matching(pair, 'SERVICE_CONTAINER_ENV entry', /^[A-Za-z_][A-Za-z0-9_]*=/);
  return {
    name: matching(required(env, 'SERVICE_CONTAINER_NAME'), 'SERVICE_CONTAINER_NAME', /^[a-z0-9][a-z0-9_.-]*$/),
    image: required(env, 'SERVICE_CONTAINER_IMAGE'),
    port: matching(required(env, 'SERVICE_CONTAINER_PORT'), 'SERVICE_CONTAINER_PORT', /^[0-9]{1,5}:[0-9]{1,5}$/),
    env: pairs,
    healthCmd: required(env, 'SERVICE_CONTAINER_HEALTH_CMD'),
    healthInterval: matching(required(env, 'SERVICE_CONTAINER_HEALTH_INTERVAL'), 'SERVICE_CONTAINER_HEALTH_INTERVAL', duration),
    healthTimeout: matching(required(env, 'SERVICE_CONTAINER_HEALTH_TIMEOUT'), 'SERVICE_CONTAINER_HEALTH_TIMEOUT', duration),
    healthRetries: matching(required(env, 'SERVICE_CONTAINER_HEALTH_RETRIES'), 'SERVICE_CONTAINER_HEALTH_RETRIES', /^[1-9][0-9]*$/),
  };
};

export const runArguments = (spec: ServiceSpec): string[] => [
  'run',
  '--detach',
  '--pull',
  'never',
  '--name',
  spec.name,
  '--publish',
  spec.port,
  ...spec.env.flatMap((pair) => ['--env', pair]),
  '--health-cmd',
  spec.healthCmd,
  '--health-interval',
  spec.healthInterval,
  '--health-timeout',
  spec.healthTimeout,
  '--health-retries',
  spec.healthRetries,
  spec.image,
];

export const lastMessage = (output: string): string => {
  const lines = output.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return lines.filter((line) => !line.includes('--help')).at(-1) ?? lines.at(-1) ?? '(no output)';
};

const logCommandOutput = (deps: ServiceDeps, output: string): void => {
  const token = randomBytes(16).toString('hex');
  deps.log(`::stop-commands::${token}\n${output}${output.endsWith('\n') ? '' : '\n'}::${token}::`);
};

const logFailedCommand = (deps: ServiceDeps, command: string, result: Pick<CommandResult, 'code' | 'output'>): void => {
  logCommandOutput(deps, `${command} exited with ${String(result.code)}:\n${result.output}`);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export const readPinnedPlatformImageIds = (
  reference: string,
  arch: NodeJS.Architecture,
  file: string | URL = new URL('../ci/service-images.json', import.meta.url),
): ReadonlySet<string> | undefined => {
  const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isRecord(manifest)) throw new Error('expected an object');
  if (!Object.hasOwn(manifest, reference)) return undefined;

  const platforms = manifest[reference];
  if (!isRecord(platforms) || !Object.hasOwn(platforms, 'amd64')) {
    throw new Error(`invalid image entry for ${reference}: expected an amd64 list`);
  }
  const platform = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : undefined;
  const ids = new Set<string>();
  for (const [key, values] of Object.entries(platforms)) {
    if ((key !== 'amd64' && key !== 'arm64') || !Array.isArray(values) || (key === 'amd64' && values.length === 0)) {
      throw new Error(`invalid platform ${key} for ${reference}`);
    }
    for (const id of values) {
      if (typeof id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(id)) {
        throw new Error(`invalid image id for ${reference} (${key})`);
      }
      if (key === platform) ids.add(id);
    }
  }
  return ids;
};

interface ContainerState {
  status: string;
  health: string | null;
  lastProbe: string | null;
}

export const parseContainerState = (output: string): ContainerState | null => {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value['Status'] !== 'string') return null;
  const health = value['Health'];
  if (!isRecord(health)) return { status: value['Status'], health: null, lastProbe: null };
  const probes = Array.isArray(health['Log']) ? health['Log'] : [];
  const last: unknown = probes.at(-1);
  return {
    status: value['Status'],
    health: typeof health['Status'] === 'string' ? health['Status'] : null,
    lastProbe: isRecord(last) && typeof last['Output'] === 'string' ? lastMessage(last['Output']) : null,
  };
};

const pullBudgetFailure = (image: string): StartResult => ({
  ok: false,
  infrastructure: false,
  problem: `Time budget is used up for ${image}`,
  lastMessage: 'skipping the pull attempt',
});

const pullImage = async (
  image: string,
  deps: ServiceDeps,
  maxAttempts = MAX_PULL_ATTEMPTS,
  remaining?: TimeRemaining,
): Promise<StartResult> => {
  for (let attempt = 1; ; attempt += 1) {
    const available = remaining?.();
    if (available !== undefined && available < MIN_JOB_PULL_TIME_MS) return pullBudgetFailure(image);
    const args = ['pull', image];
    const result = await (available === undefined ? deps.docker(args) : deps.docker(args, available));
    if (result.code === 0) return { ok: true, pullAttempts: attempt };
    const transient = isTransientPullFailure(result.output);
    if (!transient || attempt === maxAttempts) {
      logFailedCommand(deps, 'docker pull', result);
      return {
        ok: false,
        infrastructure: transient,
        problem: `could not pull ${image} after ${String(attempt)} attempt(s)${transient ? ' (registry throttling or a network error)' : ''}`,
        lastMessage: lastMessage(result.output),
      };
    }
    const wait = backoffDelayMs(attempt, deps.random);
    if (remaining !== undefined && remaining() < wait + MIN_JOB_PULL_TIME_MS) return pullBudgetFailure(image);
    logCommandOutput(deps, `docker pull failed with a transient error (attempt ${String(attempt)}/${String(maxAttempts)}): ${lastMessage(result.output)}; retrying in ${String(Math.round(wait / 1000))} s`);
    await deps.sleep(wait);
  }
};

const waitHealthy = async (spec: ServiceSpec, deps: ServiceDeps): Promise<StartResult | null> => {
  const deadline = deps.now() + HEALTH_WAIT_MS;
  let state: ContainerState | null = null;
  for (;;) {
    const inspected = await deps.docker(['inspect', '--format', '{{json .State}}', spec.name]);
    state = inspected.code === 0 ? parseContainerState(inspected.output) : null;
    if (state?.health === 'healthy') return null;
    if (state !== null && (state.health === 'unhealthy' || state.status === 'exited' || state.status === 'dead')) break;
    if (deps.now() >= deadline) break;
    await deps.sleep(HEALTH_POLL_MS);
  }
  const logs = await deps.docker(['logs', '--tail', '50', spec.name]);
  logCommandOutput(deps, logs.output);
  const observed = state === null ? 'unknown' : `${state.status}, health ${state.health ?? 'none'}`;
  return {
    ok: false,
    infrastructure: false,
    problem: `container ${spec.name} did not become healthy within ${String(HEALTH_WAIT_MS / 1000)} s (state: ${observed})`,
    lastMessage: state?.lastProbe ?? lastMessage(logs.output),
  };
};

const cacheWarning = (deps: ServiceDeps, message: string): void => {
  deps.log(`::warning title=Service container cache::${annotation(message)}`);
};

interface CacheDiagnostics {
  warn: typeof cacheWarning;
  keyFamily: 'service-image-v…' | 'job-images-v…';
}

const unusableCache = (deps: ServiceDeps, { warn, keyFamily }: CacheDiagnostics, name: string, check: string, reason: string): void => {
  warn(deps, `The cached image for ${name} was unusable (${check}): ${reason}. Raise the cache generation for the ${keyFamily} keys in .github/actions/service-container/action.yml to retire the entry.`);
};

const warnCacheBudgetUsedUp = (deps: ServiceDeps, warn: typeof cacheWarning, name: string): undefined => {
  warn(deps, `Time budget is used up for ${name}; skipping the cached image.`);
  return undefined;
};

const inspectImage = (image: string, deps: ServiceDeps, timeoutMs = DOCKER_IMAGE_METADATA_TIMEOUT_MS): Promise<CommandResult> =>
  deps.docker(['image', 'inspect', '--format', '{{.Id}}', image], timeoutMs);

type ArchivePath = { kind: 'missing' | 'file' } | { kind: 'unusable'; problem: string };

type ArchiveRead = { ok: true; output: string } | { ok: false; problem: string };

const archivePathStatus = (file: string): ArchivePath => {
  try {
    const stats = lstatSync(file, { throwIfNoEntry: false });
    if (stats === undefined) return { kind: 'missing' };
    if (stats.isFile()) return { kind: 'file' };
    const kind = stats.isDirectory() ? 'a directory'
      : stats.isSymbolicLink() ? 'a symbolic link'
      : stats.isFIFO() ? 'a FIFO'
      : stats.isSocket() ? 'a socket' : 'not a regular file';
    return { kind: 'unusable', problem: `image.tar is ${kind}` };
  } catch (cause) {
    return { kind: 'unusable', problem: `could not check image.tar: ${errorMessage(cause)}` };
  }
};

const readArchive = (file: string, deps: ServiceDeps, member?: 'manifest.json' | 'index.json'): Promise<ArchiveRead> =>
  new Promise((resolve) => {
    const args = member === undefined ? ['-tf', file] : ['-xOf', file, member];
    const timeout = deps.archiveTimeoutMs ?? ARCHIVE_READ_TIMEOUT_MS;
    execFile('tar', args, { maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ ok: true, output: stdout });
        return;
      }
      logFailedCommand(deps, 'tar', {
        code: typeof error.code === 'number' ? error.code : 1,
        output: stderr || error.message,
      });
      const reason = error.killed && error.signal === 'SIGKILL'
        ? `read timed out after ${String(timeout / 1000)} seconds`
        : stderr.split('\n').map((line) => line.trim()).find((line) =>
          line !== '' && line !== 'tar: Exiting with failure status due to previous errors',
        ) ?? error.message.split('\n')[0] ?? 'unknown error';
      const operation = member === undefined ? 'list archive members' : `read ${member}`;
      resolve({ ok: false, problem: `tar could not ${operation}: ${reason}` });
    });
  });

const archiveManifestProblem = (output: string): string | undefined => {
  let manifest: unknown;
  try {
    manifest = JSON.parse(output);
  } catch (cause) {
    return `invalid manifest.json: ${errorMessage(cause)}`;
  }
  if (!Array.isArray(manifest) || manifest.length !== 1 || !isRecord(manifest[0])) {
    return 'manifest.json must describe exactly one image';
  }
  const tags = manifest[0]['RepoTags'];
  if (tags === undefined || tags === null || (Array.isArray(tags) && tags.length === 0)) return undefined;
  return 'manifest.json must not include repository tags';
};

const archiveIndexProblem = (output: string): string | undefined => {
  let index: unknown;
  try {
    index = JSON.parse(output);
  } catch (cause) {
    return `invalid index.json: ${errorMessage(cause)}`;
  }
  if (!isRecord(index) || !Array.isArray(index['manifests'])) return 'index.json must contain a manifests array';
  const named = index['manifests'].some((entry: unknown) => {
    const annotations = isRecord(entry) ? entry['annotations'] : undefined;
    return isRecord(annotations) && (Object.hasOwn(annotations, 'io.containerd.image.name')
      || Object.hasOwn(annotations, 'org.opencontainers.image.ref.name'));
  });
  return named ? 'index.json must not include image names' : undefined;
};

const checkArchive = async (
  file: string,
  deps: ServiceDeps,
  remaining?: TimeRemaining,
): Promise<string | typeof CACHE_BUDGET_USED_UP | undefined> => {
  const read = async (member?: 'manifest.json' | 'index.json'): Promise<ArchiveRead | typeof CACHE_BUDGET_USED_UP> =>
    remaining !== undefined && remaining() < (deps.archiveTimeoutMs ?? ARCHIVE_READ_TIMEOUT_MS)
      ? CACHE_BUDGET_USED_UP : readArchive(file, deps, member);
  const listing = await read();
  if (listing === CACHE_BUDGET_USED_UP) return listing;
  if (!listing.ok) return listing.problem;
  const members = listing.output.replace(/\n$/, '').split('\n');
  const invalid = members.find((name) => name === '' || name.startsWith('/') || name.startsWith('./') || name.split('/').includes('..'));
  if (invalid !== undefined) return `invalid archive member name ${JSON.stringify(invalid)}`;
  if (members.filter((name) => name === 'manifest.json').length !== 1) return 'archive must contain exactly one manifest.json';
  const indexCount = members.filter((name) => name === 'index.json').length;
  if (indexCount > 1) return 'archive must not contain more than one index.json';

  const manifest = await read('manifest.json');
  if (manifest === CACHE_BUDGET_USED_UP) return manifest;
  if (!manifest.ok) return manifest.problem;
  const problem = archiveManifestProblem(manifest.output);
  if (problem !== undefined || indexCount === 0) return problem;

  const index = await read('index.json');
  if (index === CACHE_BUDGET_USED_UP) return index;
  return index.ok ? archiveIndexProblem(index.output) : index.problem;
};

const findAcceptedImage = async (
  acceptedIds: ReadonlySet<string>,
  deps: ServiceDeps,
  remaining: TimeRemaining,
): Promise<{ id: string } | { id?: undefined; failures: CommandResult[] } | typeof CACHE_BUDGET_USED_UP> => {
  const failures: CommandResult[] = [];
  for (const id of acceptedIds) {
    if (remaining() < DOCKER_IMAGE_METADATA_TIMEOUT_MS) return CACHE_BUDGET_USED_UP;
    const inspected = await inspectImage(id, deps);
    if (inspected.code === 0 && inspected.output.trim() === id) return { id };
    failures.push(inspected);
  }
  return { failures };
};

const listImageRows = async (deps: ServiceDeps): Promise<ReadonlySet<string> | undefined> => {
  const result = await deps.docker(
    ['image', 'ls', '--all', '--no-trunc', '--format', '{{.Repository}}\t{{.Tag}}\t{{.Digest}}\t{{.ID}}'],
    DOCKER_IMAGE_METADATA_TIMEOUT_MS,
  );
  if (result.code !== 0) {
    logFailedCommand(deps, 'docker image ls', result);
    return undefined;
  }
  const rows = result.stdout.split(/\r?\n/).filter(Boolean);
  if (rows.some((row) => row.split('\t').length !== 4)) {
    logCommandOutput(deps, `docker image ls returned an unexpected listing:\n${result.output}`);
    return undefined;
  }
  return new Set(rows);
};

interface NamedImageRow {
  name: string;
  id: string;
  tagged: boolean;
}

const imageRowName = (row: string): NamedImageRow | 'unnamed' | 'unaddressable' => {
  const [repository = '', tag = '', digest = '', id = ''] = row.split('\t');
  if (repository === '<none>') return 'unnamed';
  if (repository === '' || repository.startsWith('-')) return 'unaddressable';
  if (tag !== '' && tag !== '<none>') return { name: `${repository}:${tag}`, id, tagged: true };
  if (digest !== '' && digest !== '<none>') return { name: `${repository}@${digest}`, id, tagged: false };
  return 'unaddressable';
};

const removeNewImageNames = async (
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  deps: ServiceDeps,
  remaining: TimeRemaining,
): Promise<string | undefined> => {
  const previousIds = new Map<string, string[]>();
  for (const row of before) {
    const image = imageRowName(row);
    if (typeof image === 'string') continue;
    const ids = previousIds.get(image.name);
    if (ids === undefined) previousIds.set(image.name, [image.id]);
    else ids.push(image.id);
  }

  const names = new Map<string, NamedImageRow>();
  let unaddressable = 0;
  for (const row of after) {
    if (before.has(row)) continue;
    const image = imageRowName(row);
    if (image === 'unaddressable') unaddressable += 1;
    else if (image !== 'unnamed' && previousIds.get(image.name)?.includes(image.id) !== true) names.set(image.name, image);
  }

  const count = names.size + unaddressable;
  if (count === 0) return undefined;
  let removed = 0;
  let moved = 0;
  let restored = 0;
  for (const { name, tagged } of names.values()) {
    const previousId = previousIds.get(name)?.at(-1);
    if (previousId !== undefined) moved += 1;
    const available = remaining();
    const removalBudget = previousId !== undefined && tagged ? Math.floor(available / 2) : available;
    const removalTimeout = Math.min(removalBudget, DOCKER_IMAGE_METADATA_TIMEOUT_MS);
    if (removalTimeout === 0) continue;
    const result = await deps.docker(['image', 'rm', name], removalTimeout);
    if (result.code === 0) removed += 1;
    else logFailedCommand(deps, 'docker image rm', result);

    if (previousId === undefined || !tagged) continue;
    const retagTimeout = Math.min(remaining(), DOCKER_IMAGE_METADATA_TIMEOUT_MS);
    if (retagTimeout === 0) continue;
    const retagged = await deps.docker(['tag', previousId, name], retagTimeout);
    if (retagged.code === 0) restored += 1;
    else logFailedCommand(deps, 'docker tag', retagged);
  }
  const restoration = moved === 0 ? '' : `; restored ${String(restored)} of ${String(moved)} moved names`;
  return `the archive registered ${String(count)} new image name${count === 1 ? '' : 's'}; removed ${String(removed)} of ${String(count)}${restoration}`;
};

const loadCachedImage = async (
  name: string,
  cache: ImageCache,
  acceptedIds: ReadonlySet<string>,
  deps: ServiceDeps,
  remaining: TimeRemaining,
  diagnostics: CacheDiagnostics = { warn: cacheWarning, keyFamily: 'service-image-v…' },
): Promise<string | undefined> => {
  if (remaining() < (deps.archiveTimeoutMs ?? ARCHIVE_READ_TIMEOUT_MS)) {
    return warnCacheBudgetUsedUp(deps, diagnostics.warn, name);
  }
  const pathStatus = archivePathStatus(cache.file);
  if (pathStatus.kind !== 'file') {
    unusableCache(deps, diagnostics, name, 'archive', pathStatus.kind === 'unusable' ? pathStatus.problem : 'image.tar is missing');
    return undefined;
  }
  const problem = await checkArchive(cache.file, deps, remaining);
  if (problem === CACHE_BUDGET_USED_UP) return warnCacheBudgetUsedUp(deps, diagnostics.warn, name);
  if (problem !== undefined) {
    unusableCache(deps, diagnostics, name, 'archive', problem);
    return undefined;
  }
  if (remaining() < DOCKER_IMAGE_METADATA_TIMEOUT_MS) return warnCacheBudgetUsedUp(deps, diagnostics.warn, name);
  const before = await listImageRows(deps);
  if (before === undefined) {
    unusableCache(deps, diagnostics, name, 'docker image ls', 'could not list images before loading the archive');
    return undefined;
  }
  if (remaining() < LOAD_RESERVATION_MS) return warnCacheBudgetUsedUp(deps, diagnostics.warn, name);
  const loaded = await deps.docker(['load', '--input', cache.file], deps.dockerCacheTimeoutMs ?? DOCKER_CACHE_TIMEOUT_MS)
    .catch((cause: unknown): CommandResult => ({ code: 1, output: errorMessage(cause), stdout: '' }));
  if (loaded.code !== 0) logFailedCommand(deps, 'docker load', loaded);
  const after = await listImageRows(deps);
  const namesProblem = after === undefined ? undefined : await removeNewImageNames(before, after, deps, remaining);
  if (loaded.code !== 0) {
    const reason = lastMessage(loaded.output);
    unusableCache(deps, diagnostics, name, 'docker load', namesProblem === undefined ? reason : `${reason}; ${namesProblem}`);
    return undefined;
  }
  if (after === undefined) {
    unusableCache(deps, diagnostics, name, 'docker image ls', 'could not list images after loading the archive; new image names could not be checked or removed');
    return undefined;
  }
  if (namesProblem !== undefined) {
    unusableCache(deps, diagnostics, name, 'docker load', namesProblem);
    return undefined;
  }

  const accepted = await findAcceptedImage(acceptedIds, deps, remaining);
  if (accepted === CACHE_BUDGET_USED_UP) return warnCacheBudgetUsedUp(deps, diagnostics.warn, name);
  if (accepted.id !== undefined) return accepted.id;
  const reasons = new Set<string>();
  for (const inspected of accepted.failures) {
    if (inspected.code !== 0) logFailedCommand(deps, 'docker image inspect', inspected);
    reasons.add(inspected.code === 0
      ? `image id ${inspected.output.trim() || '(no output)'} is not accepted`
      : lastMessage(inspected.output));
  }
  unusableCache(deps, diagnostics, name, 'docker image inspect', `no accepted image id was found (${[...reasons].join('; ')})`);
  return undefined;
};

const saveCachedImage = async (
  name: string,
  cache: ImageCache,
  id: string,
  deps: ServiceDeps,
  warn = cacheWarning,
  remaining?: TimeRemaining,
): Promise<boolean> => {
  try {
    const directory = dirname(cache.file);
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    const result = await deps.docker(['save', '--output', cache.file, id], deps.dockerCacheTimeoutMs ?? DOCKER_CACHE_TIMEOUT_MS);
    if (result.code !== 0) {
      logFailedCommand(deps, 'docker save', result);
      warn(deps, `${name} could not write image cache: ${lastMessage(result.output)}`);
      return false;
    }
    const problem = await checkArchive(cache.file, deps, remaining);
    if (problem === CACHE_BUDGET_USED_UP) return false;
    if (problem !== undefined) {
      warn(deps, `The saved archive failed its check for ${name}: ${problem}; not cached.`);
      return false;
    }
    if (cache.outputFile !== undefined && cache.outputFile !== '') appendFileSync(cache.outputFile, 'saved=true\n');
    return true;
  } catch (cause) {
    warn(deps, `${name} could not write image cache: ${errorMessage(cause)}`);
    return false;
  }
};

const verifyPulledImage = async (
  image: string,
  acceptedIds: ReadonlySet<string> | undefined,
  deps: ServiceDeps,
  label: string,
  warn = cacheWarning,
  timeoutMs = DOCKER_IMAGE_METADATA_TIMEOUT_MS,
): Promise<string | undefined> => {
  const inspected = await inspectImage(image, deps, timeoutMs);
  if (inspected.code !== 0) logFailedCommand(deps, 'docker image inspect', inspected);
  const id = inspected.output.trim();
  const reported = inspected.code === 0 ? id || '(no output)' : `(${lastMessage(inspected.output)})`;
  logCommandOutput(deps, `${label} image id ${annotation(reported)}`);
  if (inspected.code === 0 && acceptedIds?.has(id) === true) return id;

  const reason = acceptedIds === undefined ? 'reference not listed'
    : inspected.code !== 0 ? 'docker image inspect failed' : 'id not accepted on this runner';
  warn(deps, `${image} reported image id ${reported} (${reason}). Update ${imageIdsPath} with the expected ids for this reference.`);
  return undefined;
};

const acceptedServiceImageIds = (image: string, digest: string, arch: NodeJS.Architecture): ReadonlySet<string> | undefined => {
  const platformIds = readPinnedPlatformImageIds(image, arch);
  return platformIds === undefined ? undefined : new Set([...platformIds, `sha256:${digest.toLowerCase()}`]);
};

const warmServiceCache = async (env: Env, deps: ServiceDeps): Promise<number> => {
  let warned = false;
  const warn: typeof cacheWarning = (logger, message) => {
    if (warned) return;
    warned = true;
    cacheWarning(logger, `${message} The jobs will pull the image themselves.`);
  };
  try {
    const name = matching(required(env, 'SERVICE_CONTAINER_NAME'), 'SERVICE_CONTAINER_NAME', /^[a-z0-9][a-z0-9_.-]*$/);
    if (env['SERVICE_CONTAINER_CACHE_HIT'] === 'true') {
      deps.log(`service-container: ${name} cache entry present`);
      return 0;
    }
    const image = required(env, 'SERVICE_CONTAINER_IMAGE');
    const digest = pinnedReference.exec(image)?.[1];
    if (digest === undefined) throw new Error('SERVICE_CONTAINER_IMAGE must include an @sha256: digest with 64 hexadecimal characters');
    const directory = required(env, 'SERVICE_CONTAINER_CACHE_DIR');
    const cache = { file: join(directory, 'image.tar'), hit: false, outputFile: required(env, 'GITHUB_OUTPUT') };
    const acceptedIds = acceptedServiceImageIds(image, digest, process.arch);
    const remaining = timeRemaining(deps, deps.now() + WARM_SERVICE_BUDGET_MS);
    const pulled = await pullImage(image, deps, MAX_PULL_ATTEMPTS, remaining);
    if (!pulled.ok) {
      warn(deps, `${pulled.problem}: ${pulled.lastMessage}.`);
      return 0;
    }
    const budgetProblem = `Time budget is used up for ${name}; the cache entry was not saved.`;
    const verifyTimeout = Math.min(remaining(), DOCKER_IMAGE_METADATA_TIMEOUT_MS);
    if (verifyTimeout === 0) {
      warn(deps, budgetProblem);
      return 0;
    }
    const id = await verifyPulledImage(image, acceptedIds, deps, `service-container: ${name}`, warn, verifyTimeout);
    if (id !== undefined && (remaining() < SAVE_RESERVATION_MS || !await saveCachedImage(name, cache, id, deps, warn, remaining))) {
      warn(deps, budgetProblem);
    }
  } catch (cause) {
    warn(deps, `Warm-up skipped: ${errorMessage(cause)}.`);
  }
  return 0;
};

export const startServiceContainer = async (
  spec: ServiceSpec,
  deps: ServiceDeps,
  cache?: ImageCache,
  arch = process.arch,
): Promise<StartResult> => {
  const remaining = timeRemaining(deps, deps.now() + CACHE_BUDGET_MS);
  const digest = pinnedReference.exec(spec.image)?.[1];
  if (digest === undefined) {
    return {
      ok: false,
      infrastructure: false,
      problem: 'invalid SERVICE_CONTAINER_IMAGE',
      lastMessage: 'expected an @sha256: digest with 64 hexadecimal characters',
    };
  }
  let acceptedIds: ReadonlySet<string> | undefined | null;
  try {
    acceptedIds = acceptedServiceImageIds(spec.image, digest, arch);
  } catch (cause) {
    cacheWarning(deps, `Cannot use ${imageIdsPath}: ${errorMessage(cause)}. Pulling without the cache.`);
    acceptedIds = null;
  }
  const present = cache !== undefined && acceptedIds != null
    ? await findAcceptedImage(acceptedIds, deps, remaining)
    : undefined;
  if (present === CACHE_BUDGET_USED_UP) warnCacheBudgetUsedUp(deps, cacheWarning, spec.name);
  const presentId = present === CACHE_BUDGET_USED_UP ? undefined : present?.id;
  const loadedId = present !== CACHE_BUDGET_USED_UP && presentId === undefined && cache?.hit === true && acceptedIds != null
    ? await loadCachedImage(spec.name, cache, acceptedIds, deps, remaining)
    : undefined;
  let pulledId: string | undefined;
  let pullAttempts = 0;
  if (presentId !== undefined) {
    deps.log(`service-container: ${spec.name} already present`);
  } else if (loadedId !== undefined) {
    deps.log(`service-container: ${spec.name} from cache`);
  } else {
    const pulled = await pullImage(spec.image, deps);
    if (!pulled.ok) return pulled;
    pullAttempts = pulled.pullAttempts;
    deps.log(`service-container: ${spec.name} pulled (attempt ${String(pullAttempts)})`);
    if (acceptedIds !== null) pulledId = await verifyPulledImage(spec.image, acceptedIds, deps, `service-container: ${spec.name}`);
  }
  const args = runArguments({ ...spec, image: presentId ?? loadedId ?? pulledId ?? spec.image });
  const started = await deps.docker(args);
  if (started.code !== 0) {
    logFailedCommand(deps, 'docker run', started);
    return {
      ok: false,
      infrastructure: false,
      problem: `could not start container ${spec.name}`,
      lastMessage: lastMessage(started.output),
    };
  }
  const healthFailure = await waitHealthy(spec, deps);
  if (healthFailure !== null) return healthFailure;

  deps.log(`${spec.name} is healthy, published on localhost as ${spec.port} (${spec.image})`);
  if (cache !== undefined && !cache.hit && pulledId !== undefined) await saveCachedImage(spec.name, cache, pulledId, deps);
  return { ok: true, pullAttempts };
};

const annotation = (value: string): string =>
  value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

const configErrorAnnotation = (message: string): string => `::error title=service-container::${annotation(message)}`;

export const failureAnnotation = (failure: StartFailure): string =>
  failure.infrastructure
    ? `::error title=CI infrastructure::${annotation(
      `CI infrastructure failure (image pull), not a test failure: ${failure.problem}. Last message: ${failure.lastMessage}`,
    )}`
    : `::error title=Service container::${annotation(
      `Service container failure: ${failure.problem}. Last message: ${failure.lastMessage}. If this pull request changed the image reference, the container environment or the health command, check them.`,
    )}`;

const runDocker = (args: string[], timeoutMs?: number): Promise<CommandResult> =>
  new Promise((resolve) => {
    const child = spawn('docker', args);
    let output = '';
    let stdout = '';
    let timeoutReason: string | undefined;
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      timeoutReason = `docker ${args[0] ?? ''} timed out after ${String(timeoutMs / 1000)} seconds`;
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    const finish = (code: number, commandOutput: string): void => {
      clearTimeout(timer);
      resolve(timeoutReason === undefined
        ? { code, output: commandOutput, stdout }
        : { code: 1, output: [commandOutput.trimEnd(), timeoutReason].filter(Boolean).join('\n'), stdout });
    };
    child.stdout.on('data', (chunk) => {
      const text = String(chunk);
      stdout += text;
      output += text;
    });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    child.once('error', (error) => finish(1, `${output}${String(error)}`));
    child.once('close', (code) => finish(code ?? 1, output));
  });

const commandDeps: ServiceDeps = {
  docker: runDocker,
  sleep: async (milliseconds) => { await delay(milliseconds); },
  now: () => performance.now(),
  random: Math.random,
  log: (line) => { process.stdout.write(`${line}\n`); },
};

const jobImageWarning = (deps: ServiceDeps, message: string): void => {
  deps.log(`::warning title=Job image cache::${annotation(message)}`);
};

const isPinnedJobImageList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((image: unknown) => typeof image === 'string' && pinnedJobReference.test(image));

const readJobImages = (env: Env, deps: ServiceDeps): string[] => {
  try {
    const manifest: unknown = JSON.parse(readFileSync(new URL('../ci/job-images.json', import.meta.url), 'utf8'));
    if (!isRecord(manifest)) throw new Error('expected an object');
    const jobId = env['SERVICE_CONTAINER_JOB_IMAGES_JOB'] || env['GITHUB_JOB'];
    let images: string[] = [];
    for (const [job, list] of Object.entries(manifest)) {
      if (!isPinnedJobImageList(list)) throw new Error(`expected a list of pinned image references for ${job}`);
      if (job === jobId) images = list;
    }
    return images;
  } catch (cause) {
    jobImageWarning(deps, `Cannot use ${jobImagesPath}: ${errorMessage(cause)}.`);
    return [];
  }
};

const writeOutput = (env: Env, output: string): void => {
  appendFileSync(required(env, 'GITHUB_OUTPUT'), output);
};

const planActionMode = (env: Env): void => {
  const mode = parseMode(env);
  const jobImagesOnly = Boolean(env['SERVICE_CONTAINER_JOB_IMAGES_JOB'])
    && !env['SERVICE_CONTAINER_NAME'] && !env['SERVICE_CONTAINER_IMAGE'];
  if (mode === undefined) {
    if (!jobImagesOnly) throw new Error(modeError);
    return;
  }
  writeOutput(env, `mode=${mode}\nservice=${String(mode === 'start' || !jobImagesOnly)}\n`);
};

const planJobImages = (env: Env, deps: ServiceDeps): void => {
  const images = readJobImages(env, deps);
  const key = images.length === 0 ? '' : `key=${createHash('sha256').update(images.join('\n')).digest('hex').slice(0, 16)}\n`;
  writeOutput(env, `count=${String(images.length)}\n${key}`);
};

const acceptedJobImageIds = (image: string, deps: ServiceDeps): ReadonlySet<string> | undefined => {
  try {
    const ids = readPinnedPlatformImageIds(image, process.arch);
    if (ids !== undefined && ids.size > 0) return ids;
    jobImageWarning(deps, `No image ids for ${image} on this runner in ${imageIdsPath}; the job will pull it itself.`);
  } catch (cause) {
    jobImageWarning(deps, `Cannot verify ${image} using ${imageIdsPath}: ${errorMessage(cause)}. The job will pull it itself.`);
  }
  return undefined;
};

const resetJobImagesDirectory = (directory: string, deps: ServiceDeps): boolean => {
  try {
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    return true;
  } catch (cause) {
    jobImageWarning(deps, `Could not reset the job images directory: ${errorMessage(cause)}. Job images will not be saved.`);
    return false;
  }
};

const jobArchiveDirectoryProblem = (file: string): string | undefined => {
  try {
    const stats = lstatSync(dirname(file), { throwIfNoEntry: false });
    if (stats === undefined) return 'image.tar is missing';
    if (stats.isDirectory()) return undefined;
    return stats.isSymbolicLink() ? 'the index directory is a symbolic link' : 'the index path is not a directory';
  } catch (cause) {
    return `could not check the index directory: ${errorMessage(cause)}`;
  }
};

const prepareJobImage = async (
  image: string,
  cache: ImageCache & { writable: boolean },
  deps: ServiceDeps,
  remaining: TimeRemaining,
  warm: boolean,
): Promise<boolean> => {
  const acceptedIds = acceptedJobImageIds(image, deps);
  if (acceptedIds === undefined) return false;

  const label = `job-image: ${image}`;
  const present = warm ? undefined : await findAcceptedImage(acceptedIds, deps, remaining);
  if (present !== undefined && present !== CACHE_BUDGET_USED_UP && present.id !== undefined) {
    deps.log(`${label} already present`);
    return false;
  }
  const diagnostics: CacheDiagnostics = { warn: jobImageWarning, keyFamily: 'job-images-v…' };
  if (cache.hit) {
    if (present === CACHE_BUDGET_USED_UP) {
      warnCacheBudgetUsedUp(deps, jobImageWarning, image);
    } else {
      const problem = jobArchiveDirectoryProblem(cache.file);
      if (problem !== undefined) {
        unusableCache(deps, diagnostics, image, 'archive', problem);
      } else if (await loadCachedImage(image, cache, acceptedIds, deps, remaining, diagnostics) !== undefined) {
        deps.log(`${label} from cache`);
        return false;
      }
    }
  }

  const result = await pullImage(image, deps, 2, remaining);
  if (!result.ok) {
    jobImageWarning(deps, `${result.problem}: ${result.lastMessage}. The job will pull it itself.`);
    return false;
  }
  const verifyTimeout = Math.min(remaining(), DOCKER_IMAGE_METADATA_TIMEOUT_MS);
  if (verifyTimeout === 0) return false;
  const id = await verifyPulledImage(image, acceptedIds, deps, label, jobImageWarning, verifyTimeout);
  if (id === undefined) return false;
  deps.log(`${label} pulled`);
  return cache.writable && remaining() >= SAVE_RESERVATION_MS
    && await saveCachedImage(image, cache, id, deps, jobImageWarning, remaining);
};

const loadJobImages = async (env: Env, deps: ServiceDeps, remaining: TimeRemaining, mode: Mode): Promise<void> => {
  const hit = env['SERVICE_CONTAINER_JOB_IMAGES_HIT'] === 'true';
  const warm = mode === 'warm';
  if (warm && hit) return;
  const images = readJobImages(env, deps);
  if (images.length === 0) return;
  const directory = required(env, 'SERVICE_CONTAINER_JOB_IMAGES_DIR');
  const writable = !hit && resetJobImagesDirectory(directory, deps);
  let saved = 0;
  for (const [index, image] of images.entries()) {
    const cache = { file: join(directory, String(index), 'image.tar'), hit, writable, outputFile: undefined };
    try {
      if (await prepareJobImage(image, cache, deps, remaining, warm)) saved += 1;
    } catch (cause) {
      jobImageWarning(deps, `Could not prepare ${image}: ${errorMessage(cause)}. The job will pull it itself.`);
    }
  }
  if (writable && saved === images.length) writeOutput(env, 'saved=true\n');
};

const runJobImages = async (command: 'job-images-plan' | 'job-images-load', env: Env, deps: ServiceDeps): Promise<void> => {
  try {
    const mode = parseMode(env);
    if (mode === undefined) {
      deps.log(configErrorAnnotation(modeError));
      if (command === 'job-images-plan') writeOutput(env, 'count=0\n');
    } else if (command === 'job-images-plan') {
      planJobImages(env, deps);
    } else {
      await loadJobImages(env, deps, timeRemaining(deps, CACHE_BUDGET_MS), mode);
    }
  } catch (cause) {
    jobImageWarning(deps, `Job image cache skipped: ${errorMessage(cause)}. The job will pull its images itself.`);
  }
};

export const main = async (env: Env, options: Pick<ServiceDeps, 'dockerCacheTimeoutMs'> = {}): Promise<number> => {
  const mode = parseMode(env);
  if (mode === undefined) throw new Error(modeError);
  if (mode === 'warm') return warmServiceCache(env, { ...commandDeps, ...options });
  const spec = parseServiceSpec(env);
  const directory = env['SERVICE_CONTAINER_CACHE_DIR'];
  const cache = directory === undefined || directory === '' ? undefined : {
    file: join(directory, 'image.tar'),
    hit: env['SERVICE_CONTAINER_CACHE_HIT'] === 'true',
    outputFile: env['GITHUB_OUTPUT'],
  };
  const result = await startServiceContainer(spec, { ...commandDeps, ...options }, cache);
  if (!result.ok) {
    process.stdout.write(`${failureAnnotation(result)}\n`);
    return 1;
  }
  return 0;
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

const runCommand = async (command: string | undefined, env: Env): Promise<number> => {
  if (command === 'action-mode') {
    planActionMode(env);
    return 0;
  }
  if (command === 'job-images-plan' || command === 'job-images-load') {
    await runJobImages(command, env, commandDeps);
    return 0;
  }
  return main(env);
};

if (invokedDirectly) {
  runCommand(process.argv[2], process.env).then((code) => {
    process.exitCode = code;
  }, (cause: unknown) => {
    commandDeps.log(configErrorAnnotation(errorMessage(cause)));
    process.exitCode = 1;
  });
}
