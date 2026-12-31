import type { AppError, Order, Product, ProductGrant, PurchaseSmokeCheckout, PurchaseSmokeResult, PurchaseSmokeStart, Result } from '#core/domain/index.js';

import type { CheckoutConsentCaptureRepository, Clock, IdGenerator, MemberRepository, ShopManagementKeyRepository, TenantRepository, ProductRepository, ProductPriceRepository, PaymentProvider, OrderRepository, TenantSecretRepository, SecretCrypto, SalesLinkRepository, TenantSecretResolver, PaymentSourceReader, PurchaseSmokeEventRepository } from './ports.js';
import type { CheckoutSnapshotRepository } from './checkout-snapshot-ports.js';

export interface PurchaseSmokeResultRecord extends Omit<PurchaseSmokeResult, 'order' | 'courseAccess'> {
  orderRecord: Order | null;
  courseGrant: ProductGrant | null;
  courseProduct: Pick<Product, 'id' | 'tenantId' | 'accessItems'> | null;
  courseAccessOrderId: string | null;
  accessRetainingOrders: Order[];
}

export interface PurchaseSmokeRepository extends PurchaseSmokeEventRepository {
  findRun(tenantId: string, apiKeyId: string, input: PurchaseSmokeStart): Promise<PurchaseSmokeCheckout | null>;
  countSince(tenantId: string, since: string): Promise<number>;
  hasRetainingCourseOrder(tenantId: string, memberId: string): Promise<boolean>;
  create(tenantId: string, apiKeyId: string, checkout: PurchaseSmokeCheckout, createdAt: string): Promise<void>;
  result(tenantId: string, apiKeyId: string, reference: string): Promise<PurchaseSmokeResultRecord | null>;
}

export interface PurchaseSmokeWriteDeps {
  products: ProductRepository;
  prices: ProductPriceRepository;
  payment: PaymentProvider;
  orders: OrderRepository;
  tenantSecrets: TenantSecretRepository;
  secretCrypto: SecretCrypto;
  secretResolver: TenantSecretResolver;
  paymentSource: PaymentSourceReader;
  salesLinks: SalesLinkRepository;
  checkoutSnapshots: CheckoutSnapshotRepository;
  tenants: TenantRepository;
  members: MemberRepository;
  shopManagementKeys: Pick<ShopManagementKeyRepository, 'listByTenant'>;
  purchaseSmoke: PurchaseSmokeRepository;
  checkoutConsentCaptures: CheckoutConsentCaptureRepository;
  ids: IdGenerator;
  clock: Clock;
}

export interface PurchaseSmokeTransaction {
  run<T>(tenantId: string, operation: (deps: PurchaseSmokeWriteDeps) => Promise<Result<T, AppError>>): Promise<Result<T, AppError>>;
}
