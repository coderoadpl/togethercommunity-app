import { and, eq, gt, isNull, lte } from 'drizzle-orm';

import type { CheckoutTestTokenRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { checkoutTestTokens } from './schema.js';

export const createCheckoutTestTokenRepository = (db: Db): CheckoutTestTokenRepository => ({
  create: async (tenantId, input) => {
    await db.insert(checkoutTestTokens).values({
      id: input.id,
      tenantId,
      tokenHash: input.tokenHash,
      checkoutHost: input.checkoutHost,
      userId: input.userId,
      email: input.email,
      createdAt: new Date(input.createdAt),
      expiresAt: new Date(input.expiresAt),
    });
  },
  redeem: async (tenantId, input) => {
    const now = new Date(input.now);
    const [row] = await db.update(checkoutTestTokens)
      .set({ redeemedAt: now })
      .where(and(
        eq(checkoutTestTokens.tokenHash, input.tokenHash),
        eq(checkoutTestTokens.tenantId, tenantId),
        eq(checkoutTestTokens.checkoutHost, input.checkoutHost),
        isNull(checkoutTestTokens.redeemedAt),
        gt(checkoutTestTokens.expiresAt, now),
      ))
      .returning({
        tenantId: checkoutTestTokens.tenantId,
        checkoutHost: checkoutTestTokens.checkoutHost,
        userId: checkoutTestTokens.userId,
        email: checkoutTestTokens.email,
      });
    return row ?? null;
  },
  purgeExpiredBefore: async (cutoff) => {
    const purged = await db.delete(checkoutTestTokens)
      .where(lte(checkoutTestTokens.expiresAt, new Date(cutoff)))
      .returning({ id: checkoutTestTokens.id });
    return purged.length;
  },
});
