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
  startedAt: number;
}

interface CertificateAdmissionLookupTask {
  host: string;
  startedAt: number;
  answer: Promise<boolean>;
  resolve: (value: boolean) => void;
  active: boolean;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
}

type DeadlineResult<T> = { timedOut: true } | { timedOut: false; value: T };

const remember = (cache: Map<string, number>, host: string, expiresAt: number, now: number): void => {
  for (const [name, expiry] of cache) {
    if (expiry <= now) cache.delete(name);
  }
  if (expiresAt <= now) return;
  if (cache.size >= CACHE_CAPACITY) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(host, expiresAt);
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
  const positives = new Map<string, number>();
  const negatives = new Map<string, number>();
  const pending = new Map<string, Promise<boolean>>();
  const queue: CertificateAdmissionLookupTask[] = [];
  let activeLookups = 0;
  let exhaustedUntil = Number.NEGATIVE_INFINITY;
  let snapshot: Snapshot | undefined;
  let nextSnapshotRefreshAt = Number.NEGATIVE_INFINITY;
  let snapshotRefresh: Promise<void> | undefined;
  const now = () => Date.parse(deps.clock.nowIso());

  const refreshSnapshot = (startedAt: number): Promise<void> => {
    if (snapshotRefresh !== undefined) return snapshotRefresh;
    if (startedAt < nextSnapshotRefreshAt) return Promise.resolve();
    nextSnapshotRefreshAt = startedAt + SNAPSHOT_REFRESH_MS;
    const refresh = (async () => {
      try {
        const result = await withDeadline(Promise.resolve().then(() => deps.directory.readSnapshot()), LOOKUP_DEADLINE_MS);
        if (result.timedOut || now() >= startedAt + LOOKUP_DEADLINE_MS) {
          deps.logger.error('[certificate-admission] snapshot refresh timed out');
          return;
        }
        const names = new Set(result.value.verifiedDomains.map((name) => name.toLowerCase()));
        if (!config.singleTenantMode) {
          for (const slug of result.value.workspaceSlugs) names.add(`${slug}.${baseDomain}`.toLowerCase());
        }
        snapshot = { names, startedAt };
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
    snapshot !== undefined && at < snapshot.startedAt + SNAPSHOT_MAX_AGE_MS && snapshot.names.has(host);

  const lookup = async (task: CertificateAdmissionLookupTask): Promise<boolean> => {
    const deadlineAt = task.startedAt + LOOKUP_DEADLINE_MS;
    if (task.settled || now() >= deadlineAt) return false;
    await refreshSnapshot(task.startedAt);
    if (task.settled || now() >= deadlineAt) return false;
    if (snapshotAdmits(task.host, now())) return true;
    const negativeExpiry = negatives.get(task.host);
    if (negativeExpiry !== undefined && now() < negativeExpiry) return false;
    negatives.delete(task.host);
    if (now() < exhaustedUntil) return false;
    const windowStartedAt = Math.floor(task.startedAt / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
    const windowEnd = windowStartedAt + LOOKUP_WINDOW_MS;
    let claimed: boolean;
    try {
      const claim = await withDeadline(deps.buckets.claim({
        scope: 'certificate-admission',
        key: 'unknown-hosts',
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        expiresAt: new Date(windowEnd).toISOString(),
        limit: LOOKUP_LIMIT,
      }), deadlineAt - now());
      if (claim.timedOut) {
        exhaustedUntil = Math.max(exhaustedUntil, windowEnd);
        deps.logger.error('[certificate-admission] limiter claim timed out');
        return false;
      }
      claimed = claim.value;
    } catch {
      exhaustedUntil = Math.max(exhaustedUntil, windowEnd);
      deps.logger.error('[certificate-admission] limiter claim failed');
      return false;
    }
    if (task.settled || now() >= deadlineAt) return false;
    if (!claimed) {
      exhaustedUntil = Math.max(exhaustedUntil, windowEnd);
      return false;
    }
    try {
      const suffix = `.${baseDomain}`;
      const slug = !config.singleTenantMode && task.host.endsWith(suffix)
        ? task.host.slice(0, -suffix.length) : null;
      const lookupAnswer = async (): Promise<boolean> => {
        if (slug !== null && slug.length > 0 && !slug.includes('.')) return await tenants.findBySlug(slug) !== null;
        return (await tenantDomains.findByDomain(task.host))?.verified === true;
      };
      const result = await withDeadline(lookupAnswer(), deadlineAt - now());
      if (result.timedOut || task.settled || now() >= deadlineAt) {
        deps.logger.error('[certificate-admission] admission lookup timed out');
        return false;
      }
      const expiresAt = task.startedAt + (result.value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS);
      remember(result.value ? positives : negatives, task.host, expiresAt, now());
      return result.value;
    } catch {
      deps.logger.error('[certificate-admission] admission lookup failed');
      return false;
    }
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

  const pump = (): void => {
    while (activeLookups < MAX_CONCURRENT_LOOKUPS) {
      const task = queue.shift();
      if (task === undefined) return;
      task.active = true;
      activeLookups += 1;
      void lookup(task).then((answer) => settle(task, answer));
    }
  };

  const enqueue = (host: string, startedAt: number): Promise<boolean> => {
    const existing = pending.get(host);
    if (existing !== undefined) return existing;
    if (queue.length >= MAX_QUEUED_LOOKUPS || now() >= startedAt + LOOKUP_DEADLINE_MS) return Promise.resolve(false);
    let resolveAnswer: (value: boolean) => void = () => undefined;
    const answer = new Promise<boolean>((resolve) => { resolveAnswer = resolve; });
    const task: CertificateAdmissionLookupTask = {
      host, startedAt, answer, resolve: resolveAnswer, active: false, settled: false,
      timer: setTimeout(() => {
        deps.logger.error('[certificate-admission] admission request timed out');
        settle(task, false);
      }, Math.max(0, startedAt + LOOKUP_DEADLINE_MS - now())),
    };
    pending.set(host, answer);
    queue.push(task);
    pump();
    return answer;
  };

  return async (host) => {
    if (host === configuredHost || (!config.singleTenantMode && host === baseDomain)) return true;
    const at = now();
    void refreshSnapshot(at);
    if (snapshotAdmits(host, at)) return true;
    const positiveExpiry = positives.get(host);
    if (positiveExpiry !== undefined && at < positiveExpiry) return true;
    positives.delete(host);
    return enqueue(host, at);
  };
};
