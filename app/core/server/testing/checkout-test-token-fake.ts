import type { CheckoutTestTokenCodec, CheckoutTestTokenGrant, CheckoutTestTokenRepository } from '../checkout-test-purchase-ports.js';

type StoredToken = CheckoutTestTokenGrant & { id: string; tokenHash: string; createdAt: string; expiresAt: string; redeemedAt: string | null };

export const createCheckoutTestTokenFake = () => {
  const rows = new Map<string, StoredToken>();
  let issued = 0;
  const codec: CheckoutTestTokenCodec = {
    issue: () => {
      issued += 1;
      const token = `ctt_${String(issued).padStart(43, 'a')}`;
      return { token, tokenHash: codec.digest(token) };
    },
    digest: (value) => `digest:${value}`,
  };
  const repository: CheckoutTestTokenRepository = {
    create: async (tenantId, input) => {
      rows.set(input.tokenHash, { ...input, tenantId, redeemedAt: null });
    },
    redeem: async (tenantId, input) => {
      const row = rows.get(input.tokenHash);
      if (row === undefined || row.tenantId !== tenantId || row.checkoutHost !== input.checkoutHost) return null;
      if (row.redeemedAt !== null || Date.parse(row.expiresAt) <= Date.parse(input.now)) return null;
      rows.set(input.tokenHash, { ...row, redeemedAt: input.now });
      return { tenantId: row.tenantId, checkoutHost: row.checkoutHost, userId: row.userId, email: row.email };
    },
    purgeExpiredBefore: async (cutoff) => {
      let purged = 0;
      for (const [hash, row] of rows) {
        if (Date.parse(row.expiresAt) <= Date.parse(cutoff)) {
          rows.delete(hash);
          purged += 1;
        }
      }
      return purged;
    },
  };
  return { codec, repository, rows: () => [...rows.values()] };
};
