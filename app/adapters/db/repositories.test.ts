import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  NO_DM_BLOCKS,
  DELETED_MEMBER_DISPLAY,
  err,
  invoiceVatTreatmentsEqual,
  memberTombstone,
  ok,
  validation,
  shippingRatesSchema,
} from '#core/domain/index.js';
import type {
  CourseLesson,
  CourseModule,
  Course,
  DmConversation,
  DmMessage,
  DmReport,
  Member,
  MemberEvent,
  MemberBlock,
  MemberSubscription,
  Notification,
  Order,
  Post,
  PostReport,
  ProcessedPaymentEvent,
  ImportAuditEvent,
  Product,
  ProductGrant,
  ProductPrice,
  Space,
  SpaceEvent,
  TenantApiKey,
  TenantDomain,
  TenantSecret,
} from '#core/domain/index.js';

import { surfaceOriginsFixture } from '#core/server/testing/surface-origin-fakes.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { createObjectStorageFake, fakeStorageSecrets } from '#core/server/testing/object-storage-fake.js';
import type { DomainProvisioner } from '#core/server/ports.js';
import { runTenantDomainChecks, type TenantDomainDeps } from '#core/server/usecases/tenant-domains.js';
import type { Db } from './client.js';
import {
  createAccountAvatarRepository,
  createAccountAvatarTenantReader,
  createAccountIdentityReader,
  createAccountSecurityReader,
  createAvatarSourceReader,
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createCheckoutConsentCaptureRepository,
  createDevSinkPurge,
  createHealthPort,
  createMemberCourseProgressRepository,
  createMemberErasureRepository,
  createMemberRepository,
  createDmConversationRepository,
  createDmConversationStateRepository,
  createDmMessageRepository,
  createDmReportRepository,
  createMemberBlockRepository,
  createMemberSubscriptionRepository,
  createNotificationRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createPostRepository,
  createPostReportRepository,
  createProcessedPaymentEventRepository,
  createPurchaseRepository,
  createProductGrantRepository,
  createProductPriceRepository,
  createProductRepository,
  createSpaceEventRepository,
  createSpaceEventRsvpRepository,
  createSpaceRepository,
  createSpaceSeenRepository,
  createTenantAccessReader,
  createTenantDomainEventRepository,
  createTenantDomainRepository,
  createTenantApiKeyRepository,
  createApiKeyRateLimitRepository,
  createPublicRateLimitRepository,
  createCertificateAdmissionDirectory,
  createTenantDirectory,
  createTenantRepository,
  createTermsConsentRepository,
  createTenantSecretRepository,
  createTenantSecretScan,
  createUserDisplayReader,
} from './repositories.js';
import { providerCustomerOwners, tenantDomainEvents, tenantDomains } from './schema.js';
import { appendGrantMemberEvent, createMemberEventRepository } from './member-events.js';
import { createImportAuditEventRepository } from './import-audit-events.js';
import {
  createCouponRedemptionRepository,
  createCouponStatsRepository,
  createProductPriceHistoryRepository,
} from './coupon-repositories.js';
import { createInvoiceRepository } from './invoice-repositories.js';
import { createAutoInvoiceJobRepository } from './auto-invoice-jobs.js';
import { recordFulfilledCheckoutConsents } from '#core/server/usecases/fulfilled-checkout-consents.js';
import { writeSettings } from '#core/server/testing/tenant-settings-fake.js';
import { createConsentDefinitionRepository, createMarketingConsentRepository, createConsentConfirmationTokenRepository } from './marketing-repositories.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createMemberErasureRequestRepository } from './member-erasure-requests.js';
import {
  account,
  autoInvoiceJobs,
  consents,
  consentConfirmationTokens,
  couponRedemptions,
  couponCheckoutSessions,
  dmReports,
  coupons,
  courses,
  devEmails,
  devMagicLinks,
  emailOutbox,
  emailEvents,
  invoices,
  erasedMemberImports,
  marketingMemberSyncJobs,
  memberBlocks,
  memberCourseProgress,
  memberEvents,
  memberSubscriptions,
  members,
  memberErasureRequestEvents,
  orders,
  postReportEvents,
  postReports,
  posts,
  processedPaymentEvents,
  productGrants,
  productPriceHistory,
  productPrices,
  products,
  tenants,
  suppressions,
  twoFactor,
  user,
} from './schema.js';
import { createNotificationFanoutJobRepository, insertFanoutJob } from './notification-fanout-jobs.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';

const NOW = '1998-07-14T10:00:00.000Z';
const PAST = '1998-01-01T00:00:00.000Z';
const FUTURE = '1998-12-01T00:00:00.000Z';

const ACME = 'tenant-acme';
const GLOBEX = 'tenant-globex';

const deferredSignal = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
};

let db: Db;
let closeTestDatabase: () => Promise<void>;
const emailHmac = { compute: (tenantId: string, email: string) => `${tenantId}:${email.trim().toLowerCase()}` };

afterAll(async () => {
  await closeTestDatabase();
});

const product = (over: Partial<Product> & { id: string; tenantId: string }): Product => ({
  type: 'course',
  slug: over.id,
  title: 'Course',
  description: 'desc',
  coverUrl: null,
  priceCents: 4900,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: true,
  accessItems: [],
  legacyId: null,
  createdAt: NOW,
  ...over,
});

const price = (over: Partial<ProductPrice> & { id: string; tenantId: string; productId: string }): ProductPrice => ({
  kind: 'recurring',
  interval: 'month',
  amountCents: 2900,
  currency: 'PLN',
  active: true,
  createdAt: NOW,
  ...over,
});

const grant = (over: Partial<ProductGrant> & { id: string; tenantId: string; memberId: string; productId: string }): ProductGrant => ({
  mode: 'live',
  source: 'stripe',
  startsAt: PAST,
  expiresAt: FUTURE,
  legacyId: null,
  createdAt: NOW,
  ...over,
});

const order = (over: Partial<Order> & { id: string; tenantId: string; memberId: string; productId: string }): Order => ({
  mode: 'live',
  priceId: null,
  kind: 'one_time',
  status: 'paid',
  amountCents: 4900,
  currency: 'PLN',
  provider: 'stripe',
  providerObjectIds: {},
  couponId: null,
  discountCents: 0,
  createdAt: NOW,
  ...over,
});

