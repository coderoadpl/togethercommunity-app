import { describe, expect, it, vi } from 'vitest';

import { ok, type EmailOutboxPayload, type Language, type Member, type Order, type Product, type ProductGrant, type TenantApiKey } from '#core/domain/index.js';

import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';

import type {
  ApiKeyCrypto,
  AuthPort,
  DevMagicLinkReader,
  EmailOutboxRepository,
  MemberRepository,
  ProductGrantRepository,
  ProductRepository,
  TenantApiKeyRepository,
} from '../ports.js';
import { queueEnrollmentWelcome } from './fulfill-enrollment.js';
import { authenticateApiKey, m2mEnroll, type M2mEnrollDeps } from './m2m-enroll.js';

const NOW = '1998-06-01T00:00:00.000Z';
const FUTURE = '1998-12-01T00:00:00.000Z';
const PAST = '1998-01-01T00:00:00.000Z';
const NEW_EXPIRY = '1999-06-01T00:00:00.000Z';
const TENANT = { id: 't1', name: 'Tenant One', slug: 'tenant-one' };

const product = (id: string, published: boolean): Product => ({
  id,
  tenantId: 't1',
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 0,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published,
  accessItems: [],
  legacyId: null,
  createdAt: PAST,
});

interface Sent {
  to: string;
  payload: EmailOutboxPayload;
}

interface Harness {
  deps: M2mEnrollDeps;
  grants: ProductGrant[];
  orders: Order[];
  sent: Sent[];
  captured: Array<{ email: string; callbackURL: string; baseUrl: string }>;
}

