import { useEffect, useId, useMemo, useReducer, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  IconButton,
  Link as MuiLink,
  OutlinedInput,
  Stack,
  SvgIcon,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import DOMPurify from 'dompurify';
import { z } from 'zod';

import {
  attributionFromSearchParams,
  attributionToSearchParams,
  CART_CURRENCY_MISMATCH_MESSAGE,
  CART_LINES_PARAM,
  CHECKOUT_RETURN_PARAM,
  cartCurrencies,
  cartLinesSchema,
  splitProductGross,
  cartLineMaxQuantity,
  effectiveShippingCents,
  resolveSellableOneTimePrice,
  supportedCurrencySchema,
  currencyParameterSchema,
  formatCartLinesParam,
  parseCartLinesParam,
  resolveHostedCheckoutReturnUrl,
  type CartLine,
} from '#core/domain/index.js';
import { ApiError } from '#core/client/index.js';
import type { PublicOfferOutput } from '#core/contract/index.js';

import { actions } from '../../api.js';
import { BrandMark, TenantSocialLinks } from '../../branding.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { StatusView } from '../../components/layout/StatusView.js';
import { CheckoutPriceBreakdown } from '../../components/ui/CheckoutStepParts.js';
import { Cover } from '../../components/ui/Cover.js';
import { hasGalleryImages, ProductGalleryThumb } from '../../components/ui/ProductGallery.js';
import { TermsConsentField } from '../../components/ui/TermsConsentField.js';
import { localizeError, useLanguage, useTranslations } from '../../i18n/index.js';
import { formatPrice } from '../../lib/format.js';
import { CardTitle, CartStockNote, CheckoutAddOn, CheckoutThumb, DataValue, EmberCtaButton, FinePrint } from '../../theme.js';
import { useSuppressGlobalChrome } from '../../components/ui/app-chrome.js';
import { CheckoutLayout } from './CheckoutLayout.js';
import { CheckoutPage } from './CheckoutPage.js';
import { checkoutRefusal, checkoutSessionError, completeEmail, lockerRefusalError, CouponField, InvoiceFields, MarketingConsentFields, StripeTestModeControls, useInvoiceFields } from './CheckoutFormParts.js';
import { DeliveryStep } from './DeliveryStep.js';
import { useCouponShipping } from './use-coupon-shipping.js';
import { ProductSafetyInfo } from './ProductSafetyInfo.js';
import { createCheckoutState, geowidgetAccess, lockerRefusal, reduceCheckoutState, selectDelivery } from './index.web.js';
import { useLockerCheck, useLockerHold } from './use-locker-check.js';

type Translations = ReturnType<typeof useTranslations>;
type OfferProduct = PublicOfferOutput['products'][number];
type ProductOffer = { productId: string; offer: UseQueryResult<PublicOfferOutput> };
type CartItem =
  | { kind: 'missing'; productId: string }
  | { kind: 'unavailable'; productId: string; product: OfferProduct }
  | { kind: 'soldOut'; productId: string; product: OfferProduct }
  | { kind: 'ready'; productId: string; product: OfferProduct; unitCents: number; currency: string; quantity: number; max: number; stockCapped: boolean; quantityLowered: boolean };

const StepIcon = ({ path }: { path: string }) => (
  <SvgIcon fontSize="small" aria-hidden><path d={path} /></SvgIcon>
);
const minusPath = 'M5 11h14v2H5z';
const plusPath = 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z';

const cartItem = (line: CartLine, product: OfferProduct | undefined, requestedCurrency?: string): CartItem => {
  if (product === undefined) return { kind: 'missing', productId: line.productId };
  const resolution = resolveSellableOneTimePrice(product.prices, requestedCurrency, product.currency);
  const price = resolution.kind === 'selected' ? resolution.price : null;
  if (product.type === 'membership' || price === null) {
    return { kind: 'unavailable', productId: line.productId, product };
  }
  const ruleMax = cartLineMaxQuantity(product.type);
  const max = Math.min(ruleMax, product.maxQuantity);
  if (product.stock.soldOut || max < 1) return { kind: 'soldOut', productId: line.productId, product };
  const stockCapped = max < ruleMax && product.stock.available === max;
  return {
    kind: 'ready', productId: line.productId, product, unitCents: price.amountCents, currency: price.currency,
    quantity: Math.min(line.quantity, max), max, stockCapped, quantityLowered: stockCapped && line.quantity > max,
  };
};

const soldOutDetailsSchema = z.object({ productId: z.string() });

const cartLineNote = (item: Extract<CartItem, { kind: 'ready' }>, t: Translations): string | null => {
  if (item.quantityLowered) return t.checkout.cartStockLowered({ count: item.max });
  if (item.stockCapped) return t.checkout.cartStockLimit({ count: item.max });
  return item.max > 1 ? t.checkout.cartQuantityLimit({ max: item.max }) : null;
};

const cartLineAlert = (item: Exclude<CartItem, { kind: 'ready' }>, t: Translations): ReactNode => {
  switch (item.kind) {
    case 'missing':
      return t.checkout.cartProductMissing;
    case 'unavailable':
      return <><strong>{item.product.title}</strong>: {t.checkout.cartLineUnavailable}</>;
    case 'soldOut':
      return <><strong>{item.product.title}</strong>: {t.checkout.cartLineSoldOut}</>;
  }
};

const CartOffers = ({ productIds, loaded, render }: {
  productIds: readonly string[];
  loaded: readonly ProductOffer[];
  render: (offers: readonly ProductOffer[]) => ReactNode;
}) => {
  const [productId, ...rest] = productIds;
  return productId === undefined
    ? render(loaded)
    : <CartOfferQuery productId={productId} rest={rest} loaded={loaded} render={render} />;
};

const CartOfferQuery = ({ productId, rest, loaded, render }: {
  productId: string;
  rest: readonly string[];
  loaded: readonly ProductOffer[];
  render: (offers: readonly ProductOffer[]) => ReactNode;
}) => {
  const offer = useQuery(actions.checkoutOffer(productId));
  return <CartOffers productIds={rest} loaded={[...loaded, { productId, offer }]} render={render} />;
};

const CartNotice = ({ title, body }: { title: string; body: string }) => {
  const t = useTranslations();
  return (
    <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow}>
      <StatusView surface={false} state={{
        kind: 'not-found',
        title,
        heading: 'h1',
        align: 'start',
        body,
        action: <Button component={Link} to="/login" variant="contained">{t.checkout.goToLogin}</Button>,
      }} />
    </FocusCard>
  );
};

