import { and, eq, inArray, isNotNull, ne, or } from 'drizzle-orm';

import { INVOICING_SECRET_KEYS, type InvoicingSecretKey, type InvoicingSource } from '#core/domain/index.js';
import type {
  StoredSecretEnvelope,
  WorkspaceInvoicingEvidence,
  WorkspaceInvoicingSnapshot,
  WorkspaceInvoicingSourceRepository,
} from '#core/server/index.js';

import { invoices, ksefInvoiceSeries, ksefSubmissionJobs, tenantAuditEvents, tenantConfigSources, tenants, tenantSecrets } from './app-schema.js';
import type { Db } from './client.js';
import { lockWorkspaceInvoicing } from './ksef-repositories.js';
import { organizationAuditEvents, organizationSecrets, organizations } from './organization-schema.js';
import { holdsDirectOwnerGrant, holdsOrganizationOwnership } from './organizations.js';

const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const invoicingSourceRow = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, 'invoicing'));

const invoicingKeyOf = (key: string): InvoicingSecretKey | undefined => INVOICING_SECRET_KEYS.find((candidate) => candidate === key);

const readEvidence = async (db: Db, organizationId: string | null): Promise<WorkspaceInvoicingEvidence> => {
  if (organizationId === null) return { organizationSettings: null, organizationSecrets: {} };
  const [settings] = await db.select({
    legalName: organizations.legalName,
    legalAddress: organizations.legalAddress,
    invoicingProvider: organizations.invoicingProvider,
    ksefSubmissionMode: organizations.ksefSubmissionMode,
  }).from(organizations).where(eq(organizations.id, organizationId));
  const rows = await db.select({
    key: organizationSecrets.key,
    ciphertext: organizationSecrets.ciphertext,
    iv: organizationSecrets.iv,
    authTag: organizationSecrets.authTag,
  }).from(organizationSecrets)
    .where(and(eq(organizationSecrets.organizationId, organizationId), inArray(organizationSecrets.key, [...INVOICING_SECRET_KEYS])));
  const secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>> = {};
  for (const { key, ...envelope } of rows) {
    const invoicingKey = invoicingKeyOf(key);
    if (invoicingKey !== undefined) secrets[invoicingKey] = envelope;
  }
  return { organizationSettings: settings ?? null, organizationSecrets: secrets };
};

const evidenceFingerprint = (evidence: WorkspaceInvoicingEvidence): string => JSON.stringify([
  evidence.organizationSettings === null ? null : [
    evidence.organizationSettings.legalName,
    evidence.organizationSettings.legalAddress,
    evidence.organizationSettings.invoicingProvider,
    evidence.organizationSettings.ksefSubmissionMode,
  ],
  INVOICING_SECRET_KEYS.map((key) => {
    const envelope = evidence.organizationSecrets[key];
    return envelope === undefined ? null : [envelope.ciphertext, envelope.iv, envelope.authTag];
  }),
]);

const currentNumbering = async (db: Db, tenantId: string): Promise<{ source: InvoicingSource; series: string | null }> => {
  const [row] = await db.select({ source: tenantConfigSources.source, series: ksefInvoiceSeries.series }).from(tenants)
    .leftJoin(tenantConfigSources, invoicingSourceRow(tenantId))
    .leftJoin(ksefInvoiceSeries, eq(ksefInvoiceSeries.tenantId, tenants.id))
    .where(eq(tenants.id, tenantId));
  return { source: row?.source === 'organization' ? 'organization' : 'workspace', series: row?.series ?? null };
};

const snapshotOf = async (db: Db, tenantId: string): Promise<WorkspaceInvoicingSnapshot> => {
  const [workspace] = await db.select({
    slug: tenants.slug,
    organizationId: tenants.organizationId,
    invoicingProvider: tenants.invoicingProvider,
  }).from(tenants).where(eq(tenants.id, tenantId));
  const organizationId = workspace?.organizationId ?? null;
  const [organization] = organizationId === null ? [] : await db.select({
    id: organizations.id,
    slug: organizations.slug,
    name: organizations.name,
    status: organizations.status,
  })
    .from(organizations).where(eq(organizations.id, organizationId));
  const workspaceSecrets = await db.select({ key: tenantSecrets.key }).from(tenantSecrets)
    .where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [...INVOICING_SECRET_KEYS])));
  const numbering = await currentNumbering(db, tenantId);
  return {
    workspaceSlug: workspace?.slug ?? null,
    organization: organization ?? null,
    source: numbering.source,
    series: numbering.series,
    workspace: {
      invoicingProvider: workspace?.invoicingProvider ?? null,
      secretKeys: workspaceSecrets.flatMap(({ key }) => invoicingKeyOf(key) ?? []),
    },
    evidence: await readEvidence(db, organizationId),
  };
};

