import {
  tenantSettingsParseFailure,
  type Course,
  type DeepHealthCheck,
  type DeepHealthReport,
  type DeepHealthStorageCors,
  type StorageCorsCacheEntry,
  type Tenant,
} from '#core/domain/index.js';

import type {
  Clock,
  ConsentDefinitionRepository,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  EmailIntegrationTransportResolver,
  ProductPriceRepository,
  ProductRepository,
  PublicRateLimitRepository,
  SchedulerRunRepository,
  SecretCrypto,
  StorageCorsCache,
  StorageProvider,
  TenantDirectory,
  TenantDomainRepository,
  TenantDocumentRepository,
  TenantRepository,
  TenantSecretRepository,
  TenantSecretResolver,
} from '../ports.js';
import { customDomainOrigin, tenantUrl, type TenantUrlDeps } from '../tenant-url.js';
import { resolveTenantTransactionalTransport } from './layered-transactional-email.js';
import { getPublicOffer } from './public-offer.js';
import { getPublicCourseStructure } from './public-surface.js';
import { resolveStorageConfiguration } from './storage-assets.js';

export interface DeepHealthDeps {
  tenantDirectory: TenantDirectory;
  tenants: TenantRepository;
  courses: CourseRepository;
  modules: CourseModuleRepository;
  lessons: CourseLessonRepository;
  products: ProductRepository;
  prices: ProductPriceRepository;
  tenantSecrets: TenantSecretRepository;
  secretCrypto: SecretCrypto;
  secretResolver: TenantSecretResolver;
  storage: StorageProvider;
  storageCorsCache: StorageCorsCache;
  storageCorsRateLimit: PublicRateLimitRepository;
  tenantDomains: TenantDomainRepository;
  routing: TenantUrlDeps;
  emailTransports: EmailIntegrationTransportResolver;
  clock: Clock;
  production: boolean;
  schedulerRuns?: Pick<SchedulerRunRepository, 'listPage'> | undefined;
  definitions?: ConsentDefinitionRepository | undefined;
  documents?: Pick<TenantDocumentRepository, 'findPublishedVersionById'> | undefined;
}

const DEEP_HEALTH_BUDGET_MS = 20_000;

const ERROR_MAX_LENGTH = 200;
const SCHEDULER_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const PRESIGN_TTL_SECONDS = 60;
const PRESIGN_PROBE_KEY = 'health/deep-probe';
const DEADLINE_CHECK = 'deadline';
const SCHEDULER_PRODUCTION_ONLY = 'scheduler runs only on production';
const STORAGE_CORS_CACHE_TTL_MS = 10 * 60 * 1000;
const STORAGE_CORS_RUN_BUDGET_MS = 4_000;
const STORAGE_CORS_RATE_LIMIT_SCOPE = 'deep-health-storage-cors';

/**
 * The endpoint is unauthenticated, so only a message a probe wrote itself may
 * reach the response: any other cause carries driver text, and a failed query
 * prints its SQL together with the values bound to it.
 */
class ProbeFailure extends Error {}

class DeadlineExceeded extends Error {}

const truncate = (message: string): string => {
  const collapsed = message.replaceAll(/\s+/g, ' ').trim();
  return collapsed.length > ERROR_MAX_LENGTH
    ? `${collapsed.slice(0, ERROR_MAX_LENGTH - 1)}…`
    : collapsed;
};

const describeFailure = (cause: unknown): string =>
  cause instanceof ProbeFailure
    ? truncate(cause.message)
    : `unexpected ${cause instanceof Error ? cause.constructor.name : typeof cause}`;

type ProbeOutcome = 'checked' | 'not-applicable' | { skipped: string } | { warning: string };

type Probe = () => Promise<ProbeOutcome>;

interface WarningProbeRecord {
  timedOut: boolean;
}

