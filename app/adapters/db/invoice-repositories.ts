import { and, desc, eq, sql } from 'drizzle-orm';

import {
  billingDataSchema,
  err,
  invoiceEventSchema,
  invoiceSchema,
  orderBillingDataSchema,
  type AppError,
  type InvoicingSource,
} from '#core/domain/index.js';
import type { InvoiceRepository, KsefSubmissionRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { fiscalArtifacts, invoiceEvents, invoices, ksefSubmissionJobs, orders, tenantConfigSources, tenants } from './app-schema.js';
import { createKsefNumberRepository, lockWorkspaceInvoicing } from './ksef-repositories.js';
import { organizations } from './organization-schema.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { createTenantRepository } from './repositories.js';

class InvoiceTransactionRejected extends Error {
  constructor(readonly error: AppError) {
    super('Invoice transaction rejected');
  }
}

export const createInvoiceRepository = (
  db: Db,
): InvoiceRepository & KsefSubmissionRepository => ({
  withInvoiceOrderLock: async (tenantId, orderId, work) => {
    try {
      return await db.transaction(async (tx) => {
        const orderFilter = and(eq(orders.tenantId, tenantId), eq(orders.id, orderId));
        const [row] = await tx.select({ status: orders.status, billing: orders.billing, billingCorrection: orders.billingCorrection })
          .from(orders).where(orderFilter).for('update');
        const result = await work({
          order: row === undefined ? null : {
            status: row.status,
            billing: row.billing === null ? null : orderBillingDataSchema.parse(row.billing),
            billingCorrection: row.billingCorrection === null ? null : billingDataSchema.parse(row.billingCorrection),
          },
          invoices: createInvoiceRepository(tx),
          numbers: createKsefNumberRepository(tx),
          crossBorder: { decisions: createOrderVatDecisionRepository(tx), settings: createTenantRepository(tx) },
          listInvoiceRecords: async (scopedTenantId) => {
            if (scopedTenantId !== tenantId) throw new Error('Invoice order lock tenant mismatch');
            return (await tx.select().from(invoices)
              .where(and(eq(invoices.tenantId, scopedTenantId), eq(invoices.orderId, orderId))).limit(2))
              .map((invoice) => invoiceSchema.parse(invoice));
          },
          writeBillingCorrection: async (scopedTenantId, billingCorrection) => {
            if (scopedTenantId !== tenantId) throw new Error('Invoice order lock tenant mismatch');
            await tx.update(orders).set({ billingCorrection }).where(orderFilter);
          },
          lockInvoicingSource: async (scopedTenantId, expectedSource) => {
            if (scopedTenantId !== tenantId) throw new Error('Invoice order lock tenant mismatch');
            if (!await lockWorkspaceInvoicing(tx, scopedTenantId, 'shared')) return 'configuration_changed';
            const [sourceRow] = await tx.select({
              source: tenantConfigSources.source,
              organizationStatus: organizations.status,
            }).from(tenants)
              .leftJoin(
                tenantConfigSources,
                and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'invoicing')),
              )
              .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
              .where(eq(tenants.id, scopedTenantId));
            if (sourceRow === undefined) return 'configuration_changed';
            const currentSource: InvoicingSource = sourceRow.source === 'organization' ? 'organization' : 'workspace';
            if (currentSource === 'organization' && sourceRow.organizationStatus === 'suspended') {
              return 'organization_suspended';
            }
            if (currentSource !== expectedSource || (currentSource === 'organization' && sourceRow.organizationStatus !== 'active')) {
              return 'configuration_changed';
            }
            return 'ok';
          },
        });
        if (!result.ok) throw new InvoiceTransactionRejected(result.error);
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (cause instanceof InvoiceTransactionRejected) return err(cause.error);
      throw cause;
    }
  },
  findById: async (tenantId, id) => {
    const row = (
      await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, id)))
        .limit(1)
    )[0];
    return row === undefined ? null : invoiceSchema.parse(row);
  },
  findByIdForMember: async (tenantId, memberId, id) => {
    const row = (
      await db
        .select({ invoice: invoices })
        .from(invoices)
        .innerJoin(
          orders,
          and(
            eq(orders.tenantId, invoices.tenantId),
            eq(orders.id, invoices.orderId),
            eq(orders.memberId, memberId),
          ),
        )
        .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, id)))
        .limit(1)
    )[0];
    return row === undefined ? null : invoiceSchema.parse(row.invoice);
  },
  listForMember: async (tenantId, memberId) =>
    (
      await db
        .select({ invoice: invoices })
        .from(invoices)
        .innerJoin(
          orders,
          and(
            eq(orders.tenantId, invoices.tenantId),
            eq(orders.id, invoices.orderId),
            eq(orders.memberId, memberId),
          ),
        )
        .where(eq(invoices.tenantId, tenantId))
        .orderBy(desc(invoices.createdAt), desc(invoices.id))
    ).map((row) => invoiceSchema.parse(row.invoice)),
  listInvoiceRecordsByOrder: async (tenantId, orderId) => (
    await db.select().from(invoices)
      .where(and(eq(invoices.tenantId, tenantId), eq(invoices.orderId, orderId))).limit(2)
  ).map((invoice) => invoiceSchema.parse(invoice)),
  findCurrentByOrder: async (tenantId, orderId) => {
    const row = (
      await db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.tenantId, tenantId),
            eq(invoices.orderId, orderId),
          ),
        )
        .orderBy(desc(sql`${invoices.status} <> 'failed'`), desc(invoices.createdAt))
        .limit(1)
    )[0];
    return row === undefined ? null : invoiceSchema.parse(row);
  },
  findLatestRequestedEvent: async (tenantId, invoiceId) => {
    const row = (
      await db
        .select()
        .from(invoiceEvents)
        .where(and(
          eq(invoiceEvents.tenantId, tenantId),
          eq(invoiceEvents.invoiceId, invoiceId),
          eq(invoiceEvents.type, 'requested'),
        ))
        .orderBy(desc(invoiceEvents.occurredAt))
        .limit(1)
    )[0];
    return row === undefined ? null : invoiceEventSchema.parse(row);
  },
  create: async (tenantId, invoice, event) =>
    db.transaction(async (tx) => {
      const inserted = await tx
        .insert(invoices)
        .values({ ...invoice, tenantId })
        .onConflictDoNothing()
        .returning({ id: invoices.id });
      if (inserted.length === 0) return false;
      await tx.insert(invoiceEvents).values({ ...event, tenantId });
      return true;
    }),
  claimRetry: async (tenantId, invoice, event) =>
    db.transaction(async (tx) => {
      const claimed = await tx
        .update(invoices)
        .set({ status: invoice.status, error: invoice.error })
        .where(
          and(
            eq(invoices.tenantId, tenantId),
            eq(invoices.id, invoice.id),
            eq(invoices.status, 'failed'),
          ),
        )
        .returning({ id: invoices.id });
      if (claimed.length === 0) return false;
      await tx.insert(invoiceEvents).values({ ...event, tenantId });
      return true;
    }),
  update: async (tenantId, invoice, event) =>
    db.transaction(async (tx) => {
      const row = (
        await tx
          .update(invoices)
          .set({
            status: invoice.status,
            providerInvoiceId: invoice.providerInvoiceId,
            invoiceNumber: invoice.invoiceNumber,
            pdfUrl: invoice.pdfUrl,
            error: invoice.error,
            issuedAt: invoice.issuedAt,
            ksef: invoice.ksef,
          })
          .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, invoice.id)))
          .returning()
      )[0];
      if (row === undefined) return null;
      await tx.insert(invoiceEvents).values({ ...event, tenantId });
      return invoiceSchema.parse(row);
    }),
  appendEvent: async (tenantId, event) => {
    await db.insert(invoiceEvents).values({ ...event, tenantId });
  },
  createFrozenKsef: async (tenantId, invoice, event, artifact, job) =>
    db.transaction(async (tx) => {
      const updated = await tx.update(invoices)
        .set({
          status: invoice.status,
          invoiceNumber: invoice.invoiceNumber,
          ksef: invoice.ksef,
          error: invoice.error,
        })
        .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, invoice.id),
          eq(invoices.orderId, invoice.orderId), sql`${invoices.ksef}->>'state' = 'held'`))
        .returning({ id: invoices.id });
      const inserted = updated.length > 0 ? updated : await tx
        .insert(invoices)
        .values({ ...invoice, tenantId })
        .onConflictDoNothing()
        .returning({ id: invoices.id });
      if (inserted.length === 0) return false;
      await tx.insert(fiscalArtifacts).values({ ...artifact, tenantId });
      await tx.insert(invoiceEvents).values({ ...event, tenantId });
      await tx.insert(ksefSubmissionJobs).values({ ...job, tenantId });
      return true;
    }),
  checkpointKsef: async (tenantId, invoice, event) =>
    db.transaction(async (tx) => {
      const row = (
        await tx
          .update(invoices)
          .set({
            status: invoice.status,
            providerInvoiceId: invoice.providerInvoiceId,
            invoiceNumber: invoice.invoiceNumber,
            error: invoice.error,
            issuedAt: invoice.issuedAt,
            ksef: invoice.ksef,
          })
          .where(and(
            eq(invoices.tenantId, tenantId),
            eq(invoices.id, invoice.id),
            sql`coalesce((${invoices.ksef}->>'version')::int, -1) = ${invoice.ksef?.version === undefined
              ? -1
              : invoice.ksef.version - 1}`,
          ))
          .returning()
      )[0];
      if (row === undefined) return null;
      await tx.insert(invoiceEvents).values({ ...event, tenantId });
      return invoiceSchema.parse(row);
    }),
});
