import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { paymentGroupOfStripeMode, sha256HexOfText, type StripeMode } from '#core/domain/index.js';
import type { StoredSecretEnvelope, WorkspacePaymentEvidence } from '#core/server/ports.js';

import type { Db } from './client.js';
import { organizationAuditEvents, tenantAuditEvents, type tenants } from './schema.js';

const serializeEnvelope = (envelope: StoredSecretEnvelope | null) =>
  envelope === null ? null : [envelope.ciphertext, envelope.iv, envelope.authTag];

export const paymentCredentialDigest = (evidence: WorkspacePaymentEvidence, linkRevision: string | null): string => sha256HexOfText(JSON.stringify([
  serializeEnvelope(evidence.organizationKey),
  evidence.organizationEndpoint === null ? null : [evidence.organizationEndpoint.endpointId, serializeEnvelope(evidence.organizationEndpoint)],
  serializeEnvelope(evidence.workspaceKey),
  serializeEnvelope(evidence.workspaceWebhookSecret),
  serializeEnvelope(evidence.workspaceEndpointId),
  ...(linkRevision === null ? [] : [linkRevision]),
]));

export const paymentSwitchRows = (db: Db, tenantId: string, mode: StripeMode, organizationId?: typeof tenants.organizationId) => db.select({
  id: organizationAuditEvents.id, organizationId: organizationAuditEvents.organizationId,
  at: organizationAuditEvents.at, data: organizationAuditEvents.data,
}).from(organizationAuditEvents).where(and(
  organizationId === undefined ? undefined : eq(organizationAuditEvents.organizationId, organizationId),
  eq(organizationAuditEvents.subjectTenantId, tenantId),
  eq(organizationAuditEvents.kind, 'config_source.changed'),
  sql`${organizationAuditEvents.data}->>'group' = ${paymentGroupOfStripeMode(mode)}`,
)).orderBy(desc(organizationAuditEvents.at), desc(organizationAuditEvents.id)).limit(1);

export const paymentLinkRevisionRows = (db: Db, tenantId: string) => db.select({
  revision: sql<string>`jsonb_build_array(${tenantAuditEvents.id}, count(*) over ())::text`.as('revision'),
}).from(tenantAuditEvents).where(and(
  eq(tenantAuditEvents.tenantId, tenantId),
  inArray(tenantAuditEvents.kind, ['organization.linked', 'organization.unlinked']),
)).orderBy(desc(tenantAuditEvents.at), desc(tenantAuditEvents.id)).limit(1);

export const paymentDatabaseClockIso = sql<string>`to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export const paymentDatabaseTime = async (db: Db): Promise<string> => {
  const [row] = await db.select({
    at: paymentDatabaseClockIso,
  }).from(sql`(values (1)) as payment_clock`);
  if (row === undefined) throw new Error('Payment database clock is unavailable');
  return row.at;
};
