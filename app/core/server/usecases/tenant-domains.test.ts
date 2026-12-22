import { describe, expect, it, vi } from 'vitest';

import {
  err,
  integrationUnavailable,
  ok,
  notFound,
  type AppError,
  type DnsRecord,
  type Identity,
  type Notification,
  type StorageConfiguration,
  type StorageCorsCacheEntry,
  type TenantDomain,
  type TenantDomainProvider,
} from '#core/domain/index.js';

import type {
  Clock,
  DomainProvisioner,
  DomainProvisionState,
  NotificationRepository,
  PublicRateLimitRepository,
  StorageProvider,
  TenantAccessReader,
  TenantDomainEventInput,
  TenantDomainRepository,
  TenantSecretResolver,
} from '../ports.js';
import {
  createInMemoryTenantDomainRepository,
  tenantDomainFixture,
  tenantDomainRepositoryStub,
} from '../testing/tenant-domain-fakes.js';
import {
  addTenantDomain,
  checkTenantDomain,
  checkTenantDomainStorageCors,
  getTenantRouting,
  removeTenantDomain,
  runTenantDomainChecks,
  TENANT_DOMAIN_CHECK_TIME_BUDGET_MS,
  TENANT_DOMAIN_REFRESH_BUDGET_MS,
  type TenantDomainDeps,
} from './tenant-domains.js';

const identity: Identity = {
  userId: 'u-1',
  email: 'owner@together.dev',
  name: 'Owner',
  emailVerified: true,
  tenantAccess: 'staff',
  tenantId: 't-acme',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

const ctx = { identity };

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
};

const TXT_RECORD: DnsRecord = {
  type: 'TXT',
  name: '_vercel.course.acme.example',
  value: 'vc-domain-verify=course.acme.example,abc',
};

const storageConfiguration: StorageConfiguration = {
  provider: 'minio',
  endpoint: 'https://storage.example.test',
  region: 'us-east-1',
  bucket: 'tenant-assets',
  accessKeyId: 'access-key',
  secretAccessKey: 'secret-key',
};

class FakeProvisioner implements DomainProvisioner {
  readonly provider: TenantDomainProvider;
  readonly calls: string[] = [];
  readonly statusSignals: (AbortSignal | undefined)[] = [];

  constructor(
    private readonly states: {
      provider?: TenantDomainProvider;
      add?: { verification: DnsRecord[]; verified: boolean };
      status?: Omit<DomainProvisionState, 'records'>;
      verify?: Omit<DomainProvisionState, 'records'>;
      failure?: string;
    } = {},
  ) {
    this.provider = states.provider ?? 'vercel';
  }

  async add(domain: string) {
    this.calls.push(`add:${domain}`);
    if (this.states.failure !== undefined) return err(integrationUnavailable(this.states.failure));
    const state = this.states.add ?? { verification: [TXT_RECORD], verified: false };
    return ok({ ...state, records: state.verification.map((record) => ({ ...record, purpose: 'ownership' as const })) });
  }

  async status(domain: string, options?: { signal?: AbortSignal | undefined }) {
    this.calls.push(`status:${domain}`);
    this.statusSignals.push(options?.signal);
    if (this.states.failure !== undefined) return err(integrationUnavailable(this.states.failure));
    const state = this.states.status ?? { verified: false, misconfigured: true, verification: [TXT_RECORD] };
    return ok({ ...state, records: state.verification.map((record) => ({ ...record, purpose: 'ownership' as const })) });
  }

  async verify(domain: string) {
    this.calls.push(`verify:${domain}`);
    if (this.states.failure !== undefined) return err(integrationUnavailable(this.states.failure));
    const state = this.states.verify ?? { verified: false, misconfigured: true, verification: [TXT_RECORD] };
    return ok({ ...state, records: state.verification.map((record) => ({ ...record, purpose: 'ownership' as const })) });
  }

  async remove(domain: string) {
    this.calls.push(`remove:${domain}`);
    if (this.states.failure !== undefined) return err(integrationUnavailable(this.states.failure));
    return ok(undefined);
  }
}

class DeadlineHonouringProvisioner implements DomainProvisioner {
  readonly provider = 'vercel' as const;
  readonly calls: string[] = [];

  private async untilAborted(signal: AbortSignal | undefined) {
    await new Promise<void>((resolve) => {
      if (signal === undefined || signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => { resolve(); }, { once: true });
    });
    return err(integrationUnavailable('Vercel is unreachable: The operation was aborted'));
  }

  async add(domain: string, options?: { signal?: AbortSignal | undefined }) {
    this.calls.push(`add:${domain}`);
    return this.untilAborted(options?.signal);
  }

  async status(domain: string, options?: { signal?: AbortSignal | undefined }) {
    this.calls.push(`status:${domain}`);
    return this.untilAborted(options?.signal);
  }

  async verify(domain: string, options?: { signal?: AbortSignal | undefined }) {
    this.calls.push(`verify:${domain}`);
    return this.untilAborted(options?.signal);
  }

  async remove(domain: string) {
    this.calls.push(`remove:${domain}`);
    return ok(undefined);
  }
}

const allowingRateLimit: PublicRateLimitRepository = {
  claim: async () => true,
  purgeExpired: async () => 0,
};

const tenantAccess = (): TenantAccessReader => ({
  listTenantsForStaff: async () => [],
  listStaffForTenant: async () => [
    { userId: 'u-1', email: 'owner@together.dev', staffRole: 'owner', language: null },
    { userId: 'u-2', email: 'admin@together.dev', staffRole: 'admin', language: null },
  ],
  findStaffGrant: async () => null,
  findMember: async () => null,
});

