import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { err, ok, notFound, type Identity, type Product } from '#core/domain/index.js';
import type { ChangeProposalTargetLocks } from '#core/server/index.js';
import { publishProduct } from '#core/server/usecases/products.js';

import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import { createChangeProposalTargetLocks } from './change-proposals.js';
import type { Db } from './client.js';
import { createKeyDownloadAttachRepository } from './key-download-files.js';
import { createLockWaitWatch, PATIENT_BOUNDS, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import {
  createProductDownloadAssetRepository,
  createProductPriceRepository,
  createProductRepository,
  createSpaceRepository,
} from './repositories.js';
import * as schema from './schema.js';
import { courses, productDownloadAssets, productPrices, products, spaces, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'product-publication-acme';
const STUDIO = 'product-publication-studio';
const COURSE = 'publication-course';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits, untilBlockedBy, untilLockWaiters } = createLockWaitWatch(beforeEach);

beforeAll(async () => {
  database = await createTestDatabase('together_product_publication', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: ACME, slug: 'acme', name: 'Acme', createdAt: now },
    { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: now },
  ]);
  await database.db.insert(courses).values({ id: COURSE, tenantId: ACME, name: 'Course', description: '', moduleOrder: [], createdAt: now });
});
afterAll(async () => { await database?.close(); });

const owner: { identity: Identity } = { identity: {
  userId: 'creator', email: 'creator@example.test', name: 'Creator', emailVerified: true,
  tenantAccess: 'staff', tenantId: ACME, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner',
  memberId: null, image: null, memberDisplayName: null, memberBannedAt: null,
  memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
} };

const studioOwner: { identity: Identity } = { identity: { ...owner.identity, tenantId: STUDIO, tenantSlug: 'studio', tenantName: 'Studio' } };

const publish = (id: string) => (db: Db) => publishProduct(owner, { id }, { products: createProductRepository(db) });

type LockTarget = Parameters<ChangeProposalTargetLocks['lock']>[1];
type LockPurpose = Parameters<ChangeProposalTargetLocks['lock']>[2];

type Delivery = 'course' | 'file' | 'space';

const seedProduct = async (id: string, type: Product['type'], accessItems: Product['accessItems'], tenantId = ACME): Promise<void> => {
  await database.db.insert(products).values({
    id, tenantId, type, slug: id, title: `Product ${id}`, description: '', priceCents: 1000, currency: 'PLN',
    vatRate: 23, published: false, accessItems, createdAt: now,
  });
};

const seedPrice = async (productId: string, id: string, tenantId = ACME): Promise<void> => {
  await database.db.insert(productPrices).values({
    id, tenantId, productId, kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN', active: true, createdAt: now,
  });
};

const seedFile = async (productId: string, id: string, tenantId = ACME): Promise<void> => {
  await database.db.insert(productDownloadAssets).values({
    id, lineageId: id, versionNumber: 1, tenantId, productId, fileName: 'workbook.pdf',
    contentType: 'application/pdf', sizeBytes: 1024, storageKey: `product-downloads/${id}/workbook.pdf`, status: 'ready', createdAt: now,
  });
};

const seedSpace = async (productId: string, id: string, tenantId = ACME): Promise<void> => {
  await database.db.insert(spaces).values({
    id, tenantId, slug: id, name: 'Members', visibility: 'product', productIds: [productId], position: 0, createdAt: now,
  });
};

const seedDraft = async (id: string, type: Product['type'], delivery: Delivery | null): Promise<void> => {
  await seedProduct(id, type, delivery === 'course' ? [{ level: 'course', courseId: COURSE }] : []);
  await seedPrice(id, `${id}-price`);
  if (delivery === 'file') await seedFile(id, `${id}-file`);
  if (delivery === 'space') await seedSpace(id, `${id}-space`);
};

const isPublished = async (id: string): Promise<boolean | undefined> => {
  const [row] = await database.db.select({ published: products.published }).from(products).where(and(eq(products.tenantId, ACME), eq(products.id, id)));
  return row?.published;
};

const contentVersion = async (): Promise<number | undefined> => {
  const [row] = await database.db.select({ version: tenants.contentVersion }).from(tenants).where(eq(tenants.id, ACME));
  return row?.version;
};

