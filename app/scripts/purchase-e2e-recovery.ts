import { z } from 'zod';

import { createShopManagementClient } from '#core/client/index.js';
import { SMOKE_TENANT_ID, type AppError, type PurchaseSmokeScenario, type Result } from '#core/domain/index.js';

import { listPaymentRefunds, listPurchaseTestSessions, paymentIntentOf, refundTestRemainder } from './purchase-e2e-provider.js';

export class PurchaseRecoveryError extends Error {}

export const UNAPPLIED_REFUND_MESSAGE = 'provider refund not yet applied by the application; next run retries; reseed only if persistent';
const SWEEP_TIMEOUT_MS = 90_000;
const LOOKBACK_MS = 7 * 86_400_000;

interface RecoveryOptions {
  request: typeof fetch;
  origin: string;
  shopKey: string;
  key: string;
  totals: Record<PurchaseSmokeScenario, number>;
  timing: { refundTimeoutMs: number; pollIntervalMs: number; now: () => number; wait: (ms: number) => Promise<void> };
  valueOf: <T>(result: Result<T, AppError>, name: string) => T;
}

export const recoverPreviousPurchases = async ({ request, origin, shopKey, key, totals, timing, valueOf }: RecoveryOptions): Promise<true> => {
  const sweepDeadline = timing.now() + SWEEP_TIMEOUT_MS;
  const sweepSignal = AbortSignal.timeout(SWEEP_TIMEOUT_MS);
  const sweepProblem = () => new PurchaseRecoveryError('previous purchase sweep exceeded 90 seconds; next run retries owned cleanup');
  const sweepRequest: typeof fetch = async (input, init) => {
    if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
    try {
      const response = await request(input, { ...init, signal: sweepSignal });
      if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
      return response;
    } catch (cause) {
      if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
      throw cause;
    }
  };
  const shop = createShopManagementClient({ baseUrl: origin, apiKey: shopKey, fetchImpl: sweepRequest });
  const pending = new Map<string, string>();
  const since = Math.max(0, Math.floor((timing.now() - LOOKBACK_MS) / 1000));
  try {
    for (const session of await listPurchaseTestSessions(sweepRequest, key, since)) {
      const reference = session.metadata?.['purchaseSmokeReference'];
      if (session.metadata?.['tenantId'] !== SMOKE_TENANT_ID || reference === undefined || !z.string().uuid().safeParse(reference).success) continue;
      if (session.payment_status !== 'paid') continue;
      const own = await shop.getPurchaseSmokeResult(reference);
      if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
      if (!own.ok && own.error.code === 'not_found') continue;
      const checkout = valueOf(own, 'cleanup ownership');
      if (checkout.sessionId !== session.id || checkout.reference !== reference) throw new Error('cleanup ownership does not match the provider session');
      const expected = totals[checkout.scenario];
      if (checkout.refundState === 'full') continue;
      if (checkout.receipts.some((receipt) => receipt.type === 'charge.refunded' && receipt.refundedAmountCents === expected)) {
        if (checkout.order !== null) pending.set(session.id, reference);
        continue;
      }
      const intent = paymentIntentOf(session);
      if (intent === null) throw new Error('paid cleanup session has no payment intent');
      const settled = await listPaymentRefunds(sweepRequest, key, intent);
      if (settled.filter((refund) => refund.status === 'succeeded').reduce((total, refund) => total + refund.amount, 0) !== session.amount_total) {
        await refundTestRemainder(sweepRequest, key, session.id, expected, intent);
      }
      if (checkout.order !== null) pending.set(session.id, reference);
    }
  } catch (cause) {
    if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
    throw cause;
  }
  if (pending.size === 0) return true;
  const deadline = timing.now() + timing.refundTimeoutMs;
  const signal = AbortSignal.timeout(timing.refundTimeoutMs);
  const expired = () => signal.aborted || timing.now() >= deadline;
  const reconciliation = createShopManagementClient({ baseUrl: origin, apiKey: shopKey,
    fetchImpl: (input, init) => request(input, { ...init, signal }) });
  while (pending.size > 0) {
    for (const [sessionId, reference] of pending) {
      if (expired()) throw new PurchaseRecoveryError(UNAPPLIED_REFUND_MESSAGE);
      const response = await reconciliation.getPurchaseSmokeResult(reference);
      if (expired()) throw new PurchaseRecoveryError(UNAPPLIED_REFUND_MESSAGE);
      if (!response.ok && response.error.code === 'not_found') { pending.delete(sessionId); continue; }
      const applied = valueOf(response, 'cleanup refund reconciliation');
      if (applied.sessionId !== sessionId || applied.reference !== reference) throw new Error('cleanup ownership does not match the provider session');
      if (applied.order === null || applied.refundState === 'full') pending.delete(sessionId);
    }
    if (pending.size > 0) await timing.wait(Math.min(timing.pollIntervalMs, Math.max(0, deadline - timing.now())));
  }
  return true;
};
