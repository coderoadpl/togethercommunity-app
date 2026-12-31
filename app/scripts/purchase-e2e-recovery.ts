import { z } from 'zod';

import { createShopManagementClient } from '#core/client/index.js';
import { SMOKE_TENANT_ID, type AppError, type PurchaseSmokeScenario, type Result } from '#core/domain/index.js';

import { waitForAppCapacity, PurchaseRateLimitError } from './purchase-e2e-app-requests.js';
import { listPaymentRefunds, listPurchaseTestSessions, listedRefundTotal, paymentIntentOf, refundTestRemainder } from './purchase-e2e-provider.js';

export class PurchaseRecoveryError extends Error {}

export const UNAPPLIED_REFUND_MESSAGE = 'provider refund not yet applied by the application; next run retries; reseed only if persistent';
const SWEEP_TIMEOUT_MS = 90_000;
const LOOKBACK_MS = 7 * 86_400_000;
const FRESH_MS = 10 * 60_000;
const MAX_RECOVERY_SESSIONS = 8;
const MAX_APPLICATION_REQUESTS = 32;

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
  let applicationRequests = 0;
  const ownResult = async (shop: ReturnType<typeof createShopManagementClient>, reference: string, deadline: number) => waitForAppCapacity(() => {
    if (applicationRequests >= MAX_APPLICATION_REQUESTS) throw new PurchaseRecoveryError('cleanup application request budget reached; next run retries owned cleanup');
    applicationRequests++;
    return shop.getPurchaseSmokeResult(reference);
  }, timing, deadline);
  const shop = createShopManagementClient({ baseUrl: origin, apiKey: shopKey, fetchImpl: sweepRequest });
  const pending = new Map<string, string>();
  let backlog = false;
  const since = Math.max(0, Math.floor((timing.now() - LOOKBACK_MS) / 1000));
  try {
    const candidates: Array<{ session: Awaited<ReturnType<typeof listPurchaseTestSessions>>[number]; reference: string; refunded: number }> = [];
    for (const session of await listPurchaseTestSessions(sweepRequest, key, since)) {
      const reference = session.metadata?.['purchaseSmokeReference'];
      if (session.metadata?.['tenantId'] !== SMOKE_TENANT_ID || reference === undefined || !z.string().uuid().safeParse(reference).success || session.payment_status !== 'paid') continue;
      const intent = paymentIntentOf(session);
      if (intent === null) throw new Error('paid cleanup session has no payment intent');
      const refunded = listedRefundTotal(session) ?? (await listPaymentRefunds(sweepRequest, key, intent))
        .filter((refund) => refund.status === 'succeeded').reduce((total, refund) => total + refund.amount, 0);
      if (refunded === session.amount_total && session.created * 1000 < timing.now() - FRESH_MS) continue;
      candidates.push({ session, reference, refunded });
    }
    candidates.sort((a, b) => Number(a.refunded === a.session.amount_total) - Number(b.refunded === b.session.amount_total) || b.session.created - a.session.created);
    backlog = candidates.slice(MAX_RECOVERY_SESSIONS).some(({ session, refunded }) => refunded !== session.amount_total);
    for (const { session, reference, refunded } of candidates.slice(0, MAX_RECOVERY_SESSIONS)) {
      const own = await ownResult(shop, reference, sweepDeadline);
      if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
      if (!own.ok && own.error.code === 'not_found') continue;
      const checkout = valueOf(own, 'cleanup ownership');
      if (checkout.sessionId !== session.id || checkout.reference !== reference) throw new Error('cleanup ownership does not match the provider session');
      const expected = totals[checkout.scenario];
      const receiptProvesFull = checkout.receipts.some((receipt) => receipt.type === 'charge.refunded' && receipt.refundedAmountCents === expected);
      if (checkout.refundState === 'full') continue;
      if (!receiptProvesFull && refunded !== session.amount_total) {
        const intent = paymentIntentOf(session);
        if (intent === null) throw new Error('paid cleanup session has no payment intent');
        await refundTestRemainder(sweepRequest, key, session.id, expected, intent);
      }
      if (checkout.order !== null) pending.set(session.id, reference);
    }
  } catch (cause) {
    if (cause instanceof PurchaseRateLimitError) throw cause;
    if (sweepSignal.aborted || timing.now() >= sweepDeadline) throw sweepProblem();
    throw cause;
  }
  const deadline = timing.now() + timing.refundTimeoutMs;
  const signal = AbortSignal.timeout(timing.refundTimeoutMs);
  const expired = () => signal.aborted || timing.now() >= deadline;
  const reconciliation = createShopManagementClient({ baseUrl: origin, apiKey: shopKey,
    fetchImpl: (input, init) => request(input, { ...init, signal }) });
  while (pending.size > 0) {
    for (const [sessionId, reference] of pending) {
      if (expired()) throw new PurchaseRecoveryError(UNAPPLIED_REFUND_MESSAGE);
      const response = await ownResult(reconciliation, reference, deadline);
      if (expired()) throw new PurchaseRecoveryError(UNAPPLIED_REFUND_MESSAGE);
      if (!response.ok && response.error.code === 'not_found') { pending.delete(sessionId); continue; }
      const applied = valueOf(response, 'cleanup refund reconciliation');
      if (applied.sessionId !== sessionId || applied.reference !== reference) throw new Error('cleanup ownership does not match the provider session');
      if (applied.order === null || applied.refundState === 'full') pending.delete(sessionId);
    }
    if (pending.size > 0) {
      const rounds = Math.floor((MAX_APPLICATION_REQUESTS - applicationRequests) / pending.size);
      if (rounds === 0) throw new PurchaseRecoveryError('cleanup application request budget reached; next run retries owned cleanup');
      const remaining = Math.max(0, deadline - timing.now());
      await timing.wait(Math.min(remaining, Math.max(timing.pollIntervalMs, Math.floor(remaining / (rounds + 1)))));
    }
  }
  if (backlog) throw new PurchaseRecoveryError('cleanup backlog remains after eight owned sessions; next run continues before buying');
  return true;
};
