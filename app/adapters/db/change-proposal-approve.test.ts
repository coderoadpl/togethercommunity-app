import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import {
  appError,
  capabilitiesForPrincipal,
  CHANGE_PROPOSAL_COURSE_REACH_LIMITS,
  CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE,
  changeProposalExpiresAt,
  changeProposalReference,
  changeProposalsBusy,
  err,
  ok,
  type ChangeProposalOperation,
  type Identity,
  type RegisteredChangeProposalOperation,
  type ShopManagementKey,
  type ShopManagementKeyEvent,
} from '#core/domain/index.js';
import {
  approveChangeProposal,
  approveChangeProposalGroup,
  attachModuleToCourse,
  createChangeProposalGroup,
  detachModuleFromCourse,
  getAccessibleLesson,
  getChangeProposal,
  getChangeProposalGroup,
  getChangeProposalSummary,
  getCourseStructureWithAccess,
  getLessonEdition,
  getOwnChangeProposal,
  getPublicCourseStructure,
  getPublicOffer,
  isLessonAccessible,
  listChangeProposals,
  listLessonEditions,
  listOwnChangeProposals,
  markLessonEdition,
  rejectChangeProposal,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  submitGroupedChangeProposal,
  updateCourse,
  updateLesson,
  updateModule,
  withdrawOwnChangeProposal,
  type ChangeProposalTransaction,
  type ChangeProposalTransactionScope,
  type Ctx,
  type StorageProvider,
} from '#core/server/index.js';

import { createChangeProposalGroupRepository } from './change-proposal-groups.js';
import { createQuarantinedImageRepository } from './change-proposal-images.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from './change-proposal-people.js';
import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import {
  createChangeProposalEventRepository,
  createChangeProposalRepository,
  createChangeProposalTargetLabelReader,
} from './change-proposals.js';
import { closeDb, createDb, type Db } from './client.js';
import { createCourseStructureRepository } from './course-structure.js';
import { createCourseWriteTransaction } from './course-writes.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import { createLessonEditionRepository, createLessonEditionTransaction } from './lesson-editions.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createEntityVersionRepository,
  createLessonAttachmentRepository,
  createMemberCourseProgressRepository,
  createNotificationRepository,
  createProductGrantRepository,
  createProductPriceRepository,
  createProductRepository,
  createTenantRepository,
  createTenantSecretRepository,
} from './repositories.js';
import {
  changeProposalEvents,
  changeProposalGroups,
  changeProposals,
  courseLessons,
  courseModules,
  courses,
  emailOutbox,
  entityVersions,
  members,
  productDownloadAssets,
  productGrants,
  productPrices,
  products,
  productStock,
  salesLinkEvents,
  salesLinks,
  shopManagementKeyEvents,
  shopManagementKeys,
  stockEvents,
  tenantAdmins,
  tenants,
  user,
} from './schema.js';
import { createSalesLinkRepository } from './sales-links.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-change-proposal-approve';
const NOW = '2026-03-01T10:00:00.000Z';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const KEY_ID = 'key-propose';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const identity = (userId: string): Identity => ({
  userId, email: `${userId}@example.test`, name: userId, emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const key: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Catalogue agent', keyHash: 'hash-approve',
  scopes: ['shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write', 'shop:courses:read', 'shop:courses:write'],
  mode: 'propose', issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = {
  identity: identity(ISSUER),
  capabilities: shopManagementKeyCapabilities(key),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
};

const ownerSession: Ctx = { identity: identity(OWNER) };

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));

