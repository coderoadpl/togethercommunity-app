import {
  INVOICE_BILLING_DETAILS_INCOMPLETE,
  allocatePaidOrderLineGross,
  appError,
  billingCorrectionSchema,
  billingDataSchema,
  effectiveInvoiceBilling,
  err,
  forbidden,
  integrationNotConfigured,
  invoiceAllowsBillingCorrection,
  invoiceAllowsKsefPreview,
  invoiceVatTreatmentsEqual,
  lineInvoicePositions,
  orderLineVatTreatment,
  linesNeedInvoicePositions,
  notFound,
  ok,
  orderBillingDataSchema,
  orderLineQuantity,
  orderSoldAt,
  renderFa3Invoice,
  resolveInvoiceVat,
  resolveOrderVat,
  summarizeFa3Invoice,
  validateFa3Structure,
  validation,
  invoiceCurrencySchema,
  warsawCalendarDate,
  type AppError,
  type ExchangeRateSnapshot,
  type InvoiceCurrency,
  type BillingData,
  type Fa3InvoiceInput,
  type Invoice,
  type InvoiceEvent,
  type InvoicePosition,
  type InvoiceVatTreatment,
  type KsefEnvironment,
  type Order,
  type OrderListItem,
  type InvoicingSource,
  type Result,
} from '#core/domain/index.js';
import {
  type OrderVatDecision,
  viesBuyerVatId,
  viesConfirmsBusinessBuyer,
  countryForVatPrefix,
} from '#core/domain/cross-border-vat.js';

import { OSS_REGISTRATION_IMPLIES_CHOICE_FROM, type CrossBorderVatSettings } from '#core/domain/cross-border-settings.js';

import type { Ctx } from '../context.js';
import {
  crossBorderSettingsOf,
  decideStoredOrderVat,
  destinationChoiceCovers,
  isCrossBorderOrder,
  needsVatDecision,
  potentialThresholdConsumerSale,
  previewOrderVat,
  storedDecisionGate,
  type CrossBorderVatDeps,
  type DecideOrderVatInput,
} from './cross-border-vat.js';
import { authorizeTenant, organizationSuspendedError } from '../authorize.js';
import {
  readEffectiveInvoicing,
  resolveIfirmaConfigFromSnapshot,
  resolveKsefCredentialsFromSnapshot,
  type EffectiveInvoicing,
} from '../invoicing-settings.js';
import type {
  Clock,
  ContentHash,
  EffectiveTenantConfigReader,
  Fa3Validator,
  FiscalArtifactRepository,
  IdGenerator,
  InvoiceRepository,
  InvoicingPort,
  InvoicingWorkspaceSettings,
  OrderDetailRepository,
  KsefCredentialResolver,
  KsefCredentials,
  KsefClientPort,
  KsefInvoicePdf,
  KsefNumberRepository,
  SecretCrypto,
  TenantRepository,
  TenantSecretRepository,
} from '../ports.js';

const invoicePositions = (order: Order, fallback: InvoiceVatTreatment): InvoicePosition[] | undefined => {
  const lines = order.lines;
  if (lines === undefined) return undefined;
  const amounts = allocatePaidOrderLineGross(lines, order.amountCents);
  return lines.flatMap((line, index) =>
    lineInvoicePositions({ name: line.name, quantity: orderLineQuantity(line), grossCents: amounts[index] ?? 0, vat: orderLineVatTreatment(line, fallback) }));
};

const itemizedInvoice = (order: Order): boolean => linesNeedInvoicePositions(order.lines ?? []);

export type InvoiceCrossBorderDeps = Omit<CrossBorderVatDeps, 'clock'> & { settings: Pick<TenantRepository, 'findSettings'> };

export interface InvoiceDeps {
  invoices: InvoiceRepository;
  invoicing: InvoicingPort;
  orderDetails: OrderDetailRepository;
  tenants: TenantRepository;
  tenantSecrets: TenantSecretRepository;
  secretCrypto: SecretCrypto;
  configSources: Pick<EffectiveTenantConfigReader, 'readInvoicing'>;
  ids: IdGenerator;
  clock: Clock;
  crossBorder: InvoiceCrossBorderDeps | null;
  ksef?: {
    environment: KsefEnvironment;
    credentials: KsefCredentialResolver;
    numbers: KsefNumberRepository;
    artifacts: FiscalArtifactRepository;
    hash: ContentHash;
    validator: Fa3Validator;
    pdf?: KsefInvoicePdf;
    client: KsefClientPort;
  };
}

const invoiceStatusRank: Record<Invoice['status'], number> = {
  requested: 0,
  queued: 1,
  submitting: 2,
  processing: 3,
  issued: 4,
  delivered: 5,
  failed: 6,
  conflict: 7,
};

const eventFor = (
  deps: Pick<InvoiceDeps, 'ids' | 'clock'>,
  tenantId: string,
  orderId: string,
  invoiceId: string | null,
  type: InvoiceEvent['type'],
  error: string | null = null,
  meta: Record<string, unknown> = {},
): InvoiceEvent => ({
  id: deps.ids.nextId(),
  tenantId,
  invoiceId,
  orderId,
  type,
  error,
  meta,
  occurredAt: deps.clock.nowIso(),
});

interface CrossBorderInvoice {
  decision: OrderVatDecision;
  exchangeRate: ExchangeRateSnapshot | null;
  currency: InvoiceCurrency;
  positions: InvoicePosition[];
}

const crossBorderPositions = (order: OrderListItem, decision: OrderVatDecision, vat: InvoiceVatTreatment): InvoicePosition[] =>
  decision.lines.map((line) => {
    const orderLine = order.lines?.[line.index];
    return {
      name: orderLine?.name ?? order.productTitle,
      ...(orderLine === undefined ? {} : { quantity: orderLineQuantity(orderLine) }),
      grossCents: line.grossCents,
      netCents: line.netCents,
      vatCents: line.vatCents,
      vat: line.treatment.kind === 'domestic' ? line.treatment.vat : vat,
      treatment: line.treatment,
    };
  });

const assembledPositions = (
  order: OrderListItem,
  vat: InvoiceVatTreatment,
  crossBorder: CrossBorderInvoice | null,
): Pick<Fa3InvoiceInput, 'positions' | 'currency' | 'exchangeRate'> => {
  if (crossBorder === null) return itemizedInvoice(order) ? { positions: invoicePositions(order, vat) ?? [] } : {};
  return {
    positions: crossBorder.positions,
    currency: crossBorder.currency,
    ...(crossBorder.exchangeRate === null ? {} : { exchangeRate: crossBorder.exchangeRate }),
  };
};

