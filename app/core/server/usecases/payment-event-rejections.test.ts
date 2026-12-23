import { describe, expect, it, vi } from 'vitest';

import {
  appError,
  err,
  internal,
  notFound,
  ok,
  paymentEventRejectedEmail,
  paymentEventRejectedOutboxId,
  prerenderedTransactionalPayload,
  renderEmailOutboxPayload,
  tenantSettingsSchema,
  validation,
  type AppError,
  type Identity,
  type Order,
  type PaymentEventRejection,
  type Result,
  type StaffRole,
} from '#core/domain/index.js';

import type { EmailOutboxEnqueueInput, PaymentEventRejectionRepository, PaymentWebhookEvent } from '../ports.js';
import { NO_CUSTOM_DOMAIN, SURFACE_SCENARIOS, type SurfaceScenario } from '../testing/surface-origin-fakes.js';
import {
  listPaymentEventRejections,
  recordStripeWebhookOutcome,
  type PaymentEventRejectionDeps,
} from './payment-event-rejections.js';

const tenant = { id: 'tenant-acme', slug: 'acme', name: 'Acme' };

const alertId = (email: string): string => paymentEventRejectedOutboxId(tenant.id, 'evt_paid', email);

const createRejectionStore = () => {
  const rows = new Map<string, PaymentEventRejection>();
  const repository: PaymentEventRejectionRepository = {
    recordSourceRefusal: async (tenantId, rejection) => { await repository.record(tenantId, rejection); },
    record: async (tenantId, rejection) => {
      const key = `${tenantId}:${rejection.eventId}`;
      const existing = rows.get(key);
      const { seenAt, ...fields } = rejection;
      const row: PaymentEventRejection = existing === undefined
        ? { tenantId, ...fields, firstSeenAt: seenAt, lastSeenAt: seenAt, attempts: 1, resolvedAt: null }
        : { ...existing, ...fields, lastSeenAt: seenAt, attempts: existing.attempts + 1, resolvedAt: null };
      rows.set(key, row);
      return row;
    },
    resolve: async (tenantId, eventId, resolvedAt) => {
      const existing = rows.get(`${tenantId}:${eventId}`);
      if (existing !== undefined && existing.resolvedAt === null) rows.set(`${tenantId}:${eventId}`, { ...existing, resolvedAt });
    },
    listUnresolved: async (tenantId, limit) =>
      [...rows.values()].filter((row) => row.tenantId === tenantId && row.resolvedAt === null).slice(0, limit),
  };
  return { rows, repository };
};

const paidCheckout = (overrides: Partial<PaymentWebhookEvent> = {}, paymentStatus: 'paid' | 'unpaid' | 'no_payment_required' | null = 'paid'): PaymentWebhookEvent => ({
  id: 'evt_paid',
  type: 'checkout.session.completed',
  objectId: 'cs_paid',
  livemode: true,
  mode: 'live',
  checkoutSession: {
    email: 'buyer@example.com',
    paymentStatus,
    subscriptionId: null,
    paymentIntentId: 'pi_paid',
    metadata: { tenantId: tenant.id, productId: 'product-1', priceId: null, memberEmail: null, language: 'en' },
  },
  ...overrides,
});

const liveOrder: Order = {
  mode: 'live', id: 'order-1', tenantId: tenant.id, memberId: 'member-1', productId: 'product-1', priceId: null, kind: 'one_time',
  status: 'paid', amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'cs_paid' },
  couponId: null, discountCents: 0, createdAt: '2026-11-20T09:00:00.000Z',
};

