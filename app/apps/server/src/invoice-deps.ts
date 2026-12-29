import type { InvoiceDeps, OrderDetailRepository } from '#core/server/index.js';

import type { AppDeps } from './composition.js';

export type InvoiceAppDeps = Pick<
  AppDeps,
  'invoices' | 'invoicing' | 'tenants' | 'tenantSecrets' | 'secretCrypto' | 'configSources' | 'ids' | 'clock' | 'ksef' | 'crossBorder'
>;

export const invoiceDepsOf = (deps: InvoiceAppDeps, orderDetails: OrderDetailRepository): InvoiceDeps => ({
  invoices: deps.invoices,
  invoicing: deps.invoicing,
  orderDetails,
  tenants: deps.tenants,
  tenantSecrets: deps.tenantSecrets,
  secretCrypto: deps.secretCrypto,
  configSources: deps.configSources,
  ids: deps.ids,
  clock: deps.clock,
  crossBorder: deps.crossBorder ?? null,
  ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
});
