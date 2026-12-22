import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { describe, expect, it, vi } from 'vitest';

import {
  err,
  integrationNotConfigured,
  notFound,
  ok,
  type Course,
  type CourseLesson,
  type CourseModule,
  type SchedulerRun,
  type StorageCorsCacheEntry,
  type Tenant,
  type TenantSecret,
  type TenantSettings,
} from '#core/domain/index.js';

import { checkDeepHealth, type DeepHealthDeps } from './deep-health.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';

const NOW = '2026-09-05T12:00:00.000Z';

const acme: Tenant = {
  id: 't-acme',
  slug: 'acme',
  name: 'Acme',
  status: 'active',
  plan: 'self_hosted',
  contentVersion: 3,
};

const settings: TenantSettings = {
  name: 'Acme',
  socialLinks: [],
  signInNotice: { enabled: false, text: '' },
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  supportEmail: null,
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
};

const course: Course = {
  id: 'course-1',
  tenantId: acme.id,
  name: 'Course',
  description: '',
  imageUrl: null,
  moduleOrder: ['module-1'],
  publiclyVisible: true,
  legacyId: null,
  createdAt: NOW,
};

const module: CourseModule = {
  id: 'module-1',
  tenantId: acme.id,
  courseIds: [course.id],
  title: 'Module',
  prefix: null,
  name: 'Module',
  chapters: [
    { id: 'chapter-1', name: 'Chapter', contents: [{ id: 'content-1', name: 'Lesson', lessonId: 'lesson-1' }] },
  ],
  legacyId: null,
  createdAt: NOW,
};

const lesson: CourseLesson = {
  id: 'lesson-1',
  tenantId: acme.id,
  name: 'Lesson',
  isPreview: true,
  contents: [],
  legacyId: null,
  createdAt: NOW,
};

const secret: TenantSecret = {
  id: 'secret-1',
  tenantId: acme.id,
  key: 'stripe.restrictedKey',
  ciphertext: 'cipher',
  iv: 'iv',
  authTag: 'tag',
  maskedPreview: '••••1234',
  updatedAt: NOW,
};

const schedulerRun: SchedulerRun = {
  id: 'run-1',
  kind: 'marketing_tick',
  trigger: 'cron',
  startedAt: '2026-09-05T11:30:00.000Z',
  finishedAt: '2026-09-05T11:30:01.000Z',
  durationMs: 1000,
  status: 'completed',
  idle: false,
  error: null,
  totals: {
    campaignsTouched: 0,
    sendsAttempted: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    reEnqueued: false,
  },
  createdAt: '2026-09-05T11:30:00.000Z',
};

const storageConfiguration = JSON.stringify({
  provider: 'aws_s3',
  endpoint: 'https://s3.eu-central-1.amazonaws.com',
  region: 'eu-central-1',
  bucket: 'together-acme',
  accessKeyId: 'AKIA-test',
  secretAccessKey: 'secret-access-key',
});

