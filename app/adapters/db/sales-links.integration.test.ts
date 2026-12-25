import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { orderSchema, salesLinkSchema } from '#core/domain/index.js';
import type { Db } from './client.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import { createOrderRepository } from './repositories.js';
import { members, orders, products, salesLinkEvents, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { createSalesLinkRepository } from './sales-links.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-10-08T12:00:00.000Z';
const link = salesLinkSchema.parse({ id: 'link', tenantId: 'workspace', slug: 'collection', title: 'Collection offer', heading: 'Your collection', productIds: ['product'], active: true, revision: 1, createdAt: now, updatedAt: now });
describe('sales-link persistence', () => {
  let db: Db;
  let url: string;
  let close: () => Promise<void>;
  const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);
  beforeAll(async () => {
    ({ db, url, close } = await createTestDatabase('together_sales_links', baseDatabaseUrl));
    await db.insert(tenants).values([{ id: 'workspace', slug: 'workspace', name: 'Workspace', createdAt: now }, { id: 'other', slug: 'other', name: 'Other workspace', createdAt: now }]);
    await db.insert(products).values([{ id: 'product', tenantId: 'workspace', type: 'physical', description: '', slug: 'item', title: 'Printed item', priceCents: 1050, currency: 'PLN', published: true, accessItems: [], vatRate: 5, createdAt: now }, { id: 'foreign', tenantId: 'other', type: 'physical', description: '', slug: 'item', title: 'Other item', priceCents: 1050, currency: 'PLN', published: true, accessItems: [], vatRate: 5, createdAt: now }]);
    await db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
    await db.insert(members).values({ id: 'member', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now });
  });
  afterAll(async () => { await close(); });
  it('round-trips the cancel return address through reads, updates and event snapshots', async () => {
    const repo = createSalesLinkRepository(db);
    const configured = { ...link, id: 'cancel-return', slug: 'cancel-return', cancelReturnUrl: 'https://example.org/offer#details' };
    expect(await repo.save('workspace', configured, null)).toMatchObject({ ok: true, value: { cancelReturnUrl: configured.cancelReturnUrl } });
    expect(await repo.findById('workspace', configured.id)).toMatchObject({ cancelReturnUrl: configured.cancelReturnUrl });
    expect(await repo.findBySlug('workspace', configured.slug)).toMatchObject({ cancelReturnUrl: configured.cancelReturnUrl });
    expect(await repo.list('workspace')).toContainEqual(expect.objectContaining({ id: configured.id, cancelReturnUrl: configured.cancelReturnUrl }));
    expect(await repo.save('workspace', { ...configured, revision: 2, cancelReturnUrl: null }, 1)).toMatchObject({ ok: true, value: { cancelReturnUrl: null } });
    expect(await repo.findById('workspace', configured.id)).toMatchObject({ cancelReturnUrl: null });
    const events = await db.select().from(salesLinkEvents).where(eq(salesLinkEvents.salesLinkId, configured.id)).orderBy(salesLinkEvents.revision);
    expect(events.map((event) => event.snapshot.cancelReturnUrl)).toEqual([configured.cancelReturnUrl, null]);
  });
  it('round-trips variant metadata through all reads, updates and event snapshots', async () => {
    const repo = createSalesLinkRepository(db);
    const presentation = { variantGroup: 'volumes', variantLabel: 'Volume 1', coverUrl: '/api/public/assets/product-cover/volume-1.png' };
    const unset = { variantGroup: null, variantLabel: null, coverUrl: null };
    const variant = { ...link, ...presentation, id: 'volume-1', slug: 'volume-1' };
    expect(await repo.save('workspace', variant, null)).toMatchObject({ ok: true, value: presentation });
    expect(await repo.findById('workspace', variant.id)).toMatchObject(presentation);
    expect(await repo.findBySlug('workspace', variant.slug)).toMatchObject(presentation);
    expect(await repo.list('workspace')).toContainEqual(expect.objectContaining({ id: variant.id, ...presentation }));
    expect(await repo.save('workspace', { ...variant, revision: 2, ...unset }, 1)).toMatchObject({ ok: true, value: unset });
    expect(await repo.findById('workspace', variant.id)).toMatchObject(unset);
    const events = await db.select().from(salesLinkEvents).where(eq(salesLinkEvents.salesLinkId, variant.id)).orderBy(salesLinkEvents.revision);
    expect(events.map((event) => event.snapshot)).toMatchObject([presentation, unset]);
  });
  it('isolates products, slugs, reads, updates and deletes by workspace', async () => {
    const repo = createSalesLinkRepository(db);
    expect(await repo.save('workspace', link, null)).toMatchObject({ ok: true });
    expect(await repo.save('other', { ...link, id: 'other-link' }, null)).toMatchObject({ ok: false });
    expect(await repo.save('other', { ...link, id: 'other-link', productIds: ['foreign'] }, null)).toMatchObject({ ok: true });
    expect(await repo.findById('other', link.id)).toBeNull();
    expect(await repo.delete('other', link.id, now)).toMatchObject({ ok: false });
    expect(await repo.save('workspace', { ...link, id: 'duplicate' }, null)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const competing = await Promise.all(['First edit', 'Second edit'].map((heading) => repo.save('workspace', { ...link, heading, revision: 2 }, 1)));
    expect(competing.filter((result) => result.ok)).toHaveLength(1);
    expect(competing.filter((result) => !result.ok)).toHaveLength(1);
  });
  it('retains append-only history after deletion and releases the slug', async () => {
    const repo = createSalesLinkRepository(db);
    const draft = { ...link, id: 'draft', slug: 'draft' };
    expect(await repo.save('workspace', draft, null)).toMatchObject({ ok: true });
    expect(await repo.delete('workspace', draft.id, now)).toMatchObject({ ok: true });
    expect(await repo.findById('workspace', draft.id)).toBeNull();
    expect(await repo.findBySlug('workspace', draft.slug)).toBeNull();
    expect(await db.select().from(salesLinkEvents).where(eq(salesLinkEvents.salesLinkId, draft.id))).toHaveLength(2);
    expect(await repo.save('workspace', { ...draft, id: 'replacement' }, null)).toMatchObject({ ok: true });
  });
  it('deletes with an expected revision only while the link still has it', async () => {
    const repo = createSalesLinkRepository(db);
    const edited = { ...link, id: 'edited', slug: 'edited' };
    expect(await repo.save('workspace', edited, null)).toMatchObject({ ok: true });
    expect(await repo.save('workspace', { ...edited, heading: 'Edited heading', revision: 2 }, 1)).toMatchObject({ ok: true });
    expect(await repo.delete('workspace', edited.id, now, 1)).toEqual({ ok: false, error: expect.objectContaining({ code: 'conflict' }) });
    expect(await repo.findById('workspace', edited.id)).toMatchObject({ revision: 2 });
    expect(await repo.delete('workspace', edited.id, now, 2)).toEqual({ ok: true, value: undefined });
    expect(await repo.findById('workspace', edited.id)).toBeNull();
  });
  it('refuses to delete a link whose first order was paid while the deletion waited when the session default is repeatable read', async () => {
    const purchased = { ...link, id: 'purchased-meanwhile', slug: 'purchased-meanwhile' };
    expect(await createSalesLinkRepository(db).save('workspace', purchased, null)).toMatchObject({ ok: true });
    const order = orderSchema.parse({
      id: 'paid-meanwhile', tenantId: 'workspace', memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 1050, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
      salesLinkId: purchased.id, createdAt: now, paidAt: now,
    });
    expect(await takeAfterHolderCommits({
      databaseUrl: url,
      sessionDefault: 'repeatable read',
      hold: (tx) => createOrderRepository(tx).create('workspace', order),
      take: (session) => createSalesLinkRepository(session).delete('workspace', purchased.id, now),
    })).toEqual({ ok: false, error: expect.objectContaining({ code: 'conflict', message: 'This sales link has paid orders; deactivate it instead' }) });
    expect(await createSalesLinkRepository(db).findById('workspace', purchased.id)).toMatchObject({ revision: 1 });
  });
  it('refuses a slug another link took while the save waited when the session default is repeatable read', async () => {
    const saveOver = (session: Db, id: string) =>
      createSalesLinkRepository(session).save('workspace', { ...link, id, slug: 'taken-meanwhile' }, null);
    expect(await takeAfterHolderCommits({
      databaseUrl: url,
      sessionDefault: 'repeatable read',
      hold: (tx) => saveOver(tx, 'first-taker'),
      take: (session) => saveOver(session, 'second-taker'),
    })).toEqual({ ok: false, error: expect.objectContaining({ code: 'conflict', message: 'Sales-link slug already exists' }) });
  });
  it('requires deactivation once any completed payment references the link', async () => {
    const repo = createSalesLinkRepository(db);
    await db.insert(orders).values({ id: 'paid', tenantId: 'workspace', memberId: 'member', productId: 'product', kind: 'one_time', status: 'paid', amountCents: 1050, currency: 'PLN', provider: 'simulated', salesLinkId: link.id, createdAt: now });
    expect(await repo.delete('workspace', link.id, now)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'paid'));
    expect(await repo.delete('workspace', link.id, now)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