const harness = (input: {
  rows?: TenantDomain[];
  provisioner?: DomainProvisioner;
  rateLimit?: PublicRateLimitRepository;
  tenantDomains?: TenantDomainRepository;
  now?: string;
  clock?: Clock;
  storageConfiguration?: StorageConfiguration | null;
  storageConfigurationError?: AppError;
  storageCorsCache?: StorageCorsCacheEntry | null;
  storageCorsStatus?: 'ok' | 'blocked' | 'unknown';
} = {}) => {
  const rows = input.rows ?? [];
  const events: TenantDomainEventInput[] = [];
  const notifications: Notification[] = [];
  const warnings: string[] = [];
  const storageCorsProbes: string[][] = [];
  const storageCorsWrites: StorageCorsCacheEntry[] = [];
  let cachedCors: StorageCorsCacheEntry | null = input.storageCorsCache ?? null;
  let nextId = 0;
  const notificationRepository: NotificationRepository = {
    insert: async (_tenantId, notification) => notification,
    insertMany: async (_tenantId, batch) => {
      const fresh = batch.filter(
        (item) => !notifications.some((existing) =>
          existing.sourceKey === item.sourceKey && existing.recipientUserId === item.recipientUserId),
      );
      notifications.push(...fresh);
      return fresh;
    },
    listForRecipient: async () => ({ notifications: [], nextCursor: null }),
    markRead: async () => null,
    markAllRead: async () => 0,
    unreadCount: async () => 0,
    hasUnreadDmNotification: async () => false,
    markDmConversationRead: async () => 0,
  };
  const secretResolver: TenantSecretResolver = {
    resolve: async (_tenantId, key) =>
      input.storageConfigurationError !== undefined
        ? err(input.storageConfigurationError)
        : key === 's3.configuration' && input.storageConfiguration !== undefined && input.storageConfiguration !== null
        ? ok(JSON.stringify(input.storageConfiguration))
        : err(notFound(`No secret "${key}"`)),
  };
  const storage: StorageProvider = {
    putObject: async () => ok(undefined),
    list: async () => ok({ objects: [], continuationToken: null }),
    getObject: async () => ok(new Uint8Array()),
    objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
    probe: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
    copyObject: () => Promise.reject(new Error('copyObject is not used here')),
    digestObject: () => Promise.reject(new Error('digestObject is not used here')),
    probeCors: async (_configuration, origins) => {
      storageCorsProbes.push(origins);
      return origins.map((origin) => ({ origin, status: input.storageCorsStatus ?? 'ok' }));
    },
    presignPut: (storageInput) => ok(storageInput.url),
    presignGet: (storageInput) => ok(storageInput.url),
    delete: async () => ok({ deleted: true }),
    head: async () => ok({ sizeBytes: 1 }),
    healthcheck: async () => ok({ healthy: true }),
    test: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
  };
  const deps: TenantDomainDeps = {
    tenantDomains: input.tenantDomains ?? createInMemoryTenantDomainRepository(rows, events),
    domainEvents: {
      append: async (_tenantId, event) => {
        events.push(event);
      },
    },
    provisioner: input.provisioner ?? new FakeProvisioner(),
    rateLimit: input.rateLimit ?? allowingRateLimit,
    notifications: notificationRepository,
    tenantAccess: tenantAccess(),
    realtimeBus: { publish: () => undefined, subscribe: () => () => undefined },
    ids: { nextId: () => `id-${String((nextId += 1))}` },
    clock: input.clock ?? { nowIso: () => input.now ?? '2026-09-04T10:00:00.000Z' },
    storage,
    secretResolver,
    storageCorsCache: {
      read: async () => cachedCors,
      write: async (_tenantId, entry) => {
        cachedCors = entry;
        storageCorsWrites.push(entry);
      },
    },
    logger: { warn: (message) => { warnings.push(message); } },
    routing: {
      appBaseUrl: 'https://start.together.example',
      baseDomain: 'together.example',
      singleTenantMode: false,
    },
    customDomainTarget: 'cname.vercel-dns.com',
  };
  return { deps, rows, events, notifications, warnings, storageCorsProbes, storageCorsWrites };
};

