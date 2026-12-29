export interface CheckoutTestTokenCodec {
  issue(): { token: string; tokenHash: string };
  digest(value: string): string;
}

export interface CheckoutTestTokenGrant {
  tenantId: string;
  checkoutHost: string;
  userId: string;
  email: string;
}

export interface CheckoutTestTokenRepository {
  create(tenantId: string, input: CheckoutTestTokenGrant & {
    id: string;
    tokenHash: string;
    createdAt: string;
    expiresAt: string;
  }): Promise<void>;
  redeem(tenantId: string, input: { tokenHash: string; checkoutHost: string; now: string }): Promise<CheckoutTestTokenGrant | null>;
  purgeExpiredBefore(cutoff: string): Promise<number>;
}