const NO_PRICE = 'Product requires an active price before publishing';
const NO_ONE_TIME_PRICE = 'Physical products require an active one-time price';
const NO_DELIVERY = 'Product requires at least one delivery mechanism before publishing';

const spaceOf = async (db: Db, id: string) => {
  const space = await createSpaceRepository(db).findById(ACME, `${id}-space`);
  if (space === null) throw new Error(`Missing the space of ${id}`);
  return space;
};

const withdrawals: ReadonlyArray<{
  change: string;
  type: Product['type'];
  delivery: Delivery | null;
  refusal: string;
  apply: (db: Db, id: string) => Promise<unknown>;
}> = [
  {
    change: 'last-price-deactivated', type: 'course', delivery: 'course', refusal: NO_PRICE,
    apply: (db, id) => createProductPriceRepository(db).setActive(ACME, `${id}-price`, false),
  },
  {
    change: 'last-physical-price-deactivated', type: 'physical', delivery: null, refusal: NO_ONE_TIME_PRICE,
    apply: (db, id) => createProductPriceRepository(db).setActive(ACME, `${id}-price`, false),
  },
  {
    change: 'access-list-emptied', type: 'course', delivery: 'course', refusal: NO_DELIVERY,
    apply: (db, id) => createProductRepository(db).updateAccessItems(ACME, id, []),
  },
  {
    change: 'file-deleted', type: 'digital_download', delivery: 'file', refusal: NO_DELIVERY,
    apply: (db, id) => createProductDownloadAssetRepository(db).delete(ACME, `${id}-file`),
  },
  {
    change: 'file-removed-by-a-key', type: 'digital_download', delivery: 'file', refusal: NO_DELIVERY,
    apply: (db, id) => createKeyDownloadAttachRepository(db).remove(ACME, { productId: id, assetId: `${id}-file`, readyOnly: false, now }),
  },
  {
    change: 'space-archived', type: 'membership', delivery: 'space', refusal: NO_DELIVERY,
    apply: (db, id) => createSpaceRepository(db).setArchived(ACME, { id: `${id}-space`, archivedAt: now }),
  },
  {
    change: 'space-stops-naming-the-product', type: 'membership', delivery: 'space', refusal: NO_DELIVERY,
    apply: async (db, id) => createSpaceRepository(db).update(ACME, { ...await spaceOf(db, id), productIds: ['another-product'] }),
  },
  {
    change: 'space-opened-to-members', type: 'membership', delivery: 'space', refusal: NO_DELIVERY,
    apply: async (db, id) => createSpaceRepository(db).update(ACME, { ...await spaceOf(db, id), visibility: 'members' }),
  },
  {
    change: 'space-deleted', type: 'membership', delivery: 'space', refusal: NO_DELIVERY,
    apply: (db, id) => createSpaceRepository(db).delete(ACME, `${id}-space`),
  },
];