const harness = (options: {
  products: Product[];
  grants?: ProductGrant[];
  exposeMagicLinks?: boolean;
  singleTenantMode?: boolean;
}): Harness => {
  const grants: ProductGrant[] = options.grants ? [...options.grants] : [];
  const members: Member[] = [];
  const orders: Order[] = [];
  const sent: Sent[] = [];
  const captured: Array<{ email: string; callbackURL: string; baseUrl: string }> = [];
  let seq = 0;

  const productsRepo: ProductRepository = {
    listByTenant: async () => options.products,
    listPublishedByTenant: async () => options.products.filter((p) => p.published),
    findById: async (_t, id) => options.products.find((p) => p.id === id) ?? null,
    create: async () => 'created',
    updateAccessItems: async () => null,
    setPublished: async () => undefined,
    bumpContentVersion: async () => undefined,
  };

  const grantsRepo: ProductGrantRepository = {
    findById: async (_t, id) => grants.find((g) => g.id === id) ?? null,
    findGrant: async (_t, memberId, productId) =>
      grants.find((g) => g.memberId === memberId && g.productId === productId) ?? null,
    createGrant: async (_t, grant) => {
      grants.push(grant);
      return true;
    },
    setGrantWindow: async (_t, grantId, window) => {
      const grant = grants.find((g) => g.id === grantId);
      if (!grant) return null;
      grant.startsAt = window.startsAt;
      grant.expiresAt = window.expiresAt;
      return grant;
    },
    revokeGrant: async () => null,
    listForMemberWithProductNames: async () => [],
    listActiveForMember: async () => [],
    listGrantedProducts: async () => [],
  };

  const membersRepo: MemberRepository = {
    findById: async (_t, id) => members.find((m) => m.id === id) ?? null,
    findByEmail: async (_t, email) => members.find((m) => m.email === email) ?? null,
    listWithProductIds: async () => [],
    create: async (_t, m) => {
      members.push(m);
    },
    updateEmail: async () => null,
    updateLanguage: async () => null,
    updateVideoAutoplay: async () => null,
    updateDisplayName: async () => null,
    updateDmOptOut: async () => null,
  setBanned: async () => null,
  };

  const authPort: AuthPort = {
    getAuthenticatedUser: async () => null,
    listSessions: async () => [],
    revokeSessions: async () => undefined,
    findUserByEmail: async () => null,
    initialize: async () => undefined,
    ensureUser: async () => ({ userId: 'u-new', created: true }),
    requestMagicLink: async () => undefined,
    createEnrollmentMagicLink: async ({ email, callbackURL, baseUrl }) => {
      captured.push({ email, callbackURL, baseUrl });
      return { url: 'https://tenant.example/magic?token=abc' };
    },
  };

  const emailOutbox: EmailOutboxRepository = {
    enqueue: async (message) => {
      sent.push({ to: message.to, payload: message.payload });
      return ok({ id: message.id });
    },
    claimBatch: async () => ok([]),
    markSent: async () => ok(undefined),
    markFailed: async () => ok({ redacted: false }),
  };

  const devMagicLinks: DevMagicLinkReader = {
    findByEmail: async (address) => ({ email: address, url: 'https://tenant.example/magic?token=abc', token: 'abc' }),
  };

  return {
    grants,
    orders,
    sent,
    captured,
    deps: {
      products: productsRepo,
      grants: grantsRepo,
      members: membersRepo,
      tenants: {
        findById: async () => null,
        findBySlug: async () => null,
        findSole: async () => null,
        hasAny: async () => false,
        findSettings: async () => null,
        changeSettings: async () => null,
        createTenantWithOwnerGrant: async () => {
          throw new Error('not used');
        },
      },
      authPort,
      enrollmentTransaction: { run: async (operation) => operation({
        members: membersRepo, grants: grantsRepo, emailOutbox: { ...emailOutbox, hasPurchaseConfirmation: async () => { throw new Error('Enrollment does not look up checkout confirmations'); } },
      }) },
      dispatchEmail: () => undefined,
      devMagicLinks,
      prices: {
        listByProduct: async () => [],
        listActiveByProducts: async () => [],
        findById: async () => null,
        create: async () => undefined,
        setActive: async () => null,
      },
      orders: {
        completeTestCheckout: async () => null,
        create: async (_t, order) => {
          orders.push(order);
        },
        list: async () => ({ orders: [], total: 0 }),
        revenueSince: async () => [],
        countSince: async () => 0,
        listPaidWithoutGrant: async () => [],
      },
      ids: { nextId: () => `grant-${(seq += 1)}` },
      clock: { nowIso: () => NOW },
      tenantDomains: createInMemoryTenantDomainRepository(),
      appBaseUrl: 'https://tenant.example',
      baseDomain: 'example',
      singleTenantMode: options.singleTenantMode ?? false,
      exposeMagicLinks: options.exposeMagicLinks ?? false,
    },
  };
};

const activeGrant = (): ProductGrant => ({
  mode: 'live',
  id: 'grant-existing',
  tenantId: 't1',
  memberId: 'm1',
  productId: 'p1',
  source: 'manual',
  startsAt: PAST,
  expiresAt: FUTURE,
  legacyId: null,
  createdAt: PAST,
});

const seedMember = async (deps: M2mEnrollDeps, language: Language | null = null): Promise<void> => {
  await deps.members.create('t1', {
    id: 'm1',
    tenantId: 't1',
    userId: 'u-1',
    email: 'buyer@together.dev',
    displayName: null,
    language,
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: PAST,
    deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
    dmOptOutAt: null,
  });
};