describe('getTenantRouting', () => {
  it('reports the tenant host, DNS records and status of every custom domain', async () => {
    const { deps } = harness({
      rows: [
        tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'acme.together.example', kind: 'subdomain', verified: true }),
        tenantDomainFixture({ id: 'd-2', tenantId: 't-acme', domain: 'course.acme.example', verified: true }),
        tenantDomainFixture({ id: 'd-3', tenantId: 't-acme', domain: 'nowa.acme.example', verification: [TXT_RECORD] }),
      ],
    });

    const result = await getTenantRouting(ctx, deps);

    expect(result).toEqual({
      ok: true,
      value: {
        tenantHost: 'acme.together.example',
        storageCorsOrigins: [
          'https://acme.together.example',
          'https://course.acme.example',
        ],
        canonicalOrigin: 'https://course.acme.example',
        customDomains: [
          {
            domain: 'course.acme.example',
            verified: true,
            status: 'active',
            records: [{ type: 'CNAME', name: 'course.acme.example', value: 'cname.vercel-dns.com', purpose: 'routing', status: 'verified' }],
            lastCheckedAt: null,
            lastError: null,
            storageCorsStatus: 'unknown',
          },
          {
            domain: 'nowa.acme.example',
            verified: false,
            status: 'provider-verification',
            records: [
              { type: 'CNAME', name: 'nowa.acme.example', value: 'cname.vercel-dns.com', purpose: 'routing', status: 'pending' },
              { ...TXT_RECORD, purpose: 'ownership', status: 'pending' },
            ],
            lastCheckedAt: null,
            lastError: null,
            storageCorsStatus: 'unknown',
          },
        ],
        customDomainTarget: 'cname.vercel-dns.com',
        apexDomainsSupported: false,
        canAddCustomDomain: true,
      },
    });
  });

  it('refuses a member without a staff role', async () => {
    const { deps } = harness();

    const result = await getTenantRouting(
      { identity: { ...identity, staffRole: null, memberId: 'm-1' } },
      deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('refuses a caller that has not selected a tenant', async () => {
    const { deps } = harness();

    const result = await getTenantRouting(
      { identity: { ...identity, tenantId: null, tenantSlug: null } },
      deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });
});

describe('addTenantDomain', () => {
  it.each([
    ['HTTPS://Course.Acme.Example/panel', 'course.acme.example'],
    ['course.acme.example:8443', 'course.acme.example'],
    ['  course.acme.example.  ', 'course.acme.example'],
  ])('normalises %s to %s', async (input, expected) => {
    const { deps, rows } = harness();

    const result = await addTenantDomain(ctx, { domain: input }, deps);

    expect(result.ok).toBe(true);
    expect(rows.map((row) => row.domain)).toEqual([expected]);
  });

  it('records the provider, its verification records and an audit event', async () => {
    const { deps, rows, events } = harness();

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: true });
    expect(rows[0]).toMatchObject({
      provider: 'vercel',
      verified: false,
      verification: [TXT_RECORD],
      createdAt: '2026-09-04T10:00:00.000Z',
    });
    expect(events).toEqual([{
      id: 'id-2',
      tenantId: 't-acme',
      domain: 'course.acme.example',
      kind: 'domain_added',
      actorUserId: 'u-1',
      detail: 'vercel',
      at: '2026-09-04T10:00:00.000Z',
    }]);
  });

  it('uses the provisioner apex A record when the deployment supports apex domains', async () => {
    const { deps, rows } = harness();
    deps.customDomainApexARecord = '192.0.2.1';

    expect(await addTenantDomain(ctx, { domain: 'example.org' }, deps)).toMatchObject({ ok: true });
    expect(rows[0]?.records[0]).toEqual({
      type: 'A',
      name: 'example.org',
      value: '192.0.2.1',
      purpose: 'routing',
    });
  });

  it('rejects an apex domain before provisioning when no apex A record is configured', async () => {
    const provisioner = new FakeProvisioner();
    const { deps } = harness({ provisioner });

    expect(await addTenantDomain(ctx, { domain: 'example.org' }, deps)).toMatchObject({
      ok: false,
      error: {
        code: 'validation',
        message: 'Apex domains are not supported by this deployment. Use a subdomain such as courses.example.org.',
      },
    });
    expect(provisioner.calls).toEqual([]);
  });

  it('leaves a domain the provider already holds pending until a check confirms its DNS', async () => {
    const { deps, rows, events } = harness({
      provisioner: new FakeProvisioner({ add: { verification: [], verified: true } }),
    });

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: {
        customDomains: [{ domain: 'course.acme.example', verified: false, status: 'pending-dns' }],
      },
    });
    expect(rows[0]).toMatchObject({ verified: false, verifiedAt: null, lastCheckedAt: null });
    expect(events.map((event) => event.kind)).toEqual(['domain_added']);
  });

  it('keeps a shared provider attachment when the row cannot be stored', async () => {
    const provisioner = new FakeProvisioner();
    const { deps } = harness({
      provisioner,
      tenantDomains: tenantDomainRepositoryStub({
        insert: () => Promise.reject(new Error('insert failed')),
      }),
    });

    await expect(addTenantDomain(ctx, { domain: 'course.acme.example' }, deps))
      .rejects.toThrow('insert failed');
    expect(provisioner.calls).toEqual([
      'add:course.acme.example',
    ]);
  });

  it('keeps the attachment when another workspace wins the uniqueness race', async () => {
    const provisioner = new FakeProvisioner();
    const { deps } = harness({
      provisioner,
      tenantDomains: tenantDomainRepositoryStub({ insert: async () => null }),
    });

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'conflict', message: 'This domain cannot be connected' },
    });
    expect(provisioner.calls).toEqual(['add:course.acme.example']);
  });

  it.each([
    ['together.example', 'the platform base domain'],
    ['acme.together.example', 'a platform subdomain'],
    ['course.acme.exämple', 'a non-punycode international domain'],
    ['localhost', 'a single-label host'],
    ['not a domain', 'a malformed host'],
  ])('refuses %s (%s)', async (domain) => {
    const { deps, rows } = harness();

    const result = await addTenantDomain(ctx, { domain }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(rows).toHaveLength(0);
  });

  it('refuses a domain another workspace already uses without naming that workspace', async () => {
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-globex', domain: 'course.acme.example', verified: true })],
    });

    const result = await addTenantDomain(ctx, { domain: 'COURSE.acme.example' }, deps);

    expect(result).toEqual({
      ok: false,
      error: { code: 'conflict', message: 'This domain cannot be connected' },
    });
  });

  it('refuses a fourth custom domain', async () => {
    const { deps } = harness({
      rows: [1, 2, 3].map((index) => tenantDomainFixture({
        id: `d-${String(index)}`,
        tenantId: 't-acme',
        domain: `course${String(index)}.acme.example`,
      })),
    });

    const result = await addTenantDomain(ctx, { domain: 'course4.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses once the hourly budget is spent, without calling the provider', async () => {
    const provisioner = new FakeProvisioner();
    const { deps } = harness({
      provisioner,
      rateLimit: { claim: async () => false, purgeExpired: async () => 0 },
    });

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(provisioner.calls).toEqual([]);
  });

  it('spends the budget before it reveals that another workspace holds the domain', async () => {
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-globex', domain: 'course.acme.example', verified: true })],
      rateLimit: { claim: async () => false, purgeExpired: async () => 0 },
    });

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });

  it('surfaces the provider message and stores nothing when provisioning fails', async () => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({ failure: 'domain is used by another account' }),
    });

    const result = await addTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'integration_unavailable', message: 'domain is used by another account' },
    });
    expect(rows).toHaveLength(0);
  });

  it('refuses an admin who is not the owner', async () => {
    const { deps } = harness();

    const result = await addTenantDomain(
      { identity: { ...identity, staffRole: 'admin' } },
      { domain: 'course.acme.example' },
      deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

describe('checkTenantDomain', () => {
  it('verifies the domain, records verifiedAt and notifies only the owners', async () => {
    const { deps, rows, events, notifications } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        verify: { verified: true, misconfigured: false, verification: [] },
      }),
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: true });
    expect(rows[0]).toMatchObject({
      verified: true,
      verifiedAt: '2026-09-04T10:00:00.000Z',
      lastCheckedAt: '2026-09-04T10:00:00.000Z',
      lastError: null,
    });
    expect(events.map((event) => event.kind)).toEqual(['domain_verified']);
    expect(notifications.map((item) => [item.recipientUserId, item.kind]))
      .toEqual([['u-1', 'tenant-domain-verified']]);
  });

  it('probes the verified custom origin when storage is configured', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        verify: { verified: true, misconfigured: false, verification: [] },
      }),
      storageConfiguration,
      storageCorsStatus: 'ok',
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { customDomains: [{ domain: 'course.acme.example', storageCorsStatus: 'ok' }] },
    });
    expect(storageCorsProbes).toEqual([['https://course.acme.example']]);
    expect(storageCorsWrites).toEqual([{
      checkedAt: '2026-09-04T10:00:00.000Z',
      results: [{ origin: 'https://course.acme.example', status: 'ok' }],
    }]);
  });

  it('leaves storage CORS unknown after verification when storage is not configured', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        verify: { verified: true, misconfigured: false, verification: [] },
      }),
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { customDomains: [{ domain: 'course.acme.example', storageCorsStatus: 'unknown' }] },
    });
    expect(storageCorsProbes).toEqual([]);
    expect(storageCorsWrites).toEqual([]);
  });

  it('keeps verification successful and warns when storage CORS probing fails', async () => {
    const { deps, storageCorsProbes, storageCorsWrites, warnings } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        verify: { verified: true, misconfigured: false, verification: [] },
      }),
      storageConfigurationError: integrationUnavailable('Secret decrypt failed'),
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { customDomains: [{ domain: 'course.acme.example', storageCorsStatus: 'unknown' }] },
    });
    expect(storageCorsProbes).toEqual([]);
    expect(storageCorsWrites).toEqual([]);
    expect(warnings).toEqual([
      '[tenant-domain] storage CORS probe failed tenant=t-acme domain=course.acme.example error=Secret decrypt failed',
    ]);
  });

  it('keeps a misconfigured domain pending and surfaces the DNS records', async () => {
    const { deps, rows } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        verify: { verified: true, misconfigured: true, verification: [TXT_RECORD] },
      }),
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: true });
    expect(rows[0]).toMatchObject({ verified: false, providerVerified: true, verification: [TXT_RECORD] });
    expect(result).toMatchObject({ ok: true, value: { customDomains: [{ status: 'provider-verification' }] } });
    expect(result.ok && result.value.customDomains[0]?.records).toEqual([
      { type: 'CNAME', name: 'course.acme.example', value: 'cname.vercel-dns.com', purpose: 'routing', status: 'pending' },
      { ...TXT_RECORD, purpose: 'ownership', status: 'verified' },
    ]);
  });

  it('skips the verify call when the provider already reports a healthy domain', async () => {
    const provisioner = new FakeProvisioner({
      status: { verified: true, misconfigured: false, verification: [] },
    });
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner,
    });

    await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(provisioner.calls).toEqual(['status:course.acme.example']);
  });

  it('stores the provider message and returns it to the owner', async () => {
    const { deps, rows, events } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({ failure: 'rate limited by the registrar' }),
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'integration_unavailable', message: 'rate limited by the registrar' },
    });
    expect(rows[0]).toMatchObject({ lastError: 'rate limited by the registrar' });
    expect(events.map((event) => event.kind)).toEqual(['domain_check_failed']);
  });

  it('never demotes a domain an operator verified by hand', async () => {
    const { deps, rows } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        provider: 'manual',
        verified: true,
        verifiedAt: '2026-09-01T00:00:00.000Z',
      })],
      provisioner: new FakeProvisioner({
        status: { verified: false, misconfigured: false, verification: [] },
        verify: { verified: false, misconfigured: false, verification: [] },
      }),
    });

    await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(rows[0]).toMatchObject({ verified: true, verifiedAt: '2026-09-01T00:00:00.000Z' });
  });

  it('refuses a domain that belongs to another workspace', async () => {
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-globex', domain: 'course.acme.example', verified: true })],
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses once the hourly check budget is spent, without calling the provider', async () => {
    const provisioner = new FakeProvisioner();
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner,
      rateLimit: { claim: async () => false, purgeExpired: async () => 0 },
    });

    const result = await checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(provisioner.calls).toEqual([]);
  });

  it('records one verification even when two checks observe the same pending row', async () => {
    const { deps, events, notifications } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        status: { verified: true, misconfigured: false, verification: [] },
      }),
    });

    const results = await Promise.all([
      checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps),
      checkTenantDomain(ctx, { domain: 'course.acme.example' }, deps),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(events.map((event) => event.kind)).toEqual(['domain_verified']);
    expect(notifications).toHaveLength(1);
  });
});

