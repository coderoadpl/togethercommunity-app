import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberTombstone, newCheckoutShippingSnapshotSchema, orderLineSchema, orderSchema, orderShippingFrom, SIMULATED_SHIPPING_DETAILS, type Identity, type OrderShipping } from '#core/domain/index.js';
import { exportOrders } from '#core/server/index.js';
import { writeSettings } from '#core/server/testing/tenant-settings-fake.js';

import { createCheckoutSnapshotRepository } from './checkout-snapshots.js';
import { createOrderFulfilmentRepository } from './order-fulfilment.js';
import { createMemberErasureRepository, createOrderRepository, createTenantRepository } from './repositories.js';
import { checkoutSnapshots, emailOutbox, memberEvents, members, orderFulfilmentEvents, orders, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const now = '2026-11-05T12:00:00.000Z';
const productLine = orderLineSchema.parse({ productId: 'accessory', name: 'Printed accessory', productType: 'physical', grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 });
const shippingLine = orderLineSchema.parse({ productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499, netCents: 1219, vatCents: 280, vatRate: 23, vatExemptionBasis: null, issuedCount: null });
const shipping = {
  rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
  pickupPoint: { provider: 'inpost', code: 'WAW01M', name: 'Locker WAW01M', address: 'Main Street 1, Warsaw' },
  address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: 'Flat 2', postalCode: '00-950', city: 'Warsaw', country: 'PL' },
  phone: '+48600100200',
} satisfies OrderShipping;
const dpdPickupPoint = { provider: 'dpd', code: 'PL00123', name: 'Example shop', address: 'Example Street 3' } as const;
const order = (id: string, extra: Partial<ReturnType<typeof orderSchema.parse>> = {}) => orderSchema.parse({
  id, tenantId: 'workspace', memberId: 'member', productId: 'accessory', priceId: null, kind: 'one_time', status: 'paid',
  amountCents: 6399, currency: 'PLN', provider: 'simulated', providerObjectIds: { checkoutSession: `cs-${id}` }, couponId: null,
  discountCents: 0, lines: [productLine, shippingLine], createdAt: now, ...extra,
});
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_order_shipping', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
  await database.db.insert(members).values({ id: 'member', tenantId: 'workspace', userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt: now });
  await database.db.insert(products).values({ id: 'accessory', tenantId: 'workspace', type: 'physical', deliveryMethod: 'shipping', slug: 'accessory', title: 'Printed accessory', description: '', priceCents: 4900, currency: 'PLN', published: true, vatRate: 23, createdAt: now });
  const repository = createOrderRepository(database.db);
  await repository.create('workspace', order('shipped', { shipping, fulfilmentStatus: 'to_pack' }));
  await repository.create('workspace', order('collected', { lines: [productLine], amountCents: 4900 }));
}, 60_000);
afterAll(async () => { await database?.close(); });

