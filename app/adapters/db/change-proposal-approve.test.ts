import { and, asc, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import {
  appError,
  changeProposalExpiresAt,
  changeProposalReference,
  err,
  ok,
  type ChangeProposalOperation,
  type Identity,
  type ShopManagementKey,
  type ShopManagementKeyEvent,
} from '#core/domain/index.js';
import {
  approveChangeProposal,
  approveChangeProposalGroup,
  attachModuleToCourse,
  createChangeProposalGroup,
  detachModuleFromCourse,
  getChangeProposal,
  getChangeProposalGroup,
  getChangeProposalSummary,
  getOwnChangeProposal,
  listChangeProposals,
  listOwnChangeProposals,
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
  createChangeProposalTargetLocks,
} from './change-proposals.js';
import { closeDb, createDb, type Db } from './client.js';
import { createCourseWriteTransaction } from './course-writes.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createLessonAttachmentRepository,
  createMemberCourseProgressRepository,
  createProductRepository,
  createTenantSecretRepository,
} from './repositories.js';
import {
  changeProposalEvents,
  changeProposalGroups,
  changeProposals,
  courseLessons,
  courseModules,
  courses,
  entityVersions,
  productDownloadAssets,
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

const connectedClient = async (): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString: database.url });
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
    active: false, listed: false, validFrom: null, validTo: null, cancelReturnUrl: null, revision: 1, createdAt: NOW, updatedAt: NOW,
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
      active: false, listed: false, validFrom: null, validTo: null, cancelReturnUrl: null, revision: 1, createdAt: NOW, updatedAt: NOW,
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

