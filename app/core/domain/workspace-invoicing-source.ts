import { z } from 'zod';

import type { OrganizationSecretKey, OrganizationSettings } from './organization.js';
import type { TenantSettings } from './tenant.js';

export const INVOICE_SERIES_MAX_LENGTH = 12;

export const invoiceSeriesSchema = z.string().trim().toUpperCase()
  .regex(new RegExp(`^[A-Z0-9]{1,${String(INVOICE_SERIES_MAX_LENGTH)}}$`), `Use 1 to ${String(INVOICE_SERIES_MAX_LENGTH)} letters A-Z or digits`);

export const defaultInvoiceSeries = (workspaceSlug: string): string => {
  const series = workspaceSlug.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, INVOICE_SERIES_MAX_LENGTH);
  return series === '' ? 'WS' : series;
};

export const ksefInvoiceNumber = (input: { series: string | null; year: number; sequence: number }): string => {
  const number = String(input.sequence).padStart(6, '0');
  return input.series === null
    ? `FV/${String(input.year)}/${number}`
    : `FV/${input.series}/${String(input.year)}/${number}`;
};

export const INVOICING_SECRET_KEYS = [
  'ksef.token',
  'ksef.contextNip',
  'ksef.test.token',
  'ksef.test.contextNip',
  'ifirma.invoiceApiKey',
  'ifirma.username',
] as const satisfies readonly OrganizationSecretKey[];

export type InvoicingSecretKey = typeof INVOICING_SECRET_KEYS[number];

type InvoicingProvider = NonNullable<OrganizationSettings['invoicingProvider']>;

export const INVOICING_PROVIDER_SECRET_KEYS: Readonly<Record<InvoicingProvider, readonly InvoicingSecretKey[]>> = {
  ksef: ['ksef.token', 'ksef.contextNip'],
  ifirma: ['ifirma.invoiceApiKey', 'ifirma.username'],
};

export const invoicingProviderConfigured = (
  provider: InvoicingProvider | null | undefined,
  hasSecret: (key: InvoicingSecretKey) => boolean,
): boolean => provider != null && INVOICING_PROVIDER_SECRET_KEYS[provider].every(hasSecret);

export const withOrganizationInvoicing = <
  Settings extends Pick<
    TenantSettings,
    'invoicingProvider' | 'ksefSubmissionMode' | 'invoiceSellerName' | 'invoiceSellerAddress'
  >,
>(
  settings: Settings | null,
  organization: Pick<OrganizationSettings, 'legalName' | 'legalAddress' | 'invoicingProvider' | 'ksefSubmissionMode'> | null,
): Settings | null => settings === null ? null : {
  ...settings,
  invoicingProvider: organization?.invoicingProvider ?? null,
  ksefSubmissionMode: organization?.ksefSubmissionMode ?? 'automatic',
  invoiceSellerName: organization?.legalName ?? null,
  invoiceSellerAddress: organization?.legalAddress ?? null,
};

const invoicingSourceSchema = z.enum(['organization', 'workspace']);

export type InvoicingSource = z.infer<typeof invoicingSourceSchema>;

export const organizationWorkspaceInvoicingSourceInputSchema = z.object({
  source: invoicingSourceSchema,
  series: invoiceSeriesSchema.optional(),
}).strict();

export type OrganizationWorkspaceInvoicingSourceInput = z.input<typeof organizationWorkspaceInvoicingSourceInputSchema>;

export const workspaceInvoicingSourceInputSchema = z.object({ source: z.literal('workspace') }).strict();

export type WorkspaceInvoicingSourceInput = z.infer<typeof workspaceInvoicingSourceInputSchema>;

export const invoicingSourceChangeSchema = z.object({
  changed: z.boolean(),
  source: invoicingSourceSchema,
  series: z.string().nullable(),
}).strict();

export type InvoicingSourceChange = z.infer<typeof invoicingSourceChangeSchema>;

export const workspaceInvoicingSourceSchema = z.object({
  organization: z.object({ slug: z.string(), name: z.string() }).strict().nullable(),
  source: invoicingSourceSchema,
  series: z.string().nullable(),
  workspaceConfigured: z.boolean(),
  effectiveConfigured: z.boolean(),
}).strict();

export type WorkspaceInvoicingSource = z.infer<typeof workspaceInvoicingSourceSchema>;

export const invoicingSourceErrorDetailsSchema = z.object({
  reason: z.enum([
    'configuration_changed',
    'organization_invoicing_unconfigured',
    'ksef_submission_in_progress',
    'ifirma_invoices_present',
    'invoice_series_taken',
    'invoice_series_fixed',
  ]),
});

export type InvoicingSourceRefusalReason = z.infer<typeof invoicingSourceErrorDetailsSchema>['reason'];