describe('m2mEnroll', () => {
  it('awaits auth initialization before opening the enrollment transaction for a new member', async () => {
    const h = harness({ products: [product('p1', true)] });
    let ready: () => void = () => undefined;
    const initialization = new Promise<void>((resolve) => { ready = () => resolve(); });
    const initialize = vi.spyOn(h.deps.authPort, 'initialize').mockImplementation(async () => { await initialization; });
    const transaction = vi.spyOn(h.deps.enrollmentTransaction, 'run');
    const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
    const enrollment = m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps);
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce());
    expect(transaction).not.toHaveBeenCalled();
    expect(ensureUser).not.toHaveBeenCalled();
    ready();
    expect(await enrollment).toMatchObject({ ok: true });
    expect(initialize.mock.invocationCallOrder[0]).toBeLessThan(transaction.mock.invocationCallOrder[0] ?? 0);
    expect(transaction.mock.invocationCallOrder[0]).toBeLessThan(ensureUser.mock.invocationCallOrder[0] ?? 0);
  });

  it('does not open a transaction when auth initialization rejects', async () => {
    const h = harness({ products: [product('p1', true)] });
    vi.spyOn(h.deps.authPort, 'initialize').mockRejectedValue(new Error('Auth unavailable'));
    const transaction = vi.spyOn(h.deps.enrollmentTransaction, 'run');
    await expect(m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps))
      .rejects.toThrow('Auth unavailable');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('creates a grant starting now when none exists', async () => {
    const h = harness({ products: [product('p1', true)] });
    const result = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { renewed: false } });
    expect(h.grants).toHaveLength(1);
    expect(h.grants[0]?.startsAt).toBe(NOW);
    expect(h.grants[0]?.expiresAt).toBe(NEW_EXPIRY);
    expect(h.grants[0]?.source).toBe('manual');
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      kind: 'one_time',
      status: 'paid',
      amountCents: 0,
      priceId: null,
      provider: 'simulated',
      providerObjectIds: { m2m: 'enroll' },
    });
  });

  it('enrols into a product sold only through sales links', async () => {
    const h = harness({ products: [{ ...product('p1', true), salesChannel: 'sales_links_only' }] });
    const result = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { renewed: false } });
    expect(h.grants).toMatchObject([{ productId: 'p1', expiresAt: NEW_EXPIRY }]);
  });

  it('renews an active grant by extending its expiry, keeping startsAt', async () => {
    const h = harness({ products: [product('p1', true)], grants: [activeGrant()] });
    await seedMember(h.deps);
    const result = await m2mEnroll(TENANT, { email: 'buyer@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { renewed: true, grantId: 'grant-existing' } });
    expect(h.grants).toHaveLength(1);
    expect(h.grants[0]?.startsAt).toBe(PAST);
    expect(h.grants[0]?.expiresAt).toBe(NEW_EXPIRY);
  });

  it('resets the window to now when the existing grant is expired', async () => {
    const expired = { ...activeGrant(), expiresAt: PAST };
    const h = harness({ products: [product('p1', true)], grants: [expired] });
    await seedMember(h.deps);
    const result = await m2mEnroll(TENANT, { email: 'buyer@together.dev', productId: 'p1', expiresAt: NEW_EXPIRY }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { renewed: false, grantId: 'grant-existing' } });
    expect(h.grants).toHaveLength(1);
    expect(h.grants[0]?.startsAt).toBe(NOW);
    expect(h.grants[0]?.expiresAt).toBe(NEW_EXPIRY);
  });

  it('sends the welcome enrollment email by default', async () => {
    const h = harness({ products: [product('p1', true)] });
    const calls: string[] = [];
    const transaction = h.deps.enrollmentTransaction;
    h.deps.enrollmentTransaction = {
      run: async (operation) => {
        const result = await transaction.run(operation);
        calls.push('committed');
        return result;
      },
    };
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail').mockImplementation(() => {
      calls.push('dispatch');
    });
    const result = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['committed', 'dispatch']);
    expect(result.ok && Object.keys(result.value).sort()).toEqual(['grantId', 'magicLink', 'memberId', 'renewed']);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.to).toBe('fresh@together.dev');
    expect(h.sent[0]?.payload).toMatchObject({ actionUrl: 'https://tenant.example/magic?token=abc' });
    expect(h.captured).toEqual([
      expect.objectContaining({ email: 'fresh@together.dev' }),
    ]);
  });

  it('keeps the stored member language ahead of the requested one', async () => {
    const h = harness({ products: [product('p1', true)] });
    await seedMember(h.deps, 'en');
    await m2mEnroll(TENANT, { email: 'buyer@together.dev', productId: 'p1', language: 'pl' }, h.deps);
    expect(h.sent[0]?.payload).toMatchObject({ kind: 'welcome-sign-in', language: 'en' });
  });

  it('uses the requested language when the member stored none', async () => {
    const h = harness({ products: [product('p1', true)] });
    await seedMember(h.deps);
    await m2mEnroll(TENANT, { email: 'buyer@together.dev', productId: 'p1', language: 'en' }, h.deps);
    expect(h.sent[0]?.payload).toMatchObject({ kind: 'welcome-sign-in', language: 'en' });
  });

  it('does not send an email when doNotSendEmail is set', async () => {
    const h = harness({ products: [product('p1', true)] });
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');
    const result = await m2mEnroll(
      TENANT,
      { email: 'fresh@together.dev', productId: 'p1', doNotSendEmail: true },
      h.deps,
    );
    expect(result).toMatchObject({ ok: true, value: { magicLink: null } });
    expect(h.sent).toHaveLength(0);
    expect(h.captured).toHaveLength(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('exposes the magic link only when the dev flag is on', async () => {
    const exposed = harness({ products: [product('p1', true)], exposeMagicLinks: true });
    const withLink = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, exposed.deps);
    expect(withLink.ok && withLink.value.magicLink?.token).toBe('abc');

    const hidden = harness({ products: [product('p1', true)], exposeMagicLinks: false });
    const withoutLink = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, hidden.deps);
    expect(withoutLink.ok && withoutLink.value.magicLink).toBeNull();
  });

  it('uses the canonical domain for enrollment sign-in and callback links', async () => {
    const h = harness({ products: [product('p1', true)] });
    h.deps.tenantDomains = createInMemoryTenantDomainRepository([
      tenantDomainFixture({ id: 'domain-1', tenantId: TENANT.id, domain: 'courses.example.org', verified: true }),
    ]);
    await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);
    expect(h.captured[0]).toMatchObject({
      callbackURL: 'https://courses.example.org/start',
      baseUrl: 'https://courses.example.org/',
    });
  });

  it('requests the enrollment magic link on the tenant host', async () => {
    const h = harness({ products: [product('p1', true)] });

    await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);

    expect(h.captured[0]).toMatchObject({
      callbackURL: 'https://tenant-one.example/start',
      baseUrl: 'https://tenant-one.example/',
    });
    expect(new URL(h.captured[0]?.baseUrl ?? '').host).not.toBe('tenant.example');
  });

  it('keeps the enrollment magic link on the app host in single-tenant mode', async () => {
    const h = harness({ products: [product('p1', true)], singleTenantMode: true });

    await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);

    expect(h.captured[0]).toMatchObject({
      callbackURL: 'https://tenant.example/start',
      baseUrl: 'https://tenant.example/',
    });
  });

  it.each([
    ['digital_download', '/my/course/p1'],
    ['course', '/start'],
    ['physical', '/start'],
  ] as const)('targets the purchased %s in the welcome link', async (type, path) => {
    const h = harness({ products: [{ ...product('p1', true), type }] });

    expect((await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps)).ok).toBe(true);

    expect(new URL(h.captured[0]?.callbackURL ?? '').pathname).toBe(path);
  });

  it('targets the first download product in order lines', async () => {
    const purchased = product('p1', true);
    const h = harness({ products: [purchased] });
    await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);
    const order = h.orders[0];
    const member = await h.deps.members.findByEmail(TENANT.id, 'fresh@together.dev');
    if (order === undefined || member === null) throw new Error('Expected an enrolled member and order');

    const queued = await h.deps.enrollmentTransaction.run((transaction) =>
      queueEnrollmentWelcome(TENANT, member, purchased, 'en', transaction.emailOutbox, h.deps, {
        ...order,
        lines: [
          { productId: 'p1', name: 'Course', productType: 'course', grossCents: 0, netCents: 0,
            vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
          { productId: 'p2', name: 'Guide', productType: 'digital_download', grossCents: 0, netCents: 0,
            vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
          { productId: 'p3', name: 'Workbook', productType: 'digital_download', grossCents: 0, netCents: 0,
            vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
        ],
      }));

    expect(queued.ok).toBe(true);
    expect(new URL(h.captured.at(-1)?.callbackURL ?? '').pathname).toBe('/my/course/p2');
  });

  it('keeps explicit welcome sends for the same order independent', async () => {
    const purchased = product('p1', true);
    const h = harness({ products: [purchased] });
    const email = 'fresh@together.dev';
    expect(await m2mEnroll(TENANT, { email, productId: 'p1', doNotSendEmail: true }, h.deps)).toMatchObject({ ok: true });
    const order = h.orders[0];
    const member = await h.deps.members.findByEmail(TENANT.id, email);
    if (member === null || order === undefined) throw new Error('Expected an enrolled member and order');
    const send = () => h.deps.enrollmentTransaction.run(({ emailOutbox }) => queueEnrollmentWelcome(TENANT, member, purchased, 'en', emailOutbox, h.deps, order));

    const first = await send();
    const second = await send();

    if (!first.ok || !second.ok) throw new Error('Expected two explicit sends');
    expect(first.value.id).not.toBe(second.value.id);
    expect(h.captured).toHaveLength(2);
    expect(h.sent).toHaveLength(2);
  });

  it('is not found for an unpublished product', async () => {
    const h = harness({ products: [product('p1', false)] });
    const result = await m2mEnroll(TENANT, { email: 'fresh@together.dev', productId: 'p1' }, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.sent).toHaveLength(0);
  });
});