describe('approving course reach proposals over the database', () => {
  const OTHER = 't-change-proposal-approve-reach-other';

  beforeAll(async () => {
    await database.db.insert(tenants).values({ id: OTHER, slug: 'akademia', name: 'Akademia', createdAt: NOW });
  });

  const courseRow = async (id: string, tenantId = TENANT) =>
    (await database.db.select().from(courses).where(and(eq(courses.tenantId, tenantId), eq(courses.id, id))))[0];

  const contentVersion = async () => (await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, TENANT)))[0]?.contentVersion;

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

  const rawColumns = async (id: string, without: string) => {
    const client = await connectedClient();
    try {
      const found = await client.query<{ rest: string }>('select (to_jsonb(c) - $3::text)::text as rest from courses c where tenant_id = $1 and id = $2', [TENANT, id, without]);
      return found.rows[0]?.rest;
    } finally {
      await client.end();
    }
  };

  it('writes only the visibility, keeping a stored name and sales address byte for byte, with one version and one content version bump', async () => {
    await seedReachCourse('reach-open', { name: '  Spaced name  ', salesUrl: 'https://acme.example.test/Kept?x=1' });
    const before = await rawColumns('reach-open', 'publicly_visible');
    const id = await submit('course.update', { id: 'reach-open', publiclyVisible: true });
    const stored = (await database.db.select({ effect: changeProposals.effect }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.effect;
    expect(stored).toEqual({
      publiclyVisible: { before: false, after: true },
      archived: { before: false, after: false },
      salesUrl: { before: 'https://acme.example.test/Kept?x=1', after: 'https://acme.example.test/Kept?x=1' },
      placedModuleIds: { before: ['reach-open-module'], after: ['reach-open-module'] },
      previewLessonIds: { before: ['reach-open-preview'], after: ['reach-open-preview'] },
      previewsOpenElsewhere: { before: [], after: [] },
    });
    const versionBefore = await contentVersion();

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'reach-open' } });

    expect(await courseRow('reach-open')).toMatchObject({ publiclyVisible: true, name: '  Spaced name  ', salesUrl: 'https://acme.example.test/Kept?x=1' });
    expect(await rawColumns('reach-open', 'publicly_visible')).toBe(before);
    expect(await contentVersion()).toBe((versionBefore ?? 0) + 1);
    const versions = await database.db.select({ createdBy: entityVersions.createdBy }).from(entityVersions)
      .where(and(eq(entityVersions.tenantId, TENANT), eq(entityVersions.entityId, 'reach-open')));
    expect(versions).toEqual([{ createdBy: OWNER }]);
  });

  it('ends stale, writing nothing, when a module was placed in the course before the approval took its locks', async () => {
    await seedReachCourse('reach-moved');
    const id = await submit('course.update', { id: 'reach-moved', publiclyVisible: true });
    await database.db.insert(courseModules).values({ id: 'reach-moved-late', tenantId: TENANT, courseIds: ['reach-moved'], title: 'Late', chapters: [], createdAt: NOW });

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await courseRow('reach-moved')).toMatchObject({ publiclyVisible: false });
  });

  it('records only modules and lessons of its own workspace, and the preview a public course of its own workspace keeps open', async () => {
    await seedReachCourse('reach-twin');
    await seedReachCourse('reach-twin', { tenantId: OTHER, publiclyVisible: true });
    await database.db.insert(courses).values({ id: 'reach-holder', tenantId: TENANT, name: 'Holder', description: '', publiclyVisible: true, createdAt: NOW });
    await database.db.insert(courseModules).values({
      id: 'reach-holder-module', tenantId: TENANT, courseIds: ['reach-holder'], title: 'Holder module', createdAt: NOW,
      chapters: [{ id: 'reach-holder-chapter', name: 'Chapter', contents: [{ id: 'reach-holder-content', lessonId: 'reach-twin-preview', name: 'Shared' }] }],
    });
    const otherBefore = await courseRow('reach-twin', OTHER);
    const id = await submit('course.archive', { courseId: 'reach-twin' });
    const stored = (await database.db.select({ effect: changeProposals.effect }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.effect;
    expect(stored).toEqual({
      archived: { before: false, after: true },
      publiclyVisible: { before: false, after: false },
      previewLessonIds: { before: ['reach-twin-preview'], after: ['reach-twin-preview'] },
      previewsOpenElsewhere: { before: [{ courseId: 'reach-holder', lessonId: 'reach-twin-preview' }], after: [{ courseId: 'reach-holder', lessonId: 'reach-twin-preview' }] },
    });
    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await courseRow('reach-twin')).toMatchObject({ archivedAt: expect.any(String) });
    expect(await courseRow('reach-twin', OTHER)).toEqual(otherBefore);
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

  const liveDeps = (db: Db = database.db) => {
    const unused = (): never => { throw new Error('Not used by these course writes'); };
    const bounded = new Proxy(db, {
      get: (target, property, receiver): unknown => property === 'transaction'
        ? (...args: Parameters<Db['transaction']>) => target.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '5s'`);
          return args[0](tx);
        }, args[1])
        : Reflect.get(target, property, receiver),
    });
    return {
      courses: createCourseRepository(db),
      modules: createCourseModuleRepository(db),
      lessons: createCourseLessonRepository(db),
      products: createProductRepository(db),
      progress: createMemberCourseProgressRepository(db),
      attachments: createLessonAttachmentRepository(db),
      courseWrites: createCourseWriteTransaction(bounded),
      storage: { ...storage, delete: unused },
      secretResolver: { resolve: unused },
      logger: { error: unused },
      ids: { nextId: () => `reach-live-${String(++sequence)}` },
      clock: { nowIso: () => NOW },
    };
  };

  const holdingReachLocks = async <T>(courseId: string, whileHeld: (observer: pg.Client) => Promise<T>): Promise<T> => {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked = (): void => undefined;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const holding = database.db.transaction(async (tx) => {
      expect(await createChangeProposalTargetLocks(tx).lock(TENANT, { kind: 'course', id: courseId }, 'reach')).toBe(true);
      locked();
      await released;
    });
    await isLocked;
    const observer = await connectedClient();
    try {
      return await whileHeld(observer);
    } finally {
      release();
      await holding;
      await observer.end();
    }
  };

  const staff = { identity: identity(OWNER) };

  it.each([
    ['an editor save of the course', (courseId: string) => updateCourse(staff, { id: courseId, description: 'Saved while held' }, liveDeps())],
    ['an attach of a module to the course', (courseId: string) => attachModuleToCourse(staff, { courseId, moduleId: `${courseId}-spare` }, liveDeps())],
    ['a detach of a module from the course', (courseId: string) => detachModuleFromCourse(staff, { courseId, moduleId: `${courseId}-module` }, liveDeps())],
    ['an edit of a module placed in the course', (courseId: string) => updateModule(staff, { id: `${courseId}-module`, title: 'Edited while held' }, liveDeps())],
  ])('makes %s wait for the locks an approval holds, then lets it commit', async (_label, write) => {
    const courseId = `reach-held-${String(++sequence)}`;
    await seedReachCourse(courseId);
    await database.db.insert(courseModules).values({ id: `${courseId}-spare`, tenantId: TENANT, courseIds: [], title: 'Spare', chapters: [], createdAt: NOW });
    const { writing } = await holdingReachLocks(courseId, async (observer) => {
      const started = write(courseId);
      await untilLockWaiters(observer, 1);
      return { writing: started };
    });
    expect(await writing).toMatchObject({ ok: true });
  }, 30_000);

  it('does not block a preview flag change of a lesson in the course, which counts as made after the approval', async () => {
    await seedReachCourse('reach-preview');
    const timeBound = createDb('node-postgres', `${database.url}?options=-c%20lock_timeout%3D2000`);
    try {
      const flipped = await holdingReachLocks('reach-preview', async () =>
        updateLesson(staff, { id: 'reach-preview-preview', isPreview: false }, liveDeps(timeBound)));
      expect(flipped).toMatchObject({ ok: true, value: { isPreview: false } });
    } finally {
      await closeDb(timeBound);
    }
  }, 30_000);

  it('takes no lock on another workspace\'s course or modules', async () => {
    await seedReachCourse('reach-lonely');
    await seedReachCourse('reach-lonely', { tenantId: OTHER });
    await holdingReachLocks('reach-lonely', async () => {
      const other = await connectedClient();
      try {
        await other.query('begin');
        await other.query('select id from courses where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'reach-lonely']);
        await other.query('select id from course_modules where tenant_id = $1 and id = $2 for update nowait', [OTHER, 'reach-lonely-module']);
        await other.query('rollback');
      } finally {
        await other.end();
      }
    });
  }, 30_000);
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
