import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Link as MuiLink,
  OutlinedInput,
  Paper,
  Stack,
  Switch,
  Typography,
} from '@mui/material';

import { CART_CURRENCY_MISMATCH_MESSAGE, CHECKOUT_MODE_CHANGED_MESSAGE, FREE_ORDER_DELIVERY_UNAVAILABLE, PICKUP_POINT_REJECTION_MESSAGES, PICKUP_POINT_REJECTION_REASONS, pickupPointRejectionReason, lookupNipSchema, type BillingData, type PublicShippingRate, type CouponCheckoutBreakdown } from '#core/domain/index.js';
import { ApiError } from '#core/client/index.js';

import type { BillingLookupOutput } from '#core/contract/index.js';

import { actions } from '../../api.js';
import { BillingLookupButton } from '../../components/ui/BillingLookupButton.js';
import { localizeError, useTranslations } from '../../i18n/index.js';
import { formatPrice } from '../../lib/format.js';
import { CheckoutDisclosureRow } from '../../components/ui/CheckoutStepParts.js';
import { CheckoutConsentLabel, FinePrint } from '../../theme.js';
import type { DeliverySelection } from './index.web.js';
import { clearLookupFill, mergeBillingLookup, type BillingLookupField } from '../../lib/merge-billing-lookup.js';
import { rowAction } from './checkout-keys.js';

type Translations = ReturnType<typeof useTranslations>;
type InvoiceField = { id: string; label: string; value: string; setValue: (value: string) => void; autoComplete?: string };

export const deliverySummary = (delivery: DeliverySelection, amount: string, t: Translations): string => {
  if (delivery.status === 'ready') return amount;
  if (delivery.status !== 'incomplete' || delivery.missing === 'rate') return t.checkout.cartDeliveryNotChosen;
  return t.checkout.deliveryDetailsPending;
};

