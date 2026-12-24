import { describe, expect, it, vi } from 'vitest';

import { appError, err, FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, internal, ok, validation, type AppError, type FreeCheckoutEvent, type Result, type Tenant } from '#core/domain/index.js';

import { createFreeCheckoutFulfilmentFake } from '../testing/free-checkout-fulfilment-fake.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import {
  dispatchFreeCheckoutFulfilments,
  freeCheckoutRetryDelayMs,
  fulfilFreeCheckout,
  type DispatchFreeCheckoutFulfilmentsDeps,
} from './free-checkout-fulfilment.js';
import { FREE_CHECKOUT_FULFILMENT_CLOSED, PAYMENT_EVENT_IN_PROGRESS } from './stripe-webhook.js';

const tenant: Tenant = { id: 'tenant-a', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const startedAt = '2026-12-22T10:00:00.000Z';

const freeEvent = (captureId = 'capture-1'): FreeCheckoutEvent => ({
  id: `event_free_${captureId}`,
  type: 'checkout.session.completed',
  objectId: `free_${captureId}`,
  checkoutSession: {
    email: 'buyer@example.com',
    paymentStatus: 'no_payment_required',
    subscriptionId: null,
    paymentIntentId: null,
    invoiceId: null,
    amountTotalCents: 0,
    discountTotalCents: 0,
    metadata: {
      tenantId: tenant.id,
      productId: 'book',
      priceId: null,
      memberEmail: 'buyer@example.com',
      language: 'en',
      checkoutConsentCaptureId: captureId,
      couponCheckoutSessionId: null,
      checkoutSnapshotId: `snapshot-${captureId}`,
      salesLinkId: null,
    },
  },
});

type Step = 'ok' | 'throw' | AppError;

const harness = async (steps: Step[] = []) => {
  let now = startedAt;
  const processed = new Set<string>();
  const intents = createFreeCheckoutFulfilmentFake(processed);
  const stock = createStockRepositoryFake();
  stock.track(tenant.id, 'book', 1);
  const reserved = await stock.repository.reserve(tenant.id, {
    checkoutSnapshotId: 'snapshot-capture-1', items: [{ productId: 'book', quantity: 1 }], expiresAt: '2026-12-22T10:36:00.000Z', now,
  });
  expect(reserved.ok).toBe(true);
  const applied: string[] = [];
  const fulfil = vi.fn(async (_tenant: Tenant, event: FreeCheckoutEvent): Promise<Result<{ processed: boolean }, AppError>> => {
    await Promise.resolve();
    if (processed.has(event.id)) return ok({ processed: true });
    const step = steps.shift() ?? 'ok';
    if (step === 'throw') throw new Error('Order storage unavailable');
    if (step !== 'ok') return err(step);
    processed.add(event.id);
    applied.push(event.id);
    return ok({ processed: true });
  });
  const logger = { warn: vi.fn(), error: vi.fn() };
  const deps: DispatchFreeCheckoutFulfilmentsDeps = {
    freeCheckoutFulfilments: intents.repository,
    stock: stock.repository,
    tenants: { findById: async (tenantId) => tenantId === tenant.id ? tenant : null },
    clock: { nowIso: () => now },
    logger,
    fulfil,
  };
  const advance = (ms: number) => { now = new Date(Date.parse(now) + ms).toISOString(); };
  const advanceToDue = () => {
    const [intent] = intents.intents;
    if (intent?.nextAttemptAt != null) now = intent.nextAttemptAt;
  };
  return { deps, intents: intents.intents, stock, fulfil, applied, logger, advance, advanceToDue };
};

describe('fulfilFreeCheckout', () => {
  it('completes the intent when the inline fulfilment succeeds', async () => {
    const { deps, intents, applied, stock } = await harness();
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(ok('completed'));
    expect(intents).toMatchObject([{ eventId: 'event_free_capture-1', status: 'completed', attempts: 1, lockedAt: null }]);
    expect(applied).toEqual(['event_free_capture-1']);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
  });

  it.each<[string, Step]>([
    ['throws', 'throw'],
    ['returns internal', internal('Order storage unavailable')],
    ['finds the event in progress', appError('conflict', PAYMENT_EVENT_IN_PROGRESS)],
  ])('keeps the intent pending and the hold in place when fulfilment %s', async (_label, step) => {
    const { deps, intents, stock } = await harness([step]);
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(ok('pending'));
    expect(intents).toMatchObject([{
      status: 'pending', attempts: 1, lockedAt: null,
      nextAttemptAt: new Date(Date.parse(startedAt) + freeCheckoutRetryDelayMs(1)).toISOString(),
    }]);
    expect(intents[0]?.lastError).toMatch(/^(thrown|internal|conflict)$/);
    expect(stock.levels.get(tenant.id, 'book')).toMatchObject({ onHand: 1, reserved: 1 });
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
  });

  it('fails the intent, releases the hold and returns a deterministic error', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock } = await harness([refused]);
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation', nextAttemptAt: null }]);
    expect(stock.levels.get(tenant.id, 'book')).toMatchObject({ onHand: 1, reserved: 0 });
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
  });

  it('returns the refusal and releases the hold when erasure closed the intent before fulfilment', async () => {
    const closed = appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED);
    const { deps, intents, stock, applied } = await harness([closed]);
    deps.freeCheckoutFulfilments.open = async (tenantId, input) => {
      const opened = await createFreeCheckoutFulfilmentFake().repository.open(tenantId, input);
      if (opened === null) return null;
      intents.push({ ...opened.intent, status: 'failed', lockedAt: null, lastError: 'member_erased' });
      return opened;
    };
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(closed));
    expect(applied).toEqual([]);
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'member_erased' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
  });

  it('releases the hold of a refused attempt whose intent erasure closed meanwhile', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock } = await harness([refused]);
    const fulfil = deps.fulfil;
    deps.fulfil = async (...input) => {
      const result = await fulfil(...input);
      Object.assign(intents[0] ?? {}, { status: 'failed', lockedAt: null, nextAttemptAt: null, lastError: 'member_erased' });
      return result;
    };
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'member_erased' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
  });

  it('answers a transient attempt with an error and releases its hold when erasure closed the intent before the settlement', async () => {
    const { deps, intents, stock, applied, advance } = await harness([internal('Order storage unavailable')]);
    const settle = deps.freeCheckoutFulfilments.settle;
    vi.spyOn(deps.freeCheckoutFulfilments, 'settle').mockImplementationOnce(async (...input) => {
      Object.assign(intents[0] ?? {}, { status: 'failed', lockedAt: null, nextAttemptAt: null, lastError: 'member_erased' });
      return settle(...input);
    });
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(internal()));
    expect(applied).toEqual([]);
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'member_erased' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    advance(60 * 60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
  });

  it('releases the hold and propagates when the intent cannot be stored', async () => {
    const { deps, stock, fulfil } = await harness();
    deps.freeCheckoutFulfilments.open = async () => { throw new Error('Intent storage unavailable'); };
    await expect(fulfilFreeCheckout(tenant, freeEvent(), deps)).rejects.toThrow('Intent storage unavailable');
    expect(fulfil).not.toHaveBeenCalled();
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
  });
});