const whileProductHeld = async <T>(
  id: string,
  start: () => Promise<T>,
  meanwhile: () => Promise<unknown>,
): Promise<T> => {
  const holder = new pg.Client({ connectionString: database.url });
  const observer = new pg.Client({ connectionString: database.url });
  try {
    await Promise.all([holder.connect(), observer.connect()]);
    const { rows: [backend] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
    if (backend === undefined) throw new Error('The holder reported no backend');
    await holder.query('begin');
    await holder.query("update products set title = 'Renamed meanwhile' where tenant_id = $1 and id = $2", [ACME, id]);
    const started = start();
    await untilBlockedBy(observer, backend.pid);
    await meanwhile();
    await holder.query('commit');
    return await started;
  } finally {
    await Promise.all([holder.end(), observer.end()]);
  }
};

describe('a publication decides on the rows it locks', () => {
  it.each(withdrawals)('refuses when it starts after $change committed', async ({ change, type, delivery, refusal, apply }) => {
    const id = `after-${change}`;
    await seedDraft(id, type, delivery);
    await apply(database.db, id);
    expect(await publish(id)(database.db)).toMatchObject({ ok: false, error: { code: 'validation', message: refusal } });
    expect(await isPublished(id)).toBe(false);
  });

  it.each(SESSION_DEFAULTS.flatMap((sessionDefault) => withdrawals.map((withdrawal) => ({ ...withdrawal, sessionDefault }))))(
    'waits for an open transaction with $change and refuses at $sessionDefault',
    async ({ change, type, delivery, refusal, apply, sessionDefault }) => {
      const id = `during-${change}-${sessionDefault.replace(' ', '-')}`;
      await seedDraft(id, type, delivery);
      const result = await takeAfterHolderCommits({
        databaseUrl: database.url, sessionDefault, hold: (tx) => apply(tx, id), take: publish(id),
      });
      expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: refusal } });
      expect(await isPublished(id)).toBe(false);
    },
  );

  it.each(withdrawals.filter(({ change }) => change.includes('price') || change.startsWith('space')))(
    'refuses when $change commits while it waits for the product',
    async ({ change, type, delivery, refusal, apply }) => {
      const id = `between-${change}`;
      await seedDraft(id, type, delivery);
      const result = await whileProductHeld(id, () => publish(id)(database.db), () => apply(database.db, id));
      expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: refusal } });
      expect(await isPublished(id)).toBe(false);
    },
  );

  it.each(withdrawals)('makes $change wait for an open publication and lets it commit afterwards', async ({ change, type, delivery, apply }) => {
    const id = `before-${change}`;
    await seedDraft(id, type, delivery);
    await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'read committed',
      hold: async (tx) => { expect(await publish(id)(tx)).toMatchObject({ ok: true, value: { published: true } }); },
      take: (db) => apply(db, id),
    });
    expect(await isPublished(id)).toBe(true);
    await database.db.update(products).set({ published: false }).where(and(eq(products.tenantId, ACME), eq(products.id, id)));
    expect(await publish(id)(database.db)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('publishes on the price that stays active when another one is deactivated while it waits', async () => {
    await seedDraft('second-price', 'course', 'course');
    await seedPrice('second-price', 'second-price-kept');
    expect(await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'read committed',
      hold: (tx) => createProductPriceRepository(tx).setActive(ACME, 'second-price-price', false),
      take: publish('second-price'),
    })).toMatchObject({ ok: true, value: { published: true } });
    expect(await isPublished('second-price')).toBe(true);
  });

  it('answers with the product stored under its lock', async () => {
    await seedDraft('renamed', 'course', 'course');
    expect(await whileProductHeld('renamed', () => publish('renamed')(database.db), async () => undefined))
      .toMatchObject({ ok: true, value: { title: 'Renamed meanwhile', published: true } });
  });

  it('bumps the content version once when two publications of a product overlap', async () => {
    await seedDraft('published-twice', 'course', 'course');
    const before = await contentVersion();
    expect(await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault: 'read committed',
      hold: (tx) => publish('published-twice')(tx), take: publish('published-twice'),
    })).toMatchObject({ ok: true, value: { published: true } });
    expect(await contentVersion()).toBe((before ?? 0) + 1);
  });

  it('lets a price proposal deactivate its price while a publication waits for its locks', async () => {
    await seedDraft('proposed-price', 'course', 'course');
    const holder = new pg.Client({ connectionString: database.url });
    const observer = new pg.Client({ connectionString: database.url });
    try {
      await Promise.all([holder.connect(), observer.connect()]);
      const { rows: [backend] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      if (backend === undefined) throw new Error('The holder reported no backend');
      const { publishing } = await drizzle(holder, { schema }).transaction(async (tx) => {
        await createChangeProposalTargetLocks(tx).lock(ACME, { kind: 'price', id: 'proposed-price-price' });
        const started = publish('proposed-price')(database.db);
        await Promise.race([
          untilBlockedBy(observer, backend.pid),
          started.then(() => { throw new Error('The publication finished without waiting for the proposal'); }),
        ]);
        await createProductPriceRepository(tx).setActive(ACME, 'proposed-price-price', false);
        return { publishing: started };
      });
      expect(await publishing).toMatchObject({ ok: false, error: { code: 'validation', message: NO_PRICE } });
      expect(await isPublished('proposed-price')).toBe(false);
    } finally {
      await Promise.all([holder.end(), observer.end()]);
    }
  });

  it.each<{ next: string; locks: (id: string) => LockTarget; purpose?: LockPurpose }>([
    { next: 'change-of-the-product', locks: (id) => ({ kind: 'product', id }) },
    { next: 'file-change-of-the-product', locks: (id) => ({ kind: 'product', id }), purpose: 'files' },
    { next: 'deletion-of-the-product', locks: (id) => ({ kind: 'product', id }), purpose: 'delete' },
    { next: 'deactivation-of-a-lower-price', locks: (id) => ({ kind: 'price', id: `${id}-a-price` }) },
  ])('answers a publication that meets a group approval between a price deactivation and a $next', async ({ next, locks, purpose }) => {
    const id = `crossing-${next}`;
    await seedDraft(id, 'course', 'course');
    await seedPrice(id, `${id}-a-price`);
    const publishers = new pg.Pool({ connectionString: database.url });
    const observer = new pg.Client({ connectionString: database.url });
    const approvals = createChangeProposalTransaction(
      database.db,
      { error: (message) => { throw new Error(message); } },
      () => ({ resolve: async () => err(notFound()) }),
      PATIENT_BOUNDS,
    );
    try {
      await observer.connect();
      let publishing: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
      const approved = await approvals.run(ACME, async ({ repositories }) => {
        await repositories.targets.lock(ACME, { kind: 'price', id: `${id}-price` });
        await repositories.prices.setActive(ACME, `${id}-price`, false);
        publishing = Promise.allSettled([publish(id)(drizzle(publishers, { schema }))]);
        await untilLockWaiters(observer, 1);
        const found = await repositories.targets.lock(ACME, locks(id), purpose);
        await repositories.prices.setActive(ACME, `${id}-a-price`, false);
        return found ? ok('approved') : err(notFound('The next target is missing'));
      });
      const [published] = await publishing;
      expect({ approved, published }).toMatchObject({
        approved: { ok: true, value: 'approved' },
        published: { status: 'fulfilled', value: { ok: false, error: { code: 'validation', message: NO_PRICE } } },
      });
      expect(await isPublished(id)).toBe(false);
    } finally {
      await Promise.all([observer.end(), publishers.end()]);
    }
  });
});

