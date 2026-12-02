import { eq } from 'drizzle-orm';

import { paymentSourceWebhookSwitchSchema, type StripeMode } from '#core/domain/index.js';
import type { StripeWebhookSourcePort, StripeWebhookSourceState } from '#core/server/ports.js';

import { lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { paymentCredentialDigest, paymentDatabaseTime, paymentSwitchRows } from './payment-source-evidence.js';
import { createPaymentEventRejectionRepository } from './payment-event-rejections.js';
import { createPaymentTransactionPort, createStripeWebhookTenantReaders } from './payment-transaction.js';
import { createPaymentRefundRepository, createProcessedPaymentEventRepository, createTenantSecretRepository } from './repositories.js';
import { tenants } from './schema.js';
import { lockWorkspacePaymentMode, readWorkspacePaymentMode } from './workspace-payment-source.js';

const readSource = async (db: Db, tenantId: string, mode: StripeMode) => {
  const [workspace] = await db.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
  if (workspace === undefined) return { state: null, restrictedKey: null };
  const { organizationId } = workspace;
  const [latest] = organizationId === null ? [] : await paymentSwitchRows(db, tenantId, mode, organizationId);
  const { source, evidence } = await readWorkspacePaymentMode(db, tenantId, organizationId, mode);
  const parsed = paymentSourceWebhookSwitchSchema.safeParse(latest?.data);
  const state: StripeWebhookSourceState = {
    organizationId, source,
    latestSwitch: latest === undefined ? null : {
      id: latest.id, organizationId: latest.organizationId, at: latest.at, change: parsed.success ? parsed.data : null,
    },
    credentialDigest: paymentCredentialDigest(evidence),
    observedAt: await paymentDatabaseTime(db),
  };
  return { state, restrictedKey: source === 'organization' ? evidence.organizationKey : evidence.workspaceKey };
};

export const createStripeWebhookSourcePort = (db: Db, options: { lockWaitMs?: number } = {}): StripeWebhookSourcePort => {
  const waitMs = lockWaitMs(options.lockWaitMs);
  return {
    read: (tenantId, mode) => db.transaction(async (tx) => (await readSource(tx, tenantId, mode)).state,
      { isolationLevel: 'repeatable read', accessMode: 'read only' }),
    run: (tenantId, mode, operation) => db.transaction(async (tx) => {
      if (!await lockWorkspacePaymentMode(tx, tenantId, mode, waitMs, 'shared')) throw new Error('Stripe webhook source lock timed out');
      const { state, restrictedKey } = await readSource(tx, tenantId, mode);
      return operation({
        state,
        tenantReaders: createStripeWebhookTenantReaders(tx),
        readRestrictedKey: async (requestedTenantId) => requestedTenantId === tenantId ? restrictedKey : null,
        paymentTransaction: createPaymentTransactionPort(tx),
        paymentRefunds: createPaymentRefundRepository(tx),
        processedPaymentEvents: createProcessedPaymentEventRepository(tx),
        paymentEventRejections: createPaymentEventRejectionRepository(tx),
        tenantSecrets: createTenantSecretRepository(tx),
        emailOutbox: createEmailOutboxRepository(tx),
      });
    }, { isolationLevel: 'read committed' }),
  };
};