const storageDeletes: string[] = [];
const storage: StorageProvider = (() => {
  const refuse = () => { throw new Error('Only object deletes are expected'); };
  return {
    objectUrl: (configuration, objectKey) => new URL(`${configuration.endpoint}/${configuration.bucket}/${objectKey}`),
    delete: async (input) => {
      storageDeletes.push(input.url);
      return ok({ deleted: true });
    },
    list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse, presignPut: refuse,
    presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
})();

const deps = (db: Db = database.db, lockWait: { lockWaitMs?: number } = {}) => {
  const logger = { error: vi.fn<(message: string) => void>() };
  return {
    changeProposalTransaction: createChangeProposalTransaction(db, logger, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto), lockWait),
    changeProposals: createChangeProposalRepository(db, lockWait),
    changeProposalGroups: createChangeProposalGroupRepository(db, lockWait),
    changeProposalEvents: createChangeProposalEventRepository(db),
    shopManagementKeys: createShopManagementKeyRepository(db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(db),
    changeProposalPeople: createChangeProposalPeopleReader(db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(db, lockWait),
    realtimeBus: { publish: () => undefined },
    quarantinedImages: createQuarantinedImageRepository(db, lockWait),
    keyDownloadFiles: createKeyDownloadFileRepository(db, lockWait),
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto),
    contentHash: createContentHash(),
    storage,
    logger,
    ids: { nextId: () => `approve-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
};

const submit = async (operation: ChangeProposalOperation, input: unknown): Promise<string> => {
  const submitted = await submitChangeProposal(keyCtx, { operation, input }, deps());
  if (!submitted.ok) throw new Error(`${operation}: ${submitted.error.message}`);
  return submitted.value.id;
};

const approve = (id: string, db: Db = database.db) => approveChangeProposal(ownerSession, { id }, deps(db));

const statusOf = async (id: string) =>
  (await database.db.select({ status: changeProposals.status }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.status;

const eventsOf = async (id: string) =>
  (await createChangeProposalEventRepository(database.db).listByProposal(TENANT, id)).map(({ sequence: position, kind }) => `${String(position)}:${kind}`);

const productRow = async (id: string) =>
  (await database.db.select().from(products).where(and(eq(products.tenantId, TENANT), eq(products.id, id))))[0];

const onHand = async (productId: string) =>
  (await database.db.select({ onHand: productStock.onHand }).from(productStock)
    .where(and(eq(productStock.tenantId, TENANT), eq(productStock.productId, productId))))[0]?.onHand;

const productVersionAuthors = async (productId: string) =>
  (await database.db.select({ createdBy: entityVersions.createdBy }).from(entityVersions)
    .where(and(eq(entityVersions.tenantId, TENANT), eq(entityVersions.entityId, productId)))).map(({ createdBy }) => createdBy);

const connectedClient = async (queryTimeoutMs?: number): Promise<pg.Client> => {
  const client = new pg.Client({
    connectionString: database.url,
    connectionTimeoutMillis: 10_000,
    ...(queryTimeoutMs === undefined ? {} : { query_timeout: queryTimeoutMs }),
  });
  await client.connect();
  return client;
};

const untilLockWaiters = async (observer: pg.Client, count: number): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const waiting = await observer.query<{ count: number }>(
      "select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if ((waiting.rows[0]?.count ?? 0) >= count) return;
    if (Date.now() > deadline) throw new Error(`Fewer than ${String(count)} sessions started waiting on a lock`);
  }
};

const insertProduct = async (id: string, values: { type?: 'physical' | 'digital_download'; published?: boolean; everPublished?: boolean } = {}) => {
  await database.db.insert(products).values({
    id, tenantId: TENANT, slug: id, title: `Title of ${id}`, type: values.type ?? 'physical', published: values.published ?? false,
    everPublished: values.everPublished ?? values.published ?? false, description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
};

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposal_approve', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: TENANT, slug: 'acme', name: 'Acme', createdAt: NOW });
  await createTenantSecretRepository(database.db).upsert(TENANT, {
    id: 'storage-configuration', tenantId: TENANT, key: 's3.configuration', maskedPreview: 'configured', updatedAt: NOW,
    ...secretCrypto.encrypt(JSON.stringify({
      provider: 'aws_s3', endpoint: 'https://storage.example.test', region: 'auto', bucket: 'downloads', accessKeyId: 'a', secretAccessKey: 's',
    })),
  });
  await database.db.insert(courses).values([
    { id: 'course-intro', tenantId: TENANT, name: 'Intro course', description: '', createdAt: NOW },
    { id: 'course-advanced', tenantId: TENANT, name: 'Advanced course', description: '', createdAt: NOW },
  ]);
  await database.db.insert(courseModules).values({
    id: 'module-basics', tenantId: TENANT, courseIds: ['course-intro'], title: 'Basics', createdAt: NOW,
    chapters: [{ id: 'chapter-basics', name: 'Basics', contents: [{ id: 'content-welcome', lessonId: 'lesson-welcome', name: 'Welcome' }] }],
  });
  await database.db.insert(courseLessons).values({ id: 'lesson-welcome', tenantId: TENANT, name: 'Welcome', createdAt: NOW });
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  storageDeletes.length = 0;
  for (const table of [changeProposalEvents, changeProposals, changeProposalGroups, shopManagementKeyEvents, shopManagementKeys, stockEvents, productStock,
    productDownloadAssets, productPrices, salesLinkEvents, salesLinks, entityVersions, products]) {
    await database.db.delete(table);
  }
  await database.db.update(tenants).set({ name: 'Acme', invoiceVatMode: 'rate', invoiceVatRatePercent: 23 }).where(eq(tenants.id, TENANT));
  await createShopManagementKeyRepository(database.db).create(TENANT, key, {
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'created', actorUserId: ISSUER,
    method: null, route: null, resourceId: null, at: key.createdAt,
  });
  await insertProduct('mug');
  await insertProduct('live', { published: true });
  await insertProduct('draft', { type: 'digital_download' });
  await database.db.insert(productPrices).values([
    { id: 'price-mug', tenantId: TENANT, productId: 'mug', kind: 'one_time', amountCents: 900, currency: 'EUR', active: true, createdAt: NOW },
    { id: 'price-live', tenantId: TENANT, productId: 'live', kind: 'one_time', amountCents: 1500, currency: 'EUR', active: true, createdAt: NOW },
  ]);
  await database.db.insert(productStock).values({ tenantId: TENANT, productId: 'live', onHand: 12, reserved: 0, lowStockThreshold: 2, updatedAt: NOW });
  await database.db.insert(productDownloadAssets).values({
    id: 'asset-1', tenantId: TENANT, productId: 'draft', lineageId: 'lineage-1', fileName: 'guide.pdf', contentType: 'application/pdf',
    sizeBytes: 10, storageKey: 'downloads/guide.pdf', status: 'ready', createdAt: NOW,
  });
  const saved = await createSalesLinkRepository(database.db).save(TENANT, {
    id: 'link-spring', tenantId: TENANT, slug: 'spring', title: 'Spring', heading: 'Spring sale', description: '', productIds: ['live'],
    active: false, listed: false, validFrom: null, validTo: null, variantGroup: null, variantLabel: null, coverUrl: null, cancelReturnUrl: null, revision: 1, createdAt: NOW, updatedAt: NOW,
  }, null);
  if (!saved.ok) throw new Error(saved.error.message);
});

describe('approving a change proposal over the database', () => {
  it('applies once under two concurrent approvals on two connections, as the approving owner', async () => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const first = createDb('node-postgres', database.url, { max: 1 });
    const second = createDb('node-postgres', database.url, { max: 1 });
    try {
      const results = await Promise.all([approve(id, first), approve(id, second)]);

      expect(results.filter((result) => result.ok)).toEqual([expect.objectContaining({ value: expect.objectContaining({ status: 'applied', decidedByUserId: OWNER }) })]);
      expect(results.filter((result) => !result.ok)).toEqual([
        { ok: false, error: expect.objectContaining({ code: 'conflict', details: { changeProposalStatus: 'applied' } }) },
      ]);
    } finally {
      await closeDb(first);
      await closeDb(second);
    }
    expect((await productRow('mug'))?.title).toBe('Big mug');
    expect(await productVersionAuthors('mug')).toEqual([OWNER]);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:applied']);
    const [row] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, id));
    expect(row).toMatchObject({ status: 'applied', decidedByUserId: OWNER, decidedAt: NOW, appliedResourceId: 'mug', failureCode: null });
  }, 30_000);

  it('applies when another field of the product changed and is stale when the touched field changed', async () => {
    const applied = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const stale = await submit('product.update', { id: 'live', title: 'Big live mug' });
    await database.db.update(products).set({ description: 'Edited meanwhile' }).where(eq(products.id, 'mug'));
    await database.db.update(products).set({ title: 'Owner title' }).where(eq(products.id, 'live'));

    expect(await approve(applied)).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await approve(stale)).toMatchObject({ ok: true, value: { status: 'stale', appliedResourceId: null } });

    expect(await productRow('mug')).toMatchObject({ title: 'Big mug', description: 'Edited meanwhile' });
    expect((await productRow('live'))?.title).toBe('Owner title');
    expect(await productVersionAuthors('live')).toEqual([]);
    expect(await eventsOf(stale)).toEqual(['1:proposed', '2:stale']);
  });

  it('applies a stock delta on the moved balance and is stale once tracking is gone', async () => {
    const id = await submit('stock.adjust', { productId: 'live', delta: 50, reason: 'Delivery' });
    await database.db.update(productStock).set({ onHand: 9 }).where(eq(productStock.productId, 'live'));

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'live' } });
    expect(await onHand('live')).toBe(59);
    expect(await database.db.select({ quantity: stockEvents.quantity, actorUserId: stockEvents.actorUserId }).from(stockEvents)
      .where(eq(stockEvents.productId, 'live'))).toEqual([{ quantity: 50, actorUserId: OWNER }]);

    const untracked = await submit('stock.adjust', { productId: 'live', delta: 1, reason: 'Count' });
    await database.db.delete(stockEvents);
    await database.db.delete(productStock);
    expect(await approve(untracked)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await database.db.select().from(productStock)).toEqual([]);
  });

  it('records the live error and changes nothing when publishing lost its active price', async () => {
    const id = await submit('product.publish', { id: 'mug' });
    await database.db.update(productPrices).set({ active: false }).where(eq(productPrices.id, 'price-mug'));

    expect(await approve(id)).toMatchObject({
      ok: true,
      value: { status: 'failed', failureCode: 'validation', failureMessage: 'Physical products require an active one-time price' },
    });
    expect((await productRow('mug'))?.published).toBe(false);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:apply_failed']);
  });

  it('keeps the proposal pending and rolls the live write back on an infrastructure failure', async () => {
    const id = await submit('product.delete-draft', { productId: 'draft' });
    const real = deps();
    const failing: ChangeProposalTransaction = {
      ...real.changeProposalTransaction,
      run: (tenantId, operation) => real.changeProposalTransaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          changeProposals: { ...scope.repositories.changeProposals, transition: () => Promise.reject(new Error('connection lost')) },
        },
      })),
    };

    await expect(approveChangeProposal(ownerSession, { id }, { ...real, changeProposalTransaction: failing })).rejects.toThrow('connection lost');

    expect(await statusOf(id)).toBe('pending');
    expect(await eventsOf(id)).toEqual(['1:proposed']);
    expect(await productRow('draft')).toBeDefined();
    expect(storageDeletes).toEqual([]);
  });

  it.each([
    appError('unavailable', 'The database is busy'),
    appError('internal', 'Lost the connection'),
  ])('rolls a written live change back and keeps the proposal pending when the live use-case answers $code', async (error) => {
    const id = await submit('sales-link.update', { id: 'link-spring', expectedRevision: 1, slug: 'spring', title: 'Spring', heading: 'Spring sale, extended', productIds: ['live'] });
    const real = deps();
    const savingThenFailing = (scope: ChangeProposalTransactionScope): ChangeProposalTransactionScope => ({
      ...scope,
      repositories: {
        ...scope.repositories,
        salesLinks: {
          ...scope.repositories.salesLinks,
          save: async (tenantId, link, expectedRevision) => {
            const saved = await scope.repositories.salesLinks.save(tenantId, link, expectedRevision);
            return saved.ok ? err(error) : saved;
          },
        },
      },
      savepoint: (operation) => scope.savepoint((nested) => operation(savingThenFailing(nested))),
    });
    const failing: ChangeProposalTransaction = {
      ...real.changeProposalTransaction,
      run: (tenantId, operation) => real.changeProposalTransaction.run(tenantId, (scope) => operation(savingThenFailing(scope))),
    };

    expect(await approveChangeProposal(ownerSession, { id }, { ...real, changeProposalTransaction: failing })).toEqual({ ok: false, error });

    expect(await statusOf(id)).toBe('pending');
    expect(await eventsOf(id)).toEqual(['1:proposed']);
    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toMatchObject({ heading: 'Spring sale', revision: 1 });
    const [row] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, id));
    expect(row).toMatchObject({ decidedAt: null, decidedByUserId: null, failureCode: null, failureMessage: null });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
  });

  it('deletes stored files after an applied draft deletion and never after a stale or failed one', async () => {
    const stale = await submit('product.delete-draft', { productId: 'draft' });
    await database.db.update(products).set({ title: 'Renamed draft' }).where(eq(products.id, 'draft'));
    expect(await approve(stale)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(storageDeletes).toEqual([]);

    const failed = await submit('product.delete-draft', { productId: 'draft' });
    const linked = await createSalesLinkRepository(database.db).save(TENANT, {
      id: 'link-draft', tenantId: TENANT, slug: 'draft-offer', title: 'Draft offer', heading: 'Draft offer', description: '', productIds: ['draft'],
      active: false, listed: false, validFrom: null, validTo: null, variantGroup: null, variantLabel: null, coverUrl: null, cancelReturnUrl: null, revision: 1, createdAt: NOW, updatedAt: NOW,
    }, null);
    expect(linked.ok).toBe(true);
    expect(await approve(failed)).toMatchObject({ ok: true, value: { status: 'failed', failureCode: 'validation' } });
    expect(storageDeletes).toEqual([]);

    await database.db.delete(salesLinkEvents).where(eq(salesLinkEvents.salesLinkId, 'link-draft'));
    await database.db.delete(salesLinks).where(eq(salesLinks.id, 'link-draft'));
    const applied = await submit('product.delete-draft', { productId: 'draft' });
    expect(await approve(applied)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'draft' } });
    expect(storageDeletes).toEqual(['https://storage.example.test/downloads/downloads/guide.pdf']);
    expect(await productRow('draft')).toBeUndefined();
  });

  it('applies a sales link update and is stale for an update or a deletion after the revision moved', async () => {
    const update = { id: 'link-spring', expectedRevision: 1, slug: 'spring', title: 'Spring', heading: 'Spring sale, extended', productIds: ['live'] };
    const applied = await submit('sales-link.update', update);
    expect(await approve(applied)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'link-spring' } });
    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toMatchObject({ heading: 'Spring sale, extended', revision: 2 });

    const staleUpdate = await submit('sales-link.update', { ...update, expectedRevision: 2, heading: 'Third heading' });
    const staleDelete = await submit('sales-link.delete', { id: 'link-spring' });
    const current = await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring');
    if (current === null) throw new Error('The sales link disappeared');
    expect(await createSalesLinkRepository(database.db).save(TENANT, { ...current, title: 'Renamed live', revision: 3 }, 2)).toMatchObject({ ok: true });

    expect(await approve(staleUpdate)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await approve(staleDelete)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toMatchObject({ title: 'Renamed live', revision: 3 });
  });

  it('applies a sales link deletion and records it in the link history', async () => {
    const id = await submit('sales-link.delete', { id: 'link-spring' });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'link-spring' } });
    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toBeNull();
    expect((await database.db.select({ type: salesLinkEvents.type }).from(salesLinkEvents).orderBy(asc(salesLinkEvents.revision))).map(({ type }) => type))
      .toEqual(['created', 'deleted']);
  });

  it('applies a settings update and is stale once a field it changes moved', async () => {
    const applied = await submit('settings.update', { name: 'Acme shop' });
    const stale = await submit('settings.update', { invoiceVatMode: 'exempt', invoiceExemptionBasisKind: 'art_113_1', invoiceExemptionBasis: 'Article 113(1) of the VAT Act' });

    expect(await approve(applied)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: null } });
    await database.db.update(tenants).set({ invoiceVatRatePercent: 8 }).where(eq(tenants.id, TENANT));
    expect(await approve(stale)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect((await database.db.select({ name: tenants.name, vatMode: tenants.invoiceVatMode, vatRate: tenants.invoiceVatRatePercent }).from(tenants)
      .where(eq(tenants.id, TENANT)))).toEqual([{ name: 'Acme shop', vatMode: 'rate', vatRate: 8 }]);
  });
});

describe('approving what a product grants over the database', () => {
  const accessOf = async (id: string) => (await productRow(id))?.accessItems;

  it('applies the stored list as the approving owner after locking the courses, and is stale once the list moved', async () => {
    const lessonItem = [{ level: 'lessons', courseId: 'course-intro', lessonIds: ['lesson-welcome'] }];
    await insertProduct('workbook', { type: 'digital_download' });
    const id = await submit('product.set-access', { id: 'draft', accessItems: lessonItem });
    const moved = await submit('product.set-access', { id: 'workbook', accessItems: [{ level: 'course', courseId: 'course-advanced' }] });
    expect(await accessOf('draft')).toEqual([]);
    await database.db.update(products).set({ accessItems: [{ level: 'course', courseId: 'course-intro' }] }).where(eq(products.id, 'workbook'));

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'draft' } });
    expect(await accessOf('draft')).toEqual(lessonItem);
    expect(await productVersionAuthors('draft')).toEqual([OWNER]);
    expect(await approve(moved)).toMatchObject({ ok: true, value: { status: 'stale', appliedResourceId: null } });
    expect(await accessOf('workbook')).toEqual([{ level: 'course', courseId: 'course-intro' }]);
  });

  it('fails with the validation error and applies nothing once a course of the list is archived after the proposal', async () => {
    const id = await submit('product.set-access', { id: 'draft', accessItems: [{ level: 'course', courseId: 'course-advanced' }] });
    await database.db.update(courses).set({ archivedAt: NOW }).where(eq(courses.id, 'course-advanced'));
    try {
      expect((await createChangeProposalTargetLabelReader(database.db).accessTitles(TENANT, { courseIds: ['course-advanced', 'course-intro'], moduleIds: [], lessonIds: [] }))
        .courses.map((course) => [course.id, course.archived]).toSorted()).toEqual([['course-advanced', true], ['course-intro', false]]);
      expect(await approve(id)).toMatchObject({
        ok: true, value: { status: 'failed', failureCode: 'validation', failureMessage: 'Product access items may only reference existing, active courses' },
      });
    } finally {
      await database.db.update(courses).set({ archivedAt: null }).where(eq(courses.id, 'course-advanced'));
    }
    expect(await accessOf('draft')).toEqual([]);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:apply_failed']);
  });

  it('answers busy from the live access write that the database picks as a deadlock victim, and writes nothing', async () => {
    const other = await connectedClient();
    const observer = await connectedClient();
    try {
      await other.query('begin');
      // The session whose deadlock check fires first is the victim; the write keeps the default second.
      await other.query("set local deadlock_timeout = '20s'");
      await other.query('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'draft']);
      const write = createProductRepository(database.db).updateAccessItems(TENANT, 'draft', [{ level: 'course', courseId: 'course-intro' }]);
      await untilLockWaiters(observer, 1);
      const crossing = other.query('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'course-intro']);
      expect(await write).toBe('busy');
      await crossing;
      await other.query('rollback');
    } finally {
      await other.end();
      await observer.end();
    }
    expect(await accessOf('draft')).toEqual([]);
  }, 30_000);

  it('accepts at submission a lesson that sits in no module of the named course, and its approval fails and applies nothing', async () => {
    const id = await submit('product.set-access', { id: 'draft', accessItems: [{ level: 'lessons', courseId: 'course-advanced', lessonIds: ['lesson-welcome'] }] });
    expect(await approve(id)).toMatchObject({
      ok: true,
      value: { status: 'failed', failureCode: 'validation', failureMessage: 'Product access lessonIds must belong to the item courseId through its modules and chapters' },
    });
    expect(await accessOf('draft')).toEqual([]);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:apply_failed']);
  });

  it('accepts at submission an archived course without telling the key, and its approval fails', async () => {
    await database.db.update(courses).set({ archivedAt: NOW }).where(eq(courses.id, 'course-advanced'));
    try {
      const id = await submit('product.set-access', { id: 'draft', accessItems: [{ level: 'course', courseId: 'course-advanced' }] });
      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'failed', failureCode: 'validation' } });
    } finally {
      await database.db.update(courses).set({ archivedAt: null }).where(eq(courses.id, 'course-advanced'));
    }
    expect(await accessOf('draft')).toEqual([]);
  });
});

describe('approving course proposals over the database', () => {
  beforeAll(async () => {
    await database.db.insert(courses).values([
      { id: 'course-renamed', tenantId: TENANT, name: 'Renamed course', description: 'Kept', createdAt: NOW },
      { id: 'course-shown', tenantId: TENANT, name: 'Shown course', description: '', publiclyVisible: true, createdAt: NOW },
    ]);
  });

  const courseRow = async (id: string) => (await database.db.select().from(courses).where(and(eq(courses.tenantId, TENANT), eq(courses.id, id))))[0];

  const contentVersion = async () => (await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.contentVersion;

  const courseVersionAuthors = async (courseId: string) =>
    (await database.db.select({ createdBy: entityVersions.createdBy, entityKind: entityVersions.entityKind }).from(entityVersions)
      .where(and(eq(entityVersions.tenantId, TENANT), eq(entityVersions.entityId, courseId))));

  it('creates exactly the stored private, empty course and moves no content version', async () => {
    const id = await submit('course.create', { name: 'Database course' });
    const versionBefore = await contentVersion();

    const approved = await approve(id);

    if (!approved.ok) throw new Error(approved.error.message);
    expect(approved.value).toMatchObject({ status: 'applied', operation: 'course.create' });
    expect(await courseRow(approved.value.appliedResourceId ?? '')).toMatchObject({
      name: 'Database course', description: '', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt: null, legacyId: null,
    });
    expect(await contentVersion()).toBe(versionBefore);
  });

  it('renames as the approving owner with the version the live rename writes, and bumps the content version only for a public course', async () => {
    const hidden = await submit('course.update', { id: 'course-renamed', name: 'Renamed again' });
    const shown = await submit('course.update', { id: 'course-shown', name: 'Shown tea course' });
    const versionBefore = await contentVersion();

    expect(await approve(hidden)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-renamed' } });
    expect(await courseRow('course-renamed')).toMatchObject({ name: 'Renamed again', description: 'Kept', publiclyVisible: false });
    expect(await courseVersionAuthors('course-renamed')).toEqual([{ createdBy: OWNER, entityKind: 'course' }]);
    expect(await contentVersion()).toBe(versionBefore);

    expect(await approve(shown)).toMatchObject({ ok: true, value: { status: 'applied', targetCourse: { publiclyVisible: true, archived: false } } });
    expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
  });

  const otherColumns = async (id: string) => {
    const client = await connectedClient();
    try {
      const found = await client.query<{ rest: string }>("select (to_jsonb(c) - 'name')::text as rest from courses c where tenant_id = $1 and id = $2", [TENANT, id]);
      return found.rows[0]?.rest;
    } finally {
      await client.end();
    }
  };

  it('writes only the name of a renamed course, keeping every other column byte for byte, with the previous version of the approving owner', async () => {
    await database.db.insert(courses).values({
      id: 'course-spaced', tenantId: TENANT, name: 'Spaced course', description: 'Kept as written ', imageUrl: '/covers/spaced.png',
      salesUrl: '  https://acme.example.test/spaced  ', moduleOrder: ['module-basics'], publiclyVisible: false, legacyId: 'legacy-spaced', createdAt: NOW,
    });
    const columnsBefore = await otherColumns('course-spaced');
    const id = await submit('course.update', { id: 'course-spaced', name: 'Spaced course, renamed' });

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-spaced' } });

    expect(await courseRow('course-spaced')).toMatchObject({ name: 'Spaced course, renamed', salesUrl: '  https://acme.example.test/spaced  ' });
    expect(await otherColumns('course-spaced')).toBe(columnsBefore);
    const versions = await database.db.select({ createdBy: entityVersions.createdBy, payload: entityVersions.payload }).from(entityVersions)
      .where(and(eq(entityVersions.tenantId, TENANT), eq(entityVersions.entityId, 'course-spaced')));
    expect(versions).toEqual([{ createdBy: OWNER, payload: expect.objectContaining({ name: 'Spaced course', description: 'Kept as written ', moduleOrder: ['module-basics'] }) }]);
  });

  it('ends a rename stale, writing nothing, once the course was made public after submission', async () => {
    await database.db.insert(courses).values({ id: 'course-opened', tenantId: TENANT, name: 'Opened course', description: '', createdAt: NOW });
    const id = await submit('course.update', { id: 'course-opened', name: 'Opened course, renamed' });
    await database.db.update(courses).set({ publiclyVisible: true }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'course-opened')));
    const versionBefore = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await courseRow('course-opened')).toMatchObject({ name: 'Opened course', publiclyVisible: true });
    expect(await courseVersionAuthors('course-opened')).toEqual([]);
    expect(await contentVersion()).toBe(versionBefore);
  });

  it('ends a rename stale, writing nothing, once the stored name gained surrounding whitespace after submission', async () => {
    await database.db.insert(courses).values({ id: 'course-padded', tenantId: TENANT, name: 'Padded course', description: '', createdAt: NOW });
    const id = await submit('course.update', { id: 'course-padded', name: 'Padded course, renamed' });
    await database.db.update(courses).set({ name: '  Padded course  ' }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'course-padded')));

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await courseRow('course-padded')).toMatchObject({ name: '  Padded course  ' });
    expect(await courseVersionAuthors('course-padded')).toEqual([]);
  });

  it('renames only the course of its own workspace when another workspace holds a course with the same id', async () => {
    const otherTenant = 't-change-proposal-approve-other';
    await database.db.insert(tenants).values({ id: otherTenant, slug: 'studio', name: 'Studio', createdAt: NOW });
    await database.db.insert(courses).values([
      { id: 'course-twin', tenantId: TENANT, name: 'Twin course', description: '', createdAt: NOW },
      { id: 'course-twin', tenantId: otherTenant, name: 'Twin course', description: 'Other workspace', publiclyVisible: true, createdAt: NOW },
    ]);
    const otherRow = async () => (await database.db.select().from(courses).where(and(eq(courses.tenantId, otherTenant), eq(courses.id, 'course-twin'))))[0];
    const otherVersions = async () => database.db.select().from(entityVersions).where(eq(entityVersions.tenantId, otherTenant));
    const otherBefore = await otherRow();
    const id = await submit('course.update', { id: 'course-twin', name: 'Twin course, renamed' });

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-twin' } });

    expect(await courseRow('course-twin')).toMatchObject({ name: 'Twin course, renamed' });
    expect(await courseVersionAuthors('course-twin')).toEqual([{ createdBy: OWNER, entityKind: 'course' }]);
    expect(await otherRow()).toEqual(otherBefore);
    expect(await otherVersions()).toEqual([]);
  });

  const productInput = (slug: string, courseId: string) => ({
    title: `Pack ${slug}`, slug, type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId }],
  });

  const groupOf = async (items: ReadonlyArray<readonly [ChangeProposalOperation, (created: string) => unknown]>) => {
    const proposer = deps();
    const group = await createChangeProposalGroup(keyCtx, { title: 'Course launch' }, proposer);
    if (!group.ok) throw new Error(group.error.message);
    let created = '';
    for (const [operation, input] of items) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input: input(changeProposalReference(created)) }, proposer);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
      if (operation === 'course.create') created = joined.value.items.at(-1)?.id ?? '';
    }
    const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
    if (!shown.ok) throw new Error(shown.error.message);
    return shown.value;
  };

  const approveWhole = (group: { id: string; items: ReadonlyArray<{ id: string }> }) =>
    approveChangeProposalGroup(ownerSession, { id: group.id, itemIds: group.items.map((item) => item.id) }, deps());

  const coursesNamed = async (name: string) => database.db.select().from(courses).where(and(eq(courses.tenantId, TENANT), eq(courses.name, name)));

  it('commits a new course and the new product that grants it together, the product naming the committed course', async () => {
    const group = await groupOf([
      ['course.create', () => ({ name: 'Committed course' })],
      ['product.create', (reference) => productInput('committed-pack', reference)],
    ]);
    expect(await coursesNamed('Committed course')).toEqual([]);
    expect((await database.db.select().from(products).where(eq(products.slug, 'committed-pack')))).toEqual([]);

    const approved = await approveWhole(group);

    expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    const [course] = await coursesNamed('Committed course');
    const [pack] = await database.db.select().from(products).where(and(eq(products.tenantId, TENANT), eq(products.slug, 'committed-pack')));
    expect(course).toMatchObject({ publiclyVisible: false, moduleOrder: [] });
    expect(pack?.accessItems).toEqual([{ level: 'course', courseId: course?.id }]);
  });

  it('leaves no course row and no applied course when the product that grants it fails at approval', async () => {
    const group = await groupOf([
      ['course.create', () => ({ name: 'Rolled back course' })],
      ['product.create', (reference) => productInput('taken-pack', reference)],
    ]);
    await insertProduct('taken-pack');

    const approved = await approveWhole(group);

    expect(approved).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(await coursesNamed('Rolled back course')).toEqual([]);
    const items = await database.db.select({ operation: changeProposals.operation, appliedResourceId: changeProposals.appliedResourceId }).from(changeProposals)
      .where(eq(changeProposals.groupId, group.id));
    expect(items.map((item) => item.appliedResourceId)).toEqual([null, null]);
  });

  it('grants a course created earlier in the group to an existing product with product.set-access', async () => {
    const group = await groupOf([
      ['course.create', () => ({ name: 'Granted course' })],
      ['product.set-access', (reference) => ({ id: 'draft', accessItems: [{ level: 'course', courseId: reference }] })],
    ]);
    const [, grant] = group.items;
    expect(grant?.effect['accessItems']).toEqual({ before: [], after: [{ level: 'course', courseId: changeProposalReference(group.items[0]?.id ?? '') }] });

    expect(await approveWhole(group)).toMatchObject({ ok: true, value: { status: 'applied' } });

    const [course] = await coursesNamed('Granted course');
    expect((await productRow('draft'))?.accessItems).toEqual([{ level: 'course', courseId: course?.id }]);
  });

  it('takes every live course of a group, the renamed one included, before any product, so a live access write holding that course never waits on the group in a cycle', async () => {
    await database.db.insert(courses).values({ id: 'course-held', tenantId: TENANT, name: 'Held course', description: '', createdAt: NOW });
    const proposer = deps();
    const group = await createChangeProposalGroup(keyCtx, { title: 'Courses and access' }, proposer);
    if (!group.ok) throw new Error(group.error.message);
    for (const [operation, input] of [
      ['product.set-access', { id: 'draft', accessItems: [{ level: 'course', courseId: 'course-intro' }] }],
      ['course.create', { name: 'Grouped course' }],
      ['course.update', { id: 'course-held', name: 'Held course, renamed' }],
    ] as const) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input }, proposer);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
    }
    const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
    if (!shown.ok) throw new Error(shown.error.message);
    const liveWriter = await connectedClient();
    const observer = await connectedClient();
    try {
      await liveWriter.query('begin');
      await liveWriter.query('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'course-held']);
      const approving = approveChangeProposalGroup(ownerSession, { id: group.value.id, itemIds: shown.value.items.map((item) => item.id) }, deps());
      await untilLockWaiters(observer, 1);
      const productLock = await liveWriter.query('select id from products where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'draft'])
        .then(() => 'acquired', () => 'held by the group');
      await liveWriter.query('rollback');
      const approved = await approving;
      expect(productLock).toBe('acquired');
      expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    } finally {
      await liveWriter.end();
      await observer.end();
    }
    expect(await courseRow('course-held')).toMatchObject({ name: 'Held course, renamed' });
    expect((await productRow('draft'))?.accessItems).toEqual([{ level: 'course', courseId: 'course-intro' }]);
  }, 30_000);
});

describe('approving a course description over the database', () => {
  const courseRow = async (id: string) => (await database.db.select().from(courses).where(and(eq(courses.tenantId, TENANT), eq(courses.id, id))))[0];

  const contentVersion = async () => (await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.contentVersion;

  const versionsOf = async (courseId: string) =>
    database.db.select({ createdBy: entityVersions.createdBy, payload: entityVersions.payload }).from(entityVersions)
      .where(and(eq(entityVersions.tenantId, TENANT), eq(entityVersions.entityId, courseId)));

  const columnsBesideDescription = async (id: string) => {
    const client = await connectedClient();
    try {
      const found = await client.query<{ rest: string }>("select (to_jsonb(c) - 'description')::text as rest from courses c where tenant_id = $1 and id = $2", [TENANT, id]);
      return found.rows[0]?.rest;
    } finally {
      await client.end();
    }
  };

  it('writes only the description of a private course, keeping every other column byte for byte, with the previous version of the approving owner and no content version', async () => {
    await database.db.insert(courses).values({
      id: 'course-described', tenantId: TENANT, name: ' Described course ', description: 'Old text', imageUrl: '/covers/described.png',
      salesUrl: '  https://acme.example.test/described  ', moduleOrder: ['module-basics'], publiclyVisible: false, legacyId: 'legacy-described', createdAt: NOW,
    });
    const columnsBefore = await columnsBesideDescription('course-described');
    const id = await submit('course.update', { id: 'course-described', description: 'New text\nsecond line' });
    const versionBefore = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-described' } });

    expect(await courseRow('course-described')).toMatchObject({ description: 'New text\nsecond line' });
    expect(await columnsBesideDescription('course-described')).toBe(columnsBefore);
    expect(await versionsOf('course-described')).toEqual([{ createdBy: OWNER, payload: expect.objectContaining({ name: 'Described course', description: 'Old text', moduleOrder: ['module-basics'] }) }]);
    expect(await contentVersion()).toBe(versionBefore);
  });

  it('clears the description of a public course and moves the content version once', async () => {
    await database.db.insert(courses).values({ id: 'course-described-public', tenantId: TENANT, name: 'Public described', description: 'Shown text', publiclyVisible: true, createdAt: NOW });
    const id = await submit('course.update', { id: 'course-described-public', description: '' });
    const versionBefore = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });

    expect(await courseRow('course-described-public')).toMatchObject({ description: '', publiclyVisible: true });
    expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
  });

  it.each([
    ['the description', { description: 'Edited in the panel' }],
    ['the visibility', { publiclyVisible: true }],
    ['the archive state', { archivedAt: NOW }],
  ])('ends stale, writing nothing, once %s moved after submission', async (label, moved) => {
    const id = `course-described-${label.replaceAll(' ', '-')}`;
    await database.db.insert(courses).values({ id, tenantId: TENANT, name: 'Moving course', description: 'Old text', createdAt: NOW });
    const proposal = await submit('course.update', { id, description: 'New text' });
    await database.db.update(courses).set(moved).where(and(eq(courses.tenantId, TENANT), eq(courses.id, id)));
    const rowBefore = await courseRow(id);
    const versionBefore = await contentVersion();

    expect(await approve(proposal)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect(await courseRow(id)).toEqual(rowBefore);
    expect(await versionsOf(id)).toEqual([]);
    expect(await contentVersion()).toBe(versionBefore);
  });

  it('waits for a live writer holding the course row and then writes over its committed state', async () => {
    await database.db.insert(courses).values({ id: 'course-described-held', tenantId: TENANT, name: 'Held described', description: 'Old text', createdAt: NOW });
    const id = await submit('course.update', { id: 'course-described-held', description: 'New text' });
    const liveWriter = await connectedClient();
    const observer = await connectedClient();
    try {
      await liveWriter.query('begin');
      await liveWriter.query('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'course-described-held']);
      const approving = approve(id);
      await untilLockWaiters(observer, 1);
      await liveWriter.query("update courses set name = 'Held described, renamed' where tenant_id = $1 and id = $2", [TENANT, 'course-described-held']);
      await liveWriter.query('commit');
      expect(await approving).toMatchObject({ ok: true, value: { status: 'applied' } });
    } finally {
      await liveWriter.end();
      await observer.end();
    }
    expect(await courseRow('course-described-held')).toMatchObject({ name: 'Held described, renamed', description: 'New text' });
  }, 30_000);
});

describe('approving lessons and modules of a new course over the database', () => {
  const STUDIO = 't-change-proposal-approve-studio';

  beforeAll(async () => {
    await database.db.insert(tenants).values({ id: STUDIO, slug: 'studio-structure', name: 'Studio', createdAt: NOW });
    await database.db.insert(courses).values({ id: 'course-studio', tenantId: STUDIO, name: 'Studio course', description: '', createdAt: NOW });
    await database.db.insert(courseLessons).values({ id: 'lesson-studio', tenantId: STUDIO, name: 'Studio lesson', createdAt: NOW });
    await database.db.insert(courseModules).values({ id: 'module-studio', tenantId: STUDIO, courseIds: ['course-studio'], title: 'Studio module', createdAt: NOW });
  });

  type Step = readonly [RegisteredChangeProposalOperation, (steps: readonly string[]) => unknown];

  const proposeGroup = async (steps: readonly Step[], proposer = deps()) => {
    const group = await createChangeProposalGroup(keyCtx, { title: 'Ceramics launch' }, proposer);
    if (!group.ok) throw new Error(group.error.message);
    const ids: string[] = [];
    for (const [operation, input] of steps) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input: input(ids.map(changeProposalReference)) }, proposer);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
      ids.push(joined.value.items.at(-1)?.id ?? '');
    }
    const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
    if (!shown.ok) throw new Error(shown.error.message);
    return shown.value;
  };

  const CERAMICS: readonly Step[] = [
    ['course.create', () => ({ name: 'Ceramics' })],
    ['lesson.create', () => ({ name: 'Clay' })],
    ['lesson.create', () => ({ name: 'Glaze' })],
    ['lesson.create', () => ({ name: 'Kiln' })],
    ['module.create', ([course, clay, glaze]) => ({ courseId: course, title: 'Basics', chapters: [{ name: 'Start', lessons: [glaze, clay] }] })],
    ['module.create', ([course, , , kiln]) => ({ courseId: course, title: 'Firing', prefix: 'Part 2', chapters: [{ name: 'Heat', lessons: [kiln] }, { name: 'Cool', lessons: [] }] })],
    ['product.create', ([course]) => ({ title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId: course }] })],
  ];

  const structureRows = async () => ({
    courses: await database.db.select().from(courses).orderBy(asc(courses.tenantId), asc(courses.id)),
    modules: await database.db.select().from(courseModules).orderBy(asc(courseModules.tenantId), asc(courseModules.id)),
    lessons: await database.db.select().from(courseLessons).orderBy(asc(courseLessons.tenantId), asc(courseLessons.id)),
  });

  it('leaves nothing behind at submission, then creates the course, lessons, modules and product together with the ids and order the review recorded', async () => {
    const before = await structureRows();
    const group = await proposeGroup(CERAMICS);
    expect(await structureRows()).toEqual(before);

    const approved = await approveChangeProposalGroup(ownerSession, { id: group.id, itemIds: group.items.map((item) => item.id) }, deps());

    if (!approved.ok) throw new Error(approved.error.message);
    expect(approved.value.status).toBe('applied');
    const [courseId, clayId, glazeId, kilnId, basicsId, firingId, packId] = approved.value.items.map((item) => item.appliedResourceId ?? '');
    const [, , , , basicsItem, firingItem] = group.items.map((item) => item.id);
    const [course] = await database.db.select().from(courses).where(and(eq(courses.tenantId, TENANT), eq(courses.id, courseId ?? '')));
    expect(course).toMatchObject({ name: 'Ceramics', publiclyVisible: false, moduleOrder: [basicsId, firingId] });
    const lessons = await database.db.select({ id: courseLessons.id, name: courseLessons.name, isPreview: courseLessons.isPreview, contents: courseLessons.contents, durationMinutes: courseLessons.durationMinutes })
      .from(courseLessons).where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.name, 'Clay')));
    expect(lessons).toEqual([{ id: clayId, name: 'Clay', isPreview: false, contents: [], durationMinutes: null }]);
    const modules = await database.db.select().from(courseModules).where(eq(courseModules.tenantId, TENANT)).orderBy(asc(courseModules.createdAt), asc(courseModules.id));
    const basics = modules.find((row) => row.id === basicsId);
    const firing = modules.find((row) => row.id === firingId);
    expect(basics).toMatchObject({
      courseIds: [courseId], title: 'Basics', prefix: null,
      chapters: [{ id: `${basicsItem}.c1`, name: 'Start', contents: [{ id: `${basicsItem}.c1.e1`, name: 'Glaze', lessonId: glazeId }, { id: `${basicsItem}.c1.e2`, name: 'Clay', lessonId: clayId }] }],
    });
    expect(firing).toMatchObject({
      courseIds: [courseId], title: 'Firing', prefix: 'Part 2',
      chapters: [{ id: `${firingItem}.c1`, name: 'Heat', contents: [{ id: `${firingItem}.c1.e1`, name: 'Kiln', lessonId: kilnId }] }, { id: `${firingItem}.c2`, name: 'Cool', contents: [] }],
    });
    const recorded = group.items[4]?.effect['chapters'];
    expect(recorded && 'after' in recorded ? recorded.after : null).toEqual([
      { id: `${basicsItem}.c1`, name: 'Start', contents: [
        { id: `${basicsItem}.c1.e1`, name: 'Glaze', lessonId: changeProposalReference(group.items[2]?.id ?? '') },
        { id: `${basicsItem}.c1.e2`, name: 'Clay', lessonId: changeProposalReference(group.items[1]?.id ?? '') },
      ] },
    ]);
    expect((await productRow(packId ?? ''))?.accessItems).toEqual([{ level: 'course', courseId }]);
    expect((await structureRows()).courses.filter((row) => row.tenantId === STUDIO)).toEqual(before.courses.filter((row) => row.tenantId === STUDIO));
  });

  it('changes no grant of an ordinary member: the member opens none of the new lessons and keeps its course, while an owner and an admin open them all', async () => {
    await database.db.insert(members).values({ id: 'member-reader', tenantId: TENANT, userId: 'user-reader', email: 'reader@example.test', createdAt: NOW }).onConflictDoNothing();
    await insertProduct('intro-pass', { type: 'digital_download' });
    await database.db.update(products).set({ accessItems: [{ level: 'course', courseId: 'course-intro' }] }).where(and(eq(products.tenantId, TENANT), eq(products.id, 'intro-pass')));
    await database.db.insert(productGrants).values({ id: 'grant-intro', tenantId: TENANT, memberId: 'member-reader', productId: 'intro-pass', source: 'manual', startsAt: NOW, createdAt: NOW });
    const grantRows = () => database.db.select().from(productGrants).where(and(eq(productGrants.tenantId, TENANT), eq(productGrants.memberId, 'member-reader')));
    const grantsBefore = await grantRows();
    const group = await proposeGroup(CERAMICS);

    const approved = await approveChangeProposalGroup(ownerSession, { id: group.id, itemIds: group.items.map((item) => item.id) }, deps());

    if (!approved.ok) throw new Error(approved.error.message);
    expect(approved.value.status).toBe('applied');
    expect(await grantRows()).toEqual(grantsBefore);
    const lessonIds = approved.value.items.slice(1, 4).map((item) => item.appliedResourceId ?? '');
    const access = {
      grants: createProductGrantRepository(database.db), courses: createCourseRepository(database.db), modules: createCourseModuleRepository(database.db),
      lessons: createCourseLessonRepository(database.db), progress: createMemberCourseProgressRepository(database.db), products: createProductRepository(database.db),
      clock: { nowIso: () => NOW },
    };
    const reader: Ctx = { identity: { ...identity('user-reader'), tenantAccess: 'member', staffRole: null, memberId: 'member-reader' } };
    for (const lessonId of lessonIds) {
      expect(await isLessonAccessible(reader, lessonId, access)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      for (const staffRole of ['owner', 'admin'] as const) {
        expect(await isLessonAccessible({ identity: { ...identity(OWNER), staffRole } }, lessonId, access)).toEqual({ ok: true, value: undefined });
      }
    }
    expect(await isLessonAccessible(reader, 'lesson-welcome', access)).toEqual({ ok: true, value: undefined });
  });

  it('creates nothing when its last item fails at approval', async () => {
    const group = await proposeGroup(CERAMICS.map(([operation, input]) => [operation, (steps) => {
      const made = input(steps);
      return operation === 'product.create' && typeof made === 'object' && made !== null ? { ...made, slug: 'taken-ceramics' } : made;
    }] as const));
    await insertProduct('taken-ceramics');
    const before = await structureRows();

    const approved = await approveChangeProposalGroup(ownerSession, { id: group.id, itemIds: group.items.map((item) => item.id) }, deps());

    expect(approved).toMatchObject({ ok: true, value: { status: 'failed' } });
    expect(await structureRows()).toEqual(before);
  });

  it('never waits for, reads or writes the rows of another workspace while it builds the course', async () => {
    const holder = await connectedClient(5_000);
    try {
      const before = await structureRows();
      await holder.query('begin');
      try {
        await holder.query("set local lock_timeout = '2s'");
        await holder.query('select id from courses where tenant_id = $1 for update', [STUDIO]);
        await holder.query('select id from course_modules where tenant_id = $1 for update', [STUDIO]);
        await holder.query('select id from course_lessons where tenant_id = $1 for update', [STUDIO]);
        const seen = await database.db.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '2s'`);
          const structure = createCourseStructureRepository(tx);
          return {
            lessons: await structure.lessonShells(TENANT, ['lesson-studio']),
            module: await structure.moduleShell(TENANT, 'module-studio'),
            order: await structure.storedModuleOrder(TENANT, 'course-studio'),
            appended: await structure.insertModuleInCourse(TENANT, 'course-studio', {
              id: 'module-studio-copy', tenantId: TENANT, courseIds: ['course-studio'], title: 'Copy', prefix: null, name: 'Copy', chapters: [], legacyId: null, createdAt: NOW,
            }),
          };
        });
        expect(seen).toEqual({ lessons: [], module: null, order: null, appended: false });
        const bounded = deps(database.db, { lockWaitMs: 2_000 });
        const group = await proposeGroup(CERAMICS, bounded);
        const approved = await approveChangeProposalGroup(ownerSession, { id: group.id, itemIds: group.items.map((item) => item.id) }, bounded);
        expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
      } finally {
        await holder.query('rollback');
      }
      const studio = <T extends { tenantId: string }>(rows: readonly T[]) => rows.filter((row) => row.tenantId === STUDIO);
      const after = await structureRows();
      expect({ courses: studio(after.courses), modules: studio(after.modules), lessons: studio(after.lessons) })
        .toEqual({ courses: studio(before.courses), modules: studio(before.modules), lessons: studio(before.lessons) });
    } finally {
      await holder.end();
    }
  });

  it('refuses a stored module or course order whose JSON does not hold the shape the course reader requires', async () => {
    await database.db.insert(courses).values({ id: 'course-malformed', tenantId: TENANT, name: 'Malformed', description: '', createdAt: NOW });
    try {
      await database.db.execute(sql`update courses set module_order = '["module-a", 2]'::jsonb where tenant_id = ${TENANT} and id = 'course-malformed'`);
      await database.db.execute(sql`insert into course_modules (id, tenant_id, course_ids, title, chapters, created_at) values
        ('module-malformed-ids', ${TENANT}, '"course-malformed"'::jsonb, 'Ids', '[]'::jsonb, ${NOW}),
        ('module-malformed-chapters', ${TENANT}, '["course-malformed"]'::jsonb, 'Chapters', '[{"id":"c1","name":" ","contents":[]}]'::jsonb, ${NOW}),
        ('module-malformed-extra', ${TENANT}, '["course-malformed"]'::jsonb, 'Extra', '[{"id":"c1","name":"Start","contents":[],"kilnNote":"glaze-batch-417"}]'::jsonb, ${NOW})`);
      const structure = createCourseStructureRepository(database.db);
      const reads = [
        () => structure.storedModuleOrder(TENANT, 'course-malformed'),
        ...['module-malformed-ids', 'module-malformed-chapters', 'module-malformed-extra'].map((id) => () => structure.moduleShell(TENANT, id)),
      ];

      for (const read of reads) {
        const thrown = await read().then(() => null, (error: unknown) => error);
        if (!(thrown instanceof Error)) throw new Error('A malformed stored structure was read');
        expect({ message: thrown.message, cause: thrown.cause }).toEqual({ message: 'A stored course structure does not hold the shape the course reader requires', cause: undefined });
        expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toMatch(/kilnNote|glaze-batch-417|module-a/);
      }
    } finally {
      await database.db.delete(courseModules).where(and(eq(courseModules.tenantId, TENANT), inArray(courseModules.id, ['module-malformed-ids', 'module-malformed-chapters', 'module-malformed-extra'])));
      await database.db.delete(courses).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'course-malformed')));
    }
  });
});