describe('checkTenantDomainStorageCors', () => {
  it('stores the probed status for a verified domain', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        verified: true,
      })],
      storageConfiguration,
      storageCorsStatus: 'blocked',
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { customDomains: [{ domain: 'course.acme.example', storageCorsStatus: 'blocked' }] },
    });
    expect(storageCorsProbes).toEqual([['https://course.acme.example']]);
    expect(storageCorsWrites).toEqual([{
      checkedAt: '2026-09-04T10:00:00.000Z',
      results: [{ origin: 'https://course.acme.example', status: 'blocked' }],
    }]);
  });

  it('preserves the existing cache timestamp when refreshing one origin', async () => {
    const { deps, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        verified: true,
      })],
      storageConfiguration,
      storageCorsStatus: 'ok',
      storageCorsCache: {
        checkedAt: '2026-09-04T09:00:00.000Z',
        results: [
          { origin: 'https://acme.together.example', status: 'ok' },
          { origin: 'https://course.acme.example', status: 'blocked' },
        ],
      },
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { customDomains: [{ domain: 'course.acme.example', storageCorsStatus: 'ok' }] },
    });
    expect(storageCorsWrites).toEqual([{
      checkedAt: '2026-09-04T09:00:00.000Z',
      results: [
        { origin: 'https://acme.together.example', status: 'ok' },
        { origin: 'https://course.acme.example', status: 'ok' },
      ],
    }]);
  });

  it('reports a missing storage configuration to the manual check caller', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        verified: true,
      })],
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(storageCorsProbes).toEqual([]);
    expect(storageCorsWrites).toEqual([]);
  });

  it('reports an unreachable storage CORS probe instead of caching unknown', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        verified: true,
      })],
      storageConfiguration,
      storageCorsStatus: 'unknown',
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(storageCorsProbes).toEqual([['https://course.acme.example']]);
    expect(storageCorsWrites).toEqual([]);
  });

  it('refuses once the hourly storage CORS budget is spent', async () => {
    const { deps, storageCorsProbes } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        verified: true,
      })],
      storageConfiguration,
      rateLimit: { claim: async () => false, purgeExpired: async () => 0 },
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(storageCorsProbes).toEqual([]);
  });

  it('refuses a domain that has not been verified', async () => {
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      storageConfiguration,
    });

    const result = await checkTenantDomainStorageCors(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('removeTenantDomain', () => {
  it('detaches the domain at the provider, deletes the row and appends an event', async () => {
    const provisioner = new FakeProvisioner();
    const { deps, rows, events } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example', verified: true })],
      provisioner,
    });

    const result = await removeTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: true, value: { redirectTo: null } });
    expect(rows).toHaveLength(0);
    expect(provisioner.calls).toEqual(['remove:course.acme.example']);
    expect(events.map((event) => event.kind)).toEqual(['domain_removed']);
  });

  it('returns the platform origin and legacy URL after removing the last verified domain', async () => {
    const { deps } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example', verified: true })],
    });

    const result = await removeTenantDomain(
      ctx,
      { domain: 'course.acme.example', requestHost: 'Course.Acme.Example' },
      deps,
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        routing: { canonicalOrigin: 'https://acme.together.example' },
        redirectTo: 'https://acme.together.example/panel/settings#addresses',
      },
    });
  });

  it('uses the remaining verified domain as canonical but keeps the legacy platform URL', async () => {
    const { deps } = harness({
      rows: [
        tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example', verified: true }),
        tenantDomainFixture({
          id: 'd-2', tenantId: 't-acme', domain: 'pending.acme.example', createdAt: '2026-08-01T00:00:00.000Z',
        }),
        tenantDomainFixture({ id: 'd-3', tenantId: 't-acme', domain: 'school.acme.example', verified: true }),
      ],
    });

    const result = await removeTenantDomain(
      ctx,
      { domain: 'course.acme.example', requestHost: 'course.acme.example' },
      deps,
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        routing: { canonicalOrigin: 'https://school.acme.example' },
        redirectTo: 'https://acme.together.example/panel/settings#addresses',
      },
    });
  });

  it('resubscribes SES and records an audit event when the removed domain carried the webhook', async () => {
    const { deps, events } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'courses.example.org', verified: true })],
    });
    deps.resubscribeSesWebhookAfterDomainRemoval = async () =>
      ok({ endpoint: 'https://acme.together.example/api/webhooks/ses/token' });

    expect(await removeTenantDomain(ctx, { domain: 'courses.example.org' }, deps))
      .toMatchObject({ ok: true });
    expect(events).toMatchObject([
      { kind: 'domain_removed', domain: 'courses.example.org' },
      {
        kind: 'ses_webhook_resubscribed',
        domain: 'courses.example.org',
        detail: 'https://acme.together.example/api/webhooks/ses/token',
      },
    ]);
  });

  it('keeps the removal successful and audits a failed SES resubscription', async () => {
    const { deps, events, rows, warnings } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'courses.example.org', verified: true })],
    });
    deps.resubscribeSesWebhookAfterDomainRemoval = async () =>
      err(integrationUnavailable('SES subscription could not be updated'));

    expect(await removeTenantDomain(ctx, { domain: 'courses.example.org' }, deps))
      .toMatchObject({ ok: true });
    expect(rows).toEqual([]);
    expect(events).toMatchObject([
      { kind: 'domain_removed', domain: 'courses.example.org' },
      {
        kind: 'ses_webhook_resubscribe_failed',
        domain: 'courses.example.org',
        detail: 'SES subscription could not be updated',
      },
    ]);
    expect(warnings).toEqual([
      '[tenant-domain] SES webhook resubscribe failed tenant=t-acme domain=courses.example.org error=SES subscription could not be updated',
    ]);
  });

  it('keeps the row when the provider refuses to detach the domain', async () => {
    const { deps, rows } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example', verified: true })],
      provisioner: new FakeProvisioner({ failure: 'domain is locked' }),
    });

    const result = await removeTenantDomain(ctx, { domain: 'course.acme.example' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(rows).toHaveLength(1);
  });
});

