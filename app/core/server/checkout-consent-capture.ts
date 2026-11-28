import { err, ok, validation, type AppError, type BillingData, type CheckoutConsentCapture, type Result } from '#core/domain/index.js';

type CheckoutInvoiceInput = {
  invoiceRequested?: boolean | undefined;
  billing?: BillingData | null | undefined;
};

type CheckoutConsentInput = CheckoutInvoiceInput & {
  termsAccepted?: boolean | undefined;
  marketingConsentDefinitionIds: string[];
};

type CheckoutConsentContext = Omit<CheckoutConsentCapture, 'termsAccepted' | 'selectedDefinitionIds' | 'billing' | 'invoiceRequested'>;

export const readCheckoutInvoiceRequest = (input: CheckoutInvoiceInput): boolean | null =>
  input.invoiceRequested ?? (input.billing == null ? null : true);

export const resolveCheckoutInvoiceRequest = (input: CheckoutInvoiceInput): Result<boolean | null, AppError> =>
  input.invoiceRequested === false && input.billing != null
    ? err(validation('billing requires invoiceRequested to be true or omitted'))
    : ok(readCheckoutInvoiceRequest(input));

export const buildCheckoutConsentCapture = (
  input: CheckoutConsentInput & { billing?: BillingData | undefined },
  context: CheckoutConsentContext,
): CheckoutConsentCapture => {
  const invoiceRequested = readCheckoutInvoiceRequest(input);
  return {
    ...context,
    termsAccepted: input.termsAccepted === true,
    selectedDefinitionIds: input.marketingConsentDefinitionIds,
    ...(input.billing === undefined ? {} : { billing: input.billing }),
    ...(invoiceRequested === null ? {} : { invoiceRequested }),
  };
};