describe('approving course reach proposals over the database', () => {
  const OTHER = 't-change-proposal-approve-reach-other';

  beforeAll(async () => {
    await database.db.insert(tenants).values({ id: OTHER, slug: 'akademia', name: 'Akademia', createdAt: NOW });
  });

  const courseRow = async (id: string, tenantId = TENANT) =>
    (await database.db.select().from(courses).where(and(eq(courses.tenantId, tenantId), eq(courses.id, id))))[0];

  const contentVersion = async () => (await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.contentVersion;

  const versionsOf = async (entityId: string, tenantId = TENANT) => database.db.select({ createdBy: entityVersions.createdBy }).from(entityVersions)
    .where(and(eq(entityVersions.tenantId, tenantId), eq(entityVersions.entityId, entityId)));

  const storedEffect = async (id: string) =>
    (await database.db.select({ effect: changeProposals.effect }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.effect;

  const seedReachCourse = async (id: string, values: { name?: string; salesUrl?: string; publiclyVisible?: boolean; tenantId?: string } = {}) => {
    const tenantId = values.tenantId ?? TENANT;
    await database.db.insert(courses).values({
      id, tenantId, name: values.name ?? `Course ${id}`, description: 'Kept', salesUrl: values.salesUrl ?? null,
      publiclyVisible: values.publiclyVisible ?? false, moduleOrder: [`${id}-module`], createdAt: NOW,
    });
    await database.db.insert(courseLessons).values([
      { id: `${id}-preview`, tenantId, name: `Preview of ${id}`, isPreview: true, createdAt: NOW },
      { id: `${id}-paid`, tenantId, name: `Paid lesson of ${id}`, createdAt: NOW },
    ]);
    await database.db.insert(courseModules).values({
      id: `${id}-module`, tenantId, courseIds: [id], title: `Module of ${id}`, createdAt: NOW,
      chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: [
        { id: `${id}-content-preview`, lessonId: `${id}-preview`, name: 'Preview' },
        { id: `${id}-content-paid`, lessonId: `${id}-paid`, name: 'Paid' },
      ] }],
    });
  };

  const placeModule = async (id: string, courseIds: string[], lessonIds: string[], tenantId = TENANT, writer: Db = database.db) => {
    await writer.insert(courseModules).values({
      id, tenantId, courseIds, title: `Module ${id}`, createdAt: NOW,
      chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId, index) => ({ id: `${id}-content-${String(index)}`, lessonId, name: lessonId })) }],
    });
  };

  const rawColumns = async (id: string, without: readonly string[], tenantId = TENANT) => {
    const client = await connectedClient();
    try {
      const found = await client.query<{ rest: string }>('select (to_jsonb(c) - $3::text[])::text as rest from courses c where tenant_id = $1 and id = $2', [tenantId, id, without]);
      return found.rows[0]?.rest;
    } finally {
      await client.end();
    }
  };

  it('writes only the visibility, keeping a stored name and a sales address the URL parser would rewrite byte for byte, with one version and one content version bump', async () => {
    await seedReachCourse('reach-open', { name: '  Spaced name  ', salesUrl: 'https://ACME.example.test/a/./b/../Kept?x=1' });
    const before = await rawColumns('reach-open', ['publicly_visible']);
    const id = await submit('course.update', { id: 'reach-open', publiclyVisible: true });
    expect(await storedEffect(id)).toEqual({
      publiclyVisible: { before: false, after: true },
      archived: { before: false, after: false },
      salesUrl: { before: 'https://ACME.example.test/a/./b/../Kept?x=1', after: 'https://ACME.example.test/a/./b/../Kept?x=1' },
      placedModuleIds: { before: ['reach-open-module'], after: ['reach-open-module'] },
      previewLessonIds: { before: ['reach-open-preview'], after: ['reach-open-preview'] },
      previewsOpenElsewhere: { before: [], after: [] },
    });
    const versionBefore = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'reach-open' } });

    expect(await courseRow('reach-open')).toMatchObject({ publiclyVisible: true, name: '  Spaced name  ', salesUrl: 'https://ACME.example.test/a/./b/../Kept?x=1' });
    expect(await rawColumns('reach-open', ['publicly_visible'])).toBe(before);
    expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
    expect(await versionsOf('reach-open')).toEqual([{ createdBy: OWNER }]);
  });

  it('writes a name together with the visibility, every other column byte for byte', async () => {
    await seedReachCourse('reach-joint', { name: 'Joint', salesUrl: 'https://acme.example.test/Joint?x=%41' });
    const before = await rawColumns('reach-joint', ['publicly_visible', 'name']);
    const id = await submit('course.update', { id: 'reach-joint', name: 'Joint, renamed', publiclyVisible: true });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await courseRow('reach-joint')).toMatchObject({ name: 'Joint, renamed', publiclyVisible: true });
    expect(await rawColumns('reach-joint', ['publicly_visible', 'name'])).toBe(before);
  });

  it.each([
    ['a module was placed in the course', async (courseId: string) => { await placeModule(`${courseId}-late`, [courseId], []); }],
    ['the course was archived', async (courseId: string) => {
      await database.db.update(courses).set({ archivedAt: NOW }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, courseId)));
    }],
    ['its stored address changed only in spelling', async (courseId: string) => {
      await database.db.update(courses).set({ salesUrl: 'https://ACME.example.test/kept' }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, courseId)));
    }],
    ['a placed lesson became a preview', async (courseId: string) => {
      await database.db.update(courseLessons).set({ isPreview: true }).where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.id, `${courseId}-paid`)));
    }],
    ['the last other public course placing its preview was archived', async (courseId: string) => {
      await database.db.update(courses).set({ archivedAt: NOW }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, `${courseId}-holder`)));
    }],
  ])('ends stale, writing nothing, when %s before the approval took its locks', async (_label, move) => {
    const courseId = `reach-moved-${String(++sequence)}`;
    await seedReachCourse(courseId, { salesUrl: 'https://acme.example.test/kept' });
    await database.db.insert(courses).values({ id: `${courseId}-holder`, tenantId: TENANT, name: 'Holder', description: '', publiclyVisible: true, createdAt: NOW });
    await placeModule(`${courseId}-holder-module`, [`${courseId}-holder`], [`${courseId}-preview`]);
    const id = await submit('course.update', { id: courseId, publiclyVisible: true, salesUrl: 'https://acme.example.test/new' });
    await move(courseId);
    const moved = await rawColumns(courseId, []);

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await rawColumns(courseId, [])).toBe(moved);
    expect(moved).toBeDefined();
    expect(await versionsOf(courseId)).toEqual([]);
  });

  it('still applies after only the text of the course, a placed module and a preview lesson changed', async () => {
    await seedReachCourse('reach-text');
    const id = await submit('course.update', { id: 'reach-text', publiclyVisible: true });
    await database.db.update(courses).set({ description: 'Rewritten', imageUrl: '/covers/new.png' }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'reach-text')));
    await database.db.update(courseModules).set({ title: 'Renamed module' }).where(and(eq(courseModules.tenantId, TENANT), eq(courseModules.id, 'reach-text-module')));
    await database.db.update(courseLessons).set({ name: 'Renamed preview', contents: [{ type: 'html', html: '<p>New</p>' }] })
      .where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.id, 'reach-text-preview')));
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await courseRow('reach-text')).toMatchObject({ publiclyVisible: true, description: 'Rewritten', imageUrl: '/covers/new.png' });
  });

  it('orders kept ids by code units and lists a lesson two modules place once, reading only its own workspace', async () => {
    await database.db.insert(courses).values({ id: 'reach-order', tenantId: TENANT, name: 'Order', description: '', createdAt: NOW });
    await database.db.insert(courseLessons).values([
      { id: 'reach-order-x#', tenantId: TENANT, name: 'Hash', isPreview: true, createdAt: NOW },
      { id: 'reach-order-x"', tenantId: TENANT, name: 'Quote', isPreview: true, createdAt: NOW },
    ]);
    await placeModule('reach-order-a#', ['reach-order'], ['reach-order-x#', 'reach-order-x"']);
    await placeModule('reach-order-a"', ['reach-order'], ['reach-order-x#', 'reach-order-x#']);
    const id = await submit('course.update', { id: 'reach-order', publiclyVisible: true });
    expect(await storedEffect(id)).toMatchObject({
      placedModuleIds: { before: ['reach-order-a"', 'reach-order-a#'], after: ['reach-order-a"', 'reach-order-a#'] },
      previewLessonIds: { before: ['reach-order-x"', 'reach-order-x#'], after: ['reach-order-x"', 'reach-order-x#'] },
    });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
  });

  it('records only modules and lessons of its own workspace, and a preview another public course of its own workspace keeps open, for an update, an archive and a restore', async () => {
    await seedReachCourse('reach-twin');
    await seedReachCourse('reach-twin', { tenantId: OTHER, publiclyVisible: true });
    await placeModule('reach-twin-foreign-extra', ['reach-twin'], ['reach-twin-paid'], OTHER);
    await database.db.update(courseLessons).set({ isPreview: true }).where(and(eq(courseLessons.tenantId, OTHER), eq(courseLessons.id, 'reach-twin-paid')));
    await database.db.insert(courses).values([
      { id: 'reach-holder', tenantId: TENANT, name: 'Holder', description: '', publiclyVisible: true, createdAt: NOW },
      { id: 'reach-foreign-holder', tenantId: OTHER, name: 'Foreign holder', description: '', publiclyVisible: true, createdAt: NOW },
    ]);
    await placeModule('reach-holder-module', ['reach-holder'], ['reach-twin-preview']);
    await placeModule('reach-foreign-holder-module', ['reach-foreign-holder'], ['reach-twin-paid', 'reach-twin-preview'], OTHER);
    const otherBefore = await rawColumns('reach-twin', [], OTHER);
    const twinFacts = {
      previewLessonIds: { before: ['reach-twin-preview'], after: ['reach-twin-preview'] },
      previewsOpenElsewhere: { before: ['reach-twin-preview'], after: ['reach-twin-preview'] },
    };

    const opening = await submit('course.update', { id: 'reach-twin', publiclyVisible: true });
    expect(await storedEffect(opening)).toEqual({
      publiclyVisible: { before: false, after: true }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
      placedModuleIds: { before: ['reach-twin-module'], after: ['reach-twin-module'] }, ...twinFacts,
    });
    expect(await approve(opening)).toMatchObject({ ok: true, value: { status: 'applied' } });
    const archiving = await submit('course.archive', { courseId: 'reach-twin' });
    expect(await storedEffect(archiving)).toEqual({ archived: { before: false, after: true }, publiclyVisible: { before: true, after: true }, ...twinFacts });
    expect(await approve(archiving)).toMatchObject({ ok: true, value: { status: 'applied' } });
    const restoring = await submit('course.restore', { courseId: 'reach-twin' });
    expect(await storedEffect(restoring)).toMatchObject({ archived: { before: true, after: false }, placedModuleIds: { before: ['reach-twin-module'], after: ['reach-twin-module'] }, ...twinFacts });
    expect(await approve(restoring)).toMatchObject({ ok: true, value: { status: 'applied' } });

    expect(await courseRow('reach-twin')).toMatchObject({ publiclyVisible: true, archivedAt: null });
    expect(await rawColumns('reach-twin', [], OTHER)).toBe(otherBefore);
    expect(await database.db.select().from(entityVersions).where(eq(entityVersions.tenantId, OTHER))).toEqual([]);
  });

  it('refuses an archive while a product names the course and fails one whose product started naming it after submission, naming no product', async () => {
    await seedReachCourse('reach-named');
    const id = await submit('course.archive', { courseId: 'reach-named' });
    await database.db.update(products).set({ accessItems: [{ level: 'course', courseId: 'reach-named' }] }).where(and(eq(products.tenantId, TENANT), eq(products.id, 'draft')));
    const approved = await approve(id);
    expect(approved).toMatchObject({ ok: true, value: { status: 'failed', failureCode: 'validation' } });
    expect(JSON.stringify(approved)).not.toContain('Title of draft');
    expect(await courseRow('reach-named')).toMatchObject({ archivedAt: null });
    const refused = await submitChangeProposal(keyCtx, { operation: 'course.archive', input: { courseId: 'reach-named' } }, deps());
    expect(refused).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(JSON.stringify(refused)).not.toContain('Title of draft');
  });

  it('refuses an address-only update over the module or placement bound with the cap answer, and ends one stale with the note once the course grew past it', async () => {
    expect(CHANGE_PROPOSAL_COURSE_REACH_LIMITS).toEqual({ placedModules: 200, lessonPlacements: 2_000 });
    await database.db.insert(courses).values([
      { id: 'reach-crowded', tenantId: TENANT, name: 'Crowded', description: '', createdAt: NOW },
      { id: 'reach-growing', tenantId: TENANT, name: 'Growing', description: '', createdAt: NOW },
    ]);
    const crowd = (courseId: string, count: number) => database.db.insert(courseModules).values(Array.from({ length: count }, (_value, index) => ({
      id: `${courseId}-${String(index).padStart(3, '0')}`, tenantId: TENANT, courseIds: [courseId], title: 'Crowd', chapters: [], createdAt: NOW,
    })));
    await crowd('reach-crowded', 201);
    const refused = await submitChangeProposal(keyCtx, { operation: 'course.update', input: { id: 'reach-crowded', salesUrl: 'https://acme.example.test/crowded' } }, deps());
    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'course_reach_size' } } });
    await database.db.insert(courses).values({ id: 'reach-placements', tenantId: TENANT, name: 'Placements', description: '', createdAt: NOW });
    await placeModule('reach-placements-module', ['reach-placements'], Array.from({ length: 2_001 }, () => 'reach-placements-lesson'));
    const placements = await submitChangeProposal(keyCtx, { operation: 'course.update', input: { id: 'reach-placements', salesUrl: 'https://acme.example.test/placements' } }, deps());
    expect(placements).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'course_reach_size' } } });

    await crowd('reach-growing', 200);
    const id = await submit('course.update', { id: 'reach-growing', salesUrl: 'https://acme.example.test/growing' });
    await database.db.insert(courseModules).values({ id: 'reach-growing-late', tenantId: TENANT, courseIds: ['reach-growing'], title: 'Late', chapters: [], createdAt: NOW });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await courseRow('reach-growing')).toMatchObject({ salesUrl: null });
    const shown = await getChangeProposal(ownerSession, { id }, deps());
    expect(shown).toMatchObject({ ok: true, value: { events: expect.arrayContaining([expect.objectContaining({ kind: 'stale', note: CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE })]) } });
  }, 30_000);

  it('counts the placements of the rows it locks: 200 modules holding 2,000 placements pass, one more of either and a module far over the bound answer the cap', async () => {
    const seedBound = async (courseId: string, modules: number, placementsEach: (index: number) => number) => {
      await database.db.insert(courses).values({ id: courseId, tenantId: TENANT, name: 'Bound', description: '', createdAt: NOW });
      await database.db.insert(courseModules).values(Array.from({ length: modules }, (_value, index) => ({
        id: `${courseId}-${String(index).padStart(3, '0')}`, tenantId: TENANT, courseIds: [courseId], title: 'Bound', createdAt: NOW,
        chapters: [{ id: `${courseId}-chapter-${String(index)}`, name: 'Chapter', contents: Array.from({ length: placementsEach(index) }, (_entry, at) => ({
          id: `${courseId}-content-${String(index)}-${String(at)}`, lessonId: `${courseId}-lesson-${String(at)}`, name: 'Lesson',
        })) }],
      })));
    };
    const propose = (courseId: string) => submitChangeProposal(keyCtx, { operation: 'course.update', input: { id: courseId, publiclyVisible: true } }, deps());
    const cap = { ok: false, error: { code: 'conflict', details: { changeProposalCap: 'course_reach_size' } } };
    await seedBound('reach-bound-exact', 200, () => 10);
    expect(await propose('reach-bound-exact')).toMatchObject({ ok: true });
    await seedBound('reach-bound-placement', 200, (index) => (index === 0 ? 11 : 10));
    expect(await propose('reach-bound-placement')).toMatchObject(cap);
    await seedBound('reach-bound-module', 201, () => 0);
    expect(await propose('reach-bound-module')).toMatchObject(cap);
    await seedBound('reach-bound-far', 1, () => 20_000);
    expect(await propose('reach-bound-far')).toMatchObject(cap);
  }, 60_000);

  it('rolls back the write of an earlier reach item when a later item of the group no longer applies', async () => {
    await seedReachCourse('reach-group-first');
    await seedReachCourse('reach-group-second', { publiclyVisible: true });
    const proposer = deps();
    const group = await createChangeProposalGroup(keyCtx, { title: 'Two courses' }, proposer);
    if (!group.ok) throw new Error(group.error.message);
    for (const [operation, input] of [
      ['course.update', { id: 'reach-group-first', publiclyVisible: true }],
      ['course.archive', { courseId: 'reach-group-second' }],
    ] as const) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input }, proposer);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
    }
    await database.db.insert(courseLessons).values({ id: 'reach-group-second-extra', tenantId: TENANT, name: 'Extra preview', isPreview: true, createdAt: NOW });
    await placeModule('reach-group-second-late', ['reach-group-second'], ['reach-group-second-extra']);
    const versionBefore = await contentVersion();
    const firstBefore = await rawColumns('reach-group-first', []);
    const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
    if (!shown.ok) throw new Error(shown.error.message);

    const approved = await approveChangeProposalGroup(ownerSession, { id: group.value.id, itemIds: shown.value.items.map((item) => item.id) }, deps());

    expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await rawColumns('reach-group-first', [])).toBe(firstBefore);
    expect(await versionsOf('reach-group-first')).toEqual([]);
    expect(await contentVersion()).toBe(versionBefore);
  });

  let boundedDb: Db;

  beforeAll(async () => {
    const url = new URL(database.url);
    url.searchParams.set('options', '-c lock_timeout=5s');
    boundedDb = createDb('node-postgres', url.toString());
    const check = new pg.Client({ connectionString: url.toString() });
    await check.connect();
    try {
      expect((await check.query<{ lock_timeout: string }>('show lock_timeout')).rows).toEqual([{ lock_timeout: '5s' }]);
    } finally {
      await check.end();
    }
  });

  afterAll(async () => { await closeDb(boundedDb); });

  const liveDeps = () => {
    const unused = (): never => { throw new Error('Not used by these course writes'); };
    const db = boundedDb;
    return {
      courses: createCourseRepository(db),
      modules: createCourseModuleRepository(db),
      lessons: createCourseLessonRepository(db),
      products: createProductRepository(db),
      progress: createMemberCourseProgressRepository(db),
      attachments: createLessonAttachmentRepository(db),
      courseWrites: createCourseWriteTransaction(db),
      storage: { ...storage, delete: unused },
      secretResolver: { resolve: unused },
      logger: { error: unused },
      ids: { nextId: () => `reach-live-${String(++sequence)}` },
      clock: { nowIso: () => NOW },
    };
  };

  const backendPid = async (client: pg.Client): Promise<number> => (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid ?? 0;

  const sessionsBlockedBy = async (observer: pg.Client, blocker: number): Promise<number[]> => {
    await observer.query('select pg_stat_clear_snapshot()');
    const found = await observer.query<{ pid: number }>(
      'select pid from pg_stat_activity where datname = current_database() and $1 = any(pg_blocking_pids(pid)) order by pid',
      [blocker],
    );
    return found.rows.map((row) => row.pid);
  };

  const untilBlockedBy = async (observer: pg.Client, blocker: number, count = 1): Promise<number[]> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const blocked = await sessionsBlockedBy(observer, blocker);
      if (blocked.length >= count) return blocked;
      if (Date.now() > deadline) throw new Error(`Fewer than ${String(count)} sessions waited on session ${String(blocker)}`);
    }
  };

  const holdingRow = async <T>(statement: string, params: readonly unknown[], whileHeld: (holder: pg.Client, holderPid: number, observer: pg.Client) => Promise<T>): Promise<T> => {
    const holder = await connectedClient();
    try {
      const observer = await connectedClient();
      try {
        await holder.query('begin');
        await holder.query("set local lock_timeout = '5s'");
        await holder.query(statement, [...params]);
        return await whileHeld(holder, await backendPid(holder), observer);
      } finally {
        await holder.query('rollback');
        await observer.end();
      }
    } finally {
      await holder.end();
    }
  };

  const approvalDeps = (clock = { nowIso: () => NOW }) => ({
    ...deps(),
    clock,
    changeProposalTransaction: createChangeProposalTransaction(database.db, { error: vi.fn<(message: string) => void>() }, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto), { lockWaitMs: 10_000, approvalStatementMs: 15_000 }),
  });

  const approveHeld = (id: string, clock?: { nowIso: () => string }) => approveChangeProposal(ownerSession, { id }, approvalDeps(clock));

  const settle = <T>(started: Promise<T>): Promise<T | 'rejected'> => started.then((value) => value, () => 'rejected' as const);

  type Start = <S>(work: () => Promise<S>) => Promise<S | 'rejected'>;

  const startedWork = () => {
    const started: Array<Promise<unknown>> = [];
    const start: Start = (work) => {
      const settled = settle(work());
      started.push(settled);
      return settled;
    };
    return { start, settled: () => Promise.all(started) };
  };

  const whileApprovalHolds = async <T>(id: string, whileHeld: (approvalPid: number, observer: pg.Client, start: Start) => Promise<T>) => {
    const work = startedWork();
    try {
      let approving: Promise<unknown> = Promise.resolve(null);
      const result = await holdingRow('select id from tenants where id = $1 for no key update', [TENANT], async (_holder, barrierPid, observer) => {
        approving = work.start(() => approveHeld(id));
        const [approvalPid] = await untilBlockedBy(observer, barrierPid);
        return whileHeld(approvalPid ?? 0, observer, work.start);
      });
      return { result, approved: await approving };
    } finally {
      await work.settled();
    }
  };

  const LOCK_NOT_AVAILABLE = '55P03';

  const probeOn = (probe: pg.Client) => async (statement: string, params: readonly unknown[]): Promise<'free' | 'held'> => {
    await probe.query('begin');
    try {
      const selected = await probe.query(statement, [...params]);
      if (selected.rowCount !== 1) throw new Error(`The probe selected ${String(selected.rowCount)} rows: ${statement}`);
      return 'free';
    } catch (error: unknown) {
      if (error instanceof pg.DatabaseError && error.code === LOCK_NOT_AVAILABLE) return 'held';
      throw error;
    } finally {
      await probe.query('rollback');
    }
  };

  const staff = { identity: identity(OWNER) };

  it.each([
    ['an editor save of the course', (courseId: string) => updateCourse(staff, { id: courseId, description: 'Saved while held' }, liveDeps())],
    ['an attach of a module to the course', (courseId: string) => attachModuleToCourse(staff, { courseId, moduleId: `${courseId}-spare` }, liveDeps())],
    ['a detach of a module from the course', (courseId: string) => detachModuleFromCourse(staff, { courseId, moduleId: `${courseId}-module` }, liveDeps())],
    ['an edit of a module placed in the course', (courseId: string) => updateModule(staff, { id: `${courseId}-module`, title: 'Edited while held' }, liveDeps())],
  ])('makes %s wait for an approval that holds its locks after its comparison, then lets it commit', async (_label, write) => {
    const courseId = `reach-held-${String(++sequence)}`;
    await seedReachCourse(courseId);
    await database.db.insert(courseModules).values({ id: `${courseId}-spare`, tenantId: TENANT, courseIds: [], title: 'Spare', chapters: [], createdAt: NOW });
    const id = await submit('course.update', { id: courseId, publiclyVisible: true });
    let writing: Promise<unknown> = Promise.resolve(null);
    const { approved } = await whileApprovalHolds(id, async (approvalPid, observer, start) => {
      writing = start<unknown>(() => write(courseId));
      expect(await untilBlockedBy(observer, approvalPid)).toHaveLength(1);
    });
    expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await writing).toMatchObject({ ok: true });
    expect(await courseRow(courseId)).toMatchObject({ publiclyVisible: true });
  }, 30_000);

  it('lets a preview flag change of a placed lesson commit past an approval that holds its locks, which counts it as made after the approval', async () => {
    await seedReachCourse('reach-preview');
    const id = await submit('course.update', { id: 'reach-preview', publiclyVisible: true });
    let flipping: Promise<unknown> = Promise.resolve(null);
    const { approved } = await whileApprovalHolds(id, async (_approvalPid, observer, start) => {
      flipping = start(() => updateLesson(staff, { id: 'reach-preview-preview', isPreview: false }, liveDeps()));
      const deadline = Date.now() + 10_000;
      for (;;) {
        const flag = await observer.query<{ is_preview: boolean }>('select is_preview from course_lessons where tenant_id = $1 and id = $2', [TENANT, 'reach-preview-preview']);
        if (flag.rows[0]?.is_preview === false) break;
        if (Date.now() > deadline) throw new Error('The preview flag change did not commit while the approval held its locks');
      }
    });
    expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await flipping).toMatchObject({ ok: true, value: { isPreview: false } });
  }, 30_000);

  it('holds the course row exclusively and the placed modules shared, locks no product, and takes no lock of another workspace while it holds', async () => {
    await seedReachCourse('reach-modes');
    await seedReachCourse('reach-modes', { tenantId: OTHER });
    const id = await submit('course.update', { id: 'reach-modes', publiclyVisible: true });
    const probes = await whileApprovalHolds(id, async () => {
      const probe = await connectedClient();
      const attempt = probeOn(probe);
      try {
        return {
          courseShared: await attempt('select id from courses where tenant_id = $1 and id = $2 for key share nowait', [TENANT, 'reach-modes']),
          courseExclusive: await attempt('select id from courses where tenant_id = $1 and id = $2 for share nowait', [TENANT, 'reach-modes']),
          moduleShared: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for share nowait', [TENANT, 'reach-modes-module']),
          moduleExclusive: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'reach-modes-module']),
          product: await attempt('select id from products where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'draft']),
          lesson: await attempt('select id from course_lessons where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'reach-modes-preview']),
          foreignCourse: await attempt('select id from courses where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'reach-modes']),
          foreignModule: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'reach-modes-module']),
        };
      } finally {
        await probe.end();
      }
    });
    expect(probes.result).toEqual({
      courseShared: 'held', courseExclusive: 'held', moduleShared: 'free', moduleExclusive: 'held', product: 'free', lesson: 'free', foreignCourse: 'free', foreignModule: 'free',
    });
    expect(probes.approved).toMatchObject({ ok: true, value: { status: 'applied' } });
  }, 30_000);

  it.each([
    ['the lower id is held, the higher one stays free', 'a', 'b', 'free'],
    ['the higher id is held, the lower one is already shared', 'b', 'a', 'held'],
  ] as const)('shares two placed modules in id order: when %s', async (_label, held, other, expected) => {
    const courseId = `reach-order-held-${String(++sequence)}`;
    await database.db.insert(courses).values({ id: courseId, tenantId: TENANT, name: 'Two modules', description: '', createdAt: NOW });
    await placeModule(`${courseId}-b`, [courseId], []);
    await placeModule(`${courseId}-a`, [courseId], []);
    const id = await submit('course.update', { id: courseId, publiclyVisible: true });
    const work = startedWork();
    try {
      const { approving, probed } = await holdingRow('select id from course_modules where tenant_id = $1 and id = $2 for update', [TENANT, `${courseId}-${held}`], async (_holder, holderPid, observer) => {
        const started = work.start(() => approveHeld(id));
        await untilBlockedBy(observer, holderPid);
        const probe = await connectedClient();
        try {
          return { approving: started, probed: await probeOn(probe)('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [TENANT, `${courseId}-${other}`]) };
        } finally {
          await probe.end();
        }
      });
      expect(probed).toBe(expected);
      expect(await approving).toMatchObject({ ok: true, value: { status: 'applied' } });
    } finally {
      await work.settled();
    }
  }, 30_000);

  it('records the expiry, writing nothing, when the proposal expires while the approval waits for a placed module row', async () => {
    await seedReachCourse('reach-expiring');
    const id = await submit('course.update', { id: 'reach-expiring', publiclyVisible: true });
    const before = await rawColumns('reach-expiring', []);
    const versionBefore = await contentVersion();
    const expiry = changeProposalExpiresAt(NOW);
    let current = NOW;
    const work = startedWork();
    try {
      const approved = await holdingRow('select id from course_modules where tenant_id = $1 and id = $2 for update', [TENANT, 'reach-expiring-module'], async (holder, holderPid, observer) => {
        const approving = work.start(() => approveHeld(id, { nowIso: () => current }));
        await untilBlockedBy(observer, holderPid);
        current = expiry;
        await holder.query('rollback');
        return approving;
      });
      expect(approved).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalStatus: 'expired' } } });
    } finally {
      await work.settled();
    }
    expect(await rawColumns('reach-expiring', [])).toBe(before);
    expect(await versionsOf('reach-expiring')).toEqual([]);
    expect(await contentVersion()).toBe(versionBefore);
    expect(await statusOf(id)).toBe('pending');
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:expired']);
  }, 30_000);

  it('waits for a live writer holding the course row and compares what it committed', async () => {
    await seedReachCourse('reach-course-held');
    const id = await submit('course.update', { id: 'reach-course-held', publiclyVisible: true });
    const work = startedWork();
    try {
      const approved = await holdingRow('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'reach-course-held'], async (holder, holderPid, observer) => {
        const approving = work.start(() => approveHeld(id));
        await untilBlockedBy(observer, holderPid);
        await holder.query('update courses set archived_at = now() where tenant_id = $1 and id = $2', [TENANT, 'reach-course-held']);
        await holder.query('commit');
        return approving;
      });
      expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
    } finally {
      await work.settled();
    }
    expect(await courseRow('reach-course-held')).toMatchObject({ publiclyVisible: false });
  }, 30_000);

  it('waits for a live writer holding a placed module row and compares the placement it committed', async () => {
    await seedReachCourse('reach-module-held');
    const id = await submit('course.update', { id: 'reach-module-held', publiclyVisible: true });
    const work = startedWork();
    try {
      const approved = await holdingRow('select id from course_modules where tenant_id = $1 and id = $2 for update', [TENANT, 'reach-module-held-module'], async (holder, holderPid, observer) => {
        const approving = work.start(() => approveHeld(id));
        await untilBlockedBy(observer, holderPid);
        await holder.query(`update course_modules set course_ids = '[]'::jsonb where tenant_id = $1 and id = $2`, [TENANT, 'reach-module-held-module']);
        await holder.query('commit');
        return approving;
      });
      expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
    } finally {
      await work.settled();
    }
    expect(await courseRow('reach-module-held')).toMatchObject({ publiclyVisible: false });
  }, 30_000);

  it('compares only the modules its lock statement returned, never one placed in the course while that statement waited', async () => {
    await seedReachCourse('reach-late-module');
    const id = await submit('course.update', { id: 'reach-late-module', publiclyVisible: true });
    const work = startedWork();
    try {
      const approved = await holdingRow('select id from course_modules where tenant_id = $1 and id = $2 for update', [TENANT, 'reach-late-module-module'], async (holder, holderPid, observer) => {
        const approving = work.start(() => approveHeld(id));
        await untilBlockedBy(observer, holderPid);
        expect(await work.start(() => placeModule('reach-late-module-late', ['reach-late-module'], ['reach-late-module-paid'], TENANT, boundedDb))).toBeUndefined();
        await holder.query('rollback');
        return approving;
      });
      expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    } finally {
      await work.settled();
    }
    expect(await storedEffect(id)).toMatchObject({ placedModuleIds: { before: ['reach-late-module-module'], after: ['reach-late-module-module'] } });
  }, 30_000);

  describe('lesson and module renames', () => {
    const lessonRow = async (id: string, tenantId = TENANT) =>
      (await database.db.select().from(courseLessons).where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id))))[0];

    const moduleRow = async (id: string, tenantId = TENANT) =>
      (await database.db.select().from(courseModules).where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id))))[0];

    it('renames a lesson with one version by the owner, keeps the stored chapter entry name and bumps the content version only for a preview', async () => {
      await seedReachCourse('rename-lesson');
      const versionBefore = await contentVersion();
      const paid = await submit('lesson.update', { id: 'rename-lesson-paid', name: 'Glaze' });
      expect(await approve(paid)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await lessonRow('rename-lesson-paid')).toMatchObject({ name: 'Glaze', isPreview: false });
      expect(await versionsOf('rename-lesson-paid')).toEqual([{ createdBy: OWNER }]);
      expect(await contentVersion()).toBe(versionBefore);
      expect(await storedEffect(paid)).toEqual({ name: { before: 'Paid lesson of rename-lesson', after: 'Glaze' } });

      const preview = await submit('lesson.update', { id: 'rename-lesson-preview', name: 'Kiln' });
      expect(await approve(preview)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await lessonRow('rename-lesson-preview')).toMatchObject({ name: 'Kiln' });
      expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
      expect((await moduleRow('rename-lesson-module'))?.chapters[0]?.contents.map(({ name }) => name)).toEqual(['Preview', 'Paid']);
    });

    it('writes only the named module columns, removes a prefix with null and records one version per approval', async () => {
      await seedReachCourse('rename-module');
      const titled = await submit('module.update', { id: 'rename-module-module', title: 'Firing', prefix: 'Part 1' });
      expect(await approve(titled)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await moduleRow('rename-module-module')).toMatchObject({ title: 'Firing', prefix: 'Part 1', courseIds: ['rename-module'] });
      const removed = await submit('module.update', { id: 'rename-module-module', prefix: null });
      expect(await storedEffect(removed)).toEqual({ title: { before: 'Firing', after: 'Firing' }, prefix: { before: 'Part 1', after: null } });
      expect(await approve(removed)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await moduleRow('rename-module-module')).toMatchObject({ title: 'Firing', prefix: null });
      expect(await versionsOf('rename-module-module')).toEqual([{ createdBy: OWNER }, { createdBy: OWNER }]);
    });

    it('refuses an id of another workspace at submission and never reads, locks or writes its row at approval', async () => {
      await seedReachCourse('rename-other', { tenantId: OTHER });
      const refused = await submitChangeProposal(keyCtx, { operation: 'lesson.update', input: { id: 'rename-other-paid', name: 'Glaze' } }, deps());
      expect(refused).toMatchObject({ ok: false, error: { code: 'not_found' } });

      await seedReachCourse('rename-other');
      const id = await submit('lesson.update', { id: 'rename-other-paid', name: 'Glaze' });
      const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [OTHER, 'rename-other-paid'], async () => approveHeld(id));
      expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await lessonRow('rename-other-paid', OTHER)).toMatchObject({ name: 'Paid lesson of rename-other' });
      expect(await versionsOf('rename-other-paid', OTHER)).toEqual([]);
    }, 30_000);

    it('ends stale with nothing written when the lesson is gone at approval', async () => {
      await seedReachCourse('rename-gone');
      const id = await submit('lesson.update', { id: 'rename-gone-paid', name: 'Glaze' });
      await database.db.delete(courseLessons).where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.id, 'rename-gone-paid')));
      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
      expect(await versionsOf('rename-gone-paid')).toEqual([]);
    });

    it('waits for a live writer holding the lesson row and compares the name it committed', async () => {
      await seedReachCourse('rename-held');
      const id = await submit('lesson.update', { id: 'rename-held-paid', name: 'Glaze' });
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, 'rename-held-paid'], async (holder, holderPid, observer) => {
          const approving = work.start(() => approveHeld(id));
          await untilBlockedBy(observer, holderPid);
          await holder.query('update course_lessons set name = $3 where tenant_id = $1 and id = $2', [TENANT, 'rename-held-paid', 'Kiln']);
          await holder.query('commit');
          return approving;
        });
        expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
      } finally {
        await work.settled();
      }
      expect(await lessonRow('rename-held-paid')).toMatchObject({ name: 'Kiln' });
      expect(await versionsOf('rename-held-paid')).toEqual([]);
    }, 30_000);

    it('leaves every item of a group pending and writes nothing when the approval cannot lock a renamed row within its bound', async () => {
      await seedReachCourse('rename-group-held');
      const proposer = deps();
      const group = await createChangeProposalGroup(keyCtx, { title: 'Held renames' }, proposer);
      if (!group.ok) throw new Error(group.error.message);
      for (const [operation, input] of [
        ['module.update', { id: 'rename-group-held-module', title: 'Firing' }],
        ['lesson.update', { id: 'rename-group-held-preview', name: 'Kiln' }],
      ] as const) {
        const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input }, proposer);
        if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
      }
      const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
      if (!shown.ok) throw new Error(shown.error.message);
      const itemIds = shown.value.items.map((item) => item.id);
      const eventsBefore = await Promise.all(itemIds.map(eventsOf));
      const rowsBefore = [await moduleRow('rename-group-held-module'), await lessonRow('rename-group-held-preview')];
      const versionBefore = await contentVersion();

      const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, 'rename-group-held-preview'], () =>
        approveChangeProposalGroup(ownerSession, { id: group.value.id, itemIds }, deps(database.db, { lockWaitMs: 300 })));

      expect(approved).toMatchObject({ ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } });
      expect(await Promise.all(itemIds.map(statusOf))).toEqual(['pending', 'pending']);
      expect(await Promise.all(itemIds.map(eventsOf))).toEqual(eventsBefore);
      expect([await moduleRow('rename-group-held-module'), await lessonRow('rename-group-held-preview')]).toEqual(rowsBefore);
      expect([...await versionsOf('rename-group-held-module'), ...await versionsOf('rename-group-held-preview')]).toEqual([]);
      expect(await contentVersion()).toBe(versionBefore);
    }, 30_000);

    it('ends stale when a live writer holding the module row moves the prefix the rename keeps', async () => {
      await seedReachCourse('rename-kept');
      const id = await submit('module.update', { id: 'rename-kept-module', title: 'Firing' });
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from course_modules where tenant_id = $1 and id = $2 for update', [TENANT, 'rename-kept-module'], async (holder, holderPid, observer) => {
          const approving = work.start(() => approveHeld(id));
          await untilBlockedBy(observer, holderPid);
          await holder.query('update course_modules set prefix = $3 where tenant_id = $1 and id = $2', [TENANT, 'rename-kept-module', 'Part 9']);
          await holder.query('commit');
          return approving;
        });
        expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
      } finally {
        await work.settled();
      }
      expect(await moduleRow('rename-kept-module')).toMatchObject({ title: 'Module of rename-kept', prefix: 'Part 9' });
      expect(await versionsOf('rename-kept-module')).toEqual([]);
    }, 30_000);

    describe('what the readers of a name show after an approved rename', () => {
      const member: Ctx = { identity: { ...identity('user-name-reader'), tenantAccess: 'member', staffRole: null, memberId: 'member-name-reader' } };

      const readers = () => ({
        grants: createProductGrantRepository(database.db), courses: createCourseRepository(database.db), modules: createCourseModuleRepository(database.db),
        lessons: createCourseLessonRepository(database.db), progress: createMemberCourseProgressRepository(database.db), products: createProductRepository(database.db),
        prices: createProductPriceRepository(database.db), tenants: createTenantRepository(database.db), lessonEditions: createLessonEditionRepository(database.db),
        clock: { nowIso: () => NOW },
      });

      const outlines = async (courseId: string) => {
        const tenant = await createTenantRepository(database.db).findById(TENANT);
        if (tenant === null) throw new Error('tenant');
        const shown = [await getCourseStructureWithAccess(member, courseId, readers()), await getCourseStructureWithAccess(ownerSession, courseId, readers()), await getPublicCourseStructure(tenant, courseId, readers())];
        return shown.map((outline) => {
          if (!outline.ok) throw new Error(outline.error.message);
          return outline.value.modules.map(({ name, chapters }) => ({ name, lessons: chapters.flatMap(({ lessons }) => lessons.map((lesson) => lesson.name)) }));
        });
      };

      const placed = (moduleId: string) => and(eq(courseModules.tenantId, TENANT), eq(courseModules.id, moduleId));

      it('shows a renamed lesson by its new name in the outlines of a member, of staff and of the public page, a lesson whose row is gone by its stored entry name, and keeps saved editions, notifications and e-mails created before', async () => {
        await seedReachCourse('names-lesson', { publiclyVisible: true });
        await database.db.update(courseModules).set({ chapters: [{ id: 'names-lesson-chapter', name: 'Chapter', contents: [
          { id: 'names-lesson-content-paid', lessonId: 'names-lesson-paid', name: 'Paid lesson of names-lesson' },
          { id: 'names-lesson-content-gone', lessonId: 'names-lesson-gone', name: 'Stored entry name' },
        ] }] }).where(placed('names-lesson-module'));
        const marking = {
          lessons: createCourseLessonRepository(database.db), entityVersions: createEntityVersionRepository(database.db),
          lessonEditions: createLessonEditionRepository(database.db), lessonEditionTransaction: createLessonEditionTransaction(database.db),
          ids: { nextId: () => `names-version-${String(++sequence)}` }, clock: { nowIso: () => NOW },
        };
        expect(await markLessonEdition(ownerSession, { lessonId: 'names-lesson-paid', edition: { number: '1' } }, marking)).toMatchObject({ ok: true });
        await database.db.update(courseLessons).set({ durationMinutes: 12 }).where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.id, 'names-lesson-paid')));
        expect(await markLessonEdition(ownerSession, { lessonId: 'names-lesson-paid', edition: { number: '2' } }, marking)).toMatchObject({ ok: true });
        const editions = async () => {
          const listed = await listLessonEditions(ownerSession, 'names-lesson-paid', readers());
          if (!listed.ok) throw new Error(listed.error.message);
          return { current: listed.value.currentEdition, matching: listed.value.editions.map(({ number, matchesLive }) => [number, matchesLive]).sort() };
        };
        const outline = (paid: string) => [{ name: 'Module of names-lesson', lessons: [paid, 'Stored entry name'] }];
        expect(await outlines('names-lesson')).toEqual(Array.from({ length: 3 }, () => outline('Paid lesson of names-lesson')));
        expect(await editions()).toEqual({ current: '2', matching: [['1', false], ['2', true]] });
        const notifications = createNotificationRepository(database.db);
        await notifications.insert(TENANT, {
          id: 'names-lesson-notification', tenantId: TENANT, recipientUserId: 'user-name-reader', kind: 'lesson-question', sourceKey: null, readAt: null, createdAt: NOW,
          payload: {
            rootPostId: null, postId: null, contextKind: 'lesson', contextId: 'names-lesson-paid', courseId: 'names-lesson', eventId: null, domain: null,
            lessonName: 'Paid lesson of names-lesson', authorDisplay: null, authorAvatarUrl: null, snippet: 'Question',
          },
        });
        expect(await createEmailOutboxRepository(database.db).enqueue({
          id: 'names-lesson-email', tenantId: TENANT, to: 'reader@example.test', now: NOW, owner: { memberId: null, contactId: null },
          payload: { kind: 'lesson-question', language: 'en', tenantName: 'Acme', lessonName: 'Paid lesson of names-lesson', authorDisplay: '', snippet: 'Question', url: 'https://acme.example.test/lessons/names-lesson-paid' },
        })).toMatchObject({ ok: true });

        expect(await approve(await submit('lesson.update', { id: 'names-lesson-paid', name: 'Glaze' }))).toMatchObject({ ok: true, value: { status: 'applied' } });

        expect(await outlines('names-lesson')).toEqual(Array.from({ length: 3 }, () => outline('Glaze')));
        expect((await moduleRow('names-lesson-module'))?.chapters[0]?.contents.map(({ name }) => name)).toEqual(['Paid lesson of names-lesson', 'Stored entry name']);
        expect(await editions()).toEqual({ current: null, matching: [['1', false], ['2', false]] });
        expect(await getLessonEdition(ownerSession, 'names-lesson-paid', '2', readers())).toMatchObject({ ok: true, value: { name: 'Paid lesson of names-lesson' } });
        expect((await notifications.listForRecipient(TENANT, { recipientUserId: 'user-name-reader', limit: 10 })).notifications.map(({ payload }) => payload.lessonName))
          .toEqual(['Paid lesson of names-lesson']);
        expect((await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox).where(and(eq(emailOutbox.tenantId, TENANT), eq(emailOutbox.id, 'names-lesson-email'))))[0]?.payload)
          .toMatchObject({ lessonName: 'Paid lesson of names-lesson' });
      });

      it('lists a renamed preview lesson by its new name among the preview lessons of the public offer', async () => {
        await seedReachCourse('names-preview', { publiclyVisible: true });
        const previews = async () => {
          const tenant = await createTenantRepository(database.db).findById(TENANT);
          if (tenant === null) throw new Error('tenant');
          const offer = await getPublicOffer(tenant, readers());
          if (!offer.ok) throw new Error(offer.error.message);
          return offer.value.previewLessons.filter(({ courseId }) => courseId === 'names-preview').map(({ name }) => name);
        };
        expect(await previews()).toEqual(['Preview of names-preview']);

        expect(await approve(await submit('lesson.update', { id: 'names-preview-preview', name: 'Open studio' }))).toMatchObject({ ok: true, value: { status: 'applied' } });

        expect(await previews()).toEqual(['Open studio']);
      });

      it('shows a renamed module by its new shown name in the outlines of a member, of staff and of the public page, and lists no module whose row is gone', async () => {
        await seedReachCourse('names-module', { publiclyVisible: true });
        await database.db.update(courses).set({ moduleOrder: ['names-module-module', 'names-module-gone'] })
          .where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'names-module')));
        const lessons = ['Preview of names-module', 'Paid lesson of names-module'];
        expect(await outlines('names-module')).toEqual(Array.from({ length: 3 }, () => [{ name: 'Module of names-module', lessons }]));

        expect(await approve(await submit('module.update', { id: 'names-module-module', title: 'Firing', prefix: 'Part 1' }))).toMatchObject({ ok: true, value: { status: 'applied' } });

        expect(await outlines('names-module')).toEqual(Array.from({ length: 3 }, () => [{ name: 'Part 1 - Firing', lessons }]));
      });
    });
  });

  describe('lesson content', () => {
    const RAW_EMBED = { collapsed: false, embedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'embed' };
    const STORED = [RAW_EMBED, { type: 'html', html: '<p>Old</p>' }];
    const NEW_BLOCK = { type: 'html', html: '<p>New</p>' };
    const lessonRow = async (id: string, tenantId = TENANT) =>
      (await database.db.select().from(courseLessons).where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id))))[0];
    const seedContent = async (id: string, tenantId = TENANT) => {
      await seedReachCourse(id, { tenantId });
      await database.db.update(courseLessons).set({ contents: sql`${JSON.stringify(STORED)}::jsonb`, durationMinutes: 12 })
        .where(and(eq(courseLessons.tenantId, tenantId), inArray(courseLessons.id, [`${id}-paid`, `${id}-preview`])));
    };

    it.each([
      ['paid', 0],
      ['preview', 1],
    ])('writes only the contents of a %s lesson, keeps a stored embed as the same JSON value and applies equal content with no write', async (kind, bumps) => {
      await seedContent(`content-${kind}`);
      const lessonId = `content-${kind}-${kind}`;
      const before = await lessonRow(lessonId);
      const versionBefore = await contentVersion() ?? 0;
      const id = await submit('lesson.update-content', { id: lessonId, contents: [NEW_BLOCK, { kept: 0 }] });
      expect(await storedEffect(id)).toMatchObject({ contents: { before: STORED, after: [NEW_BLOCK, RAW_EMBED] } });

      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });

      expect(await lessonRow(lessonId)).toEqual({ ...before, contents: [NEW_BLOCK, RAW_EMBED] });
      expect(await versionsOf(lessonId)).toEqual([{ createdBy: OWNER }]);
      expect(await contentVersion()).toBe(versionBefore + bumps);
      expect(await approve(await submit('lesson.update-content', { id: lessonId, contents: [{ kept: 0 }, { kept: 1 }] })))
        .toMatchObject({ ok: true, value: { status: 'applied' } });
      expect([await versionsOf(lessonId), await contentVersion()]).toEqual([[{ createdBy: OWNER }], versionBefore + bumps]);
    });

    it('refuses a lesson of another workspace at submission and never reads, locks or writes its row at approval', async () => {
      await seedContent('content-other', OTHER);
      const refused = await submitChangeProposal(keyCtx, { operation: 'lesson.update-content', input: { id: 'content-other-paid', contents: [NEW_BLOCK] } }, deps());
      expect(refused).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
      await seedContent('content-other');
      const id = await submit('lesson.update-content', { id: 'content-other-paid', contents: [NEW_BLOCK] });
      const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [OTHER, 'content-other-paid'], async () => approveHeld(id));
      expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect((await lessonRow('content-other-paid', OTHER))?.contents).toEqual(STORED);
      expect(await versionsOf('content-other-paid', OTHER)).toEqual([]);
    }, 30_000);

    it.each([
      ['the stored content', "update course_lessons set contents = '[]'::jsonb where tenant_id = $1 and id = $2"],
      ['the preview flag', 'update course_lessons set is_preview = true where tenant_id = $1 and id = $2'],
    ])('waits for a live writer holding the lesson row and ends stale with nothing written when it moved %s', async (_label, statement) => {
      const course = `content-held-${String(++sequence)}`;
      await seedContent(course);
      const lessonId = `${course}-paid`;
      const id = await submit('lesson.update-content', { id: lessonId, contents: [NEW_BLOCK] });
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, lessonId], async (holder, holderPid, observer) => {
          const approving = work.start(() => approveHeld(id));
          await untilBlockedBy(observer, holderPid);
          await holder.query(statement, [TENANT, lessonId]);
          await holder.query('commit');
          return approving;
        });
        expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
      } finally {
        await work.settled();
      }
      expect(await versionsOf(lessonId)).toEqual([]);
    }, 30_000);

    it('keeps the approved contents when a rename overlapped the approval', async () => {
      await seedContent('content-renamed');
      const lessonId = 'content-renamed-paid';
      const id = await submit('lesson.update-content', { id: lessonId, contents: [NEW_BLOCK] });
      const work = startedWork();
      try {
        const { approving, renaming } = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, lessonId], async (_holder, holderPid, observer) => {
          const approval = work.start(() => approveHeld(id));
          const [approvalPid] = await untilBlockedBy(observer, holderPid);
          const rename = work.start(() => updateLesson(staff, { id: lessonId, name: 'Glaze' }, liveDeps()));
          await untilBlockedBy(observer, approvalPid ?? 0);
          return { approving: approval, renaming: rename };
        });
        expect(await approving).toMatchObject({ ok: true, value: { status: 'applied' } });
        expect(await renaming).toMatchObject({ ok: true, value: { name: 'Glaze' } });
      } finally {
        await work.settled();
      }
      expect(await lessonRow(lessonId)).toMatchObject({ name: 'Glaze', contents: [NEW_BLOCK], durationMinutes: 12 });
    }, 30_000);

    it('reads as reach only the public courses not archived that place the lesson through a module of the workspace, in id order', async () => {
      const lessonId = `content-reach-${String(++sequence)}`;
      await database.db.insert(courseLessons).values([
        { id: lessonId, tenantId: TENANT, name: 'Reach', contents: sql`${JSON.stringify(STORED)}::jsonb`, createdAt: NOW },
        { id: lessonId, tenantId: OTHER, name: 'Reach elsewhere', createdAt: NOW },
      ]);
      const course = (suffix: string, values: { publiclyVisible: boolean; archivedAt?: string; tenantId?: string }) => ({
        id: `${lessonId}-${suffix}`, tenantId: values.tenantId ?? TENANT, name: suffix, description: '',
        publiclyVisible: values.publiclyVisible, archivedAt: values.archivedAt ?? null, createdAt: NOW,
      });
      await database.db.insert(courses).values([
        course('b-public', { publiclyVisible: true }),
        course('a-public', { publiclyVisible: true }),
        course('public-archived', { publiclyVisible: true, archivedAt: NOW }),
        course('private', { publiclyVisible: false }),
        course('c-public-unplaced', { publiclyVisible: true }),
        course('other-public', { publiclyVisible: true, tenantId: OTHER }),
      ]);
      await placeModule(`${lessonId}-module-1`, [`${lessonId}-b-public`, `${lessonId}-public-archived`, `${lessonId}-private`], [lessonId]);
      await placeModule(`${lessonId}-module-2`, [`${lessonId}-a-public`], [lessonId]);
      await placeModule(`${lessonId}-module-other`, [`${lessonId}-other-public`, `${lessonId}-c-public-unplaced`], [lessonId], OTHER);

      expect(await createCourseStructureRepository(database.db).lessonContentForProposal(TENANT, lessonId)).toEqual({
        contents: STORED, isPreview: false, publicCourseIds: [`${lessonId}-a-public`, `${lessonId}-b-public`],
      });
      expect((await createCourseStructureRepository(database.db).lessonContentForProposal(OTHER, lessonId))?.publicCourseIds)
        .toEqual([`${lessonId}-other-public`]);
    });

    it('ends stale with the live content unchanged when a second course placing the lesson goes public before the approval', async () => {
      const course = `content-second-${String(++sequence)}`;
      await seedContent(course);
      await database.db.update(courses).set({ publiclyVisible: true }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, course)));
      await database.db.insert(courses).values({ id: `${course}-second`, tenantId: TENANT, name: 'Second', description: '', publiclyVisible: false, createdAt: NOW });
      const lessonId = `${course}-paid`;
      await placeModule(`${course}-second-module`, [`${course}-second`], [lessonId]);
      const id = await submit('lesson.update-content', { id: lessonId, contents: [NEW_BLOCK] });
      expect(await storedEffect(id)).toMatchObject({ publicCourseIds: { before: [course], after: [course] } });

      await database.db.update(courses).set({ publiclyVisible: true }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, `${course}-second`)));

      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
      expect((await lessonRow(lessonId))?.contents).toEqual(STORED);
      expect(await versionsOf(lessonId)).toEqual([]);
    });

    it('leaves the proposal pending and writes nothing when the approval cannot lock the lesson row within its bound', async () => {
      await seedContent('content-bound');
      const id = await submit('lesson.update-content', { id: 'content-bound-paid', contents: [NEW_BLOCK] });
      const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, 'content-bound-paid'], () =>
        approveChangeProposal(ownerSession, { id }, deps(database.db, { lockWaitMs: 300 })));
      expect(approved).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      expect([await statusOf(id), (await lessonRow('content-bound-paid'))?.contents, await versionsOf('content-bound-paid')]).toEqual(['pending', STORED, []]);
    }, 30_000);
  });

  describe('lesson duration and preview proposals', () => {
    const flagsOf = async (id: string) =>
      (await database.db.select({ durationMinutes: courseLessons.durationMinutes, isPreview: courseLessons.isPreview }).from(courseLessons)
        .where(and(eq(courseLessons.tenantId, TENANT), eq(courseLessons.id, id))))[0];

    const accessDeps = () => ({
      grants: createProductGrantRepository(database.db), courses: createCourseRepository(database.db), modules: createCourseModuleRepository(database.db),
      lessons: createCourseLessonRepository(database.db), progress: createMemberCourseProgressRepository(database.db), products: createProductRepository(database.db),
      clock: { nowIso: () => NOW },
    });

    const anonymous: Ctx = {
      identity: { ...identity('user-visitor'), tenantAccess: 'none', staffRole: null, memberId: null },
      capabilities: capabilitiesForPrincipal('public'),
    };

    const signedIn: Ctx = { identity: { ...identity('user-flags-reader'), tenantAccess: 'member', staffRole: null, memberId: 'member-flags-reader' } };

    const approvedPreview = async (courseId: string) => {
      const id = await submit('lesson.set-preview', { id: `${courseId}-paid`, isPreview: true });
      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: `${courseId}-paid` } });
      expect(await flagsOf(`${courseId}-paid`)).toEqual({ durationMinutes: null, isPreview: true });
    };

    it('opens a lesson turned into a preview to an anonymous visitor through a public course, and to a signed-in member without a grant', async () => {
      await seedReachCourse('flags-reach-open', { publiclyVisible: true });
      expect(await getAccessibleLesson(signedIn, 'flags-reach-open-paid', accessDeps())).toMatchObject({ ok: false, error: { code: 'forbidden' } });

      await approvedPreview('flags-reach-open');

      expect(await getAccessibleLesson(anonymous, 'flags-reach-open-paid', accessDeps())).toMatchObject({ ok: true, value: { id: 'flags-reach-open-paid', isPreview: true } });
      expect(await getAccessibleLesson(signedIn, 'flags-reach-open-paid', accessDeps())).toMatchObject({ ok: true, value: { id: 'flags-reach-open-paid' } });
    });

    it('turns a lesson of an archived public course into a preview that a signed-in member reads and an anonymous visitor does not', async () => {
      await seedReachCourse('flags-reach-shelved', { publiclyVisible: true });
      await database.db.update(courses).set({ archivedAt: NOW }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'flags-reach-shelved')));

      await approvedPreview('flags-reach-shelved');

      expect(await getAccessibleLesson(anonymous, 'flags-reach-shelved-paid', accessDeps())).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(await getAccessibleLesson(signedIn, 'flags-reach-shelved-paid', accessDeps())).toMatchObject({ ok: true, value: { id: 'flags-reach-shelved-paid' } });
    });

    it('stores the placing courses read in SQL, archived and private ones included, in id order, and refuses a lesson only private courses contain', async () => {
      await seedReachCourse('flags-reach-pair-b', { publiclyVisible: true });
      await database.db.insert(courses).values({ id: 'flags-reach-pair-a', tenantId: TENANT, name: 'Pair a', description: '', archivedAt: NOW, createdAt: NOW });
      await placeModule('flags-reach-pair-a-module', ['flags-reach-pair-a'], ['flags-reach-pair-b-paid']);
      await seedReachCourse('flags-reach-pair-b', { publiclyVisible: true, tenantId: OTHER });
      const id = await submit('lesson.set-preview', { id: 'flags-reach-pair-b-paid', isPreview: true });
      const placingCourses = [
        { id: 'flags-reach-pair-a', publiclyVisible: false, archived: true },
        { id: 'flags-reach-pair-b', publiclyVisible: true, archived: false },
      ];
      expect(await storedEffect(id)).toEqual({ isPreview: { before: false, after: true }, placingCourses: { before: placingCourses, after: placingCourses } });

      await seedReachCourse('flags-reach-private');
      const refused = await submitChangeProposal(keyCtx, { operation: 'lesson.set-preview', input: { id: 'flags-reach-private-paid', isPreview: true } }, deps());
      expect(refused).toEqual({ ok: false, error: { code: 'validation', message: 'Preview requires a publicly visible course' } });
    });

    it('writes only the duration with one version by the owner, moving the content version only for a preview lesson, and ends stale once it moved', async () => {
      await seedReachCourse('flags-duration');
      const paid = await submit('lesson.set-duration', { id: 'flags-duration-paid', durationMinutes: 45 });
      const preview = await submit('lesson.set-duration', { id: 'flags-duration-preview', durationMinutes: 1440 });
      const moved = await submit('lesson.set-duration', { id: 'flags-duration-paid', durationMinutes: 60 });
      expect(await storedEffect(paid)).toEqual({ durationMinutes: { before: null, after: 45 } });
      const versionBefore = await contentVersion();

      expect(await approve(paid)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await contentVersion()).toBe(versionBefore);
      expect(await approve(preview)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
      expect(await approve(moved)).toMatchObject({ ok: true, value: { status: 'stale' } });

      expect(await flagsOf('flags-duration-paid')).toEqual({ durationMinutes: 45, isPreview: false });
      expect(await flagsOf('flags-duration-preview')).toEqual({ durationMinutes: 1440, isPreview: true });
      expect(await versionsOf('flags-duration-paid')).toEqual([{ createdBy: OWNER }]);
    });

    it.each([
      ['an edit of the module that places the lesson', (courseId: string) => updateModule(staff, { id: `${courseId}-module`, title: 'Edited while held' }, liveDeps())],
      ['a visibility change of the course that places the lesson', (courseId: string) => updateCourse(staff, { id: courseId, publiclyVisible: false }, liveDeps())],
    ])('makes %s wait for a preview approval that holds its locks, then lets it commit', async (_label, write) => {
      const courseId = `flags-held-${String(++sequence)}`;
      await seedReachCourse(courseId, { publiclyVisible: true });
      const id = await submit('lesson.set-preview', { id: `${courseId}-paid`, isPreview: true });
      let writing: Promise<unknown> = Promise.resolve(null);
      const { approved } = await whileApprovalHolds(id, async (approvalPid, observer, start) => {
        writing = start<unknown>(() => write(courseId));
        expect(await untilBlockedBy(observer, approvalPid)).toHaveLength(1);
      });
      expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await writing).toMatchObject({ ok: true });
      expect(await flagsOf(`${courseId}-paid`)).toMatchObject({ isPreview: true });
    }, 30_000);

    it('holds the placing course and module shared and the lesson exclusively, and no row of another workspace', async () => {
      await seedReachCourse('flags-modes', { publiclyVisible: true });
      await seedReachCourse('flags-modes', { publiclyVisible: true, tenantId: OTHER });
      const id = await submit('lesson.set-preview', { id: 'flags-modes-paid', isPreview: true });
      const probes = await whileApprovalHolds(id, async () => {
        const probe = await connectedClient();
        const attempt = probeOn(probe);
        try {
          return {
            courseShared: await attempt('select id from courses where tenant_id = $1 and id = $2 for share nowait', [TENANT, 'flags-modes']),
            courseExclusive: await attempt('select id from courses where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'flags-modes']),
            moduleShared: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for share nowait', [TENANT, 'flags-modes-module']),
            moduleExclusive: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'flags-modes-module']),
            lesson: await attempt('select id from course_lessons where tenant_id = $1 and id = $2 for key share nowait', [TENANT, 'flags-modes-paid']),
            otherLesson: await attempt('select id from course_lessons where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'flags-modes-preview']),
            foreignCourse: await attempt('select id from courses where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'flags-modes']),
            foreignLesson: await attempt('select id from course_lessons where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'flags-modes-paid']),
          };
        } finally {
          await probe.end();
        }
      });
      expect(probes.result).toEqual({
        courseShared: 'free', courseExclusive: 'held', moduleShared: 'free', moduleExclusive: 'held', lesson: 'held', otherLesson: 'free', foreignCourse: 'free', foreignLesson: 'free',
      });
      expect(probes.approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    }, 30_000);

    it('answers busy and leaves the proposal pending when a module placing the lesson commits while the approval waits for a placing course, then applies on the next approval', async () => {
      await seedReachCourse('flags-late-module', { publiclyVisible: true });
      const id = await submit('lesson.set-preview', { id: 'flags-late-module-paid', isPreview: true });
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'flags-late-module'], async (holder, holderPid, observer) => {
          const approving = work.start(() => approveHeld(id));
          await untilBlockedBy(observer, holderPid);
          await placeModule('flags-late-module-late', ['flags-late-module'], ['flags-late-module-paid']);
          await holder.query('rollback');
          return approving;
        });
        expect(approved).toEqual({ ok: false, error: changeProposalsBusy() });
      } finally {
        await work.settled();
      }
      expect(await statusOf(id)).toBe('pending');
      expect(await flagsOf('flags-late-module-paid')).toEqual({ durationMinutes: null, isPreview: false });

      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await flagsOf('flags-late-module-paid')).toEqual({ durationMinutes: null, isPreview: true });
    }, 30_000);

    it('answers busy when a module moves the lesson back into a recorded course while the approval waits, and ends stale once that course went public', async () => {
      await seedReachCourse('flags-bridge', { publiclyVisible: true });
      await database.db.insert(courses).values({ id: 'flags-bridge-other', tenantId: TENANT, name: 'Other', description: '', createdAt: NOW });
      await placeModule('flags-bridge-link', ['flags-bridge-other'], ['flags-bridge-paid']);
      const id = await submit('lesson.set-preview', { id: 'flags-bridge-paid', isPreview: true });
      expect(await storedEffect(id)).toMatchObject({ placingCourses: { before: [{ id: 'flags-bridge' }, { id: 'flags-bridge-other', publiclyVisible: false }] } });
      await database.db.update(courseModules).set({ courseIds: [] }).where(and(eq(courseModules.tenantId, TENANT), eq(courseModules.id, 'flags-bridge-link')));
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'flags-bridge'], async (holder, holderPid, observer) => {
          const approving = work.start(() => approveHeld(id));
          await untilBlockedBy(observer, holderPid);
          await holder.query('update course_modules set course_ids = $3::jsonb where tenant_id = $1 and id = $2', [TENANT, 'flags-bridge-link', JSON.stringify(['flags-bridge-other'])]);
          await holder.query('commit');
          return approving;
        });
        expect(approved).toEqual({ ok: false, error: changeProposalsBusy() });
      } finally {
        await work.settled();
      }
      expect(await statusOf(id)).toBe('pending');
      expect(await flagsOf('flags-bridge-paid')).toEqual({ durationMinutes: null, isPreview: false });

      await database.db.update(courses).set({ publiclyVisible: true }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'flags-bridge-other')));
      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
      expect(await flagsOf('flags-bridge-paid')).toEqual({ durationMinutes: null, isPreview: false });
    }, 30_000);

    const groupedPreview = async (courseId: string) => {
      const proposer = deps();
      const group = await createChangeProposalGroup(keyCtx, { title: 'Lesson flags' }, proposer);
      if (!group.ok) throw new Error(group.error.message);
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation: 'lesson.set-preview', input: { id: `${courseId}-paid`, isPreview: true } }, proposer);
      if (!joined.ok) throw new Error(joined.error.message);
      const groupId = group.value.id;
      const approveGroup = async () => {
        const shown = await getChangeProposalGroup(ownerSession, { id: groupId }, deps());
        if (!shown.ok) throw new Error(shown.error.message);
        return approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.value.items.map((item) => item.id) }, approvalDeps());
      };
      return { itemId: joined.value.items.at(-1)?.id ?? '', approveGroup };
    };

    it.each([
      ['its module', 'course_modules', 'module', 'free'],
      ['its lesson', 'course_lessons', 'paid', 'held'],
    ] as const)('locks the placing course, then the placing module, then the lesson of a preview item in a group: waiting on %s', async (_label, table, held, lesson) => {
      const courseId = `flags-group-order-${held}`;
      await seedReachCourse(courseId, { publiclyVisible: true });
      const { approveGroup } = await groupedPreview(courseId);
      const work = startedWork();
      let approving: Promise<unknown> = Promise.resolve(null);
      try {
        const probes = await holdingRow(`select id from ${table} where tenant_id = $1 and id = $2 for update`, [TENANT, `${courseId}-${held}`], async (_holder, holderPid, observer) => {
          approving = work.start(approveGroup);
          await untilBlockedBy(observer, holderPid);
          const probe = await connectedClient();
          const attempt = probeOn(probe);
          try {
            return {
              course: await attempt('select id from courses where tenant_id = $1 and id = $2 for update nowait', [TENANT, courseId]),
              module: await attempt('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [TENANT, `${courseId}-module`]),
              lesson: await attempt('select id from course_lessons where tenant_id = $1 and id = $2 for update nowait', [TENANT, `${courseId}-paid`]),
            };
          } finally {
            await probe.end();
          }
        });
        expect(probes).toEqual({ course: 'held', module: 'held', lesson });
        expect(await approving).toMatchObject({ ok: true, value: { status: 'applied' } });
      } finally {
        await work.settled();
      }
      expect(await flagsOf(`${courseId}-paid`)).toEqual({ durationMinutes: null, isPreview: true });
    }, 30_000);

    it('answers busy and leaves a group pending when a module placing its preview lesson commits after the group locked the placement, then applies on the next approval', async () => {
      await seedReachCourse('flags-group-late', { publiclyVisible: true });
      const { itemId, approveGroup } = await groupedPreview('flags-group-late');
      const work = startedWork();
      try {
        const approved = await holdingRow('select id from course_lessons where tenant_id = $1 and id = $2 for update', [TENANT, 'flags-group-late-paid'], async (holder, holderPid, observer) => {
          const approving = work.start(approveGroup);
          await untilBlockedBy(observer, holderPid);
          await placeModule('flags-group-late-late', ['flags-group-late'], ['flags-group-late-paid']);
          await holder.query('rollback');
          return approving;
        });
        expect(approved).toEqual({ ok: false, error: changeProposalsBusy() });
      } finally {
        await work.settled();
      }
      expect(await statusOf(itemId)).toBe('pending');
      expect(await flagsOf('flags-group-late-paid')).toEqual({ durationMinutes: null, isPreview: false });

      expect(await approveGroup()).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await statusOf(itemId)).toBe('applied');
      expect(await flagsOf('flags-group-late-paid')).toEqual({ durationMinutes: null, isPreview: true });
    }, 30_000);

    it('rolls back the duration item of a group when its later preview item ends stale', async () => {
      await seedReachCourse('flags-group', { publiclyVisible: true });
      const proposer = deps();
      const group = await createChangeProposalGroup(keyCtx, { title: 'Lesson flags' }, proposer);
      if (!group.ok) throw new Error(group.error.message);
      for (const [operation, input] of [
        ['lesson.set-duration', { id: 'flags-group-preview', durationMinutes: 25 }],
        ['lesson.set-preview', { id: 'flags-group-paid', isPreview: true }],
      ] as const) {
        const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input }, proposer);
        if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
      }
      await database.db.update(courses).set({ publiclyVisible: false }).where(and(eq(courses.tenantId, TENANT), eq(courses.id, 'flags-group')));
      const versionBefore = await contentVersion();
      const shown = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
      if (!shown.ok) throw new Error(shown.error.message);

      const approved = await approveChangeProposalGroup(ownerSession, { id: group.value.id, itemIds: shown.value.items.map((item) => item.id) }, deps());

      expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });
      expect(await flagsOf('flags-group-preview')).toEqual({ durationMinutes: null, isPreview: true });
      expect(await flagsOf('flags-group-paid')).toEqual({ durationMinutes: null, isPreview: false });
      expect(await versionsOf('flags-group-preview')).toEqual([]);
      expect(await contentVersion()).toBe(versionBefore);
    });
  });
});