describe('runTenantDomainChecks', () => {
  it('takes one pending domain per tenant and flips the ones the provider verified', async () => {
    const { deps, rows, notifications } = harness({
      rows: [
        tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'a.acme.example' }),
        tenantDomainFixture({ id: 'd-2', tenantId: 't-acme', domain: 'b.acme.example' }),
        tenantDomainFixture({ id: 'd-3', tenantId: 't-globex', domain: 'c.globex.example' }),
        tenantDomainFixture({ id: 'd-4', tenantId: 't-acme', domain: 'd.acme.example', verified: true }),
      ],
      provisioner: new FakeProvisioner({
        status: { verified: true, misconfigured: false, verification: [] },
      }),
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toEqual({ ok: true, value: { checked: 2, verified: 2, failed: 0, alerted: 0 } });
    expect(rows.filter((row) => row.verified).map((row) => row.id)).toEqual(['d-1', 'd-3', 'd-4']);
    expect(notifications).toHaveLength(2);
  });

  it('probes storage CORS when the scheduled check verifies a domain', async () => {
    const { deps, storageCorsProbes, storageCorsWrites } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        status: { verified: true, misconfigured: false, verification: [] },
      }),
      storageConfiguration,
      storageCorsStatus: 'blocked',
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toEqual({ ok: true, value: { checked: 1, verified: 1, failed: 0, alerted: 0 } });
    expect(storageCorsProbes).toEqual([['https://course.acme.example']]);
    expect(storageCorsWrites).toEqual([{
      checkedAt: '2026-09-04T10:00:00.000Z',
      results: [{ origin: 'https://course.acme.example', status: 'blocked' }],
    }]);
  });

  it('logs storage CORS probe failures during scheduled verification', async () => {
    const { deps, warnings } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({
        status: { verified: true, misconfigured: false, verification: [] },
      }),
      storageConfigurationError: integrationUnavailable('Secret decrypt failed'),
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toEqual({ ok: true, value: { checked: 1, verified: 1, failed: 0, alerted: 0 } });
    expect(warnings).toEqual([
      '[tenant-domain] storage CORS probe failed tenant=t-acme domain=course.acme.example error=Secret decrypt failed',
    ]);
  });

  it('alerts the owner once a domain has been misconfigured for a day', async () => {
    const { deps, notifications } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        createdAt: '2026-09-03T09:00:00.000Z',
      })],
      provisioner: new FakeProvisioner({
        status: { verified: false, misconfigured: true, verification: [TXT_RECORD] },
        verify: { verified: false, misconfigured: true, verification: [TXT_RECORD] },
      }),
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toMatchObject({ ok: true, value: { alerted: 1 } });
    expect(notifications.map((item) => item.kind)).toEqual(['tenant-domain-error']);

    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { alerted: 0 } });
    expect(notifications).toHaveLength(1);
  });

  it('leaves the rest of the batch for the next tick once the time budget is spent', async () => {
    const start = Date.parse('2026-09-04T10:00:00.000Z');
    const headroom = TENANT_DOMAIN_CHECK_TIME_BUDGET_MS - TENANT_DOMAIN_REFRESH_BUDGET_MS;
    let reads = 0;
    const { deps, rows } = harness({
      rows: ['acme', 'globex', 'initech'].map((tenant, index) => tenantDomainFixture({
        id: `d-${String(index + 1)}`,
        tenantId: `t-${tenant}`,
        domain: `${tenant}.acme.example`,
        createdAt: '2026-09-04T09:00:00.000Z',
      })),
      clock: { nowIso: () => new Date(start + (reads++) * (headroom / 2)).toISOString() },
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toMatchObject({ ok: true, value: { checked: 1 } });
    expect(rows.filter((row) => row.lastCheckedAt === null)).toHaveLength(2);
  });

  it('hands every row its own deadline instead of the shared tick budget', async () => {
    const provisioner = new FakeProvisioner();
    const { deps, rows } = harness({
      rows: ['acme', 'globex'].map((tenant, index) => tenantDomainFixture({
        id: `d-${String(index + 1)}`,
        tenantId: `t-${tenant}`,
        domain: `${tenant}.acme.example`,
      })),
      provisioner,
    });

    await runTenantDomainChecks(deps);

    expect(new Set(provisioner.statusSignals).size).toBe(2);
    expect(provisioner.statusSignals.every((signal) => signal?.aborted === false)).toBe(true);
    expect(rows.every((row) => row.lastError === null)).toBe(true);
  });

  it('stays quiet while a fresh domain is still waiting for DNS', async () => {
    const { deps, notifications } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        createdAt: '2026-09-04T09:00:00.000Z',
      })],
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toMatchObject({ ok: true, value: { checked: 1, alerted: 0 } });
    expect(notifications).toHaveLength(0);
  });

  it('stamps a row its own deadline cut short instead of recording a provider failure', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    const provisioner = new DeadlineHonouringProvisioner();
    const { deps, rows, events, notifications } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        createdAt: '2026-09-01T09:00:00.000Z',
      })],
      provisioner,
    });

    try {
      const result = await runTenantDomainChecks(deps);

      expect(result).toEqual({ ok: true, value: { checked: 0, verified: 0, failed: 0, alerted: 0 } });
      expect(provisioner.calls).toEqual(['status:course.acme.example']);
      expect(rows[0]).toMatchObject({
        verified: false,
        lastCheckedAt: '2026-09-04T10:00:00.000Z',
        lastError: null,
      });
      expect(events).toEqual([]);
      expect(notifications).toEqual([]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('counts a provider outage as a failure and keeps going', async () => {
    const { deps, rows } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner({ failure: 'gateway timeout' }),
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toMatchObject({ ok: true, value: { checked: 1, failed: 1, verified: 0 } });
    expect(rows[0]).toMatchObject({ lastError: 'gateway timeout' });
  });

  it('records a failure that repeats once and the failure that replaces it', async () => {
    const states = { failure: 'gateway timeout' };
    const { deps, events } = harness({
      rows: [tenantDomainFixture({ id: 'd-1', tenantId: 't-acme', domain: 'course.acme.example' })],
      provisioner: new FakeProvisioner(states),
    });

    await runTenantDomainChecks(deps);
    await runTenantDomainChecks(deps);
    states.failure = 'domain is locked';
    await runTenantDomainChecks(deps);

    expect(events.map((event) => event.kind)).toEqual(['domain_check_failed', 'domain_check_failed']);
    expect(events.map((event) => event.detail)).toEqual(['gateway timeout', 'domain is locked']);
  });

  it('skips the tick in manual mode, where only an operator verifies a domain', async () => {
    const provisioner = new FakeProvisioner({ provider: 'manual' });
    const { deps, notifications } = harness({
      rows: [tenantDomainFixture({
        id: 'd-1',
        tenantId: 't-acme',
        domain: 'course.acme.example',
        createdAt: '2026-09-01T09:00:00.000Z',
      })],
      provisioner,
    });

    const result = await runTenantDomainChecks(deps);

    expect(result).toEqual({ ok: true, value: { checked: 0, verified: 0, failed: 0, alerted: 0 } });
    expect(provisioner.calls).toEqual([]);
    expect(notifications).toEqual([]);
  });
});