describe('order shipping persistence', () => {
  it('round-trips the checkout shipping snapshot within its workspace', async () => {
    const snapshots = createCheckoutSnapshotRepository(database.db);
    const snapshotShipping = { rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23 as const, carrier: 'inpost' as const, pickupPoint: shipping.pickupPoint, allowedCountries: ['PL'], phone: '+48500000000' };
    await snapshots.create('workspace', { id: 'snapshot-shipping', tenantId: 'workspace', salesLinkId: null, lines: [productLine, shippingLine], shipping: snapshotShipping, currency: 'PLN', createdAt: now });
    expect(await snapshots.findById('workspace', 'snapshot-shipping')).toMatchObject({ lines: [productLine, shippingLine], shipping: snapshotShipping });
    expect(await snapshots.findById('other', 'snapshot-shipping')).toBeNull();
  });

  it('round-trips a pickup point with ordinary non-ASCII text and refuses the text the lookup guard keeps out', async () => {
    const snapshots = createCheckoutSnapshotRepository(database.db);
    const snapshotShipping = (pickupPointName: string) => ({
      rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23 as const, carrier: 'inpost' as const,
      pickupPoint: { provider: 'inpost' as const, code: 'WAW01M', name: pickupPointName, address: 'Straße 5, 00-001 Zürich', verified: false as const },
      allowedCountries: ['PL'],
    });
    const snapshot = (id: string, pickupPointName: string) => ({
      id, tenantId: 'workspace', salesLinkId: null, lines: [productLine, shippingLine], shipping: snapshotShipping(pickupPointName), currency: 'PLN', createdAt: now,
    });
    await snapshots.create('workspace', snapshot('snapshot-non-ascii', 'By the café 📦'));
    expect((await snapshots.findById('workspace', 'snapshot-non-ascii'))?.shipping).toEqual(snapshotShipping('By the café 📦'));
    await expect(snapshots.create('workspace', snapshot('snapshot-nul', `Kiosk${String.fromCharCode(0)}`))).rejects.toMatchObject({ cause: { code: '22P05' } });
    await expect(snapshots.create('workspace', snapshot('snapshot-surrogate', `Kiosk ${String.fromCharCode(0xd800)}`))).rejects.toMatchObject({ cause: { code: '22P02' } });
  });

  it('stores the delivery data and fulfilment status on paid orders and filters orders to pack', async () => {
    const repository = createOrderRepository(database.db);
    expect(await repository.findById('workspace', 'shipped')).toMatchObject({ shipping, fulfilmentStatus: 'to_pack', lines: [productLine, shippingLine] });
    expect(await repository.findById('workspace', 'collected')).toMatchObject({ shipping: null, fulfilmentStatus: null });
    const toPack = await repository.list('workspace', { fulfilmentStatus: 'to_pack', page: 1, pageSize: 20 });
    expect(toPack.total).toBe(1);
    expect(toPack.orders.map((item) => item.id)).toEqual(['shipped']);
  });

  it('copies shipping into a completed staff test order', async () => {
    const repository = createOrderRepository(database.db);
    const pending = order('test-pending', { mode: 'test', status: 'pending', providerObjectIds: { checkoutSession: 'cs_test_pending' } });
    await repository.create('workspace', pending);
    const completed = await repository.completeTestCheckout('workspace', { ...pending, paidAt: now, shipping, fulfilmentStatus: 'to_pack' });
    expect(completed).toMatchObject({ status: 'paid', shipping, fulfilmentStatus: 'to_pack' });
  });

  it.each([
    ['carrier', { ...shipping, carrier: 'dpd', pickupPoint: null }],
    ['pickup point', { ...shipping, pickupPoint: dpdPickupPoint }],
  ] as const satisfies readonly (readonly [string, OrderShipping])[])('rejects new orders and test completions with a legacy DPD %s without writing', async (kind, legacyShipping) => {
    const repository = createOrderRepository(database.db);
    const newOrder = order(`rejected-dpd-${kind}`, { shipping: legacyShipping, fulfilmentStatus: 'to_pack' });
    const pending = order(`pending-dpd-${kind}`, { mode: 'test', status: 'pending' });
    await repository.create('workspace', pending);
    const before = await repository.findById('workspace', pending.id);

    await expect(repository.create('workspace', newOrder)).rejects.toThrow('DPD delivery is read-only');
    await expect(repository.completeTestCheckout('workspace', {
      ...pending, paidAt: now, shipping: legacyShipping, fulfilmentStatus: 'to_pack',
    })).rejects.toThrow('DPD delivery is read-only');

    expect(await repository.findById('workspace', newOrder.id)).toBeNull();
    expect(before).toMatchObject({ status: 'pending', paidAt: null, shipping: null, fulfilmentStatus: null });
    expect(await repository.findById('workspace', pending.id)).toEqual(before);
    expect(await database.db.select().from(memberEvents).where(and(
      eq(memberEvents.tenantId, 'workspace'), inArray(memberEvents.id, [`purchase:${newOrder.id}`, `purchase-paid:${pending.id}`]),
    ))).toEqual([]);
  });

  it('never reports a shipping line as a missing product grant', async () => {
    const rows = await createOrderRepository(database.db).listPaidWithoutGrant('workspace', { paidBefore: now, limit: 100 });
    expect(rows.some((row) => row.productId.startsWith('shipping:'))).toBe(false);
  });

  it('exports the delivery columns in CSV and JSON', async () => {
    const identity: Identity = {
      userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, tenantAccess: 'staff', tenantId: 'workspace',
      tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null, memberDisplayName: null,
      memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
    };
    const ctx = { identity };
    const deps = { orders: createOrderRepository(database.db) };
    const csv = await exportOrders(ctx, { format: 'csv', fulfilmentStatus: 'to_pack' }, deps);
    expect(csv.ok).toBe(true);
    if (!csv.ok) return;
    const [header, row] = csv.value.content.split('\n');
    expect(header).toContain('shipping_rate,shipping_point,shipping_name,shipping_phone,shipping_address,shipping_postal_code,shipping_city,shipping_country,fulfilment_status');
    expect(row).toContain('"Parcel locker","WAW01M, Locker WAW01M, Main Street 1, Warsaw","Jane Buyer","\'+48600100200","Garden Street 5, Flat 2","00-950","Warsaw","PL","to_pack"');
    const json = await exportOrders(ctx, { format: 'json', fulfilmentStatus: 'to_pack' }, deps);
    expect(json.ok && JSON.parse(json.value.content)).toMatchObject([{ shipping_rate: 'Parcel locker', shipping_point: 'WAW01M, Locker WAW01M, Main Street 1, Warsaw', shipping_phone: '+48600100200', fulfilment_status: 'to_pack' }]);
  });

  it('persists shipping rates and the parcel locker map token in tenant settings', async () => {
    const tenantRepository = createTenantRepository(database.db);
    const current = await tenantRepository.findSettings('workspace');
    expect(current).toMatchObject({ shippingRates: [], inpostGeowidgetToken: null });
    if (current === null) return;
    const rates = [{ id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23 as const, carrier: 'inpost' as const, pickupPoint: 'inpost_locker' as const, active: true, deliveryEstimateDays: { min: 1, max: 2 } }];
    await writeSettings(tenantRepository, 'workspace', { shippingRates: rates, inpostGeowidgetToken: 'public-map-token' });
    expect(await tenantRepository.findSettings('workspace')).toMatchObject({ shippingRates: rates, inpostGeowidgetToken: 'public-map-token' });
    expect(await tenantRepository.findSettings('other')).toMatchObject({ shippingRates: [], inpostGeowidgetToken: null });
  });

  it('round-trips a single Furgonetka slot in both checkout and order JSONB beside the legacy InPost order', async () => {
    const snapshot = newCheckoutShippingSnapshotSchema.parse({
      rateId: 'dpd', carrier: 'furgonetka', label: 'DPD pickup', amountCents: 1499, vatRatePercent: 23, allowedCountries: ['PL'], phone: '+48500000000',
      furgonetka: { serviceId: 102, companyId: 101, carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' },
      pickupPoint: { provider: 'furgonetka', carrierCode: 'dpd', code: '001 DpD-1', name: 'Example point', address: 'Example Street 2' },
    });
    const lines = [productLine, { ...shippingLine, productId: 'shipping:dpd', name: 'DPD pickup' }];
    const snapshots = createCheckoutSnapshotRepository(database.db);
    const repository = createOrderRepository(database.db);
    await snapshots.create('workspace', { id: 'snapshot-furgonetka', tenantId: 'workspace', salesLinkId: null, lines, shipping: snapshot, currency: 'PLN', createdAt: now });
    const saved = await snapshots.findById('workspace', 'snapshot-furgonetka');
    expect(saved?.shipping).toEqual(snapshot);
    if (saved?.shipping == null) throw new Error('Missing checkout shipping');
    const stored = orderShippingFrom(saved.shipping, SIMULATED_SHIPPING_DETAILS);
    if (!stored.ok) throw new Error('Invalid order shipping');
    await repository.create('workspace', order('broker-shipping', { mode: 'test', lines, shipping: stored.value, fulfilmentStatus: 'to_pack' }));
    expect(await repository.findById('workspace', 'broker-shipping')).toMatchObject({ shipping: stored.value });
    expect(await repository.findById('workspace', 'shipped')).toMatchObject({ shipping });
    expect(await repository.findById('other', 'broker-shipping')).toBeNull();
  });

  it('reads legacy DPD JSONB while the locked shipment writer leaves it unchanged', async () => {
    const repository = createOrderRepository(database.db);
    const dpdRate = { id: 'legacy-dpd', carrier: 'dpd', pickupPoint: 'dpd_pickup', label: 'DPD Pickup', amountCents: 1499, vatRatePercent: 23, active: true };
    const storedRate = { ...dpdRate, label: ` ${dpdRate.label} ` };
    await database.db.update(tenants).set({ shippingRates: sql`${JSON.stringify([storedRate])}::jsonb` }).where(eq(tenants.id, 'other'));
    const settings = createTenantRepository(database.db);
    const rawRates = async () => (await database.db.select({ value: sql<string>`${tenants.shippingRates}::text` })
      .from(tenants).where(eq(tenants.id, 'other')))[0]?.value;
    const originalRates = await rawRates();
    expect(originalRates).toContain(storedRate.label);
    expect(await settings.findSettings('other')).toMatchObject({ shippingRates: [dpdRate] });
    expect(await writeSettings(settings, 'other', { name: 'Other workspace' })).toMatchObject({ shippingRates: [dpdRate] });
    for (const token of ['public-map-token', null]) {
      expect(await writeSettings(settings, 'other', { inpostGeowidgetToken: token })).toMatchObject({ shippingRates: [dpdRate], inpostGeowidgetToken: token });
      expect(await rawRates()).toBe(originalRates);
    }

    const snapshotShipping = { rateId: dpdRate.id, label: dpdRate.label, carrier: 'dpd', pickupPoint: dpdPickupPoint, amountCents: 1499, vatRatePercent: 23, allowedCountries: ['PL'] } as const;
    const orderShipping = { ...shipping, rateId: dpdRate.id, label: dpdRate.label, carrier: 'dpd', pickupPoint: dpdPickupPoint } as const;
    await database.db.insert(checkoutSnapshots).values({ id: 'snapshot-dpd', tenantId: 'workspace', lines: [productLine, shippingLine], shipping: { ...snapshotShipping, allowedCountries: ['PL'] }, currency: 'PLN', createdAt: now });
    expect(await createCheckoutSnapshotRepository(database.db).findById('workspace', 'snapshot-dpd')).toMatchObject({ shipping: snapshotShipping });

    const orderId = 'legacy-dpd-order';
    await repository.create('workspace', order(orderId, { fulfilmentStatus: 'to_pack' }));
    const whereOrder = and(eq(orders.tenantId, 'workspace'), eq(orders.id, orderId));
    await database.db.update(orders).set({ shipping: orderShipping }).where(whereOrder);
    expect(await repository.findById('workspace', orderId)).toMatchObject({ shipping: orderShipping, fulfilmentStatus: 'to_pack' });
    const shipment = { trackingNumber: '000123UI', shippedAt: now, shippedBy: 'buyer' };
    const attempt = await createOrderFulfilmentRepository(database.db).ship('workspace', {
      orderId, eventId: 'blocked-shipment', shipment: { ...shipment, carrier: 'other' }, email: null,
    });
    expect(attempt).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await repository.findById('workspace', orderId)).toMatchObject({ fulfilmentStatus: 'to_pack', shipping: orderShipping, shipment: null });
    expect(await database.db.select().from(orderFulfilmentEvents).where(eq(orderFulfilmentEvents.orderId, orderId))).toEqual([]);

    await database.db.update(orders).set({ fulfilmentStatus: 'shipped', shipment: { ...shipment, carrier: 'dpd' } }).where(whereOrder);
    expect(await repository.findById('workspace', orderId)).toMatchObject({ fulfilmentStatus: 'shipped', shipping: orderShipping, shipment: { ...shipment, carrier: 'dpd' } });
  });

  it('pseudonymises the delivery name, street and phone on member erasure and keeps the rate and amounts', async () => {
    const address = { name: 'Jane Buyer', line1: 'Garden Street 5', line2: 'Flat 2', postalCode: '00-950', city: 'Warsaw', country: 'PL' };
    const confirmation = (to: string, delivery: Record<string, unknown>) => ({
      tenantId: 'workspace', kind: 'welcome-sign-in', to, nextAttemptAt: now, createdAt: now,
      payload: {
        kind: 'welcome-sign-in', language: 'en', tenantName: 'Workspace', actionUrl: 'https://workspace.example.org/sign-in', productType: 'physical',
        purchase: {
          orderNumber: 'ORDER-1', verificationUrl: 'https://workspace.example.org/verify', qrImageUrl: 'https://workspace.example.org/qr.png',
          lines: [{ name: 'Printed accessory', grossCents: 4900, vatRate: 23 }], currency: 'PLN', totalCents: 6399, delivery,
        },
      },
    });
    await database.db.insert(emailOutbox).values([
      { id: 'outbox-courier', ...confirmation(' Buyer@Example.org ', { method: 'Courier', pickupPoint: null, address }) },
      { id: 'outbox-locker', ...confirmation('buyer@example.org', { method: 'Parcel locker', pickupPoint: { code: 'WAW01M', name: 'Locker WAW01M', address: 'Main Street 1, Warsaw' }, address: null }) },
      { id: 'outbox-other', ...confirmation('someone@example.org', { method: 'Courier', pickupPoint: null, address }) },
    ]);
    await createMemberErasureRepository(database.db, { compute: (tenantId, email) => `${tenantId}:${email}` }).pseudonymize('workspace', {
      memberId: 'member', deletedAt: now, tombstoneEmail: memberTombstone('member').email,
      severedUserId: memberTombstone('member').userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });
    const erased = await createOrderRepository(database.db).findById('workspace', 'shipped');
    expect(erased).toMatchObject({
      amountCents: 6399,
      lines: [productLine, shippingLine],
      fulfilmentStatus: 'to_pack',
      shipping: {
        rateId: 'locker', label: 'Parcel locker', amountCents: 1499, pickupPoint: shipping.pickupPoint, phone: null,
        address: { name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
      },
    });
    const delivery = async (id: string) => (await database.db.select({ payload: emailOutbox.payload }).from(emailOutbox).where(eq(emailOutbox.id, id)))[0]?.payload;
    expect(await delivery('outbox-courier')).toMatchObject({ purchase: { totalCents: 6399, delivery: {
      method: 'Courier', pickupPoint: null,
      address: { name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
    } } });
    expect(await delivery('outbox-locker')).toMatchObject({ purchase: { delivery: {
      method: 'Parcel locker', pickupPoint: { code: 'WAW01M', name: 'Locker WAW01M', address: 'Main Street 1, Warsaw' }, address: null,
    } } });
    expect(await delivery('outbox-other')).toMatchObject({ purchase: { delivery: { address } } });
  });

  it('pseudonymises shipment e-mail addresses only within the erased member workspace', async () => {
    const email = 'shipment-buyer@example.org';
    await database.db.insert(user).values({ id: 'shipment-buyer', email, name: 'Shipment Buyer' });
    await database.db.insert(members).values(['workspace', 'other'].map((tenantId) => ({
      id: `shipment-member-${tenantId}`, tenantId, userId: 'shipment-buyer', email, displayName: 'Shipment Buyer', createdAt: now,
    })));
    const payload = {
      kind: 'order-shipped', language: 'en', tenantName: 'Workspace',
      shipment: {
        orderNumber: 'ORDER-SHIPPED', items: ['Printed accessory'],
        delivery: { method: 'Courier', pickupPoint: null, address: shipping.address },
        carrier: 'inpost', trackingNumber: 'ABCD1234', trackingUrl: 'https://example.org/tracking/ABCD1234',
      },
    };
    await database.db.insert(emailOutbox).values(['workspace', 'other'].map((tenantId) => ({
      id: `outbox-shipment-${tenantId}`, tenantId, kind: 'order-shipped', to: ' Shipment-Buyer@Example.org ',
      nextAttemptAt: now, createdAt: now, payload,
    })));
    const stored = async (tenantId: string) => (await database.db.select().from(emailOutbox).where(eq(emailOutbox.id, `outbox-shipment-${tenantId}`)))[0];
    const otherBefore = await stored('other');
    expect(otherBefore).toBeDefined();
    const memberId = 'shipment-member-workspace';
    const tombstone = memberTombstone(memberId);
    await createMemberErasureRepository(database.db, { compute: (tenantId, value) => `${tenantId}:${value}` }).pseudonymize('workspace', {
      memberId, deletedAt: now, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });
    expect((await stored('workspace'))?.payload).toEqual({
      ...payload,
      shipment: { ...payload.shipment, delivery: { ...payload.shipment.delivery, address: {
        ...shipping.address, name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null,
      } } },
    });
    expect(await stored('other')).toEqual(otherBefore);
  });

  it('erases a member whose stored delivery data has no address object without failing or keeping a street', async () => {
    await database.db.insert(user).values({ id: 'legacy-buyer', email: 'legacy@example.org', name: 'Legacy Buyer' });
    await database.db.insert(members).values({ id: 'legacy-member', tenantId: 'workspace', userId: 'legacy-buyer', email: 'legacy@example.org', displayName: 'Legacy Buyer', createdAt: now });
    const repository = createOrderRepository(database.db);
    const legacy = { memberId: 'legacy-member' };
    await repository.create('workspace', order('legacy-address-object', { ...legacy, shipping }));
    for (const id of ['legacy-null-address', 'legacy-missing-address', 'legacy-string-address', 'legacy-scalar']) {
      await repository.create('workspace', order(id, { ...legacy, shipping }));
    }
    const withoutAddress = Object.fromEntries(Object.entries(shipping).filter(([key]) => key !== 'address'));
    const rawShipping = {
      'legacy-null-address': { ...shipping, address: null },
      'legacy-missing-address': withoutAddress,
      'legacy-string-address': { ...shipping, address: 'Garden Street 5' },
      'legacy-scalar': null,
    };
    for (const [id, value] of Object.entries(rawShipping)) {
      await database.db.update(orders).set({ shipping: sql`${JSON.stringify(value)}::jsonb` }).where(eq(orders.id, id));
    }
    await createMemberErasureRepository(database.db, { compute: (tenantId, email) => `${tenantId}:${email}` }).pseudonymize('workspace', {
      memberId: 'legacy-member', deletedAt: now, tombstoneEmail: memberTombstone('legacy-member').email,
      severedUserId: memberTombstone('legacy-member').userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });
    const stored = async (id: string) => (await database.db.select({ shipping: sql<unknown>`${orders.shipping}` }).from(orders).where(eq(orders.id, id)))[0]?.shipping;
    expect(await stored('legacy-address-object')).toMatchObject({
      phone: null, address: { name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null, postalCode: '00-950' },
    });
    expect(await stored('legacy-null-address')).toEqual({ ...shipping, address: null, phone: null });
    expect(await stored('legacy-missing-address')).toEqual({ ...withoutAddress, phone: null });
    expect(await stored('legacy-string-address')).toEqual({ ...shipping, address: { name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null }, phone: null });
    expect(await stored('legacy-scalar')).toBeNull();
  });
});
