import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { checkoutSnapshotSchema, type CheckoutSnapshot } from '#core/domain/index.js';
import type { CheckoutSnapshotRepository } from '#core/server/index.js';
import { checkoutSnapshots } from './checkout-snapshot-schema.js';
import type { Db } from './client.js';
import { lockWaitMs } from './bounded-advisory-lock.js';
import { lockWorkspacePaymentMode } from './workspace-payment-source.js';

const findOne = async (db: Db, ...conditions: SQL[]): Promise<CheckoutSnapshot | null> => {
  const [row] = await db.select().from(checkoutSnapshots).where(and(...conditions)).limit(1);
  if (row === undefined) return null;
  const { clientReference, returnUrl, ...snapshot } = row;
  return checkoutSnapshotSchema.parse({
    ...snapshot, ...(clientReference === null ? {} : { clientReference }), ...(returnUrl === null ? {} : { returnUrl }),
  });
};

export const createCheckoutSnapshotRepository = (db: Db, options: { lockWaitMs?: number } = {}): CheckoutSnapshotRepository => ({
  create: async (tenantId, snapshot) => {
    if (snapshot.mode == null) {
      await db.insert(checkoutSnapshots).values({ ...snapshot, tenantId });
      return;
    }
    const mode = snapshot.mode;
    await db.transaction(async (tx) => {
      if (!await lockWorkspacePaymentMode(tx, tenantId, mode, lockWaitMs(options.lockWaitMs), 'shared')) {
        throw new Error('Checkout payment source lock timed out');
      }
      await tx.insert(checkoutSnapshots).values({ ...snapshot, tenantId });
    }, { isolationLevel: 'read committed' });
  },
  markProviderPending: (tenantId, id, mode) => db.transaction(async (tx) => {
    if (!await lockWorkspacePaymentMode(tx, tenantId, mode, lockWaitMs(options.lockWaitMs), 'shared')) {
      throw new Error('Checkout payment source lock timed out');
    }
    const [updated] = await tx.update(checkoutSnapshots).set({ mode }).where(and(
      eq(checkoutSnapshots.tenantId, tenantId), eq(checkoutSnapshots.id, id),
      isNull(checkoutSnapshots.providerSessionId),
    )).returning({ id: checkoutSnapshots.id });
    if (updated === undefined) throw new Error('Checkout snapshot could not be marked pending');
  }, { isolationLevel: 'read committed' }),
  attachProviderSession: async (tenantId, id, providerSessionId) => {
    const [updated] = await db.update(checkoutSnapshots).set({ providerSessionId }).where(and(
      eq(checkoutSnapshots.tenantId, tenantId), eq(checkoutSnapshots.id, id),
      isNull(checkoutSnapshots.providerSessionId),
    )).returning({ id: checkoutSnapshots.id });
    if (updated !== undefined) return;
    const [existing] = await db.select({ id: checkoutSnapshots.id }).from(checkoutSnapshots).where(and(
      eq(checkoutSnapshots.tenantId, tenantId), eq(checkoutSnapshots.id, id),
      eq(checkoutSnapshots.providerSessionId, providerSessionId),
    ));
    if (existing === undefined) throw new Error('Checkout snapshot could not be attached to the provider session');
  },
  findById: async (tenantId, id) => findOne(db, eq(checkoutSnapshots.tenantId, tenantId), eq(checkoutSnapshots.id, id)),
  findByProviderSession: async (tenantId, providerSessionId) =>
    findOne(db, eq(checkoutSnapshots.tenantId, tenantId), eq(checkoutSnapshots.providerSessionId, providerSessionId)),
});