describe('approval races with the other terminal transitions', () => {
  type Competitor = readonly [string, (proposalId: string) => Promise<unknown>, string];

  const revocation = (at = NOW) => createShopManagementKeyRepository(database.db).revoke(TENANT, KEY_ID, at, {
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'revoked', actorUserId: OWNER,
    method: null, route: null, resourceId: null, at,
  } satisfies ShopManagementKeyEvent, { at, actorUserId: OWNER, nextEventId: () => `withdrawal-${String(++sequence)}` });

  const competitors: readonly Competitor[] = [
    ['a rejection', (proposalId) => rejectChangeProposal(ownerSession, { id: proposalId }, deps()), 'rejected'],
    ['a withdrawal', (proposalId) => withdrawOwnChangeProposal(keyCtx, { id: proposalId }, deps()), 'withdrawn'],
    ['a key revocation', () => revocation(), 'withdrawn'],
  ];

  it.each(competitors)('ends in the approval when %s queues behind it', async (_label, compete) => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'mug']);
      const approval = approve(id);
      await untilLockWaiters(observer, 1);
      const competing = compete(id);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      expect(await approval).toMatchObject({ ok: true, value: { status: 'applied' } });
      await competing;
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusOf(id)).toBe('applied');
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:applied']);
    expect((await productRow('mug'))?.title).toBe('Big mug');
  }, 30_000);

  it.each(competitors)('ends in %s when the approval queues behind it', async (_label, compete, status) => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, id]);
      const competing = compete(id);
      await untilLockWaiters(observer, 1);
      const approval = approve(id);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      await competing;
      expect(await approval).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalStatus: status } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusOf(id)).toBe(status);
    expect(await eventsOf(id)).toEqual(['1:proposed', `2:${status === 'rejected' ? 'rejected' : 'withdrawn'}`]);
    expect((await productRow('mug'))?.title).toBe('Title of mug');
    expect(await productVersionAuthors('mug')).toEqual([]);
  }, 30_000);
});