const CartCancelled = ({ onRetry }: { onRetry: () => void }) => {
  const t = useTranslations();
  return (
    <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.cancelledEyebrow}>
      <Stack useFlexGap spacing="1rem">
        <CardTitle variant="h1">{t.checkout.cancelledTitle}</CardTitle>
        <Typography variant="body1">{t.checkout.cancelledBody}</Typography>
        <Button variant="contained" onClick={onRetry}>{t.checkout.retry}</Button>
      </Stack>
    </FocusCard>
  );
};

const cartLineAreas = (stepper: boolean, note: boolean) => {
  if (stepper) {
    return {
      xs: '"cover info info" "controls controls amount" "note note remove"',
      sm: '"cover info info amount" "cover controls remove amount" "cover note note amount"',
    };
  }
  return {
    xs: note ? '"cover info info" "cover note note" "remove remove amount"' : '"cover info info" "remove remove amount"',
    sm: '"cover info info amount" "cover remove remove amount" "cover note note amount"',
  };
};

const SuggestionDescription = ({ product }: { product: OfferProduct }) => {
  const text = useMemo(() => DOMPurify.sanitize(product.description, {
    ALLOWED_TAGS: [], RETURN_DOM_FRAGMENT: true,
  }).textContent?.trim() ?? '', [product.description]);
  return text === '' || text === product.title ? null : <Typography variant="body2">{text}</Typography>;
};

