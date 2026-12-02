import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { paymentGroupOfStripeMode, type StripeMode } from '#core/domain/index.js';
import type { StripeWebhookSourcePort, StripeWebhookSourceState } from '#core/server/ports.js';

import { lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createPaymentEventRejectionRepository } from './payment-event-rejections.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import { createPaymentRefundRepository, createProcessedPaymentEventRepository, createTenantSecretRepository } from './repositories.js';
import { organizationAuditEvents, organizationSecrets, tenantConfigSources, tenantSecrets, tenants } from './schema.js';
import { lockWorkspacePaymentMode, WORKSPACE_STRIPE_KEYS } from './workspace-payment-source.js';

const switchData = z.object({ to: z.enum(['workspace', 'organization']), sameAccountProof: z.boolean() });

const readSource = async (db: Db, tenantId: string, mode: StripeMode): Promise<StripeWebhookSourceState | null> => {
  const group = paymentGroupOfStripeMode(mode);
  const latest = db.select({ organizationId: organizationAuditEvents.organizationId, at: organizationAuditEvents.at, data: organizationAuditEvents.data })
    .from(organizationAuditEvents).where(and(
      eq(organizationAuditEvents.subjectTenantId, tenantId),
      eq(organizationAuditEvents.kind, 'config_source.changed'),
      sql`${organizationAuditEvents.data}->>'group' = ${group}`,
    )).orderBy(desc(organizationAuditEvents.at), sql`age(${organizationAuditEvents}.xmin)`).limit(1).as('latest_switch');
  const [row] = await db.select({
    organizationId: tenants.organizationId,
    source: tenantConfigSources.source,
    latestSwitch: { organizationId: latest.organizationId, at: latest.at, data: latest.data },
    workspaceSigningSecretUpdatedAt: tenantSecrets.updatedAt,
  }).from(tenants).leftJoin(tenantConfigSources, and(
    eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, group),
  )).leftJoin(tenantSecrets, and(
    eq(tenantSecrets.tenantId, tenants.id), eq(tenantSecrets.key, WORKSPACE_STRIPE_KEYS[mode].webhookSecret),
  )).leftJoin(latest, sql`true`).where(eq(tenants.id, tenantId));
  if (row === undefined) return null;
  const audit = row.latestSwitch;
  const parsed = switchData.safeParse(audit?.data);
  return {
    organizationId: row.organizationId,
    source: row.source ?? 'workspace',
    latestSwitch: audit !== null && parsed.success ? { organizationId: audit.organizationId, at: audit.at, ...parsed.data } : null,
    workspaceSigningSecretUpdatedAt: row.workspaceSigningSecretUpdatedAt,
  };
};

const readRestrictedKey = async (db: Db, tenantId: string, mode: StripeMode, state: StripeWebhookSourceState | null) => {
  const key = WORKSPACE_STRIPE_KEYS[mode].key;
  if (state === null) return null;
  if (state.source === 'organization') {
    if (state.organizationId === null) return null;
    const [row] = await db.select({ ciphertext: organizationSecrets.ciphertext, iv: organizationSecrets.iv, authTag: organizationSecrets.authTag })
      .from(organizationSecrets).where(and(eq(organizationSecrets.organizationId, state.organizationId), eq(organizationSecrets.key, key)));
    return row ?? null;
  }
  const [row] = await db.select({ ciphertext: tenantSecrets.ciphertext, iv: tenantSecrets.iv, authTag: tenantSecrets.authTag })
    .from(tenantSecrets).where(and(eq(tenantSecrets.tenantId, tenantId), eq(tenantSecrets.key, key)));
  return row ?? null;
};

export const createStripeWebhookSourcePort = (db: Db, options: { lockWaitMs?: number } = {}): StripeWebhookSourcePort => {
  const waitMs = lockWaitMs(options.lockWaitMs);
  return {
    read: (tenantId, mode) => readSource(db, tenantId, mode),
    run: (tenantId, mode, operation) => db.transaction(async (tx) => {
      if (!await lockWorkspacePaymentMode(tx, tenantId, mode, waitMs, 'shared')) throw new Error('Stripe webhook source lock timed out');
      const state = await readSource(tx, tenantId, mode);
      return operation({
        state,
        readRestrictedKey: () => readRestrictedKey(tx, tenantId, mode, state),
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