const withDeadline = async (probe: Probe, remainingMs: number): Promise<ProbeOutcome> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new DeadlineExceeded()); }, remainingMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const createRecorder = (budgetMs: number) => {
  const accumulated = new Map<string, DeepHealthCheck>();
  const unfinished = new Set<string>();
  const warnings = new Set<string>();
  const startedAt = Date.now();
  let budgetExpired = false;
  return {
    record: async (name: string, probe: Probe): Promise<void> => {
      const remainingMs = startedAt + budgetMs - Date.now();
      /**
       * The deadline timer counts on a monotonic clock that Date.now() cannot
       * observe, so an expired budget has to latch: re-measuring it against the
       * wall clock can report a millisecond still left and admit one more probe
       * after the deadline already cut its predecessor off.
       */
      if (budgetExpired || remainingMs <= 0) {
        budgetExpired = true;
        unfinished.add(name);
        return;
      }
      const current = accumulated.get(name)
        ?? { name, ok: true, ms: 0, subjects: 0, error: null, skipped: null };
      const probeStartedAt = Date.now();
      let outcome: ProbeOutcome = 'not-applicable';
      let failure: string | null = null;
      try {
        outcome = await withDeadline(probe, remainingMs);
        if (typeof outcome === 'object' && 'warning' in outcome) warnings.add(name);
      } catch (cause) {
        if (cause instanceof DeadlineExceeded) {
          budgetExpired = true;
          unfinished.add(name);
        } else failure = describeFailure(cause);
      }
      accumulated.set(name, {
        name,
        ok: current.ok && failure === null,
        ms: current.ms + (Date.now() - probeStartedAt),
        subjects: current.subjects + (outcome === 'checked' || (typeof outcome === 'object' && 'warning' in outcome) ? 1 : 0),
        error: current.error ?? failure,
        skipped: current.skipped ?? (typeof outcome === 'object' && 'skipped' in outcome ? outcome.skipped : null),
      });
    },
    checks: (): DeepHealthCheck[] => {
      const checks = [...accumulated.values()];
      if (unfinished.size === 0) return checks;
      return [...checks, {
        name: DEADLINE_CHECK,
        ok: false,
        ms: Date.now() - startedAt,
        subjects: 0,
        error: truncate(
          `the ${String(budgetMs)} ms probe budget expired at ${[...unfinished].join(', ')}`,
        ),
        skipped: null,
      }];
    },
    warnings: (): string[] => [...warnings],
    recordWarning: async (name: string, probe: Probe, timeoutMs: number): Promise<WarningProbeRecord> => {
      const current = accumulated.get(name)
        ?? { name, ok: true, ms: 0, subjects: 0, error: null, skipped: null };
      const probeStartedAt = Date.now();
      let outcome: ProbeOutcome = { warning: 'the warning probe budget was exhausted' };
      let timedOut = false;
      if (timeoutMs > 0) {
        try {
          outcome = await withDeadline(probe, timeoutMs);
        } catch (cause) {
          timedOut = cause instanceof DeadlineExceeded;
          outcome = { warning: 'the warning probe did not complete' };
        }
      }
      if (typeof outcome === 'object' && 'warning' in outcome) warnings.add(name);
      accumulated.set(name, {
        name,
        ok: true,
        ms: current.ms + (Date.now() - probeStartedAt),
        subjects: current.subjects + (outcome === 'checked' ||
          (typeof outcome === 'object' && 'warning' in outcome) ? 1 : 0),
        error: null,
        skipped: current.skipped ?? (typeof outcome === 'object' && 'skipped' in outcome
          ? outcome.skipped
          : null),
      });
      return { timedOut };
    },
    remainingMs: (): number => Math.max(0, startedAt + budgetMs - Date.now()),
  };
};

const publicStructureLessonId = async (
  tenant: Tenant,
  course: Course,
  deps: DeepHealthDeps,
): Promise<string | null> => {
  const structure = await getPublicCourseStructure(tenant, course.id, deps);
  if (!structure.ok) {
    throw new ProbeFailure(`the public course structure failed with ${structure.error.code}`);
  }
  return structure.value.modules
    .flatMap((module) => module.chapters)
    .flatMap((chapter) => chapter.lessons)
    .map((lesson) => lesson.lessonId)
    .at(0) ?? null;
};

const authoredLessonId = async (
  tenant: Tenant,
  course: Course,
  deps: DeepHealthDeps,
): Promise<string | null> => {
  const modules = await deps.modules.list(tenant.id);
  const ordered = course.moduleOrder
    .map((moduleId) => modules.find((module) => module.id === moduleId))
    .filter((module) => module !== undefined);
  const belonging = ordered.length > 0
    ? ordered
    : modules.filter((module) => module.courseIds.includes(course.id));
  return belonging
    .flatMap((module) => module.chapters)
    .flatMap((chapter) => chapter.contents)
    .map((content) => content.lessonId)
    .at(0) ?? null;
};

const probeTenantSettings = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const settings = await deps.tenants.findSettings(tenant.id);
  if (settings === null) throw new ProbeFailure('the tenant settings row is missing');
  const failedPaths = tenantSettingsParseFailure(settings);
  if (failedPaths !== null) {
    throw new ProbeFailure(`tenant settings no longer parse at ${failedPaths}`);
  }
  return 'checked';
};