const setup = (options: {
  order?: Order | null;
  staff?: Array<{ userId: string; email: string; staffRole: StaffRole; language: 'en' | 'pl' | null }>;
  supportEmail?: string;
  surfaces?: SurfaceScenario;
} = {}) => {
  const store = createRejectionStore();
  const outbox = new Map<string, EmailOutboxEnqueueInput>();
  let now = '2026-11-20T10:00:00.000Z';
  const logger = { error: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() };
  const dispatchEmail = vi.fn<() => void>();
  let order = options.order ?? null;
  const findOrder = vi.fn(async (): Promise<Order | null> => order);
  const deps: PaymentEventRejectionDeps = {
    paymentEventRejections: store.repository,
    paymentRefunds: { findOrderByProviderObjectIds: findOrder },
    tenantAccess: {
      listStaffForTenant: async (tenantId) => tenantId === tenant.id ? options.staff ?? [
        { userId: 'owner-1', email: 'owner@example.com', staffRole: 'owner', language: 'pl' },
        { userId: 'admin-1', email: 'admin@example.com', staffRole: 'admin', language: 'en' },
      ] : [],
    },
    tenants: {
      findSettings: async () => options.supportEmail === undefined ? null : tenantSettingsSchema.parse({
        name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
        supportEmail: options.supportEmail, defaultLanguage: 'pl',
      }),
    },
    surfaceOrigins: (options.surfaces ?? NO_CUSTOM_DOMAIN).origins(tenant.id, { appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false }),
    emailOutbox: {
      enqueue: async (input) => {
        if (!outbox.has(input.id)) outbox.set(input.id, input);
        return ok({ id: input.id });
      },
    },
    clock: { nowIso: () => now },
    logger,
    dispatchEmail,
  };
  return {
    deps, store, outbox, logger, dispatchEmail, findOrder,
    advance: (next: string) => { now = next; },
    setOrder: (next: Order | null) => { order = next; },
  };
};

type Outcome = Result<{ processed: boolean }, AppError>;

const refused: Outcome = err(validation('Checkout snapshot not found'));