const deps = (overrides: Partial<DeepHealthDeps> = {}): DeepHealthDeps => ({
  tenantDirectory: { listAll: async () => [acme] },
  tenants: {
    findById: async () => acme,
    findBySlug: async () => acme,
    findSole: async () => acme,
    hasAny: async () => true,
    findSettings: async () => settings,
    changeSettings: async () => null,
    createTenantWithOwnerGrant: async () => null,
  },
  courses: {
    list: async () => [course],
    findById: async () => course,
    findByIds: async () => [course],
    create: async () => undefined,
    update: async () => null,
    delete: async () => false,
  },
  modules: {
    list: async () => [module],
    findById: async () => module,
    findByIds: async () => [module],
    create: async () => undefined,
    update: async () => null,
    delete: async () => false,
  },
  lessons: {
    list: async () => [lesson],
    listPreviews: async () => [{ id: lesson.id, name: lesson.name, courseId: course.id }],
    listOutlines: async () => [lesson],
    findById: async () => lesson,
    findByIds: async () => [lesson],
    create: async () => undefined,
    update: async () => null,
    delete: async () => false,
  },
  products: {
    listByTenant: async () => [],
    listPublishedByTenant: async () => [],
    findById: async () => null,
    create: async () => 'created',
    updateAccessItems: async () => null,
    setPublished: async () => undefined,
    bumpContentVersion: async () => undefined,
  },
  prices: {
    listByProduct: async () => [],
    listActiveByProducts: async () => [],
    findById: async () => null,
    create: async () => undefined,
    setActive: async () => null,
  },
  tenantSecrets: {
    listByTenant: async () => [secret],
    findByKey: async () => secret,
    upsert: async (_tenantId, stored) => stored,
    upsertMany: async (_tenantId, secrets) => [...secrets],
    delete: async () => false,
  },
  secretCrypto: {
    encrypt: () => ({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }),
    decrypt: () => ok('plaintext'),
  },
  secretResolver: {
    resolve: async (_tenantId, key) =>
      key === 's3.configuration' ? ok(storageConfiguration) : err(notFound(`No secret "${key}"`)),
  },
  storage: {
    putObject: async () => ok(undefined),
    list: async () => ok({ objects: [], continuationToken: null }),
    getObject: async () => ok(new Uint8Array()),
    objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
    probe: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
    copyObject: () => Promise.reject(new Error('copyObject is not used here')),
    digestObject: () => Promise.reject(new Error('digestObject is not used here')),
    probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
    presignPut: (input) => ok(input.url),
    presignGet: (input) => ok(`${input.url}?X-Amz-Signature=test`),
    delete: async () => ok({ deleted: true }),
    head: async () => ok({ sizeBytes: 1 }),
    healthcheck: async () => ok({ healthy: true }),
    test: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
  },
  storageCorsCache: {
    read: async () => null,
    write: async () => undefined,
  },
  storageCorsRateLimit: { claim: async () => true, purgeExpired: async () => 0 },
  tenantDomains: createInMemoryTenantDomainRepository(),
  routing: {
    appBaseUrl: 'https://app.together.example',
    baseDomain: 'together.example',
    singleTenantMode: false,
  },
  emailTransports: orderedEmailTransports({
    resolve: async () => ({
      send: async () => ok({ messageId: 'message-1' }),
      healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
    }),
  }),
  clock: { nowIso: () => NOW },
  production: true,
  schedulerRuns: { listPage: async () => ({ runs: [schedulerRun], nextCursor: null }) },
  ...overrides,
});

const checkNamed = (report: Awaited<ReturnType<typeof checkDeepHealth>>, name: string) => {
  const found = report.checks.find((check) => check.name === name);
  if (found === undefined) throw new Error(`no check named "${name}"`);
  return found;
};

