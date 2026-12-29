import type { CertificateAdmissionDirectory, Clock, PublicRateLimitRepository, TenantDomainRepository, TenantRepository } from './ports.js';

const POSITIVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 30_000;
const LOOKUP_WINDOW_MS = 60_000;
const LOOKUP_LIMIT = 120;
const LOOKUP_DEADLINE_MS = 2_000;
const CACHE_CAPACITY = 512;
const SNAPSHOT_REFRESH_MS = 30_000;
const SNAPSHOT_MAX_AGE_MS = 60_000;
const MAX_CONCURRENT_LOOKUPS = 4;
const MAX_QUEUED_LOOKUPS = 32;

interface AdmissionConfig {
  appBaseUrl: string;
  baseDomain: string;
  singleTenantMode: boolean;
}

interface AdmissionDeps {
  clock: Clock;
  buckets: Pick<PublicRateLimitRepository, 'claim'>;
  directory: CertificateAdmissionDirectory;
  logger: { error(message: string): void };
}

interface Snapshot {
  names: ReadonlySet<string>;
  readStartedAt: number;
  readOrder: number;
}

interface CachedAnswer {
  expiresAt: number;
  readOrder: number;
}

type LookupPhase = 'queue' | 'snapshot' | 'claim' | 'lookup';

type LookupOutcome = boolean | 'deadline';

interface CertificateAdmissionLookupTask {
  host: string;
  startedAt: number;
  resolve: (value: boolean) => void;
  active: boolean;
  settled: boolean;
  phase: LookupPhase;
  claimWindowEnd: number;
  timer: ReturnType<typeof setTimeout>;
}

type DeadlineResult<T> = { timedOut: true } | { timedOut: false; value: T };

const remember = (cache: Map<string, CachedAnswer>, host: string, answer: CachedAnswer, now: number): void => {
  for (const [name, cached] of cache) {
    if (cached.expiresAt <= now) cache.delete(name);
  }
  if (answer.expiresAt <= now) return;
  if (cache.size >= CACHE_CAPACITY) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(host, answer);
};