describe('retained DNS checklist', () => {
  const host = 'courses.example.org';
  const ownership = { type: 'TXT' as const, name: `_vercel.${host}`, value: 'challenge-one' };

  it('preserves the domain chip when add confirms ownership but still returns its TXT record', async () => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({ add: { verified: true, verification: [ownership] } }),
    });
    expect(await addTenantDomain(ctx, { domain: host }, deps)).toMatchObject({
      ok: true, value: { customDomains: [{
        status: 'provider-verification', verified: false, records: [
          { purpose: 'routing', status: 'pending' },
          { ...ownership, purpose: 'ownership', status: 'verified' },
        ],
      }] },
    });
    expect(rows[0]).toMatchObject({ providerVerified: true, verification: [ownership] });
  });

  it('persists the initial records and merges new challenges without dropping or duplicating records', async () => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({ add: { verified: false, verification: [ownership] } }),
    });
    await addTenantDomain(ctx, { domain: host }, deps);
    expect(rows[0]?.records).toEqual([
      { type: 'CNAME', name: host, value: deps.customDomainTarget, purpose: 'routing' },
      { ...ownership, purpose: 'ownership' },
    ]);
    const next = { ...ownership, value: 'challenge-two' };
    deps.provisioner = new FakeProvisioner({
      status: { verified: false, misconfigured: true, verification: [next] },
      verify: { verified: false, misconfigured: true, verification: [next] },
    });
    await checkTenantDomain(ctx, { domain: host }, deps);
    const checked = await checkTenantDomain(ctx, { domain: host }, deps);
    expect(rows[0]?.records).toHaveLength(3);
    expect(checked).toMatchObject({ ok: true, value: { customDomains: [{ records: [
      { purpose: 'routing', status: 'pending' },
      { ...ownership, purpose: 'ownership', status: 'verified' },
      { ...next, purpose: 'ownership', status: 'pending' },
    ] }] } });
  });

  it('shows the current routing target on read and retains both targets after re-checks', async () => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({
        add: { verified: false, verification: [] },
        status: { verified: false, misconfigured: true, verification: [] },
        verify: { verified: false, misconfigured: true, verification: [] },
      }),
    });
    deps.customDomainTarget = 'old.example.org';
    await addTenantDomain(ctx, { domain: host }, deps);
    deps.customDomainTarget = 'new.example.org';
    const expected = ['old.example.org', 'new.example.org'].map((value) => ({
      type: 'CNAME', name: host, value, purpose: 'routing', status: 'pending',
    }));
    expect(await getTenantRouting(ctx, deps)).toMatchObject({
      ok: true, value: { customDomains: [{ records: expected }] },
    });
    await checkTenantDomain(ctx, { domain: host }, deps);
    expect(await checkTenantDomain(ctx, { domain: host }, deps)).toMatchObject({
      ok: true, value: { customDomains: [{ records: expected }] },
    });
    expect(rows[0]?.records).toEqual(expected.map((record) => ({
      type: record.type, name: record.name, value: record.value, purpose: record.purpose,
    })));
  });

  it.each([
    { verified: false, misconfigured: true, verification: [] },
    { verified: true, misconfigured: true, verification: [ownership] },
    { verified: true, misconfigured: false, verification: [] },
  ])('derives ownership and routing statuses for %j', async (state) => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({ add: { verified: false, verification: [ownership] } }),
    });
    await addTenantDomain(ctx, { domain: host }, deps);
    deps.provisioner = new FakeProvisioner({ status: state, verify: state });
    await checkTenantDomain(ctx, { domain: host }, deps);
    expect(rows[0]?.records).toHaveLength(2);
    expect(rows[0]?.verification).toEqual(state.verification);
    const result = await getTenantRouting(ctx, deps);
    expect(result).toMatchObject({ ok: true, value: { customDomains: [{ records: [
      { purpose: 'routing', status: state.verified && !state.misconfigured ? 'verified' : 'pending' },
      { ...ownership, purpose: 'ownership', status: 'verified' },
    ] }] } });
  });

  it('retains records from the status call when verification fails', async () => {
    const { deps, rows } = harness({
      provisioner: new FakeProvisioner({ add: { verified: false, verification: [] } }),
    });
    await addTenantDomain(ctx, { domain: host }, deps);
    deps.provisioner = new FakeProvisioner({
      status: { verified: false, misconfigured: true, verification: [ownership] },
    });
    vi.spyOn(deps.provisioner, 'verify').mockResolvedValue(err(integrationUnavailable('Unavailable')));
    await checkTenantDomain(ctx, { domain: host }, deps);
    expect(rows[0]?.records).toContainEqual({ ...ownership, purpose: 'ownership' });
    expect(await getTenantRouting(ctx, deps)).toMatchObject({
      ok: true, value: { customDomains: [{ records: [
        { purpose: 'routing', status: 'pending' },
        { ...ownership, purpose: 'ownership', status: 'pending' },
      ] }] },
    });
  });
});