describe('checkDeepHealth', () => {
  it('reports blocked inherited email as a warning without failing deep health', async () => {
    const configured = deps();
    configured.emailTransports.resolveFirst = async () => ({ outcome: 'blocked' });
    const report = await checkDeepHealth(configured);
    expect(report.ok).toBe(true);
    expect(checkNamed(report, 'email-transport').ok).toBe(true);
    expect(report.warnings).toContain('email-transport');
  });

  it('reports every probe green for a fully configured tenant', async () => {
    const report = await checkDeepHealth(deps());

    expect(report.ok).toBe(true);
    expect(report.failing).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.tenants).toBe(1);
    expect(report.checkedAt).toBe(NOW);
    expect(report.checks.map((check) => check.name)).toEqual([
      'tenant-directory',
      'scheduler-freshness',
      'tenant-settings',
      'public-offer',
      'course-content',
      'tenant-secret-decryption',
      'email-transport',
      'storage-presign',
      'storage-cors',
    ]);
    expect(report.checks.every((check) => check.ok && check.error === null)).toBe(true);
    expect(checkNamed(report, 'storage-presign').subjects).toBe(1);
    expect(checkNamed(report, 'storage-cors').subjects).toBe(1);
    expect(checkNamed(report, 'course-content').subjects).toBe(1);
  });

  it('reaches a members-only course through its modules', async () => {
    const membersOnly = { ...course, publiclyVisible: false };
    const report = await checkDeepHealth(deps({
      courses: { ...deps().courses, list: async () => [membersOnly], findById: async () => membersOnly },
    }));

    expect(report.ok).toBe(true);
    expect(checkNamed(report, 'course-content').subjects).toBe(1);
  });

  it('warns for blocked origins and reuses the per-tenant CORS result for ten minutes', async () => {
    let cached: StorageCorsCacheEntry | null = null;
    let probes = 0;
    let claims = 0;
    const configured = deps({
      tenantDomains: createInMemoryTenantDomainRepository([
        tenantDomainFixture({
          id: 'domain-1',
          tenantId: acme.id,
          domain: 'courses.example.org',
          verified: true,
        }),
      ]),
      storage: {
        ...deps().storage,
        probeCors: async (_configuration, origins) => {
          probes += 1;
          return origins.map((origin) => ({
            origin,
            status: origin === 'https://courses.example.org' ? 'blocked' : 'ok',
          }));
        },
      },
      storageCorsCache: {
        read: async () => cached,
        write: async (_tenantId, entry) => { cached = entry; },
      },
      storageCorsRateLimit: {
        claim: async () => { claims += 1; return true; },
        purgeExpired: async () => 0,
      },
    });

    const first = await checkDeepHealth(configured);
    const second = await checkDeepHealth(configured);

    expect(first.ok).toBe(true);
    expect(first.failing).toEqual([]);
    expect(first.warnings).toEqual(['storage-cors']);
    expect(first.storageCors).toEqual([{
      tenantId: acme.id,
      cached: false,
      results: [
        { origin: 'https://acme.together.example', status: 'ok' },
        { origin: 'https://courses.example.org', status: 'blocked' },
      ],
    }]);
    expect(second.storageCors[0]?.cached).toBe(true);
    expect(probes).toBe(1);
    expect(claims).toBe(1);
  });

  it('deduplicates a platform origin that is also a verified custom domain', async () => {
    const origins: string[][] = [];
    const report = await checkDeepHealth(deps({
      tenantDomains: createInMemoryTenantDomainRepository([
        tenantDomainFixture({
          id: 'domain-1',
          tenantId: acme.id,
          domain: 'app.together.example',
          verified: true,
        }),
      ]),
      routing: {
        appBaseUrl: 'https://app.together.example',
        baseDomain: 'together.example',
        singleTenantMode: true,
      },
      storage: {
        ...deps().storage,
        probeCors: async (_configuration, probed) => {
          origins.push(probed);
          return probed.map((origin) => ({ origin, status: 'ok' }));
        },
      },
    }));

    expect(report.ok).toBe(true);
    expect(origins).toEqual([['https://app.together.example']]);
  });

  it('caps all outbound CORS probes without expiring the hard health budget', async () => {
    const tenants = [0, 1, 2, 3].map((index) => ({
      ...acme,
      id: `tenant-${String(index)}`,
      slug: `tenant-${String(index)}`,
    }));
    let probes = 0;
    const report = await checkDeepHealth(deps({
      tenantDirectory: { listAll: async () => tenants },
      storage: {
        ...deps().storage,
        probeCors: () => {
          probes += 1;
          return new Promise(() => undefined);
        },
      },
    }), 1_250);

    expect(report.ok).toBe(true);
    expect(report.failing).toEqual([]);
    expect(report.warnings).toEqual(['storage-cors']);
    expect(report.checks.some((check) => check.name === 'deadline')).toBe(false);
    expect(probes).toBe(1);
  });

  it('does not restart CORS probes when the wall clock lags the warning deadline', async () => {
    const tenants = [0, 1, 2, 3].map((index) => ({
      ...acme,
      id: `tenant-${String(index)}`,
      slug: `tenant-${String(index)}`,
    }));
    const realNow = Date.now.bind(Date);
    const realStartedAt = realNow();
    const reportedStartedAt = realStartedAt;
    const slowedClock = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => reportedStartedAt + Math.floor((realNow() - realStartedAt) * 0.8));
    try {
      let probes = 0;
      const report = await checkDeepHealth(deps({
        tenantDirectory: { listAll: async () => tenants },
        storage: {
          ...deps().storage,
          probeCors: () => {
            probes += 1;
            return new Promise(() => undefined);
          },
        },
      }), 1_250);

      expect(report.ok).toBe(true);
      expect(report.failing).toEqual([]);
      expect(report.warnings).toEqual(['storage-cors']);
      expect(report.checks.some((check) => check.name === 'deadline')).toBe(false);
      expect(probes).toBe(1);
    } finally {
      slowedClock.mockRestore();
    }
  });

  it('fails a members-only course whose module references a missing lesson', async () => {
    const membersOnly = { ...course, publiclyVisible: false };
    const report = await checkDeepHealth(deps({
      courses: { ...deps().courses, list: async () => [membersOnly], findById: async () => membersOnly },
      lessons: { ...deps().lessons, findById: async () => null },
    }));

    expect(report.failing).toEqual(['course-content']);
    expect(checkNamed(report, 'course-content').error)
      .toBe('a lesson referenced by a course structure is missing');
  });

  it('counts an unconfigured subject as checked by nobody without failing', async () => {
    const report = await checkDeepHealth(deps({
      secretResolver: { resolve: async (_tenantId, key) => err(notFound(`No secret "${key}"`)) },
      emailTransports: orderedEmailTransports({ resolve: async () => null }),
      tenantSecrets: {
        listByTenant: async () => [],
        findByKey: async () => null,
        upsert: async (_tenantId, stored) => stored,
        upsertMany: async (_tenantId, secrets) => [...secrets],
        delete: async () => false,
      },
    }));

    expect(report.ok).toBe(true);
    expect(checkNamed(report, 'storage-presign').subjects).toBe(0);
    expect(checkNamed(report, 'email-transport').subjects).toBe(0);
    expect(checkNamed(report, 'tenant-secret-decryption').subjects).toBe(0);
  });

  it('fails the settings probe when a stored row no longer parses', async () => {
    const report = await checkDeepHealth(deps({
      tenants: {
        ...deps().tenants,
        findSettings: async () => ({ ...settings, billingPortalUrl: 'not-a-url' }),
      },
    }));

    expect(report.ok).toBe(false);
    expect(report.failing).toEqual(['tenant-settings']);
    expect(checkNamed(report, 'tenant-settings').error).toContain('billingPortalUrl');
    expect(checkNamed(report, 'public-offer').ok).toBe(true);
  });

  it('fails the scheduler probe when the last run is older than two hours', async () => {
    const report = await checkDeepHealth(deps({
      schedulerRuns: {
        listPage: async () => ({
          runs: [{ ...schedulerRun, startedAt: '2026-09-05T08:00:00.000Z' }],
          nextCursor: null,
        }),
      },
    }));

    expect(report.failing).toEqual(['scheduler-freshness']);
    expect(checkNamed(report, 'scheduler-freshness').error).toContain('240 minutes ago');
  });

  it.each([false, true])('decrypts every tenant secret with integrity failure=%s', async (broken) => {
    const base = deps();
    const stored = [secret, { ...secret, key: 'bunny.securityKey' as const },
      { ...secret, key: 'bunny.apiKey' as const }];
    const decrypted: string[] = [];
    const report = await checkDeepHealth({
      ...base,
      tenantSecrets: { ...base.tenantSecrets, listByTenant: async (tenantId) => {
        expect(tenantId).toBe(acme.id);
        return stored;
      } },
      secretCrypto: { ...base.secretCrypto, decrypt: (value) => {
        decrypted.push(value.ciphertext);
        return broken && decrypted.length > 1
          ? err(integrationNotConfigured('private error detail'))
          : ok('private plaintext');
      } },
    });

    expect(decrypted).toHaveLength(3);
    expect(checkNamed(report, 'tenant-secret-decryption')).toMatchObject({
      ok: !broken,
      error: broken ? 'secret decryption failed for keys: bunny.securityKey, bunny.apiKey' : null,
    });
    expect(report.ok).toBe(!broken);
    expect(JSON.stringify(report)).not.toMatch(/private plaintext|private error detail|cipher/);
  });

  it('distinguishes empty plaintext from decryption failures in the operator report', async () => {
    const base = deps();
    const report = await checkDeepHealth({
      ...base,
      tenantSecrets: {
        ...base.tenantSecrets,
        listByTenant: async () => [secret, { ...secret, key: 'bunny.securityKey', ciphertext: 'empty-ciphertext' }],
      },
      secretCrypto: {
        ...base.secretCrypto,
        decrypt: (stored) => stored.ciphertext === 'empty-ciphertext'
          ? ok('')
          : err(integrationNotConfigured('private error detail')),
      },
    });

    expect(checkNamed(report, 'tenant-secret-decryption')).toMatchObject({
      ok: false,
      error: 'secret decryption failed for keys: stripe.restrictedKey; secret decryption produced an empty value for keys: bunny.securityKey',
    });
    expect(JSON.stringify(report)).not.toContain('private error detail');
  });

  it('keeps the failing check name without leaking the stored secret', async () => {
    const report = await checkDeepHealth(deps({
      secretCrypto: {
        encrypt: () => ({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }),
        decrypt: () => err(integrationNotConfigured('sk_live_supersecret is unreadable')),
      },
    }));

    expect(report.failing).toEqual(['tenant-secret-decryption']);
    expect(checkNamed(report, 'tenant-secret-decryption').error)
      .toBe('secret decryption failed for keys: stripe.restrictedKey');
    expect(JSON.stringify(report)).not.toContain('sk_live_supersecret');
  });

  it('reports an unexpected cause as its type instead of the driver message', async () => {
    class DrizzleQueryError extends Error {}
    const report = await checkDeepHealth(deps({
      tenantDirectory: {
        listAll: async () => {
          throw new DrizzleQueryError(
            'Failed query: select * from tenants where id = $1\nparams: t-acme, sk_live_supersecret',
          );
        },
      },
    }));

    expect(report.tenants).toBe(0);
    expect(checkNamed(report, 'tenant-directory').error).toBe('unexpected DrizzleQueryError');
    expect(JSON.stringify(report)).not.toContain('sk_live_supersecret');
    expect(JSON.stringify(report)).not.toContain('select');
  });

  it('truncates a long failure message', async () => {
    const unparsable: TenantSettings = {
      ...settings,
      socialLinks: [0, 1, 2].map((index) => ({ label: `Link ${String(index)}`, url: 'not-a-url' })),
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: 'not-a-url',
      logoUrl: 'not-a-url',
      logoDarkUrl: 'not-a-url',
      accentColor: 'not-a-colour',
      faviconUrl: 'not-a-url',
      supportEmail: 'not-an-email',
      supportUrl: 'not-a-url',
      termsUrl: 'not-a-url',
      privacyUrl: 'not-a-url',
      ogImageUrl: 'not-a-url',
    };
    const report = await checkDeepHealth(deps({
      tenants: { ...deps().tenants, findSettings: async () => unparsable },
    }));

    expect(report.failing).toEqual(['tenant-settings']);
    expect(checkNamed(report, 'tenant-settings').error).toHaveLength(200);
    expect(checkNamed(report, 'tenant-settings').error?.endsWith('…')).toBe(true);
  });

  it('stops at the deadline and names the probes it never finished', async () => {
    const report = await checkDeepHealth(
      deps({ tenantDirectory: { listAll: () => new Promise(() => undefined) } }),
      10,
    );

    expect(report.ok).toBe(false);
    expect(report.failing).toEqual(['deadline']);
    expect(checkNamed(report, 'deadline').error)
      .toBe('the 10 ms probe budget expired at tenant-directory, scheduler-freshness');
  });

  it('names the same probes when the wall clock lags the expired deadline', async () => {
    const frozen = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const report = await checkDeepHealth(
        deps({ tenantDirectory: { listAll: () => new Promise(() => undefined) } }),
        10,
      );

      expect(report.checks.map((check) => check.name)).toEqual(['tenant-directory', 'deadline']);
      expect(report.failing).toEqual(['deadline']);
      expect(checkNamed(report, 'deadline').error)
        .toBe('the 10 ms probe budget expired at tenant-directory, scheduler-freshness');
    } finally {
      frozen.mockRestore();
    }
  });

  it('skips the scheduler probe on a deployment that runs no cron', async () => {
    const report = await checkDeepHealth(deps({
      production: false,
      schedulerRuns: {
        listPage: async () => ({
          runs: [{ ...schedulerRun, startedAt: '2026-09-01T08:00:00.000Z' }],
          nextCursor: null,
        }),
      },
    }));

    expect(report.ok).toBe(true);
    expect(report.failing).toEqual([]);
    expect(checkNamed(report, 'scheduler-freshness')).toMatchObject({
      ok: true,
      error: null,
      subjects: 0,
      skipped: 'scheduler runs only on production',
    });
  });

  it('reports every other check as measured while the scheduler probe is skipped', async () => {
    const report = await checkDeepHealth(deps({ production: false }));

    expect(report.checks.filter((check) => check.skipped !== null).map((check) => check.name))
      .toEqual(['scheduler-freshness']);
  });

  it('reports the sanitized tenant as unconfigured rather than undecryptable', async () => {
    const report = await checkDeepHealth(deps({
      tenantSecrets: {
        listByTenant: async () => [],
        findByKey: async () => null,
        upsert: async (_tenantId, stored) => stored,
        upsertMany: async (_tenantId, secrets) => [...secrets],
        delete: async () => false,
      },
      secretResolver: { resolve: async (_tenantId, key) => err(notFound(`No secret "${key}"`)) },
    }));

    expect(report.ok).toBe(true);
    expect(report.failing).toEqual([]);
    expect(checkNamed(report, 'tenant-secret-decryption'))
      .toMatchObject({ ok: true, error: null, subjects: 0 });
    expect(checkNamed(report, 'storage-presign'))
      .toMatchObject({ ok: true, error: null, subjects: 0 });
  });

  it('marks the scheduler probe not applicable without a repository or any run', async () => {
    const withoutRepository = await checkDeepHealth(deps({ schedulerRuns: undefined }));
    const withoutHistory = await checkDeepHealth(deps({
      schedulerRuns: { listPage: async () => ({ runs: [], nextCursor: null }) },
    }));

    expect(withoutRepository.ok).toBe(true);
    expect(checkNamed(withoutRepository, 'scheduler-freshness').subjects).toBe(0);
    expect(withoutHistory.ok).toBe(true);
    expect(checkNamed(withoutHistory, 'scheduler-freshness').subjects).toBe(0);
  });
});