export const completeEmail = (email: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const COUPON_EMAIL_REQUIRED_MESSAGE = 'An email is required to validate this coupon';

const couponError = (error: unknown, t: Translations, row: boolean): string => {
  if (!(error instanceof ApiError)) return localizeError(error, t);
  switch (error.appError.message) {
    case 'Coupon cannot be applied':
      return t.checkout.couponUnavailable;
    case COUPON_EMAIL_REQUIRED_MESSAGE:
      return row ? t.checkout.couponEmailRequiredFullPrice : t.checkout.couponEmailRequired;
    default:
      return localizeError(error, t);
  }
};

export const couponNeedsEmail = (error: unknown): boolean =>
  error instanceof ApiError && error.appError.message === COUPON_EMAIL_REQUIRED_MESSAGE;

export const checkoutRefusal = (message: string, t: Translations): string | null => {
  const lockerReason = PICKUP_POINT_REJECTION_REASONS.find((reason) => PICKUP_POINT_REJECTION_MESSAGES[reason] === message);
  if (lockerReason !== undefined) return t.shipping.lockerRejected[lockerReason];
  switch (message) {
    case FREE_ORDER_DELIVERY_UNAVAILABLE:
      return t.shipping.freeOrderUnavailable;
    case CART_CURRENCY_MISMATCH_MESSAGE:
      return t.checkout.cartCurrencyMismatch;
    case CHECKOUT_MODE_CHANGED_MESSAGE:
      return t.checkout.modeChanged;
    default:
      return null;
  }
};

export const checkoutModeChanged = (error: unknown): boolean =>
  error instanceof ApiError && error.appError.message === CHECKOUT_MODE_CHANGED_MESSAGE;

export const lockerRefusalError = (error: unknown): boolean =>
  error instanceof ApiError && (error.appError.code === 'locker_phone_invalid' || pickupPointRejectionReason(error.appError.details) !== null);

const furgonetkaPointRefusal = z.object({ furgonetkaPointInvalid: z.literal(true) });
export const checkoutSessionError = (error: unknown, t: Translations): string => {
  if (error instanceof ApiError && furgonetkaPointRefusal.safeParse(error.appError.details).success) return t.furgonetka.pointNotFound;
  return (error instanceof ApiError ? checkoutRefusal(error.appError.message, t) : null) ?? localizeError(error, t);
};

const blankInvoiceDraft = { nip: '', companyName: '', address: '', postalCode: '', city: '', country: 'PL' };

export const useInvoiceFields = () => {
  const t = useTranslations();
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState(blankInvoiceDraft);
  const pendingLookup = useRef<{ nip: string; edited: Set<BillingLookupField> } | null>(null);
  const lookupFill = useRef<{ nip: string; found: BillingLookupOutput } | null>(null);
  const replacedLookupFill = (nip: string) => {
    const fill = lookupFill.current;
    return fill !== null && lookupNipSchema.safeParse(nip).data !== fill.nip ? fill : null;
  };
  const fieldState = (field: keyof typeof draft) => ({
    value: draft[field],
    setValue: (value: string) => {
      const stale = field === 'nip' ? replacedLookupFill(value) : null;
      if (field === 'nip') pendingLookup.current = null;
      else pendingLookup.current?.edited.add(field);
      if (stale !== null) lookupFill.current = null;
      setDraft((current) => {
        const updated = { ...current, [field]: value };
        return stale === null ? updated : clearLookupFill(updated, stale.found, blankInvoiceDraft);
      });
    },
  });
  const fields = {
    nip: { id: 'checkout-nip', label: t.checkout.nipLabel, ...fieldState('nip') },
    company: { id: 'checkout-company', label: t.checkout.companyNameLabel, ...fieldState('companyName'), autoComplete: 'organization' },
    address: { id: 'checkout-address', label: t.checkout.addressLabel, ...fieldState('address'), autoComplete: 'street-address' },
    postalCode: { id: 'checkout-postal-code', label: t.checkout.postalCodeLabel, ...fieldState('postalCode'), autoComplete: 'postal-code' },
    city: { id: 'checkout-city', label: t.checkout.cityLabel, ...fieldState('city'), autoComplete: 'address-level2' },
    country: { id: 'checkout-country', label: t.checkout.countryLabel, ...fieldState('country'), autoComplete: 'country' },
  } satisfies Record<string, InvoiceField>;
  const parsedNip = lookupNipSchema.safeParse(draft.nip);
  const request: { invoiceRequested: boolean; billing?: BillingData } = visible
    ? { invoiceRequested: true, billing: { ...draft, nip: parsedNip.success ? parsedNip.data : draft.nip || null } }
    : { invoiceRequested: false };
  const startLookup = () => { pendingLookup.current = { nip: draft.nip, edited: new Set() }; };
  const fillBilling = (billing: BillingLookupOutput) => {
    const pending = pendingLookup.current;
    pendingLookup.current = null;
    if (pending === null) return;
    const filledNip = lookupNipSchema.safeParse(pending.nip);
    if (filledNip.success) lookupFill.current = { nip: filledNip.data, found: billing };
    setDraft((current) => mergeBillingLookup(current, pending, billing));
  };
  return { visible, toggle: () => setVisible((current) => !current), fields, request, lookupNip: parsedNip.success ? parsedNip.data : null, startLookup, fillBilling };
};

export const InvoiceFields = ({ invoice }: { invoice: ReturnType<typeof useInvoiceFields> }) => {
  const t = useTranslations();
  return (
    <CheckoutDisclosureRow
      label={t.checkout.invoiceReveal}
      open={invoice.visible}
      onToggle={invoice.toggle}
      collapseOnEscape={false}
      testId="checkout-invoice-reveal"
    >
      <InvoiceInputs invoice={invoice} />
    </CheckoutDisclosureRow>
  );
};

const InvoiceInput = ({ field, required = true, inputProps }: {
  field: InvoiceField;
  required?: boolean;
  inputProps?: { inputMode: 'numeric'; pattern: string };
}) => (
  <FormControl fullWidth>
    <FormLabel htmlFor={field.id}>{field.label}</FormLabel>
    <OutlinedInput
      id={field.id}
      value={field.value}
      onChange={(event) => field.setValue(event.target.value)}
      required={required}
      autoComplete={field.autoComplete}
      inputProps={inputProps}
    />
  </FormControl>
);

const InvoiceInputs = ({ invoice }: { invoice: ReturnType<typeof useInvoiceFields> }) => {
  const { fields, lookupNip } = invoice;
  const { mutateAsync } = useMutation(actions.lookupCheckoutBilling);
  return (
    <Stack useFlexGap spacing="0.75rem">
      <InvoiceInput field={fields.nip} required={false} inputProps={{ inputMode: 'numeric', pattern: '(?:[\\s\\-]*[0-9]){10}[\\s\\-]*' }} />
      <BillingLookupButton key={fields.nip.value} disabled={lookupNip === null}
        lookup={(signal) => {
          invoice.startLookup();
          return mutateAsync({ nip: lookupNip ?? '', signal });
        }} onFound={invoice.fillBilling} />
      <InvoiceInput field={fields.company} />
      <InvoiceInput field={fields.address} />
      <Box data-testid="checkout-invoice-locality" sx={{ display: 'grid', gap: '0.75rem', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)' }}>
        <InvoiceInput field={fields.postalCode} />
        <InvoiceInput field={fields.city} />
      </Box>
      <InvoiceInput field={fields.country} />
    </Stack>
  );
};

export const StripeTestModeControls = ({ testConfigured, testEnabled, disabled, onChange, error }: {
  testConfigured: boolean;
  testEnabled: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
  error: unknown;
}) => {
  const t = useTranslations();
  return (
    <>
      <FormControlLabel label={t.checkout.stripeTestMode}
        control={<Switch checked={testEnabled} data-testid="checkout-test-mode-switch"
          disabled={disabled}
          onChange={(_event, enabled) => onChange(enabled)} />} />
      {testEnabled ? (
        <Alert severity={testConfigured ? 'info' : 'warning'} data-testid="checkout-test-mode-hint">
          {testConfigured ? t.checkout.testModeHint : t.checkout.testModeUnavailable}
        </Alert>
      ) : null}
      {error === null ? null : <Alert severity="error">{localizeError(error, t)}</Alert>}
    </>
  );
};

type CouponValidation = {
  isPending: boolean;
  data: { breakdown: CouponCheckoutBreakdown; recurringDuration: 'first_invoice' | 'forever'; unlockedShippingRates?: PublicShippingRate[] | undefined } | undefined;
  error: unknown;
};

type CouponBreakdown = 'full' | 'discount';

export const CouponField = ({ visible, testEnabled, code, onVisibilityChange, onCodeChange, onApply, validation, currency, language, recurring, showLowestPrice = true, breakdown = 'full' }: {
  visible: boolean;
  testEnabled: boolean;
  code: string;
  onVisibilityChange: (visible: boolean) => void;
  onCodeChange: (code: string) => void;
  onApply: () => void;
  validation: CouponValidation;
  currency: string;
  language: 'pl' | 'en';
  recurring: boolean;
  showLowestPrice?: boolean;
  breakdown?: CouponBreakdown;
}) => {
  const t = useTranslations();
  return (
    <CheckoutDisclosureRow
      label={t.checkout.couponReveal}
      open={visible && !testEnabled}
      disabled={testEnabled}
      onToggle={() => onVisibilityChange(!visible)}
      testId="checkout-coupon-reveal"
      after={testEnabled ? <CouponTestModeNote /> : null}
    >
      <CouponInputs code={code} onCodeChange={onCodeChange} onApply={onApply} validation={validation} currency={currency} language={language} recurring={recurring}
        showLowestPrice={showLowestPrice} breakdown={breakdown} />
    </CheckoutDisclosureRow>
  );
};

export const CouponTestModeNote = () => {
  const t = useTranslations();
  return (
    <FinePrint component="p" variant="caption" data-testid="checkout-coupon-blocked">
      {t.checkout.testModeCouponBlocked}
    </FinePrint>
  );
};

type CouponRowProps = { variant?: 'standalone' } | { variant: 'row'; onRemove: () => void };

export const CouponInputs = ({ code, onCodeChange, onApply, validation, currency, language, recurring, showLowestPrice = true, breakdown = 'full', children, ...rowProps }: {
  code: string;
  onCodeChange: (code: string) => void;
  onApply: () => void;
  validation: CouponValidation;
  currency: string;
  language: 'pl' | 'en';
  recurring: boolean;
  showLowestPrice?: boolean;
  breakdown?: CouponBreakdown;
  children?: ReactNode;
} & CouponRowProps) => {
  const t = useTranslations();
  const emptyReasonId = useId();
  const row = rowProps.variant === 'row' ? rowProps : null;
  const applied = row === null ? undefined : validation.data?.breakdown;
  const emptyReason = row !== null && !validation.isPending && code.trim() === '';
  const focusAfter = useRef<'remove' | 'input' | null>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isApplied = applied !== undefined;
  useEffect(() => {
    const target = isApplied ? (focusAfter.current === 'remove' ? removeRef.current : null) : (focusAfter.current === 'input' ? inputRef.current : null);
    if (target === null) return;
    focusAfter.current = null;
    target.focus();
  }, [isApplied]);
  useEffect(() => {
    if (validation.error !== null) focusAfter.current = null;
  }, [validation.error]);
  const canApply = !validation.isPending && code.trim() !== '';
  const apply = () => {
    focusAfter.current = row === null ? null : 'remove';
    onApply();
  };
  return (
    <Stack
      useFlexGap
      spacing="0.5rem"
      {...rowAction('apply')}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (canApply && !isApplied) apply();
      }}
    >
      {row !== null && applied !== undefined ? (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', columnGap: '0.75rem' }}>
          <Typography role="status" data-testid="checkout-coupon-applied" sx={{ overflowWrap: 'anywhere' }}>
            {t.checkout.couponAppliedLine({ code: applied.code })}
          </Typography>
          <Button
            ref={removeRef}
            type="button"
            variant="text"
            disableFocusRipple
            data-testid="checkout-coupon-remove"
            aria-label={t.checkout.couponRemoveLabel({ code: applied.code })}
            onClick={() => {
              focusAfter.current = 'input';
              row.onRemove();
            }}
            sx={{ px: 0, minWidth: 0, minHeight: '2.75rem' }}
          >
            {t.checkout.couponRemove}
          </Button>
        </Box>
      ) : null}
      <Box sx={{ display: isApplied && children == null ? 'none' : 'grid', gridTemplateColumns: children == null ? 'minmax(0, 1fr) auto' : 'minmax(0, 1fr)', alignItems: 'end', gap: '0.625rem' }}>
        {!isApplied ? (
          <FormControl fullWidth>
            <FormLabel htmlFor="checkout-coupon">{t.checkout.couponLabel}</FormLabel>
            <OutlinedInput
              id="checkout-coupon"
              inputRef={inputRef}
              inputProps={{ 'data-testid': 'checkout-coupon-input' }}
              value={code}
              onChange={(event) => onCodeChange(event.target.value)}
            />
          </FormControl>
        ) : null}
        {children}
        {!isApplied ? (
          <Button
            type="button"
            variant="outlined"
            disableFocusRipple
            data-testid="checkout-coupon-apply"
            disabled={!canApply}
            aria-describedby={emptyReason ? emptyReasonId : undefined}
            sx={{ minHeight: '3rem' }}
            onClick={apply}
          >
            {validation.isPending ? t.checkout.couponApplying : t.checkout.couponApply}
          </Button>
        ) : null}
      </Box>
      {emptyReason ? <FormHelperText id={emptyReasonId} sx={{ mx: 0, mt: 0 }}>{t.checkout.couponEmpty}</FormHelperText> : null}
      {(validation.data?.unlockedShippingRates?.length ?? 0) > 0 ? <Typography variant="body2" role="status">{t.shipping.couponDeliveryUnlocked}</Typography> : null}
      {validation.data === undefined ? null : (
        <Paper variant="outlined" sx={{ p: '0.75rem' }} data-testid="checkout-coupon-breakdown">
          <Stack useFlexGap spacing="0.25rem">
            {breakdown === 'full' ? <Typography>{t.checkout.couponOriginal({
              price: formatPrice(validation.data.breakdown.originalCents, currency, language),
            })}</Typography> : null}
            <Typography>{t.checkout.couponDiscount({
              price: formatPrice(validation.data.breakdown.discountCents, currency, language),
            })}</Typography>
            {breakdown === 'full' ? <Typography data-testid="checkout-coupon-final">
              {t.checkout.couponAfterDiscount({
                price: formatPrice(validation.data.breakdown.finalCents, currency, language),
              })}
            </Typography> : null}
            {!recurring ? null : (
              <Typography>
                {validation.data.recurringDuration === 'forever'
                  ? t.checkout.couponForever
                  : t.checkout.couponFirstInvoice}
              </Typography>
            )}
            {!showLowestPrice ? null : <FinePrint component="p" variant="caption">
              {t.checkout.omnibusLowest({
                price: formatPrice(
                  validation.data.breakdown.lowestPriceLast30DaysCents,
                  currency,
                  language,
                ),
              })}
            </FinePrint>}
          </Stack>
        </Paper>
      )}
      {validation.error === null ? null : (
        <Alert severity="error" data-testid="checkout-coupon-error">
          {couponError(validation.error, t, row !== null)}
        </Alert>
      )}
    </Stack>
  );
};