describe('single decisions whose proposal expires during the lock wait', () => {
  const expiry = changeProposalExpiresAt(NOW);
  const decisions = [
    ['reject', (id: string, clock: { nowIso: () => string }) => rejectChangeProposal(ownerSession, { id, note: 'Too late' }, { ...deps(), clock }), OWNER, null],
    ['withdraw', (id: string, clock: { nowIso: () => string }) => withdrawOwnChangeProposal(keyCtx, { id }, { ...deps(), clock }), null, KEY_ID],
  ] as const;

  it.each(decisions)('records the expiry instead of the %s', async (_label, decide, actorUserId, apiKeyId) => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    let current = NOW;
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, id]);
      const decision = decide(id, { nowIso: () => current });
      await untilLockWaiters(observer, 1);
      current = expiry;
      await blocker.query('commit');

      expect(await decision).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalStatus: 'expired' } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    const [row] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, id));
    expect(row).toMatchObject({ status: 'pending', decidedAt: null, decidedByUserId: null, decisionNote: null });
    const events = await createChangeProposalEventRepository(database.db).listByProposal(TENANT, id);
    expect(events.map(({ kind, at, actorUserId: actor, apiKeyId: keyId }) => ({ kind, at, actor, keyId }))).toEqual([
      { kind: 'proposed', at: NOW, actor: null, keyId: KEY_ID },
      { kind: 'expired', at: expiry, actor: actorUserId, keyId: apiKeyId },
    ]);
  }, 30_000);

  it.each(decisions)('stamps the %s with the time read after the lock', async (_label, decide) => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const later = '2026-03-01T10:00:07.000Z';
    let current = NOW;
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, id]);
      const decision = decide(id, { nowIso: () => current });
      await untilLockWaiters(observer, 1);
      current = later;
      await blocker.query('commit');

      expect(await decision).toMatchObject({ ok: true });
    } finally {
      await blocker.end();
      await observer.end();
    }
    const [row] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, id));
    expect(row?.decidedAt).toBe(later);
  }, 30_000);
});