const withDeadline = async <T>(task: Promise<T>, timeoutMs: number): Promise<DeadlineResult<T>> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<DeadlineResult<T>>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), Math.max(0, timeoutMs));
  });
  try {
    return await Promise.race([
      task.then((value): DeadlineResult<T> => ({ timedOut: false, value })),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const createCertificateAdmission = (
  tenantDomains: Pick<TenantDomainRepository, 'findByDomain'>,
  tenants: Pick<TenantRepository, 'findBySlug'>,
  config: AdmissionConfig,
  deps: AdmissionDeps,
): ((host: string) => Promise<boolean>) => {
  const configuredHost = new URL(config.appBaseUrl).hostname.toLowerCase();
  const baseDomain = config.baseDomain.toLowerCase();
  const positives = new Map<string, CachedAnswer>();
  const negatives = new Map<string, CachedAnswer>();
  const pending = new Map<string, Promise<boolean>>();
  const queue: CertificateAdmissionLookupTask[] = [];
  let activeLookups = 0;
  let claimsSuppressedUntil = Number.NEGATIVE_INFINITY;
  let snapshot: Snapshot | undefined;
  let nextSnapshotRefreshAt = Number.NEGATIVE_INFINITY;
  let snapshotRefresh: Promise<void> | undefined;
  let lastReadOrder = 0;
  const now = () => Date.parse(deps.clock.nowIso());
  const startRead = (): number => {
    lastReadOrder += 1;
    return lastReadOrder;
  };

  const installSnapshot = (names: ReadonlySet<string>, readStartedAt: number, readOrder: number): void => {
    snapshot = { names, readStartedAt, readOrder };
    for (const [name, cached] of positives) {
      if (cached.readOrder < readOrder && !names.has(name)) positives.delete(name);
    }
  };

  const readSnapshotInOrder = async () => {
    const readOrder = startRead();
    return { readOrder, rows: await deps.directory.readSnapshot() };
  };

  const refreshSnapshot = (): Promise<void> => {
    if (snapshotRefresh !== undefined) return snapshotRefresh;
    const readStartedAt = now();
    if (readStartedAt < nextSnapshotRefreshAt) return Promise.resolve();
    nextSnapshotRefreshAt = readStartedAt + SNAPSHOT_REFRESH_MS;
    const refresh = (async () => {
      try {
        const result = await withDeadline(readSnapshotInOrder(), LOOKUP_DEADLINE_MS);
        if (result.timedOut || now() >= readStartedAt + LOOKUP_DEADLINE_MS) {
          deps.logger.error('[certificate-admission] snapshot refresh timed out');
          return;
        }
        const { readOrder, rows } = result.value;
        const names = new Set(rows.verifiedDomains.map((name) => name.toLowerCase()));
        if (!config.singleTenantMode) {
          for (const slug of rows.workspaceSlugs) names.add(`${slug}.${baseDomain}`.toLowerCase());
        }
        installSnapshot(names, readStartedAt, readOrder);
      } catch {
        deps.logger.error('[certificate-admission] snapshot refresh failed');
      } finally {
        snapshotRefresh = undefined;
      }
    })();
    snapshotRefresh = refresh;
    return refresh;
  };

  const snapshotAdmits = (host: string, at: number): boolean =>
    snapshot !== undefined && at < snapshot.readStartedAt + SNAPSHOT_MAX_AGE_MS && snapshot.names.has(host);

  const supersededBySnapshot = (host: string, readOrder: number): boolean =>
    snapshot !== undefined && readOrder < snapshot.readOrder && !snapshot.names.has(host);

  const suppressClaimsUntil = (windowEnd: number): void => {
    claimsSuppressedUntil = Math.max(claimsSuppressedUntil, windowEnd);
  };

  const deadlinePassed = (task: CertificateAdmissionLookupTask): boolean =>
    task.settled || now() >= task.startedAt + LOOKUP_DEADLINE_MS;

  const reportFailure = (task: CertificateAdmissionLookupTask, message: string): LookupOutcome => {
    if (deadlinePassed(task)) return 'deadline';
    deps.logger.error(`[certificate-admission] ${message}`);
    return false;
  };

  const pointLookup = async (host: string): Promise<boolean> => {
    const suffix = `.${baseDomain}`;
    const slug = !config.singleTenantMode && host.endsWith(suffix) ? host.slice(0, -suffix.length) : null;
    if (slug !== null && slug.length > 0 && !slug.includes('.')) return await tenants.findBySlug(slug) !== null;
    return (await tenantDomains.findByDomain(host))?.verified === true;
  };

  const claimLookup = async (task: CertificateAdmissionLookupTask): Promise<'granted' | LookupOutcome> => {
    const windowStartedAt = Math.floor(task.startedAt / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
    task.phase = 'claim';
    task.claimWindowEnd = windowStartedAt + LOOKUP_WINDOW_MS;
    let claimed: boolean;
    try {
      claimed = await deps.buckets.claim({
        scope: 'certificate-admission',
        key: 'unknown-hosts',
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        expiresAt: new Date(task.claimWindowEnd).toISOString(),
        limit: LOOKUP_LIMIT,
      });
    } catch {
      suppressClaimsUntil(task.claimWindowEnd);
      return reportFailure(task, 'limiter claim failed');
    }
    if (!claimed) suppressClaimsUntil(task.claimWindowEnd);
    if (deadlinePassed(task)) return 'deadline';
    return claimed ? 'granted' : false;
  };

  const readAnswer = async (task: CertificateAdmissionLookupTask): Promise<LookupOutcome> => {
    task.phase = 'lookup';
    const readOrder = startRead();
    let verified: boolean;
    try {
      verified = await pointLookup(task.host);
    } catch {
      return reportFailure(task, 'admission lookup failed');
    }
    if (deadlinePassed(task)) return 'deadline';
    if (verified && supersededBySnapshot(task.host, readOrder)) return false;
    const expiresAt = task.startedAt + (verified ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS);
    remember(verified ? positives : negatives, task.host, { expiresAt, readOrder }, now());
    return verified;
  };

  const lookup = async (task: CertificateAdmissionLookupTask): Promise<LookupOutcome> => {
    if (deadlinePassed(task)) return 'deadline';
    task.phase = 'snapshot';
    await refreshSnapshot();
    if (deadlinePassed(task)) return 'deadline';
    if (snapshotAdmits(task.host, now())) return true;
    const negative = negatives.get(task.host);
    if (negative !== undefined && now() < negative.expiresAt) return false;
    negatives.delete(task.host);
    if (now() < claimsSuppressedUntil) return false;
    const claim = await claimLookup(task);
    if (claim !== 'granted') return claim;
    return readAnswer(task);
  };

  const settle = (task: CertificateAdmissionLookupTask, answer: boolean): void => {
    if (task.settled) return;
    task.settled = true;
    clearTimeout(task.timer);
    pending.delete(task.host);
    const queuedIndex = queue.indexOf(task);
    if (queuedIndex !== -1) queue.splice(queuedIndex, 1);
    task.resolve(answer);
    if (task.active) {
      activeLookups -= 1;
      pump();
    }
  };

  const expire = (task: CertificateAdmissionLookupTask): void => {
    if (task.settled) return;
    if (task.phase === 'claim') suppressClaimsUntil(task.claimWindowEnd);
    deps.logger.error(`[certificate-admission] admission request timed out during ${task.phase}`);
    settle(task, false);
  };

  const pump = (): void => {
    while (activeLookups < MAX_CONCURRENT_LOOKUPS) {
      const task = queue.shift();
      if (task === undefined) return;
      task.active = true;
      activeLookups += 1;
      void lookup(task).then((outcome) => {
        if (outcome === 'deadline') expire(task);
        else settle(task, outcome);
      });
    }
  };

  const enqueue = (host: string, startedAt: number): Promise<boolean> => {
    const existing = pending.get(host);
    if (existing !== undefined) return existing;
    if (queue.length >= MAX_QUEUED_LOOKUPS) return Promise.resolve(false);
    let resolveAnswer: (value: boolean) => void = () => undefined;
    const answer = new Promise<boolean>((resolve) => { resolveAnswer = resolve; });
    const task: CertificateAdmissionLookupTask = {
      host, startedAt, resolve: resolveAnswer, active: false, settled: false,
      phase: 'queue', claimWindowEnd: Number.NEGATIVE_INFINITY,
      timer: setTimeout(() => expire(task), LOOKUP_DEADLINE_MS),
    };
    pending.set(host, answer);
    queue.push(task);
    pump();
    return answer;
  };

  return async (host) => {
    if (host === configuredHost || (!config.singleTenantMode && host === baseDomain)) return true;
    const at = now();
    void refreshSnapshot();
    if (snapshotAdmits(host, at)) return true;
    const positive = positives.get(host);
    if (positive !== undefined && at < positive.expiresAt) return true;
    positives.delete(host);
    return enqueue(host, at);
  };
};