describe('a publication in a workspace whose product id another workspace also uses', () => {
  const seedPublishableStudioProduct = async (id: string): Promise<void> => {
    await seedProduct(id, 'digital_download', [], STUDIO);
    await seedPrice(id, `${id}-studio-price`, STUDIO);
    await seedFile(id, `${id}-studio-file`, STUDIO);
    await seedSpace(id, `${id}-studio-space`, STUDIO);
  };

  const storedProduct = async (tenantId: string, id: string) =>
    (await database.db.select().from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, id))))[0];

  it.each<{ missing: string; seedOwn: (id: string) => Promise<void>; refusal: string }>([
    { missing: 'price-and-delivery', seedOwn: async () => undefined, refusal: NO_DELIVERY },
    { missing: 'delivery', seedOwn: (id) => seedPrice(id, `${id}-price`), refusal: NO_DELIVERY },
    { missing: 'price', seedOwn: (id) => seedFile(id, `${id}-file`), refusal: NO_PRICE },
  ])('refuses the draft without its own $missing and keeps it unchanged while the other workspace publishes', async ({ missing, seedOwn, refusal }) => {
    const id = `shared-without-${missing}`;
    await seedProduct(id, 'digital_download', []);
    await seedOwn(id);
    await seedPublishableStudioProduct(id);
    const draft = await storedProduct(ACME, id);
    expect(draft).toMatchObject({ tenantId: ACME, published: false });

    expect(await publish(id)(database.db)).toMatchObject({ ok: false, error: { code: 'validation', message: refusal } });
    expect(await storedProduct(STUDIO, id)).toMatchObject({ published: false });

    const published = await publishProduct(studioOwner, { id }, { products: createProductRepository(database.db) });
    expect(await storedProduct(ACME, id)).toEqual(draft);
    expect(await storedProduct(STUDIO, id)).toMatchObject({ published: true });
    expect(published).toMatchObject({ ok: true, value: { tenantId: STUDIO, published: true } });
  });

  it('answers not found for an id that only the other workspace uses', async () => {
    await seedPublishableStudioProduct('studio-only');
    const stored = await storedProduct(STUDIO, 'studio-only');
    expect(stored).toMatchObject({ tenantId: STUDIO, published: false });

    expect(await publish('studio-only')(database.db)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await storedProduct(STUDIO, 'studio-only')).toEqual(stored);
  });
});