const assembleFa3Invoice = (
  order: OrderListItem,
  billing: BillingData | null,
  seller: Fa3InvoiceInput['seller'],
  vat: InvoiceVatTreatment,
  invoiceNumber: string,
  generatedAt: string,
  crossBorder: CrossBorderInvoice | null = null,
): Fa3InvoiceInput => ({
  invoiceNumber,
  issueDate: warsawCalendarDate(generatedAt),
  saleDate: crossBorder?.decision.taxPointDate ?? warsawCalendarDate(orderSoldAt(order)),
  generatedAt,
  seller,
  buyer: billing === null
    ? null
    : {
        nip: billing.nip,
        name: billing.companyName,
        addressLine: [billing.address, [billing.postalCode, billing.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
        country: billing.country,
        ...(crossBorder === null ? {} : { vatId: viesBuyerVatId(crossBorder.decision) }),
      },
  productName: order.lines?.length === 1 ? order.lines[0]?.name ?? order.productTitle : order.productTitle,
  grossAmountCents: order.amountCents,
  discountCents: order.discountCents,
  vat,
  ...assembledPositions(order, vat, crossBorder),
});

const invoicingConfig = async (
  tenantId: string,
  deps: Pick<InvoiceDeps, 'secretCrypto' | 'configSources'>,
): Promise<Result<{ invoiceApiKey: string; username: string }, AppError>> =>
  resolveIfirmaConfigFromSnapshot(await readEffectiveInvoicing(deps, tenantId), deps.secretCrypto);

type IfirmaClaim = { invoice: Invoice; ready: false } | {
  invoice: Invoice;
  ready: true;
  billing: BillingData | null;
  vatResolution: ReturnType<typeof resolveOrderVat>;
};

const ifirmaCreationUnknown = (invoice: Invoice): boolean =>
  invoice.status === 'failed' &&
  invoice.providerInvoiceId === null &&
  (invoice.error === 'provider_create_uncertain' || invoice.error === 'integration_unavailable');

const claimIfirmaInvoice = async (
  tenantId: string,
  order: OrderListItem,
  billing: BillingData | null,
  vatResolution: ReturnType<typeof resolveOrderVat>,
  deps: Pick<InvoiceDeps, 'invoices' | 'ids' | 'clock'>,
): Promise<Result<IfirmaClaim, AppError>> => {
  const existing = await deps.invoices.findCurrentByOrder(tenantId, order.id);
  if (existing !== null && (existing.provider !== 'ifirma' || existing.status !== 'failed')) {
    return ok({ invoice: existing, ready: false });
  }
  if (existing !== null && ifirmaCreationUnknown(existing)) {
    return err(validation(
      'iFirma may already have created this invoice. Verify the document in iFirma before taking further action.',
      { invoiceRefusal: 'provider_create_uncertain' },
    ));
  }
  const createdAt = deps.clock.nowIso();
  if (existing !== null && vatResolution.ok) {
    const previous = await deps.invoices.findLatestRequestedEvent(tenantId, existing.id);
    if (!invoiceVatTreatmentsEqual(previous?.meta.vat, vatResolution.treatment)) {
      return err(appError(
        'conflict',
        'The VAT treatment changed since this invoice was requested. Cancel it and issue a new one.',
      ));
    }
  }
  const invoice: Invoice = existing === null
    ? {
        id: deps.ids.nextId(),
        tenantId,
        orderId: order.id,
        status: 'requested',
        provider: 'ifirma',
        providerInvoiceId: null,
        invoiceNumber: null,
        pdfUrl: null,
        error: null,
        issuedAt: null,
        createdAt,
      }
    : { ...existing, status: 'requested', error: null };
  const requested = eventFor(
    deps,
    tenantId,
    order.id,
    invoice.id,
    'requested',
    null,
    vatResolution.ok ? { vat: vatResolution.treatment, positions: invoicePositions(order, vatResolution.treatment) } : {},
  );
  const claimed = existing === null
    ? await deps.invoices.create(tenantId, invoice, requested)
    : await deps.invoices.claimRetry(tenantId, invoice, requested);
  if (!claimed) {
    const winner = await deps.invoices.findCurrentByOrder(tenantId, order.id);
    return winner === null ? err(validation('Invoice request could not be claimed')) : ok({ invoice: winner, ready: false });
  }
  return ok({ invoice, ready: true, billing, vatResolution });
};

const issueIfirma = async (
  tenantId: string,
  order: OrderListItem,
  deps: InvoiceDeps,
  effective: EffectiveInvoicing,
): Promise<Result<Invoice, AppError>> => {
  const vatResolution = resolveOrderVat(order, effective.settings);
  const claim = deps.invoices.withInvoiceOrderLock === undefined
    ? await claimIfirmaInvoice(tenantId, order, effectiveInvoiceBilling(order), vatResolution, deps)
    : await deps.invoices.withInvoiceOrderLock(tenantId, order.id, async (locked) => {
      if (locked.order === null) return err(notFound('Order was not found'));
      if (locked.lockInvoicingSource !== undefined) {
        const verified = await locked.lockInvoicingSource(tenantId, effective.source);
        if (verified === 'organization_suspended') return err(organizationSuspendedError());
        if (verified === 'configuration_changed') {
          return err(appError('conflict', 'Invoicing configuration changed during issuance', { reason: 'configuration_changed' }));
        }
      }
      return claimIfirmaInvoice(tenantId, order, effectiveInvoiceBilling(locked.order), vatResolution, { ...deps, invoices: locked.invoices });
    });
  if (!claim.ok) return claim;
  if (!claim.value.ready) return ok(claim.value.invoice);
  let { invoice } = claim.value;
  const { billing } = claim.value;
  let providerCreateUncertain = false;
  const fail = async (failure: AppError, projectionError: string = failure.code): Promise<Result<Invoice, AppError>> => {
    const error = providerCreateUncertain && invoice.providerInvoiceId === null
      ? 'provider_create_uncertain'
      : projectionError;
    const failed: Invoice = { ...invoice, status: 'failed', error };
    const failedEvent = eventFor(deps, tenantId, order.id, invoice.id, 'failed', failure.code, {
      message: failure.message,
    });
    await deps.invoices.update(tenantId, failed, failedEvent);
    return err(failure);
  };
  if (billing !== null && !(billing.nip === null ? orderBillingDataSchema : billingDataSchema).safeParse(billing).success) {
    return fail(validation('Invoicing requires complete billing details and a Polish billing address'), INVOICE_BILLING_DETAILS_INCOMPLETE);
  }
  const config = resolveIfirmaConfigFromSnapshot(effective, deps.secretCrypto);
  if (!config.ok) return fail(config.error);
  if (!vatResolution.ok) {
    return fail(vatResolution.reason === 'exempt_basis_missing'
      ? appError('invoice_exemption_basis_missing', 'VAT exemption is selected but the legal basis is missing.')
      : validation('Select a VAT rate or the VAT-exempt option in Settings before issuing invoices.'));
  }
  const issued = await deps.invoicing.issueInvoice({
    order,
    billing,
    productName: order.lines?.length === 1 ? order.lines[0]?.name ?? order.productTitle : order.productTitle,
    vat: vatResolution.treatment,
    ...(itemizedInvoice(order) ? { positions: invoicePositions(order, vatResolution.treatment) ?? [] } : {}),
    providerInvoiceId: invoice.providerInvoiceId,
    onProviderInvoiceCreateUncertain: async () => {
      providerCreateUncertain = true;
    },
    onProviderInvoiceCreated: async (providerInvoiceId) => {
      invoice = { ...invoice, providerInvoiceId };
      const providerCreated = eventFor(
        deps,
        tenantId,
        order.id,
        invoice.id,
        'provider_created',
        null,
        { providerInvoiceId },
      );
      const persisted = await deps.invoices.update(tenantId, invoice, providerCreated);
      if (persisted === null) throw new Error('Invoice provider identifier could not be persisted');
      invoice = persisted;
    },
    config: config.value,
  });
  if (!issued.ok) return fail(issued.error);
  const completed: Invoice = {
    ...invoice,
    status: issued.value.status,
    providerInvoiceId: issued.value.providerInvoiceId,
    invoiceNumber: issued.value.invoiceNumber,
    pdfUrl: null,
    issuedAt: deps.clock.nowIso(),
  };
  const completedEvent = eventFor(deps, tenantId, order.id, invoice.id, issued.value.status, null, {
    providerInvoiceId: issued.value.providerInvoiceId,
  });
  await deps.invoices.update(tenantId, completed, completedEvent);
  return ok(completed);
};

interface KsefInvoiceConfiguration {
  source: InvoicingSource;
  settings: InvoicingWorkspaceSettings | null;
  credentials: Result<KsefCredentials, AppError>;
}

const missingInvoiceProvider = () => integrationNotConfigured('Choose an invoice provider in Settings → Sales and invoicing before issuing invoices');
const ksefPreviewUnavailable = () => integrationNotConfigured('KSeF invoice preview is unavailable in this deployment');

const ksefCheckFailure = (error: AppError, reason: 'incomplete_billing' | 'other' = 'other') => ({
  ...err(error),
  reason,
});

const checkKsefInvoice = (
  order: OrderListItem,
  billing: BillingData | null,
  { settings, credentials }: Pick<KsefInvoiceConfiguration, 'settings' | 'credentials'>,
  crossBorder: boolean,
) => {
  if (order.currency !== 'PLN' && !crossBorder) return ksefCheckFailure(validation('KSeF invoices require an order ledger amount in PLN'));
  if (billing !== null && !(billing.nip === null || crossBorder ? orderBillingDataSchema : billingDataSchema).safeParse(billing).success) {
    return ksefCheckFailure(validation('Invoicing requires complete billing details and a Polish billing address'), 'incomplete_billing');
  }
  if (settings === null) {
    return ksefCheckFailure(validation('Select a VAT rate or the VAT-exempt option in Settings before issuing invoices.'));
  }
  const vatResolution = resolveOrderVat(order, settings);
  if (!vatResolution.ok) {
    return ksefCheckFailure(vatResolution.reason === 'exempt_basis_missing'
      ? appError('invoice_exemption_basis_missing', 'VAT exemption is selected but the legal basis is missing.')
      : validation('Select a VAT rate or the VAT-exempt option in Settings before issuing invoices.'));
  }
  if (settings.invoiceSellerName == null || settings.invoiceSellerAddress == null) {
    return ksefCheckFailure(validation('Set the invoice seller name and address before issuing through KSeF'));
  }
  if (!credentials.ok) return ksefCheckFailure(credentials.error);
  return ok({
    seller: { nip: credentials.value.contextNip, name: settings.invoiceSellerName, addressLine: settings.invoiceSellerAddress },
    vat: vatResolution.treatment,
    manual: settings.ksefSubmissionMode === 'manual',
  });
};

interface CrossBorderContext {
  vatSettings: Pick<DecideOrderVatInput, 'settings' | 'workspaceVat' | 'sellerVatExempt'>;
  deps: InvoiceCrossBorderDeps;
}

const requesterNipFor = (tenantId: string, order: OrderListItem, effective: EffectiveInvoicing, secretCrypto: SecretCrypto): string | null => {
  const credentials = resolveKsefCredentialsFromSnapshot(tenantId, order.mode === 'test' ? 'test' : 'live', effective, secretCrypto);
  return credentials.ok ? credentials.value.contextNip : null;
};

interface ViesLookup {
  billingCountry: string;
  euVatId: string;
  companyName: string | null;
}

interface CrossBorderContextResult {
  context: CrossBorderContext | null;
  bypassedConfirmedBusiness: boolean;
  recheckExposure: boolean;
  destinationChoiceSettings: CrossBorderVatSettings | null;
  viesLookup: ViesLookup | null;
}

const readCrossBorderContext = async (
  tenantId: string,
  order: OrderListItem,
  crossBorder: InvoiceCrossBorderDeps | null,
  requesterNip: string | null,
): Promise<CrossBorderContextResult> => readVatDecisionContext(tenantId, order, crossBorder, requesterNip);

const crossBorderContext = async (
  tenantId: string,
  order: OrderListItem,
  crossBorder: InvoiceCrossBorderDeps | null,
  requesterNip: string | null,
): Promise<CrossBorderContext | null> => (await readCrossBorderContext(tenantId, order, crossBorder, requesterNip)).context;

const readVatDecisionContext = async (
  tenantId: string,
  order: OrderListItem,
  crossBorder: InvoiceCrossBorderDeps | null,
  requesterNip: string | null,
): Promise<CrossBorderContextResult> => {
  if (crossBorder === null) return { context: null, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup: null };
  const stored = await crossBorder.decisions.findByOrder(tenantId, order.id);
  if (stored === null && !needsVatDecision(order)) {
    return { context: null, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup: null };
  }
  const workspace = await crossBorder.settings.findSettings(tenantId);
  const settings = crossBorderSettingsOf(workspace);
  const workspaceVat = workspace === null ? null : resolveInvoiceVat(workspace);
  const context = {
    vatSettings: {
      settings,
      workspaceVat: workspaceVat?.ok === true ? workspaceVat.treatment : null,
      sellerVatExempt: workspace?.invoiceVatMode === 'exempt',
    },
    deps: crossBorder,
  };
  if (settings.enabled || stored !== null) {
    return { context, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup: null };
  }
  if (settings.destinationTaxationChosen && destinationChoiceCovers(order, settings, await crossBorder.decisions.firstDestinationChoiceSaleDate(tenantId))) {
    return { context, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup: null };
  }
  const destinationChoiceSettings = settings.destinationTaxationChosen ? settings : null;
  const taxPointDate = warsawCalendarDate(order.paidAt ?? order.createdAt);
  if (taxPointDate < OSS_REGISTRATION_IMPLIES_CHOICE_FROM || !potentialThresholdConsumerSale(order, settings)) {
    return { context: null, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings, viesLookup: null };
  }
  if (!await crossBorder.decisions.hasOssRegistrationExposure(tenantId, order.mode ?? 'live')) {
    return { context: null, bypassedConfirmedBusiness: false, recheckExposure: true, destinationChoiceSettings, viesLookup: null };
  }
  const billing = effectiveInvoiceBilling(order);
  const billingCountry = billing?.country.trim().toUpperCase() ?? null;
  const euVatId = order.billingCorrection == null ? order.billing?.euVatId : undefined;
  if (billing === null || euVatId === undefined || billingCountry === null || countryForVatPrefix(euVatId.slice(0, 2)) !== billingCountry) {
    return { context, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup: null };
  }
  const companyName = billing.companyName.trim() || null;
  const viesLookup = { billingCountry, euVatId, companyName };
  const consultation = await crossBorder.vies.checkVatNumber({ prefix: euVatId.slice(0, 2), number: euVatId.slice(2), requesterNip });
  if (viesConfirmsBusinessBuyer(consultation, companyName)) {
    return { context: null, bypassedConfirmedBusiness: true, recheckExposure: false, destinationChoiceSettings, viesLookup };
  }
  return { context, bypassedConfirmedBusiness: false, recheckExposure: false, destinationChoiceSettings: null, viesLookup };
};

const vatDecisionChanged = (message: string) => appError('conflict', message, { reason: 'vat_decision_changed' });

const viesLookupMatchesBilling = (lookup: ViesLookup, billing: BillingData | null, euVatId: string | undefined): boolean =>
  lookup.billingCountry === (billing?.country.trim().toUpperCase() ?? null)
  && lookup.euVatId === (euVatId ?? null)
  && lookup.companyName === (billing?.companyName.trim() || null);

const crossBorderInvoice = (
  order: OrderListItem,
  billing: BillingData | null,
  decision: OrderVatDecision | null,
  vat: InvoiceVatTreatment,
): Result<CrossBorderInvoice, AppError> => {
  if (decision === null) return err(vatDecisionChanged('The VAT decision for this order is missing; retry.'));
  const gated = storedDecisionGate(decision, order);
  if (!gated.ok) return gated;
  if ((billing?.country.trim().toUpperCase() || null) !== decision.buyerCountry) {
    return err(vatDecisionChanged('The billing country differs from the one the VAT decision was taken for'));
  }
  const currency = invoiceCurrencySchema.safeParse(order.currency);
  if (!currency.success) return err(validation(`Invoices in ${order.currency} are not supported`));
  return ok({ decision, exchangeRate: decision.exchangeRate, currency: currency.data, positions: crossBorderPositions(order, decision, vat) });
};

const prepareKsefInvoice = (
  tenantId: string,
  order: OrderListItem,
  deps: Pick<InvoiceDeps, 'ksef' | 'secretCrypto'>,
  effective: EffectiveInvoicing,
): KsefInvoiceConfiguration => ({
  source: effective.source,
  settings: effective.settings,
  credentials: deps.ksef === undefined
    ? err(integrationNotConfigured('KSeF submission is unavailable in this deployment'))
    : resolveKsefCredentialsFromSnapshot(tenantId, order.mode === 'test' ? 'test' : 'live', effective, deps.secretCrypto),
});

const issueKsef = async (
  tenantId: string,
  order: OrderListItem,
  billing: BillingData | null,
  deps: InvoiceDeps,
  configuration: KsefInvoiceConfiguration,
  crossBorderResult: CrossBorderContextResult,
  lockedEuVatId: string | undefined,
  actorId?: string,
): Promise<Result<Invoice, AppError>> => {
  if (deps.ksef === undefined || deps.invoices.createFrozenKsef === undefined) {
    return err(integrationNotConfigured('KSeF submission is unavailable in this deployment'));
  }
  const createFrozenKsef = deps.invoices.createFrozenKsef;
  const existing = await deps.invoices.findCurrentByOrder(tenantId, order.id);
  if (existing !== null && existing.provider !== 'ksef') return ok(existing);
  if (existing !== null && (existing.ksef?.state !== 'held' || actorId === undefined)) return ok(existing);
  const crossBorderOrder = crossBorderResult.context === null
    ? null
    : { ...crossBorderResult.context, deps: deps.crossBorder ?? crossBorderResult.context.deps };
  if (crossBorderResult.viesLookup !== null && !viesLookupMatchesBilling(crossBorderResult.viesLookup, billing, lockedEuVatId)) {
    return err(vatDecisionChanged('Billing details changed during invoice creation; retry.'));
  }
  const checked = checkKsefInvoice(order, billing, configuration, crossBorderOrder !== null);
  if (!checked.ok) {
    if (checked.reason === 'incomplete_billing') {
      await deps.invoices.appendEvent(tenantId, eventFor(deps, tenantId, order.id, existing?.id ?? null, 'failed', checked.error.code, { message: checked.error.message }));
    }
    return err(checked.error);
  }
  const { seller, vat, manual } = checked.value;
  const credentialMode = order.mode === 'test' ? 'test' : 'live';
  const environment = order.mode === 'test' ? 'test' : deps.ksef.environment;
  const createdAt = deps.clock.nowIso();
  if (actorId === undefined && manual) {
    const invoice: Invoice = {
      id: deps.ids.nextId(), tenantId, orderId: order.id, provider: 'ksef', status: 'requested',
      providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: null, issuedAt: null, createdAt,
      ksef: {
        environment, credentialMode, schemaSystemCode: 'FA (3)', schemaVersion: '1-0E',
        contextNip: seller.nip, sellerName: seller.name,
        sellerAddress: seller.addressLine, invoiceType: 'VAT', state: 'held',
        p2: null, issueDate: null, xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null,
        authConfigVersion: 1, sessionReference: null, invoiceReference: null, ksefNumber: null,
        lastStatusCode: null, lastStatusDescription: null, lastStatusDetails: [], lastStatusExtensions: {},
        lastPolledAt: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null,
        upoArtifactKey: null, upoSha256: null, upoRetrievedAt: null, originalSessionReference: null,
        originalKsefNumber: null, lastTransportError: null, retryAt: null, attempt: 0,
        correlationChecks: 0, version: 0,
      },
    };
    const stored = await deps.invoices.create(tenantId, invoice, eventFor(deps, tenantId, order.id, invoice.id, 'requested'));
    if (stored) return ok(invoice);
    const winner = await deps.invoices.findCurrentByOrder(tenantId, order.id);
    return winner === null ? err(validation('KSeF invoice request could not be claimed')) : ok(winner);
  }
  const issueDate = warsawCalendarDate(createdAt);
  const crossBorder = crossBorderOrder === null
    ? ok(null)
    : crossBorderInvoice(order, billing, await crossBorderOrder.deps.decisions.findByOrder(tenantId, order.id), vat);
  if (!crossBorder.ok) {
    await deps.invoices.appendEvent(tenantId, eventFor(deps, tenantId, order.id, existing?.id ?? null, 'failed', crossBorder.error.code, { message: crossBorder.error.message }));
    return crossBorder;
  }
  const allocation = await deps.ksef.numbers.allocate(tenantId, {
    orderId: order.id,
    environment,
    invoiceType: 'VAT',
    year: Number(issueDate.slice(0, 4)),
    allocatedAt: createdAt,
    source: configuration.source,
  });
  if (!allocation.ok) return allocation;
  const allocated = allocation.value;
  const invoiceId = existing?.id ?? deps.ids.nextId();
  const xml = renderFa3Invoice(assembleFa3Invoice(order, billing, seller, vat, allocated.p2, createdAt, crossBorder.value));
  const structural = validateFa3Structure(xml);
  if (!structural.ok) return err(validation('Generated FA(3) failed local validation', structural.errors));
  const xsd = await deps.ksef.validator.validate(xml);
  if (!xsd.ok) return xsd;
  const xmlSha256 = deps.ksef.hash.sha256(xml);
  const xmlArtifactKey = `invoice/${invoiceId}/fa3.xml`;
  const invoice: Invoice = {
    id: invoiceId,
    tenantId,
    orderId: order.id,
    status: 'queued',
    provider: 'ksef',
    providerInvoiceId: null,
    invoiceNumber: allocated.p2,
    pdfUrl: null,
    error: null,
    issuedAt: null,
    createdAt: existing?.createdAt ?? createdAt,
    ksef: {
      environment,
      credentialMode,
      schemaSystemCode: 'FA (3)',
      schemaVersion: '1-0E',
      contextNip: seller.nip,
      sellerName: seller.name,
      sellerAddress: seller.addressLine,
      p2: allocated.p2,
      invoiceType: 'VAT',
      issueDate,
      xmlArtifactKey,
      xmlByteSize: new TextEncoder().encode(xml).byteLength,
      xmlSha256,
      state: 'queued',
      authConfigVersion: 1,
      sessionReference: null,
      invoiceReference: null,
      ksefNumber: null,
      lastStatusCode: null,
      lastStatusDescription: null,
      lastStatusDetails: [],
      lastStatusExtensions: {},
      lastPolledAt: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
      upoArtifactKey: null,
      upoSha256: null,
      upoRetrievedAt: null,
      originalSessionReference: null,
      originalKsefNumber: null,
      lastTransportError: null,
      retryAt: null,
      attempt: 0,
      correlationChecks: 0,
      version: 0,
    },
  };
  const frozen = eventFor(deps, tenantId, order.id, invoice.id, 'frozen', null, {
    ...(actorId === undefined ? {} : { actorId }),
    p2: allocated.p2,
    xmlSha256,
    vat,
    positions: crossBorder.value?.positions ?? invoicePositions(order, vat),
    ...(crossBorder.value === null ? {} : {
      crossBorder: { decision: crossBorder.value.decision, exchangeRate: crossBorder.value.exchangeRate, currency: crossBorder.value.currency },
    }),
  });
  const freeze = async () => {
    if (deps.crossBorder !== null) {
      const stored = await deps.crossBorder.decisions.findByOrder(tenantId, order.id);
      const workspace = await deps.crossBorder.settings.findSettings(tenantId);
      const settings = crossBorderSettingsOf(workspace);
      const firstChoiceSaleDate = settings.destinationTaxationChosen
        ? await deps.crossBorder.decisions.firstDestinationChoiceSaleDate(tenantId)
        : null;
      const choiceCovers = destinationChoiceCovers(order, settings, firstChoiceSaleDate);
      const thresholdCandidate = warsawCalendarDate(order.paidAt ?? order.createdAt) >= OSS_REGISTRATION_IMPLIES_CHOICE_FROM
        && potentialThresholdConsumerSale(order, settings);
      const exposure = thresholdCandidate
        && await deps.crossBorder.decisions.hasOssRegistrationExposure(tenantId, order.mode ?? 'live');
      const currentContext = stored !== null || (needsVatDecision(order)
        && (settings.enabled || choiceCovers || (exposure && !crossBorderResult.bypassedConfirmedBusiness)));
      if ((crossBorderResult.context !== null) !== currentContext) {
        return err(vatDecisionChanged('A cross-border VAT decision changed during invoice creation; retry.'));
      }
      if (crossBorderResult.context === null && stored !== null) {
        return err(vatDecisionChanged('A cross-border VAT decision was stored during invoice creation; retry.'));
      }
    }
    return createFrozenKsef(
      tenantId,
      invoice,
      frozen,
      {
        key: xmlArtifactKey,
        tenantId,
        invoiceId,
        kind: 'fa3',
        content: xml,
        sha256: xmlSha256,
        byteSize: invoice.ksef?.xmlByteSize ?? 0,
        createdAt,
      },
      {
        id: deps.ids.nextId(),
        tenantId,
        invoiceId,
        status: 'queued',
        attempts: 0,
        nextAttemptAt: createdAt,
        lockedAt: null,
        lastError: null,
        createdAt,
      },
    );
  };
  const stored = deps.crossBorder === null
    ? await freeze()
    : await deps.crossBorder.decisions.withOssThresholdLock(tenantId, order.mode ?? 'live', freeze);
  if (typeof stored !== 'boolean') return stored;
  if (stored) return ok(invoice);
  const winner = await deps.invoices.findCurrentByOrder(tenantId, order.id);
  return winner === null ? err(validation('KSeF invoice request could not be claimed')) : ok(winner);
};

const crossBorderDecisionInput = (
  tenantId: string,
  order: OrderListItem,
  context: CrossBorderContext,
  deps: Pick<InvoiceDeps, 'secretCrypto'>,
  effective: EffectiveInvoicing,
) => {
  const credentials = resolveKsefCredentialsFromSnapshot(tenantId, order.mode === 'test' ? 'test' : 'live', effective, deps.secretCrypto);
  return {
    tenantId,
    order,
    ...context.vatSettings,
    requesterNip: credentials.ok ? credentials.value.contextNip : null,
  };
};

export const recordCrossBorderDecision = async (
  tenantId: string,
  order: OrderListItem,
  deps: Pick<InvoiceDeps, 'crossBorder' | 'configSources' | 'secretCrypto' | 'clock'>,
  prefetched?: EffectiveInvoicing,
): Promise<Result<OrderVatDecision | null, AppError>> => {
  const effective = prefetched ?? await readEffectiveInvoicing(deps, tenantId);
  const context = await crossBorderContext(tenantId, order, deps.crossBorder, requesterNipFor(tenantId, order, effective, deps.secretCrypto));
  if (context === null) return ok(null);
  const input = crossBorderDecisionInput(tenantId, order, context, deps, effective);
  return decideStoredOrderVat(input, { ...context.deps, clock: deps.clock });
};

const decidedForIssue = async (
  tenantId: string,
  order: OrderListItem,
  deps: InvoiceDeps,
  effective: EffectiveInvoicing,
): Promise<Result<OrderVatDecision | null, AppError>> => {
  const decided = await recordCrossBorderDecision(tenantId, order, deps, effective);
  const gated = !decided.ok || decided.value === null ? decided : storedDecisionGate(decided.value, order);
  if (!gated.ok) {
    await deps.invoices.appendEvent(tenantId, eventFor(deps, tenantId, order.id, null, 'failed', gated.error.code, { message: gated.error.message }));
  }
  return gated;
};

const issue = async (
  tenantId: string,
  order: OrderListItem,
  deps: InvoiceDeps,
  prefetched?: EffectiveInvoicing,
): Promise<Result<Invoice, AppError>> => {
  const effective = prefetched ?? await readEffectiveInvoicing(deps, tenantId);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  const provider = effective.settings?.invoicingProvider ?? null;
  if (provider === null) {
    return err(missingInvoiceProvider());
  }
  if (order.mode === 'test' && provider !== 'ksef') return err(validation('Test orders cannot be invoiced'));
  const existing = await deps.invoices.findCurrentByOrder(tenantId, order.id);
  if (existing !== null && existing.status !== 'failed') return ok(existing);
  if (provider !== 'ksef') {
    if (isCrossBorderOrder(order)
      && await crossBorderContext(tenantId, order, deps.crossBorder, requesterNipFor(tenantId, order, effective, deps.secretCrypto)) !== null) {
      return err(validation('Cross-border and foreign-currency invoices are issued only through Direct KSeF'));
    }
    const decided = await decidedForIssue(tenantId, order, deps, effective);
    if (!decided.ok) return decided;
    return issueIfirma(tenantId, order, deps, effective);
  }
  const configuration = prepareKsefInvoice(tenantId, order, deps, effective);
  const decided = await decidedForIssue(tenantId, order, deps, effective);
  if (!decided.ok) return decided;
  const requesterNip = requesterNipFor(tenantId, order, effective, deps.secretCrypto);
  const crossBorderResult = await readCrossBorderContext(tenantId, order, deps.crossBorder, requesterNip);
  if (deps.invoices.withInvoiceOrderLock !== undefined && deps.ksef !== undefined) {
    const ksef = deps.ksef;
    return deps.invoices.withInvoiceOrderLock(tenantId, order.id, async (locked) => {
      if (locked.order === null) return err(notFound('Order was not found'));
      return issueKsef(tenantId, order, effectiveInvoiceBilling(locked.order), {
        ...deps, invoices: locked.invoices, ksef: { ...ksef, numbers: locked.numbers },
        crossBorder: deps.crossBorder === null || locked.crossBorder === undefined ? deps.crossBorder : { ...deps.crossBorder, ...locked.crossBorder },
      }, configuration, crossBorderResult,
      locked.order.billingCorrection == null ? locked.order.billing?.euVatId : undefined);
    });
  }
  return issueKsef(tenantId, order, effectiveInvoiceBilling(order), deps, configuration, crossBorderResult,
    order.billingCorrection == null ? order.billing?.euVatId : undefined);
};

export const downloadInvoice = async (
  ctx: Ctx,
  invoiceId: string,
  deps: InvoiceDeps,
): Promise<Result<{ content: Uint8Array; contentType: 'application/pdf'; filename: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:read');
  if (!tenant.ok) return tenant;
  const invoice = await deps.invoices.findById(tenant.value, invoiceId);
  if (invoice === null) return err(notFound('Invoice was not found'));
  const effective = await readEffectiveInvoicing(deps, tenant.value);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  if (invoice.provider === 'ksef') {
    if (invoice.ksef === null || invoice.ksef === undefined || invoice.ksef.state === 'held' || deps.ksef?.pdf === undefined) {
      return err(validation('The KSeF invoice visualization is unavailable'));
    }
    const artifact = await deps.ksef.artifacts.findByKey(
      tenant.value,
      invoice.ksef.xmlArtifactKey,
    );
    if (artifact === null || deps.ksef.hash.sha256(artifact.content) !== invoice.ksef.xmlSha256) {
      return err(validation('The frozen KSeF invoice artifact failed its integrity check'));
    }
    const filenameBase = invoice.ksef.p2.replace(/[^a-zA-Z0-9._-]+/g, '_');
    return ok({
      content: deps.ksef.pdf.render({ invoice, xml: artifact.content }),
      contentType: 'application/pdf',
      filename: `${filenameBase}.pdf`,
    });
  }
  if (invoice.providerInvoiceId === null) return err(validation('The provider has not created this invoice yet'));
  const config = resolveIfirmaConfigFromSnapshot(effective, deps.secretCrypto);
  if (!config.ok) return config;
  const downloaded = await deps.invoicing.downloadInvoice({
    providerInvoiceId: invoice.providerInvoiceId,
    config: config.value,
  });
  if (!downloaded.ok) return downloaded;
  const filenameBase = (invoice.invoiceNumber ?? `invoice-${invoice.id}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
  return ok({ ...downloaded.value, filename: `${filenameBase}.pdf` });
};

export const downloadMemberInvoice = async (
  ctx: Ctx,
  invoiceId: string,
  deps: InvoiceDeps,
): Promise<Result<{ content: Uint8Array; contentType: 'application/pdf'; filename: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:member-read');
  if (!tenant.ok) return tenant;
  if (ctx.identity.memberId === null) return err(forbidden('Only the invoice buyer can download it'));
  if (deps.invoices.findByIdForMember === undefined) {
    return err(integrationNotConfigured('Member invoice downloads are unavailable'));
  }
  const invoice = await deps.invoices.findByIdForMember(
    tenant.value,
    ctx.identity.memberId,
    invoiceId,
  );
  if (invoice === null) return err(notFound('Invoice was not found'));
  const effective = await readEffectiveInvoicing(deps, tenant.value);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  if (invoice.status !== 'issued' && invoice.status !== 'delivered') {
    return err(validation('The invoice has not been issued yet'));
  }
  if (invoice.provider !== 'ksef' || invoice.ksef === null || invoice.ksef === undefined || invoice.ksef.state === 'held'
    || deps.ksef?.pdf === undefined) {
    return err(validation('The member invoice visualization is unavailable'));
  }
  const artifact = await deps.ksef.artifacts.findByKey(
    tenant.value,
    invoice.ksef.xmlArtifactKey,
  );
  if (artifact === null || deps.ksef.hash.sha256(artifact.content) !== invoice.ksef.xmlSha256) {
    return err(validation('The frozen KSeF invoice artifact failed its integrity check'));
  }
  return ok({
    content: deps.ksef.pdf.render({ invoice, xml: artifact.content }),
    contentType: 'application/pdf',
    filename: `${invoice.ksef.p2.replace(/[^a-zA-Z0-9._-]+/g, '_')}.pdf`,
  });
};

export const downloadInvoiceUpo = async (
  ctx: Ctx,
  invoiceId: string,
  deps: Pick<InvoiceDeps, 'invoices' | 'ksef'>,
): Promise<Result<{ content: Uint8Array; contentType: 'application/xml'; filename: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:read');
  if (!tenant.ok) return tenant;
  const invoice = await deps.invoices.findById(tenant.value, invoiceId);
  if (invoice?.ksef?.state === 'held' || invoice?.ksef?.upoArtifactKey == null || invoice.ksef.upoSha256 === null
    || deps.ksef === undefined) {
    return err(notFound('KSeF UPO was not found'));
  }
  const artifact = await deps.ksef.artifacts.findByKey(
    tenant.value,
    invoice.ksef.upoArtifactKey,
  );
  if (artifact === null || artifact.sha256 !== invoice.ksef.upoSha256
    || deps.ksef.hash.sha256(artifact.content) !== invoice.ksef.upoSha256) {
    return err(validation('The stored KSeF UPO failed its integrity check'));
  }
  return ok({
    content: new TextEncoder().encode(artifact.content),
    contentType: 'application/xml',
    filename: `${invoice.ksef.p2.replace(/[^a-zA-Z0-9._-]+/g, '_')}-UPO.xml`,
  });
};

const cancelledOutOfStockRefusal = (): AppError => appError(
  'conflict',
  'This order was cancelled because its goods sold out before the payment arrived and is being refunded, so it gets no invoice',
  { invoiceRefusal: 'order_cancelled_out_of_stock' },
);

type KsefPreviewDeps = Pick<InvoiceDeps, 'orderDetails' | 'secretCrypto' | 'configSources' | 'clock' | 'crossBorder'> & {
  invoices: Pick<InvoiceRepository, 'listInvoiceRecordsByOrder'>;
  ksef?: { credentials?: KsefCredentialResolver; validator?: Fa3Validator; pdf?: KsefInvoicePdf };
};

const buildKsefPreview = async (tenantId: string, orderId: string, deps: KsefPreviewDeps) => {
  const order = await deps.orderDetails.findById(tenantId, orderId);
  if (order === null) return err(notFound('Order was not found'));
  if (order.cancelReason != null) return err(cancelledOutOfStockRefusal());
  if (order.status !== 'paid') return err(validation('Only paid orders can be issued'));
  const effective = await readEffectiveInvoicing(deps, tenantId);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  const { settings } = effective;
  if (settings?.invoicingProvider == null) return err(missingInvoiceProvider());
  if (settings.invoicingProvider !== 'ksef') {
    return err(order.mode === 'test'
      ? validation('Test orders cannot be invoiced')
      : integrationNotConfigured('Choose Direct KSeF before previewing invoices'));
  }
  const decisionContext = await crossBorderContext(tenantId, order, deps.crossBorder, requesterNipFor(tenantId, order, effective, deps.secretCrypto));
  const decision = decisionContext === null
    ? ok(null)
    : await previewOrderVat(crossBorderDecisionInput(tenantId, order, decisionContext, deps, effective), { ...decisionContext.deps, clock: deps.clock });
  if (!decision.ok) return decision;
  const gated = decision.value === null ? ok(null) : storedDecisionGate(decision.value, order);
  if (!gated.ok) return gated;
  if (deps.ksef === undefined || deps.invoices.listInvoiceRecordsByOrder === undefined) return err(ksefPreviewUnavailable());
  const records = await deps.invoices.listInvoiceRecordsByOrder(tenantId, orderId);
  if (records.length > 1 || !invoiceAllowsKsefPreview(records[0])) {
    return err(appError('conflict', 'This order already has an invoice that cannot be previewed'));
  }
  const billing = effectiveInvoiceBilling(order);
  const credentials = resolveKsefCredentialsFromSnapshot(tenantId, order.mode === 'test' ? 'test' : 'live', effective, deps.secretCrypto);
  const crossBorderDocument = decisionContext !== null && isCrossBorderOrder(order);
  const checked = checkKsefInvoice(order, billing, { settings, credentials }, crossBorderDocument);
  if (!checked.ok) return err(checked.error);
  const issueInstant = deps.clock.nowIso();
  const issueDate = warsawCalendarDate(issueInstant);
  const { seller, vat } = checked.value;
  const crossBorder = gated.value === null || !crossBorderDocument ? ok(null) : crossBorderInvoice(order, billing, gated.value, vat);
  if (!crossBorder.ok) return crossBorder;
  const placeholder = `PREVIEW/${issueDate.slice(0, 4)}/000000`;
  const assembled = assembleFa3Invoice(order, billing, seller, vat, placeholder, issueInstant, crossBorder.value);
  return ok({ input: assembled, xml: renderFa3Invoice(assembled) });
};

const previewXsdDiagnosticLines = (diagnostics: string) => diagnostics.split(/\r?\n/u)
  .map((line) => line.trim())
  .filter(Boolean)
  .slice(0, 20)
  .map((line) => line.slice(0, 300));

const previewXsdResult = async (xml: string, validator: Fa3Validator | undefined) => {
  const xsd = await validator?.validate(xml);
  if (xsd === undefined || (!xsd.ok && xsd.error.code !== 'validation')) {
    return { xsdValid: null, xsdErrors: ['FA(3) XSD validator is unavailable'] };
  }
  if (xsd.ok) return { xsdValid: true, xsdErrors: [] };
  const details = xsd.error.details;
  const xsdErrors = typeof details === 'string' ? previewXsdDiagnosticLines(details) : [];
  return { xsdValid: false, xsdErrors: xsdErrors.length === 0 ? previewXsdDiagnosticLines(xsd.error.message) : xsdErrors };
};

export const previewKsefInvoice = async (ctx: Ctx, orderId: string, deps: KsefPreviewDeps) => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  const preview = await buildKsefPreview(tenant.value, orderId, deps);
  if (!preview.ok) return preview;
  const { input, xml } = preview.value;
  return ok({
    summary: summarizeFa3Invoice(input),
    xml,
    structural: validateFa3Structure(xml),
    ...await previewXsdResult(xml, deps.ksef?.validator),
  });
};

export const downloadKsefInvoicePreview = async (ctx: Ctx, orderId: string, deps: KsefPreviewDeps) => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  const preview = await buildKsefPreview(tenant.value, orderId, deps);
  if (!preview.ok) return preview;
  if (deps.ksef?.pdf === undefined) return err(validation('The KSeF invoice visualization is unavailable'));
  return ok({
    content: deps.ksef.pdf.render({ xml: preview.value.xml, preview: true }),
    filename: `preview-${preview.value.input.invoiceNumber.slice('PREVIEW/'.length).replaceAll('/', '-')}.pdf`,
  });
};

export const requestInvoice = async (
  ctx: Ctx,
  orderId: string,
  deps: InvoiceDeps,
): Promise<Result<Invoice, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  const order = await deps.orderDetails.findById(tenant.value, orderId);
  if (order === null) return err(notFound('Order was not found'));
  if (order.cancelReason != null) return err(cancelledOutOfStockRefusal());
  return issue(tenant.value, order, deps);
};

export const checkInvoiceBillingCorrectionOrder = <T extends Pick<OrderListItem, 'status' | 'billing'>>(order: T | null) => {
  if (order === null) return err(notFound('Order was not found'));
  if (order.status !== 'paid' || order.billing?.nip == null) {
    return err(validation('Billing corrections require a paid business order with a NIP'));
  }
  return ok({ order, nip: order.billing.nip });
};

export const checkInvoiceBillingCorrectionRecords = (records: readonly Invoice[]): Result<void, AppError> =>
  records.length > 1 || !invoiceAllowsBillingCorrection(records[0])
    ? err(appError('conflict', 'Billing details cannot be changed after an invoice has been created'))
    : ok(undefined);

const editableBillingFields = ['companyName', 'address', 'postalCode', 'city', 'country'] as const;

const billingAuditState = (billing: BillingData | null, source: 'checkout' | 'staff') => ({
  source,
  populatedFields: editableBillingFields.filter((field) => Boolean(billing?.[field])),
});

export const correctInvoiceBilling = async (
  ctx: Ctx,
  orderId: string,
  input: BillingData,
  deps: Pick<InvoiceDeps, 'invoices' | 'ids' | 'clock' | 'crossBorder'>,
): Promise<Result<null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  if (deps.invoices.withInvoiceOrderLock === undefined) return err(integrationNotConfigured('Billing corrections are unavailable'));
  const parsed = billingCorrectionSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid billing details', parsed.error.flatten()));
  const billing = parsed.data;
  return deps.invoices.withInvoiceOrderLock(tenant.value, orderId, async (locked) => {
    const eligible = checkInvoiceBillingCorrectionOrder(locked.order);
    if (!eligible.ok) return eligible;
    const { order, nip } = eligible.value;
    if (billing.nip !== nip) return err(validation('The NIP must match the one recorded at payment'));
    const records = await locked.listInvoiceRecords(tenant.value);
    const allowed = checkInvoiceBillingCorrectionRecords(records);
    if (!allowed.ok) return allowed;
    const decision = deps.crossBorder === null ? null : await deps.crossBorder.decisions.findByOrder(tenant.value, orderId);
    const unfinishedReservation = decision?.status === 'pending' && decision.pendingReason === null && decision.thresholdNetPlnCents === 0;
    if (decision !== null && !unfinishedReservation) {
      return err(appError('conflict', 'Billing details cannot be changed after the VAT decision for this order was taken'));
    }
    const invoice = records[0];
    const before = effectiveInvoiceBilling(order);
    await locked.writeBillingCorrection(tenant.value, billing);
    await locked.invoices.appendEvent(tenant.value, eventFor(deps, tenant.value, orderId, invoice?.id ?? null, 'billing_corrected', null, {
      actorId: ctx.identity.userId,
      before: billingAuditState(before, order.billingCorrection == null ? 'checkout' : 'staff'),
      after: billingAuditState(billing, 'staff'),
      changedFields: editableBillingFields.filter((field) => before?.[field] !== billing[field]),
    }));
    return ok(null);
  });
};

export const sendInvoice = async (
  ctx: Ctx,
  orderId: string,
  deps: InvoiceDeps,
): Promise<Result<Invoice, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  const order = await deps.orderDetails.findById(tenant.value, orderId);
  if (order === null) return err(notFound('Order was not found'));
  if (order.cancelReason != null) return err(cancelledOutOfStockRefusal());
  if (deps.invoices.withInvoiceOrderLock === undefined || deps.ksef === undefined) {
    return err(integrationNotConfigured('KSeF submission is unavailable in this deployment'));
  }
  const ksef = deps.ksef;
  const effective = await readEffectiveInvoicing(deps, tenant.value);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  const configuration = prepareKsefInvoice(tenant.value, order, deps, effective);
  const decided = await decidedForIssue(tenant.value, order, deps, effective);
  if (!decided.ok) return decided;
  const requesterNip = requesterNipFor(tenant.value, order, effective, deps.secretCrypto);
  const crossBorderResult = await readCrossBorderContext(tenant.value, order, deps.crossBorder, requesterNip);
  return deps.invoices.withInvoiceOrderLock(tenant.value, orderId, async (locked) => {
    if (locked.order === null) return err(notFound('Order was not found'));
    const invoice = await locked.invoices.findCurrentByOrder(tenant.value, orderId);
    if (invoice === null || invoice.provider !== 'ksef') return err(validation('Request a KSeF invoice before sending it'));
    if (invoice.ksef?.state !== 'held') return ok(invoice);
    return issueKsef(tenant.value, order, effectiveInvoiceBilling(locked.order), {
      ...deps, invoices: locked.invoices, ksef: { ...ksef, numbers: locked.numbers },
      crossBorder: deps.crossBorder === null || locked.crossBorder === undefined ? deps.crossBorder : { ...deps.crossBorder, ...locked.crossBorder },
    }, configuration, crossBorderResult,
      locked.order.billingCorrection == null ? locked.order.billing?.euVatId : undefined, ctx.identity.userId);
  });
};

type AutoInvoiceOutcome = { status: 'done' } | { status: 'retry'; reason: string };

const retryableAutoInvoiceError = (error: AppError): boolean => {
  if (error.code === 'exchange_rate_unavailable') return true;
  if (error.code !== 'conflict' || typeof error.details !== 'object' || error.details === null) return false;
  const reason = Reflect.get(error.details, 'reason');
  return reason === 'configuration_changed' || reason === 'vat_decision_changed' || reason === 'order_changed';
};

export const issueAutoInvoiceOnPayment = async (
  tenantId: string,
  order: OrderListItem,
  deps: InvoiceDeps,
): Promise<AutoInvoiceOutcome> => {
  const effective = await readEffectiveInvoicing(deps, tenantId);
  const { settings } = effective;
  const skip = async (reason: string) => {
    const skipped = eventFor(deps, tenantId, order.id, null, 'skipped', null, { reason });
    await deps.invoices.appendEvent(tenantId, skipped);
  };
  const existing = await deps.invoices.findCurrentByOrder(tenantId, order.id);
  if (existing !== null && existing.status !== 'failed') return { status: 'done' };
  const decided = await recordCrossBorderDecision(tenantId, order, deps, effective);
  if (!decided.ok) {
    await deps.invoices.appendEvent(tenantId, eventFor(deps, tenantId, order.id, null, 'failed', decided.error.code, { message: decided.error.message }));
    return retryableAutoInvoiceError(decided.error) ? { status: 'retry', reason: decided.error.message } : { status: 'done' };
  }
  if (settings?.autoIssueInvoices !== true) return { status: 'done' };
  if (effective.organizationSuspended) {
    await skip('organization_suspended');
    return { status: 'done' };
  }
  if (decided.value !== null && decided.value.status === 'manual') {
    await skip('cross_border_manual_handling');
    return { status: 'done' };
  }
  const business = effectiveInvoiceBilling(order)?.nip != null || (decided.value !== null && viesBuyerVatId(decided.value) !== null);
  if ((settings.autoIssueInvoiceScope ?? 'b2b_only') === 'b2b_only' && !business) {
    await skip('b2b_only');
    return { status: 'done' };
  }
  if (settings.invoicingProvider == null) {
    await skip('provider_unset');
    return { status: 'done' };
  }
  const detail = await deps.orderDetails.findById(tenantId, order.id);
  if (detail === null) return { status: 'done' };
  const issued = await issue(tenantId, detail, deps, effective);
  if (!issued.ok && retryableAutoInvoiceError(issued.error)) return { status: 'retry', reason: issued.error.message };
  return { status: 'done' };
};

export const autoIssueOnPayment = async (
  tenantId: string,
  order: OrderListItem,
  deps: InvoiceDeps,
): Promise<void> => {
  try {
    await issueAutoInvoiceOnPayment(tenantId, order, deps);
  } catch {
    return;
  }
};

export const refreshInvoiceStatus = async (
  ctx: Ctx,
  invoiceId: string,
  deps: InvoiceDeps,
): Promise<Result<Invoice, AppError>> => {
  const tenant = authorizeTenant(ctx, 'invoice:write');
  if (!tenant.ok) return tenant;
  const invoice = await deps.invoices.findById(tenant.value, invoiceId);
  if (invoice === null) return err(notFound('Invoice was not found'));
  const effective = await readEffectiveInvoicing(deps, tenant.value);
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  if (invoice.provider === 'ksef') return ok(invoice);
  if (invoice.providerInvoiceId === null) return ok(invoice);
  const config = resolveIfirmaConfigFromSnapshot(effective, deps.secretCrypto);
  if (!config.ok) return config;
  const status = await deps.invoicing.getInvoiceStatus({
    providerInvoiceId: invoice.providerInvoiceId,
    config: config.value,
  });
  if (!status.ok) return status;
  if (invoiceStatusRank[status.value] < invoiceStatusRank[invoice.status]) return ok(invoice);
  const refreshed: Invoice = {
    ...invoice,
    status: status.value,
    error: status.value === 'failed' ? 'provider_failed' : null,
  };
  const refreshedEvent = eventFor(
    deps,
    tenant.value,
    invoice.orderId,
    invoice.id,
    'refreshed',
    refreshed.error,
    { status: status.value },
  );
  return ok((await deps.invoices.update(tenant.value, refreshed, refreshedEvent)) ?? refreshed);
};

export const testIfirmaConnection = async (
  ctx: Ctx,
  deps: Pick<InvoiceDeps, 'invoicing' | 'secretCrypto' | 'configSources'>,
): Promise<Result<{ ok: true; diagnostic: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'integration:test');
  if (!tenant.ok) return tenant;
  const config = await invoicingConfig(tenant.value, deps);
  if (!config.ok) return config;
  const tested = await deps.invoicing.testConnection({ config: config.value });
  return tested.ok ? ok({ ok: true, diagnostic: tested.value.diagnostic }) : tested;
};

export const testKsefConnection = async (
  ctx: Ctx,
  deps: Pick<InvoiceDeps, 'ksef'>,
  mode: 'live' | 'test' = 'live',
): Promise<Result<{ ok: true; diagnostic: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'integration:test');
  if (!tenant.ok) return tenant;
  if (deps.ksef === undefined) {
    return err(integrationNotConfigured('KSeF is unavailable in this deployment'));
  }
  const credentials = await deps.ksef.credentials.resolve(tenant.value, mode);
  if (!credentials.ok) return credentials;
  const tested = await deps.ksef.client.validateCredentials({
    environment: mode === 'test' ? 'test' : deps.ksef.environment,
    credentials: credentials.value,
  });
  return tested.ok ? ok({ ok: true, diagnostic: tested.value.diagnostic }) : tested;
};