describe('fulfilFreeCheckout when the settlement write fails', () => {
  const unavailable = () => new Error('Intent storage unavailable');

  it('answers a completed attempt with success and lets the dispatcher complete the intent without applying it again', async () => {
    const { deps, intents, stock, applied, logger, advanceToDue } = await harness();
    vi.spyOn(deps.freeCheckoutFulfilments, 'settle').mockRejectedValueOnce(unavailable());
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(ok('completed'));
    expect(intents).toMatchObject([{ status: 'pending', attempts: 1 }]);
    expect(logger.error).toHaveBeenCalledWith('[free-checkout] settlement failed tenant=tenant-a event=event_free_capture-1 attempts=1: Intent storage unavailable');
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(intents).toMatchObject([{ status: 'completed' }]);
    expect(applied).toEqual(['event_free_capture-1']);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
  });

  it('answers a transient attempt with success, keeps the hold and leaves the intent to the dispatcher', async () => {
    const { deps, intents, stock, applied, advanceToDue } = await harness([internal()]);
    vi.spyOn(deps.freeCheckoutFulfilments, 'settle').mockRejectedValueOnce(unavailable());
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(ok('pending'));
    expect(intents).toMatchObject([{ status: 'pending', attempts: 1 }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(applied).toEqual(['event_free_capture-1']);
  });

  it('answers a refusal with its own error, repeats the closing write and never redelivers the intent', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock, fulfil, advance } = await harness([refused]);
    vi.spyOn(deps.freeCheckoutFulfilments, 'close').mockRejectedValueOnce(unavailable());
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    advance(60 * 60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
    expect(fulfil).toHaveBeenCalledOnce();
  });

  it('releases the hold of a refusal whose closing write was stored but not acknowledged', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock, advance } = await harness([refused]);
    const store = deps.freeCheckoutFulfilments.close;
    vi.spyOn(deps.freeCheckoutFulfilments, 'close').mockImplementationOnce(async (...input) => {
      await store(...input);
      throw unavailable();
    });
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    advance(60 * 60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
  });

  it('releases the hold of a refusal whose last closing write was stored but not acknowledged', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock, logger, advance } = await harness([refused]);
    const store = deps.freeCheckoutFulfilments.close;
    const close = vi.spyOn(deps.freeCheckoutFulfilments, 'close')
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockImplementationOnce(async (...input) => {
        await store(...input);
        throw unavailable();
      });
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(close).toHaveBeenCalledTimes(3);
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(logger.error.mock.calls).toEqual([
      ['[free-checkout] settlement failed tenant=tenant-a event=event_free_capture-1 attempts=1: Intent storage unavailable'],
    ]);
    advance(60 * 60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
  });

  it('keeps the hold of a refusal when neither its closing write nor the stored status is available', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, stock } = await harness([refused]);
    vi.spyOn(deps.freeCheckoutFulfilments, 'close').mockRejectedValue(unavailable());
    const lockStatus = vi.spyOn(deps.freeCheckoutFulfilments, 'lockStatus').mockRejectedValue(unavailable());
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(lockStatus).toHaveBeenCalledOnce();
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
  });

  it('answers a refusal with its own error while the closing write stays unavailable, and closes the intent on the next refusal', async () => {
    const refused = validation('Checkout snapshot not found');
    const { deps, intents, stock, logger, advanceToDue } = await harness([refused, refused]);
    const close = vi.spyOn(deps.freeCheckoutFulfilments, 'close').mockRejectedValue(unavailable());
    expect(await fulfilFreeCheckout(tenant, freeEvent(), deps)).toEqual(err(refused));
    expect(intents).toMatchObject([{ status: 'pending', attempts: 1 }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[free-checkout] settlement failed tenant=tenant-a event=event_free_capture-1'));
    close.mockRestore();
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { failed: 1 } }));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
  });
});

