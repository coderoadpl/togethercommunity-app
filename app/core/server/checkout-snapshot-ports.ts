import type { CheckoutSnapshot, NewCheckoutShippingSnapshot } from '#core/domain/index.js';

export interface CheckoutSnapshotRepository {
  create(tenantId: string, snapshot: Omit<CheckoutSnapshot, 'shipping'> & { shipping?: NewCheckoutShippingSnapshot | null | undefined }): Promise<void>;
  attachProviderSession(tenantId: string, id: string, providerSessionId: string): Promise<void>;
  findById(tenantId: string, id: string): Promise<CheckoutSnapshot | null>;
  findByProviderSession(tenantId: string, providerSessionId: string): Promise<CheckoutSnapshot | null>;
}