const probePublicOffer = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const offer = await getPublicOffer(tenant, deps);
  if (!offer.ok) throw new ProbeFailure(`the public offer failed with ${offer.error.code}`);
  return 'checked';
};

const probeCourseContent = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const courses = await deps.courses.list(tenant.id);
  const course = courses.find((candidate) => candidate.publiclyVisible) ?? courses[0];
  if (course === undefined) return 'not-applicable';
  const lessonId = course.publiclyVisible
    ? await publicStructureLessonId(tenant, course, deps)
    : await authoredLessonId(tenant, course, deps);
  if (lessonId === null) return 'checked';
  const lesson = await deps.lessons.findById(tenant.id, lessonId);
  if (lesson === null) {
    throw new ProbeFailure('a lesson referenced by a course structure is missing');
  }
  return 'checked';
};

const probeSecretDecryption = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const stored = await deps.tenantSecrets.listByTenant(tenant.id);
  if (stored.length === 0) return 'not-applicable';
  const failedKeys: string[] = [];
  const emptyKeys: string[] = [];
  for (const secret of stored) {
    const decrypted = deps.secretCrypto.decrypt(secret);
    if (!decrypted.ok) failedKeys.push(secret.key);
    else if (decrypted.value.length === 0) emptyKeys.push(secret.key);
  }
  const failures: string[] = [];
  if (failedKeys.length > 0) failures.push(`secret decryption failed for keys: ${failedKeys.join(', ')}`);
  if (emptyKeys.length > 0) failures.push(`secret decryption produced an empty value for keys: ${emptyKeys.join(', ')}`);
  if (failures.length > 0) throw new ProbeFailure(failures.join('; '));
  return 'checked';
};

const probeEmailTransport = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const selected = await resolveTenantTransactionalTransport(tenant.id, deps.emailTransports);
  if (selected.outcome === 'blocked') return { warning: 'an inherited e-mail source has no usable transport' };
  return selected.outcome === 'workspace_empty' ? 'not-applicable' : 'checked';
};

const probeStoragePresign = (tenant: Tenant, deps: DeepHealthDeps): Probe => async () => {
  const configuration = await resolveStorageConfiguration(tenant.id, deps.secretResolver);
  if (!configuration.ok) {
    if (configuration.error.code === 'integration_not_configured') return 'not-applicable';
    throw new ProbeFailure(`storage configuration failed with ${configuration.error.code}`);
  }
  const signed = deps.storage.presignGet({
    url: deps.storage.objectUrl(configuration.value, PRESIGN_PROBE_KEY).toString(),
    accessKeyId: configuration.value.accessKeyId,
    secretAccessKey: configuration.value.secretAccessKey,
    region: configuration.value.region,
    expiresInSeconds: PRESIGN_TTL_SECONDS,
  });
  if (!signed.ok) throw new ProbeFailure(`storage presign failed with ${signed.error.code}`);
  return 'checked';
};

const storageCorsOrigins = async (tenant: Tenant, deps: DeepHealthDeps): Promise<string[]> => {
  const domains = await deps.tenantDomains.listByTenant(tenant.id);
  return [...new Set([
    new URL(tenantUrl(tenant.slug, '/', deps.routing)).origin,
    ...domains
      .filter((domain) => domain.kind === 'custom' && domain.verified)
      .map((domain) => customDomainOrigin(domain.domain, deps.routing)),
  ])];
};

const sameOrigins = (cached: StorageCorsCacheEntry, origins: string[]): boolean =>
  cached.results.length === origins.length &&
  origins.every((origin) => cached.results.some((result) => result.origin === origin));