describe('dispatchFreeCheckoutFulfilments', () => {
  const loseTheLastSettlement = async (lastStep: Step) => {
    const steps: Step[] = Array.from({ length: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS - 1 }, () => internal());
    const h = await harness([...steps, lastStep]);
    await fulfilFreeCheckout(tenant, freeEvent(), h.deps);
    for (let attempt = 2; attempt < FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS; attempt += 1) {
      h.advanceToDue();
      await dispatchFreeCheckoutFulfilments(h.deps);
    }
    const unavailable = new Error('Intent storage unavailable');
    const settle = vi.spyOn(h.deps.freeCheckoutFulfilments, 'settle').mockRejectedValue(unavailable);
    const close = vi.spyOn(h.deps.freeCheckoutFulfilments, 'close').mockRejectedValue(unavailable);
    h.advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(h.deps)).toEqual(ok({ processedCount: 1, outcomes: { pending: 1 } }));
    expect(h.intents).toMatchObject([{ status: 'pending', attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS }]);
    h.advanceToDue();
    return { ...h, restoreSettlement: () => { settle.mockRestore(); close.mockRestore(); } };
  };

  it('fails an intent whose last attempt was lost, without another delivery, however often closing it has to be repeated', async () => {
    const { deps, intents, stock, fulfil, logger, advanceToDue, restoreSettlement } = await loseTheLastSettlement(internal());
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { pending: 1 } }));
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    restoreSettlement();
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { failed: 1 } }));
    expect(fulfil).toHaveBeenCalledTimes(FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS);
    expect(intents).toMatchObject([{ status: 'failed', attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, lastError: 'exhausted:unsettled' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(logger.error).toHaveBeenCalledWith(
      `[free-checkout] fulfilment failed for good tenant=tenant-a event=event_free_capture-1 attempts=${String(FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS)} lastError=exhausted:unsettled`,
    );
  });

  it('completes an intent whose lost last attempt had recorded the order, and keeps its stock', async () => {
    const { deps, intents, stock, fulfil, logger, restoreSettlement } = await loseTheLastSettlement('ok');
    restoreSettlement();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(fulfil).toHaveBeenCalledTimes(FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS);
    expect(intents).toMatchObject([{ status: 'completed', attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, lastError: null }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining('failed for good'));
  });

  it.each<[string, Step, { status: 'pending' | 'failed'; lockedAt: string | null }, string[]]>([
    ['a completed attempt whose intent erasure closed', 'ok', { status: 'failed', lockedAt: null }, ['reserved']],
    ['a completed attempt whose lease was taken over', 'ok', { status: 'pending', lockedAt: '2026-12-22T11:00:00.000Z' }, ['reserved']],
    ['a transient attempt whose intent erasure closed', internal(), { status: 'failed', lockedAt: null }, ['reserved', 'released']],
    ['a transient attempt whose lease was taken over', internal(), { status: 'pending', lockedAt: '2026-12-22T11:00:00.000Z' }, ['reserved']],
  ])('reports the stored status and settles the hold for %s', async (_label, step, stored, stockEvents) => {
    const { deps, intents, stock, advanceToDue } = await harness([internal(), step]);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    advanceToDue();
    const fulfil = deps.fulfil;
    deps.fulfil = async (...input) => {
      const result = await fulfil(...input);
      Object.assign(intents[0] ?? {}, stored);
      return result;
    };
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { [stored.status]: 1 } }));
    expect(intents).toMatchObject([stored]);
    expect(stock.events.map((event) => event.type)).toEqual(stockEvents);
  });

  it('redelivers a pending intent with the same event id and completes it exactly once', async () => {
    const { deps, intents, fulfil, applied, advance, advanceToDue } = await harness(['throw']);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(fulfil.mock.calls.map(([, event]) => event.id)).toEqual(['event_free_capture-1', 'event_free_capture-1']);
    expect(applied).toEqual(['event_free_capture-1']);
    expect(intents).toMatchObject([{ status: 'completed', attempts: 2, lastError: null }]);
    advance(60 * 60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 0, outcomes: {} }));
    expect(fulfil).toHaveBeenCalledTimes(2);
  });

  it('completes an intent whose event an earlier attempt already applied', async () => {
    const { deps, intents, applied, advanceToDue } = await harness();
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    const [intent] = intents;
    if (intent === undefined) throw new Error('intent missing');
    Object.assign(intent, { status: 'pending', nextAttemptAt: startedAt });
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { completed: 1 } }));
    expect(applied).toEqual(['event_free_capture-1']);
  });

  it('fails the intent and releases the hold on a deterministic error during redelivery', async () => {
    const { deps, intents, stock, logger, advanceToDue } = await harness(['throw', validation('Checkout snapshot not found')]);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { failed: 1 } }));
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'validation' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[free-checkout] fulfilment failed for good tenant=tenant-a event=event_free_capture-1'));
  });

  it('counts a redelivery refused for a closed intent as failed without settling it', async () => {
    const closed = appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED);
    const { deps, intents, stock, logger, applied, advanceToDue } = await harness([internal(), closed]);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    advanceToDue();
    const claimDue = deps.freeCheckoutFulfilments.claimDue;
    deps.freeCheckoutFulfilments.claimDue = async (input) => {
      const claim = await claimDue(input);
      Object.assign(intents[0] ?? {}, { status: 'failed', lockedAt: null, nextAttemptAt: null, lastError: 'member_erased' });
      return claim;
    };
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { failed: 1 } }));
    expect(applied).toEqual([]);
    expect(intents).toMatchObject([{ status: 'failed', lastError: 'member_erased', attempts: 2 }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(logger.warn).toHaveBeenCalledWith('[free-checkout] fulfilment refused, intent closed tenant=tenant-a event=event_free_capture-1');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('gives up after the bounded attempts, releases the hold and logs the error', async () => {
    const steps: Step[] = Array.from({ length: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS }, () => internal());
    const { deps, intents, stock, logger, fulfil, advanceToDue } = await harness(steps);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    const delays: number[] = [];
    for (let attempt = 2; attempt <= FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS; attempt += 1) {
      const before = Date.parse(deps.clock.nowIso());
      advanceToDue();
      delays.push(Date.parse(deps.clock.nowIso()) - before);
      expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
      await dispatchFreeCheckoutFulfilments(deps);
    }
    expect(fulfil).toHaveBeenCalledTimes(FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS);
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
    expect(intents).toMatchObject([{ status: 'failed', attempts: FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, lastError: 'exhausted:internal' }]);
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(logger.error).toHaveBeenCalledWith(
      `[free-checkout] fulfilment failed for good tenant=tenant-a event=event_free_capture-1 attempts=${String(FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS)} lastError=exhausted:internal`,
    );
  });

  it('does not fulfil one intent twice when two dispatchers run at once', async () => {
    const { deps, intents, fulfil, applied, advanceToDue } = await harness(['throw']);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    advanceToDue();
    const runs = await Promise.all([dispatchFreeCheckoutFulfilments(deps), dispatchFreeCheckoutFulfilments(deps)]);
    expect(runs.map((run) => run.ok && run.value.processedCount).toSorted()).toEqual([0, 1]);
    expect(fulfil).toHaveBeenCalledTimes(2);
    expect(applied).toEqual(['event_free_capture-1']);
    expect(intents).toMatchObject([{ status: 'completed' }]);
  });

  it('leaves an intent whose lease expired to the next claim without settling it twice', async () => {
    const { deps, intents, advance } = await harness(['throw']);
    const claim = await deps.freeCheckoutFulfilments.open(tenant.id, { event: freeEvent(), now: startedAt, leaseMs: 60_000 });
    if (claim === null) throw new Error('intent not opened');
    advance(60_000);
    expect(await dispatchFreeCheckoutFulfilments(deps)).toEqual(ok({ processedCount: 1, outcomes: { pending: 1 } }));
    expect(await deps.freeCheckoutFulfilments.settle(tenant.id, claim.intent.eventId, claim.lease, {
      status: 'completed', nextAttemptAt: null, lastError: null, now: deps.clock.nowIso(),
    })).toBe(false);
    expect(intents).toMatchObject([{ status: 'pending', attempts: 2 }]);
  });

  it('stops before the deadline and reports the due intents left', async () => {
    const { deps, fulfil, logger, advanceToDue } = await harness(['throw']);
    await fulfilFreeCheckout(tenant, freeEvent(), deps);
    advanceToDue();
    expect(await dispatchFreeCheckoutFulfilments(deps, { deadlineAt: Date.parse(deps.clock.nowIso()) + 1_000 })).toEqual(ok({ processedCount: 0, outcomes: {} }));
    expect(fulfil).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith('[free-checkout] run stopped by deadline, 1 due fulfilments left for the next run');
  });
});