describe('approving a draft deletion compares everything the deletion destroys', () => {
  it('is stale and deletes nothing when a download was added after the proposal', async () => {
    const id = await submit('product.delete-draft', { productId: 'draft' });
    await database.db.insert(productDownloadAssets).values({
      id: 'asset-late', tenantId: TENANT, productId: 'draft', lineageId: 'lineage-late', fileName: 'late.pdf', contentType: 'application/pdf',
      sizeBytes: 20, storageKey: 'downloads/late.pdf', status: 'ready', createdAt: NOW,
    });

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale', appliedResourceId: null } });

    expect(await productRow('draft')).toBeDefined();
    expect((await database.db.select({ id: productDownloadAssets.id }).from(productDownloadAssets)).map(({ id: assetId }) => assetId).sort())
      .toEqual(['asset-1', 'asset-late']);
    expect(storageDeletes).toEqual([]);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:stale']);
  });

  it('is stale and deletes nothing when the stock moved after the proposal', async () => {
    await database.db.insert(productStock).values({ tenantId: TENANT, productId: 'draft', onHand: 4, reserved: 0, lowStockThreshold: null, updatedAt: NOW });
    const id = await submit('product.delete-draft', { productId: 'draft' });
    await database.db.update(productStock).set({ onHand: 5 }).where(eq(productStock.productId, 'draft'));

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect(await productRow('draft')).toBeDefined();
    expect(await onHand('draft')).toBe(5);
    expect(storageDeletes).toEqual([]);
  });

  it('shows the owner the downloads, every price and the stock it destroys', async () => {
    await database.db.insert(productPrices).values({
      id: 'price-draft-old', tenantId: TENANT, productId: 'draft', kind: 'one_time', amountCents: 500, currency: 'EUR', active: false, createdAt: NOW,
    });
    const id = await submit('product.delete-draft', { productId: 'draft' });
    const [row] = await database.db.select({ effect: changeProposals.effect }).from(changeProposals).where(eq(changeProposals.id, id));

    expect(row?.effect).toMatchObject({
      exists: { before: true, after: false },
      downloads: { before: [{ id: 'asset-1', fileName: 'guide.pdf', sizeBytes: 10, status: 'ready', versionNumber: 1 }], after: null },
      prices: { before: [{ id: 'price-draft-old', active: false, amountCents: 500 }], after: null },
      stock: { before: { tracked: false, onHand: null, reserved: null, lowStockThreshold: null }, after: null },
    });
  });
});