describe('recordStripeWebhookOutcome', () => {
  it.each(['evt_marker_ok', 'evt_line\nbreak\u001b'])('logs safe event identifiers without changing the stored identifier: %j', async (eventId) => {
    const { deps, store, logger } = setup();
    deps.emailOutbox.enqueue = async () => { throw new Error('Queue unavailable'); };
    const loggedId = eventId === 'evt_marker_ok' ? eventId : 'invalid';
    await recordStripeWebhookOutcome(tenant, paidCheckout({ id: eventId }), refused, deps);
    expect([...store.rows.values()]).toMatchObject([{ eventId }]);
    expect(logger.error.mock.calls.map(([message]) => message)).toEqual([
      `[payment-webhook-rejected] tenant=${tenant.id} event=${loggedId} type=checkout.session.completed reason=validation`,
      `[stripe-webhook] could not notify staff tenant=${tenant.id} event=${loggedId}`,
    ]);
    for (const [message] of logger.error.mock.calls) expect(message.split('\n')).toHaveLength(1);
  });

  it('records a refused paid checkout session, logs the operator marker and e-mails the workspace staff', async () => {
    const { deps, store, outbox, logger, dispatchEmail } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toEqual([{
      tenantId: tenant.id,
      eventId: 'evt_paid',
      eventType: 'checkout.session.completed',
      checkoutSessionId: 'cs_paid',
      reasonCode: 'validation',
      reasonMessage: 'Checkout snapshot not found',
      firstSeenAt: '2026-11-20T10:00:00.000Z',
      lastSeenAt: '2026-11-20T10:00:00.000Z',
      attempts: 1,
      resolvedAt: null,
    }]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      `[payment-webhook-rejected] tenant=${tenant.id} event=evt_paid type=checkout.session.completed reason=validation`,
    );
    expect([...outbox.values()].map((input) => [input.id, input.to])).toEqual([
      [alertId('owner@example.com'), 'owner@example.com'],
      [alertId('admin@example.com'), 'admin@example.com'],
    ]);
    const [queued] = [...outbox.values()];
    expect(queued).toMatchObject({ tenantId: tenant.id, onConflict: 'keep-existing', sourceApp: 'payment-event-rejections', tenantTransportRequired: false });
    const message = paymentEventRejectedEmail('pl', {
      tenantName: 'Acme',
      eventId: 'evt_paid',
      checkoutSessionId: 'cs_paid',
      reasonCode: 'validation',
      reasonMessage: 'Checkout snapshot not found',
      firstSeenAt: '2026-11-20T10:00:00.000Z',
      studioUrl: 'https://acme.example.com/panel/sales',
    });
    expect(queued?.payload).toStrictEqual(prerenderedTransactionalPayload(message));
    expect(renderEmailOutboxPayload(queued?.payload).data).toStrictEqual(message);
    expect(paymentEventRejectedEmail('en', {
      tenantName: 'Acme', eventId: 'evt_paid', checkoutSessionId: 'cs_paid', reasonCode: 'validation',
      reasonMessage: 'Checkout snapshot not found', firstSeenAt: '2026-11-20T10:00:00.000Z', studioUrl: 'https://acme.example.com/panel/sales',
    })).toStrictEqual(renderEmailOutboxPayload([...outbox.values()][1]?.payload).data);
    expect(dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('records a failed renewal invoice lookup and keeps staff outbox alerts idempotent on redelivery', async () => {
    const { deps, store, outbox, dispatchEmail, advance } = setup();
    const event: PaymentWebhookEvent = {
      id: 'evt_invoice_lookup', type: 'invoice.paid', objectId: 'in_1', livemode: true, mode: 'live',
      checkoutSession: null, invoiceNeedsPaymentLookup: true,
    };
    const failure = err(internal('Stripe invoice enrichment failed'));
    const enqueue = vi.spyOn(deps.emailOutbox, 'enqueue');

    await recordStripeWebhookOutcome(tenant, event, failure, deps);
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, event, failure, deps);

    expect([...store.rows.values()]).toEqual([expect.objectContaining({
      eventId: event.id, eventType: event.type, checkoutSessionId: null, attempts: 2, resolvedAt: null,
    })]);
    expect([...outbox.values()].map(({ id, to }) => [id, to])).toEqual([
      [paymentEventRejectedOutboxId(tenant.id, event.id, 'owner@example.com'), 'owner@example.com'],
      [paymentEventRejectedOutboxId(tenant.id, event.id, 'admin@example.com'), 'admin@example.com'],
    ]);
    expect(enqueue).toHaveBeenCalledTimes(4);
    expect(enqueue.mock.calls.every(([input]) => input.onConflict === 'keep-existing')).toBe(true);
    expect(dispatchEmail).toHaveBeenCalledTimes(2);

    advance('2026-11-20T12:00:00.000Z');
    const recovered = { ...event };
    delete recovered.invoiceNeedsPaymentLookup;
    await recordStripeWebhookOutcome(tenant, recovered, ok({ processed: true }), deps);

    expect([...store.rows.values()]).toEqual([expect.objectContaining({
      eventId: event.id, attempts: 2, resolvedAt: '2026-11-20T12:00:00.000Z',
    })]);
    expect(enqueue).toHaveBeenCalledTimes(4);
    expect(dispatchEmail).toHaveBeenCalledTimes(2);
  });

  it.each<[Partial<PaymentWebhookEvent>, boolean]>([
    [{ mode: 'test', livemode: false }, true],
    [{ mode: 'test', livemode: true }, true],
    [{ mode: 'live', livemode: false }, true],
    [{ foreignTenant: true }, true],
    [{}, false],
    [{ type: 'invoice.payment_failed' }, true],
  ])('does not record or notify an ineligible invoice lookup failure: %j, lookup=%s', async (overrides, needsLookup) => {
    const { deps, store, outbox, dispatchEmail } = setup();
    const event: PaymentWebhookEvent = {
      id: 'evt_invoice_ineligible', type: 'invoice.paid', objectId: 'in_1', livemode: true, mode: 'live',
      checkoutSession: null, ...(needsLookup ? { invoiceNeedsPaymentLookup: true as const } : {}), ...overrides,
    };

    await recordStripeWebhookOutcome(tenant, event, err(internal()), deps);

    expect(store.rows.size).toBe(0);
    expect(outbox.size).toBe(0);
    expect(dispatchEmail).not.toHaveBeenCalled();
  });

  it.each(SURFACE_SCENARIOS)('links the alert to the Studio sales page: $name', async (surfaces) => {
    const { deps, outbox } = setup({ surfaces });
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    expect(renderEmailOutboxPayload([...outbox.values()][0]?.payload).data).toMatchObject({
      text: expect.stringContaining(`https://${surfaces.host('studio', 'acme.example.com')}/panel/sales`),
    });
  });

  it('counts every retry of the same event and keeps the first sighting', async () => {
    const { deps, store, advance } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    advance('2026-11-20T13:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toMatchObject([{
      eventId: 'evt_paid', attempts: 3, firstSeenAt: '2026-11-20T10:00:00.000Z', lastSeenAt: '2026-11-20T13:00:00.000Z',
    }]);
  });

  it('a retry after a successful first queue adds no second e-mail', async () => {
    const { deps, outbox, dispatchEmail, advance } = setup({ staff: [
      { userId: 'owner-1', email: 'owner@example.com', staffRole: 'owner', language: null },
      { userId: 'owner-2', email: 'second-owner@example.com', staffRole: 'owner', language: 'en' },
    ] });
    const enqueue = vi.spyOn(deps.emailOutbox, 'enqueue');

    for (let attempt = 0; attempt < 4; attempt += 1) {
      advance(`2026-11-20T1${String(attempt)}:00:00.000Z`);
      await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    }

    expect(enqueue).toHaveBeenCalledTimes(8);
    expect(new Set(enqueue.mock.calls.map(([input]) => input.id))).toEqual(new Set([
      alertId('owner@example.com'),
      alertId('second-owner@example.com'),
    ]));
    expect(dispatchEmail).toHaveBeenCalledTimes(4);
    expect([...outbox.values()].map((input) => [input.id, input.to])).toEqual([
      [alertId('owner@example.com'), 'owner@example.com'],
      [alertId('second-owner@example.com'), 'second-owner@example.com'],
    ]);
    expect(enqueue.mock.calls.every(([input]) => input.onConflict === 'keep-existing')).toBe(true);
  });

  it('queueing fails on the first refusal, a retry queues it', async () => {
    const { deps, store, outbox, logger, dispatchEmail, advance } = setup();
    const enqueue = deps.emailOutbox.enqueue;
    deps.emailOutbox.enqueue = async () => { throw new Error('outbox unavailable'); };

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    expect(logger.error).toHaveBeenCalledWith(`[stripe-webhook] could not notify staff tenant=${tenant.id} event=evt_paid`);
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain('could not record outcome');

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', attempts: 1, resolvedAt: null }]);
    expect(outbox.size).toBe(0);
    expect(dispatchEmail).not.toHaveBeenCalled();

    deps.emailOutbox.enqueue = enqueue;
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', attempts: 2 }]);
    expect([...outbox.values()].map((input) => [input.id, input.to])).toEqual([
      [alertId('owner@example.com'), 'owner@example.com'],
      [alertId('admin@example.com'), 'admin@example.com'],
    ]);
    expect(dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('an outbox that refuses the alert on the first refusal is filled by the retry', async () => {
    const { deps, store, outbox, logger, dispatchEmail, advance } = setup();
    const enqueue = deps.emailOutbox.enqueue;
    deps.emailOutbox.enqueue = async () => err(internal('outbox unavailable'));

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', attempts: 1, resolvedAt: null }]);
    expect(outbox.size).toBe(0);
    expect(dispatchEmail).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(`[payment-webhook-rejected] staff e-mail not queued tenant=${tenant.id} event=evt_paid`));

    deps.emailOutbox.enqueue = enqueue;
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', attempts: 2 }]);
    expect([...outbox.values()].map((input) => input.id)).toEqual([
      alertId('owner@example.com'),
      alertId('admin@example.com'),
    ]);
    expect(dispatchEmail).toHaveBeenCalledTimes(1);
  });

  it('sends the alert to the workspace support address when one is set', async () => {
    const { deps, outbox } = setup({ supportEmail: 'support@example.com' });

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...outbox.values()].map((input) => [input.id, input.to, input.payload])).toEqual([
      [alertId('support@example.com'), 'support@example.com', prerenderedTransactionalPayload(paymentEventRejectedEmail('pl', {
        tenantName: 'Acme', eventId: 'evt_paid', checkoutSessionId: 'cs_paid', reasonCode: 'validation',
        reasonMessage: 'Checkout snapshot not found', firstSeenAt: '2026-11-20T10:00:00.000Z', studioUrl: 'https://acme.example.com/panel/sales',
      }))],
    ]);
  });

  it('reaches the admins of a workspace without a direct owner, once per address', async () => {
    const { deps, outbox } = setup({ staff: [
      { userId: 'admin-1', email: 'admin@example.com', staffRole: 'admin', language: 'en' },
      { userId: 'admin-2', email: 'admin@example.com', staffRole: 'admin', language: 'pl' },
      { userId: 'admin-3', email: 'second-admin@example.com', staffRole: 'admin', language: null },
    ] });

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...outbox.values()].map((input) => input.to)).toEqual(['admin@example.com', 'second-admin@example.com']);
  });

  it('a retry that lists the staff in another order fills only the address the first queue missed', async () => {
    const owner = { userId: 'owner-1', email: 'owner@example.com', staffRole: 'owner', language: 'pl' } as const;
    const admin = { userId: 'admin-1', email: 'admin@example.com', staffRole: 'admin', language: 'en' } as const;
    const { deps, outbox, advance } = setup({ staff: [owner, admin] });
    const enqueue = deps.emailOutbox.enqueue;
    deps.emailOutbox.enqueue = async (input) => input.to === admin.email ? err(internal('outbox unavailable')) : enqueue(input);

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    deps.emailOutbox.enqueue = enqueue;
    deps.tenantAccess = { listStaffForTenant: async () => [admin, owner] };
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...outbox.values()].map((input) => input.to).sort()).toEqual([admin.email, owner.email]);
  });

  it('a staff member added between deliveries gets one e-mail and the others no second', async () => {
    const owner = { userId: 'owner-1', email: 'owner@example.com', staffRole: 'owner', language: 'pl' } as const;
    const admin = { userId: 'admin-1', email: 'admin@example.com', staffRole: 'admin', language: 'en' } as const;
    const added = { userId: 'admin-2', email: 'new-admin@example.com', staffRole: 'admin', language: null } as const;
    const { deps, outbox, advance } = setup({ staff: [owner, admin] });

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    deps.tenantAccess = { listStaffForTenant: async () => [added, owner, admin] };
    advance('2026-11-20T11:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...outbox.values()].map((input) => input.to).sort()).toEqual([admin.email, added.email, owner.email]);
  });

  it('marks the record resolved when a later delivery of the same event succeeds', async () => {
    const { deps, store, advance } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    advance('2026-11-21T09:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), ok({ processed: true }), deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', attempts: 1, resolvedAt: '2026-11-21T09:00:00.000Z' }]);
    expect(await deps.paymentEventRejections.listUnresolved(tenant.id, 10)).toEqual([]);
  });

  it('keeps the record open when a later delivery is acknowledged without an order', async () => {
    const { deps, store, advance } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    advance('2026-11-21T09:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), ok({ processed: false }), deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', resolvedAt: null }]);
  });

  it('marks the record resolved when a later duplicate delivery finds the order already recorded', async () => {
    const { deps, store, advance, setOrder } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    setOrder(liveOrder);
    advance('2026-11-21T09:00:00.000Z');
    await recordStripeWebhookOutcome(tenant, paidCheckout(), ok({ processed: false }), deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', resolvedAt: '2026-11-21T09:00:00.000Z' }]);
  });

  it('records a refused asynchronous payment that succeeded', async () => {
    const { deps, store } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout({ id: 'evt_async', type: 'checkout.session.async_payment_succeeded' }), refused, deps);

    expect([...store.rows.values()].map((row) => [row.eventId, row.eventType])).toEqual([
      ['evt_async', 'checkout.session.async_payment_succeeded'],
    ]);
  });

  it('keeps the infrastructure detail of an internal failure out of the record and the e-mail', async () => {
    const { deps, store, outbox } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), err(internal('Payment fulfillment failed: duplicate key buyer@example.com')), deps);

    expect([...store.rows.values()]).toMatchObject([{ reasonCode: 'internal', reasonMessage: 'Payment processing failed unexpectedly' }]);
    expect(JSON.stringify([...outbox.values()])).not.toContain('buyer@example.com');
  });

  it.each<[string, AppError, string]>([
    ['an interpolated not-found message', notFound('No published product "buyer@example.com" in this tenant'), 'A record the payment refers to was not found'],
    ['an unknown validation message', validation('Unexpected value buyer@example.com'), 'The payment did not pass validation'],
    ['a message of another code', appError('integration_unavailable', 'Provider said buyer@example.com'), 'The payment could not be processed'],
  ])('stores and mails a fixed reason for %s', async (_label, error, reason) => {
    const { deps, store, outbox } = setup();

    await recordStripeWebhookOutcome(tenant, paidCheckout(), err(error), deps);

    expect([...store.rows.values()]).toMatchObject([{ reasonCode: error.code, reasonMessage: reason }]);
    expect([...outbox.values()].map((input) => renderEmailOutboxPayload(input.payload).data?.text)).toStrictEqual([expect.stringContaining(reason), expect.stringContaining(reason)]);
    expect(JSON.stringify([...store.rows.values(), ...outbox.values()])).not.toContain('buyer@example.com');
  });

  it.each<[string, PaymentWebhookEvent, Outcome]>([
    ['an unpaid session', paidCheckout({}, 'unpaid'), refused],
    ['a session that needed no payment', paidCheckout({}, 'no_payment_required'), refused],
    ['a session without a payment status', paidCheckout({}, null), refused],
    ['a completed event without session data', paidCheckout({ checkoutSession: null }), err(validation('Stripe checkout event is missing session data'))],
    ['a test-mode session', paidCheckout({ id: 'test:evt_paid', mode: 'test', livemode: false }), refused],
    ['a live event delivered with livemode false', paidCheckout({ livemode: false }), refused],
    ['a foreign-tenant event', paidCheckout({ foreignTenant: true }), refused],
    ['a failed asynchronous payment', paidCheckout({ type: 'checkout.session.async_payment_failed' }), refused],
    ['an invoice event', { id: 'evt_invoice', type: 'invoice.paid', objectId: 'in_1', checkoutSession: null }, refused],
    ['a delivery another worker is still processing', paidCheckout(), err(appError('conflict', 'Payment event is being processed'))],
    ['an accepted delivery', paidCheckout(), ok({ processed: true })],
  ])('records nothing for %s', async (_label, event, outcome) => {
    const { deps, store, outbox, logger, dispatchEmail } = setup();

    await recordStripeWebhookOutcome(tenant, event, outcome, deps);

    expect(store.rows.size).toBe(0);
    expect(outbox.size).toBe(0);
    expect(logger.error).not.toHaveBeenCalled();
    expect(dispatchEmail).not.toHaveBeenCalled();
  });

  it('records nothing when the refused delivery already has an order for its checkout session', async () => {
    const { deps, store, outbox, findOrder } = setup({ order: liveOrder });

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect(findOrder).toHaveBeenCalledWith(tenant.id, { checkoutSession: 'cs_paid' }, 'live');
    expect(store.rows.size).toBe(0);
    expect(outbox.size).toBe(0);
  });

  it('resolves the record and e-mails nobody when a concurrent delivery commits the order while it is being recorded', async () => {
    const { deps, store, outbox, dispatchEmail, findOrder } = setup();
    findOrder.mockResolvedValueOnce(null).mockResolvedValue(liveOrder);

    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);

    expect([...store.rows.values()]).toMatchObject([{ eventId: 'evt_paid', resolvedAt: '2026-11-20T10:00:00.000Z' }]);
    expect(outbox.size).toBe(0);
    expect(dispatchEmail).not.toHaveBeenCalled();
  });

  it('propagates a failing refusal record write', async () => {
    const { deps, logger, outbox } = setup();
    deps.paymentEventRejections.record = async () => { throw new Error('database unavailable'); };

    await expect(recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps)).rejects.toThrow('database unavailable');

    expect(outbox.size).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      `[payment-webhook-rejected] tenant=${tenant.id} event=evt_paid type=checkout.session.completed reason=validation`,
    );
  });

  it('propagates a failing refusal resolution write', async () => {
    const { deps } = setup();
    deps.paymentEventRejections.resolve = async () => { throw new Error('database unavailable'); };

    await expect(recordStripeWebhookOutcome(tenant, paidCheckout(), ok({ processed: true }), deps)).rejects.toThrow('database unavailable');
  });
});

