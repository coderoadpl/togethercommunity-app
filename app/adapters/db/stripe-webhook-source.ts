import { and, eq } from 'drizzle-orm';

import { paymentSourceWebhookSwitchSchema, type StripeMode } from '#core/domain/index.js';
import type { StripeWebhookSourcePort, StripeWebhookSourceState, StripeWebhookSourceTransaction } from '#core/server/ports.js';

import { lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { paymentCredentialDigest } from './payment-source-evidence.js';
import { createPaymentEventRejectionRepository } from './payment-event-rejections.js';
import { createPaymentTransactionPort, createStripeWebhookTenantReaders } from './payment-transaction.js';
import { createPaymentRefundRepository, createProcessedPaymentEventRepository, createTenantSecretRepository } from './repositories.js';
import { lockWorkspacePaymentMode, readWorkspacePaymentModeRows, workspacePaymentModeSnapshot } from './workspace-payment-source.js';
import { tenants } from './schema.js';

const lockLinkedWorkspace = async (tx: Db, tenantId: string, organizationId?: string): Promise<boolean> => {
  if (organizationId === undefined) return true;
  return (await tx.select({ id: tenants.id }).from(tenants).where(and(
    eq(tenants.id, tenantId), eq(tenants.organizationId, organizationId),
  )).for('share')).length === 1;
};

const readSource = async (db: Db, tenantId: string, mode: StripeMode, expectedOrganizationId?: string) => {
  const row = await readWorkspacePaymentModeRows(db, tenantId, mode, true, expectedOrganizationId);
  if (row === undefined || row.observedAt === null) return { state: null, restrictedKey: null };
  const { organizationId, latestSwitch: latest, observedAt } = row;
  const { source, evidence } = workspacePaymentModeSnapshot(row);
  const parsed = paymentSourceWebhookSwitchSchema.safeParse(latest?.data);
  const state: StripeWebhookSourceState = {
    organizationId, source,
    latestSwitch: latest === null ? null : {
      id: latest.id, organizationId: latest.organizationId, at: latest.at, change: parsed.success ? parsed.data : null,
    },
    credentialDigest: paymentCredentialDigest(evidence, row.linkRevision),
    observedAt,
  };
  return { state, restrictedKey: source === 'organization' ? evidence.organizationKey : evidence.workspaceKey };
};

export const createStripeWebhookSourcePort = (db: Db, options: { lockWaitMs?: number } = {}): StripeWebhookSourcePort => {
  const waitMs = lockWaitMs(options.lockWaitMs);
  const withModeLock = <T>(tenantId: string, mode: StripeMode, operation: (tx: Db) => Promise<T>) => db.transaction(async (tx) => {
    if (!await lockWorkspacePaymentMode(tx, tenantId, mode, waitMs, 'shared')) throw new Error('Stripe webhook source lock timed out');
    return operation(tx);
  }, { isolationLevel: 'read committed' });
  const transactionDeps = (tx: Db): StripeWebhookSourceTransaction => ({
    tenantReaders: createStripeWebhookTenantReaders(tx),
    paymentTransaction: createPaymentTransactionPort(tx),
    paymentRefunds: createPaymentRefundRepository(tx),
    processedPaymentEvents: createProcessedPaymentEventRepository(tx),
    paymentEventRejections: createPaymentEventRejectionRepository(tx),
    tenantSecrets: createTenantSecretRepository(tx),
    emailOutbox: createEmailOutboxRepository(tx),
  });
  return {
    read: async (tenantId, mode, organizationId) => (await readSource(db, tenantId, mode, organizationId)).state,
    inspect: (tenantId, mode, decide, organizationId) => withModeLock(tenantId, mode, async (tx) => decide(await readSource(tx, tenantId, mode, organizationId))),
    recheckAndRun: (tenantId, mode, admits, operation, organizationId) => withModeLock(tenantId, mode, async (tx) => {
      if (!await lockLinkedWorkspace(tx, tenantId, organizationId)) return { admitted: false };
      const { state, restrictedKey } = await readSource(tx, tenantId, mode, organizationId);
      if (!admits(state)) return { admitted: false };
      return { admitted: true, value: await operation(transactionDeps(tx)), restrictedKey };
    }),
    run: (tenantId, mode, operation, organizationId) => withModeLock(tenantId, mode, async (tx) => {
      if (!await lockLinkedWorkspace(tx, tenantId, organizationId)) return { admitted: false };
      return { admitted: true, value: await operation(transactionDeps(tx)), restrictedKey: null };
    }),
  };
};