const subscription = (
  over: Partial<MemberSubscription> & { id: string; tenantId: string; memberId: string; productId: string; priceId: string },
): MemberSubscription => ({
  mode: 'live',
  provider: 'stripe',
  providerSubscriptionId: 'psub-1',
  status: 'active',
  currentPeriodEnd: FUTURE,
  cancelAtPeriodEnd: false,
  couponId: null,
  couponDiscountCents: 0,
  couponRecurringDuration: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const member = (over: Partial<Member> & { id: string; tenantId: string; userId: string }): Member => ({
  email: 'member@together.dev',
  displayName: null,
  tags: [],
  marketingConsents: {},
  externalCustomerIds: {},
  createdAt: NOW,
  deletedAt: null,
  ...over,
  bannedAt: over.bannedAt ?? null,
  bannedReason: over.bannedReason ?? null,
  bannedByUserId: over.bannedByUserId ?? null,
  dmOptOutAt: over.dmOptOutAt ?? null,
});

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_repositories_test', baseDatabaseUrl);
  db = testDatabase.db;
  closeTestDatabase = testDatabase.close;

  await db.insert(user).values([
    { id: 'user-acme-owner', name: 'Acme Owner', email: 'owner-acme@together.dev' },
    { id: 'user-globex-owner', name: 'Globex Owner', email: 'owner-globex@together.dev' },
    { id: 'user-acme-member', name: 'Acme Member', email: 'buyer-acme@together.dev' },
    { id: 'user-globex-member', name: 'Globex Member', email: 'buyer-globex@together.dev' },
  ]);

  const tenants = createTenantRepository(db);
  await tenants.createTenantWithOwnerGrant({
    tenant: { id: ACME, slug: 'acme', name: 'Acme', createdAt: NOW },
    ownerGrant: { id: 'admin-acme', userId: 'user-acme-owner', staffRole: 'owner' },
  });
  await tenants.createTenantWithOwnerGrant({
    tenant: { id: GLOBEX, slug: 'globex', name: 'Globex', createdAt: NOW },
    ownerGrant: { id: 'admin-globex', userId: 'user-globex-owner', staffRole: 'owner' },
  });

  const members = createMemberRepository(db);
  await members.create(ACME, member({ id: 'mem-acme', tenantId: ACME, userId: 'user-acme-member', email: 'buyer-acme@together.dev' }));
  await members.create(GLOBEX, member({ id: 'mem-globex', tenantId: GLOBEX, userId: 'user-globex-member', email: 'buyer-globex@together.dev' }));

  const products = createProductRepository(db);
  await products.create(ACME, product({ id: 'prod-acme', tenantId: ACME, title: 'Acme Course' }));
  await products.create(ACME, product({ id: 'prod-acme-draft', tenantId: ACME, title: 'Draft', published: false }));
  await products.create(GLOBEX, product({ id: 'prod-globex', tenantId: GLOBEX, title: 'Globex Course' }));

  const prices = createProductPriceRepository(db);
  await prices.create(ACME, price({ id: 'price-acme', tenantId: ACME, productId: 'prod-acme' }));

  const grants = createProductGrantRepository(db);
  await grants.createGrant(ACME, grant({ id: 'grant-acme', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme' }));
  await grants.createGrant(GLOBEX, grant({ id: 'grant-globex', tenantId: GLOBEX, memberId: 'mem-globex', productId: 'prod-globex' }));

  const orders = createOrderRepository(db);
  await orders.create(ACME, order({ id: 'order-acme-1', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme', createdAt: NOW }));
  await orders.create(ACME, order({ id: 'order-acme-2', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme', status: 'failed', createdAt: NOW }));
  await orders.create(GLOBEX, order({ id: 'order-globex', tenantId: GLOBEX, memberId: 'mem-globex', productId: 'prod-globex', createdAt: NOW }));

  const subs = createMemberSubscriptionRepository(db);
  await subs.create(ACME, subscription({ id: 'sub-acme', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme', priceId: 'price-acme', providerSubscriptionId: 'psub-acme' }));
});

describe('tenant directory', () => {
  it('lists every tenant off production', async () => {
    const listed = await createTenantDirectory(db).listAll();

    expect(listed.map((tenant) => tenant.id).sort()).toEqual([ACME, GLOBEX]);
  });

  it('hides the smoke tenant on production', async () => {
    const listed = await createTenantDirectory(db, true).listAll();

    expect(listed.map((tenant) => tenant.id)).toEqual([GLOBEX]);
  });
});

describe('dev sink purge', () => {
  it('reports deleted rows and leaves both sinks empty', async () => {
    await db.insert(devMagicLinks).values({
      email: 'purge@together.dev',
      url: 'http://localhost/magic',
      token: 'purge-token',
      createdAt: NOW,
    });
    await db.insert(devEmails).values({
      to: 'purge@together.dev',
      subject: 'Subject',
      html: '<p>Body</p>',
      text: 'Body',
      createdAt: NOW,
    });

    await expect(createDevSinkPurge(db).purge()).resolves.toEqual({ magicLinks: 1, emails: 1 });
    await expect(db.select().from(devMagicLinks)).resolves.toEqual([]);
    await expect(db.select().from(devEmails)).resolves.toEqual([]);
  });
});

describe('product repository', () => {
  it('lists only the calling tenant products and honours the published filter', async () => {
    const repo = createProductRepository(db);
    const all = await repo.listByTenant(ACME);
    expect(all.map((p) => p.id).sort()).toEqual(['prod-acme', 'prod-acme-draft']);
    const published = await repo.listPublishedByTenant(ACME);
    expect(published.map((p) => p.id)).toEqual(['prod-acme']);
  });

  it('does not resolve a product across tenants', async () => {
    const repo = createProductRepository(db);
    expect(await repo.findById(ACME, 'prod-acme')).toMatchObject({ id: 'prod-acme', title: 'Acme Course' });
    expect(await repo.findById(GLOBEX, 'prod-acme')).toBeNull();
    expect((await repo.findByIds(ACME, ['prod-acme', 'prod-globex'])).map((product) => product.id))
      .toEqual(['prod-acme']);
  });

  it('returns slug_taken for the tenant slug unique constraint', async () => {
    const repo = createProductRepository(db);
    await expect(repo.create(ACME, product({
      id: 'prod-acme-duplicate-slug',
      tenantId: ACME,
      slug: 'prod-acme',
    }))).resolves.toBe('slug_taken');
  });

  it('stores the ordered gallery, defaults it to empty, and keeps the order through updates', async () => {
    const repo = createProductRepository(db);
    const gallery = [
      { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000002.webp', alt: 'Back view' },
      { url: 'https://cdn.example.test/front.jpg', alt: '' },
    ];
    await repo.create(GLOBEX, product({ id: 'prod-globex-gallery', tenantId: GLOBEX, images: gallery }));
    await db.insert(products).values({
      id: 'prod-globex-gallery-default', tenantId: GLOBEX, slug: 'prod-globex-gallery-default', title: 'Raw insert', description: '',
      priceCents: 100, currency: 'PLN', createdAt: NOW,
    });
    expect(await repo.findById(GLOBEX, 'prod-globex-gallery')).toMatchObject({ images: gallery });
    expect(await repo.findById(GLOBEX, 'prod-globex-gallery-default')).toMatchObject({ images: [] });

    const stored = await repo.findById(GLOBEX, 'prod-globex-gallery');
    if (stored === null) throw new Error('Gallery product missing');
    const version = {
      id: 'version-gallery', entityKind: 'product' as const, entityId: stored.id, schemaVersion: 12,
      payload: stored, createdAt: NOW, createdBy: null,
    };
    const reordered = [...gallery].reverse();
    expect(await repo.update(GLOBEX, { ...stored, images: reordered }, version)).toMatchObject({ images: reordered });
    expect(await repo.findById(GLOBEX, 'prod-globex-gallery')).toMatchObject({ images: reordered });
    const withoutGallery = { ...stored, title: 'Renamed' };
    delete withoutGallery.images;
    expect(await repo.update(GLOBEX, withoutGallery, { ...version, id: 'version-gallery-keep' }))
      .toMatchObject({ title: 'Renamed', images: reordered });
    expect(await repo.update(GLOBEX, { ...stored, images: [] }, { ...version, id: 'version-gallery-2' })).toMatchObject({ images: [] });
    expect(await repo.findById(ACME, 'prod-globex-gallery')).toBeNull();
  });

  it('writes only the checkout consents and keeps the stored access list when the access list is left out', async () => {
    const repo = createProductRepository(db);
    await repo.create(GLOBEX, product({ id: 'prod-globex-consents', tenantId: GLOBEX, slug: 'prod-globex-consents' }));
    await db.update(products).set({ accessItems: [{ level: 'course', courseId: 'course-kept' }] })
      .where(and(eq(products.tenantId, GLOBEX), eq(products.id, 'prod-globex-consents')));
    expect(await repo.updateAccessItems(GLOBEX, 'prod-globex-consents', null, undefined, ['consent-kept']))
      .toMatchObject({ accessItems: [{ level: 'course', courseId: 'course-kept' }], checkoutConsentDefinitionIds: ['consent-kept'] });
  });

  it('stores the sales channel, defaults it to any, and returns it on every product read', async () => {
    const repo = createProductRepository(db);
    await repo.create(GLOBEX, product({ id: 'prod-globex-link-only', tenantId: GLOBEX, salesChannel: 'sales_links_only' }));
    await db.insert(products).values({
      id: 'prod-globex-sql-default', tenantId: GLOBEX, slug: 'prod-globex-sql-default', title: 'Raw insert', description: '',
      priceCents: 100, currency: 'PLN', createdAt: NOW,
    });
    expect(await repo.findById(GLOBEX, 'prod-globex-link-only')).toMatchObject({ salesChannel: 'sales_links_only' });
    expect(await repo.findById(GLOBEX, 'prod-globex-sql-default')).toMatchObject({ salesChannel: 'any' });

    const linkOnly = await repo.findById(GLOBEX, 'prod-globex-link-only');
    if (linkOnly === null) throw new Error('Link-only product missing');
    const version = {
      id: 'version-sales-channel', entityKind: 'product' as const, entityId: linkOnly.id, schemaVersion: 10,
      payload: linkOnly, createdAt: NOW, createdBy: null,
    };
    const staleRead = await repo.update(GLOBEX, { ...linkOnly, salesChannel: 'any' }, version);
    expect(staleRead).toMatchObject({ salesChannel: 'any' });
    expect(await repo.update(GLOBEX, { ...linkOnly, salesChannel: 'sales_links_only' }, { ...version, id: 'version-sales-channel-2' }))
      .toMatchObject({ salesChannel: 'sales_links_only' });
    if (staleRead === null) throw new Error('Stale read missing');
    const { salesChannel: staleChannel, ...staleWithoutChannel } = staleRead;
    expect(staleChannel).toBe('any');
    expect(await repo.update(GLOBEX, { ...staleWithoutChannel, title: 'Renamed link-only' }, { ...version, id: 'version-sales-channel-3' }))
      .toMatchObject({ title: 'Renamed link-only', salesChannel: 'sales_links_only' });

    await createMemberRepository(db).create(GLOBEX, member({ id: 'mem-globex-link', tenantId: GLOBEX, userId: 'user-globex-link', email: 'link-buyer@together.dev' }));
    await createProductGrantRepository(db).createGrant(GLOBEX, grant({ id: 'grant-globex-link', tenantId: GLOBEX, memberId: 'mem-globex-link', productId: 'prod-globex-link-only' }));
    expect(await createProductGrantRepository(db).listGrantedProducts(GLOBEX, 'mem-globex-link'))
      .toEqual([expect.objectContaining({ id: 'prod-globex-link-only', salesChannel: 'sales_links_only' })]);
    await expect(db.insert(products).values({
      id: 'prod-globex-bad-channel', tenantId: GLOBEX, slug: 'prod-globex-bad-channel', title: 'Bad channel', description: '',
      priceCents: 100, currency: 'PLN', createdAt: NOW, salesChannel: sql`'catalogue'`,
    })).rejects.toThrow();
  });
  it('round-trips the responsible person and reads stored safety information without it as a manufacturer in the EU', async () => {
    const repo = createProductRepository(db);
    const manufacturer = { manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road, Example City', manufacturerEmail: 'safety@example.test', modelIdentifier: 'LAMP-2' };
    const responsiblePerson = { responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Example Street 1, 00-001 Warsaw', responsiblePersonEmail: 'eu-rep@example.test' };
    await repo.create(GLOBEX, product({
      id: 'prod-globex-outside-eu', tenantId: GLOBEX, type: 'physical',
      compliance: { ...manufacturer, ...responsiblePerson, manufacturerOutsideEu: true, safetyWarnings: '' },
    }));
    await db.insert(products).values({
      id: 'prod-globex-legacy-compliance', tenantId: GLOBEX, slug: 'prod-globex-legacy-compliance', title: 'Stored before', description: '',
      priceCents: 100, currency: 'PLN', createdAt: NOW, compliance: sql`${JSON.stringify({ ...manufacturer, safetyWarnings: '' })}::jsonb`,
    });
    expect((await repo.findById(GLOBEX, 'prod-globex-outside-eu'))?.compliance)
      .toEqual({ ...manufacturer, ...responsiblePerson, manufacturerOutsideEu: true, safetyWarnings: '' });
    expect((await repo.findById(GLOBEX, 'prod-globex-legacy-compliance'))?.compliance)
      .toEqual({ ...manufacturer, manufacturerOutsideEu: false, safetyWarnings: '' });
  });
});

describe('member repository', () => {
  it('finds members by id and email within a tenant only', async () => {
    const repo = createMemberRepository(db);
    expect(await repo.findById(ACME, 'mem-acme')).toMatchObject({ id: 'mem-acme' });
    expect(await repo.findById(GLOBEX, 'mem-acme')).toBeNull();
    expect(await repo.findByEmail(ACME, 'buyer-acme@together.dev')).toMatchObject({ id: 'mem-acme' });
    expect(await repo.findByEmail(GLOBEX, 'buyer-acme@together.dev')).toBeNull();
  });

  it('lists members with their active product ids', async () => {
    const repo = createMemberRepository(db);
    const rows = await repo.listWithProductIds(ACME, NOW);
    const acmeMember = rows.find((r) => r.id === 'mem-acme');
    expect(acmeMember?.activeProductIds).toContain('prod-acme');
  });

  it('sets and clears the display name inside the owning tenant only', async () => {
    const repo = createMemberRepository(db);

    expect(await repo.updateDisplayName(ACME, 'mem-acme', 'Ada L.')).toMatchObject({
      id: 'mem-acme',
      displayName: 'Ada L.',
    });
    expect(await repo.findById(ACME, 'mem-acme')).toMatchObject({ displayName: 'Ada L.' });
    expect(await repo.updateDisplayName(GLOBEX, 'mem-acme', 'Stolen')).toBeNull();
    expect(await repo.findById(ACME, 'mem-acme')).toMatchObject({ displayName: 'Ada L.' });
    expect(await repo.updateDisplayName(ACME, 'mem-acme', null)).toMatchObject({
      displayName: null,
    });
  });

  it('stores a nullable video autoplay preference', async () => {
    const repo = createMemberRepository(db);
    const memberId = 'mem-acme-video-autoplay';
    await repo.create(ACME, member({
      id: memberId,
      tenantId: ACME,
      userId: 'user-acme-video-autoplay',
      email: 'video-autoplay@together.dev',
    }));

    expect(await repo.findById(ACME, memberId)).toMatchObject({ videoAutoplay: null });
    expect(await repo.updateVideoAutoplay(ACME, memberId, true)).toMatchObject({ videoAutoplay: true });
    expect(await repo.findById(ACME, memberId)).toMatchObject({ videoAutoplay: true });
    expect(await repo.updateVideoAutoplay(ACME, memberId, false)).toMatchObject({ videoAutoplay: false });
    expect(await repo.findById(ACME, memberId)).toMatchObject({ videoAutoplay: false });
  });

  it('updates ban state and appends its event atomically', async () => {
    const repo = createMemberRepository(db);
    const event = {
      id: 'member-event-acme-ban',
      tenantId: ACME,
      memberId: 'mem-acme',
      type: 'banned' as const,
      payload: { reason: 'Repeated abuse', actorUserId: 'user-acme-owner' },
      occurredAt: NOW,
    };

    await expect(repo.setBanned(
      ACME,
      {
        memberId: 'mem-acme',
        bannedAt: NOW,
        reason: event.payload.reason,
        actorUserId: event.payload.actorUserId,
      },
      { ...event, id: 'member-event-invalid', memberId: 'missing-member' },
    )).rejects.toThrow();
    expect(await repo.findById(ACME, 'mem-acme')).toMatchObject({ bannedAt: null });

    await expect(repo.setBanned(
      ACME,
      {
        memberId: 'mem-acme',
        bannedAt: NOW,
        reason: event.payload.reason,
        actorUserId: event.payload.actorUserId,
      },
      event,
    )).resolves.toMatchObject({
      bannedAt: NOW,
      bannedReason: event.payload.reason,
      bannedByUserId: event.payload.actorUserId,
    });
    expect(await db.select().from(memberEvents).where(eq(memberEvents.id, event.id))).toMatchObject([
      {
        tenantId: ACME,
        memberId: 'mem-acme',
        type: 'banned',
        payload: event.payload,
      },
    ]);
    expect(
      (await repo.listWithProductIds(ACME, NOW)).find((row) => row.id === 'mem-acme'),
    ).toMatchObject({ bannedAt: NOW, bannedReason: event.payload.reason });
  });
});

describe('member event repository', () => {
  describe('grant event delivery', () => {
    const deliveredEvent: Extract<MemberEvent, { type: 'grant' }> = {
      id: `grant-transition:${JSON.stringify([ACME, 'shared-grant', 0])}`,
      tenantId: ACME,
      memberId: 'mem-acme',
      type: 'grant',
      payload: {
        grantId: 'shared-grant',
        productId: 'prod-acme',
        source: 'manual',
        startsAt: PAST,
        expiresAt: FUTURE,
      },
      occurredAt: NOW,
    };

    afterEach(async () => {
      await db.delete(memberEvents).where(and(
        inArray(memberEvents.tenantId, [ACME, GLOBEX]),
        sql`${memberEvents.payload}->>'grantId' = 'shared-grant'`,
      ));
    });

    it('deduplicates concurrent deliveries with the same tenant, key, and content', async () => {
      const repo = createMemberEventRepository(db);
      await Promise.all([
        appendGrantMemberEvent(db, deliveredEvent, 0),
        appendGrantMemberEvent(db, deliveredEvent, 0),
      ]);
      const events = await repo.listForMember(ACME, 'mem-acme');
      expect(events.filter((event) => event.id === deliveredEvent.id)).toEqual([deliveredEvent]);
    });

    it('persists the same event key independently in two tenants', async () => {
      const repo = createMemberEventRepository(db);
      const otherEvent = {
        ...deliveredEvent, tenantId: GLOBEX, memberId: 'mem-globex',
        id: `grant-transition:${JSON.stringify([GLOBEX, 'shared-grant', 0])}`,
      };
      await appendGrantMemberEvent(db, deliveredEvent, 0);
      await appendGrantMemberEvent(db, otherEvent, 0);
      expect(await repo.listForMember(ACME, 'mem-acme')).toContainEqual(deliveredEvent);
      expect(await repo.listForMember(GLOBEX, 'mem-globex')).toContainEqual(otherEvent);
    });

    it.each([
      { occurredAt: FUTURE },
      { memberId: 'different-member' },
      { type: 'revoke' as const, payload: { grantId: 'shared-grant', productId: 'prod-acme', expiresAt: NOW } },
      { payload: { ...deliveredEvent.payload, expiresAt: null } },
    ])('rejects conflicting content under an existing event key: %j', async (change) => {
      const repo = createMemberEventRepository(db);
      await appendGrantMemberEvent(db, deliveredEvent, 0);
      await expect(appendGrantMemberEvent(db, { ...deliveredEvent, ...change }, 0)).rejects.toThrow(
        'Member event idempotency key collision',
      );
      expect(await repo.listForMember(ACME, 'mem-acme')).toContainEqual(deliveredEvent);
    });
  });

  it('merges commerce, access, subscription, and learning events newest-first', async () => {
    await createCourseRepository(db).create(ACME, {
      id: 'course-member-events',
      tenantId: ACME,
      name: 'Member events course',
      description: '',
      imageUrl: null,
      moduleOrder: [],
      publiclyVisible: false,
      legacyId: null,
      createdAt: NOW,
    });
    const progress = createMemberCourseProgressRepository(db);
    const row = await progress.setLastViewed(ACME, {
      id: 'progress-member-events',
      memberId: 'mem-acme',
      courseId: 'course-member-events',
      now: PAST,
    });
    await progress.update(ACME, {
      ...row,
      memberId: 'mem-globex',
      completedLessonIds: ['lesson-member-events'],
      updatedAt: FUTURE,
    });

    const events = await createMemberEventRepository(db).listForMember(ACME, 'mem-acme');
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining([
      'purchase',
      'grant',
      'subscription-change',
      'lesson-completion',
    ]));
    expect(events[0]).toMatchObject({
      type: 'lesson-completion',
      payload: { courseId: 'course-member-events', lessonId: 'lesson-member-events' },
    });
    expect(events.every((event) => event.tenantId === ACME && event.memberId === 'mem-acme')).toBe(true);

    await db.delete(memberCourseProgress).where(eq(memberCourseProgress.id, 'progress-member-events'));
    await db.delete(courses).where(eq(courses.id, 'course-member-events'));
  });

  it('stores open event types and skips rows unsupported by the current registry', async () => {
    await db.insert(memberEvents).values([
      {
        id: 'member-event-open-type',
        tenantId: ACME,
        memberId: 'mem-acme',
        type: 'community-post',
        payload: { postId: 'post-1' },
        occurredAt: NOW,
      },
      {
        id: 'member-event-invalid-payload',
        tenantId: ACME,
        memberId: 'mem-acme',
        type: 'purchase',
        payload: { orderId: 'legacy-order' },
        occurredAt: NOW,
      },
    ]);
    const [stored] = await db.select({
      type: memberEvents.type,
      payload: memberEvents.payload,
    }).from(memberEvents).where(eq(memberEvents.id, 'member-event-open-type'));
    expect(stored).toEqual({ type: 'community-post', payload: { postId: 'post-1' } });
    const visible = await createMemberEventRepository(db).listForMember(ACME, 'mem-acme');
    expect(visible.map((event) => event.id)).not.toEqual(expect.arrayContaining([
      'member-event-open-type',
      'member-event-invalid-payload',
    ]));
    await db.delete(memberEvents).where(inArray(memberEvents.id, [
      'member-event-open-type',
      'member-event-invalid-payload',
    ]));
  });
});

describe('member course progress repository', () => {
  const courseRow = (id: string): Course => ({
    id, tenantId: ACME, name: id, description: '', imageUrl: null, moduleOrder: [], publiclyVisible: false, legacyId: null, createdAt: NOW,
  });
  const seed = async () => {
    await createCourseRepository(db).create(ACME, courseRow('course-progress-a'));
    await createCourseRepository(db).create(ACME, courseRow('course-progress-b'));
    await createCourseRepository(db).create(ACME, courseRow('course-progress-c'));
    await db.insert(memberCourseProgress).values([
      { id: 'progress-a', tenantId: ACME, memberId: 'mem-acme', courseId: 'course-progress-a', completedLessonIds: ['lesson-shared', 'lesson-kept'], updatedAt: PAST },
      { id: 'progress-b', tenantId: ACME, memberId: 'mem-acme', courseId: 'course-progress-b', completedLessonIds: ['lesson-shared'], updatedAt: PAST },
      { id: 'progress-c', tenantId: ACME, memberId: 'mem-acme', courseId: 'course-progress-c', completedLessonIds: ['lesson-shared'], updatedAt: PAST },
    ]);
  };
  const completions = async () => Object.fromEntries((await db
    .select({ id: memberCourseProgress.id, completedLessonIds: memberCourseProgress.completedLessonIds })
    .from(memberCourseProgress)
    .where(inArray(memberCourseProgress.id, ['progress-a', 'progress-b', 'progress-c'])))
    .map((row) => [row.id, row.completedLessonIds]));

  afterEach(async () => {
    await db.execute(sql`drop trigger if exists fail_progress_b on member_course_progress`);
    await db.execute(sql`drop function if exists fail_progress_b()`);
    await db.delete(memberCourseProgress).where(inArray(memberCourseProgress.id, ['progress-a', 'progress-b', 'progress-c']));
    await db.delete(courses).where(inArray(courses.id, ['course-progress-a', 'course-progress-b', 'course-progress-c']));
  });

  it('removes a completed lesson from every named course row of the member and leaves the others', async () => {
    await seed();
    const saved = await createMemberCourseProgressRepository(db).removeCompletedLesson(ACME, {
      memberId: 'mem-acme', courseIds: ['course-progress-b', 'course-progress-a', 'course-missing'], lessonId: 'lesson-shared', now: NOW,
    });
    expect(saved.map((row) => [row.courseId, row.completedLessonIds, row.updatedAt])).toEqual([
      ['course-progress-a', ['lesson-kept'], NOW],
      ['course-progress-b', [], NOW],
    ]);
    expect(await createMemberCourseProgressRepository(db).removeCompletedLesson(GLOBEX, {
      memberId: 'mem-acme', courseIds: ['course-progress-c'], lessonId: 'lesson-shared', now: NOW,
    })).toEqual([]);
    expect(await completions()).toEqual({ 'progress-a': ['lesson-kept'], 'progress-b': [], 'progress-c': ['lesson-shared'] });
  });

  it('keeps every row completed when one of the removals fails', async () => {
    await seed();
    await db.execute(sql`create function fail_progress_b() returns trigger language plpgsql as $body$
      begin raise exception 'progress write refused'; end $body$`);
    await db.execute(sql`create trigger fail_progress_b before update on member_course_progress
      for each row when (new.id = 'progress-b') execute function fail_progress_b()`);

    await expect(createMemberCourseProgressRepository(db).removeCompletedLesson(ACME, {
      memberId: 'mem-acme', courseIds: ['course-progress-a', 'course-progress-b'], lessonId: 'lesson-shared', now: NOW,
    })).rejects.toThrow();
    expect(await completions()).toEqual({
      'progress-a': ['lesson-shared', 'lesson-kept'], 'progress-b': ['lesson-shared'], 'progress-c': ['lesson-shared'],
    });
  });
});

describe('purchase repository', () => {
  it('records the access change created by a simulated purchase', async () => {
    await db.insert(user).values({
      id: 'user-simulated-purchase',
      name: 'Simulated Buyer',
      email: 'simulated-buyer@together.dev',
    });
    const result = await createPurchaseRepository(db).createMemberGrant({
      tenantId: ACME,
      userId: 'user-simulated-purchase',
      email: 'simulated-buyer@together.dev',
      memberId: 'member-simulated-purchase',
      grantId: 'grant-simulated-purchase',
      productId: 'prod-acme',
      createdAt: NOW,
    });

    expect(result.grantCreated).toBe(true);
    expect(await db.select().from(marketingMemberSyncJobs).where(and(eq(marketingMemberSyncJobs.tenantId, ACME), eq(marketingMemberSyncJobs.memberId, 'member-simulated-purchase')))).toMatchObject([{ status: 'pending' }]);
    expect(await createMemberEventRepository(db).listForMember(
      ACME,
      'member-simulated-purchase',
    )).toContainEqual(expect.objectContaining({
      type: 'grant',
      payload: {
        grantId: 'grant-simulated-purchase',
        productId: 'prod-acme',
        source: 'simulated',
        startsAt: NOW,
        expiresAt: null,
      },
    }));

    await db.delete(memberEvents).where(eq(memberEvents.memberId, 'member-simulated-purchase'));
    await db.delete(productGrants).where(eq(productGrants.memberId, 'member-simulated-purchase'));
    await db.delete(members).where(eq(members.id, 'member-simulated-purchase'));
    await db.delete(user).where(eq(user.id, 'user-simulated-purchase'));
  });
});

describe('post report repository', () => {
  it('deduplicates member and heuristic reports and resolves a post queue atomically', async () => {
    await db.insert(posts).values({
      id: 'post-acme-report',
      tenantId: ACME,
      contextKind: 'space',
      contextId: 'space-acme',
      parentPostId: null,
      rootPostId: 'post-acme-report',
      authorUserId: 'user-acme-owner',
      authorDisplay: 'Acme Owner',
      authorIsStaff: true,
      body: 'Report target',
      createdAt: NOW,
    });

    const repo = createPostReportRepository(db);
    const memberReport = {
      id: 'report-acme-member',
      tenantId: ACME,
      postId: 'post-acme-report',
      reporterUserId: 'user-acme-member',
      reporterDisplay: 'Acme Member',
      source: 'member' as const,
      reason: 'spam' as const,
      note: null,
      signals: null,
      status: 'open' as const,
      createdAt: NOW,
      resolvedAt: null,
      resolvedByUserId: null,
    };
    const openedEvent = {
      id: 'report-event-acme-member-opened',
      tenantId: ACME,
      reportId: memberReport.id,
      postId: memberReport.postId,
      type: 'opened' as const,
      occurredAt: NOW,
    };

    await expect(repo.open(
      ACME,
      { ...memberReport, id: 'report-acme-rollback' },
      { ...openedEvent, id: 'report-event-acme-rollback', reportId: 'missing-report' },
    )).rejects.toThrow();
    await expect(repo.findById(ACME, 'report-acme-rollback')).resolves.toBeNull();

    await expect(repo.open(ACME, memberReport, openedEvent)).resolves.toMatchObject({
      id: memberReport.id,
      source: 'member',
    });
    await expect(repo.open(
      ACME,
      { ...memberReport, id: 'report-acme-member-duplicate' },
      { ...openedEvent, id: 'report-event-acme-member-duplicate', reportId: 'report-acme-member-duplicate' },
    )).resolves.toBeNull();

    const heuristicReport: PostReport = {
      ...memberReport,
      id: 'report-acme-heuristic',
      reporterUserId: null,
      reporterDisplay: null,
      source: 'heuristic' as const,
      signals: ['link-flood'],
    };
    await expect(repo.open(
      ACME,
      heuristicReport,
      { ...openedEvent, id: 'report-event-acme-heuristic', reportId: heuristicReport.id },
    )).resolves.toMatchObject({ id: heuristicReport.id, source: 'heuristic' });
    await expect(repo.open(
      ACME,
      { ...heuristicReport, id: 'report-acme-heuristic-duplicate' },
      {
        ...openedEvent,
        id: 'report-event-acme-heuristic-duplicate',
        reportId: 'report-acme-heuristic-duplicate',
      },
    )).resolves.toBeNull();

    await expect(repo.resolveAllForPost(
      ACME,
      {
        postId: memberReport.postId,
        resolvedAt: FUTURE,
        resolvedByUserId: 'user-acme-owner',
      },
      (reportId) => ({
        id: `report-event-${reportId}-removed`,
        tenantId: ACME,
        reportId,
        postId: memberReport.postId,
        type: 'post_removed',
        occurredAt: FUTURE,
      }),
    )).resolves.toBe(2);
    await expect(repo.countOpen(ACME)).resolves.toBe(0);
    expect(
      await db
        .select()
        .from(postReportEvents)
        .where(eq(postReportEvents.postId, memberReport.postId)),
    ).toHaveLength(4);
  });
});

describe('product grant repository', () => {
  it('finds and lists grants scoped to the tenant, and filters active by window', async () => {
    const repo = createProductGrantRepository(db);
    expect(await repo.findGrant(ACME, 'mem-acme', 'prod-acme')).toMatchObject({ id: 'grant-acme' });
    expect(await repo.findGrant(GLOBEX, 'mem-acme', 'prod-acme')).toBeNull();

    const active = await repo.listActiveForMember(ACME, 'mem-acme', NOW);
    expect(active.map((g) => g.id)).toEqual(['grant-acme']);
    const afterExpiry = await repo.listActiveForMember(ACME, 'mem-acme', '1999-01-01T00:00:00.000Z');
    expect(afterExpiry).toEqual([]);

    const named = await repo.listForMemberWithProductNames(ACME, 'mem-acme', NOW);
    expect(named[0]).toMatchObject({ productName: 'Acme Course', active: true });
  });

  it('preserves repeated grant and revoke transitions even at the same timestamp', async () => {
    const repo = createProductGrantRepository(db);
    const events = createMemberEventRepository(db);
    const before = await events.listForMember(ACME, 'mem-acme');
    const window = { startsAt: PAST, expiresAt: FUTURE, occurredAt: NOW };
    await repo.setGrantWindow(ACME, 'grant-acme', window);
    await repo.revokeGrant(ACME, 'grant-acme', NOW);
    await repo.revokeGrant(ACME, 'grant-acme', NOW);
    await repo.setGrantWindow(ACME, 'grant-acme', window);
    await Promise.all([
      repo.setGrantWindow(ACME, 'grant-acme', window),
      repo.setGrantWindow(ACME, 'grant-acme', window),
    ]);
    await repo.revokeGrant(ACME, 'grant-acme', NOW);
    await repo.setGrantWindow(ACME, 'grant-acme', window);
    const previousIds = new Set(before.map((event) => event.id));
    const transitions = (await events.listForMember(ACME, 'mem-acme'))
      .filter((event) => !previousIds.has(event.id));
    expect(transitions.map((event) => event.type)).toEqual(['grant', 'revoke', 'grant', 'revoke']);
    expect(new Set(transitions.map((event) => event.id)).size).toBe(4);
    expect(transitions[0]?.payload).toEqual(transitions[2]?.payload);
    expect(transitions[1]?.payload).toEqual(transitions[3]?.payload);
    expect(await repo.findById(ACME, 'grant-acme')).toMatchObject({ startsAt: PAST, expiresAt: FUTURE });
    expect(await repo.setGrantWindow(GLOBEX, 'grant-acme', window)).toBeNull();
    expect(await repo.revokeGrant(GLOBEX, 'grant-acme', NOW)).toBeNull();
  });

  it('rolls back the grant projection when its next revision collides with different history', async () => {
    const repository = createProductGrantRepository(db);
    const [current] = await db.select().from(productGrants).where(and(
      eq(productGrants.tenantId, ACME), eq(productGrants.id, 'grant-acme'),
    ));
    if (current === undefined) throw new Error('Missing grant fixture');
    const revision = current.eventRevision + 1;
    await appendGrantMemberEvent(db, {
      tenantId: ACME, memberId: current.memberId, type: 'grant', occurredAt: NOW,
      payload: {
        grantId: current.id, productId: current.productId, source: current.source,
        startsAt: current.startsAt, expiresAt: current.expiresAt,
      },
    }, revision);
    try {
      await expect(repository.revokeGrant(ACME, current.id, NOW)).rejects.toThrow(
        'Member event idempotency key collision',
      );
      expect(await db.select().from(productGrants).where(and(
        eq(productGrants.tenantId, ACME), eq(productGrants.id, current.id),
      ))).toEqual([current]);
    } finally {
      await db.delete(memberEvents).where(and(
        eq(memberEvents.tenantId, ACME),
        eq(memberEvents.id, `grant-transition:${JSON.stringify([ACME, current.id, revision])}`),
      ));
    }
  });

  it('revokes a grant by setting its expiry', async () => {
    const repo = createProductGrantRepository(db);
    const revoked = await repo.revokeGrant(ACME, 'grant-acme', NOW);
    expect(revoked?.expiresAt).toBe(NOW);
    expect(await createMemberEventRepository(db).listForMember(ACME, 'mem-acme')).toContainEqual(
      expect.objectContaining({
        type: 'revoke',
        payload: { grantId: 'grant-acme', productId: 'prod-acme', expiresAt: NOW },
      }),
    );
    await repo.setGrantWindow(ACME, 'grant-acme', {
      startsAt: PAST,
      expiresAt: FUTURE,
      occurredAt: NOW,
    });
  });
});

describe('order repository', () => {
  it('finds checkout sessions only within the requested tenant and payment mode', async () => {
    const repo = createPaymentRefundRepository(db);
    await db.update(orders).set({ providerObjectIds: { checkoutSession: 'cs_live_repository123' } })
      .where(and(eq(orders.tenantId, ACME), eq(orders.id, 'order-acme-1')));
    await db.update(orders).set({ mode: 'test', providerObjectIds: { checkoutSession: 'cs_test_repository123' } })
      .where(and(eq(orders.tenantId, GLOBEX), eq(orders.id, 'order-globex')));
    try {
      expect(await repo.findOrderByProviderObjectIds(ACME, { checkoutSession: 'cs_live_repository123' }, 'live'))
        .toMatchObject({ id: 'order-acme-1', tenantId: ACME, mode: 'live', status: 'paid' });
      expect(await repo.findOrderByProviderObjectIds(ACME, { checkoutSession: 'cs_live_repository123' }, 'test'))
        .toBeNull();
      expect(await repo.findOrderByProviderObjectIds(GLOBEX, { checkoutSession: 'cs_live_repository123' }, 'live'))
        .toBeNull();
      expect(await repo.findOrderByProviderObjectIds(GLOBEX, { checkoutSession: 'cs_test_repository123' }, 'test'))
        .toMatchObject({ id: 'order-globex', tenantId: GLOBEX, mode: 'test', status: 'paid' });
      expect(await repo.findOrderByProviderObjectIds(GLOBEX, { checkoutSession: 'cs_test_repository123' }, 'live'))
        .toBeNull();
      expect(await repo.findOrderByProviderObjectIds(ACME, { checkoutSession: 'cs_live_unknown' }, 'live'))
        .toBeNull();
    } finally {
      await db.update(orders).set({ providerObjectIds: {} })
        .where(and(eq(orders.tenantId, ACME), eq(orders.id, 'order-acme-1')));
      await db.update(orders).set({ mode: 'live', providerObjectIds: {} })
        .where(and(eq(orders.tenantId, GLOBEX), eq(orders.id, 'order-globex')));
    }
  });

  it('never correlates orders on stored keys that are not Stripe object identifiers', async () => {
    const repo = createPaymentRefundRepository(db);
    await db.update(orders).set({ mode: 'test', providerObjectIds: { checkoutSession: 'cs_test_country123', customerCountry: 'PL', testPurchase: '1' } })
      .where(and(eq(orders.tenantId, ACME), eq(orders.id, 'order-acme-1')));
    try {
      expect(await repo.findOrderByProviderObjectIds(ACME, { customerCountry: 'PL' }, 'test')).toBeNull();
      expect(await repo.findOrderByProviderObjectIds(ACME, { testPurchase: '1' })).toBeNull();
      expect(await repo.findOrderByProviderObjectIds(ACME, { checkoutSession: 'cs_live_country123', customerCountry: 'PL', testPurchase: '1' }, 'test'))
        .toBeNull();
      expect(await repo.findOrderByProviderObjectIds(ACME, { checkoutSession: 'cs_test_country123', customerCountry: 'DE' }, 'test'))
        .toMatchObject({ id: 'order-acme-1', mode: 'test' });
    } finally {
      await db.update(orders).set({ mode: 'live', providerObjectIds: {} })
        .where(and(eq(orders.tenantId, ACME), eq(orders.id, 'order-acme-1')));
    }
  });

  it('paginates, filters by status, and isolates by tenant', async () => {
    const repo = createOrderRepository(db);
    const paid = await repo.list(ACME, { page: 1, pageSize: 20, status: 'paid' });
    expect(paid.total).toBe(1);
    expect(paid.orders[0]).toMatchObject({ id: 'order-acme-1', memberEmail: 'buyer-acme@together.dev', productTitle: 'Acme Course' });

    const all = await repo.list(ACME, { page: 1, pageSize: 20 });
    expect(all.total).toBe(2);

    const globex = await repo.list(GLOBEX, { page: 1, pageSize: 20 });
    expect(globex.total).toBe(1);

    const memberOrders = await repo.listForMember(ACME, 'mem-acme');
    expect(memberOrders.map((entry) => entry.memberId)).toEqual(['mem-acme', 'mem-acme']);
    expect(memberOrders[0]).toMatchObject({
      memberEmail: 'buyer-acme@together.dev',
      productTitle: 'Acme Course',
    });
    expect(await repo.listForMember(ACME, 'mem-globex')).toEqual([]);
  });

  it('sums paid revenue and counts every order since a cutoff', async () => {
    const repo = createOrderRepository(db);
    const revenue = await repo.revenueSince(ACME, PAST);
    expect(revenue).toEqual([{ currency: 'PLN', amountCents: 4900 }]);
    expect(await repo.countSince(ACME, PAST)).toBe(2);
  });

  it('lists only paid orders without a matching tenant member product grant', async () => {
    const repo = createOrderRepository(db);
    await repo.create(
      ACME,
      order({
        id: 'order-acme-missing-grant',
        tenantId: ACME,
        memberId: 'mem-acme',
        productId: 'prod-acme-draft',
        createdAt: NOW,
      }),
    );

    const rows = await repo.listPaidWithoutGrant(ACME, { paidBefore: NOW, limit: 10 });

    expect(rows).toEqual([
      expect.objectContaining({
        orderId: 'order-acme-missing-grant',
        memberEmail: 'buyer-acme@together.dev',
        productTitle: 'Draft',
      }),
    ]);
    expect(await repo.listPaidWithoutGrant(GLOBEX, { paidBefore: NOW, limit: 10 })).toEqual([]);
  });

  it.each([
    ['checkoutSession', 'cs-idempotent'],
    ['invoice', 'in-idempotent'],
  ])('deduplicates paid orders by provider %s', async (key, value) => {
    const repo = createOrderRepository(db);
    await Promise.all([
      repo.create(ACME, order({
        id: `order-${key}-one`,
        tenantId: ACME,
        memberId: 'mem-acme',
        productId: 'prod-acme',
        providerObjectIds: { [key]: value },
      })),
      repo.create(ACME, order({
        id: `order-${key}-two`,
        tenantId: ACME,
        memberId: 'mem-acme',
        productId: 'prod-acme',
        providerObjectIds: { [key]: value },
      })),
    ]);

    const rows = await db
      .select()
      .from(orders)
      .where(sql`${orders.providerObjectIds}->>${key} = ${value}`);
    expect(rows).toHaveLength(1);
  });
});

describe('coupon redemption repository', () => {
  it('serializes concurrent limit claims with their order inserts', async () => {
    await db.insert(coupons).values({
      id: 'coupon-race',
      tenantId: ACME,
      code: 'RACE',
      kind: 'percent',
      value: 50,
      scope: { kind: 'all' },
      appliesTo: 'both',
      recurringDuration: 'first_invoice',
      startsAt: null,
      endsAt: null,
      maxRedemptions: 1,
      maxRedemptionsPerMember: null,
      status: 'active',
      partnerLabel: null,
      stripeCouponId: null,
      stripePromotionCodeId: null,
      createdAt: NOW,
    });
    const repo = createCouponRedemptionRepository(db);
    const claim = (id: string) =>
      repo.createOrderAndClaim(ACME, {
        order: order({
          id: `coupon-order-${id}`,
          tenantId: ACME,
          memberId: 'mem-acme',
          productId: 'prod-acme',
          amountCents: 2450,
          couponId: 'coupon-race',
          discountCents: 2450,
          providerObjectIds: { checkoutSession: 'provider-race' },
        }),
        redemption: {
          id: `coupon-redemption-${id}`,
          tenantId: ACME,
          couponId: 'coupon-race',
          orderId: `coupon-order-${id}`,
          memberId: 'mem-acme',
          email: 'buyer-acme@together.dev',
          discountCents: 2450,
          createdAt: NOW,
        },
        event: {
          id: `coupon-redemption-event-${id}`,
          tenantId: ACME,
          redemptionId: `coupon-redemption-${id}`,
          couponId: 'coupon-race',
          orderId: `coupon-order-${id}`,
          type: 'redeemed',
          occurredAt: NOW,
        },
        maxRedemptions: 1,
        maxRedemptionsPerMember: null,
      });
    const results = await Promise.all([claim('one'), claim('two')]);

    expect(results.sort()).toEqual([false, true]);
    expect(
      await db
        .select()
        .from(couponRedemptions)
        .where(eq(couponRedemptions.couponId, 'coupon-race')),
    ).toHaveLength(1);
    const [redemption] = await db
      .select({ orderId: couponRedemptions.orderId })
      .from(couponRedemptions)
      .where(eq(couponRedemptions.couponId, 'coupon-race'));
    expect(await db.select().from(memberEvents).where(
      eq(memberEvents.id, `purchase:${redemption?.orderId ?? 'missing'}`),
    )).toMatchObject([{
      tenantId: ACME,
      memberId: 'mem-acme',
      type: 'purchase',
      payload: expect.objectContaining({
        orderId: redemption?.orderId,
        amountCents: 2450,
      }),
    }]);
    await db.insert(couponCheckoutSessions).values({
      id: 'coupon-race-session',
      tenantId: ACME,
      couponId: 'coupon-race',
      providerSessionId: 'provider-race',
      memberEmail: 'buyer-acme@together.dev',
      productId: 'prod-acme',
      priceId: null,
      originalCents: 4900,
      discountCents: 2450,
      finalCents: 2450,
      currency: 'PLN',
      startedAt: NOW,
    });
    await db.insert(couponCheckoutSessions).values({
      id: 'coupon-race-free-session',
      tenantId: ACME,
      couponId: 'coupon-race',
      providerSessionId: null,
      memberEmail: 'buyer-acme@together.dev',
      productId: 'prod-acme',
      priceId: null,
      originalCents: 4900,
      discountCents: 4900,
      finalCents: 0,
      currency: 'PLN',
      startedAt: NOW,
    });
    await db.insert(orders).values(order({
      id: 'coupon-order-free',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
      amountCents: 0,
      couponId: 'coupon-race',
      discountCents: 4900,
      provider: 'simulated',
      providerObjectIds: { checkoutSession: 'free_coupon-race-free-session' },
    }));
    await db.insert(couponRedemptions).values({
      id: 'coupon-redemption-free',
      tenantId: ACME,
      couponId: 'coupon-race',
      orderId: 'coupon-order-free',
      memberId: 'mem-acme',
      email: 'buyer-acme@together.dev',
      discountCents: 4900,
      createdAt: NOW,
    });
    const statsRepo = createCouponStatsRepository(db);
    const stats = await statsRepo.list(ACME, {
      limit: 10,
      since: '1998-07-01T00:00:00.000Z',
      through: '1998-07-31T23:59:59.999Z',
    });
    expect(stats.items).toMatchObject([
      {
        redemptions: 2,
        sessionsWithCode: 2,
        conversionRate: 1,
        grossAttributed: [{ currency: 'PLN', amountCents: 2450 }],
        discountGiven: [{ currency: 'PLN', amountCents: 7350 }],
      },
    ]);
    expect(await statsRepo.listOptions(ACME)).toContainEqual({
      id: 'coupon-race',
      code: 'RACE',
      status: 'active',
    });
  });
});

describe('product price history repository', () => {
  it('derives the lowest product price across replaced price rows', async () => {
    const products = createProductRepository(db);
    await products.create(ACME, product({
      id: 'prod-omnibus',
      tenantId: ACME,
      priceCents: 9900,
      createdAt: '1998-07-01T00:00:00.000Z',
    }));
    const prices = createProductPriceRepository(db);
    await prices.create(ACME, price({
      id: 'price-omnibus-old',
      tenantId: ACME,
      productId: 'prod-omnibus',
      kind: 'one_time',
      interval: null,
      amountCents: 9900,
      active: false,
      createdAt: '1998-07-01T00:00:00.000Z',
    }));
    await prices.create(ACME, price({
      id: 'price-omnibus-new',
      tenantId: ACME,
      productId: 'prod-omnibus',
      kind: 'one_time',
      interval: null,
      amountCents: 14900,
      createdAt: '1998-07-17T00:00:00.000Z',
    }));

    const lowest = await createProductPriceHistoryRepository(db).lowestSince(ACME, {
      productId: 'prod-omnibus',
      priceId: 'price-omnibus-new',
      since: '1998-06-27T00:00:00.000Z',
      through: '1998-07-27T23:59:59.999Z',
      currentAmountCents: 14900,
    });

    expect(lowest).toBe(9900);
  });

  it('compares replacement history only within the selected price currency', async () => {
    await createProductRepository(db).create(ACME, product({ id: 'prod-currency-history', tenantId: ACME, priceCents: 9900, createdAt: '1998-07-01T00:00:00.000Z' }));
    const prices = createProductPriceRepository(db);
    for (const [id, currency, amountCents] of [['pln-old', 'PLN', 9900], ['pln-new', 'PLN', 14900], ['eur-old', 'EUR', 100], ['eur-new', 'EUR', 500], ['usd', 'USD', 25]] as const) {
      await prices.create(ACME, price({ id: `price-currency-history-${id}`, tenantId: ACME, productId: 'prod-currency-history',
        kind: 'one_time', interval: null, currency, amountCents, createdAt: '1998-07-17T00:00:00.000Z' }));
    }
    const history = createProductPriceHistoryRepository(db);
    const query = { productId: 'prod-currency-history', since: '1998-06-27T00:00:00.000Z', through: '1998-07-27T23:59:59.999Z' };
    expect(await history.lowestSince(ACME, { ...query, priceId: 'price-currency-history-eur-new', currentAmountCents: 500 })).toBe(100);
    expect(await history.lowestSince(ACME, { ...query, priceId: 'price-currency-history-pln-new', currentAmountCents: 14900 })).toBe(9900);
    expect(await history.lowestSince(ACME, { ...query, priceId: 'price-currency-history-usd', currentAmountCents: 25 })).toBe(25);
    expect(await history.lowestSince(GLOBEX, { ...query, priceId: 'price-currency-history-eur-new', currentAmountCents: 500 })).toBe(500);
  });

  it('timestamps a price update when the change becomes effective', async () => {
    await db.insert(productPrices).values({
      id: 'price-omnibus-update',
      tenantId: ACME,
      productId: 'prod-omnibus',
      kind: 'one_time',
      interval: null,
      amountCents: 17900,
      currency: 'PLN',
      active: true,
      createdAt: '1997-01-01T00:00:00.000Z',
    });
    await db
      .update(productPrices)
      .set({ amountCents: 18900 })
      .where(eq(productPrices.id, 'price-omnibus-update'));

    const rows = await db
      .select()
      .from(productPriceHistory)
      .where(eq(productPriceHistory.priceId, 'price-omnibus-update'));
    const updated = rows.find((row) => row.amountCents === 18900);

    expect(updated?.effectiveFrom).not.toBe('1997-01-01T00:00:00.000Z');
    expect(Date.parse(updated?.effectiveFrom ?? '')).toBeGreaterThan(
      Date.parse('1998-07-01T00:00:00.000Z'),
    );
  });
});

describe('member subscription repository', () => {
  it('finds by provider id, lists for a member, and counts active within the tenant', async () => {
    const repo = createMemberSubscriptionRepository(db);
    expect(await repo.findByProviderSubscriptionId(ACME, 'psub-acme')).toMatchObject({ id: 'sub-acme' });
    expect(await repo.findByProviderSubscriptionId(GLOBEX, 'psub-acme')).toBeNull();
    expect(await repo.listKnownProviderSubscriptionIds(ACME, ['psub-acme', 'psub-unknown'])).toEqual(['psub-acme']);
    expect(await repo.listKnownProviderSubscriptionIds(GLOBEX, ['psub-acme'])).toEqual([]);
    expect(await repo.listKnownProviderSubscriptionIds(ACME, [])).toEqual([]);
    expect((await repo.listForMember(ACME, 'mem-acme')).map((s) => s.id)).toEqual(['sub-acme']);
    expect(await repo.countActive(ACME, NOW)).toBe(1);
    expect(await repo.countActive(GLOBEX, NOW)).toBe(0);
  });

  it('updates a subscription row in place', async () => {
    const repo = createMemberSubscriptionRepository(db);
    const current = await repo.findById(ACME, 'sub-acme');
    expect(current).not.toBeNull();
    if (!current) return;
    const updated = await repo.update(ACME, { ...current, status: 'past_due' });
    expect(updated?.status).toBe('past_due');
    await repo.update(ACME, { ...current, status: 'active' });
  });
});

describe('invoice repository', () => {
  it('compares an exempt VAT treatment after a jsonb round-trip', async () => {
    const repo = createInvoiceRepository(db);
    await repo.create(
      ACME,
      {
        id: 'invoice-vat-jsonb',
        tenantId: ACME,
        orderId: 'order-acme-2',
        status: 'failed',
        provider: 'ifirma',
        providerInvoiceId: null,
        invoiceNumber: null,
        pdfUrl: null,
        error: 'integration_unavailable',
        issuedAt: null,
        createdAt: NOW,
      },
      {
        id: 'invoice-event-vat-jsonb',
        tenantId: ACME,
        invoiceId: 'invoice-vat-jsonb',
        orderId: 'order-acme-2',
        type: 'requested',
        error: null,
        meta: {
          vat: {
            kind: 'exempt',
            basisKind: 'art_113_1',
            basis: 'art. 113 ust. 1',
          },
        },
        occurredAt: NOW,
      },
    );

    const event = await repo.findLatestRequestedEvent(ACME, 'invoice-vat-jsonb');
    expect(invoiceVatTreatmentsEqual(event?.meta.vat, {
      kind: 'exempt',
      basisKind: 'art_113_1',
      basis: 'art. 113 ust. 1',
    })).toBe(true);
  });
});

describe('tenant, api-key, secret and processed-event repositories', () => {
  it('round-trips coupon gates through the stored workspace JSON without changing another workspace', async () => {
    const repo = createTenantRepository(db);
    const rates = shippingRatesSchema.parse([{ id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] }]);
    const otherBefore = await repo.findSettings(GLOBEX);
    await writeSettings(repo, ACME, { shippingRates: rates });
    const read = await repo.findSettings(ACME);
    expect(read?.shippingRates).toEqual(rates);
    await writeSettings(repo, ACME, { shippingRates: shippingRatesSchema.parse(read?.shippingRates) });
    expect((await repo.findSettings(ACME))?.shippingRates).toEqual(rates);
    expect(await repo.findSettings(GLOBEX)).toEqual(otherBefore);
  });

  it('persists and clears analytics settings within the selected tenant', async () => {
    const repo = createTenantRepository(db);
    const current = await repo.findSettings(ACME);
    if (current === null) throw new Error('Missing tenant settings');
    const disabled = {
      analyticsTagId: null, analyticsMetaPixelId: null, analyticsConsentCookieName: null,
      analyticsConsentCookieValue: null, analyticsLoadWithoutConsent: false,
    };
    expect(current).toMatchObject(disabled);
    const configured = {
      analyticsTagId: 'G-ABCDEF', analyticsMetaPixelId: '12345678', analyticsConsentCookieName: 'consent',
      analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: true,
    };
    const updated = await writeSettings(repo, ACME, configured);
    expect(updated).toMatchObject(configured);
    expect(await repo.findSettings(ACME)).toMatchObject(configured);
    expect(await repo.findSettings(GLOBEX)).toMatchObject(disabled);
    expect(await writeSettings(repo, ACME, disabled)).toMatchObject(disabled);
    expect(await repo.findSettings(ACME)).toMatchObject(disabled);
  });

  it('reads tenants by id and slug and round-trips settings', async () => {
    let multipleTenantWarnings = 0;
    const repo = createTenantRepository(db, {
      onMultipleTenants: () => {
        multipleTenantWarnings += 1;
      },
    });
    expect(await repo.findBySlug('acme')).toMatchObject({
      id: ACME,
      slug: 'acme',
      status: 'active',
      plan: 'self_hosted',
    });
    expect(await repo.findById(GLOBEX)).toMatchObject({ slug: 'globex' });
    expect(await repo.findSole()).toBeNull();
    expect(multipleTenantWarnings).toBe(1);
    const previousVersion = (await repo.findById(ACME))?.contentVersion;
    expect(await repo.hasAny()).toBe(true);
    expect(await repo.createTenantWithOwnerGrant(
      {
        tenant: {
          id: 'tenant-bootstrap-rejected',
          slug: 'bootstrap-rejected',
          name: 'Rejected',
          createdAt: NOW,
        },
        ownerGrant: {
          id: 'admin-bootstrap-rejected',
          userId: 'user-acme-owner',
          staffRole: 'owner',
        },
      },
      { requireEmpty: true },
    )).toBeNull();
    expect(await repo.findById('tenant-bootstrap-rejected')).toBeNull();
    const updated = await writeSettings(repo, ACME, {
      name: 'Acme Academy',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
      signInNotice: { enabled: true, text: 'Welcome back.\nUse your email.' },
      billingPortalUrl: 'https://billing.acme.test',
      bunnyStreamLibraryId: 'lib-1',
      bunnyStreamCdnHostname: 'vz-acme.b-cdn.net',
      logoUrl: null,
      logoDarkUrl: null,
      accentColor: '#F5C842',
      accentLight: '#786000',
      faviconUrl: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
      videoAutoplayDefault: true,
      memberVideoAutoplayOverride: true,
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'other_statute',
      invoiceExemptionBasis: 'Section 1 of the regulation',
    });
    expect(updated).toMatchObject({
      name: 'Acme Academy',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
      signInNotice: { enabled: true, text: 'Welcome back.\nUse your email.' },
      billingPortalUrl: 'https://billing.acme.test',
      bunnyStreamLibraryId: 'lib-1',
      bunnyStreamCdnHostname: 'vz-acme.b-cdn.net',
      videoAutoplayDefault: true,
      memberVideoAutoplayOverride: true,
    });
    expect(await repo.findSettings(ACME)).toMatchObject({
      signInNotice: { enabled: true, text: 'Welcome back.\nUse your email.' },
      name: 'Acme Academy',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
      bunnyStreamLibraryId: 'lib-1',
      bunnyStreamCdnHostname: 'vz-acme.b-cdn.net',
      videoAutoplayDefault: true,
      memberVideoAutoplayOverride: true,
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'other_statute',
      invoiceExemptionBasis: 'Section 1 of the regulation',
    });
    expect(await repo.findSettings(ACME)).toMatchObject({ accentColor: '#F5C842', accentLight: '#786000' });
    expect(await repo.findSettings(GLOBEX)).toMatchObject({ accentLight: null });
    expect((await repo.findById(ACME))?.contentVersion).toBe((previousVersion ?? 0) + 1);
    await writeSettings(repo, ACME, { accentLight: null });
    expect(await repo.findSettings(ACME)).toMatchObject({ accentColor: '#F5C842', accentLight: null });
  });

  it('rejects unsupported persisted VAT modes', async () => {
    await expect(db.execute(sql`
      UPDATE tenants SET invoice_vat_mode = 'reverse_charge' WHERE id = ${ACME}
    `)).rejects.toThrow();
  });

  it('rejects unsupported tenant lifecycle values', async () => {
    await expect(db.execute(sql`
      UPDATE tenants SET status = 'deleted' WHERE id = ${ACME}
    `)).rejects.toThrow();
    await expect(db.execute(sql`
      UPDATE tenants SET plan = 'enterprise' WHERE id = ${ACME}
    `)).rejects.toThrow();
  });

  it('exposes staff memberships and members through the access reader', async () => {
    const reader = createTenantAccessReader(db);
    const tenants = await reader.listTenantsForStaff('user-acme-owner');
    expect(tenants.map((t) => t.tenant.slug)).toEqual(['acme']);
    expect(await reader.listStaffForTenant(ACME)).toEqual([
      { userId: 'user-acme-owner', email: 'owner-acme@together.dev', staffRole: 'owner', language: null },
    ]);
    expect(await reader.findStaffGrant('user-acme-owner', { tenantSlug: 'globex' })).toBeNull();
    expect(await reader.findMember(ACME, 'user-acme-member')).toMatchObject({ id: 'mem-acme' });
  });

  it.each([
    { records: { malformed: true } },
    { records: [{ type: 'TXT', name: '_verification.courses.example.org', value: 'challenge', purpose: 'future-purpose' }] },
  ])('resolves a verified domain with unsupported stored records: %j', async ({ records }) => {
    const repo = createTenantDomainRepository(db);
    const domain = 'future-records.example.org';
    await repo.insert(ACME, {
      id: 'domain-future-records', tenantId: ACME, domain, kind: 'custom',
      verified: true, provider: 'vercel', providerVerified: true, verification: [], records: [],
      ownershipToken: null, ownershipVerifiedAt: null, routingVerifiedAt: null,
      createdAt: NOW, verifiedAt: NOW, lastCheckedAt: null, lastError: null,
    });
    try {
      await db.execute(sql`
        UPDATE tenant_domains SET records = ${JSON.stringify(records)}::jsonb
        WHERE id = 'domain-future-records'
      `);
      expect(await repo.findByDomain(domain)).toMatchObject({
        tenantId: ACME, domain, verified: true, records: [],
      });
    } finally {
      await repo.remove(ACME, 'domain-future-records');
    }
  });

  it('merges DNS records atomically across overlapping patches', async () => {
    const repo = createTenantDomainRepository(db);
    const routing = { type: 'CNAME' as const, name: 'courses.example.org', value: 'routing.example.org', purpose: 'routing' as const };
    const ownership = { type: 'TXT' as const, name: '_vercel.courses.example.org', value: 'challenge', purpose: 'ownership' as const };
    await repo.insert(ACME, {
      id: 'domain-records', tenantId: ACME, domain: routing.name, kind: 'custom',
      verified: false, provider: 'vercel', providerVerified: false, verification: [], records: [routing],
      ownershipToken: null, ownershipVerifiedAt: null, routingVerifiedAt: null,
      createdAt: '2026-09-01T00:00:00.000Z', verifiedAt: null, lastCheckedAt: null, lastError: null,
    });
    await Promise.all([
      repo.patch(ACME, 'domain-records', { records: [routing, ownership] }),
      repo.patch(ACME, 'domain-records', { records: [routing] }),
    ]);
    expect((await repo.findAnyByDomain(routing.name))?.records).toEqual([routing, ownership]);
    const active = await repo.markVerified(ACME, 'domain-records', {
      records: [routing], verification: [], providerVerified: true, verifiedAt: '2026-09-02T00:00:00.000Z',
      lastCheckedAt: '2026-09-02T00:00:00.000Z', lastError: null,
    }, { id: 'evt-records-verified', actorUserId: null });
    expect(active?.records).toEqual([routing, ownership]);
    expect((await repo.findByDomain(routing.name))?.providerVerified).toBe(true);
  });

  it.each(['dns', 'vercel'] as const)('rolls back %s activation on event failure and records only the concurrent winner on retry', async (provider) => {
    const repo = createTenantDomainRepository(db);
    const row = tenantDomainFixture({
      id: `atomic-${provider}`, tenantId: ACME, domain: `atomic-${provider}.example.net`, provider,
      ...(provider === 'dns' ? { ownershipToken: 'example-token' } : {}),
    });
    await repo.insert(ACME, row);
    await createTenantDomainEventRepository(db).append(ACME, {
      id: `occupied-event-${provider}`, tenantId: ACME, domain: row.domain, kind: 'domain_added',
      actorUserId: null, detail: null, at: NOW,
    });
    const patch = {
      records: [], verification: [], providerVerified: true, verifiedAt: NOW, lastCheckedAt: NOW, lastError: null,
      ...(provider === 'dns' ? { ownershipVerifiedAt: NOW, routingVerifiedAt: NOW } : {}),
    } satisfies Parameters<typeof repo.markVerified>[2];
    const expected = provider === 'dns' ? { provider, ownershipToken: 'example-token' } : undefined;
    await expect(repo.markVerified(ACME, row.id, patch, { id: `occupied-event-${provider}`, actorUserId: null }, expected)).rejects.toThrow();
    expect(await repo.findAnyByDomain(row.domain)).toMatchObject({ verified: false, verifiedAt: null, ownershipVerifiedAt: null });
    const results = await Promise.all(['winner-one', 'winner-two'].map((id) =>
      repo.markVerified(ACME, row.id, patch, { id: `${id}-${provider}`, actorUserId: null }, expected)));
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect(await repo.findByDomain(row.domain)).toMatchObject({ verified: true, verifiedAt: NOW });
    const events = await db.select().from(tenantDomainEvents).where(and(
      eq(tenantDomainEvents.kind, 'domain_verified'), eq(tenantDomainEvents.domain, row.domain),
    ));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ tenantId: ACME, domain: row.domain, actorUserId: null, detail: null });
    expect(new Date(events[0]?.at ?? '').toISOString()).toBe(NOW);
  });

  it('stores one row when two workspaces claim the same name at once', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'concurrent-claims.example.net';
    const claims = [ACME, GLOBEX].map((tenantId) => tenantDomainFixture({
      id: `${tenantId}-race-claim`, tenantId, domain, provider: 'dns', ownershipToken: `${tenantId}-proof`,
    }));
    const results = await Promise.all(claims.map((row) => repo.insert(row.tenantId, row)));
    expect(results.filter((row) => row !== null)).toHaveLength(1);
    const stored = await repo.findAnyByDomain(domain);
    expect(results).toContainEqual(stored);
    if (stored !== null) await repo.remove(stored.tenantId, stored.id);
  });

  it('rejects activation at the expiry deadline and lets any workspace take over only an expired claim', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'deadline.example.net';
    const createdAt = '2026-09-01T00:00:00.000Z';
    const deadline = '2026-09-08T00:00:00.000Z';
    const first = tenantDomainFixture({ id: 'deadline-first', tenantId: ACME, domain, createdAt, provider: 'dns', ownershipToken: 'expired-token' });
    await repo.insert(ACME, first);
    expect(await repo.markVerified(ACME, first.id, {
      records: [], verification: [], providerVerified: true, verifiedAt: deadline, lastCheckedAt: deadline,
      lastError: null, ownershipVerifiedAt: deadline, routingVerifiedAt: deadline,
    }, { id: 'expired-verification', actorUserId: null }, { provider: 'dns', ownershipToken: 'expired-token' })).toBeNull();
    const takeover = tenantDomainFixture({ id: 'deadline-takeover', tenantId: GLOBEX, domain, provider: 'dns', ownershipToken: 'new-token' });
    expect(await repo.insert(GLOBEX, { ...takeover, createdAt: '2026-09-07T23:59:59.999Z' })).toBeNull();
    expect(await repo.insert(GLOBEX, { ...takeover, createdAt: deadline }))
      .toMatchObject({ id: takeover.id, tenantId: GLOBEX, verified: false, ownershipToken: 'new-token' });
    expect(await repo.listByTenant(ACME)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: first.id })]));
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, domain)))
      .toMatchObject([{ kind: 'domain_expired', tenantId: ACME }]);
    await repo.remove(GLOBEX, takeover.id);
  });

  it('never takes over a verified name, however old the row is', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'verified-holder.example.net';
    const holder = tenantDomainFixture({
      id: 'verified-holder', tenantId: ACME, domain, providerVerified: true,
      createdAt: '2026-08-01T00:00:00.000Z', verified: true, verifiedAt: '2026-08-02T00:00:00.000Z',
    });
    const stored = await repo.insert(ACME, holder);
    const claimant = tenantDomainFixture({
      id: 'verified-claimant', tenantId: GLOBEX, domain, provider: 'dns', ownershipToken: 'claimant-token',
      createdAt: '2026-08-09T00:00:00.000Z',
    });
    expect(await repo.insert(GLOBEX, claimant)).toBeNull();
    expect(await repo.findAnyByDomain(domain)).toEqual(stored);
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, domain))).toEqual([]);
    await repo.remove(ACME, holder.id);
  });

  it('records the given detail only for replaced claims of the given providers', async () => {
    const repo = createTenantDomainRepository(db);
    const old = '1990-03-01T00:00:00.000Z';
    const later = '1990-03-09T00:00:00.000Z';
    const trace = { providers: ['vercel' as const], detail: 'provider attachment not removed' };
    const hosted = tenantDomainFixture({ id: 'takeover-hosted', tenantId: ACME, domain: 'hosted-takeover.example.net', provider: 'vercel', createdAt: old });
    const manual = tenantDomainFixture({ id: 'takeover-manual', tenantId: ACME, domain: 'manual-takeover.example.net', provider: 'manual', createdAt: old });
    for (const row of [hosted, manual]) await repo.insert(row.tenantId, row);
    const claimants = [hosted, manual].map((row) => tenantDomainFixture({
      id: `${row.id}-claimant`, tenantId: GLOBEX, domain: row.domain, provider: 'manual', createdAt: later,
    }));
    for (const claimant of claimants) expect(await repo.insert(GLOBEX, claimant, trace)).toMatchObject({ id: claimant.id });
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, hosted.domain)))
      .toMatchObject([{ kind: 'domain_expired', tenantId: ACME, detail: 'provider attachment not removed' }]);
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, manual.domain)))
      .toMatchObject([{ kind: 'domain_expired', tenantId: ACME, detail: null }]);
    for (const claimant of claimants) await repo.remove(GLOBEX, claimant.id);
  });

  it('expires only old pending custom rows in bounded batches with transactional audit', async () => {
    const repo = createTenantDomainRepository(db);
    const old = '1990-01-01T00:00:00.000Z';
    const at = '1990-01-08T00:00:00.000Z';
    const entries = [
      tenantDomainFixture({ id: 'expiry-old', tenantId: ACME, domain: 'old-expiry.example.net', createdAt: old }),
      tenantDomainFixture({ id: 'expiry-fresh', tenantId: ACME, domain: 'fresh-expiry.example.net', createdAt: at }),
      tenantDomainFixture({ id: 'expiry-active', tenantId: GLOBEX, domain: 'active-expiry.example.net', createdAt: old, verified: true }),
      tenantDomainFixture({ id: 'expiry-subdomain', tenantId: GLOBEX, domain: 'subdomain-expiry.example.net', createdAt: old, kind: 'subdomain' }),
    ];
    for (const row of entries) await repo.insert(row.tenantId, row);
    expect(await repo.expirePending(old, at, 1, ['manual', 'vercel', 'dns'])).toMatchObject([{ id: 'expiry-old', tenantId: ACME }]);
    expect(await repo.findAnyByDomain(entries[0]?.domain ?? '')).toBeNull();
    for (const row of entries.slice(1)) expect(await repo.findAnyByDomain(row.domain)).not.toBeNull();
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, 'old-expiry.example.net')))
      .toMatchObject([{ kind: 'domain_expired', tenantId: ACME, actorUserId: null, detail: null }]);
    for (const row of entries) await repo.remove(row.tenantId, row.id);
  });

  it('expires only rows of the given providers and records the given event detail', async () => {
    const repo = createTenantDomainRepository(db);
    const old = '1990-02-01T00:00:00.000Z';
    const at = '1990-02-08T00:00:00.000Z';
    const hosted = tenantDomainFixture({ id: 'expiry-hosted', tenantId: ACME, domain: 'hosted-expiry.example.net', provider: 'vercel', createdAt: old });
    const manual = tenantDomainFixture({ id: 'expiry-manual', tenantId: ACME, domain: 'manual-expiry.example.net', provider: 'manual', createdAt: old });
    for (const row of [hosted, manual]) await repo.insert(row.tenantId, row);
    expect(await repo.expirePending(old, at, 25, ['vercel'], 'provider attachment not removed')).toMatchObject([{ id: hosted.id }]);
    expect(await repo.findAnyByDomain(manual.domain)).not.toBeNull();
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, hosted.domain)))
      .toMatchObject([{ kind: 'domain_expired', tenantId: ACME, detail: 'provider attachment not removed' }]);
    await repo.remove(ACME, manual.id);
  });

  it('never selects an expired row for verification, even when expired rows fill a cleanup batch', async () => {
    const repo = createTenantDomainRepository(db);
    const cutoff = '1980-01-15T00:00:00.000Z';
    const expired = Array.from({ length: 26 }, (_, index) => tenantDomainFixture({
      id: `crowd-expired-${String(index).padStart(2, '0')}`, tenantId: ACME, domain: `crowd-${index}.example.net`,
      createdAt: new Date(Date.parse('1980-01-01T00:00:00.000Z') + index * 1000).toISOString(),
    }));
    const fresh = tenantDomainFixture({ id: 'crowd-fresh', tenantId: ACME, domain: 'crowd-fresh.example.net', createdAt: '1980-02-01T00:00:00.000Z' });
    for (const row of [...expired, fresh]) await repo.insert(row.tenantId, row);
    expect(await repo.expirePending(cutoff, '1980-02-02T00:00:00.000Z', 25, ['manual', 'vercel', 'dns'])).toHaveLength(25);
    const ids = new Set([...expired, fresh].map((row) => row.id));
    expect((await repo.listOldestPendingPerTenant(25, cutoff)).filter((row) => ids.has(row.id)).map((row) => row.id))
      .toEqual([fresh.id]);
    expect(await repo.expirePending(cutoff, '1980-02-02T00:00:00.000Z', 25, ['manual', 'vercel', 'dns'])).toMatchObject([{ id: 'crowd-expired-25' }]);
    await repo.remove(ACME, fresh.id);
  });

  it('lets one caller at a time work on a host across connections, without holding other hosts', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'host-lock.example.net';
    const entered = deferredSignal();
    const release = deferredSignal();
    const first = repo.withHostLock(domain, 1000, async (domains) => {
      await domains.insert(ACME, tenantDomainFixture({ id: 'host-lock-first', tenantId: ACME, domain }));
      entered.resolve();
      await release.promise;
      return 'first';
    });
    await entered.promise;
    expect(await repo.withHostLock(domain, 50, async () => 'held')).toBeNull();
    expect(await repo.withHostLock('other-host-lock.example.net', 50, async () => 'free')).toEqual({ value: 'free' });
    const second = repo.withHostLock(domain, 5000, async (domains) => domains.findAnyByDomain(domain));
    release.resolve();
    expect(await first).toEqual({ value: 'first' });
    expect(await second).toEqual({ value: expect.objectContaining({ id: 'host-lock-first', tenantId: ACME }) });
    await repo.remove(ACME, 'host-lock-first');
  });

  it('rolls back the writes made under a host lock when the work throws', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'host-lock-rollback.example.net';
    await expect(repo.withHostLock(domain, 1000, async (domains) => {
      await domains.insert(ACME, tenantDomainFixture({ id: 'host-lock-rollback', tenantId: ACME, domain }));
      throw new Error('provider failed');
    })).rejects.toThrow('provider failed');
    expect(await repo.findAnyByDomain(domain)).toBeNull();
  });

  it('lists expired claims of the given providers in an order that rotates per pass and expires each one once', async () => {
    const repo = createTenantDomainRepository(db);
    const createdAt = '1970-02-01T00:00:00.000Z';
    const cutoff = '1970-03-01T00:00:00.000Z';
    const at = '1970-03-08T00:00:00.000Z';
    const rows = [
      tenantDomainFixture({ id: 'retry-tried', tenantId: ACME, domain: 'retry-tried.example.net', provider: 'vercel', createdAt, lastCheckedAt: '1970-03-05T00:00:00.000Z' }),
      tenantDomainFixture({ id: 'retry-untried', tenantId: GLOBEX, domain: 'retry-untried.example.net', provider: 'vercel', createdAt }),
      tenantDomainFixture({ id: 'retry-dns', tenantId: ACME, domain: 'retry-dns.example.net', provider: 'dns', ownershipToken: 'retry-proof', createdAt }),
      tenantDomainFixture({ id: 'retry-verified', tenantId: ACME, domain: 'retry-verified.example.net', createdAt, verified: true, providerVerified: true, verifiedAt: createdAt }),
      tenantDomainFixture({ id: 'retry-fresh', tenantId: ACME, domain: 'retry-fresh.example.net', provider: 'vercel', createdAt: '1970-03-02T00:00:00.000Z' }),
    ];
    for (const row of rows) await repo.insert(row.tenantId, row);
    const ids = new Set(rows.map((row) => row.id));
    const mine = (found: TenantDomain[]) => found.filter((row) => ids.has(row.id)).map((row) => row.id);

    expect(mine(await repo.listExpiredPending(cutoff, 50, ['manual', 'vercel'], '1970-03-08T00:00:00.000Z')))
      .toEqual(['retry-untried', 'retry-tried']);
    expect(mine(await repo.listExpiredPending(cutoff, 50, ['manual', 'vercel'], '1970-03-10T00:00:00.000Z')))
      .toEqual(['retry-tried', 'retry-untried']);
    expect(mine(await repo.expirePending(cutoff, at, 50, ['dns']))).toEqual(['retry-dns']);
    expect(await repo.expire(ACME, 'retry-untried', cutoff, at)).toBe(false);
    expect(await repo.expire(GLOBEX, 'retry-untried', cutoff, at)).toBe(true);
    expect(await repo.expire(GLOBEX, 'retry-untried', cutoff, at)).toBe(false);
    expect(await repo.expire(ACME, 'retry-verified', cutoff, at)).toBe(false);
    expect(await repo.expire(ACME, 'retry-fresh', cutoff, at)).toBe(false);

    expect(mine(await repo.listExpiredPending(cutoff, 50, ['manual', 'vercel'], at))).toEqual(['retry-tried']);
    expect(await db.select().from(tenantDomainEvents).where(inArray(tenantDomainEvents.domain, rows.map((row) => row.domain))))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'domain_expired', tenantId: GLOBEX, domain: 'retry-untried.example.net' }),
        expect.objectContaining({ kind: 'domain_expired', tenantId: ACME, domain: 'retry-dns.example.net' }),
      ]));
    expect(await db.select().from(tenantDomainEvents).where(inArray(tenantDomainEvents.domain, rows.map((row) => row.domain))))
      .toHaveLength(2);
    for (const row of rows) await repo.remove(row.tenantId, row.id);
  });

  const expiredVercelClaim = (id: string, domain: string) => tenantDomainFixture({
    id, tenantId: ACME, domain, provider: 'vercel', createdAt: '1970-02-01T00:00:00.000Z',
  });
  const verificationBeforeDeadline = {
    verification: [], records: [], providerVerified: true, verifiedAt: '1970-02-07T23:59:00.000Z',
    lastCheckedAt: '1970-02-07T23:59:00.000Z', lastError: null,
  };
  const settledWithin = async (promise: Promise<unknown>, ms: number) => Promise.race([
    promise.then(() => true), new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), ms); }),
  ]);

  it('makes a verification on another connection wait for the sweep that row-locked an expired claim', async () => {
    const repo = createTenantDomainRepository(db);
    const claim = expiredVercelClaim('sweep-locked', 'sweep-locked.example.net');
    const cutoff = '1970-03-01T00:00:00.000Z';
    await repo.insert(ACME, claim);
    const locked = deferredSignal();
    const release = deferredSignal();
    const sweep = repo.withHostLock(claim.domain, 1000, async (domains) => {
      const row = await domains.lockExpiredClaim(ACME, claim.id, cutoff);
      locked.resolve();
      await release.promise;
      return row !== null && await domains.expire(ACME, claim.id, cutoff, '1970-03-08T00:00:00.000Z');
    });
    await locked.promise;
    const verification = repo.markVerified(ACME, claim.id, verificationBeforeDeadline, { id: 'sweep-locked-check', actorUserId: null });
    expect(await settledWithin(verification, 300)).toBe(false);
    release.resolve();
    expect(await sweep).toEqual({ value: true });
    expect(await verification).toBeNull();
    expect(await repo.findAnyByDomain(claim.domain)).toBeNull();
    expect((await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, claim.domain))).map((event) => event.kind))
      .toEqual(['domain_expired']);
  });

  it('skips a claim verified on another connection while the sweep waited for its host', async () => {
    const repo = createTenantDomainRepository(db);
    const claim = expiredVercelClaim('sweep-waited', 'sweep-waited.example.net');
    const cutoff = '1970-03-01T00:00:00.000Z';
    await repo.insert(ACME, claim);
    const held = deferredSignal();
    const release = deferredSignal();
    const holder = repo.withHostLock(claim.domain, 1000, async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const sweep = repo.withHostLock(claim.domain, 5000, async (domains) => domains.lockExpiredClaim(ACME, claim.id, cutoff));
    expect(await repo.markVerified(ACME, claim.id, verificationBeforeDeadline, { id: 'sweep-waited-check', actorUserId: null }))
      .toMatchObject({ id: claim.id, verified: true });
    release.resolve();
    await holder;
    expect(await sweep).toEqual({ value: null });
    expect(await repo.findAnyByDomain(claim.domain)).toMatchObject({ id: claim.id, verified: true });
    await repo.remove(ACME, claim.id);
  });

  it('refuses a verification whose wait for the row lock carried it past the deadline', async () => {
    const repo = createTenantDomainRepository(db);
    const late = expiredVercelClaim('lock-wait-late', 'lock-wait-late.example.net');
    const inTime = expiredVercelClaim('lock-wait-in-time', 'lock-wait-in-time.example.net');
    for (const row of [late, inTime]) await repo.insert(ACME, row);
    const proofJustBeforeDeadline = { ...verificationBeforeDeadline, verifiedAt: '1970-02-07T23:59:59.800Z' };
    const holdRowsThenRollBack = async (ids: string[]) => {
      const locked = deferredSignal();
      const holder = db.transaction(async (tx) => {
        await tx.select({ id: tenantDomains.id }).from(tenantDomains).where(inArray(tenantDomains.id, ids)).for('update');
        locked.resolve();
        await new Promise((resolve) => { setTimeout(resolve, 500); });
        throw new Error('expiry rolled back');
      });
      await locked.promise;
      return { holder };
    };
    const { holder } = await holdRowsThenRollBack([late.id, inTime.id]);
    const lateVerification = repo.markVerified(ACME, late.id, proofJustBeforeDeadline, { id: 'lock-wait-late-check', actorUserId: null });
    const inTimeVerification = repo.markVerified(ACME, inTime.id, verificationBeforeDeadline, { id: 'lock-wait-in-time-check', actorUserId: null });
    await expect(holder).rejects.toThrow('expiry rolled back');
    expect(await lateVerification).toBeNull();
    expect(await inTimeVerification).toMatchObject({ id: inTime.id, verified: true });
    expect(await repo.findAnyByDomain(late.domain)).toMatchObject({ id: late.id, verified: false });
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, late.domain))).toEqual([]);
    for (const row of [late, inTime]) await repo.remove(ACME, row.id);
  });

  const recordingProvisioner = (calls: string[]): DomainProvisioner => {
    const state = async (domain: string, call: string) => {
      calls.push(`${call}:${domain}`);
      return ok({ records: [], verification: [], verified: false, misconfigured: true });
    };
    return {
      provider: 'vercel',
      add: async (domain) => state(domain, 'add'),
      status: async (domain) => state(domain, 'status'),
      verify: async (domain) => state(domain, 'verify'),
      remove: async (domain) => {
        calls.push(`remove:${domain}`);
        return ok(undefined);
      },
    };
  };
  const domainCheckDeps = (provisioner: DomainProvisioner, clock: { nowIso: () => string }): TenantDomainDeps => ({
    tenantDomains: createTenantDomainRepository(db),
    domainEvents: createTenantDomainEventRepository(db),
    provisioner,
    rateLimit: createPublicRateLimitRepository(db),
    notifications: createNotificationRepository(db),
    tenantAccess: createTenantAccessReader(db),
    realtimeBus: { publish: () => undefined, subscribe: () => () => undefined },
    ids: { nextId: () => crypto.randomUUID() },
    clock,
    storage: createObjectStorageFake().storage,
    secretResolver: fakeStorageSecrets,
    routing: { appBaseUrl: 'https://start.together.example', baseDomain: 'together.example', singleTenantMode: false },
    customDomainTarget: 'cname.vercel-dns.com',
    surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://start.together.example', baseDomain: 'together.example', singleTenantMode: false }),
  });

  it('leaves an expired claim whose row another transaction holds to a later run, inside the expiry share', async () => {
    const repo = createTenantDomainRepository(db);
    const claim = expiredVercelClaim('sweep-row-held', 'sweep-row-held.example.net');
    const fresh = tenantDomainFixture({
      id: 'sweep-row-fresh', tenantId: GLOBEX, domain: 'sweep-row-fresh.example.net', provider: 'vercel',
      createdAt: '1970-03-07T23:00:00.000Z',
    });
    for (const row of [claim, fresh]) await repo.insert(row.tenantId, row);
    const startedMs = Date.now();
    const clock = { nowIso: () => new Date(Date.parse('1970-03-08T00:00:00.000Z') + Date.now() - startedMs).toISOString() };
    const calls: string[] = [];
    const locked = deferredSignal();
    const release = deferredSignal();
    const releaseLater = setTimeout(release.resolve, 9_000);
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select id from tenant_domains where id = ${claim.id} for update`);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const jobStartedMs = Date.now();
    const checked = await runTenantDomainChecks(domainCheckDeps(recordingProvisioner(calls), clock));
    const jobMs = Date.now() - jobStartedMs;
    release.resolve();
    clearTimeout(releaseLater);
    await holder;
    expect(checked).toMatchObject({ ok: true });
    expect(jobMs).toBeLessThan(7_000);
    expect(calls).not.toContain(`remove:${claim.domain}`);
    expect(calls).toContain(`status:${fresh.domain}`);
    expect(await repo.findAnyByDomain(claim.domain)).toMatchObject({ id: claim.id, verified: false });
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, claim.domain))).toEqual([]);
    await repo.remove(ACME, claim.id);
    await repo.remove(GLOBEX, fresh.id);
  }, 20_000);

  it('leaves an old unverified subdomain row of the same name in place when another workspace adds it', async () => {
    const repo = createTenantDomainRepository(db);
    const domain = 'subdomain-holder.example.net';
    const subdomain = tenantDomainFixture({ id: 'subdomain-holder', tenantId: ACME, domain, kind: 'subdomain', createdAt: '2026-08-01T00:00:00.000Z' });
    expect(await repo.insert(ACME, subdomain)).toMatchObject({ id: subdomain.id, kind: 'subdomain', verified: false });
    const claimant = tenantDomainFixture({
      id: 'subdomain-claimant', tenantId: GLOBEX, domain, provider: 'dns', ownershipToken: 'claimant-token',
      createdAt: '2026-08-09T00:00:00.000Z',
    });
    expect(await repo.insert(GLOBEX, claimant)).toBeNull();
    expect(await repo.findAnyByDomain(domain)).toMatchObject({ id: subdomain.id, tenantId: ACME, kind: 'subdomain' });
    expect(await db.select().from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, domain))).toEqual([]);
    await repo.remove(ACME, subdomain.id);
  });

  it('inserts, patches, removes and leases custom domains one per tenant', async () => {
    const repo = createTenantDomainRepository(db);
    const events = createTenantDomainEventRepository(db);
    const row = (input: { id: string; tenantId: string; domain: string; lastCheckedAt: string | null }) => ({
      ...input,
      kind: 'custom' as const,
      verified: false,
      provider: 'vercel' as const,
      providerVerified: false,
      verification: [{ type: 'TXT' as const, name: `_vercel.${input.domain}`, value: 'vc-1' }],
      records: [{ type: 'TXT' as const, name: `_vercel.${input.domain}`, value: 'vc-1', purpose: 'ownership' as const }],
      ownershipToken: null,
      ownershipVerifiedAt: null,
      routingVerifiedAt: null,
      createdAt: '2026-09-01T00:00:00.000Z',
      verifiedAt: null,
      lastError: null,
    });

    const first = await repo.insert(ACME, row({ id: 'dom-1', tenantId: ACME, domain: 'a.acme.test', lastCheckedAt: null }));
    expect(first).toMatchObject({
      domain: 'a.acme.test',
      provider: 'vercel',
      verification: [{ type: 'TXT', name: '_vercel.a.acme.test', value: 'vc-1' }],
    });
    expect(await repo.insert(GLOBEX, row({ id: 'dom-clash', tenantId: GLOBEX, domain: 'a.acme.test', lastCheckedAt: null })))
      .toBeNull();
    await repo.insert(ACME, row({ id: 'dom-2', tenantId: ACME, domain: 'b.acme.test', lastCheckedAt: '2026-09-02T00:00:00.000Z' }));
    await repo.insert(GLOBEX, row({ id: 'dom-3', tenantId: GLOBEX, domain: 'c.globex.test', lastCheckedAt: null }));

    expect(await repo.findByDomain('a.acme.test')).toBeNull();
    expect(await repo.findAnyByDomain('a.acme.test')).toMatchObject({ id: 'dom-1' });
    expect((await repo.listOldestPendingPerTenant(10, '1970-01-01T00:00:00.000Z')).map((entry) => entry.id).toSorted())
      .toEqual(['dom-1', 'dom-3']);

    await repo.patch(ACME, 'dom-1', { lastCheckedAt: '2026-09-02T12:00:00.000Z' });
    expect((await repo.listOldestPendingPerTenant(1, '1970-01-01T00:00:00.000Z')).map((entry) => entry.id))
      .toEqual(['dom-3']);

    const patched = await repo.markVerified(ACME, 'dom-1', {
      verifiedAt: '2026-09-03T00:00:00.000Z',
      lastCheckedAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
      verification: [],
      records: [],
      providerVerified: true,
    }, { id: 'evt-verified', actorUserId: null });
    expect(patched).toMatchObject({
      verified: true,
      verification: [],
      records: [{ type: 'TXT', name: '_vercel.a.acme.test', value: 'vc-1', purpose: 'ownership' }],
      createdAt: '2026-09-01T00:00:00.000Z',
      verifiedAt: '2026-09-03T00:00:00.000Z',
      lastCheckedAt: '2026-09-03T00:00:00.000Z',
    });
    expect(await repo.markVerified(ACME, 'dom-1', {
      verifiedAt: '2026-09-04T00:00:00.000Z',
      lastCheckedAt: '2026-09-04T00:00:00.000Z',
      lastError: null,
      verification: [],
      records: [],
      providerVerified: true,
    }, { id: 'evt-loser', actorUserId: null })).toBeNull();
    expect(await repo.patch(GLOBEX, 'dom-1', { lastError: 'foreign tenant' })).toBeNull();
    expect(await repo.findByDomain('a.acme.test')).toMatchObject({ id: 'dom-1' });

    await events.append(ACME, {
      id: 'evt-1',
      tenantId: ACME,
      domain: 'a.acme.test',
      kind: 'domain_verified',
      actorUserId: 'user-acme-owner',
      detail: null,
      at: '2026-09-03T00:00:00.000Z',
    });
    const trail = await db
      .select({ id: tenantDomainEvents.id, tenantId: tenantDomainEvents.tenantId, kind: tenantDomainEvents.kind })
      .from(tenantDomainEvents).where(eq(tenantDomainEvents.domain, 'a.acme.test'));
    expect(trail).toHaveLength(2);
    expect(trail).toEqual(expect.arrayContaining([
      { id: 'evt-1', tenantId: ACME, kind: 'domain_verified' },
      { id: 'evt-verified', tenantId: ACME, kind: 'domain_verified' },
    ]));

    expect(await repo.remove(GLOBEX, 'dom-1')).toBe(false);
    expect(await repo.remove(ACME, 'dom-1')).toBe(true);
    expect(await repo.findAnyByDomain('a.acme.test')).toBeNull();
    await repo.remove(ACME, 'dom-2');
    await repo.remove(GLOBEX, 'dom-3');
  });

  it('limits user display names to identities belonging to the tenant', async () => {
    const reader = createUserDisplayReader(db);
    const displays = await reader.findDisplayNames(ACME, [
      'user-acme-owner',
      'user-acme-member',
      'user-globex-owner',
      'user-globex-member',
    ]);
    expect(displays).toEqual(new Map([
      ['user-acme-owner', 'Acme Owner'],
      ['user-acme-member', 'Acme Member'],
    ]));
  });

  it('reads only tenant-scoped member avatars', async () => {
    await db.insert(user).values({
      id: 'user-acme-avatar',
      name: 'Avatar Member',
      email: 'account-avatar@together.dev',
      image: 'https://lh3.googleusercontent.com/a/avatar',
    });
    await createMemberRepository(db).create(ACME, member({
      id: 'mem-acme-avatar',
      tenantId: ACME,
      userId: 'user-acme-avatar',
      email: 'member-avatar@together.dev',
    }));
    const avatars = createAccountAvatarRepository(db);
    await avatars.setAvatar(
      ACME,
      'user-acme-avatar',
      '/api/public/assets/avatar/00000000-0000-4000-8000-000000000001.webp',
    );

    const reader = createAvatarSourceReader(db);
    const sources = await reader.listAvatarSources(ACME, [
      'user-acme-avatar',
      'user-acme-owner',
      'user-globex-member',
    ]);

    expect([...sources].sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { userId: 'user-acme-avatar', image: '/api/public/assets/avatar/00000000-0000-4000-8000-000000000001.webp' },
      { userId: 'user-acme-owner', image: null },
    ]);
    expect(await reader.listAvatarSources(GLOBEX, ['user-acme-avatar'])).toEqual([]);
    expect(await reader.listAvatarSources(ACME, [])).toEqual([]);
  });

  it('keeps avatar state independent across a user membership in two tenants', async () => {
    await db.insert(user).values({
      id: 'user-shared-avatar',
      name: 'Shared Member',
      email: 'shared-avatar@together.dev',
    });
    const memberRepository = createMemberRepository(db);
    await memberRepository.create(ACME, member({
      id: 'mem-shared-acme', tenantId: ACME, userId: 'user-shared-avatar',
    }));
    await memberRepository.create(GLOBEX, member({
      id: 'mem-shared-globex', tenantId: GLOBEX, userId: 'user-shared-avatar',
    }));
    const avatars = createAccountAvatarRepository(db);
    const avatarTenants = createAccountAvatarTenantReader(db);
    const acmeAvatar = '/api/public/assets/avatar/00000000-0000-4000-8000-000000000001.webp';
    const globexAvatar = '/api/public/assets/avatar/00000000-0000-4000-8000-000000000002.webp';

    expect((await avatarTenants.listTenantIdsForUser('user-shared-avatar')).map((tenant) => tenant.id).sort())
      .toEqual([ACME, GLOBEX].sort());
    await avatars.setAvatar(ACME, 'user-shared-avatar', acmeAvatar);
    await avatars.setAvatar(GLOBEX, 'user-shared-avatar', globexAvatar);
    await avatars.removeAvatar(ACME, 'user-shared-avatar');
    expect(await avatars.findState(ACME, 'user-shared-avatar'))
      .toEqual({ image: null, canImport: false });
    expect(await avatars.findState(GLOBEX, 'user-shared-avatar'))
      .toEqual({ image: globexAvatar, canImport: false });
    expect(await avatars.setAvatarIfMissing(ACME, 'user-shared-avatar', acmeAvatar)).toBe(false);
  });

  it('stores and revokes API keys by hash within the tenant', async () => {
    const repo = createTenantApiKeyRepository(db);
    const apiKey: TenantApiKey = {
      id: 'key-acme',
      tenantId: ACME,
      name: 'CI',
      keyHash: 'hash-abc',
      scopes: null,
      createdAt: NOW,
      expiresAt: null,
      revokedAt: null,
    };
    await repo.create(ACME, apiKey);
    expect(await repo.findActiveByHash(ACME, 'hash-abc')).toMatchObject({ id: 'key-acme' });
    expect(await repo.findActiveByHash(GLOBEX, 'hash-abc')).toBeNull();
    const rateLimits = createApiKeyRateLimitRepository(db);
    const claim = { apiKeyId: apiKey.id, period: 'minute' as const, windowStartedAt: NOW, limit: 1 };
    expect(await rateLimits.claim(ACME, claim)).toBe(true);
    expect(await rateLimits.claim(ACME, claim)).toBe(false);
    expect(await rateLimits.claim(ACME, { ...claim, windowStartedAt: '1998-07-22T00:01:00.000Z' })).toBe(true);
    await repo.revoke(ACME, 'key-acme', NOW);
    expect(await repo.findActiveByHash(ACME, 'hash-abc')).toBeNull();
  });

  it.each(['subscriptions:read', 'subscriptions:adopt'] as const)('round-trips explicit %s API key scopes within the tenant', async (scope) => {
    const repo = createTenantApiKeyRepository(db);
    const apiKey: TenantApiKey = {
      id: `key-${scope}`, tenantId: ACME, name: 'Subscriptions', keyHash: `hash-${scope}`,
      scopes: [scope], createdAt: NOW, expiresAt: null, revokedAt: null,
    };
    await repo.create(ACME, apiKey);
    expect(await repo.findActiveByHash(ACME, apiKey.keyHash)).toEqual(apiKey);
    expect(await repo.findActiveByHash(GLOBEX, apiKey.keyHash)).toBeNull();
  });

  it('counts skewed older callers in the stored newer window without resetting or refusing spare allowance', async () => {
    const first = createPublicRateLimitRepository(db);
    const second = createPublicRateLimitRepository(db);
    const previous = {
      scope: 'certificate-admission', key: 'skewed-callers', windowStartedAt: NOW,
      expiresAt: '1998-07-14T10:01:00.000Z', limit: 6,
    };
    const current = { ...previous, windowStartedAt: '1998-07-14T10:01:00.000Z', expiresAt: '1998-07-14T10:02:00.000Z' };
    expect(await first.claim(previous)).toBe(true);
    expect(await second.claim(current)).toBe(true);
    expect(await first.claim(previous)).toBe(true);
    expect(await second.claim(current)).toBe(true);
    const interleaved = await Promise.all([first.claim(previous), second.claim(current), first.claim(previous), second.claim(current)]);
    expect(interleaved.filter(Boolean)).toHaveLength(3);
    const row = await db.query.rateLimitBuckets.findFirst({ where: (bucket, { and, eq }) => and(
      eq(bucket.scope, previous.scope), eq(bucket.key, previous.key),
    ) });
    expect(row?.count).toBe(6);
    expect(Date.parse(row?.windowStartedAt ?? '')).toBe(Date.parse(current.windowStartedAt));
    expect(Date.parse(row?.expiresAt ?? '')).toBe(Date.parse(current.expiresAt));
    expect(await first.claim(previous)).toBe(false);
    expect(await second.claim(current)).toBe(false);
    const next = { ...current, windowStartedAt: current.expiresAt, expiresAt: '1998-07-14T10:03:00.000Z' };
    expect(await second.claim(next)).toBe(true);
    expect(await first.claim(current)).toBe(true);
    const nextRow = await db.query.rateLimitBuckets.findFirst({ where: (bucket, { eq }) => eq(bucket.key, previous.key) });
    expect(nextRow?.count).toBe(2);
    expect(Date.parse(nextRow?.windowStartedAt ?? '')).toBe(Date.parse(next.windowStartedAt));
    expect(Date.parse(nextRow?.expiresAt ?? '')).toBe(Date.parse(next.expiresAt));
    expect(await first.purgeExpired(next.expiresAt)).toBeGreaterThanOrEqual(1);
  });

  it('reads only workspace slugs and verified domain names for the certificate snapshot', async () => {
    const domains = createTenantDomainRepository(db);
    const verified = tenantDomainFixture({ id: 'snapshot-verified', tenantId: ACME, domain: 'snapshot.example.net', verified: true, verifiedAt: NOW });
    const pending = tenantDomainFixture({ id: 'snapshot-pending', tenantId: GLOBEX, domain: 'pending-snapshot.example.net', verified: false });
    await domains.insert(ACME, verified);
    await domains.insert(GLOBEX, pending);
    const snapshot = await createCertificateAdmissionDirectory(db).readSnapshot();
    expect(snapshot.workspaceSlugs).toEqual(expect.arrayContaining(['acme', 'globex']));
    expect(snapshot.verifiedDomains).toContain(verified.domain);
    expect(snapshot.verifiedDomains).not.toContain(pending.domain);
    expect(Object.keys(snapshot).sort()).toEqual(['verifiedDomains', 'workspaceSlugs']);
    await domains.remove(ACME, verified.id);
    await domains.remove(GLOBEX, pending.id);
    expect((await createCertificateAdmissionDirectory(db).readSnapshot()).verifiedDomains).not.toContain(verified.domain);
  });

  it('keeps the shared public rate-limit window monotonic across repository instances', async () => {
    const first = createPublicRateLimitRepository(db);
    const second = createPublicRateLimitRepository(db);
    const previous = {
      scope: 'certificate-admission', key: 'unknown-hosts', windowStartedAt: NOW,
      expiresAt: '1998-07-14T10:01:00.000Z', limit: 2,
    };
    const current = { ...previous, windowStartedAt: '1998-07-14T10:01:00.000Z', expiresAt: '1998-07-14T10:02:00.000Z' };
    expect(await first.claim(previous)).toBe(true);
    const claims = await Promise.all([first.claim(current), second.claim(current), first.claim(current)]);
    expect(claims.filter(Boolean)).toHaveLength(2);
    expect(await second.claim(previous)).toBe(false);
    expect(await first.claim(current)).toBe(false);
    expect(await second.claim({ ...current, windowStartedAt: '1998-07-14T10:02:00.000Z', expiresAt: '1998-07-14T10:03:00.000Z' })).toBe(true);
  });

  it('appends and tenant-scopes import audit events', async () => {
    const apiKeys = createTenantApiKeyRepository(db);
    await apiKeys.create(ACME, {
      id: 'key-import-acme',
      tenantId: ACME,
      name: 'Migration',
      keyHash: 'hash-import-acme',
      scopes: ['import:content'],
      createdAt: NOW,
      expiresAt: FUTURE,
      revokedAt: null,
    });
    const repo = createImportAuditEventRepository(db);
    const first: ImportAuditEvent = {
      id: 'import-audit-1',
      tenantId: ACME,
      apiKeyId: 'key-import-acme',
      kind: 'course',
      importKey: 'course-source-1',
      resourceId: 'course-source-1',
      action: 'created',
      payloadHash: 'a'.repeat(64),
      at: NOW,
    };
    const second: ImportAuditEvent = {
      ...first,
      id: 'import-audit-2',
      action: 'unchanged',
      payloadHash: 'b'.repeat(64),
      at: '1998-07-14T10:01:00.000Z',
    };
    await repo.append(ACME, first);
    await repo.append(ACME, second);

    expect(await repo.listByApiKey(ACME, 'key-import-acme', { limit: 10 })).toEqual({
      events: [second, first],
      nextCursor: null,
    });
    const firstPage = await repo.listByApiKey(ACME, 'key-import-acme', { limit: 1 });
    expect(firstPage).toEqual({ events: [second], nextCursor: second.id });
    expect(await repo.listByApiKey(ACME, 'key-import-acme', {
      cursor: firstPage.nextCursor ?? '',
      limit: 1,
    })).toEqual({ events: [first], nextCursor: null });
    expect(await repo.listByApiKey(GLOBEX, 'key-import-acme', { limit: 10 })).toEqual({
      events: [],
      nextCursor: null,
    });
    expect(await repo.findLatestByImportKey(ACME, 'course', 'course-source-1')).toEqual(second);
    expect(await repo.findLatestByImportKey(GLOBEX, 'course', 'course-source-1')).toBeNull();
    await expect(repo.append(GLOBEX, { ...first, id: 'import-audit-cross-tenant' })).rejects.toThrow();
  });

  it('upserts and deletes tenant secrets by key', async () => {
    const repo = createTenantSecretRepository(db);
    const secret: TenantSecret = {
      id: 'sec-acme',
      tenantId: ACME,
      key: 'stripe.restrictedKey',
      ciphertext: 'ct',
      iv: 'iv',
      authTag: 'tag',
      maskedPreview: 'rk_***',
      updatedAt: NOW,
    };
    await repo.upsert(ACME, secret);
    expect(await repo.findByKey(ACME, 'stripe.restrictedKey')).toMatchObject({ maskedPreview: 'rk_***' });
    expect(await repo.findByKey(GLOBEX, 'stripe.restrictedKey')).toBeNull();
    expect(await repo.delete(ACME, 'stripe.restrictedKey')).toBe(true);
    expect(await repo.findByKey(ACME, 'stripe.restrictedKey')).toBeNull();
  });

  it('replaces a tenant secret batch together', async () => {
    const repo = createTenantSecretRepository(db);
    const secrets = (suffix: string): TenantSecret[] => {
      const keys = [
        'stripe.webhookSecret',
        'stripe.restrictedKey',
        'stripe.webhookEndpointId',
      ] as const;
      return keys.map((key, index) => ({
        id: `sec-batch-${suffix}-${String(index)}`,
        tenantId: ACME,
        key,
        ciphertext: `ct-${suffix}-${String(index)}`,
        iv: 'iv',
        authTag: 'tag',
        maskedPreview: `••••${suffix}`,
        updatedAt: NOW,
      }));
    };
    await repo.upsertMany(ACME, secrets('old'));

    await expect(repo.upsertMany(ACME, secrets('new'))).resolves.toHaveLength(3);
    expect((await repo.listByTenant(ACME)).map(({ key, ciphertext, maskedPreview }) => ({
      key,
      ciphertext,
      maskedPreview,
    }))).toEqual([
      { key: 'stripe.restrictedKey', ciphertext: 'ct-new-1', maskedPreview: '••••new' },
      { key: 'stripe.webhookEndpointId', ciphertext: 'ct-new-2', maskedPreview: '••••new' },
      { key: 'stripe.webhookSecret', ciphertext: 'ct-new-0', maskedPreview: '••••new' },
    ]);
  });

  it('rolls back a tenant secret batch when one row violates a constraint', async () => {
    const repo = createTenantSecretRepository(db);
    const record = (
      id: string,
      key: TenantSecret['key'],
      ciphertext: string,
    ): TenantSecret => ({
      id,
      tenantId: ACME,
      key,
      ciphertext,
      iv: 'iv',
      authTag: 'tag',
      maskedPreview: '••••test',
      updatedAt: NOW,
    });
    const previous = [
      record('sec-atomic-webhook', 'stripe.webhookSecret', 'ct-old-webhook'),
      record('sec-atomic-key', 'stripe.restrictedKey', 'ct-old-key'),
      record('sec-atomic-endpoint', 'stripe.webhookEndpointId', 'ct-old-endpoint'),
    ];
    await repo.upsertMany(ACME, previous);
    await repo.upsert(ACME, record('sec-atomic-collision', 'smtp.password', 'ct-collision'));

    await expect(repo.upsertMany(ACME, [
      record('sec-atomic-new-webhook', 'stripe.webhookSecret', 'ct-new-webhook'),
      record('sec-atomic-new-key', 'stripe.restrictedKey', 'ct-new-key'),
      record('sec-atomic-collision', 'stripe.testWebhookSecret', 'ct-new-endpoint'),
    ])).rejects.toThrow();

    await expect(Promise.all(previous.map(async ({ key }) => ({
      key,
      ciphertext: (await repo.findByKey(ACME, key))?.ciphertext,
    })))).resolves.toEqual(previous.map(({ key, ciphertext }) => ({ key, ciphertext })));
    await expect(repo.findByKey(ACME, 'stripe.testWebhookSecret')).resolves.toBeNull();
  });

  it('scans tenant secrets across tenants and deletes them by id', async () => {
    const repo = createTenantSecretRepository(db);
    const scan = createTenantSecretScan(db);
    const secret = (tenantId: string, id: string): TenantSecret => ({
      id,
      tenantId,
      key: 'bunny.apiKey',
      ciphertext: 'ct',
      iv: 'iv',
      authTag: 'tag',
      maskedPreview: 'bn_***',
      updatedAt: NOW,
    });
    await repo.upsert(ACME, secret(ACME, 'sec-scan-acme'));
    await repo.upsert(GLOBEX, secret(GLOBEX, 'sec-scan-globex'));

    const scanned = await scan.listAll();

    expect(scanned.filter((row) => row.key === 'bunny.apiKey').map((row) => row.id))
      .toEqual(['sec-scan-acme', 'sec-scan-globex']);
    expect(await scan.deleteById('sec-scan-globex')).toBe(true);
    expect(await scan.deleteById('sec-scan-globex')).toBe(false);
    expect(await repo.findByKey(GLOBEX, 'bunny.apiKey')).toBeNull();
    expect(await repo.findByKey(ACME, 'bunny.apiKey')).not.toBeNull();
  });

  it('leases, reclaims, finalizes, and releases payment event claims', async () => {
    const repo = createProcessedPaymentEventRepository(db);
    const event: ProcessedPaymentEvent = {
      id: 'evt-1',
      tenantId: ACME,
      type: 'invoice.paid',
      objectId: 'in-1',
      processedAt: NOW,
    };
    const lease = {
      workerId: 'worker-1',
      now: NOW,
      leaseExpiresAt: '1998-07-14T10:05:00.000Z',
    };
    expect(await repo.claim(ACME, event, lease)).toBe('claimed');
    expect(await repo.claim(ACME, event, lease)).toBe('in_progress');
    expect(await repo.claim(ACME, { ...event, id: 'evt-2' }, lease)).toBe('in_progress');
    await expect(repo.finalize(ACME, event.id, lease.workerId, () => lease.leaseExpiresAt)).rejects.toThrow('Payment event claim is no longer held');
    const reclaimed = {
      workerId: 'worker-2',
      now: '1998-07-14T10:06:00.000Z',
      leaseExpiresAt: '1998-07-14T10:11:00.000Z',
    };
    expect(await repo.claim(ACME, event, reclaimed)).toBe('claimed');
    await expect(repo.finalize(ACME, event.id, lease.workerId, () => reclaimed.now)).rejects.toThrow('Payment event claim is no longer held');
    await repo.release(ACME, event.id, lease.workerId);
    expect(await repo.claim(ACME, event, reclaimed)).toBe('in_progress');
    await repo.finalize(ACME, event.id, reclaimed.workerId, () => reclaimed.now);
    expect(
      await repo.claim(ACME, event, {
        ...reclaimed,
        now: '1998-07-14T10:12:00.000Z',
        leaseExpiresAt: '1998-07-14T10:17:00.000Z',
      }),
    ).toBe('processed');
    expect(await repo.claim(ACME, { ...event, id: 'evt-2' }, reclaimed)).toBe('processed');

    const releasable = { ...event, id: 'evt-3', objectId: 'in-3' };
    expect(await repo.claim(ACME, releasable, lease)).toBe('claimed');
    await repo.release(ACME, releasable.id, lease.workerId);
    expect(await repo.claim(ACME, releasable, lease)).toBe('claimed');
  });

  it('dedupes fulfillment events by object and lets later subscription updates through', async () => {
    const repo = createProcessedPaymentEventRepository(db);
    const lease = {
      workerId: 'worker-index',
      now: NOW,
      leaseExpiresAt: '1998-07-14T10:05:00.000Z',
    };
    const completed: ProcessedPaymentEvent = {
      id: 'evt-cs-1',
      tenantId: ACME,
      type: 'checkout.session.completed',
      objectId: 'cs-index',
      processedAt: NOW,
    };
    const updated: ProcessedPaymentEvent = {
      id: 'evt-sub-1',
      tenantId: ACME,
      type: 'customer.subscription.updated',
      objectId: 'sub-index',
      processedAt: NOW,
    };

    expect(await repo.claim(ACME, completed, lease)).toBe('claimed');
    expect(await repo.claim(ACME, { ...completed, id: 'evt-cs-2' }, lease)).toBe('in_progress');
    await repo.finalize(ACME, completed.id, lease.workerId, () => NOW);
    expect(await repo.claim(ACME, { ...completed, id: 'evt-cs-2' }, lease)).toBe('processed');
    expect(
      await repo.claim(GLOBEX, { ...completed, id: 'evt-cs-3', tenantId: GLOBEX }, lease),
    ).toBe('claimed');
    expect(await repo.claim(ACME, updated, lease)).toBe('claimed');
    expect(await repo.claim(ACME, { ...updated, id: 'evt-sub-2' }, lease)).toBe('claimed');
  });

  it.each(['before-consent', 'confirmation-email'] as const)(
    'rolls back finalization and consent together after failure at %s, then commits once on retry',
    async (failurePoint) => {
      const eventId = `evt-consent-${failurePoint}`;
      const email = `consent-${failurePoint}@example.test`;
      const definitions = createConsentDefinitionRepository(db);
      const definitionId = `definition-${failurePoint}`;
      const documentRef = { mode: 'url' as const, url: 'https://acme.example/privacy' };
      await definitions.create(ACME, {
        id: definitionId, tenantId: ACME, key: failurePoint, kind: 'optional_marketing',
        channel: 'email', doubleOptIn: true, documentRef, status: 'active', createdAt: NOW, updatedAt: NOW,
      }, {
        id: `${definitionId}-v1`, tenantId: ACME, definitionId, version: 1,
        label: 'News', documentVersionRef: documentRef, createdAt: NOW, createdBy: null,
      });
      const paymentEvents = createProcessedPaymentEventRepository(db);
      const lease = { workerId: eventId, now: NOW, leaseExpiresAt: FUTURE };
      const event: ProcessedPaymentEvent = {
        id: eventId, tenantId: ACME, type: 'checkout.session.completed', objectId: eventId, processedAt: NOW,
      };
      const paidOrder = order({
        id: `order-${eventId}`, tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme',
        providerObjectIds: { checkoutSession: eventId },
      });
      const tenant = await createTenantRepository(db).findById(ACME);
      if (tenant === null) throw new Error('Missing test tenant');
      const transaction = createPaymentTransactionPort(db);
      const captures = createCheckoutConsentCaptureRepository(db);
      await captures.create(ACME, {
        id: eventId, createdAt: NOW,
        capture: {
          termsAccepted: true, termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy',
          selectedDefinitionIds: [definitionId], attachedDefinitionIds: [definitionId],
          collectedAt: NOW, confirmationBaseUrl: 'https://acme.example/marketing/confirm',
        },
      });
      let sequence = 0;
      const deliver = async (fail: boolean) => {
        const claimed = await paymentEvents.claim(ACME, event, lease);
        if (claimed === 'processed') return ok({ processed: false });
        expect(claimed).toBe('claimed');
        const result = await transaction.run(async (repositories) => {
          await repositories.orders.create(ACME, paidOrder);
          await repositories.processedPaymentEvents.finalize(ACME, eventId, lease.workerId, () => NOW);
          if (fail && failurePoint === 'before-consent') throw new Error('Consent processing interrupted');
          const consent = await recordFulfilledCheckoutConsents(tenant, {
            id: eventId, type: event.type, objectId: eventId,
            checkoutSession: {
              email, subscriptionId: null, paymentIntentId: null,
              metadata: {
                tenantId: ACME, productId: paidOrder.productId, priceId: null,
                memberEmail: null, language: 'en', checkoutConsentCaptureId: eventId,
              },
            },
          }, paidOrder, {
            consentTokens: { nextToken: () => `token-${eventId}-${++sequence}` },
            tenants: createTenantRepository(db),
            ids: { nextId: () => `${eventId}-${++sequence}` }, clock: { nowIso: () => NOW },
            marketing: { definitions },
            checkoutConsentCaptures: captures,
          }, {
            ...repositories,
            emailOutbox: {
              ...repositories.emailOutbox,
              enqueue: async (message) => {
                const queued = await repositories.emailOutbox.enqueue(message);
                return fail ? err(validation('Confirmation email rejected')) : queued;
              },
            },
          });
          return consent.ok ? ok({ processed: true }) : consent;
        });
        if (!result.ok) await paymentEvents.release(ACME, eventId, lease.workerId);
        return result;
      };
      expect(await deliver(true)).toMatchObject({ ok: false });
      const terms = createTermsConsentRepository(db);
      const marketing = createMarketingConsentRepository(db);
      expect(await terms.listByEmail(ACME, email)).toHaveLength(0);
      expect(await marketing.listByEmail(ACME, email)).toHaveLength(0);
      expect(await db.select().from(orders).where(and(eq(orders.tenantId, ACME), eq(orders.id, paidOrder.id)))).toHaveLength(0);
      expect(await deliver(false)).toEqual(ok({ processed: true }));
      expect(await deliver(false)).toEqual(ok({ processed: false }));
      expect(await terms.listByEmail(ACME, email)).toHaveLength(1);
      const rows = await marketing.listByEmail(ACME, email);
      expect(rows).toHaveLength(1);
      const confirmationRows = await db.select().from(consentConfirmationTokens).where(and(
        eq(consentConfirmationTokens.tenantId, ACME),
        eq(consentConfirmationTokens.marketingConsentRowId, rows[0]?.id ?? ''),
      ));
      expect(confirmationRows).toHaveLength(1);
      expect(await createConsentConfirmationTokenRepository(db).findByToken(ACME, confirmationRows[0]?.token ?? '')).not.toBeNull();
      expect(await db.select().from(emailOutbox).where(and(eq(emailOutbox.tenantId, ACME), eq(emailOutbox.to, email)))).toHaveLength(1);
    },
  );

  it('records the consents of a capture written earlier in the same payment transaction although the pool cannot see it yet', async () => {
    const sessionId = 'cs-stripe-terms-capture';
    const captureId = `stripe:${sessionId}`;
    const email = 'stripe-terms@example.test';
    const definitions = createConsentDefinitionRepository(db);
    const definitionId = 'definition-stripe-terms';
    const documentRef = { mode: 'url' as const, url: 'https://acme.example/privacy' };
    await definitions.create(ACME, {
      id: definitionId, tenantId: ACME, key: 'stripe-terms', kind: 'optional_marketing',
      channel: 'email', doubleOptIn: true, documentRef, status: 'active', createdAt: NOW, updatedAt: NOW,
    }, {
      id: `${definitionId}-v1`, tenantId: ACME, definitionId, version: 1,
      label: 'News', documentVersionRef: documentRef, createdAt: NOW, createdBy: null,
    });
    const tenant = await createTenantRepository(db).findById(ACME);
    if (tenant === null) throw new Error('Missing test tenant');
    const paidOrder = order({ id: 'order-stripe-terms-capture', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme' });
    const poolCaptures = createCheckoutConsentCaptureRepository(db);
    let sequence = 0;
    const result = await createPaymentTransactionPort(db).run(async (repositories) => {
      await repositories.orders.create(ACME, paidOrder);
      await repositories.checkoutConsentCaptures?.create(ACME, {
        id: captureId, createdAt: NOW,
        capture: {
          termsAccepted: true, termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe',
          selectedDefinitionIds: [definitionId], attachedDefinitionIds: [definitionId],
          collectedAt: NOW, confirmationBaseUrl: 'https://acme.example/marketing/confirm',
        },
      });
      expect(await poolCaptures.findById(ACME, captureId)).toBeNull();
      return repositories.consentTransaction.run((nested) => recordFulfilledCheckoutConsents(tenant, {
        id: `evt-${sessionId}`, type: 'checkout.session.completed', objectId: sessionId,
        checkoutSession: {
          email, subscriptionId: null, paymentIntentId: null,
          metadata: {
            tenantId: ACME, productId: paidOrder.productId, priceId: null,
            memberEmail: null, language: 'en', checkoutConsentCaptureId: captureId,
          },
        },
      }, paidOrder, {
        consentTokens: { nextToken: () => `token-${sessionId}-${String(++sequence)}` },
        tenants: createTenantRepository(db),
        ids: { nextId: () => `${sessionId}-${String(++sequence)}` }, clock: { nowIso: () => NOW },
        marketing: { definitions },
        checkoutConsentCaptures: poolCaptures,
      }, nested));
    });
    expect(result).toEqual(ok(true));
    expect(await createTermsConsentRepository(db).listByEmail(ACME, email)).toMatchObject([{
      source: 'checkout', termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe',
    }]);
    expect(await createMarketingConsentRepository(db).listByEmail(ACME, email)).toHaveLength(1);
    expect(await poolCaptures.findById(ACME, captureId)).toMatchObject({ termsAccepted: true });
  });

  it('commits fulfillment with a pending consent job, isolates tenants, and serializes consent replay', async () => {
    const transaction = createPaymentTransactionPort(db);
    const paidOrder = order({ id: 'order-pending-consent', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme' });
    const eventId = 'event-pending-consent';
    const events = createProcessedPaymentEventRepository(db);
    const lease = { workerId: eventId, now: NOW, leaseExpiresAt: FUTURE };
    const event = { id: eventId, tenantId: ACME, type: 'checkout.session.completed', objectId: eventId, processedAt: NOW };
    expect(await events.claim(ACME, event, lease)).toBe('claimed');
    const consent = {
      id: 'terms-pending', tenantId: ACME, userId: null, email: 'pending@example.test',
      source: 'checkout' as const, termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy', acceptedAt: NOW,
    };
    expect(await transaction.run(async (repositories) => {
      await repositories.orders.create(ACME, paidOrder);
      await repositories.processedPaymentEvents.finalize(ACME, eventId, lease.workerId, () => NOW);
      const result = await repositories.consentTransaction.run(async (nested) => {
        await nested.consents.record(ACME, consent);
        return err(validation('Marketing definition is unavailable'));
      });
      expect(result.ok).toBe(false);
      await repositories.checkoutConsentJobs.enqueue(ACME, {
        tenantId: ACME, checkoutSessionId: eventId, webhookEventId: eventId,
        captureId: 'capture-pending', email: consent.email, orderId: paidOrder.id, productId: paidOrder.productId,
        reason: 'Marketing definition is unavailable', createdAt: NOW, completedAt: null,
      });
      return ok(undefined);
    })).toEqual(ok(undefined));
    expect(await events.claim(ACME, event, lease)).toBe('processed');
    expect(await createTermsConsentRepository(db).listByEmail(ACME, consent.email)).toHaveLength(0);
    expect(await createOrderRepository(db).listForMember(ACME, 'mem-acme')).toEqual(expect.arrayContaining([expect.objectContaining({ id: paidOrder.id })]));
    await transaction.run(async (repositories) => {
      expect(await repositories.checkoutConsentJobs.lockPending(GLOBEX, eventId)).toBeNull();
      await repositories.checkoutConsentJobs.complete(GLOBEX, eventId, NOW);
      expect(await repositories.checkoutConsentJobs.lockPending(ACME, eventId)).not.toBeNull();
      return ok(undefined);
    });
    const replay = () => transaction.run(async (repositories) => {
      const job = await repositories.checkoutConsentJobs.lockPending(ACME, eventId);
      if (job === null) return ok(false);
      await repositories.consents.record(ACME, consent);
      await repositories.checkoutConsentJobs.complete(ACME, eventId, NOW);
      return ok(true);
    });
    const results = await Promise.all([replay(), replay()]);
    expect(results).toEqual(expect.arrayContaining([ok(true), ok(false)]));
    expect(await createTermsConsentRepository(db).listByEmail(ACME, consent.email)).toHaveLength(1);
  });

  it('rolls back payment repository writes when the branch fails', async () => {
    const transaction = createPaymentTransactionPort(db);
    const rolledBackOrder = order({
      id: 'order-payment-rollback',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
    });

    const result = await transaction.run(async (transactionDeps) => {
      await transactionDeps.orders.create(ACME, rolledBackOrder);
      return err(validation('reject payment branch'));
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    const rows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, ACME), eq(orders.id, rolledBackOrder.id)));
    expect(rows).toEqual([]);
  });

  it('rolls back writes from every payment transaction repository', async () => {
    await db.insert(coupons).values({
      id: 'coupon-bundle-rollback',
      tenantId: ACME,
      code: 'BUNDLEROLLBACK',
      kind: 'amount',
      value: 100,
      scope: { kind: 'all' },
      appliesTo: 'both',
      recurringDuration: 'first_invoice',
      startsAt: null,
      endsAt: null,
      maxRedemptions: null,
      maxRedemptionsPerMember: null,
      status: 'active',
      partnerLabel: null,
      stripeCouponId: null,
      stripePromotionCodeId: null,
      createdAt: NOW,
    });
    const refundableOrder = order({
      id: 'order-bundle-refundable',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
    });
    await createOrderRepository(db).create(ACME, refundableOrder);
    const claimedEvent: ProcessedPaymentEvent = {
      id: 'evt-bundle-rollback',
      tenantId: ACME,
      type: 'invoice.paid',
      objectId: 'invoice-bundle-rollback',
      processedAt: NOW,
    };
    const claimLease = {
      workerId: 'worker-bundle',
      now: NOW,
      leaseExpiresAt: '1998-07-14T10:05:00.000Z',
    };
    await createProcessedPaymentEventRepository(db).claim(
      ACME,
      claimedEvent,
      claimLease,
    );
    const transaction = createPaymentTransactionPort(db);
    const transactionMember = member({
      id: 'mem-bundle-rollback',
      tenantId: ACME,
      userId: 'user-acme-owner',
      email: 'owner-acme@together.dev',
    });
    const nestedMember = member({
      id: 'mem-bundle-nested',
      tenantId: ACME,
      userId: 'user-globex-owner',
      email: 'owner-globex@together.dev',
    });
    const transactionOrder = order({
      id: 'order-bundle-rollback',
      tenantId: ACME,
      memberId: transactionMember.id,
      productId: 'prod-acme',
    });
    const couponOrder = order({
      id: 'order-bundle-coupon',
      tenantId: ACME,
      memberId: transactionMember.id,
      productId: 'prod-acme',
      couponId: 'coupon-bundle-rollback',
      discountCents: 100,
    });

    const result = await transaction.run(async (transactionDeps) => {
      await transactionDeps.members.create(ACME, transactionMember);
      await transactionDeps.grants.createGrant(
        ACME,
        grant({
          id: 'grant-bundle-rollback',
          tenantId: ACME,
          memberId: transactionMember.id,
          productId: 'prod-acme',
        }),
      );
      await transactionDeps.orders.create(ACME, transactionOrder);
      await transactionDeps.autoInvoiceJobs.enqueue(ACME, {
        id: 'auto-invoice-bundle-rollback',
        tenantId: ACME,
        webhookEventId: 'event-auto-invoice-bundle-rollback',
        orderId: transactionOrder.id,
        status: 'queued',
        attempts: 0,
        nextAttemptAt: NOW,
        lockedAt: null,
        lastError: null,
        createdAt: NOW,
      });
      await transactionDeps.subscriptions.create(
        ACME,
        subscription({
          id: 'sub-bundle-rollback',
          tenantId: ACME,
          memberId: transactionMember.id,
          productId: 'prod-acme',
          priceId: 'price-acme',
          providerSubscriptionId: 'psub-bundle-rollback',
        }),
      );
      await transactionDeps.paymentRefunds.markOrderRefunded(
        ACME,
        refundableOrder.id,
      );
      await transactionDeps.couponRedemptions.createOrderAndClaim(ACME, {
        order: couponOrder,
        redemption: {
          id: 'redemption-bundle-rollback',
          tenantId: ACME,
          couponId: 'coupon-bundle-rollback',
          orderId: couponOrder.id,
          memberId: transactionMember.id,
          email: transactionMember.email,
          discountCents: 100,
          createdAt: NOW,
        },
        event: {
          id: 'redemption-event-bundle-rollback',
          tenantId: ACME,
          redemptionId: 'redemption-bundle-rollback',
          couponId: 'coupon-bundle-rollback',
          orderId: couponOrder.id,
          type: 'redeemed',
          occurredAt: NOW,
        },
        maxRedemptions: null,
        maxRedemptionsPerMember: null,
      });
      await transactionDeps.emailOutbox.enqueue({ owner: { memberId: null, contactId: null },
        id: 'outbox-bundle-rollback',
        tenantId: ACME,
        to: transactionMember.email,
        payload: {
          kind: 'reset-password',
          language: 'en',
          actionUrl: 'https://acme.example.test/reset',
        },
        now: NOW,
      });
      await transactionDeps.processedPaymentEvents.finalize(
        ACME,
        claimedEvent.id,
        claimLease.workerId,
        () => NOW,
      );
      await transactionDeps.enrollmentTransaction.run(async (nestedDeps) => {
        await nestedDeps.members.create(ACME, nestedMember);
        await nestedDeps.grants.createGrant(
          ACME,
          grant({
            id: 'grant-bundle-nested',
            tenantId: ACME,
            memberId: nestedMember.id,
            productId: 'prod-acme',
          }),
        );
        await nestedDeps.emailOutbox.enqueue({ owner: { memberId: null, contactId: null },
          id: 'outbox-bundle-nested',
          tenantId: ACME,
          to: nestedMember.email,
          payload: {
            kind: 'reset-password',
            language: 'en',
            actionUrl: 'https://acme.example.test/reset',
          },
          now: NOW,
        });
        return ok(undefined);
      });
      return err(validation('reject full payment bundle'));
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(
      await db
        .select({ id: members.id })
        .from(members)
        .where(inArray(members.id, [transactionMember.id, nestedMember.id])),
    ).toEqual([]);
    expect(
      await db
        .select({ id: productGrants.id })
        .from(productGrants)
        .where(inArray(productGrants.id, [
          'grant-bundle-rollback',
          'grant-bundle-nested',
        ])),
    ).toEqual([]);
    expect(
      await db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.id, [transactionOrder.id, couponOrder.id])),
    ).toEqual([]);
    expect(
      await db
        .select({ id: autoInvoiceJobs.id })
        .from(autoInvoiceJobs)
        .where(eq(autoInvoiceJobs.id, 'auto-invoice-bundle-rollback')),
    ).toEqual([]);
    expect(
      await db
        .select({ id: memberSubscriptions.id })
        .from(memberSubscriptions)
        .where(eq(memberSubscriptions.id, 'sub-bundle-rollback')),
    ).toEqual([]);
    expect(
      await db
        .select({ id: couponRedemptions.id })
        .from(couponRedemptions)
        .where(eq(couponRedemptions.id, 'redemption-bundle-rollback')),
    ).toEqual([]);
    expect(
      await db
        .select({ id: emailOutbox.id })
        .from(emailOutbox)
        .where(inArray(emailOutbox.id, [
          'outbox-bundle-rollback',
          'outbox-bundle-nested',
        ])),
    ).toEqual([]);
    expect(
      await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, refundableOrder.id)),
    ).toEqual([{ status: 'paid' }]);
    expect(
      await db
        .select({
          status: processedPaymentEvents.status,
          workerId: processedPaymentEvents.workerId,
        })
        .from(processedPaymentEvents)
        .where(eq(processedPaymentEvents.id, claimedEvent.id)),
    ).toEqual([{ status: 'processing', workerId: claimLease.workerId }]);
  });

  it('reclaims and completes durable automatic invoice jobs', async () => {
    const repository = createAutoInvoiceJobRepository(db);
    const jobOrder = order({
      id: 'order-auto-invoice-job',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
    });
    await createOrderRepository(db).create(ACME, jobOrder);
    expect(await repository.enqueue(ACME, {
      id: 'auto-invoice-job',
      tenantId: ACME,
      webhookEventId: 'event-auto-invoice-job',
      orderId: jobOrder.id,
      status: 'queued',
      attempts: 0,
      nextAttemptAt: NOW,
      lockedAt: null,
      lastError: null,
      createdAt: NOW,
    })).toBe(true);
    expect(await repository.enqueue(ACME, {
      id: 'auto-invoice-job-duplicate',
      tenantId: ACME,
      webhookEventId: 'event-auto-invoice-job',
      orderId: jobOrder.id,
      status: 'queued',
      attempts: 0,
      nextAttemptAt: NOW,
      lockedAt: null,
      lastError: null,
      createdAt: NOW,
    })).toBe(false);

    const claimed = await repository.claimDue(NOW);
    expect(claimed).toMatchObject({
      id: 'auto-invoice-job',
      status: 'running',
      attempts: 1,
      lockedAt: expect.any(String),
    });
    if (claimed === null) throw new Error('Automatic invoice job was not claimed');
    await repository.complete(ACME, claimed.id);
    expect(await repository.claimDue(NOW)).toBeNull();
    expect(
      await db
        .select({ status: autoInvoiceJobs.status })
        .from(autoInvoiceJobs)
        .where(eq(autoInvoiceJobs.id, claimed.id)),
    ).toEqual([{ status: 'completed' }]);
  });

  it('keeps the outer payment transaction usable after a coupon savepoint fails', async () => {
    await db.insert(coupons).values({
      id: 'coupon-savepoint',
      tenantId: ACME,
      code: 'SAVEPOINT',
      kind: 'amount',
      value: 100,
      scope: { kind: 'all' },
      appliesTo: 'one_time',
      recurringDuration: 'first_invoice',
      startsAt: null,
      endsAt: null,
      maxRedemptions: null,
      maxRedemptionsPerMember: null,
      status: 'active',
      partnerLabel: null,
      stripeCouponId: null,
      stripePromotionCodeId: null,
      createdAt: NOW,
    });
    const transaction = createPaymentTransactionPort(db);
    const nestedOrder = order({
      id: 'order-savepoint-nested',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
      couponId: 'coupon-savepoint',
      discountCents: 100,
    });
    const outerOrder = order({
      id: 'order-savepoint-outer',
      tenantId: ACME,
      memberId: 'mem-acme',
      productId: 'prod-acme',
    });

    const result = await transaction.run(async (transactionDeps) => {
      await expect(
        transactionDeps.couponRedemptions.createOrderAndClaim(ACME, {
          order: nestedOrder,
          redemption: {
            id: 'redemption-savepoint',
            tenantId: ACME,
            couponId: 'coupon-savepoint',
            orderId: nestedOrder.id,
            memberId: 'mem-acme',
            email: 'member@together.dev',
            discountCents: 100,
            createdAt: NOW,
          },
          event: {
            id: 'redemption-event-savepoint',
            tenantId: ACME,
            redemptionId: 'missing-redemption',
            couponId: 'coupon-savepoint',
            orderId: nestedOrder.id,
            type: 'redeemed',
            occurredAt: NOW,
          },
          maxRedemptions: null,
          maxRedemptionsPerMember: null,
        }),
      ).rejects.toBeDefined();
      await transactionDeps.orders.create(ACME, outerOrder);
      return ok(undefined);
    });

    expect(result).toEqual(ok(undefined));
    expect(
      await db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.id, [nestedOrder.id, outerOrder.id]))
        .orderBy(asc(orders.id)),
    ).toEqual([{ id: outerOrder.id }]);
    expect(
      await db
        .select({ id: couponRedemptions.id })
        .from(couponRedemptions)
        .where(eq(couponRedemptions.id, 'redemption-savepoint')),
    ).toEqual([]);
  });
});

describe('order billing snapshots', () => {
  it('rejects billing changes after payment', async () => {
    await expect(
      db
        .update(orders)
        .set({
          billing: {
            nip: '5555555555',
            companyName: 'Acme LLC',
            address: 'Main Street 1',
            postalCode: '00-001',
            city: 'Warsaw',
            country: 'PL',
          },
        })
        .where(eq(orders.id, 'order-acme-1')),
    ).rejects.toThrow();
  });
});

describe('course/module/lesson repositories', () => {
  it('creates and reads course content scoped to the tenant', async () => {
    const courses = createCourseRepository(db);
    const modules = createCourseModuleRepository(db);
    const lessons = createCourseLessonRepository(db);

    const course: Course = { id: 'course-acme', tenantId: ACME, name: 'C', description: '', imageUrl: null, salesUrl: 'https://courses.example.org/offer', moduleOrder: [], publiclyVisible: false, legacyId: null, createdAt: NOW };
    const module: CourseModule = {
      id: 'module-acme', tenantId: ACME, courseIds: ['course-acme'], title: 'M', prefix: null, name: 'M',
      chapters: [{ id: 'chapter-acme', name: 'Chapter', contents: [{ id: 'content-acme', name: 'L', lessonId: 'lesson-acme' }] }],
      legacyId: null, createdAt: NOW,
    };
    const lesson: CourseLesson = { id: 'lesson-acme', tenantId: ACME, name: 'L', isPreview: true, contents: [], legacyId: null, createdAt: NOW };
    await courses.create(ACME, course);
    await modules.create(ACME, module);
    await lessons.create(ACME, lesson);

    expect(await courses.findById(ACME, course.id)).toMatchObject({ salesUrl: 'https://courses.example.org/offer' });
    expect(await courses.findById(GLOBEX, course.id)).toBeNull();
    expect(await courses.update(ACME, { ...course, salesUrl: null })).toMatchObject({ salesUrl: null });
    expect(await courses.findById(ACME, course.id)).toMatchObject({ salesUrl: null });
    expect((await courses.list(ACME)).map((c) => c.id)).toEqual(['course-acme']);
    expect(await courses.list(GLOBEX)).toEqual([]);
    expect(await modules.findById(ACME, 'module-acme')).toMatchObject({ courseIds: ['course-acme'] });
    expect(await lessons.findById(ACME, 'lesson-acme')).toMatchObject({ isPreview: true });
    expect(await lessons.findById(GLOBEX, 'lesson-acme')).toBeNull();
    expect(await lessons.existingIds(ACME, ['lesson-acme', 'lesson-gone'])).toEqual(['lesson-acme']);
    expect(await lessons.existingIds(GLOBEX, ['lesson-acme'])).toEqual([]);
    expect(await lessons.listPreviews(ACME)).toEqual([
      { id: 'lesson-acme', name: 'L', courseId: 'course-acme' },
    ]);
    expect(await lessons.listPreviews(GLOBEX)).toEqual([]);
    const fullLessons = await lessons.list(ACME);
    const outlines = await lessons.listOutlines(ACME);
    expect(outlines.length).toBeGreaterThan(0);
    for (const outline of outlines) expect(outline).not.toHaveProperty('contents');
    expect(outlines).toEqual(
      fullLessons.map((lesson) => ({
        id: lesson.id,
        tenantId: lesson.tenantId,
        name: lesson.name,
        isPreview: lesson.isPreview,
        durationMinutes: lesson.durationMinutes,
        legacyId: lesson.legacyId,
        createdAt: lesson.createdAt,
      })),
    );
    expect(await lessons.listOutlines(GLOBEX)).toEqual(await lessons.list(GLOBEX));
  });

});

describe('post repository', () => {
  it('counts and lists only recent non-deleted posts by the tenant author', async () => {
    const repo = createPostRepository(db);
    const postAt = (id: string, createdAt: string, deletedAt: string | null = null): Post => ({
      id,
      tenantId: ACME,
      contextKind: 'space',
      contextId: 'space-spam-window',
      parentPostId: null,
      rootPostId: id,
      authorUserId: 'user-acme-spammer',
      authorDisplay: 'Acme Member',
      authorIsStaff: false,
      body: `Body ${id}`,
      bodyFormat: 'plain',
      createdAt,
      editedAt: null,
      deletedAt,
      pinnedAt: null,
    });
    await repo.createPost(ACME, postAt('post-spam-old', '1998-07-14T08:00:00.000Z'));
    await repo.createPost(ACME, postAt('post-spam-recent-a', '1998-07-14T09:50:00.000Z'));
    await repo.createPost(ACME, postAt('post-spam-recent-b', '1998-07-14T09:55:00.000Z'));
    await repo.createPost(
      ACME,
      postAt('post-spam-deleted', '1998-07-14T09:59:00.000Z', '1998-07-14T10:00:00.000Z'),
    );

    const query = {
      authorUserId: 'user-acme-spammer',
      since: '1998-07-14T09:45:00.000Z',
    };
    await expect(repo.countByAuthorSince(ACME, query)).resolves.toBe(2);
    await expect(repo.countByAuthorSince(GLOBEX, query)).resolves.toBe(0);
    await expect(repo.listRecentBodiesByAuthor(ACME, { ...query, limit: 1 }))
      .resolves.toEqual(['Body post-spam-recent-b']);
    await expect(repo.findByIds(ACME, ['post-spam-recent-a', 'missing']))
      .resolves.toMatchObject([{ id: 'post-spam-recent-a' }]);
    await expect(repo.findByIds(GLOBEX, ['post-spam-recent-a'])).resolves.toEqual([]);
  });

  it('counts a post once when it was created or last edited inside the window', async () => {
    const repo = createPostRepository(db);
    const authorUserId = 'user-acme-edit-window';
    const since = '1998-07-14T09:45:00.000Z';
    const postAt = (id: string, tenantId: string, createdAt: string, author = authorUserId): Post => ({
      id,
      tenantId,
      contextKind: 'space',
      contextId: 'space-edit-window',
      parentPostId: null,
      rootPostId: id,
      authorUserId: author,
      authorDisplay: 'Acme Member',
      authorIsStaff: false,
      body: `Body ${id}`,
      bodyFormat: 'plain',
      createdAt,
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
    });
    const edit = (tenantId: string, id: string, editedAt: string) => repo.updateBody(tenantId, {
      id,
      body: `Edited ${id} ${editedAt}`,
      bodyFormat: 'plain',
      editedAt,
    });

    await repo.createPost(ACME, postAt('post-edit-window-old', ACME, '1998-07-14T08:00:00.000Z'));
    await edit(ACME, 'post-edit-window-old', '1998-07-14T09:50:00.000Z');
    await expect(repo.countByAuthorSince(ACME, { authorUserId, since })).resolves.toBe(1);
    await edit(ACME, 'post-edit-window-old', '1998-07-14T09:55:00.000Z');
    await edit(ACME, 'post-edit-window-old', '1998-07-14T09:58:00.000Z');
    await expect(repo.countByAuthorSince(ACME, { authorUserId, since })).resolves.toBe(1);

    await repo.createPost(ACME, postAt('post-edit-window-fresh', ACME, '1998-07-14T09:51:00.000Z'));
    await edit(ACME, 'post-edit-window-fresh', '1998-07-14T09:57:00.000Z');
    await repo.createPost(ACME, postAt('post-edit-window-stale', ACME, '1998-07-14T08:00:00.000Z'));
    await edit(ACME, 'post-edit-window-stale', '1998-07-14T08:30:00.000Z');
    await repo.createPost(ACME, postAt('post-edit-window-deleted', ACME, '1998-07-14T08:00:00.000Z'));
    await edit(ACME, 'post-edit-window-deleted', '1998-07-14T09:56:00.000Z');
    await repo.softDelete(ACME, {
      id: 'post-edit-window-deleted',
      deletedAt: NOW,
      deletedBy: 'author',
      deletedByUserId: authorUserId,
    });
    await repo.createPost(ACME, postAt('post-edit-window-other-author', ACME, '1998-07-14T08:00:00.000Z', 'user-acme-other-editor'));
    await edit(ACME, 'post-edit-window-other-author', '1998-07-14T09:56:00.000Z');
    await repo.createPost(GLOBEX, postAt('post-edit-window-globex', GLOBEX, '1998-07-14T08:00:00.000Z'));
    await edit(GLOBEX, 'post-edit-window-globex', '1998-07-14T09:56:00.000Z');

    await expect(repo.countByAuthorSince(ACME, { authorUserId, since })).resolves.toBe(2);
    await expect(repo.countByAuthorSince(GLOBEX, { authorUserId, since })).resolves.toBe(1);
    await expect(repo.countByAuthorSince(ACME, { authorUserId: 'user-acme-other-editor', since })).resolves.toBe(1);
  });

  it('lists only posts for the requested tenant and author', async () => {
    const repo = createPostRepository(db);
    const authoredPost = (
      id: string,
      tenantId: string,
      authorUserId: string,
    ): Post => ({
      id,
      tenantId,
      contextKind: 'space',
      contextId: `space-${id}`,
      parentPostId: null,
      rootPostId: id,
      authorUserId,
      authorDisplay: authorUserId,
      authorIsStaff: false,
      body: id,
      bodyFormat: 'plain',
      createdAt: NOW,
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
    });
    await repo.createPost(
      ACME,
      authoredPost('post-author-acme', ACME, 'user-acme-member'),
    );
    await repo.createPost(
      ACME,
      authoredPost('post-other-author', ACME, 'user-acme-owner'),
    );
    await repo.createPost(
      GLOBEX,
      authoredPost('post-author-globex', GLOBEX, 'user-acme-member'),
    );

    await expect(repo.listByAuthor(ACME, 'user-acme-member')).resolves.toEqual([
      expect.objectContaining({ id: 'post-author-acme', tenantId: ACME }),
    ]);
  });

  it('pages newest-first root threads across several spaces', async () => {
    const repo = createPostRepository(db);
    const feedPost = (
      id: string,
      contextId: string,
      createdAt: string,
      over: Partial<Post> = {},
    ): Post => ({
      id,
      tenantId: ACME,
      contextKind: 'space',
      contextId,
      parentPostId: null,
      rootPostId: id,
      authorUserId: 'user-acme-member',
      authorDisplay: 'Acme Member',
      authorIsStaff: false,
      body: `Body ${id}`,
      bodyFormat: 'plain',
      createdAt,
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      ...over,
    });
    const spaceIds = ['space-feed-one', 'space-feed-two'];
    await repo.createPost(ACME, feedPost('post-feed-a', 'space-feed-one', '1998-07-14T08:00:00.000Z'));
    await repo.createPost(ACME, feedPost('post-feed-b', 'space-feed-two', '1998-07-14T09:00:00.000Z'));
    await repo.createPost(ACME, feedPost('post-feed-c', 'space-feed-one', '1998-07-14T10:00:00.000Z'));
    await repo.createPost(
      ACME,
      feedPost('post-feed-reply', 'space-feed-one', '1998-07-14T11:00:00.000Z', {
        parentPostId: 'post-feed-c',
        rootPostId: 'post-feed-c',
      }),
    );
    await repo.createPost(
      ACME,
      feedPost('post-feed-elsewhere', 'space-feed-unlisted', '1998-07-14T12:00:00.000Z'),
    );
    await repo.createPost(
      GLOBEX,
      feedPost('post-feed-globex', 'space-feed-one', '1998-07-14T13:00:00.000Z', { tenantId: GLOBEX }),
    );

    const first = await repo.listThreadsForSpaces(ACME, { spaceIds, limit: 2 });
    expect(first.threads.map((thread) => thread.post.id)).toEqual(['post-feed-c', 'post-feed-b']);
    expect(first.threads[0]?.replyCount).toBe(1);
    expect(first.nextCursor).not.toBeNull();

    const second = await repo.listThreadsForSpaces(ACME, {
      spaceIds,
      limit: 2,
      cursor: first.nextCursor ?? '',
    });
    expect(second.threads.map((thread) => thread.post.id)).toEqual(['post-feed-a']);
    expect(second.nextCursor).toBeNull();

    await expect(repo.listThreadsForSpaces(ACME, { spaceIds: [], limit: 2 })).resolves.toEqual({
      threads: [],
      nextCursor: null,
    });
  });

  it('reports the newest non-deleted root post per space and ignores replies', async () => {
    const repo = createPostRepository(db);
    const activityPost = (
      id: string,
      contextId: string,
      createdAt: string,
      over: Partial<Post> = {},
    ): Post => ({
      id,
      tenantId: ACME,
      contextKind: 'space',
      contextId,
      parentPostId: null,
      rootPostId: id,
      authorUserId: 'user-acme-member',
      authorDisplay: 'Acme Member',
      authorIsStaff: false,
      body: `Body ${id}`,
      bodyFormat: 'plain',
      createdAt,
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      ...over,
    });
    await repo.createPost(ACME, activityPost('post-activity-root', 'space-activity-one', '1998-07-14T08:00:00.000Z'));
    await repo.createPost(
      ACME,
      activityPost('post-activity-reply', 'space-activity-one', '1998-07-14T09:00:00.000Z', {
        parentPostId: 'post-activity-root',
        rootPostId: 'post-activity-root',
      }),
    );
    await repo.createPost(ACME, activityPost('post-activity-older', 'space-activity-two', '1998-07-14T08:00:00.000Z'));
    await repo.createPost(
      ACME,
      activityPost('post-activity-erased', 'space-activity-two', '1998-07-14T10:00:00.000Z', { deletedAt: FUTURE }),
    );
    await repo.createPost(
      ACME,
      activityPost('post-activity-quiet', 'space-activity-three', '1998-07-14T10:00:00.000Z', { deletedAt: FUTURE }),
    );
    await repo.createPost(
      GLOBEX,
      activityPost('post-activity-globex', 'space-activity-one', '1998-07-14T12:00:00.000Z', { tenantId: GLOBEX }),
    );

    const spaceIds = ['space-activity-one', 'space-activity-two', 'space-activity-three'];
    await expect(repo.latestRootPostAt(ACME, spaceIds)).resolves.toEqual(
      new Map([
        ['space-activity-one', '1998-07-14T08:00:00.000Z'],
        ['space-activity-two', '1998-07-14T08:00:00.000Z'],
      ]),
    );
    await expect(repo.latestRootPostAt(GLOBEX, spaceIds)).resolves.toEqual(
      new Map([['space-activity-one', '1998-07-14T12:00:00.000Z']]),
    );
    await expect(repo.latestRootPostAt(ACME, [])).resolves.toEqual(new Map());
  });

  it('clears a pin when soft-deleting a post', async () => {
    const repo = createPostRepository(db);
    const post: Post = {
      id: 'post-pinned-delete',
      tenantId: ACME,
      contextKind: 'space',
      contextId: 'space-pinned-delete',
      parentPostId: null,
      rootPostId: 'post-pinned-delete',
      authorUserId: 'user-acme-member',
      authorDisplay: 'Acme Member',
      authorIsStaff: false,
      body: 'Pinned post',
      bodyFormat: 'plain',
      createdAt: NOW,
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
    };

    await repo.createPost(ACME, post);
    await repo.setPinned(ACME, { id: post.id, pinnedAt: NOW });
    await repo.softDelete(ACME, { id: post.id, deletedAt: FUTURE, deletedBy: 'author', deletedByUserId: post.authorUserId });

    const rows = await db
      .select({ pinnedAt: posts.pinnedAt })
      .from(posts)
      .where(and(eq(posts.tenantId, ACME), eq(posts.id, post.id)));
    expect(rows).toEqual([{ pinnedAt: null }]);
    await expect(repo.findById(ACME, post.id)).resolves.toMatchObject({
      body: post.body, deletedBy: 'author', deletedByUserId: post.authorUserId, deletedAt: FUTURE,
    });
    await repo.softDelete(ACME, { id: post.id, deletedAt: NOW, deletedBy: 'moderator', deletedByUserId: 'another-staff' });
    await expect(repo.findById(ACME, post.id)).resolves.toMatchObject({ deletedBy: 'author', deletedByUserId: post.authorUserId, deletedAt: FUTURE });
    await expect(repo.setPinned(ACME, { id: post.id, pinnedAt: NOW })).resolves.toBeNull();
    const visible = { ...post, id: 'post-deletion-moderator', rootPostId: 'post-deletion-moderator', deletedAt: FUTURE, deletedBy: 'moderator' as const };
    await repo.createPost(ACME, visible);
    const replied = { ...post, id: 'post-deletion-replied', rootPostId: 'post-deletion-replied', deletedAt: FUTURE, deletedBy: 'author' as const };
    await repo.createPost(ACME, replied);
    await repo.createPost(ACME, { ...replied, id: 'post-deletion-reply', parentPostId: replied.id, deletedAt: null });
    await repo.createPost(ACME, { ...visible, id: 'post-moderator-reply', parentPostId: visible.id, deletedAt: null });
    await repo.createPost(GLOBEX, { ...post, tenantId: GLOBEX, id: 'post-other-tenant-reply', parentPostId: post.id });
    const query = { contextKind: post.contextKind, contextId: post.contextId, limit: 1 };
    const first = await repo.listThreadsForContext(ACME, query);
    expect(first.threads.map((thread) => thread.post.id)).toEqual([visible.id]);
    expect(first.nextCursor).not.toBeNull();
    const second = await repo.listThreadsForContext(ACME, { ...query, cursor: first.nextCursor ?? '' });
    expect(second.threads.map((thread) => thread.post.id)).toEqual([replied.id]);
    expect(second.threads[0]?.replyCount).toBe(1);
    expect(second.nextCursor).not.toBeNull();
    const third = await repo.listThreadsForContext(ACME, { ...query, cursor: second.nextCursor ?? '' });
    expect(third.threads.map((thread) => thread.post.id)).toEqual([post.id]);
    expect(third.threads[0]?.replyCount).toBe(0);
    expect(third.nextCursor).toBeNull();
    const home = await repo.listThreadsForSpaces(ACME, { spaceIds: [post.contextId], limit: 10 });
    expect(home.threads.map((thread) => thread.post.id)).toEqual([post.id, replied.id, visible.id]);
    await expect(repo.listPinnedForContext(ACME, {
      contextKind: post.contextKind,
      contextId: post.contextId,
      limit: 10,
    })).resolves.toEqual([]);
    await expect(repo.countPinnedForContext(ACME, {
      contextKind: post.contextKind,
      contextId: post.contextId,
    })).resolves.toBe(0);
  });
});

describe('space event repositories', () => {
  const eventSpace = (id: string, tenantId: string): Space => ({
    id,
    tenantId,
    slug: id,
    name: id,
    description: null,
    visibility: 'members',
    productIds: [],
    publicReadOnly: false,
    position: 0,
    archivedAt: null,
    createdAt: NOW,
  });

  const spaceEvent = (id: string, over: Partial<SpaceEvent> = {}): SpaceEvent => ({
    id,
    tenantId: ACME,
    spaceId: 'space-events',
    title: `Event ${id}`,
    description: null,
    startsAt: FUTURE,
    endsAt: '1998-12-01T02:00:00.000Z',
    location: null,
    url: null,
    liveEmbedUrl: null,
    replayUrl: null,
    discussionRootPostId: null,
    createdByUserId: 'user-acme-owner',
    createdAt: NOW,
    updatedAt: null,
    deletedAt: null,
    ...over,
  });

  beforeAll(async () => {
    const spacesRepo = createSpaceRepository(db);
    await spacesRepo.create(ACME, eventSpace('space-events', ACME));
    await spacesRepo.create(ACME, eventSpace('space-events-other', ACME));
    await spacesRepo.create(GLOBEX, eventSpace('space-events-globex', GLOBEX));
  });

  it('splits upcoming and past events around now and paginates by cursor', async () => {
    const repository = createSpaceEventRepository(db);
    await repository.insert(
      ACME,
      spaceEvent('event-past', { startsAt: PAST, endsAt: '1998-01-01T02:00:00.000Z' }),
    );
    await repository.insert(ACME, spaceEvent('event-soon'));
    await repository.insert(
      ACME,
      spaceEvent('event-later', {
        startsAt: '1998-12-24T18:00:00.000Z',
        endsAt: '1998-12-24T20:00:00.000Z',
      }),
    );

    const first = await repository.listForSpace(ACME, {
      spaceId: 'space-events',
      scope: 'upcoming',
      now: NOW,
      limit: 1,
    });
    if (first.nextCursor === null) throw new Error('Expected a second event page');
    const second = await repository.listForSpace(ACME, {
      spaceId: 'space-events',
      scope: 'upcoming',
      now: NOW,
      cursor: first.nextCursor,
      limit: 10,
    });
    const past = await repository.listForSpace(ACME, {
      spaceId: 'space-events',
      scope: 'past',
      now: NOW,
      limit: 10,
    });

    expect(first.events.map((row) => row.id)).toEqual(['event-soon']);
    expect(second.events.map((row) => row.id)).toEqual(['event-later']);
    expect(past.events.map((row) => row.id)).toEqual(['event-past']);
  });

  it('scopes reads to the tenant and hides soft-deleted events', async () => {
    const repository = createSpaceEventRepository(db);
    await repository.insert(ACME, spaceEvent('event-deleted'));
    await repository.softDelete(ACME, { id: 'event-deleted', deletedAt: NOW });

    const listed = await repository.listForSpace(ACME, {
      spaceId: 'space-events',
      scope: 'upcoming',
      now: NOW,
      limit: 10,
    });

    expect(listed.events.map((row) => row.id)).not.toContain('event-deleted');
    expect(await repository.findById(GLOBEX, 'event-soon')).toBeNull();
    expect((await repository.findById(ACME, 'event-deleted'))?.deletedAt).toBe(NOW);
  });

  it('lists upcoming events across several spaces in start order', async () => {
    const repository = createSpaceEventRepository(db);
    await repository.insert(
      ACME,
      spaceEvent('event-other-space', {
        spaceId: 'space-events-other',
        startsAt: '1998-11-01T18:00:00.000Z',
        endsAt: '1998-11-01T20:00:00.000Z',
      }),
    );

    const upcoming = await repository.listUpcomingForSpaces(ACME, {
      spaceIds: ['space-events', 'space-events-other'],
      now: NOW,
      limit: 10,
    });

    expect(upcoming.map((row) => row.id)).toEqual(['event-other-space', 'event-soon', 'event-later']);
    expect(
      await repository.listUpcomingForSpaces(ACME, { spaceIds: [], now: NOW, limit: 10 }),
    ).toEqual([]);
  });

  it('persists edits to the event projection', async () => {
    const repository = createSpaceEventRepository(db);
    const stored = await repository.findById(ACME, 'event-soon');
    if (stored === null) throw new Error('Expected the stored event');

    const updated = await repository.update(ACME, {
      ...stored,
      title: 'Event renamed',
      location: 'Online',
      updatedAt: FUTURE,
    });

    expect(updated).toMatchObject({ title: 'Event renamed', location: 'Online', updatedAt: FUTURE });
    expect(await repository.update(GLOBEX, { ...stored, title: 'Nope' })).toBeNull();
  });

  it('keeps one rsvp per viewer and counts both answers', async () => {
    const repository = createSpaceEventRsvpRepository(db);

    await repository.upsert(ACME, {
      eventId: 'event-soon',
      userId: 'user-acme-member',
      status: 'going',
      updatedAt: NOW,
    });
    await repository.upsert(ACME, {
      eventId: 'event-soon',
      userId: 'user-acme-member',
      status: 'not-going',
      updatedAt: FUTURE,
    });
    await repository.upsert(ACME, {
      eventId: 'event-soon',
      userId: 'user-acme-owner',
      status: 'going',
      updatedAt: NOW,
    });

    const counts = await repository.countsForEvents(ACME, ['event-soon', 'event-later']);
    const viewer = await repository.listForViewer(ACME, {
      userId: 'user-acme-member',
      eventIds: ['event-soon'],
    });

    expect(counts.get('event-soon')).toEqual({ going: 1, notGoing: 1 });
    expect(counts.get('event-later')).toEqual({ going: 0, notGoing: 0 });
    expect(viewer).toMatchObject([{ eventId: 'event-soon', status: 'not-going', updatedAt: FUTURE }]);
    expect(await repository.listForViewer(GLOBEX, { userId: 'user-acme-member', eventIds: ['event-soon'] })).toEqual([]);
    expect(await repository.countsForEvents(ACME, [])).toEqual(new Map());
  });
});

describe('space seen repository', () => {
  const seenSpace = (id: string, tenantId: string): Space => ({
    id,
    tenantId,
    slug: id,
    name: id,
    description: null,
    visibility: 'members',
    productIds: [],
    publicReadOnly: false,
    position: 0,
    archivedAt: null,
    createdAt: NOW,
  });

  it('moves an existing mark forward instead of duplicating it', async () => {
    const spacesRepo = createSpaceRepository(db);
    const repo = createSpaceSeenRepository(db);
    await spacesRepo.create(ACME, seenSpace('space-seen-upsert', ACME));

    await repo.markSeen(ACME, { userId: 'user-acme-member', spaceId: 'space-seen-upsert', seenAt: NOW });
    await repo.markSeen(ACME, { userId: 'user-acme-member', spaceId: 'space-seen-upsert', seenAt: FUTURE });

    await expect(
      repo.listForUser(ACME, { userId: 'user-acme-member', spaceIds: ['space-seen-upsert'] }),
    ).resolves.toEqual([{ spaceId: 'space-seen-upsert', seenAt: FUTURE }]);
  });

  it('scopes marks to the tenant, the viewer and the requested spaces', async () => {
    const spacesRepo = createSpaceRepository(db);
    const repo = createSpaceSeenRepository(db);
    await spacesRepo.create(ACME, seenSpace('space-seen-scoped', ACME));
    await spacesRepo.create(ACME, seenSpace('space-seen-other', ACME));
    await spacesRepo.create(GLOBEX, seenSpace('space-seen-globex', GLOBEX));

    await repo.markSeen(ACME, { userId: 'user-acme-member', spaceId: 'space-seen-scoped', seenAt: NOW });
    await repo.markSeen(ACME, { userId: 'user-acme-owner', spaceId: 'space-seen-other', seenAt: NOW });
    await repo.markSeen(GLOBEX, { userId: 'user-acme-member', spaceId: 'space-seen-globex', seenAt: NOW });

    await expect(
      repo.listForUser(ACME, {
        userId: 'user-acme-member',
        spaceIds: ['space-seen-scoped', 'space-seen-other'],
      }),
    ).resolves.toEqual([{ spaceId: 'space-seen-scoped', seenAt: NOW }]);
    await expect(
      repo.listForUser(GLOBEX, { userId: 'user-acme-member', spaceIds: ['space-seen-scoped'] }),
    ).resolves.toEqual([]);
    await expect(
      repo.listForUser(ACME, { userId: 'user-acme-member', spaceIds: [] }),
    ).resolves.toEqual([]);
  });
});

describe('notification repository', () => {
  it('paginates equal timestamps without duplicates or omissions', async () => {
    const repository = createNotificationRepository(db);
    const recipientUserId = 'user-acme-member';
    const notification = (id: string, createdAt: string): Notification => ({
      id,
      tenantId: ACME,
      recipientUserId,
      kind: 'thread-reply',
      payload: {
        rootPostId: `root-${id}`,
        postId: `post-${id}`,
        contextKind: 'lesson',
        contextId: 'lesson-notification-pagination',
        courseId: 'course-notification-pagination',
        eventId: null,
        domain: null,
        lessonName: 'Pagination',
        authorDisplay: 'Author',
        authorAvatarUrl: null,
        snippet: id,
      },
      sourceKey: null,
      readAt: null,
      createdAt,
    });
    await Promise.all([
      repository.insert(ACME, notification('notification-page-1', '1998-07-14T09:00:00.000Z')),
      repository.insert(ACME, notification('notification-page-2', '1998-07-14T10:00:00.000Z')),
      repository.insert(ACME, notification('notification-page-3', '1998-07-14T11:00:00.000Z')),
      repository.insert(ACME, notification('notification-page-4', '1998-07-14T11:00:00.000Z')),
      repository.insert(ACME, notification('notification-page-5', '1998-07-14T12:00:00.000Z')),
    ]);

    const first = await repository.listForRecipient(ACME, { recipientUserId, limit: 2 });
    if (first.nextCursor === null) throw new Error('Expected a second notification page');
    const second = await repository.listForRecipient(ACME, {
      recipientUserId,
      cursor: first.nextCursor,
      limit: 2,
    });
    if (second.nextCursor === null) throw new Error('Expected a third notification page');
    const third = await repository.listForRecipient(ACME, {
      recipientUserId,
      cursor: second.nextCursor,
      limit: 2,
    });
    const ids = [...first.notifications, ...second.notifications, ...third.notifications]
      .map((item) => item.id);

    expect(ids).toEqual([
      'notification-page-5',
      'notification-page-4',
      'notification-page-3',
      'notification-page-2',
      'notification-page-1',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(third.nextCursor).toBeNull();
  });

  it('hides every dm-context notification when direct messages are excluded', async () => {
    const repository = createNotificationRepository(db);
    const recipientUserId = 'user-acme-dm-filter';
    const row = (
      id: string,
      kind: Notification['kind'],
      contextKind: 'space' | 'dm',
    ): Notification => ({
      id,
      tenantId: ACME,
      recipientUserId,
      kind,
      payload: {
        rootPostId: `root-${id}`,
        postId: `post-${id}`,
        contextKind,
        contextId: `context-${id}`,
        courseId: null,
        eventId: null,
        domain: null,
        lessonName: 'DM filter',
        authorDisplay: 'Author',
        authorAvatarUrl: null,
        snippet: id,
      },
      sourceKey: null,
      readAt: null,
      createdAt: NOW,
    });
    await repository.insertMany(ACME, [
      row('dm-message-hidden', 'dm-message', 'dm'),
      row('dm-report-hidden', 'dm-report', 'dm'),
      row('space-post-visible', 'space-post', 'space'),
    ]);

    const page = await repository.listForRecipient(ACME, {
      recipientUserId,
      limit: 50,
      excludeDms: true,
    });

    expect(page.notifications.map((item) => item.id)).toEqual(['space-post-visible']);
    expect(await repository.unreadCount(ACME, recipientUserId, { excludeDms: true })).toBe(1);
    expect(await repository.unreadCount(ACME, recipientUserId)).toBe(3);
  });

  it('bulk insert skips rows already carrying the same fan-out source key', async () => {
    const repository = createNotificationRepository(db);
    const row = (id: string, recipientUserId: string, sourceKey: string | null): Notification => ({
      id,
      tenantId: ACME,
      recipientUserId,
      kind: 'space-post',
      payload: {
        rootPostId: 'root-bulk',
        postId: 'post-bulk',
        contextKind: 'space',
        contextId: 'space-bulk',
        courseId: null,
        eventId: null,
        domain: null,
        lessonName: 'Bulk',
        authorDisplay: 'Author',
        authorAvatarUrl: null,
        snippet: id,
      },
      sourceKey,
      readAt: null,
      createdAt: NOW,
    });

    const first = await repository.insertMany(ACME, [
      row('bulk-1', 'user-acme-member', 'space-post:post-bulk'),
      row('bulk-2', 'user-acme-owner', 'space-post:post-bulk'),
    ]);
    const retry = await repository.insertMany(ACME, [
      row('bulk-1-retry', 'user-acme-member', 'space-post:post-bulk'),
      row('bulk-2-retry', 'user-acme-owner', 'space-post:post-bulk'),
      row('bulk-3', 'user-acme-member', 'space-post:post-bulk-other'),
    ]);
    const unkeyed = await repository.insertMany(ACME, [
      row('bulk-null-1', 'user-acme-member', null),
      row('bulk-null-2', 'user-acme-member', null),
    ]);

    expect(first.map((item) => item.id)).toEqual(['bulk-1', 'bulk-2']);
    expect(retry.map((item) => item.id)).toEqual(['bulk-3']);
    expect(unkeyed).toHaveLength(2);
    expect(await repository.insertMany(ACME, [])).toEqual([]);
  });

  it('scopes the fan-out source key per tenant', async () => {
    const repository = createNotificationRepository(db);
    const row = (id: string, tenantId: string, recipientUserId: string): Notification => ({
      id,
      tenantId,
      recipientUserId,
      kind: 'space-post',
      payload: {
        rootPostId: 'root-scoped',
        postId: 'post-scoped',
        contextKind: 'space',
        contextId: 'space-scoped',
        courseId: null,
        eventId: null,
        domain: null,
        lessonName: 'Scoped',
        authorDisplay: 'Author',
        authorAvatarUrl: null,
        snippet: id,
      },
      sourceKey: 'space-post:post-scoped',
      readAt: null,
      createdAt: NOW,
    });

    await repository.insertMany(ACME, [row('scoped-acme', ACME, 'user-acme-member')]);
    const other = await repository.insertMany(GLOBEX, [row('scoped-globex', GLOBEX, 'user-globex-member')]);

    expect(other.map((item) => item.id)).toEqual(['scoped-globex']);
  });
});

describe('notification fan-out job repository', () => {
  const job = (id: string, sourceKey: string, nextAttemptAt: string) => ({
    id,
    tenantId: ACME,
    kind: 'space-post' as const,
    sourceKey,
    payload: {
      postId: 'post-fanout',
      eventId: null,
      tenantName: 'Acme',
      tenantSlug: 'acme',
      authorDisplay: null,
    },
    status: 'pending' as const,
    attempts: 0,
    cursorUserId: null,
    nextAttemptAt,
    createdAt: NOW,
    updatedAt: NOW,
  });

  it('enqueues once per source key, leases due jobs and stops claiming completed ones', async () => {
    const repository = createNotificationFanoutJobRepository(db);
    await insertFanoutJob(db, ACME, job('fanout-1', 'space-post:fanout-1', NOW));
    await insertFanoutJob(db, ACME, job('fanout-duplicate', 'space-post:fanout-1', NOW));

    const claimed = await repository.claimDue({
      now: NOW,
      limit: 10,
      leaseUntil: '1998-07-14T10:05:00.000Z',
    });
    const secondPass = await repository.claimDue({
      now: NOW,
      limit: 10,
      leaseUntil: '1998-07-14T10:05:00.000Z',
    });

    expect(claimed.map((item) => item.id)).toEqual(['fanout-1']);
    expect(claimed[0]?.attempts).toBe(1);
    expect(secondPass).toEqual([]);

    const afterLease = await repository.claimDue({
      now: '1998-07-14T10:06:00.000Z',
      limit: 10,
      leaseUntil: '1998-07-14T10:11:00.000Z',
    });
    expect(afterLease.map((item) => item.id)).toEqual(['fanout-1']);

    await repository.save(ACME, {
      id: 'fanout-1',
      status: 'completed',
      attempts: 0,
      cursorUserId: 'user-acme-member',
      nextAttemptAt: '1998-07-14T10:06:00.000Z',
      updatedAt: '1998-07-14T10:06:00.000Z',
    });

    expect(
      await repository.claimDue({
        now: '1998-07-14T11:00:00.000Z',
        limit: 10,
        leaseUntil: '1998-07-14T11:05:00.000Z',
      }),
    ).toEqual([]);
  });
});

describe('direct message repositories', () => {
  const conversation = (id: string, over: Partial<DmConversation> = {}): DmConversation => ({
    id,
    tenantId: ACME,
    participantLowUserId: 'user-acme-member',
    participantHighUserId: 'user-acme-owner',
    createdByUserId: 'user-acme-member',
    createdAt: NOW,
    lastMessageId: null,
    lastMessageAt: NOW,
    lastMessageSnippet: '',
    lastMessageSenderUserId: 'user-acme-member',
    ...over,
  });

  const message = (id: string, over: Partial<DmMessage> = {}): DmMessage => ({
    id,
    tenantId: ACME,
    conversationId: 'dm-conversation-1',
    senderUserId: 'user-acme-member',
    body: `Body ${id}`,
    bodyFormat: 'plain',
    createdAt: NOW,
    ...over,
  });

  it('keeps one row per canonical pair and finds it from either side', async () => {
    const repository = createDmConversationRepository(db);
    await repository.insert(ACME, conversation('dm-conversation-1'));

    const found = await repository.findByParticipants(ACME, {
      low: 'user-acme-member',
      high: 'user-acme-owner',
    });
    const crossTenant = await repository.findById(GLOBEX, 'dm-conversation-1');

    expect(found?.id).toBe('dm-conversation-1');
    expect(crossTenant).toBeNull();
    await expect(
      repository.insert(ACME, conversation('dm-conversation-duplicate')),
    ).rejects.toThrow();
  });

  it('orders conversations by the last message and paginates by cursor', async () => {
    const repository = createDmConversationRepository(db);
    const messages = createDmMessageRepository(db);
    await repository.insert(
      ACME,
      conversation('dm-conversation-2', {
        participantHighUserId: 'user-acme-second',
        lastMessageAt: '1998-07-14T09:00:00.000Z',
      }),
    );
    await messages.insert(ACME, message('dm-message-1', { createdAt: '1998-07-14T09:30:00.000Z' }));
    await repository.applyLastMessage(ACME, {
      conversationId: 'dm-conversation-1',
      lastMessageId: 'dm-message-1',
      lastMessageAt: '1998-07-14T09:30:00.000Z',
      lastMessageSnippet: 'Body dm-message-1',
      lastMessageSenderUserId: 'user-acme-member',
    });

    const first = await repository.listForParticipant(ACME, {
      userId: 'user-acme-member',
      limit: 1,
    });
    if (first.nextCursor === null) throw new Error('Expected a second conversation page');
    const second = await repository.listForParticipant(ACME, {
      userId: 'user-acme-member',
      cursor: first.nextCursor,
      limit: 1,
    });

    expect(first.conversations.map((row) => row.id)).toEqual(['dm-conversation-1']);
    expect(second.conversations.map((row) => row.id)).toEqual(['dm-conversation-2']);
    expect(second.nextCursor).toBeNull();
  });

  it('counts unread conversations against the viewer read cursor', async () => {
    const repository = createDmConversationRepository(db);
    const states = createDmConversationStateRepository(db);

    const senderBefore = await repository.countUnreadForParticipant(ACME, 'user-acme-member');
    const recipientBefore = await repository.countUnreadForParticipant(ACME, 'user-acme-owner');
    await states.markRead(ACME, {
      conversationId: 'dm-conversation-1',
      userId: 'user-acme-owner',
      lastReadAt: '1998-07-14T10:00:00.000Z',
    });
    const recipientAfter = await repository.countUnreadForParticipant(ACME, 'user-acme-owner');

    expect(senderBefore).toBe(0);
    expect(recipientBefore).toBe(1);
    expect(recipientAfter).toBe(0);
  });

  it('counts a sender rate-limit window and paginates messages newest first', async () => {
    const repository = createDmMessageRepository(db);
    await repository.insert(ACME, message('dm-message-2', { createdAt: '1998-07-14T10:30:00.000Z' }));

    const page = await repository.listForConversation(ACME, {
      conversationId: 'dm-conversation-1',
      limit: 10,
    });
    const windowed = await repository.countRecentBySender(
      ACME,
      'user-acme-member',
      '1998-07-14T10:00:00.000Z',
    );

    expect(page.messages.map((row) => row.id)).toEqual(['dm-message-2', 'dm-message-1']);
    expect(windowed).toBe(1);
  });

  it('collapses direct-message notifications per conversation until they are read', async () => {
    const repository = createNotificationRepository(db);
    const dmNotification: Notification = {
      id: 'notification-dm-1',
      tenantId: ACME,
      recipientUserId: 'user-acme-owner',
      kind: 'dm-message',
      payload: {
        rootPostId: 'dm-message-1',
        postId: 'dm-message-1',
        contextKind: 'dm',
        contextId: 'dm-conversation-1',
        courseId: null,
        eventId: null,
        domain: null,
        lessonName: 'Acme Member',
        authorDisplay: 'Acme Member',
        authorAvatarUrl: null,
        snippet: 'Body dm-message-1',
      },
      sourceKey: null,
      readAt: null,
      createdAt: NOW,
    };
    await repository.insert(ACME, dmNotification);

    const pending = await repository.hasUnreadDmNotification(
      ACME,
      'user-acme-owner',
      'dm-conversation-1',
    );
    const otherConversation = await repository.hasUnreadDmNotification(
      ACME,
      'user-acme-owner',
      'dm-conversation-2',
    );
    const marked = await repository.markDmConversationRead(ACME, {
      recipientUserId: 'user-acme-owner',
      conversationId: 'dm-conversation-1',
      readAt: '1998-07-14T11:00:00.000Z',
    });
    const afterRead = await repository.hasUnreadDmNotification(
      ACME,
      'user-acme-owner',
      'dm-conversation-1',
    );

    expect(pending).toBe(true);
    expect(otherConversation).toBe(false);
    expect(marked).toBe(1);
    expect(afterRead).toBe(false);
  });

  it('stores the direct-message opt-out on the member row', async () => {
    const repository = createMemberRepository(db);

    const optedOut = await repository.updateDmOptOut(ACME, 'mem-acme', NOW);
    const clearedForOtherTenant = await repository.updateDmOptOut(GLOBEX, 'mem-acme', NOW);
    const cleared = await repository.updateDmOptOut(ACME, 'mem-acme', null);

    expect(optedOut?.dmOptOutAt).toBe(NOW);
    expect(clearedForOtherTenant).toBeNull();
    expect(cleared?.dmOptOutAt).toBeNull();
  });

  it('keeps member blocks idempotent, directional and tenant-scoped', async () => {
    const repository = createMemberBlockRepository(db);
    const block = (over: Partial<MemberBlock> = {}): MemberBlock => ({
      tenantId: ACME,
      blockerUserId: 'user-acme-member',
      blockedUserId: 'user-acme-owner',
      createdAt: NOW,
      ...over,
    });

    const first = await repository.block(ACME, block());
    const repeated = await repository.block(ACME, block());
    const otherTenant = await repository.block(GLOBEX, block({ tenantId: GLOBEX }));
    const blockerView = await repository.findDirections(ACME, {
      viewerUserId: 'user-acme-member',
      otherUserIds: ['user-acme-owner', 'user-acme-second'],
    });
    const blockedView = await repository.findDirections(ACME, {
      viewerUserId: 'user-acme-owner',
      otherUserIds: ['user-acme-member'],
    });
    const otherTenantView = await repository.findDirections(GLOBEX, {
      viewerUserId: 'user-acme-member',
      otherUserIds: ['user-acme-owner'],
    });

    expect([first, repeated, otherTenant]).toEqual([true, false, true]);
    expect(blockerView.get('user-acme-owner')).toEqual({ blockedByViewer: true, blocksViewer: false });
    expect(blockerView.get('user-acme-second')).toEqual(NO_DM_BLOCKS);
    expect(blockedView.get('user-acme-member')).toEqual({ blockedByViewer: false, blocksViewer: true });
    expect(otherTenantView.get('user-acme-owner')).toEqual({
      blockedByViewer: true,
      blocksViewer: false,
    });

    const removed = await repository.unblock(ACME, {
      blockerUserId: 'user-acme-member',
      blockedUserId: 'user-acme-owner',
    });
    const removedAgain = await repository.unblock(ACME, {
      blockerUserId: 'user-acme-member',
      blockedUserId: 'user-acme-owner',
    });
    const afterUnblock = await repository.findDirections(ACME, {
      viewerUserId: 'user-acme-member',
      otherUserIds: ['user-acme-owner'],
    });

    expect([removed, removedAgain]).toEqual([true, false]);
    expect(afterUnblock.get('user-acme-owner')).toEqual(NO_DM_BLOCKS);
    expect(await repository.unblock(GLOBEX, {
      blockerUserId: 'user-acme-member',
      blockedUserId: 'user-acme-owner',
    })).toBe(true);
  });

  it('allows one open report per reporter and conversation, then resolves it once', async () => {
    const repository = createDmReportRepository(db);
    const dmReport = (id: string, over: Partial<DmReport> = {}): DmReport => ({
      id,
      tenantId: ACME,
      conversationId: 'dm-conversation-1',
      reporterUserId: 'user-acme-member',
      reporterDisplay: 'Acme Member',
      reportedUserId: 'user-acme-owner',
      reportedDisplay: 'Acme Owner',
      reason: 'harassment',
      snapshot: [
        {
          id: 'dm-message-1',
          senderDisplay: 'Acme Member',
          senderIsReporter: true,
          body: 'Body dm-message-1',
          createdAt: NOW,
        },
      ],
      status: 'open',
      createdAt: NOW,
      resolvedAt: null,
      resolvedByUserId: null,
      ...over,
    });

    const opened = await repository.open(ACME, dmReport('dm-report-1'));
    const duplicate = await repository.open(ACME, dmReport('dm-report-duplicate'));
    const otherReporter = await repository.open(
      ACME,
      dmReport('dm-report-2', {
        reporterUserId: 'user-acme-owner',
        reportedUserId: 'user-acme-member',
        createdAt: '1998-07-14T10:05:00.000Z',
      }),
    );
    const otherTenant = await repository.countOpen(GLOBEX);

    expect(opened?.snapshot).toHaveLength(1);
    expect(duplicate).toBeNull();
    expect(otherReporter?.id).toBe('dm-report-2');
    expect(await repository.countOpen(ACME)).toBe(2);
    expect(otherTenant).toBe(0);

    const firstPage = await repository.listByStatus(ACME, { status: 'open', limit: 1 });
    if (firstPage.nextCursor === null) throw new Error('Expected a second report page');
    const secondPage = await repository.listByStatus(ACME, {
      status: 'open',
      cursor: firstPage.nextCursor,
      limit: 1,
    });

    expect(firstPage.reports.map((row) => row.id)).toEqual(['dm-report-2']);
    expect(secondPage.reports.map((row) => row.id)).toEqual(['dm-report-1']);
    expect(secondPage.nextCursor).toBeNull();

    const resolveInput = {
      id: 'dm-report-1',
      resolvedAt: '1998-07-14T12:00:00.000Z',
      resolvedByUserId: 'user-acme-owner',
    };
    const resolved = await repository.resolve(ACME, resolveInput);
    const resolvedTwice = await repository.resolve(ACME, resolveInput);
    const crossTenant = await repository.resolve(GLOBEX, {
      ...resolveInput,
      id: 'dm-report-2',
    });
    const reopened = await repository.open(ACME, dmReport('dm-report-3'));

    expect(resolved).toMatchObject({ status: 'resolved', resolvedAt: '1998-07-14T12:00:00.000Z' });
    expect(resolvedTwice).toBeNull();
    expect(crossTenant).toBeNull();
    expect(reopened?.id).toBe('dm-report-3');
    expect(
      (await repository.listByStatus(ACME, { status: 'resolved', limit: 10 })).reports.map(
        (row) => row.id,
      ),
    ).toEqual(['dm-report-1']);
  });
});

describe('health port', () => {
  it('pings the database successfully', async () => {
    expect(await createHealthPort(db).pingDatabase()).toBe(true);
  });

  it('reports the fully migrated schema as current', async () => {
    const status = await createHealthPort(db).schemaStatus();

    expect(status.schemaCurrent).toBe(true);
    expect(status.appliedMigrations).toBe(status.expectedMigrations);
  });

  it('counts applied migrations against the journal the code ships', async () => {
    const counts = await createHealthPort(db).migrationCounts();

    expect(counts).toEqual({ expected: counts.expected, applied: counts.expected, current: true });
    expect(counts.expected).toBeGreaterThan(0);
  });
});

describe('member erasure repository', () => {
  const ERASURE = 'tenant-erasure';
  const OTHER = 'tenant-erasure-other';
  const REMOVAL_AT = '1998-07-20T12:00:00.000Z';
  const ERASURE_AVATAR_URL = '/api/public/assets/avatar/00000000-0000-4000-8000-000000000042.webp';

  const pseudonymizationInput = (memberId: string) => ({
    memberId,
    deletedAt: REMOVAL_AT,
    tombstoneEmail: memberTombstone(memberId).email,
    severedUserId: memberTombstone(memberId).userId,
    postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  });

  beforeAll(async () => {
    await db.insert(user).values([
      { id: 'user-erasure-owner', name: 'Erasure Owner', email: 'owner-erasure@together.dev' },
      { id: 'user-erasure-buyer', name: 'Jane Buyer', email: 'jane.buyer@together.dev' },
      { id: 'user-erasure-shared', name: 'Anna Shared', email: 'anna.shared@together.dev' },
      { id: 'user-erasure-dollar', name: 'Dollar Test', email: 'dollar@together.dev' },
    ]);

    const tenants = createTenantRepository(db);
    await tenants.createTenantWithOwnerGrant({
      tenant: { id: ERASURE, slug: 'erasure', name: 'Erasure', createdAt: NOW },
      ownerGrant: { id: 'admin-erasure', userId: 'user-erasure-owner', staffRole: 'owner' },
    });
    await tenants.createTenantWithOwnerGrant({
      tenant: { id: OTHER, slug: 'erasure-other', name: 'Erasure Other', createdAt: NOW },
      ownerGrant: { id: 'admin-erasure-other', userId: 'user-erasure-owner', staffRole: 'owner' },
    });

    const membersRepo = createMemberRepository(db);
    await membersRepo.create(ERASURE, member({
      id: 'mem-erasure',
      tenantId: ERASURE,
      userId: 'user-erasure-buyer',
      email: 'jane.buyer@together.dev',
      displayName: 'Jane Buyer',
      tags: ['vip'],
      marketingConsents: { newsletter: true },
      externalCustomerIds: { stripe: 'cus_jane' },
    }));
    await db
      .update(members)
      .set({ legacyId: 'legacy-mem-erasure', avatarUrl: ERASURE_AVATAR_URL })
      .where(eq(members.id, 'mem-erasure'));
    await membersRepo.create(ERASURE, member({ id: 'mem-erasure-shared', tenantId: ERASURE, userId: 'user-erasure-shared', email: 'anna.shared@together.dev' }));
    await membersRepo.create(OTHER, member({ id: 'mem-other-shared', tenantId: OTHER, userId: 'user-erasure-shared', email: 'anna.shared@together.dev' }));
    await membersRepo.create(
      ERASURE,
      member({
        id: 'mem-erasure-dollar',
        tenantId: ERASURE,
        userId: 'user-erasure-dollar',
        email: 'dollar@together.dev',
      }),
    );

    const products = createProductRepository(db);
    await products.create(ERASURE, product({ id: 'prod-erasure', tenantId: ERASURE, title: 'Course' }));
    const prices = createProductPriceRepository(db);
    await prices.create(ERASURE, price({ id: 'price-erasure', tenantId: ERASURE, productId: 'prod-erasure' }));

    const orderRepo = createOrderRepository(db);
    await orderRepo.create(ERASURE, order({ id: 'order-erasure-1', tenantId: ERASURE, memberId: 'mem-erasure', productId: 'prod-erasure', amountCents: 10000, createdAt: NOW }));
    await orderRepo.create(ERASURE, order({ id: 'order-erasure-2', tenantId: ERASURE, memberId: 'mem-erasure', productId: 'prod-erasure', amountCents: 10000, createdAt: NOW }));
    await createInvoiceRepository(db).create(
      ERASURE,
      {
        id: 'invoice-erasure',
        tenantId: ERASURE,
        orderId: 'order-erasure-1',
        status: 'issued',
        provider: 'ifirma',
        providerInvoiceId: 'provider-erasure',
        invoiceNumber: 'FV/ERASURE/1',
        pdfUrl: 'https://example.com/invoice-erasure.pdf',
        error: null,
        issuedAt: NOW,
        createdAt: NOW,
      },
      {
        id: 'invoice-event-erasure',
        tenantId: ERASURE,
        invoiceId: 'invoice-erasure',
        orderId: 'order-erasure-1',
        type: 'issued',
        error: null,
        meta: {},
        occurredAt: NOW,
      },
    );
    await db.insert(coupons).values({
      id: 'coupon-erasure',
      tenantId: ERASURE,
      code: 'ERASURE20',
      kind: 'percent',
      value: 20,
      scope: { kind: 'all' },
      appliesTo: 'both',
      recurringDuration: 'first_invoice',
      startsAt: null,
      endsAt: null,
      maxRedemptions: null,
      maxRedemptionsPerMember: null,
      status: 'active',
      partnerLabel: null,
      stripeCouponId: null,
      stripePromotionCodeId: null,
      createdAt: NOW,
    });
    await db
      .update(orders)
      .set({ couponId: 'coupon-erasure', discountCents: 2500 })
      .where(eq(orders.id, 'order-erasure-1'));
    await db.insert(couponRedemptions).values({
      id: 'redemption-erasure',
      tenantId: ERASURE,
      couponId: 'coupon-erasure',
      orderId: 'order-erasure-1',
      memberId: 'mem-erasure',
      email: 'jane.buyer@together.dev',
      discountCents: 2500,
      createdAt: NOW,
    });
    await db.insert(couponCheckoutSessions).values({
      id: 'coupon-session-erasure',
      tenantId: ERASURE,
      couponId: 'coupon-erasure',
      providerSessionId: 'cs-erasure',
      memberEmail: 'jane.buyer@together.dev',
      productId: 'prod-erasure',
      priceId: null,
      originalCents: 12500,
      discountCents: 2500,
      finalCents: 10000,
      currency: 'PLN',
      startedAt: NOW,
    });

    const grants = createProductGrantRepository(db);
    await grants.createGrant(ERASURE, grant({ id: 'grant-erasure', tenantId: ERASURE, memberId: 'mem-erasure', productId: 'prod-erasure', expiresAt: null, legacyId: 'legacy-grant-erasure' }));

    const subs = createMemberSubscriptionRepository(db);
    await subs.create(ERASURE, subscription({ id: 'sub-erasure', tenantId: ERASURE, memberId: 'mem-erasure', productId: 'prod-erasure', priceId: 'price-erasure', providerSubscriptionId: 'psub-erasure' }));

    await db.insert(posts).values({
      id: 'post-erasure',
      tenantId: ERASURE,
      contextKind: 'space',
      contextId: 'space-erasure',
      parentPostId: null,
      rootPostId: 'post-erasure',
      authorUserId: 'user-erasure-buyer',
      authorDisplay: 'Jane Buyer',
      authorIsStaff: false,
      body: 'Great course!',
      createdAt: NOW,
    });
    await db.insert(postReports).values({
      id: 'report-erasure',
      tenantId: ERASURE,
      postId: 'post-erasure',
      reporterUserId: 'user-erasure-buyer',
      reporterDisplay: 'Jane Buyer',
      source: 'member',
      reason: 'spam',
      note: null,
      signals: null,
      status: 'open',
      createdAt: NOW,
      resolvedAt: null,
      resolvedByUserId: null,
    });
    await createDmConversationRepository(db).insert(ERASURE, {
      id: 'dm-conversation-erasure',
      tenantId: ERASURE,
      participantLowUserId: 'user-erasure-buyer',
      participantHighUserId: 'user-erasure-shared',
      createdByUserId: 'user-erasure-buyer',
      createdAt: NOW,
      lastMessageId: null,
      lastMessageAt: NOW,
      lastMessageSnippet: '',
      lastMessageSenderUserId: 'user-erasure-buyer',
    });
    const erasureSnapshot = [
      { id: 'dm-erasure-1', senderDisplay: 'Jane Buyer', senderIsReporter: true, body: 'First', createdAt: NOW },
      { id: 'dm-erasure-2', senderDisplay: 'Anna Shared', senderIsReporter: false, body: 'Second', createdAt: NOW },
    ];
    await db.insert(dmReports).values([
      {
        id: 'dm-report-erasure-by',
        tenantId: ERASURE,
        conversationId: 'dm-conversation-erasure',
        reporterUserId: 'user-erasure-buyer',
        reporterDisplay: 'Jane Buyer',
        reportedUserId: 'user-erasure-shared',
        reportedDisplay: 'Anna Shared',
        reason: 'harassment',
        snapshot: erasureSnapshot,
        status: 'open',
        createdAt: NOW,
        resolvedAt: null,
        resolvedByUserId: null,
      },
      {
        id: 'dm-report-erasure-about',
        tenantId: ERASURE,
        conversationId: 'dm-conversation-erasure',
        reporterUserId: 'user-erasure-shared',
        reporterDisplay: 'Anna Shared',
        reportedUserId: 'user-erasure-buyer',
        reportedDisplay: 'Jane Buyer',
        reason: 'spam',
        snapshot: erasureSnapshot.map((entry) => ({ ...entry, senderIsReporter: !entry.senderIsReporter })),
        status: 'open',
        createdAt: NOW,
        resolvedAt: null,
        resolvedByUserId: null,
      },
    ]);
    await db.insert(memberBlocks).values([
      { tenantId: ERASURE, blockerUserId: 'user-erasure-buyer', blockedUserId: 'user-erasure-shared', createdAt: NOW },
      { tenantId: ERASURE, blockerUserId: 'user-erasure-shared', blockedUserId: 'user-erasure-buyer', createdAt: NOW },
      { tenantId: ERASURE, blockerUserId: 'user-erasure-owner', blockedUserId: 'user-erasure-dollar', createdAt: NOW },
    ]);
    await createCourseRepository(db).create(ERASURE, {
      id: 'course-erasure',
      tenantId: ERASURE,
      name: 'Erasure Course',
      description: '',
      imageUrl: null,
      moduleOrder: [],
      publiclyVisible: false,
      legacyId: null,
      createdAt: NOW,
    });
    await db.insert(memberCourseProgress).values({
      id: 'progress-erasure',
      tenantId: ERASURE,
      memberId: 'mem-erasure',
      courseId: 'course-erasure',
      lastViewedLessonId: null,
      completedLessonIds: ['l1', 'l2'],
      updatedAt: NOW,
    });
    await db.insert(consents).values({
      id: 'consent-erasure',
      tenantId: ERASURE,
      userId: 'user-erasure-buyer',
      email: 'jane.buyer@together.dev',
      source: 'register',
      termsUrl: 'https://erasure.example/terms',
      privacyUrl: null,
      acceptedAt: NOW,
    });
    await db.insert(emailEvents).values([
      {
        id: 'event-erasure-delivered',
        tenantId: ERASURE,
        mailKind: 'marketing',
        refId: 'send-erasure',
        type: 'delivered',
        occurredAt: NOW,
        meta: {
          rawProviderPayload: {
            mail: { destination: ['jane.buyer@together.dev'] },
            delivery: { recipients: ['JANE.BUYER@TOGETHER.DEV'] },
            recipientByAddress: { 'jane.buyer@together.dev': true },
          },
        },
        createdAt: NOW,
      },
      {
        id: 'event-erasure-bounced',
        tenantId: ERASURE,
        mailKind: 'transactional',
        refId: 'outbox-erasure',
        type: 'bounced',
        occurredAt: NOW,
        meta: { recipient: 'mailto:jane.buyer@together.dev', classification: 'hard' },
        createdAt: NOW,
      },
      {
        id: 'event-other-delivered',
        tenantId: OTHER,
        mailKind: 'marketing',
        refId: 'send-other',
        type: 'delivered',
        occurredAt: NOW,
        meta: { recipient: 'jane.buyer@together.dev' },
        createdAt: NOW,
      },
      {
        id: 'event-erasure-dollar',
        tenantId: ERASURE,
        mailKind: 'transactional',
        refId: 'outbox-erasure-dollar',
        type: 'delivered',
        occurredAt: NOW,
        meta: { recipient: 'dollar@together.dev' },
        createdAt: NOW,
      },
    ]);
  });

  it('stores checkout consent evidence locally with tenant-scoped lookup', async () => {
    const repo = createCheckoutConsentCaptureRepository(db);
    const capture = {
      termsAccepted: true,
      selectedDefinitionIds: ['newsletter'],
      attachedDefinitionIds: ['newsletter'],
      collectedAt: NOW,
      confirmationBaseUrl: 'https://erasure.example/marketing/confirm',
      ip: '203.0.113.44',
      userAgent: 'A'.repeat(1200),
    };
    await repo.create(ERASURE, {
      id: 'capture-erasure',
      capture,
      createdAt: NOW,
    });
    expect(await repo.findById(ERASURE, 'capture-erasure')).toEqual(capture);
    expect(await repo.findById(OTHER, 'capture-erasure')).toBeNull();
  });

  it('erases PII, revokes access, and deletes the orphaned auth user in one pass', async () => {
    const result = await createMemberErasureRepository(db, emailHmac).pseudonymize(ERASURE, pseudonymizationInput('mem-erasure'));
    expect(result).toEqual({
      alreadyDeleted: false,
      authUserErased: true,
      deletedTeamInvitations: 0,
      erasureRequestId: null,
      avatarUrl: ERASURE_AVATAR_URL,
    });

    const rows = await db.select().from(members).where(eq(members.id, 'mem-erasure'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      email: memberTombstone('mem-erasure').email,
      userId: memberTombstone('mem-erasure').userId,
      displayName: null,
      avatarUrl: null,
      tags: [],
      marketingConsents: {},
      externalCustomerIds: {},
      legacyId: null,
      deletedAt: REMOVAL_AT,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
    });

    const authRows = await db.select().from(user).where(eq(user.id, 'user-erasure-buyer'));
    expect(authRows).toEqual([]);

    const grants = createProductGrantRepository(db);
    expect(await grants.listActiveForMember(ERASURE, 'mem-erasure', '1998-07-21T00:00:00.000Z')).toEqual([]);
    expect(await grants.findGrant(ERASURE, 'mem-erasure', 'prod-erasure')).toMatchObject({ expiresAt: REMOVAL_AT, legacyId: null });

    const subs = createMemberSubscriptionRepository(db);
    expect(await subs.findById(ERASURE, 'sub-erasure')).toMatchObject({ status: 'canceled', cancelAtPeriodEnd: true });

    const postRows = await db.select().from(posts).where(eq(posts.id, 'post-erasure'));
    expect(postRows[0]).toMatchObject({ authorDisplay: DELETED_MEMBER_DISPLAY, body: 'Great course!', deletedAt: null });

    const reportRows = await db.select().from(postReports).where(eq(postReports.id, 'report-erasure'));
    expect(reportRows[0]).toMatchObject({
      reporterUserId: 'user-erasure-buyer',
      reporterDisplay: DELETED_MEMBER_DISPLAY,
    });

    const dmReportRows = await db
      .select()
      .from(dmReports)
      .where(eq(dmReports.tenantId, ERASURE))
      .orderBy(asc(dmReports.id));
    expect(dmReportRows[0]).toMatchObject({
      id: 'dm-report-erasure-about',
      reporterDisplay: 'Anna Shared',
      reportedDisplay: DELETED_MEMBER_DISPLAY,
    });
    expect(dmReportRows[0]?.snapshot).toEqual([
      { id: 'dm-erasure-1', senderDisplay: DELETED_MEMBER_DISPLAY, senderIsReporter: false, body: 'First', createdAt: NOW },
      { id: 'dm-erasure-2', senderDisplay: 'Anna Shared', senderIsReporter: true, body: 'Second', createdAt: NOW },
    ]);
    expect(dmReportRows[1]).toMatchObject({
      id: 'dm-report-erasure-by',
      reporterDisplay: DELETED_MEMBER_DISPLAY,
      reportedDisplay: 'Anna Shared',
    });
    expect(dmReportRows[1]?.snapshot.map((entry) => entry.senderDisplay)).toEqual([
      DELETED_MEMBER_DISPLAY,
      'Anna Shared',
    ]);

    expect(await db.select().from(memberBlocks).where(eq(memberBlocks.tenantId, ERASURE))).toEqual([
      { tenantId: ERASURE, blockerUserId: 'user-erasure-owner', blockedUserId: 'user-erasure-dollar', createdAt: NOW },
    ]);

    const consentRows = await db.select().from(consents).where(eq(consents.id, 'consent-erasure'));
    expect(consentRows[0]).toMatchObject({
      userId: 'user-erasure-buyer',
      email: 'jane.buyer@together.dev',
    });
    expect(new Date(consentRows[0]?.retentionStartedAt ?? '').toISOString()).toBe(REMOVAL_AT);

    const suppressionRows = await db.select().from(suppressions).where(eq(suppressions.sourceRef, 'mem-erasure'));
    expect(suppressionRows).toMatchObject([{
      tenantId: ERASURE,
      email: null,
      emailHmac: emailHmac.compute(ERASURE, 'jane.buyer@together.dev'),
      reason: 'erasure',
    }]);
    expect(
      await db
        .select()
        .from(erasedMemberImports)
        .where(eq(erasedMemberImports.memberId, 'mem-erasure')),
    ).toEqual([
      expect.objectContaining({
        tenantId: ERASURE,
        legacyId: 'legacy-mem-erasure',
        emailHmac: emailHmac.compute(ERASURE, 'jane.buyer@together.dev'),
        erasedAt: REMOVAL_AT,
      }),
    ]);

    const progressRows = await db
      .select()
      .from(memberCourseProgress)
      .where(eq(memberCourseProgress.memberId, 'mem-erasure'));
    expect(progressRows).toHaveLength(1);
    expect(progressRows[0]).toMatchObject({ completedLessonIds: ['l1', 'l2'] });

    expect(
      await db.select().from(invoices).where(eq(invoices.id, 'invoice-erasure')),
    ).toMatchObject([{ invoiceNumber: 'FV/ERASURE/1', orderId: 'order-erasure-1' }]);

    const eventRows = await db.select().from(emailEvents).where(eq(emailEvents.tenantId, ERASURE));
    expect(eventRows.map((event) => event.type).sort()).toEqual([
      'bounced',
      'delivered',
      'delivered',
    ]);
    expect(eventRows.every((event) =>
      !JSON.stringify(event.meta).toLowerCase().includes('jane.buyer@together.dev'),
    )).toBe(true);
    expect(
      await db
        .select({ email: couponRedemptions.email })
        .from(couponRedemptions)
        .where(eq(couponRedemptions.id, 'redemption-erasure')),
    ).toEqual([{ email: memberTombstone('mem-erasure').email }]);
    expect(
      await db
        .select({ email: couponCheckoutSessions.memberEmail })
        .from(couponCheckoutSessions)
        .where(eq(couponCheckoutSessions.id, 'coupon-session-erasure')),
    ).toEqual([{ email: memberTombstone('mem-erasure').email }]);
    const otherTenantEvents = await db
      .select()
      .from(emailEvents)
      .where(eq(emailEvents.tenantId, OTHER));
    expect(JSON.stringify(otherTenantEvents[0]?.meta)).toContain('jane.buyer@together.dev');
  });

  it('treats tombstone dollar characters as literal JSON replacements', async () => {
    await createMemberErasureRepository(db, emailHmac).pseudonymize(ERASURE, {
      ...pseudonymizationInput('mem-erasure-dollar'),
      tombstoneEmail: 'deleted-$&@anonymized.invalid',
    });
    const rows = await db
      .select({ meta: emailEvents.meta })
      .from(emailEvents)
      .where(eq(emailEvents.id, 'event-erasure-dollar'));
    expect(rows[0]?.meta).toEqual({ recipient: 'deleted-$&@anonymized.invalid' });
  });

  it('keeps order rows, the sales list, and revenue unchanged after removal', async () => {
    const repo = createOrderRepository(db);
    const all = await repo.list(ERASURE, { page: 1, pageSize: 20 });
    expect(all.total).toBe(2);
    expect(all.orders.map((o) => o.status)).toEqual(['paid', 'paid']);
    expect(all.orders[0]).toMatchObject({ memberEmail: memberTombstone('mem-erasure').email, memberName: null });

    const revenue = await repo.revenueSince(ERASURE, PAST);
    expect(revenue).toEqual([{ currency: 'PLN', amountCents: 20000 }]);
  });

  it('keeps the pseudonymized row in the member list export source', async () => {
    const listed = await createMemberRepository(db).listWithProductIds(ERASURE, '1998-07-21T00:00:00.000Z');
    const removed = listed.find((row) => row.id === 'mem-erasure');
    expect(removed).toMatchObject({
      email: memberTombstone('mem-erasure').email,
      displayName: null,
      deletedAt: REMOVAL_AT,
      productIds: ['prod-erasure'],
      activeProductIds: [],
    });
  });

  it('lets the same e-mail join again as a fresh member instead of resurrecting the row', async () => {
    const membersRepo = createMemberRepository(db);
    expect(await membersRepo.findByEmail(ERASURE, 'jane.buyer@together.dev')).toBeNull();

    await db.insert(user).values({ id: 'user-erasure-buyer-2', name: 'Jane Buyer', email: 'jane.buyer@together.dev' });
    await membersRepo.create(ERASURE, member({ id: 'mem-erasure-fresh', tenantId: ERASURE, userId: 'user-erasure-buyer-2', email: 'jane.buyer@together.dev' }));

    const fresh = await membersRepo.findByEmail(ERASURE, 'jane.buyer@together.dev');
    expect(fresh).toMatchObject({ id: 'mem-erasure-fresh', deletedAt: null });
    expect(await membersRepo.findById(ERASURE, 'mem-erasure')).toMatchObject({ deletedAt: REMOVAL_AT });
  });

  it('reports an already pseudonymized member without touching it again', async () => {
    const result = await createMemberErasureRepository(db, emailHmac).pseudonymize(ERASURE, pseudonymizationInput('mem-erasure'));
    expect(result).toEqual({
      alreadyDeleted: true,
      authUserErased: false,
      deletedTeamInvitations: 0,
      erasureRequestId: null,
      avatarUrl: null,
    });
  });

  it('returns null for a member of another tenant', async () => {
    const result = await createMemberErasureRepository(db, emailHmac).pseudonymize(OTHER, pseudonymizationInput('mem-erasure'));
    expect(result).toBeNull();
  });

  it('keeps the auth user when other tenant memberships still reference it', async () => {
    const result = await createMemberErasureRepository(db, emailHmac).pseudonymize(ERASURE, pseudonymizationInput('mem-erasure-shared'));
    expect(result).toEqual({
      alreadyDeleted: false,
      authUserErased: false,
      deletedTeamInvitations: 0,
      erasureRequestId: null,
      avatarUrl: null,
    });

    const authRows = await db.select().from(user).where(eq(user.id, 'user-erasure-shared'));
    expect(authRows).toHaveLength(1);
    expect(await createMemberRepository(db).findById(OTHER, 'mem-other-shared')).toMatchObject({
      email: 'anna.shared@together.dev',
      deletedAt: null,
    });
  });

  it('writes request events atomically and completes an open request during erasure', async () => {
    await db.insert(user).values({
      id: 'user-erasure-request',
      name: 'Request Member',
      email: 'request.member@together.dev',
    });
    await createMemberRepository(db).create(
      ERASURE,
      member({
        id: 'mem-erasure-request',
        tenantId: ERASURE,
        userId: 'user-erasure-request',
        email: 'request.member@together.dev',
      }),
    );
    const repository = createMemberErasureRequestRepository(db);
    const request = {
      id: 'erasure-request-1',
      tenantId: ERASURE,
      memberId: 'mem-erasure-request',
      status: 'open' as const,
      reason: null,
      requestedAt: NOW,
      dueAt: '1998-08-13T10:00:00.000Z',
      resolvedAt: null,
      resolvedByUserId: null,
      resolutionNote: null,
    };
    const event = {
      id: 'erasure-event-1',
      tenantId: ERASURE,
      requestId: request.id,
      type: 'requested' as const,
      actorUserId: 'user-erasure-request',
      meta: null,
      occurredAt: NOW,
      createdAt: NOW,
    };
    expect(await repository.create(ERASURE, request, event)).toBe('created');
    expect(
      await repository.create(
        ERASURE,
        { ...request, id: 'erasure-request-2' },
        { ...event, id: 'erasure-event-2', requestId: 'erasure-request-2' },
      ),
    ).toBe('already-open');

    const erased = await createMemberErasureRepository(db, emailHmac).pseudonymize(
      ERASURE,
      pseudonymizationInput('mem-erasure-request'),
    );
    expect(erased).toMatchObject({ erasureRequestId: request.id });
    expect(await repository.findLatestForMember(ERASURE, request.memberId)).toMatchObject({
      id: request.id,
      status: 'completed',
    });
    const events = await db
      .select({ type: memberErasureRequestEvents.type })
      .from(memberErasureRequestEvents)
      .where(eq(memberErasureRequestEvents.requestId, request.id))
      .orderBy(asc(memberErasureRequestEvents.occurredAt));
    expect(events).toEqual([{ type: 'requested' }, { type: 'completed' }]);
  });

  it('blocks a hard member delete while order history exists', async () => {
    await expect(
      db.delete(members).where(and(eq(members.tenantId, ERASURE), eq(members.id, 'mem-erasure'))),
    ).rejects.toThrow();
  });
});

describe('createAccountIdentityReader', () => {
  it('reads the account identity by id and returns null for a missing account', async () => {
    await db.insert(user).values({
      id: 'user-identity-reader', name: 'Identity Reader', email: 'identity-reader@together.dev', emailVerified: true,
    });
    const reader = createAccountIdentityReader(db);

    await expect(reader.findById('user-identity-reader')).resolves.toEqual({
      userId: 'user-identity-reader',
      email: 'identity-reader@together.dev',
      name: 'Identity Reader',
      emailVerified: true,
    });
    await expect(reader.findById('user-globex-member')).resolves.toMatchObject({ emailVerified: false });
    await expect(reader.findById('user-missing')).resolves.toBeNull();
  });
});

describe('createAccountSecurityReader', () => {
  it('projects password and verified two-factor state from the auth tables', async () => {
    await db.insert(account).values({
      id: 'account-security-reader',
      accountId: 'owner-acme@together.dev',
      providerId: 'credential',
      userId: 'user-acme-owner',
      password: 'hashed-password',
      updatedAt: new Date(NOW),
    });
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, 'user-acme-owner'));
    await db.insert(twoFactor).values({
      id: 'two-factor-security-reader',
      secret: 'encrypted-secret',
      backupCodes: 'encrypted-codes',
      userId: 'user-acme-owner',
      verified: true,
    });

    const reader = createAccountSecurityReader(db);

    await expect(reader.read('user-acme-owner')).resolves.toEqual({
      hasPassword: true,
      twoFactorEnabled: true,
    });
    await expect(reader.read('user-acme-buyer')).resolves.toEqual({
      hasPassword: false,
      twoFactorEnabled: false,
    });
  });
});

it('isolates test commerce in the database and keeps test grants out of member access', async () => {
  const ordersRepo = createOrderRepository(db);
  const grantsRepo = createProductGrantRepository(db);
  const subscriptionsRepo = createMemberSubscriptionRepository(db);
  const productsRepo = createProductRepository(db);
  await productsRepo.create(ACME, product({ id: 'prod-acme-2', tenantId: ACME, title: 'Acme Course 2' }));
  const revenue = await ordersRepo.revenueSince(ACME, PAST);
  const count = await ordersRepo.countSince(ACME, PAST);
  const active = await subscriptionsRepo.countActive(ACME, NOW);
  const liveGrant = await grantsRepo.findGrant(ACME, 'mem-acme', 'prod-acme');
  const pending = order({ id: 'order-mode-test', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme',
    mode: 'test', status: 'pending', providerObjectIds: { checkoutSession: 'cs-mode-test' } });
  await ordersRepo.create(ACME, pending);
  expect(await ordersRepo.completeTestCheckout(GLOBEX, pending)).toBeNull();
  expect(await ordersRepo.completeTestCheckout(ACME, pending)).toMatchObject({ mode: 'test', status: 'paid' });
  expect(await ordersRepo.completeTestCheckout(ACME, pending)).toBeNull();
  await grantsRepo.createGrant(ACME, grant({ id: 'grant-mode-test', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme-2', mode: 'test' }));
  expect(await grantsRepo.findGrant(ACME, 'mem-acme', 'prod-acme')).toEqual(liveGrant);
  expect(await grantsRepo.findGrant(ACME, 'mem-acme', 'prod-acme-2', 'test')).toMatchObject({ id: 'grant-mode-test', mode: 'test' });
  expect((await grantsRepo.listActiveForMember(ACME, 'mem-acme', NOW)).some((row) => row.mode === 'test')).toBe(false);
  expect((await grantsRepo.listForMemberWithProductNames(ACME, 'mem-acme', NOW)).some((row) => row.mode === 'test')).toBe(true);
  const pricesRepo = createProductPriceRepository(db);
  await pricesRepo.create(ACME, price({ id: 'price-mode-test', tenantId: ACME, productId: 'prod-acme-2', kind: 'recurring', interval: 'month' }));
  await subscriptionsRepo.create(ACME, subscription({ id: 'sub-mode-test', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme-2',
    priceId: 'price-mode-test', providerSubscriptionId: 'stripe-sub-mode-test', mode: 'test' }));
  expect(await subscriptionsRepo.countActive(ACME, NOW)).toBe(active);
  expect(await ordersRepo.revenueSince(ACME, PAST)).toEqual(revenue);
  expect(await ordersRepo.countSince(ACME, PAST)).toBe(count);
  const testOrders = await ordersRepo.list(ACME, { mode: 'test', page: 1, pageSize: 100 });
  expect(testOrders.orders.map((row) => row.id)).toContain(pending.id);
  expect(testOrders.orders.every((row) => row.mode === 'test')).toBe(true);
  expect((await ordersRepo.list(ACME, { mode: 'live', page: 1, pageSize: 100 })).orders.some((row) => row.id === pending.id)).toBe(false);
});

it('skips a test grant for a member+product that already has a live grant, without erroring', async () => {
  const grantsRepo = createProductGrantRepository(db);
  await expect(grantsRepo.createGrant(ACME, grant({
    id: 'grant-mode-collision-test', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme', mode: 'test',
  }))).resolves.toBe(false);
  expect(await grantsRepo.findGrant(ACME, 'mem-acme', 'prod-acme', 'test')).toBeNull();
});

it('reclaims the row from a stray test grant when a live grant is created for the same member+product', async () => {
  const grantsRepo = createProductGrantRepository(db);
  const productsRepo = createProductRepository(db);
  await productsRepo.create(GLOBEX, product({ id: 'prod-globex-2', tenantId: GLOBEX, title: 'Globex Course 2' }));
  await grantsRepo.createGrant(GLOBEX, grant({
    id: 'grant-mode-collision-stray-test', tenantId: GLOBEX, memberId: 'mem-globex', productId: 'prod-globex-2', mode: 'test',
  }));
  expect(await grantsRepo.findGrant(GLOBEX, 'mem-globex', 'prod-globex-2', 'test')).toMatchObject({ id: 'grant-mode-collision-stray-test' });
  await expect(grantsRepo.createGrant(GLOBEX, grant({
    id: 'grant-mode-collision-live', tenantId: GLOBEX, memberId: 'mem-globex', productId: 'prod-globex-2', mode: 'live',
  }))).resolves.toBe(true);
  expect(await grantsRepo.findGrant(GLOBEX, 'mem-globex', 'prod-globex-2', 'test')).toBeNull();
  expect(await grantsRepo.findGrant(GLOBEX, 'mem-globex', 'prod-globex-2')).toMatchObject({ id: 'grant-mode-collision-live', mode: 'live' });
});

it('reclaiming a stray test grant does not delete another tenant grant that happens to share the same row id', async () => {
  const grantsRepo = createProductGrantRepository(db);
  const productsRepo = createProductRepository(db);
  await productsRepo.create(ACME, product({ id: 'prod-acme-shared-id', tenantId: ACME, title: 'Acme Shared Id' }));
  await productsRepo.create(GLOBEX, product({ id: 'prod-globex-shared-id', tenantId: GLOBEX, title: 'Globex Shared Id' }));
  await grantsRepo.createGrant(GLOBEX, grant({
    id: 'grant-shared-id', tenantId: GLOBEX, memberId: 'mem-globex', productId: 'prod-globex-shared-id', mode: 'live',
  }));
  await grantsRepo.createGrant(ACME, grant({
    id: 'grant-shared-id', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme-shared-id', mode: 'test',
  }));
  await expect(grantsRepo.createGrant(ACME, grant({
    id: 'grant-shared-id-live', tenantId: ACME, memberId: 'mem-acme', productId: 'prod-acme-shared-id', mode: 'live',
  }))).resolves.toBe(true);
  expect(await grantsRepo.findGrant(GLOBEX, 'mem-globex', 'prod-globex-shared-id')).toMatchObject({ id: 'grant-shared-id', mode: 'live' });
});

describe('Stripe webhook ownership reader', () => {
  const createdAt = '2026-10-14T10:00:00.000Z';

  beforeAll(async () => {
    for (const tenantId of ['local', 'foreign']) {
      await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt });
      await db.insert(members).values({
        id: 'member', tenantId, userId: `${tenantId}-user`, email: `${tenantId}@example.test`,
        externalCustomerIds: { stripe: `${tenantId}-customer`, other: `${tenantId}-other-customer` },
        createdAt,
      });
      await db.insert(products).values({
        id: 'product', tenantId, slug: 'product', title: 'Product', description: '',
        priceCents: 1000, currency: 'USD', createdAt,
      });
      await db.insert(productPrices).values({
        id: `${tenantId}-price`, tenantId, productId: 'product', kind: 'recurring',
        interval: 'month', amountCents: 1000, currency: 'USD', createdAt,
      });
      for (const provider of ['stripe', 'simulated'] as const) {
        await db.insert(memberSubscriptions).values({
          id: `${tenantId}-${provider}-subscription`, tenantId, memberId: 'member', productId: 'product',
          priceId: `${tenantId}-price`, provider, providerSubscriptionId: `${tenantId}-${provider}-subscription`,
          status: 'active', currentPeriodEnd: '2026-11-14T10:00:00.000Z', createdAt, updatedAt: createdAt,
        });
        await db.insert(orders).values({
          id: `${tenantId}-${provider}-order`, tenantId, memberId: 'member', productId: 'product',
          kind: 'recurring', status: 'paid', amountCents: 1000, currency: 'USD', provider,
          providerObjectIds: {
            customer: `${tenantId}-${provider}-order-customer`,
            subscription: `${tenantId}-${provider}-order-subscription`,
            invoice: `${tenantId}-${provider}-invoice`,
            checkoutSession: `${tenantId}-${provider}-checkout`,
            paymentIntent: `${tenantId}-${provider}-payment`,
            charge: `${tenantId}-${provider}-charge`,
          },
          createdAt,
        });
      }
    }
  });

  it('treats absent and unknown identifiers as unknown ownership', async () => {
    const reader = createStripeWebhookOwnershipReader(db);
    expect(await reader.hasForeignOwner('local', {})).toBe(false);
    expect(await reader.hasForeignOwner('local', {
      customer: 'unknown', subscription: 'unknown', invoice: 'unknown',
      checkoutSession: 'unknown', paymentIntent: 'unknown', charge: 'unknown',
    })).toBe(false);
  });

  it('distinguishes local and foreign customer ownership using only Stripe customer IDs', async () => {
    const reader = createStripeWebhookOwnershipReader(db);
    expect(await reader.hasForeignOwner('local', { customer: 'local-customer' })).toBe(false);
    expect(await reader.hasForeignOwner('local', { customer: 'foreign-customer' })).toBe(true);
    expect(await reader.hasForeignOwner('local', { customer: 'foreign-other-customer' })).toBe(false);
  });

  it('distinguishes local and foreign Stripe subscriptions and ignores other providers', async () => {
    const reader = createStripeWebhookOwnershipReader(db);
    expect(await reader.hasForeignOwner('local', { subscription: 'local-stripe-subscription' })).toBe(false);
    expect(await reader.hasForeignOwner('local', { subscription: 'foreign-stripe-subscription' })).toBe(true);
    expect(await reader.hasForeignOwner('local', { subscription: 'foreign-simulated-subscription' })).toBe(false);
  });

  it.each([
    ['customer', 'order-customer'],
    ['subscription', 'order-subscription'],
    ['invoice', 'invoice'],
    ['checkoutSession', 'checkout'],
    ['paymentIntent', 'payment'],
    ['charge', 'charge'],
  ] as const)('checks foreign order ownership by %s without leaking records', async (key, suffix) => {
    const reader = createStripeWebhookOwnershipReader(db);
    expect(await reader.hasForeignOwner('local', { [key]: `local-stripe-${suffix}` })).toBe(false);
    expect(await reader.hasForeignOwner('local', { [key]: `foreign-stripe-${suffix}` })).toBe(true);
    expect(await reader.hasForeignOwner('local', { [key]: `foreign-simulated-${suffix}` })).toBe(false);
  });

  it('treats a customer that only the customer owner table assigns to another workspace as foreign', async () => {
    await db.insert(providerCustomerOwners).values({ provider: 'stripe', customerId: 'owner-table-customer', tenantId: 'foreign', createdAt });
    const reader = createStripeWebhookOwnershipReader(db);
    expect(await reader.hasForeignOwner('local', { customer: 'owner-table-customer' })).toBe(true);
    expect(await reader.hasForeignOwner('local', { customer: 'local-customer', subscription: 'local-stripe-subscription' })).toBe(false);
    expect(await reader.hasForeignOwner('foreign', { customer: 'owner-table-customer' })).toBe(false);
  });

  it('rejects foreign ownership even when another identifier belongs to the local tenant', async () => {
    expect(await createStripeWebhookOwnershipReader(db).hasForeignOwner('local', {
      customer: 'local-customer', subscription: 'foreign-stripe-subscription',
    })).toBe(true);
  });
});