const numberingFormat = (series: string | null): string => series === null ? 'FV/<year>/<number>' : `FV/${series}/<year>/<number>`;

export const createWorkspaceInvoicingSourceRepository = (db: Db): WorkspaceInvoicingSourceRepository => ({
  read: (tenantId) => db.transaction(async (tx) => snapshotOf(tx, tenantId), SNAPSHOT),
  readInOrganization: (tenantId, organizationId) => db.transaction(async (tx) => {
    const snapshot = await snapshotOf(tx, tenantId);
    return snapshot.organization?.id === organizationId ? snapshot : null;
  }, SNAPSHOT),
  change: (tenantId, input) => db.transaction(async (tx) => {
    if (!await lockWorkspaceInvoicing(tx, tenantId, 'exclusive')) return { status: 'configuration_changed' } as const;
    const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
    const linked = read?.organizationId ?? null;
    if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
    if (linked !== input.organizationId) return { status: 'configuration_changed' } as const;
    if (linked !== null) {
      const [organization] = await tx.select({ status: organizations.status }).from(organizations)
        .where(eq(organizations.id, linked)).for('no key update');
      if (input.actor.side === 'organization') {
        if (organization?.status === 'suspended') return { status: 'organization_suspended' } as const;
        if (!await holdsOrganizationOwnership(tx, linked, input.actor.userId)) return { status: 'organization_owner_required' } as const;
      }
    }
    const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
      .where(eq(tenants.id, tenantId)).for('no key update');
    if (workspace === undefined || workspace.organizationId !== linked) return { status: 'configuration_changed' } as const;
    if (input.actor.side === 'workspace' && !await holdsDirectOwnerGrant(tx, tenantId, input.actor.userId)) {
      return { status: 'workspace_owner_required' } as const;
    }
    const current = await currentNumbering(tx, tenantId);
    const seriesFixed = input.source === 'organization' && current.series !== null
      && input.requestedSeries !== null && input.requestedSeries !== current.series;
    if (seriesFixed) return { status: 'invoice_series_fixed' } as const;
    if (current.source === input.source) {
      return { status: 'unchanged', source: current.source, series: current.series } as const;
    }
    if (linked === null || current.source !== input.expectedSource) return { status: 'configuration_changed' } as const;
    if (input.source === 'organization' && evidenceFingerprint(await readEvidence(tx, linked)) !== evidenceFingerprint(input.expected)) {
      return { status: 'configuration_changed' } as const;
    }
    const [inFlight] = await tx.select({ id: ksefSubmissionJobs.id }).from(ksefSubmissionJobs)
      .where(and(eq(ksefSubmissionJobs.tenantId, tenantId), inArray(ksefSubmissionJobs.status, ['queued', 'running'])))
      .limit(1);
    if (inFlight !== undefined) return { status: 'ksef_submission_in_progress' } as const;
    const [ifirmaInvoice] = await tx.select({ id: invoices.id }).from(invoices)
      .where(and(
        eq(invoices.tenantId, tenantId),
        eq(invoices.provider, 'ifirma'),
        or(isNotNull(invoices.providerInvoiceId), ne(invoices.status, 'failed'), eq(invoices.error, 'provider_create_uncertain')),
      ))
      .limit(1);
    if (ifirmaInvoice !== undefined) return { status: 'ifirma_invoices_present' } as const;
    let series: string | null = current.series;
    if (input.source === 'organization') {
      if (series === null) {
        const chosen = input.requestedSeries ?? input.defaultSeries;
        const [reserved] = await tx.insert(ksefInvoiceSeries)
          .values({ series: chosen, tenantId, reservedAt: input.at, reservedByUserId: input.actor.userId })
          .onConflictDoNothing()
          .returning({ series: ksefInvoiceSeries.series });
        if (reserved === undefined) return { status: 'invoice_series_taken' } as const;
        series = reserved.series;
      }
      await tx.insert(tenantConfigSources).values({
        tenantId, configGroup: 'invoicing', source: 'organization', updatedAt: input.at, updatedByUserId: input.actor.userId,
      });
    } else {
      await tx.delete(tenantConfigSources).where(invoicingSourceRow(tenantId));
    }
    await tx.insert(organizationAuditEvents).values([
      { ...input.organizationAudit, organizationId: linked, at: input.at, data: { group: 'invoicing', from: current.source, to: input.source } },
      { ...input.cutoverAudit, organizationId: linked, at: input.at, data: { series, numbering: numberingFormat(series) } },
    ]);
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, at: input.at, reason: `invoicing:${current.source}->${input.source}` });
    return { status: 'changed', source: input.source, series } as const;
  }, { isolationLevel: 'read committed' }),
});