const probeStorageCors = (
  tenant: Tenant,
  deps: DeepHealthDeps,
  reports: DeepHealthStorageCors[],
): Probe => async () => {
  const configuration = await resolveStorageConfiguration(tenant.id, deps.secretResolver);
  if (!configuration.ok) {
    if (configuration.error.code === 'integration_not_configured') return 'not-applicable';
    throw new ProbeFailure(`storage configuration failed with ${configuration.error.code}`);
  }
  const origins = await storageCorsOrigins(tenant, deps);
  const cached = await deps.storageCorsCache.read(tenant.id);
  const cacheAgeMs = cached === null
    ? Number.POSITIVE_INFINITY
    : Date.parse(deps.clock.nowIso()) - Date.parse(cached.checkedAt);
  const cacheHit = cached !== null &&
    cacheAgeMs >= 0 &&
    cacheAgeMs < STORAGE_CORS_CACHE_TTL_MS &&
    sameOrigins(cached, origins);
  if (cacheHit) {
    reports.push({ tenantId: tenant.id, cached: true, results: cached.results });
    return cached.results.some((result) => result.status !== 'ok')
      ? { warning: 'one or more bucket CORS preflights did not pass' }
      : 'checked';
  }
  const now = deps.clock.nowIso();
  const startedAt = new Date(
    Math.floor(Date.parse(now) / STORAGE_CORS_CACHE_TTL_MS) * STORAGE_CORS_CACHE_TTL_MS,
  ).toISOString();
  const claimed = await deps.storageCorsRateLimit.claim({
    scope: STORAGE_CORS_RATE_LIMIT_SCOPE,
    key: tenant.id,
    windowStartedAt: startedAt,
    expiresAt: new Date(Date.parse(startedAt) + STORAGE_CORS_CACHE_TTL_MS).toISOString(),
    limit: 1,
  });
  if (!claimed) {
    const shared = await deps.storageCorsCache.read(tenant.id);
    const results = shared !== null && sameOrigins(shared, origins)
      ? shared.results
      : origins.map((origin) => ({ origin, status: 'unknown' as const }));
    reports.push({ tenantId: tenant.id, cached: shared !== null, results });
    return { warning: 'the bucket CORS probe is already rate-limited' };
  }
  const results = await deps.storage.probeCors(configuration.value, origins);
  await deps.storageCorsCache.write(tenant.id, { checkedAt: deps.clock.nowIso(), results });
  reports.push({ tenantId: tenant.id, cached: false, results });
  return results.some((result) => result.status !== 'ok')
    ? { warning: 'one or more bucket CORS preflights were blocked' }
    : 'checked';
};

const probeSchedulerFreshness = (deps: DeepHealthDeps): Probe => async () => {
  // The platform schedules cron jobs against the production deployment alone,
  // so every other deployment reads a run history that can only go stale.
  if (!deps.production) return { skipped: SCHEDULER_PRODUCTION_ONLY };
  const runs = deps.schedulerRuns;
  if (runs === undefined) return 'not-applicable';
  const page = await runs.listPage({ limit: 1 });
  const last = page.runs[0];
  // A never-scheduled deployment (fresh database, self-host without cron) has
  // no age to compare; only a scheduler that ran and then stopped is a fault.
  if (last === undefined) return 'not-applicable';
  const ageMs = Date.parse(deps.clock.nowIso()) - Date.parse(last.startedAt);
  if (ageMs > SCHEDULER_MAX_AGE_MS) {
    throw new ProbeFailure(
      `the last scheduler run started ${String(Math.round(ageMs / 60_000))} minutes ago`,
    );
  }
  return 'checked';
};

export const checkDeepHealth = async (
  deps: DeepHealthDeps,
  budgetMs: number = DEEP_HEALTH_BUDGET_MS,
): Promise<DeepHealthReport> => {
  const recorder = createRecorder(budgetMs);
  const storageCors: DeepHealthStorageCors[] = [];
  let tenants: Tenant[] = [];
  await recorder.record('tenant-directory', async () => {
    tenants = await deps.tenantDirectory.listAll();
    return 'checked';
  });
  await recorder.record('scheduler-freshness', probeSchedulerFreshness(deps));
  for (const tenant of tenants) {
    await recorder.record('tenant-settings', probeTenantSettings(tenant, deps));
    await recorder.record('public-offer', probePublicOffer(tenant, deps));
    await recorder.record('course-content', probeCourseContent(tenant, deps));
    await recorder.record('tenant-secret-decryption', probeSecretDecryption(tenant, deps));
    await recorder.record('email-transport', probeEmailTransport(tenant, deps));
    await recorder.record('storage-presign', probeStoragePresign(tenant, deps));
  }
  const corsStartedAt = Date.now();
  let corsBudgetExpired = false;
  for (const tenant of tenants) {
    const runRemainingMs = STORAGE_CORS_RUN_BUDGET_MS - (Date.now() - corsStartedAt);
    const timeoutMs = corsBudgetExpired
      ? 0
      : Math.min(runRemainingMs, Math.max(0, recorder.remainingMs() - 1_000));
    const warning = await recorder.recordWarning('storage-cors', probeStorageCors(tenant, deps, storageCors), timeoutMs);
    if (warning.timedOut) corsBudgetExpired = true;
  }
  const checks = recorder.checks();
  const failing = checks.filter((check) => !check.ok).map((check) => check.name);
  return {
    ok: failing.length === 0,
    checkedAt: deps.clock.nowIso(),
    tenants: tenants.length,
    failing,
    warnings: recorder.warnings(),
    checks,
    storageCors,
  };
};
