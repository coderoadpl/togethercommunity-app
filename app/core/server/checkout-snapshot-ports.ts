import type { CheckoutSnapshot, NewCheckoutShippingSnapshot, StripeMode } from '#core/domain/index.js';

export interface CheckoutSnapshotRepository {
  create(tenantId: string, snapshot: Omit<CheckoutSnapshot, 'shipping'> & { shipping?: NewCheckoutShippingSnapshot | null | undefined }): Promise<void>;
  markProviderPending(tenantId: string, id: string, mode: StripeMode): Promise<void>;
  attachProviderSession(tenantId: string, id: string, providerSessionId: string): Promise<void>;
  findById(tenantId: string, id: string): Promise<CheckoutSnapshot | null>;
  findByProviderSession(tenantId: string, providerSessionId: string): Promise<CheckoutSnapshot | null>;
}