export const MarketingConsentFields = ({ consents, selected, onChange }: {
  consents: readonly { definitionId: string; label: string; doubleOptIn: boolean; documentUrl: string | null }[];
  selected: readonly string[];
  onChange: (definitionId: string, checked: boolean) => void;
}) => {
  const t = useTranslations();
  return consents.length > 0 ? (
    <FormControl component="fieldset">
      <FormLabel component="legend">{t.checkout.marketingConsentsLabel}</FormLabel>
      <Stack useFlexGap spacing="0.5rem">
        {consents.map((definition) => (
          <FormControlLabel
            key={definition.definitionId}
            disableTypography
            sx={{ alignItems: 'flex-start' }}
            control={(
              <Checkbox
                checked={selected.includes(definition.definitionId)}
                onChange={(event) => onChange(definition.definitionId, event.target.checked)}
              />
            )}
            label={(
              <CheckoutConsentLabel>
                <span>{definition.label}</span>
                {definition.documentUrl === null ? null : (
                  <MuiLink href={definition.documentUrl} target="_blank" rel="noreferrer" underline="always">
                    {t.checkout.marketingConsentDocument}
                  </MuiLink>
                )}
                {definition.doubleOptIn ? (
                  <FinePrint component="span" variant="caption">{t.checkout.marketingConsentDoiHint}</FinePrint>
                ) : null}
              </CheckoutConsentLabel>
            )}
          />
        ))}
      </Stack>
    </FormControl>
  ) : null;
};