describe('DNS proof transitions and provider isolation', () => {
  const domain = 'shop.example.net';
  const ownershipToken = 'example-ownership-token';
  const txt: DnsRecord = { type: 'TXT', name: `_together.${domain}`, value: ownershipToken };
  const records = [
    { type: 'CNAME', name: domain, value: 'edge.example.org', purpose: 'routing' },
    { ...txt, purpose: 'ownership' },
  ] as const;
  const pendingMessage = 'Publish the TXT record shown below.';
  const date = '2026-09-04T10:00:00.000Z';
  const dnsRow = (overrides: Partial<TenantDomain> = {}) => tenantDomainFixture({
    id: 'domain-one', tenantId: 't-acme', domain, provider: 'dns', ownershipToken, verification: [txt], records: [...records], ...overrides,
  });
  const proof = (ownership = false, routing = false): DomainProvisionState => ({
    records: [], verified: ownership && routing, misconfigured: !routing, verification: ownership ? [] : [txt],
    dnsProof: { ownership, routing, pendingMessage: routing ? null : pendingMessage },
  });
  const dns = () => ({
    provider: 'dns' as const,
    add: vi.fn<DomainProvisioner['add']>(async () => ok({ verified: false, verification: [txt], records: [...records], ownershipToken })),
    status: vi.fn<DomainProvisioner['status']>(async () => ok(proof())),
    verify: vi.fn<DomainProvisioner['verify']>(async () => ok(proof())),
    remove: vi.fn<DomainProvisioner['remove']>(async () => ok(undefined)),
  });

  it('keeps the original instructions, records current TXT progress, then clears it when TXT is absent again', async () => {
    const provisioner = dns();
    const { deps, rows } = harness({ provisioner });
    await addTenantDomain(ctx, { domain }, deps);
    deps.customDomainTarget = 'different.example.org';
    provisioner.verify.mockResolvedValueOnce(ok(proof(true)));
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{
      status: 'pending-dns', lastError: pendingMessage,
      records: [{ ...records[0], status: 'pending' }, { ...records[1], status: 'verified' }],
    }] } });
    expect(rows[0]).toMatchObject({ records, ownershipVerifiedAt: date, routingVerifiedAt: null, providerVerified: false, verification: [] });
    await checkTenantDomain(ctx, { domain }, deps);
    expect(rows[0]).toMatchObject({ records, ownershipVerifiedAt: null, routingVerifiedAt: null, verified: false, verification: [txt] });
    expect(provisioner.verify).toHaveBeenCalledWith(domain, { ownershipToken, signal: expect.any(AbortSignal) });
    expect(provisioner.status).not.toHaveBeenCalled();
  });

  it('rejects the platform DNS target before asking the provisioner to discover its zone', async () => {
    const provisioner = dns();
    const { deps } = harness({ provisioner });
    deps.customDomainTarget = 'edge.example.org';
    expect(await addTenantDomain(ctx, { domain: 'https://EDGE.EXAMPLE.ORG.' }, deps)).toMatchObject({ ok: false });
    expect(provisioner.add).not.toHaveBeenCalled();
  });

  it('does not trust an impossible routing-only projection even when its stored timestamp is present', async () => {
    const { deps } = harness({ rows: [dnsRow({ routingVerifiedAt: date })] });
    expect(await getTenantRouting(ctx, deps)).toMatchObject({ ok: true, value: { customDomains: [{ verified: false,
      records: [{ status: 'pending' }, { status: 'pending' }],
    }] } });
  });

  it.each(['dns', 'vercel'] as const)('leaves %s pending after a failed event insert and retries with one activation event', async (provider) => {
    const dnsProvisioner = dns();
    dnsProvisioner.verify.mockResolvedValue(ok(proof(true, true)));
    const provisioner = provider === 'dns' ? dnsProvisioner : new FakeProvisioner({ status: proof(true, true) });
    const row = provider === 'dns' ? dnsRow() : tenantDomainFixture({ id: 'legacy', tenantId: 't-acme', domain, provider });
    const { deps, rows, events, notifications } = harness({ rows: [row], provisioner });
    const insert = vi.spyOn(events, 'push').mockImplementationOnce(() => { throw new Error('synthetic event failure'); });
    await expect(checkTenantDomain(ctx, { domain }, deps)).rejects.toThrow('synthetic event failure');
    expect(rows[0]).toMatchObject({ verified: false, verifiedAt: null });
    expect(events).toHaveLength(0);
    expect(notifications).toHaveLength(0);
    insert.mockRestore();
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ verified: true }] } });
    expect(events.map((event) => event.kind)).toEqual(['domain_verified']);
    expect(notifications).toHaveLength(1);
  });

  it('commits proof timestamps and shared audit, notice and CORS effects only once for overlapping successes', async () => {
    const provisioner = dns();
    const ready = deferred();
    const release = deferred();
    provisioner.verify.mockImplementationOnce(async () => {
      ready.resolve();
      await release.promise;
      return ok(proof(true, true));
    }).mockResolvedValue(ok(proof(true, true)));
    const { deps, rows, events, notifications, storageCorsProbes } = harness({ rows: [dnsRow()], provisioner, storageConfiguration });
    const slow = checkTenantDomain(ctx, { domain }, deps);
    await ready.promise;
    try {
      expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true });
    } finally {
      release.resolve();
    }
    expect(await slow).toMatchObject({ ok: true, value: { customDomains: [{ verified: true, lastError: null }] } });
    expect(rows[0]).toMatchObject({ ownershipVerifiedAt: date, routingVerifiedAt: date, verifiedAt: date, lastCheckedAt: date });
    expect(events.map((event) => event.kind)).toEqual(['domain_verified']);
    expect(notifications.map((notice) => notice.kind)).toEqual(['tenant-domain-verified']);
    expect(storageCorsProbes).toEqual([[`https://${domain}`]]);
    await checkTenantDomain(ctx, { domain }, deps);
    expect(provisioner.verify).toHaveBeenCalledTimes(2);
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { checked: 0 } });
  });

  it('stamps the check time on deadline without changing the last complete observation', async () => {
    const provisioner = dns();
    const controller = new AbortController();
    provisioner.verify.mockImplementationOnce(async () => { controller.abort(); return ok(proof()); });
    const { deps, rows } = harness({ rows: [dnsRow({ lastError: 'Previous observation', ownershipVerifiedAt: date })], provisioner });
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
    try {
      expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false });
    } finally {
      timeout.mockRestore();
    }
    expect(rows[0]).toMatchObject({ lastCheckedAt: date, lastError: 'Previous observation', ownershipVerifiedAt: date });
  });

  it('keeps the older-provider check local and rejects a pending row from the wrong provider', async () => {
    const provisioner = dns();
    const legacy = tenantDomainFixture({ id: 'legacy', tenantId: 't-acme', domain, provider: 'vercel' });
    const { deps, rows } = harness({ rows: [legacy], provisioner });
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false, error: { message: expect.stringContaining('Remove and add') } });
    expect(provisioner.verify).not.toHaveBeenCalled();
    expect(await removeTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true });
    expect(provisioner.remove).not.toHaveBeenCalled();
    rows.push(dnsRow());
    const old = new FakeProvisioner();
    deps.provisioner = old;
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false, error: { message: expect.stringContaining('DNS verification is not enabled') } });
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { checked: 0 } });
    expect(await removeTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true });
    expect(old.calls).toEqual([]);
  });

  it('sends one threshold warning for a pending DNS row that never earns a proof', async () => {
    const { deps, notifications } = harness({ rows: [dnsRow()], provisioner: dns() });
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { checked: 1, verified: 0, failed: 0, alerted: 1 } });
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { checked: 1, alerted: 0 } });
    expect(notifications.map((notice) => notice.kind)).toEqual(['tenant-domain-error']);
  });
});