const identity = (staffRole: StaffRole | null, tenantId = tenant.id): Identity => ({
  userId: 'user-1',
  email: 'staff@example.com',
  name: 'Staff',
  emailVerified: true,
  tenantAccess: staffRole === null ? 'member' : 'staff',
  tenantId,
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole,
  memberId: staffRole === null ? 'member-1' : null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

describe('listPaymentEventRejections', () => {
  const seeded = async () => {
    const { deps } = setup();
    await recordStripeWebhookOutcome(tenant, paidCheckout(), refused, deps);
    await recordStripeWebhookOutcome({ ...tenant, id: 'tenant-studio', slug: 'studio' }, paidCheckout({ id: 'evt_studio' }), refused, deps);
    return deps;
  };

  it.each<StaffRole>(['owner', 'admin'])('lists the unresolved records of the workspace for an %s', async (staffRole) => {
    const deps = await seeded();

    const result = await listPaymentEventRejections({ identity: identity(staffRole) }, {}, deps);

    expect(result).toMatchObject({ ok: true, value: { rejections: [{ tenantId: tenant.id, eventId: 'evt_paid', attempts: 1 }] } });
    expect(result.ok && result.value.rejections).toHaveLength(1);
  });

  it('forbids a member without the reconciliation capability', async () => {
    const deps = await seeded();

    expect(await listPaymentEventRejections({ identity: identity(null) }, {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('refuses an invalid limit', async () => {
    const deps = await seeded();

    expect(await listPaymentEventRejections({ identity: identity('owner') }, { limit: 0 }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});