describe('approving a draft deletion beside live writers of the draft', () => {
  const draftStockEvents = async () =>
    (await database.db.select({ quantity: stockEvents.quantity }).from(stockEvents)
      .where(and(eq(stockEvents.tenantId, TENANT), eq(stockEvents.productId, 'draft')))).map(({ quantity }) => quantity);

  it('ends stale without a deadlock when a live stock adjustment holds the stock row and has not written its event yet', async () => {
    await database.db.insert(productStock).values({ tenantId: TENANT, productId: 'draft', onHand: 4, reserved: 0, lowStockThreshold: null, updatedAt: NOW });
    const id = await submit('product.delete-draft', { productId: 'draft' });
    const live = await connectedClient();
    const observer = await connectedClient();
    try {
      await live.query('begin');
      await live.query('select on_hand from product_stock where tenant_id = $1 and product_id = $2 for update', [TENANT, 'draft']);
      await live.query('update product_stock set on_hand = on_hand + 1 where tenant_id = $1 and product_id = $2', [TENANT, 'draft']);
      const approval = approve(id);
      await untilLockWaiters(observer, 1);

      await live.query(
        "insert into stock_events (tenant_id, product_id, type, quantity, reference, occurred_at) values ($1, $2, 'adjusted', 1, '{}'::jsonb, $3)",
        [TENANT, 'draft', NOW],
      );
      await live.query('commit');

      expect(await approval).toMatchObject({ ok: true, value: { status: 'stale' } });
    } finally {
      await live.end();
      await observer.end();
    }
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:stale']);
    expect(await productRow('draft')).toBeDefined();
    expect(await onHand('draft')).toBe(5);
    expect(await draftStockEvents()).toEqual([1]);
    expect(storageDeletes).toEqual([]);
  }, 30_000);

  it('ends without a deadlock when a live draft deletion holds the product row and has not deleted the stock yet', async () => {
    await database.db.insert(productStock).values({ tenantId: TENANT, productId: 'draft', onHand: 4, reserved: 0, lowStockThreshold: null, updatedAt: NOW });
    const id = await submit('product.delete-draft', { productId: 'draft' });
    const live = await connectedClient();
    const observer = await connectedClient();
    try {
      await live.query('begin');
      await live.query('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'draft']);
      const approval = approve(id);
      await untilLockWaiters(observer, 1);

      await live.query('delete from product_download_assets where tenant_id = $1 and product_id = $2', [TENANT, 'draft']);
      await live.query('delete from products where tenant_id = $1 and id = $2', [TENANT, 'draft']);
      await live.query('commit');

      expect(await approval).toMatchObject({ ok: true, value: { status: 'stale' } });
    } finally {
      await live.end();
      await observer.end();
    }
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:stale']);
    expect(await productRow('draft')).toBeUndefined();
    expect(storageDeletes).toEqual([]);
  }, 30_000);
});

describe('approval against key revocation and purge', () => {
  const revocation = () => createShopManagementKeyRepository(database.db).revoke(TENANT, KEY_ID, NOW, {
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'revoked', actorUserId: OWNER,
    method: null, route: null, resourceId: null, at: NOW,
  }, { at: NOW, actorUserId: OWNER, nextEventId: () => `withdrawal-${String(++sequence)}` });

  const purge = () => createShopManagementKeyRepository(database.db).purge(TENANT, (apiKeyId) => ({
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId, kind: 'purged', actorUserId: OWNER,
    method: null, route: null, resourceId: null, at: NOW,
  }), { at: NOW, actorUserId: OWNER, nextEventId: () => `withdrawal-${String(++sequence)}` });

  const keyChanges = [['a key revocation', revocation], ['a key purge', purge]] as const;

  const tenantName = async () => (await database.db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.name;

  it.each(keyChanges)('applies the settings change when %s queues behind the approval, without a deadlock', async (_label, keyChange) => {
    const id = await submit('settings.update', { name: 'Acme shop' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from tenants where id = $1 for no key update', [TENANT]);
      const approval = approve(id);
      await untilLockWaiters(observer, 1);
      const competing = keyChange();
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      expect(await approval).toMatchObject({ ok: true, value: { status: 'applied' } });
      await expect(competing).resolves.toBeTruthy();
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusOf(id)).toBe('applied');
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:applied']);
    expect(await tenantName()).toBe('Acme shop');
  }, 30_000);

  it.each(keyChanges)('withdraws the settings change when the approval queues behind %s, without a deadlock', async (_label, keyChange) => {
    const id = await submit('settings.update', { name: 'Acme shop' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, id]);
      const competing = keyChange();
      await untilLockWaiters(observer, 1);
      const approval = approve(id);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      await expect(competing).resolves.toBeTruthy();
      expect(await approval).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalStatus: 'withdrawn' } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusOf(id)).toBe('withdrawn');
    expect(await tenantName()).toBe('Acme');
  }, 30_000);
});

describe('lock waits inside a change proposal transaction', () => {
  const holding = async <T>(statement: string, values: unknown[], work: () => Promise<T>): Promise<T> => {
    const blocker = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query(statement, values);
      return await work();
    } finally {
      await blocker.query('rollback');
      await blocker.end();
    }
  };

  const busy = { ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } };
  const brief = { lockWaitMs: 300 };
  const approveBriefly = (id: string) => approveChangeProposal(ownerSession, { id }, deps(database.db, brief));

  it('answers busy within the bound when the target row stays locked, and leaves the proposal pending', async () => {
    const id = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const started = Date.now();

    const result = await holding('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'mug'], () => approveBriefly(id));

    expect(result).toMatchObject(busy);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(await statusOf(id)).toBe('pending');
    expect(await eventsOf(id)).toEqual(['1:proposed']);
    expect((await productRow('mug'))?.title).toBe('Title of mug');
    expect(await productVersionAuthors('mug')).toEqual([]);
  }, 30_000);

  it('answers busy for a dry run whose target row stays locked and stores nothing', async () => {
    const result = await holding('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'mug'], () =>
      submitChangeProposal(keyCtx, { operation: 'product.update', input: { id: 'mug', title: 'Big mug' } }, deps(database.db, brief)));

    expect(result).toMatchObject(busy);
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  }, 30_000);

  it('answers busy for a deadlock inside the transaction, applies nothing and leaves the proposal pending', async () => {
    const id = await submit('product.delete-draft', { productId: 'draft' });
    const real = deps();
    const deadlocked: ChangeProposalTransaction = {
      ...real.changeProposalTransaction,
      run: (tenantId, operation) => real.changeProposalTransaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          changeProposals: {
            ...scope.repositories.changeProposals,
            transition: () => Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' })),
          },
        },
      })),
    };

    expect(await approveChangeProposal(ownerSession, { id }, { ...real, changeProposalTransaction: deadlocked })).toMatchObject(busy);

    expect(await statusOf(id)).toBe('pending');
    expect(await eventsOf(id)).toEqual(['1:proposed']);
    expect(await productRow('draft')).toBeDefined();
    expect(storageDeletes).toEqual([]);
  });

  it('answers busy instead of failing when the sales links of the workspace stay locked', async () => {
    const id = await submit('sales-link.update', { id: 'link-spring', expectedRevision: 1, slug: 'spring', title: 'Spring', heading: 'Spring sale, extended', productIds: ['live'] });

    const result = await holding('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`sales-links:${TENANT}`], () => approveBriefly(id));

    expect(result).toMatchObject(busy);
    expect(await statusOf(id)).toBe('pending');
    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toMatchObject({ heading: 'Spring sale', revision: 1 });
  }, 30_000);
});

