import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

type Env = Readonly<Record<string, string | undefined>>;

export interface CommandResult {
  code: number;
  output: string;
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
  docker: (args: string[]) => Promise<CommandResult>;
  sleep: (milliseconds: number) => Promise<void>;
  now: () => number;
  random: () => number;
  log: (line: string) => void;
}

interface ImageCache {
  file: string;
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

export const isTransientPullFailure = (output: string): boolean =>
  /toomanyrequests|Rate exceeded|TLS handshake timeout|unexpected EOF|connection reset/i.test(output);

export const backoffDelayMs = (attempt: number, random: () => number): number =>
  Math.min(2000 * 2 ** (attempt - 1), 30_000) + Math.floor(random() * 1000);

const required = (env: Env, key: string): string => {
  const value = env[key]?.trim() ?? '';
  if (value === '') throw new Error(`service-container: ${key} is not set`);
  return value;
};

const matching = (value: string, key: string, pattern: RegExp): string => {
  if (!pattern.test(value)) throw new Error(`service-container: ${key} "${value}" must match ${String(pattern)}`);
  return value;
};

const duration = /^[1-9][0-9]*(ms|s|m)$/;
const pinnedReference = /^[^@\s]+@sha256:([0-9a-fA-F]{64})$/;
const imageIdsPath = 'app/ci/service-images.json';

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

const logFailedCommand = (deps: ServiceDeps, args: string[], result: CommandResult): void => {
  deps.log(`docker ${args[0] ?? ''} exited with ${String(result.code)}:\n${result.output}`);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readAcceptedImageIds = (reference: string, digest: string, arch: NodeJS.Architecture): ReadonlySet<string> | undefined => {
  const url = new URL('../ci/service-images.json', import.meta.url);
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(url, 'utf8'));
  } catch (cause) {
    throw new Error(`service-container: cannot read ${imageIdsPath}`, { cause });
  }
  if (!isRecord(manifest)) throw new Error(`service-container: invalid ${imageIdsPath}: expected an object`);