describe('pending domain claims', () => {
  const domain = 'courses.example.org';
  const now = '2026-09-08T00:00:00.000Z';
  const otherCtx = { identity: { ...identity, userId: 'other-owner', tenantId: 't-other', tenantSlug: 'other' } };
  const pending = (tenantId: string, createdAt = '2026-09-07T00:00:00.000Z') => tenantDomainFixture({
    id: `${tenantId}-claim`, tenantId, domain, provider: 'dns', ownershipToken: `${tenantId}-token`, createdAt,
  });
  const provisioner = () => {
    let next = 0;
    let publishedToken: string | null = null;
    const verify = vi.fn<DomainProvisioner['verify']>(async (_domain, options) => {
      const verified = options?.ownershipToken === publishedToken;
      return ok({ records: [], verification: [], verified, misconfigured: !verified,
        dnsProof: { ownership: verified, routing: verified, pendingMessage: verified ? null : 'Publish the TXT record shown below.' } });
    });
    return {
      provider: 'dns' as const,
      publish: (token: string) => { publishedToken = token; },
      add: vi.fn<DomainProvisioner['add']>(async () => {
        const token = `new-token-${String(++next)}`;
        return ok({ verified: false, ownershipToken: token,
          verification: [{ type: 'TXT', name: `_together.${domain}`, value: token }],
          records: [{ type: 'TXT', name: `_together.${domain}`, value: token, purpose: 'ownership' }] });
      }),
      verify, status: verify,
      remove: vi.fn<DomainProvisioner['remove']>(async () => ok(undefined)),
    };
  };

  it('coexists with another pending claim without exposing it in the add response', async () => {
    const dns = provisioner();
    const { deps, rows } = harness({ now, provisioner: dns, rows: [pending('t-other')] });
    const clean = harness({ now, provisioner: provisioner() });
    const result = await addTenantDomain(ctx, { domain }, deps);
    expect(result).toEqual(await addTenantDomain(ctx, { domain }, clean.deps));
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('t-other');
    expect(JSON.stringify(result)).not.toContain('t-other-token');
  });

  it('keeps the existing add budget before allowing a competing pending claim', async () => {
    const dns = provisioner();
    const claim = vi.fn<PublicRateLimitRepository['claim']>(async () => false);
    const { deps, rows } = harness({ now, provisioner: dns, rows: [pending('t-other')],
      rateLimit: { claim, purgeExpired: async () => 0 } });
    expect(await addTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(claim).toHaveBeenCalledWith(expect.objectContaining({ scope: 'tenant-domain-add', key: 't-acme', limit: 10 }));
    expect(dns.add).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it('shows expiry at exactly seven days and replaces only the caller’s expired claim with a fresh token', async () => {
    const dns = provisioner();
    const { deps, rows, events } = harness({ now, provisioner: dns,
      rows: [pending('t-acme', '2026-09-01T00:00:00.000Z'), pending('t-other')] });
    expect(await getTenantRouting(ctx, deps)).toMatchObject({ ok: true, value: {
      canAddCustomDomain: true, customDomains: [{ status: 'expired', verified: false }],
    } });
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(dns.verify).not.toHaveBeenCalled();
    expect(await addTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ status: 'pending-dns' }] } });
    expect(rows.find((row) => row.tenantId === 't-acme')?.ownershipToken).not.toBe('t-acme-token');
    expect(rows.find((row) => row.tenantId === 't-other')?.id).toBe('t-other-claim');
    expect(events.map((event) => event.kind)).toEqual(['domain_expired', 'domain_added']);
  });

  it('does not count expired claims toward the workspace allowance', async () => {
    const expired = ['one.example.net', 'two.example.net', 'three.example.net'].map((host, index) => ({
      ...pending('t-acme', '2026-09-01T00:00:00.000Z'), id: `expired-${String(index)}`, domain: host,
    }));
    const { deps } = harness({ now, provisioner: provisioner(), rows: expired });
    expect(await getTenantRouting(ctx, deps)).toMatchObject({ ok: true, value: { canAddCustomDomain: true } });
    expect(await addTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true });
  });

  it('sweeps expired rows for every provider in manual mode without deleting verified or younger rows', async () => {
    const rows = ['manual', 'vercel', 'dns'].map((provider) => tenantDomainFixture({
      ...pending(`t-${provider}`, '2026-09-01T00:00:00.000Z'),
      provider: provider === 'manual' ? 'manual' : provider === 'vercel' ? 'vercel' : 'dns',
    }));
    const active = { ...pending('t-active', '2026-01-01T00:00:00.000Z'), verified: true };
    const fresh = pending('t-fresh', '2026-09-01T00:00:00.001Z');
    const { deps, events } = harness({ now, rows: [...rows, active, fresh], provisioner: new FakeProvisioner({ provider: 'manual' }) });
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { checked: 0 } });
    expect(await deps.tenantDomains.listVerifiedDomains()).toEqual([active]);
    for (const row of rows) expect(await deps.tenantDomains.listByTenant(row.tenantId)).toEqual([]);
    expect(await deps.tenantDomains.listByTenant('t-fresh')).toEqual([fresh]);
    expect(events.map((event) => event.kind)).toEqual(['domain_expired', 'domain_expired', 'domain_expired']);
    await runTenantDomainChecks(deps);
    expect(events).toHaveLength(3);
  });

  it('never accepts another workspace’s TXT token and atomically removes the losing claims', async () => {
    const dns = provisioner();
    dns.publish('t-other-token');
    const { deps, rows, events, notifications } = harness({ now, provisioner: dns, rows: [pending('t-acme'), pending('t-other')] });
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ verified: false }] } });
    expect(dns.verify).toHaveBeenLastCalledWith(domain, { ownershipToken: 't-acme-token', signal: expect.any(AbortSignal) });
    expect(await checkTenantDomain(otherCtx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ verified: true }] } });
    expect(rows).toMatchObject([{ tenantId: 't-other', verified: true }]);
    expect(events.map((event) => event.kind)).toEqual(['domain_verified', 'domain_superseded']);
    expect(events[1]).toMatchObject({ tenantId: 't-acme', actorUserId: null, detail: null });
    expect(notifications).toHaveLength(1);
    expect(await addTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: false, error: { code: 'conflict', message: 'This domain cannot be connected' } });
  });

  it('commits only one of two successful cross-workspace checks and does not restore the losing row', async () => {
    const dns = provisioner();
    const entered = deferred();
    const release = deferred();
    const success = ok({ records: [], verification: [], verified: true, misconfigured: false,
      dnsProof: { ownership: true, routing: true, pendingMessage: null } });
    dns.verify.mockImplementationOnce(async () => { entered.resolve(); await release.promise; return success; })
      .mockResolvedValue(success);
    const { deps, rows, events, notifications } = harness({ now, provisioner: dns, rows: [pending('t-acme'), pending('t-other')] });
    const slow = checkTenantDomain(ctx, { domain }, deps);
    await entered.promise;
    try {
      expect(await checkTenantDomain(otherCtx, { domain }, deps)).toMatchObject({ ok: true });
    } finally { release.resolve(); }
    expect(await slow).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(rows).toMatchObject([{ tenantId: 't-other', verified: true }]);
    expect(events.filter((event) => event.kind === 'domain_verified')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'domain_superseded')).toHaveLength(1);
    expect(notifications).toHaveLength(1);
  });

  it('rejects activation when the row expires during the DNS request', async () => {
    const dns = provisioner();
    let time = '2026-09-07T23:59:59.999Z';
    dns.verify.mockImplementationOnce(async () => {
      time = now;
      return ok({ records: [], verification: [], verified: true, misconfigured: false,
        dnsProof: { ownership: true, routing: true, pendingMessage: null } });
    });
    const { deps, rows, events } = harness({ provisioner: dns, clock: { nowIso: () => time },
      rows: [pending('t-acme', '2026-09-01T00:00:00.000Z')] });
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ status: 'expired', verified: false }] } });
    expect(rows[0]?.verified).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not use a shared legacy-provider proof to win a competing claim', async () => {
    const { deps, rows, events } = harness({ now, rows: [
      tenantDomainFixture({ id: 'legacy', tenantId: 't-acme', domain, provider: 'vercel', createdAt: now }), pending('t-other'),
    ], provisioner: new FakeProvisioner({ status: { verified: true, misconfigured: false, verification: [] } }) });
    expect(await checkTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true, value: { customDomains: [{ verified: false }] } });
    expect(rows.every((row) => !row.verified)).toBe(true);
    expect(events).toEqual([]);
  });

  it('does not detach a shared provider attachment when removing a pending row', async () => {
    const shared = new FakeProvisioner();
    const { deps } = harness({ now, provisioner: shared, rows: [
      tenantDomainFixture({ id: 'legacy', tenantId: 't-acme', domain, provider: 'vercel', createdAt: now }), pending('t-other'),
    ] });
    expect(await removeTenantDomain(ctx, { domain }, deps)).toMatchObject({ ok: true });
    expect(shared.calls).toEqual([]);
  });
});
