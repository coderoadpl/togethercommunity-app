import type { CheckoutSnapshot, StripeMode } from '#core/domain/index.js';

export interface CheckoutSnapshotRepository {
  create(tenantId: string, snapshot: CheckoutSnapshot): Promise<void>;
  markProviderPending(tenantId: string, id: string, mode: StripeMode): Promise<void>;
  attachProviderSession(tenantId: string, id: string, providerSessionId: string): Promise<void>;
  findById(tenantId: string, id: string): Promise<CheckoutSnapshot | null>;
  findByProviderSession(tenantId: string, providerSessionId: string): Promise<CheckoutSnapshot | null>;
}