  const platform = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : undefined;
  const ids = new Set([digest]);
  for (const [image, platforms] of Object.entries(manifest)) {
    if (!pinnedReference.test(image) || !isRecord(platforms)) {
      throw new Error(`service-container: invalid image entry ${image} in ${imageIdsPath}`);
    }
    for (const [key, values] of Object.entries(platforms)) {
      if ((key !== 'amd64' && key !== 'arm64') || !Array.isArray(values)) {
        throw new Error(`service-container: invalid platform ${key} for ${image} in ${imageIdsPath}`);
      }
      for (const id of values) {
        if (typeof id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(id)) {
          throw new Error(`service-container: invalid image id for ${image} (${key}) in ${imageIdsPath}`);
        }
        if (image === reference && key === platform) ids.add(id);
      }
    }
  }
  return Object.hasOwn(manifest, reference) ? ids : undefined;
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

const pullImage = async (spec: ServiceSpec, deps: ServiceDeps): Promise<StartResult> => {
  for (let attempt = 1; ; attempt += 1) {
    const args = ['pull', spec.image];
    const result = await deps.docker(args);
    if (result.code === 0) return { ok: true, pullAttempts: attempt };
    const transient = isTransientPullFailure(result.output);
    if (!transient || attempt === MAX_PULL_ATTEMPTS) {
      logFailedCommand(deps, args, result);
      return {
        ok: false,
        infrastructure: transient,
        problem: `could not pull ${spec.image} after ${String(attempt)} attempt(s)${transient ? ' (registry throttling or a network error)' : ''}`,
        lastMessage: lastMessage(result.output),
      };
    }
    const wait = backoffDelayMs(attempt, deps.random);
    deps.log(`docker pull failed with a transient error (attempt ${String(attempt)}/${String(MAX_PULL_ATTEMPTS)}): ${lastMessage(result.output)}; retrying in ${String(Math.round(wait / 1000))} s`);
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
  deps.log(logs.output);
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

const unusableCache = (deps: ServiceDeps, name: string, command: string, reason: string): void => {
  cacheWarning(deps, `The cached image for ${name} was unusable (docker ${command}): ${reason}. Raise the cache generation in .github/actions/service-container/action.yml to retire the entry.`);
};

const inspectImage = async (image: string, deps: ServiceDeps): Promise<CommandResult> => {
  const args = ['image', 'inspect', '--format', '{{.Id}}', image];
  const result = await deps.docker(args);
  if (result.code !== 0) logFailedCommand(deps, args, result);
  return result;
};

const loadCachedImage = async (
  name: string,
  file: string,
  tag: string,
  acceptedIds: ReadonlySet<string>,
  deps: ServiceDeps,
): Promise<string | undefined> => {
  if (!existsSync(file)) return undefined;
  const args = ['load', '--input', file];
  const loaded = await deps.docker(args);
  if (loaded.code !== 0) {
    logFailedCommand(deps, args, loaded);
    unusableCache(deps, name, 'load', lastMessage(loaded.output));
    return undefined;
  }

  const inspected = await inspectImage(tag, deps);
  const id = inspected.output.trim();
  if (inspected.code === 0 && acceptedIds.has(id)) return id;
  const reason = inspected.code === 0 ? `image id ${id || '(no output)'} is not accepted` : lastMessage(inspected.output);
  unusableCache(deps, name, 'image inspect', reason);
  return undefined;
};

const saveCachedImage = async (name: string, cache: ImageCache, tag: string, deps: ServiceDeps): Promise<boolean> => {
  try {
    mkdirSync(dirname(cache.file), { recursive: true });
    const args = ['save', '--output', cache.file, tag];
    const result = await deps.docker(args);
    if (result.code !== 0) {
      logFailedCommand(deps, args, result);
      return false;
    }
    if (cache.outputFile !== undefined && cache.outputFile !== '') appendFileSync(cache.outputFile, 'saved=true\n');
    return true;
  } catch (cause) {
    deps.log(`service-container: ${name} could not write image cache: ${String(cause)}`);
    return false;
  }
};

const tagAndCacheImage = async (spec: ServiceSpec, tag: string, deps: ServiceDeps, cache?: ImageCache): Promise<boolean> => {
  const args = ['tag', spec.image, tag];
  const result = await deps.docker(args);
  if (result.code !== 0) {
    logFailedCommand(deps, args, result);
    return false;
  }
  return cache === undefined || await saveCachedImage(spec.name, cache, tag, deps);
};

const verifyPulledImage = async (spec: ServiceSpec, acceptedIds: ReadonlySet<string> | undefined, deps: ServiceDeps): Promise<string | undefined> => {
  const inspected = await inspectImage(spec.image, deps);
  const id = inspected.output.trim();
  const reported = inspected.code === 0 ? id || '(no output)' : `(${lastMessage(inspected.output)})`;
  deps.log(`service-container: ${spec.name} image id ${annotation(reported)}`);
  if (inspected.code === 0 && acceptedIds?.has(id) === true) return id;

  const reason = acceptedIds === undefined ? 'reference not listed'
    : inspected.code !== 0 ? 'docker image inspect failed' : 'id not accepted on this runner';
  cacheWarning(deps, `${spec.image} reported image id ${reported} (${reason}). Update ${imageIdsPath} with the expected ids for this reference.`);
  return undefined;
};

export const startServiceContainer = async (
  spec: ServiceSpec,
  deps: ServiceDeps,
  cache?: ImageCache,
  arch = process.arch,
): Promise<StartResult> => {
  const digest = pinnedReference.exec(spec.image)?.[1];
  if (digest === undefined) {
    return {
      ok: false,
      infrastructure: false,
      problem: 'invalid SERVICE_CONTAINER_IMAGE',
      lastMessage: 'expected an @sha256: digest with 64 hexadecimal characters',
    };
  }
  const acceptedIds = readAcceptedImageIds(spec.image, `sha256:${digest.toLowerCase()}`, arch);
  const localTag = `service-container/${spec.name}:${digest.slice(0, 16)}`;
  const loadedId = cache !== undefined && acceptedIds !== undefined
    ? await loadCachedImage(spec.name, cache.file, localTag, acceptedIds, deps)
    : undefined;
  let image = loadedId ?? spec.image;
  let pullAttempts = 0;
  if (loadedId !== undefined) {
    deps.log(`service-container: ${spec.name} from cache`);
  } else {
    const pulled = await pullImage(spec, deps);
    if (!pulled.ok) return pulled;
    pullAttempts = pulled.pullAttempts;
    deps.log(`service-container: ${spec.name} pulled (attempt ${String(pullAttempts)})`);
    const pulledId = await verifyPulledImage(spec, acceptedIds, deps);
    if (pulledId !== undefined && await tagAndCacheImage(spec, localTag, deps, cache)) image = pulledId;
  }
  const args = runArguments({ ...spec, image });
  const started = await deps.docker(args);
  if (started.code !== 0) {
    logFailedCommand(deps, args, started);
    return {
      ok: false,
      infrastructure: false,
      problem: `could not start container ${spec.name}`,
      lastMessage: lastMessage(started.output),
    };
  }
  return await waitHealthy(spec, deps) ?? { ok: true, pullAttempts };
};

const annotation = (value: string): string =>
  value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export const failureAnnotation = (failure: StartFailure): string =>
  failure.infrastructure
    ? `::error title=CI infrastructure::${annotation(
      `CI infrastructure failure (image pull), not a test failure: ${failure.problem}. Last message: ${failure.lastMessage}`,
    )}`
    : `::error title=Service container::${annotation(
      `Service container failure: ${failure.problem}. Last message: ${failure.lastMessage}. If this pull request changed the image reference, the container environment or the health command, check them.`,
    )}`;

const runDocker = (args: string[]): Promise<CommandResult> =>
  new Promise((resolve) => {
    const child = spawn('docker', args);
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    child.once('error', (error) => resolve({ code: 1, output: `${output}${String(error)}` }));
    child.once('close', (code) => resolve({ code: code ?? 1, output }));
  });

const main = async (env: Env): Promise<number> => {
  const spec = parseServiceSpec(env);
  const directory = env['SERVICE_CONTAINER_CACHE_DIR'];
  const cache = directory === undefined || directory === '' ? undefined : {
    file: join(directory, 'image.tar'),
    outputFile: env['GITHUB_OUTPUT'],
  };
  const result = await startServiceContainer(spec, {
    docker: runDocker,
    sleep: async (milliseconds) => { await delay(milliseconds); },
    now: Date.now,
    random: Math.random,
    log: (line) => { process.stdout.write(`${line}\n`); },
  }, cache);
  if (!result.ok) {
    process.stdout.write(`${failureAnnotation(result)}\n`);
    return 1;
  }
  process.stdout.write(`${spec.name} is healthy, published on localhost as ${spec.port} (${spec.image})\n`);
  return 0;
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main(process.env).then((code) => {
    process.exitCode = code;
  }, (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stdout.write(`::error title=service-container::${annotation(message)}\n`);
    process.exitCode = 1;
  });
}