describe('a proposal whose operation this release does not know', () => {
  const plantLaterProposal = async (): Promise<string> => {
    await database.db.insert(changeProposals).values({
      id: 'proposal-later', tenantId: TENANT, groupId: null, groupPosition: null, operation: 'image.attach-cover',
      input: { productId: 'mug', imageId: 'image-1' }, effect: { coverUrl: { before: null, after: 'https://cdn.example.test/cover.png' } },
      targetKind: 'product', targetId: 'mug', status: 'pending', proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent',
      proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: '2026-03-31T10:00:00.000Z', decidedByUserId: null, decidedAt: null,
    });
    return 'proposal-later';
  };

  const readDeps = () => ({
    ...deps(),
    changeProposalEvents: createChangeProposalEventRepository(database.db),
    changeProposalGroups: createChangeProposalGroupRepository(database.db),
  });

  it('stays readable for the owner and the key', async () => {
    const id = await plantLaterProposal();

    expect(await listChangeProposals(ownerSession, {}, readDeps())).toMatchObject({ ok: true, value: { proposals: [{ id, operation: 'image.attach-cover', status: 'pending' }] } });
    expect(await getChangeProposal(ownerSession, { id }, readDeps())).toMatchObject({ ok: true, value: { id, operation: 'image.attach-cover' } });
    expect(await listOwnChangeProposals(keyCtx, {}, deps())).toMatchObject({ ok: true, value: { proposals: [{ id, operation: 'image.attach-cover' }] } });
    expect(await getOwnChangeProposal(keyCtx, { id }, deps())).toMatchObject({ ok: true, value: { id, operation: 'image.attach-cover' } });
  });

  it('cannot be approved: the approval marks it stale, says why and applies nothing', async () => {
    const id = await plantLaterProposal();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale', operation: 'image.attach-cover', appliedResourceId: null } });

    const [event] = (await createChangeProposalEventRepository(database.db).listByProposal(TENANT, id)).filter(({ kind }) => kind === 'stale');
    expect(event?.note).toBe('This release does not know the operation "image.attach-cover", so the proposal cannot be applied; nothing was changed');
    expect((await productRow('mug'))?.coverUrl).toBeNull();
    expect(await productVersionAuthors('mug')).toEqual([]);
  });
});

describe('a proposal whose stored effect is empty', () => {
  const contentVersion = async () =>
    (await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.contentVersion;
  const storedEffect = async (id: string) =>
    (await database.db.select({ effect: changeProposals.effect }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.effect;

  it('rolls the product change back and is stale when the field moved live', async () => {
    const id = await submit('product.update', { id: 'mug', title: 'Title of mug' });
    expect(await storedEffect(id)).toEqual({});
    await database.db.update(products).set({ title: 'Owner title' }).where(eq(products.id, 'mug'));
    const version = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect((await productRow('mug'))?.title).toBe('Owner title');
    expect(await productVersionAuthors('mug')).toEqual([]);
    expect(await contentVersion()).toBe(version);
  });

  it('rolls the settings change back and is stale when the field moved live', async () => {
    const id = await submit('settings.update', { name: 'Acme' });
    expect(await storedEffect(id)).toEqual({});
    await database.db.update(tenants).set({ name: 'Owner name' }).where(eq(tenants.id, TENANT));
    const version = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect((await database.db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.name).toBe('Owner name');
    expect(await contentVersion()).toBe(version);
  });

  it('rolls the sales link change back and is stale when a field moved live without a new revision', async () => {
    const id = await submit('sales-link.update', { id: 'link-spring', expectedRevision: 1, slug: 'spring', title: 'Spring', heading: 'Spring sale', productIds: ['live'] });
    expect(Object.keys((await storedEffect(id)) ?? {}).filter((field) => field !== 'revision')).toEqual([]);
    await database.db.update(salesLinks).set({ heading: 'Owner heading' }).where(eq(salesLinks.id, 'link-spring'));
    const events = (await database.db.select().from(salesLinkEvents)).length;

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect(await createSalesLinkRepository(database.db).findById(TENANT, 'link-spring')).toMatchObject({ heading: 'Owner heading', revision: 1 });
    expect((await database.db.select().from(salesLinkEvents)).length).toBe(events);
  });
});

describe('the owner view and summary over the database', () => {
  beforeAll(async () => {
    await database.db.insert(user).values([
      { id: ISSUER, email: 'issuer@example.test', name: 'Issuer', emailVerified: true },
      { id: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true },
    ]);
    await database.db.insert(tenantAdmins).values([
      { id: 'grant-issuer', tenantId: TENANT, userId: ISSUER, role: 'owner' },
      { id: 'grant-owner', tenantId: TENANT, userId: OWNER, role: 'owner' },
    ]);
  });

  const ownerList = async () => {
    const listed = await listChangeProposals(ownerSession, {}, deps());
    if (!listed.ok) throw new Error(listed.error.message);
    return Object.fromEntries(listed.value.proposals.map((card) => [card.id, card]));
  };

  it('labels each card from live state, names the deciding account and shows whether the issuer still owns the workspace', async () => {
    const product = await submit('product.update', { id: 'mug', title: 'Big mug' });
    const price = await submit('price.deactivate', { id: 'price-live' });
    const link = await submit('sales-link.update', { id: 'link-spring', expectedRevision: 1, slug: 'spring', title: 'Spring', heading: 'Spring sale, extended', productIds: ['live'] });
    const settings = await submit('settings.update', { name: 'Acme shop' });
    const created = await submit('product.create', { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0 });
    const yearly = await submit('price.create', { productId: 'draft', kind: 'recurring', interval: 'year', amountCents: 9900, currency: 'EUR' });
    expect(await rejectChangeProposal(ownerSession, { id: settings, note: 'Not now' }, deps())).toMatchObject({ ok: true });
    expect(await approve(created)).toMatchObject({ ok: true, value: { status: 'applied', targetLabel: 'Teapot' } });
    expect(await approve(yearly)).toMatchObject({ ok: true, value: { status: 'applied' } });
    await database.db.update(products).set({ title: 'Mug, renamed live' }).where(eq(products.id, 'mug'));

    const cards = await ownerList();

    expect([product, price, link, settings, created, yearly].map((id) => cards[id]?.targetLabel))
      .toEqual(['Mug, renamed live', 'Title of live', 'Spring', null, 'Teapot', 'Title of draft']);
    expect([product, price, link, settings, created, yearly].map((id) => cards[id]?.targetPrice)).toEqual([
      null, { kind: 'one_time', interval: null, intervalCount: 1, amountCents: 1500, currency: 'EUR' }, null, null, null,
      { kind: 'recurring', interval: 'year', intervalCount: 1, amountCents: 9900, currency: 'EUR' },
    ]);
    expect(cards[product]?.proposedBy).toEqual({
      keyId: KEY_ID, keyName: 'Catalogue agent', keyState: 'active', issuerUserId: ISSUER, issuerEmail: 'issuer@example.test', issuerIsVerifiedOwner: true,
      issuerIsFormerTeamMember: false,
    });
    expect(cards[settings]).toMatchObject({
      status: 'rejected', decidedByUserId: OWNER, decidedByEmail: 'owner@example.test', decidedByIsFormerTeamMember: false, decisionNote: 'Not now', decidedAt: NOW,
    });
    expect(cards[product]).toMatchObject({ decidedByEmail: null, failureCode: null, failureMessage: null });

    await database.db.update(tenantAdmins).set({ role: 'admin' }).where(eq(tenantAdmins.id, 'grant-issuer'));
    try {
      expect((await ownerList())[product]?.proposedBy).toMatchObject({ issuerEmail: 'issuer@example.test', issuerIsVerifiedOwner: false, issuerIsFormerTeamMember: false });
      await database.db.delete(tenantAdmins).where(eq(tenantAdmins.id, 'grant-issuer'));
      expect((await ownerList())[product]?.proposedBy).toMatchObject({ issuerEmail: null, issuerIsVerifiedOwner: false, issuerIsFormerTeamMember: true });
      await database.db.insert(tenantAdmins).values({ id: 'grant-issuer', tenantId: TENANT, userId: ISSUER, role: 'owner' });
      await database.db.update(user).set({ emailVerified: false }).where(eq(user.id, ISSUER));
      expect((await ownerList())[product]?.proposedBy).toMatchObject({ issuerIsVerifiedOwner: false });
    } finally {
      await database.db.insert(tenantAdmins).values({ id: 'grant-issuer', tenantId: TENANT, userId: ISSUER, role: 'owner' })
        .onConflictDoUpdate({ target: tenantAdmins.id, set: { role: 'owner' } });
      await database.db.update(user).set({ emailVerified: true }).where(eq(user.id, ISSUER));
    }

    await createSalesLinkRepository(database.db).delete(TENANT, 'link-spring', NOW);
    expect((await ownerList())[link]?.targetLabel).toBeNull();
  });

  it('approves exactly what was shown, whatever the live label says', async () => {
    const id = await submit('product.update', { id: 'mug', description: 'Fresh' });
    await database.db.update(products).set({ title: 'Renamed for the label only' }).where(eq(products.id, 'mug'));
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', targetLabel: 'Renamed for the label only' } });
    expect(await productRow('mug')).toMatchObject({ title: 'Renamed for the label only', description: 'Fresh' });
  });

  it('counts the pending, unexpired proposals and their groups for the summary', async () => {
    const first = await submit('product.update', { id: 'mug', title: 'Big mug' });
    await submit('stock.adjust', { productId: 'live', delta: 1, reason: 'Count' });
    const rejected = await submit('product.update', { id: 'live', title: 'Rejected' });
    expect(await rejectChangeProposal(ownerSession, { id: rejected }, deps())).toMatchObject({ ok: true });
    await database.db.insert(changeProposalGroups).values({ id: 'group-summary', tenantId: TENANT, title: 'Summary group', proposedByKeyId: KEY_ID, createdAt: NOW });
    await database.db.update(changeProposals).set({ groupId: 'group-summary', groupPosition: 1 }).where(eq(changeProposals.id, first));
    const [template] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, rejected));
    if (template === undefined) throw new Error('The rejected proposal is missing');
    await database.db.insert(changeProposals).values({
      ...template,
      id: 'expired-proposal', status: 'pending', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-31T00:00:00.000Z',
      decidedAt: null, decidedByUserId: null, decisionNote: null,
    });

    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { pending: 2, pendingGroups: 1, hasProposals: true } });
    expect(await getChangeProposalSummary(keyCtx, deps())).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

describe('a sender proposal over the database', () => {
  const current = {
    name: 'Acme Studio', company: null, email: 'parcels@acme.example.test', phone: '600000000',
    street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
  };
  const proposed = { ...current, phone: '600000001', city: 'Gdansk' };
  const senderOf = async (): Promise<unknown> =>
    (await database.db.select({ sender: tenants.shipxSender }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.sender ?? null;
  const storeRaw = async (value: unknown) => {
    const client = await connectedClient();
    try {
      await client.query('update tenants set shipx_sender = $1::jsonb where id = $2', [JSON.stringify(value), TENANT]);
    } finally {
      await client.end();
    }
  };
  const proposeSender = () => submit('shipx.set-sender', { sender: proposed });

  beforeEach(async () => { await storeRaw(current); });

  it('leaves the stored sender alone on submission and applies exactly the stored sender on approval', async () => {
    const id = await proposeSender();
    expect(await senderOf()).toEqual(current);
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: null } });
    expect(await senderOf()).toEqual(proposed);
    expect(await eventsOf(id)).toEqual(['1:proposed', '2:applied']);
  });

  it('ends stale when the stored sender moved, also from one unreadable value to another', async () => {
    const moved = await proposeSender();
    await storeRaw({ ...current, street: 'Owner Street' });
    expect(await approve(moved)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await senderOf()).toEqual({ ...current, street: 'Owner Street' });

    await storeRaw({ legacy: 'first' });
    const unreadable = await proposeSender();
    await storeRaw({ legacy: 'second' });
    expect(await approve(unreadable)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await senderOf()).toEqual({ legacy: 'second' });
  });

  const storeText = async (text: string | null, tenantId = TENANT) => {
    const client = await connectedClient();
    try {
      await client.query('update tenants set shipx_sender = $1::jsonb where id = $2', [text, tenantId]);
    } finally {
      await client.end();
    }
  };
  const storedText = async (tenantId = TENANT): Promise<string | null> => {
    const client = await connectedClient();
    try {
      return (await client.query<{ text: string | null }>('select shipx_sender::text as text from tenants where id = $1', [tenantId])).rows[0]?.text ?? null;
    } finally {
      await client.end();
    }
  };

  it('ends stale and writes nothing when the stored value moved to another one that decodes to the same value', async () => {
    await storeText('{"name": 9007199254740993}');
    const id = await proposeSender();
    await storeText('{"name": 9007199254740992}');
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await storedText()).toBe('{"name": 9007199254740992}');
  });

  it('tells a missing sender from a stored JSON null, and ends stale when one replaced the other', async () => {
    await storeText(null);
    const fromMissing = await proposeSender();
    await storeText('null');
    expect(await approve(fromMissing)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await storedText()).toBe('null');

    const fromJsonNull = await proposeSender();
    await storeText(null);
    expect(await approve(fromJsonNull)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await storedText()).toBeNull();
  });

  it('refuses a proposal of the same eight values as a readable stored sender that differs only in form', async () => {
    const withoutCompanyKey = { name: current.name, email: current.email, phone: current.phone, street: current.street, buildingNumber: current.buildingNumber, city: current.city, postCode: current.postCode };
    await storeRaw(withoutCompanyKey);
    const submitted = await submitChangeProposal(keyCtx, { operation: 'shipx.set-sender', input: { sender: { ...current, company: null } } }, deps());
    expect(submitted).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid InPost sender: it would change nothing the owner can see' } });
    expect(await database.db.select().from(changeProposals)).toEqual([]);
    expect(await senderOf()).toEqual(withoutCompanyKey);
  });

  it('stays current when only a sending method changed after the submission, and keeps that sending method on approval', async () => {
    const sendingMethods = async () => (await database.db
      .select({ locker: tenants.shipxLockerSendingMethod, courier: tenants.shipxCourierSendingMethod })
      .from(tenants).where(eq(tenants.id, TENANT)))[0];
    const before = await sendingMethods();
    const id = await proposeSender();
    try {
      await database.db.update(tenants).set({ shipxLockerSendingMethod: 'dispatch_order', shipxCourierSendingMethod: 'dispatch_order' }).where(eq(tenants.id, TENANT));
      expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
      expect(await senderOf()).toEqual(proposed);
      expect(await sendingMethods()).toEqual({ locker: 'dispatch_order', courier: 'dispatch_order' });
    } finally {
      if (before !== undefined) {
        await database.db.update(tenants).set({ shipxLockerSendingMethod: before.locker, shipxCourierSendingMethod: before.courier }).where(eq(tenants.id, TENANT));
      }
    }
  });

  it('leaves a neighbouring workspace sender untouched on approval', async () => {
    await database.db.insert(tenants).values({ id: 'studio', slug: 'studio', name: 'Studio', createdAt: NOW }).onConflictDoNothing();
    const neighbour = JSON.stringify({ ...current, city: 'Krakow' });
    await storeText(neighbour, 'studio');
    const before = await storedText('studio');
    expect(await approve(await proposeSender())).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await senderOf()).toEqual(proposed);
    expect(await storedText('studio')).toBe(before);
  });

  it('waits for a live save holding the workspace row, then ends stale without writing', async () => {
    const id = await proposeSender();
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('update tenants set shipx_sender = $1::jsonb where id = $2', [JSON.stringify({ ...current, city: 'Poznan' }), TENANT]);
      const approval = approve(id);
      await untilLockWaiters(observer, 1);
      await blocker.query('commit');
      expect(await approval).toMatchObject({ ok: true, value: { status: 'stale' } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await senderOf()).toEqual({ ...current, city: 'Poznan' });
  }, 30_000);
});
