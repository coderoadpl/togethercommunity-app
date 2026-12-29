import { sql } from 'drizzle-orm';

import { internal, type AppError, type Result } from '#core/domain/index.js';
import { serializeErrorChain } from '#core/server/log-safety.js';
import type { EnrollmentTransactionPort, PaymentTransactionPort } from '#core/server/index.js';

import { lockEmailEventErasure } from './email-event-erasure.js';
import { createCouponCheckoutSessionRepository, createCouponRedemptionRepository, createCouponRepository, createProductPriceHistoryRepository } from './coupon-repositories.js';
import { createCheckoutSnapshotRepository } from './checkout-snapshots.js';
import { createCheckoutConsentJobRepository } from './checkout-consent-jobs.js';
import { createAutoInvoiceJobRepository } from './auto-invoice-jobs.js';
import { createOrderRefundJobRepository } from './order-refund-jobs.js';
import { createOrderStaffRefundRepository } from './order-staff-refunds.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createStockRepository } from './stock.js';
import { createFreeCheckoutFulfilmentRepository } from './free-checkout-fulfilments.js';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import {
  createMemberRepository,
  createCheckoutConsentCaptureRepository,
  createMemberSubscriptionRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
  createProductPriceRepository,
  createProductRepository,
  createTermsConsentRepository,
  createTenantAccessReader,
  createTenantDomainRepository,
  createTenantRepository,
} from './repositories.js';
import { createMarketingConsentRepository, createConsentConfirmationTokenRepository, createConsentDefinitionRepository } from './marketing-repositories.js';
import type { Db } from './client.js';
import { createPurchaseSmokeRepository } from './purchase-smoke.js';

export const createStripeWebhookTenantReaders = (db: Db) => ({
  tenants: createTenantRepository(db),
  tenantDomains: createTenantDomainRepository(db),
  surfaceAssignments: createSurfaceAssignmentRepository(db),
  tenantAccess: createTenantAccessReader(db),
});

export const lockPaymentSettlement = async (db: Db, tenantId: string): Promise<void> => {
  // Invoice events read each other's orders (a paid invoice restores access only when no other invoice is still failed).
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payment-settlement:${tenantId}`}, 0))`);
};

export const createPaymentTransactionPort = (db: Db): PaymentTransactionPort => ({
  run: async (operation, tenantId) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        if (tenantId !== undefined) {
          await lockPaymentSettlement(tx, tenantId);
          await lockEmailEventErasure(tx, tenantId);
        }
        const members = createMemberRepository(tx);
        const grants = createProductGrantRepository(tx);
        const emailOutbox = createEmailOutboxRepository(tx);
        const enrollmentTransaction: EnrollmentTransactionPort = {
          run: async (nestedOperation) => {
            let nestedRejected: Result<never, AppError> | null = null;
            try {
              return await tx.transaction(async (nestedTx) => {
                const result = await nestedOperation({
                  members: createMemberRepository(nestedTx),
                  grants: createProductGrantRepository(nestedTx),
                  emailOutbox: createEmailOutboxRepository(nestedTx),
                });
                if (!result.ok) {
                  nestedRejected = result;
                  nestedTx.rollback();
                }
                return result;
              });
            } catch (cause) {
              if (nestedRejected !== null) return nestedRejected;
              return {
                ok: false,
                error: internal(`Could not complete enrollment savepoint: ${serializeErrorChain(cause)}`),
              };
            }
          },
        };
        const result = await operation({
          members,
          grants,
          orders: createOrderRepository(tx),
          subscriptions: createMemberSubscriptionRepository(tx),
          paymentRefunds: createPaymentRefundRepository(tx),
          couponRedemptions: createCouponRedemptionRepository(tx),
          emailOutbox,
          autoInvoiceJobs: createAutoInvoiceJobRepository(tx),
          orderRefundJobs: createOrderRefundJobRepository(tx),
          orderStaffRefunds: createOrderStaffRefundRepository(tx),
          externalRefundReviewReaders: {
            tenants: createTenantRepository(tx),
            tenantAccess: createTenantAccessReader(tx),
            tenantDomains: createTenantDomainRepository(tx),
            surfaceAssignments: createSurfaceAssignmentRepository(tx),
          },
          checkoutConsentJobs: createCheckoutConsentJobRepository(tx),
          checkoutSnapshots: createCheckoutSnapshotRepository(tx),
          webhookReads: {
            ...createStripeWebhookTenantReaders(tx),
            prices: createProductPriceRepository(tx),
            products: createProductRepository(tx),
            coupons: createCouponRepository(tx),
            couponCheckoutSessions: createCouponCheckoutSessionRepository(tx),
            priceHistory: createProductPriceHistoryRepository(tx),
            marketing: { definitions: createConsentDefinitionRepository(tx) },
          },
          consentTransaction: createPaymentTransactionPort(tx),
          consents: createTermsConsentRepository(tx),
          checkoutConsentCaptures: createCheckoutConsentCaptureRepository(tx),
          marketingConsents: createMarketingConsentRepository(tx),
          confirmations: createConsentConfirmationTokenRepository(tx),
          processedPaymentEvents: createProcessedPaymentEventRepository(tx),
          purchaseSmoke: createPurchaseSmokeRepository(tx),
          enrollmentTransaction,
          stock: createStockRepository(tx),
          freeCheckoutFulfilments: createFreeCheckoutFulfilmentRepository(tx),
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null) return rejected;
      return {
        ok: false,
        error: internal(`Could not complete payment transaction: ${serializeErrorChain(cause)}`),
      };
    }
  },
});