const CartLineRow = ({ item, disabled, onQuantityChange, onRemove }: {
  item: Extract<CartItem, { kind: 'ready' }>;
  disabled: boolean;
  onQuantityChange: (quantity: number) => void;
  onRemove: () => void;
}) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const { product, quantity, max, stockCapped } = item;
  const note = cartLineNote(item, t);
  const stepper = max > 1;
  const Note = stockCapped ? CartStockNote : FinePrint;
  return (
    <Box data-testid={`cart-line-${item.productId}`}>
      <Box sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '3.75rem minmax(0, 1fr) auto', sm: '3.75rem auto minmax(0, 1fr) auto' },
        gridTemplateAreas: cartLineAreas(stepper, note !== null),
        gridTemplateRows: { sm: 'auto auto 1fr' },
        columnGap: '0.75rem',
        rowGap: '0.35rem',
      }}>
        <CheckoutThumb sx={{ gridArea: 'cover' }}>
          {hasGalleryImages(product.images)
            ? <ProductGalleryThumb coverUrl={product.coverUrl} images={product.images} title={product.title} testId={`cart-line-gallery-${item.productId}`} />
            : <Cover src={product.coverUrl} title={product.title} alt={product.title} />}
          <output aria-hidden="true">{quantity}</output>
        </CheckoutThumb>
        <Stack useFlexGap spacing="0.35rem" sx={{ gridArea: 'info', minWidth: 0 }}>
          <Typography variant="subtitle1" component="h2">{product.title}</Typography>
          {product.variants.length > 1 ? <FinePrint>{product.variants.find((variant) => variant.productId === item.productId)?.label}</FinePrint> : null}
          <Typography variant="body2" color="text.secondary">
            {t.checkout.cartUnitPrice({ price: formatPrice(item.unitCents, item.currency, language) })}
          </Typography>
        </Stack>
        {stepper ? (
          <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ gridArea: 'controls', alignItems: 'center' }}>
            <IconButton size="small" color="inherit" aria-label={t.checkout.cartDecrease({ title: product.title })}
              disabled={disabled || quantity <= 1} onClick={() => onQuantityChange(quantity - 1)} sx={{ ml: '-0.75rem' }}>
              <StepIcon path={minusPath} />
            </IconButton>
            <Typography component="output" aria-label={t.checkout.cartQuantity({ title: product.title })} data-testid={`cart-quantity-${item.productId}`}>
              {quantity}
            </Typography>
            <IconButton size="small" color="inherit" aria-label={t.checkout.cartIncrease({ title: product.title })}
              disabled={disabled || quantity >= max} onClick={() => onQuantityChange(quantity + 1)}>
              <StepIcon path={plusPath} />
            </IconButton>
          </Stack>
        ) : null}
        <Button type="button" variant="text" size="small" disabled={disabled}
          aria-label={t.checkout.cartRemove({ title: product.title })} onClick={onRemove}
          sx={{
            gridArea: 'remove',
            alignSelf: 'center',
            justifySelf: stepper ? { xs: 'end', sm: 'start' } : 'start',
            justifyContent: stepper ? { xs: 'flex-end', sm: 'flex-start' } : 'flex-start',
            px: 0,
            minWidth: '2.75rem',
          }}>
          {t.checkout.cartRemoveLine}
        </Button>
        {note === null ? null : (
          <Note component="p" variant="caption" sx={{ gridArea: 'note', alignSelf: { xs: stepper ? 'center' : 'start', sm: 'start' } }}>{note}</Note>
        )}
        <Box sx={{ gridArea: 'amount', alignSelf: { xs: stepper ? 'start' : 'center', sm: 'start' }, justifySelf: 'end', display: 'flex', alignItems: 'center', minHeight: { xs: '2.75rem', sm: 'auto' } }}>
          <DataValue data-testid={`cart-line-total-${item.productId}`}>
            {formatPrice(item.unitCents * quantity, item.currency, language)}
          </DataValue>
        </Box>
      </Box>
    </Box>
  );
};

