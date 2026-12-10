import { z } from 'zod';

import { ksefInvoiceDataSchema } from './ksef.js';

const invoiceStatusSchema = z.enum([
  'requested',
  'queued',
  'submitting',
  'processing',
  'issued',
  'delivered',
  'failed',
  'conflict',
]);

export const invoiceSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  orderId: z.string(),
  status: invoiceStatusSchema,
  provider: z.string(),
  providerInvoiceId: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  pdfUrl: z.string().url().nullable(),
  error: z.string().nullable(),
  issuedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  ksef: ksefInvoiceDataSchema.nullable().optional(),
});

export type Invoice = z.infer<typeof invoiceSchema>;

export const invoiceAllowsKsefPreview = (invoice: Invoice | null | undefined): boolean =>
  invoice == null || (invoice.provider === 'ksef' && invoice.status === 'requested' && invoice.ksef?.state === 'held'
    && invoice.ksef.ksefNumber === null && invoice.ksef.originalKsefNumber === null
    && invoice.ksef.xmlArtifactKey === null && invoice.invoiceNumber === null && invoice.providerInvoiceId === null);

export const INVOICE_BILLING_DETAILS_INCOMPLETE = 'billing_details_incomplete';

export const invoiceAllowsBillingCorrection = (invoice: Invoice | null | undefined): boolean =>
  invoice == null || (invoice.provider === 'ksef' && invoice.status === 'requested' && invoice.ksef?.state === 'held'
    && invoice.ksef.ksefNumber === null && invoice.ksef.originalKsefNumber === null
    && invoice.ksef.xmlArtifactKey === null && invoice.invoiceNumber === null)
  || (invoice.provider === 'ifirma' && invoice.status === 'failed' && invoice.error === INVOICE_BILLING_DETAILS_INCOMPLETE
    && invoice.providerInvoiceId === null && invoice.invoiceNumber === null);

const invoiceEventTypeSchema = z.enum([
  'requested',
  'provider_created',
  'billing_corrected',
  'issued',
  'delivered',
  'failed',
  'skipped',
  'refreshed',
  'frozen',
  'session_opened',
  'send_started',
  'submitted',
  'correlated',
  'processing',
  'upo_stored',
  'numbering_conflict',
]);

export const invoiceEventSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  invoiceId: z.string().nullable(),
  orderId: z.string(),
  type: invoiceEventTypeSchema,
  error: z.string().nullable(),
  meta: z.record(z.unknown()),
  occurredAt: z.string().datetime(),
});

export type InvoiceEvent = z.infer<typeof invoiceEventSchema>;