const apiKeyRow = (overrides: Partial<TenantApiKey>): TenantApiKey => ({
  id: 'key-1',
  tenantId: 't1',
  name: 'CI key',
  keyHash: 'hash:secret',
  scopes: null,
  createdAt: NOW,
  expiresAt: null,
  revokedAt: null,
  ...overrides,
});

const apiKeyDeps = (rows: TenantApiKey[]): {
  tenantApiKeys: TenantApiKeyRepository;
  apiKeyCrypto: ApiKeyCrypto;
  clock: { nowIso(): string };
} => ({
  tenantApiKeys: {
    listByTenant: async (tenantId) => rows.filter((r) => r.tenantId === tenantId),
    create: async () => undefined,
    findActiveByHash: async (tenantId, keyHash) =>
      rows.find((r) => r.tenantId === tenantId && r.keyHash === keyHash && r.revokedAt === null) ?? null,
    revoke: async () => null,
  },
  apiKeyCrypto: {
    generateSecret: () => 'secret',
    hash: (secret) => `hash:${secret}`,
  },
  clock: { nowIso: () => NOW },
});

describe('authenticateApiKey', () => {
  it('accepts a valid active key', async () => {
    const result = await authenticateApiKey('t1', 'secret', apiKeyDeps([apiKeyRow({})]));
    expect(result).toMatchObject({ ok: true, value: { id: 'key-1' } });
  });

  it('rejects a missing key', async () => {
    const result = await authenticateApiKey('t1', '   ', apiKeyDeps([apiKeyRow({})]));
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('rejects a wrong key', async () => {
    const result = await authenticateApiKey('t1', 'nope', apiKeyDeps([apiKeyRow({})]));
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('rejects a revoked key', async () => {
    const result = await authenticateApiKey('t1', 'secret', apiKeyDeps([apiKeyRow({ revokedAt: NOW })]));
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('rejects an expired key', async () => {
    const result = await authenticateApiKey(
      't1',
      'secret',
      apiKeyDeps([apiKeyRow({ expiresAt: '1998-05-31T23:59:59.999Z' })]),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('rejects a key that belongs to another tenant', async () => {
    const result = await authenticateApiKey('t2', 'secret', apiKeyDeps([apiKeyRow({})]));
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });
});