const CartCheckoutForm = ({ initialLines, offers }: { initialLines: readonly CartLine[]; offers: readonly ProductOffer[] }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  useSuppressGlobalChrome();
  const catalogue = useQuery(actions.publicOffer);
  const [lines, setLines] = useState(initialLines);
  const paymentConfig = useQuery(actions.publicPaymentConfig);
  const mapIdentity = useQuery({ ...actions.me, enabled: paymentConfig.data?.furgonetkaMap !== undefined });
  const testSession = useMutation({
    ...actions.stripeTestSession,
    onSuccess: () => { void paymentConfig.refetch(); },
  });
  const testEnabled = paymentConfig.data?.testEnabled === true;
  const stripeConfigured = testEnabled ? paymentConfig.data?.testConfigured === true : paymentConfig.data?.stripeConfigured === true;
  const [email, setEmail] = useState('');
  const invoice = useInvoiceFields();
  const search = new URLSearchParams(window.location.search);
  const requestedCurrency = currencyParameterSchema.safeParse(search.getAll('currency')).data;
  const initialCouponCode = search.get('code') ?? '';
  const returnUrl = resolveHostedCheckoutReturnUrl(search.get(CHECKOUT_RETURN_PARAM), paymentConfig.data?.checkoutReturnOrigins ?? []);
  const [checkoutState, dispatchCheckout] = useReducer(reduceCheckoutState, initialCouponCode, createCheckoutState);
  const checkLocker = useLockerCheck(checkoutState, dispatchCheckout);
  const { couponVisible, couponCode } = checkoutState;
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [marketingConsentDefinitionIds, setMarketingConsentDefinitionIds] = useState<string[]>([]);
  const payReasonId = useId();

  const productsById = new Map(offers.flatMap(({ productId, offer }) => {
    const product = offer.data?.products.find((candidate) => candidate.id === productId);
    return product === undefined ? [] : [[productId, product] as const];
  }));
  for (const product of catalogue.data?.products ?? []) {
    if (!initialLines.some((line) => line.productId === product.id)) productsById.set(product.id, product);
  }
  const productsInCart = lines.flatMap((line) => {
    const product = productsById.get(line.productId);
    return product === undefined ? [] : [product];
  });
  const currencySets = productsInCart.map((product) => new Set(
    product.prices.flatMap((price) => supportedCurrencySchema.safeParse(price.currency).success &&
      resolveSellableOneTimePrice(product.prices, price.currency).kind === 'selected' ? [price.currency] : []),
  ));
  const firstCurrencySet = currencySets[0] ?? new Set<string>();
  const currencyOptions = [...firstCurrencySet].filter((currencyCode) => currencySets.every((set) => set.has(currencyCode)));
  const items = lines.map((line) => cartItem(line, productsById.get(line.productId), requestedCurrency));
  const readyItems = items.flatMap((item) => item.kind === 'ready' ? [item] : []);
  const cartLines = readyItems.map((item) => ({ productId: item.productId, quantity: item.quantity }));
  const cartKey = formatCartLinesParam(cartLines);
  const allReady = readyItems.length === items.length && items.length > 0;
  const blockedByLines = items.some((item) => item.kind !== 'ready');
  const currencies = cartCurrencies(readyItems);
  const currency = currencies.length === 1 ? currencies[0] ?? null : null;
  const checkoutCurrency = requestedCurrency;
  const currencyRefusal = requestedCurrency === undefined && currencies.length > 1 ? checkoutRefusal(CART_CURRENCY_MISMATCH_MESSAGE, t) : null;
  const subtotalCents = readyItems.reduce((total, item) => total + item.unitCents * item.quantity, 0);
  const shippingRequired = readyItems.some((item) => item.product.deliveryMethod === 'shipping');
  const couponValidation = useMutation({ ...actions.validateCartCouponForCheckout });
  const couponValidatedFor = couponValidation.variables === undefined ? null : formatCartLinesParam(couponValidation.variables.lines);
  const cartCoupon = couponValidation.isSuccess && couponValidatedFor === cartKey && couponValidation.variables.couponCode === couponCode
    && (couponValidation.variables.email ?? '') === email
    && couponValidation.data.breakdown.currency === currency
    && couponValidation.data.breakdown.originalCents === subtotalCents ? couponValidation.data : undefined;
  const appliedCoupon = testEnabled ? undefined : cartCoupon;
  const { rates: shippingRates, unlockedRateIds } = useCouponShipping(checkoutState, dispatchCheckout, paymentConfig.data?.shippingRates ?? [], appliedCoupon?.unlockedShippingRates);
  const delivery = selectDelivery(checkoutState, { required: shippingRequired, rates: shippingRates });
  const deliveryRate = delivery.status === 'ready' ? shippingRates.find((rate) => rate.id === delivery.shipping.rateId) : undefined;
  const shipping = delivery.status === 'ready' ? { shipping: delivery.shipping } : {};
  const marketingConsents = [...new Map(readyItems.flatMap((item) => item.product.marketingConsents)
    .map((definition) => [definition.definitionId, definition] as const)).values()];
  const tenant = offers.find(({ offer }) => offer.data !== undefined)?.offer.data?.tenant;
  const legal = tenant?.legal ?? null;
  const consentRequired = legal !== null && (legal.termsUrl !== null || legal.privacyUrl !== null);
  const consent = consentRequired ? { termsAccepted } : {};

  const checkoutSession = useMutation({
    ...actions.createCartCheckoutSession,
    onSuccess: (data) => window.location.assign(data.url),
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (['Coupon cannot be applied', 'The selected delivery option is not available', 'An email is required to validate this coupon'].includes(error.appError.message)) couponValidation.reset();
      if (error.appError.code === 'sold_out') {
        for (const { offer } of offers) void offer.refetch();
        if (lines.some((line) => !initialLines.some((entry) => entry.productId === line.productId))) void catalogue.refetch();
      }
    },
  });
  const [autoValidatedFor, setAutoValidatedFor] = useState<string | null>(null);
  const [autoCouponCode, setAutoCouponCode] = useState(initialCouponCode);
  const autoValidationKey = `${email}|${cartKey}|${currency ?? ''}|${String(subtotalCents)}`;
  const autoValidationDue = autoCouponCode !== '' && couponCode === autoCouponCode && allReady && currency !== null &&
    completeEmail(email) && autoValidatedFor !== autoValidationKey;
  const couponResolving = couponValidation.isPending || autoValidationDue;

  useEffect(() => {
    if (!autoValidationDue) return;
    const timeout = window.setTimeout(() => {
      setAutoValidatedFor(autoValidationKey);
      couponValidation.mutate({ lines: cartLines, ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }), email, couponCode: autoCouponCode });
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [autoValidationDue, autoValidationKey, cartLines, checkoutCurrency, couponValidation, email, autoCouponCode]);

  const checkoutRequest = () => ({
    lines: cartLines,
    ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }),
    attribution: attributionFromSearchParams(search),
    ...(returnUrl === null ? {} : { returnUrl }),
    email,
    language,
    ...(marketingConsentDefinitionIds.length === 0 ? {} : { marketingConsentDefinitionIds }),
    ...consent,
    ...invoice.request,
    ...shipping,
    ...(appliedCoupon === undefined ? {} : { couponCode }),
  });
  const startCheckout = () => {
    const code = checkoutState.pickupPointCode;
    checkoutSession.mutate(checkoutRequest(), {
      onError: (error) => {
        if (error instanceof ApiError && error.appError.code === 'locker_phone_invalid') {
          dispatchCheckout({ type: 'lockerPhoneValidationFailed', phone: checkoutState.lockerPhone });
        }
        const refusal = error instanceof ApiError ? lockerRefusal(code, error.appError.details) : null;
        if (refusal !== null) dispatchCheckout({ type: 'lockerCheckChanged', check: refusal });
      },
    });
  };
  const productsPayableCents = appliedCoupon?.breakdown.finalCents ?? subtotalCents;
  const deliveryCents = deliveryRate === undefined ? 0 : effectiveShippingCents(deliveryRate, subtotalCents, productsPayableCents);
  const payableCents = productsPayableCents + deliveryCents;
  const lockerHold = useLockerHold({
    state: checkoutState,
    delivery,
    checkLocker,
    ready: !couponResolving && delivery.status !== 'incomplete' && allReady && currency !== null,
    requestKey: JSON.stringify({ payableCents, currency, testEnabled, stripeConfigured, request: checkoutRequest() }),
    proceed: startCheckout,
  });

  const changeLines = (next: readonly CartLine[]) => {
    const remainingConsents = new Set(next.flatMap((line) => productsById.get(line.productId)?.marketingConsents.map((entry) => entry.definitionId) ?? []));
    setMarketingConsentDefinitionIds((ids) => ids.filter((id) => remainingConsents.has(id)));
    setLines(next);
    couponValidation.reset();
    checkoutSession.reset();
  };

  const loading = offers.some(({ offer }) => offer.isPending) || paymentConfig.isPending;
  const failedOffer = offers.find(({ offer }) => offer.isError && !(offer.error instanceof ApiError && offer.error.appError.code === 'not_found'));
  const socialLinks = tenant?.socialLinks ?? [];
  const socialFooter = socialLinks.length > 0 ? <TenantSocialLinks links={socialLinks} /> : undefined;

  if (loading) {
    return (
      <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow} footer={socialFooter} width="wide">
        <StatusView state={{ kind: 'loading', label: t.checkout.loading }} />
      </FocusCard>
    );
  }

  if (failedOffer !== undefined || paymentConfig.isError) {
    return (
      <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow} footer={socialFooter} width="wide">
        <StatusView state={{
          kind: 'error',
          message: localizeError(failedOffer?.offer.error ?? paymentConfig.error, t),
          retry: {
            label: t.common.retry,
            onRetry: () => {
              for (const { offer } of offers) void offer.refetch();
              void paymentConfig.refetch();
            },
          },
        }} />
      </FocusCard>
    );
  }

  if (items.length === 0) return <CartNotice title={t.checkout.cartEmptyTitle} body={t.checkout.cartEmptyBody} />;

  const suggestions = !allReady || currency === null ? [] : (catalogue.data?.products ?? []).flatMap((product) => {
    if (product.personalization != null || product.vatRate == null || product.variants.length > 1 ||
      lines.some((line) => line.productId === product.id)) return [];
    const line = { productId: product.id, quantity: 1 };
    const item = cartItem(line, productsById.get(product.id), requestedCurrency);
    return item.kind === 'ready' && item.currency === currency && item.unitCents > 0 && cartLinesSchema.safeParse([...cartLines, line]).success
      ? [{ item, line }] : [];
  }).slice(0, 2);
  const cartSummary = (summaryCurrency: string) => {
    const money = (cents: number) => formatPrice(cents, summaryCurrency, language);
    const vat = appliedCoupon === undefined && allReady ? readyItems.reduce<number | null>((sum, item) =>
      sum === null || item.product.vatRate == null ? null : sum + splitProductGross(item.unitCents * item.quantity, item.product.vatRate).vatCents, 0) : null;
    return {
      lines: [
        { label: t.checkout.breakdownProducts, amount: money(appliedCoupon?.breakdown.originalCents ?? subtotalCents), testId: 'cart-summary-products' },
        ...(appliedCoupon === undefined ? [] : [{ label: t.checkout.breakdownDiscount, discount: true, amount: `−${money(appliedCoupon.breakdown.discountCents)}`, testId: 'cart-summary-discount' }]),
        ...(delivery.status === 'not_required' ? [] : [{
          label: t.checkout.breakdownDelivery,
          amount: delivery.status === 'ready' ? money(deliveryCents) : t.checkout.cartDeliveryNotChosen,
          testId: 'cart-summary-delivery',
        }]),
        ...(vat === null ? [] : [{ label: t.checkout.productsVat, amount: money(vat), testId: 'cart-summary-vat' }]),
      ],
      total: { label: t.checkout.breakdownTotal, amount: money(payableCents), testId: 'cart-summary-total' },
    };
  };
  const sessionError = (error: unknown): string => {
    if (!(error instanceof ApiError) || error.appError.code !== 'sold_out') return checkoutSessionError(error, t);
    const details = soldOutDetailsSchema.safeParse(error.appError.details);
    const product = details.success ? productsById.get(details.data.productId) : undefined;
    return product === undefined ? checkoutSessionError(error, t) : t.checkout.cartStockRefusal({ title: product.title });
  };
  const pending = checkoutSession.isPending || lockerHold.holding;

  const payReason = blockedByLines ? t.checkout.cartPayBlockedLines
    : delivery.status === 'incomplete' && delivery.missing === 'locker_phone' ? t.checkout.payBlockedLockerPhone
      : delivery.status === 'incomplete' && delivery.missing === 'pickup_point_rejected' ? t.checkout.payBlockedLockerRejected
      : null;

  const payDisabled = !allReady || currency === null || delivery.status === 'incomplete' || testSession.isPending || pending ||
    couponResolving || (testEnabled && payableCents === 0) || (payableCents > 0 && !stripeConfigured);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!payDisabled) lockerHold.submit();
  };
  const summary = (
    <Stack useFlexGap spacing="1.125rem">
      <CardTitle variant="h1">{t.checkout.cartTitle}</CardTitle>
      {currencyOptions.length > 1 ? (
        <FormControl>
          <FormLabel id="cart-currency-choice">{t.checkout.currencyChoiceLabel}</FormLabel>
          <RadioGroup
            aria-labelledby="cart-currency-choice"
            value={requestedCurrency ?? currency ?? ''}
            onChange={(event) => {
              const params = new URLSearchParams(window.location.search);
              params.set('currency', event.target.value);
              params.set(CART_LINES_PARAM, formatCartLinesParam(lines.map((line) => {
                const ready = readyItems.find((item) => item.productId === line.productId);
                return { ...line, quantity: ready?.quantity ?? line.quantity };
              })));
              window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params.toString()}`);
              changeLines([...lines]);
            }}
          >
            {currencyOptions.map((currencyCode) => (
              <FormControlLabel key={currencyCode} value={currencyCode} control={<Radio />} label={currencyCode} data-testid={`cart-currency-${currencyCode}`} />
            ))}
          </RadioGroup>
        </FormControl>
      ) : null}
      <Stack useFlexGap spacing="0.75rem" data-testid="cart-lines">
        {items.map((item) => {
          const remove = () => changeLines(lines.filter((line) => line.productId !== item.productId));
          if (item.kind === 'ready') {
            return (
              <CartLineRow key={item.productId} item={item} disabled={pending} onRemove={remove}
                onQuantityChange={(quantity) => changeLines(lines.map((line) => line.productId === item.productId ? { ...line, quantity } : line))} />
            );
          }
          return (
            <Alert key={item.productId} severity="error" data-testid={`cart-line-${item.productId}`} sx={{ '& .MuiAlert-message': { flexGrow: 1 } }}>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' }, columnGap: '0.75rem', alignItems: 'start' }}>
                <Box component="span">{cartLineAlert(item, t)}</Box>
                <Box sx={{ display: 'flex', alignItems: 'center', height: { sm: '1lh' } }}>
                  <Button type="button" color="inherit" size="small" onClick={remove} sx={{ px: 0, minWidth: '2.75rem', justifyContent: 'flex-start' }}
                    {...(item.kind === 'missing' ? {} : { 'aria-label': t.checkout.cartRemove({ title: item.product.title }) })}>
                    {t.checkout.cartRemoveLine}
                  </Button>
                </Box>
              </Box>
            </Alert>
          );
        })}
      </Stack>
      {currencyRefusal === null ? null : <Alert severity="error" data-testid="cart-currency-refusal">{currencyRefusal}</Alert>}
      {readyItems.flatMap(({ product }) => product.compliance == null ? [] : [
        <ProductSafetyInfo key={product.id} compliance={product.compliance} expanded={product.type === 'physical'}
          productTitle={readyItems.length > 1 ? product.title : undefined} />,
      ])}
      {currency === null ? null : <CouponField
        visible={couponVisible}
        testEnabled={testEnabled}
        code={couponCode}
        onVisibilityChange={(visible) => dispatchCheckout({ type: 'couponVisibilityChanged', visible })}
        onCodeChange={(code) => {
          dispatchCheckout({ type: 'couponCodeChanged', couponCode: code });
          couponValidation.reset();
        }}
        onApply={() => {
          setAutoCouponCode(couponCode);
          setAutoValidatedFor(autoValidationKey);
          couponValidation.mutate({ lines: cartLines, ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }), ...(email === '' ? {} : { email }), couponCode });
        }}
        validation={{ isPending: couponValidation.isPending, data: cartCoupon, error: couponValidation.error }}
        currency={currency}
        language={language}
        recurring={false}
        showLowestPrice={cartCoupon?.breakdown.currency === currency}
        breakdown="discount"
      />}
      {currency === null ? null : (
        <Box data-testid="cart-summary">
          <CheckoutPriceBreakdown {...cartSummary(currency)} />
        </Box>
      )}
      {suggestions.length === 0 ? null : (
        <Stack useFlexGap spacing="0.75rem">
          <Typography variant="h2">{t.checkout.suggestions}</Typography>
          {suggestions.map(({ item: { product, currency: unitCurrency, unitCents }, line }) => (
            <CheckoutAddOn variant="outlined" key={product.id}>
              <CheckoutThumb><Cover src={product.coverUrl ?? product.images[0]?.url ?? null} title={product.title} alt="" /></CheckoutThumb>
              <Box>
                <strong>{product.title}</strong>
                <Typography component="div" variant="body2">{formatPrice(unitCents, unitCurrency, language)}</Typography>
                <SuggestionDescription product={product} />
              </Box>
              <Button variant="outlined" type="button" aria-label={`${t.checkout.addItem}: ${product.title}`}
                onClick={() => changeLines([...cartLines, line])}>{t.checkout.addItem}</Button>
            </CheckoutAddOn>
          ))}
        </Stack>
      )}
    </Stack>
  );
  return (
    <CheckoutLayout summary={summary} footer={socialFooter} onSubmit={submit} disabled={pending} payDisabled={payDisabled}>
      {returnUrl === null ? null : <MuiLink href={returnUrl} sx={{ alignSelf: 'flex-start' }}>{t.checkout.backToShop}</MuiLink>}
      <Typography variant="h2">{t.checkout.contactTitle}</Typography>
      <FormControl fullWidth>
        <FormLabel htmlFor="checkout-email">{t.checkout.emailLabel}</FormLabel>
        <OutlinedInput
          id="checkout-email"
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            couponValidation.reset();
          }}
          autoComplete="email"
          required
        />
      </FormControl>
      <MarketingConsentFields
        consents={marketingConsents}
        selected={marketingConsentDefinitionIds}
        onChange={(definitionId, checked) => setMarketingConsentDefinitionIds((current) =>
          checked ? [...current, definitionId] : current.filter((id) => id !== definitionId))}
      />
      {shippingRequired && currency !== null ? (
        <DeliveryStep
          layout="cards"
          rates={shippingRates}
          unlockedRateIds={unlockedRateIds}
          productsTotalCents={subtotalCents}
          productsPayableCents={productsPayableCents}
          state={checkoutState}
          dispatch={dispatchCheckout}
          checkLocker={checkLocker}
          currency={currency}
          language={language}
          geowidget={paymentConfig.data.inpostGeowidgetWithheld ? { status: 'withheld_for_staff' } : geowidgetAccess({
            token: paymentConfig.data.inpostGeowidgetToken,
            staffSession: paymentConfig.data.canTest,
            testMode: testEnabled,
          })}
          furgonetkaMap={!testEnabled && paymentConfig.data.stripeConfigured && !paymentConfig.data.canTest && !mapIdentity.isPending
            && mapIdentity.data?.impersonation == null && mapIdentity.data?.tenant?.staffRole == null ? paymentConfig.data.furgonetkaMap : undefined}
          disabled={pending}
        />
      ) : null}
      {shippingRequired && payableCents > 0 && stripeConfigured ? <FinePrint>{t.checkout.hostedAddressHint}</FinePrint> : null}
      <Typography variant="h2">{t.checkout.paymentTitle}</Typography>
      {paymentConfig.data.canTest && (paymentConfig.data.testConfigured || testEnabled) ? <StripeTestModeControls
        testConfigured={paymentConfig.data.testConfigured}
        testEnabled={testEnabled}
        disabled={testSession.isPending || checkoutSession.isPending}
        onChange={(enabled) => testSession.mutate({ enabled })}
        error={testSession.error}
      /> : null}
      <InvoiceFields invoice={invoice} />
      {consentRequired ? <TermsConsentField legal={legal} checked={termsAccepted} onChange={setTermsAccepted} /> : null}
      <EmberCtaButton
        type="submit"
        variant="contained"
        fullWidth
        data-testid="checkout-pay-cta"
        aria-describedby={payReason === null ? undefined : payReasonId}
        disabled={payDisabled}
      >
        {currency === null ? t.checkout.cartPay : payableCents === 0
          ? pending ? t.checkout.freePending : t.checkout.freeIdle({ price: formatPrice(payableCents, currency, language) })
          : pending ? t.checkout.payPending : t.checkout.payIdle({ price: formatPrice(payableCents, currency, language) })}
      </EmberCtaButton>
      {payReason === null ? null : (
        <Typography id={payReasonId} variant="body2" color="text.secondary" data-testid="cart-pay-reason">{payReason}</Typography>
      )}
      {currency !== null && payableCents > 0 && !stripeConfigured ? <Alert severity="error">{t.checkout.paymentUnavailable}</Alert> : null}
      {checkoutSession.isError && !lockerRefusalError(checkoutSession.error) ? <Alert severity="error">{sessionError(checkoutSession.error)}</Alert> : null}
    </CheckoutLayout>
  );
};

const CartCheckout = () => {
  const t = useTranslations();
  const [status, setStatus] = useState(() => new URLSearchParams(window.location.search).get('status'));
  const [initialLines] = useState(() => parseCartLinesParam(new URLSearchParams(window.location.search).get(CART_LINES_PARAM)));
  const productIds = useMemo(() => initialLines?.map((line) => line.productId) ?? [], [initialLines]);

  if (!currencyParameterSchema.safeParse(new URLSearchParams(window.location.search).getAll('currency')).success) return <CartNotice title={t.checkout.cartInvalidTitle} body={t.checkout.invalidCurrency} />;
  if (status === 'cancelled') {
    return <CartCancelled onRetry={() => {
      const search = new URLSearchParams(window.location.search);
      const retryParams = attributionToSearchParams(attributionFromSearchParams(search));
      const code = search.get('code');
      if (code !== null && code !== '') retryParams.set('code', code);
      const currencyParam = search.get('currency');
      if (currencyParam !== null && currencyParam !== '') retryParams.set('currency', currencyParam);
      const returnParam = search.get(CHECKOUT_RETURN_PARAM);
      if (returnParam !== null) retryParams.set(CHECKOUT_RETURN_PARAM, returnParam);
      const query = [`${CART_LINES_PARAM}=${encodeURIComponent(search.get(CART_LINES_PARAM) ?? '')}`, retryParams.toString()].filter((part) => part !== '').join('&');
      window.history.replaceState(null, '', `${window.location.pathname}?${query}`);
      setStatus(null);
    }} />;
  }

  if (initialLines === null) return <CartNotice title={t.checkout.cartInvalidTitle} body={t.checkout.cartInvalidBody} />;

  return <CartOffers productIds={productIds} loaded={[]} render={(offers) => <CartCheckoutForm initialLines={initialLines} offers={offers} />} />;
};

export const CartCheckoutPage = () =>
  new URLSearchParams(window.location.search).get('status') === 'success'
    ? <CheckoutPage productRef="" />
    : <CartCheckout />;
