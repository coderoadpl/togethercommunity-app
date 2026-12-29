import { lazy, Suspense, useContext, useLayoutEffect, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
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
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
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
import { storefrontCartStockReturn } from '#core/domain/storefront-cart-lines.js';
import { ApiError } from '#core/client/index.js';
import type { PublicOfferOutput } from '#core/contract/index.js';

import { actions } from '../../api.js';
import { HostStorefrontContext, HostSurfaceOriginsContext, useHostSession } from '../../host-surfaces.js';
import { BrandMark, TenantSocialLinks } from '../../branding.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { StatusView } from '../../components/layout/StatusView.js';
import { CheckoutPayBar, CheckoutPriceBreakdown } from '../../components/ui/CheckoutStepParts.js';
import { Cover } from '../../components/ui/Cover.js';
import { hasGalleryImages, ProductGalleryThumb } from '../../components/ui/ProductGallery.js';
import { TermsConsentField } from '../../components/ui/TermsConsentField.js';
import { localizeError, useLanguage, useTranslations } from '../../i18n/index.js';
import { useSurfaceLink } from '../../host-surfaces.js';
import { formatPrice } from '../../lib/format.js';
import { CardTitle, CartStockNote, CheckoutAddOn, CheckoutLineTitle, CheckoutThumb, CheckoutTitle, DataValue, FinePrint } from '../../theme.js';
import { useSuppressGlobalChrome } from '../../components/ui/app-chrome.js';
import { CheckoutLayout } from './CheckoutLayout.js';
import { CheckoutPage } from './CheckoutPage.js';
import { checkoutModeChanged, checkoutRefusal, checkoutSessionError, completeEmail, deliverySummary, lockerRefusalError, CouponField, InvoiceFields, MarketingConsentFields, StripeTestModeControls, useInvoiceFields } from './CheckoutFormParts.js';
import { DeliveryStep } from './DeliveryStep.js';
import { useCouponShipping } from './use-coupon-shipping.js';
import { ProductSafetyInfo } from './ProductSafetyInfo.js';
import { chosenShippingRate, createCheckoutState, geowidgetAccess, lockerRefusal, reduceCheckoutState, selectDelivery } from './index.web.js';
import { useLockerCheck, useLockerHold } from './use-locker-check.js';
import { useInlineCheckoutAttempt } from './use-inline-checkout-attempt.js';
import { usePaymentRedirect } from './use-payment-redirect.js';
import { CheckoutSubmissionNotice } from './CheckoutSubmissionNotice.js';
const LazyInlineStripePayment = lazy(() => import('./InlineStripePayment.js').then(({ InlineStripePayment }) => ({ default: InlineStripePayment })));

type Translations = ReturnType<typeof useTranslations>;
type OfferProduct = PublicOfferOutput['products'][number];
type ProductOffer = { productId: string; offer: UseQueryResult<PublicOfferOutput> };
type SessionStock = { version: number | undefined; cartKey: string; products: ReadonlyMap<string, OfferProduct> };
const OFFER_REFRESH_TIMEOUT_MS = 10_000;
const availableOfferData = (source: UseQueryResult<PublicOfferOutput>) => source.isError && source.error instanceof ApiError && source.error.appError.code === 'not_found' ? undefined : source.data;
const newestOffer = (data: readonly PublicOfferOutput[]) => data.reduce<PublicOfferOutput | undefined>((latest, offer) =>
  latest === undefined || offer.contentVersion > latest.contentVersion ? offer : latest, undefined);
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

const useStorefrontCartStockReturn = (returnUrl: string | null, handedOver: readonly CartLine[]) => {
  const storefront = useContext(HostStorefrontContext);
  const storefrontOrigin = useContext(HostSurfaceOriginsContext)?.storefront;
  return (refusal: unknown): string | null => {
    const refused = soldOutDetailsSchema.safeParse(refusal).data;
    if (storefront?.mode !== 'builtin' || storefrontOrigin === undefined || refused === undefined) return null;
    if (!handedOver.some((line) => line.productId === refused.productId)) return null;
    return storefrontCartStockReturn({ returnUrl, storefrontOrigin, productId: refused.productId });
  };
};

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
  const login = useSurfaceLink()('/login');
  return (
    <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow}>
      <StatusView surface={false} state={{
        kind: 'not-found',
        title,
        heading: 'h1',
        align: 'start',
        body,
        action: login === null ? null : <Button component={Link} to={login} variant="contained">{t.checkout.goToLogin}</Button>,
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

const cartLineAreas = (stepper: boolean) => stepper
  ? {
    xs: '"cover info amount" "controls controls remove" "note note note"',
    sm: '"cover info amount" "cover controls remove" "cover note note"',
  }
  : '"cover info amount" "cover note remove"';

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
        gridTemplateColumns: '3.75rem minmax(0, 1fr) auto',
        gridTemplateAreas: cartLineAreas(stepper),
        columnGap: '0.75rem',
        rowGap: stepper ? 0 : '0.35rem',
      }}>
        <CheckoutThumb sx={{ gridArea: 'cover' }}>
          {hasGalleryImages(product.images)
            ? <ProductGalleryThumb coverUrl={product.coverUrl} images={product.images} title={product.title} testId={`cart-line-gallery-${item.productId}`} />
            : <Cover src={product.coverUrl} title={product.title} alt={product.title} />}
          <output aria-hidden="true">{quantity}</output>
        </CheckoutThumb>
        <Stack useFlexGap spacing="0.35rem" sx={{ gridArea: 'info', minWidth: 0 }}>
          <CheckoutLineTitle component="h2">{product.title}</CheckoutLineTitle>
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
            justifySelf: 'end',
            justifyContent: 'flex-end',
            px: 0,
            minWidth: '2.75rem',
          }}>
          {t.checkout.cartRemoveLine}
        </Button>
        {note === null ? null : (
          <Note component="p" variant="caption" sx={{ gridArea: 'note', alignSelf: 'start', mt: stepper ? '-0.25rem' : 0 }}>{note}</Note>
        )}
        <Box sx={{ gridArea: 'amount', alignSelf: 'start', justifySelf: 'end' }}>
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
  const queryClient = useQueryClient();
  const catalogue = useQuery(actions.publicOffer);
  const [latestOffer, setLatestOffer] = useState<PublicOfferOutput>();
  const [lines, setLines] = useState(initialLines);
  const [sessionStock, setSessionStock] = useState<SessionStock | null>(null);
  const sourceRefreshCount = useRef(0);
  const sourceRefreshTimers = useRef(new Set<number>());
  useLayoutEffect(() => {
    const timers = sourceRefreshTimers.current;
    return () => {
      for (const timeout of timers) window.clearTimeout(timeout);
      timers.clear();
    };
  }, []);
  const [sourceRefreshPending, setSourceRefreshPending] = useState(false);
  const [sourceRefreshError, setSourceRefreshError] = useState<unknown>(null);
  const paymentConfig = useQuery(actions.publicPaymentConfig);
  const mapIdentity = useHostSession({ enabled: paymentConfig.data?.furgonetkaMap !== undefined });
  const testSession = useMutation({
    ...actions.stripeTestSession,
    onSuccess: async () => { await paymentConfig.refetch(); },
  });
  const testEnabled = paymentConfig.data?.testEnabled === true;
  const stripeConfigured = testEnabled ? paymentConfig.data?.testConfigured === true : paymentConfig.data?.stripeConfigured === true;
  const [email, setEmail] = useState('');
  const invoice = useInvoiceFields();
  const search = new URLSearchParams(window.location.search);
  const requestedCurrency = currencyParameterSchema.safeParse(search.getAll('currency')).data;
  const initialCouponCode = search.get('code') ?? '';
  const requestedReturn = search.get(CHECKOUT_RETURN_PARAM);
  const returnUrl = resolveHostedCheckoutReturnUrl(requestedReturn, paymentConfig.data?.checkoutReturnOrigins ?? []);
  const stockReturn = useStorefrontCartStockReturn(returnUrl === null ? null : requestedReturn, initialLines);
  const [checkoutState, dispatchCheckout] = useReducer(reduceCheckoutState, initialCouponCode, createCheckoutState);
  const checkLocker = useLockerCheck(checkoutState, dispatchCheckout);
  const { couponVisible, couponCode } = checkoutState;
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [marketingConsentDefinitionIds, setMarketingConsentDefinitionIds] = useState<string[]>([]);
  const [walletTarget, setWalletTarget] = useState<HTMLDivElement | null>(null);
  const inlineConfirm = useRef<(() => Promise<void>) | null>(null);
  const inlineSessionRequestKey = useRef<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const inline = useInlineCheckoutAttempt();

  const sourceForProduct = (productId: string) => offers.find((entry) => entry.productId === productId)?.offer ?? catalogue;
  const offerEntriesForLines = (lineList: readonly CartLine[]) => [...new Map(lineList.map(({ productId }) => {
    const source = sourceForProduct(productId);
    const descriptor = offers.some((entry) => entry.productId === productId) ? actions.checkoutOffer(productId) : actions.publicOffer;
    return [source, { source, descriptor }] as const;
  })).values()];
  const cartOfferEntries = offerEntriesForLines(lines);
  const cartSources = cartOfferEntries.map(({ source }) => source);
  const offerSources = [...offers.map(({ offer }) => offer), catalogue];
  const observedOffer = newestOffer([
    ...[...cartSources, ...offerSources].flatMap((source) => source.isSuccess ? [source.data] : []),
    ...(latestOffer === undefined ? [] : [latestOffer]),
  ]);
  useLayoutEffect(() => {
    if (observedOffer !== undefined && observedOffer !== latestOffer) setLatestOffer(observedOffer);
  }, [latestOffer, observedOffer]);
  const offersAligned = cartSources.every((source) => source.data?.contentVersion === observedOffer?.contentVersion);
  const offerSnapshot = JSON.stringify({ version: observedOffer?.contentVersion, tenant: observedOffer?.tenant });
  const offersStillCurrent = () => {
    if (sourceRefreshCount.current > 0) return false;
    const sourceState = (productId?: string) => queryClient.getQueryState<PublicOfferOutput>(
      (productId === undefined ? actions.publicOffer : actions.checkoutOffer(productId)).queryKey,
    );
    const allStates = [...offers.map(({ productId }) => sourceState(productId)), sourceState()];
    const currentStates = lines.map(({ productId }) => sourceState(offers.some((entry) => entry.productId === productId) ? productId : undefined));
    const currentOffer = newestOffer([
      ...[...currentStates, ...allStates].flatMap((state) => state?.status === 'success' && state.data !== undefined ? [state.data] : []),
      ...(latestOffer === undefined ? [] : [latestOffer]),
    ]);
    return currentStates.every((state) => state?.status === 'success' && state.fetchStatus === 'idle' && state.data?.contentVersion === currentOffer?.contentVersion) &&
      offerSnapshot === JSON.stringify({ version: currentOffer?.contentVersion, tenant: currentOffer?.tenant });
  };
  const catalogueData = availableOfferData(catalogue);
  const productsById = new Map(offers.flatMap(({ productId, offer }) => {
    const product = availableOfferData(offer)?.products.find((candidate) => candidate.id === productId);
    return product === undefined ? [] : [[productId, product] as const];
  }));
  for (const product of catalogueData?.products ?? []) {
    if (!initialLines.some((line) => line.productId === product.id)) productsById.set(product.id, product);
  }
  if (sessionStock !== null && sessionStock.version === observedOffer?.contentVersion && sessionStock.cartKey === formatCartLinesParam(lines)) {
    for (const [productId, product] of productsById) {
      const submitted = sessionStock.products.get(productId);
      if (submitted !== undefined) productsById.set(productId, { ...product, stock: submitted.stock, maxQuantity: submitted.maxQuantity });
    }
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
  const selectedShippingRate = chosenShippingRate(checkoutState, shippingRates);
  const deliveryRate = delivery.status === 'ready' ? shippingRates.find((rate) => rate.id === delivery.shipping.rateId) : undefined;
  const shipping = delivery.status === 'ready' ? { shipping: delivery.shipping } : {};
  const marketingConsents = [...new Map(readyItems.flatMap((item) => item.product.marketingConsents)
    .map((definition) => [definition.definitionId, definition] as const)).values()];
  const tenant = observedOffer?.tenant;
  const legal = tenant?.legal ?? null;
  const consentRequired = legal !== null && (legal.termsUrl !== null || legal.privacyUrl !== null);
  const consent = consentRequired ? { termsAccepted } : {};

  const paymentRedirect = usePaymentRedirect(() => { inlineSessionRequestKey.current = null; setSessionStock(null); });
  const checkoutSession = useMutation({
    ...actions.createCartCheckoutSession,
    onSuccess: (data) => {
      if (data.clientSecret !== undefined) inline.markSessionHeld();
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (checkoutModeChanged(error)) void paymentConfig.refetch();
      if (['Coupon cannot be applied', 'The selected delivery option is not available', 'An email is required to validate this coupon'].includes(error.appError.message)) couponValidation.reset();
      if (error.appError.code === 'sold_out') {
        const storefrontCartAddress = stockReturn(error.appError.details);
        if (storefrontCartAddress !== null) {
          window.location.assign(storefrontCartAddress);
          return;
        }
        for (const source of new Set(cartSources)) void source.refetch();
      }
    },
  });
  const refreshOfferEntries = (entries: ReturnType<typeof offerEntriesForLines>) => {
    if (entries.length === 0) return;
    sourceRefreshCount.current += 1;
    setSourceRefreshPending(true);
    setSourceRefreshError(null);
    let timeout: number | undefined;
    const request = Promise.all(entries.map(({ source }) => source.refetch()));
    const deadline = new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => {
        for (const { descriptor } of entries) void queryClient.cancelQueries({ ...descriptor, exact: true });
        reject(new Error('Offer refresh timed out'));
      }, OFFER_REFRESH_TIMEOUT_MS);
      sourceRefreshTimers.current.add(timeout);
    });
    void Promise.race([request, deadline]).catch((error: unknown) => {
      setSourceRefreshError(error);
    }).finally(() => {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
        sourceRefreshTimers.current.delete(timeout);
      }
      sourceRefreshCount.current -= 1;
      setSourceRefreshPending(sourceRefreshCount.current > 0);
    });
  };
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

  const productsPayableCents = appliedCoupon?.breakdown.finalCents ?? subtotalCents;
  const deliveryCents = deliveryRate === undefined ? 0 : effectiveShippingCents(deliveryRate, subtotalCents, productsPayableCents);
  const payableCents = productsPayableCents + deliveryCents;

  const publishableKey = paymentConfig.data?.stripePublishableKey;
  const expectedMode = testEnabled ? 'test' as const : 'live' as const;
  const inlineOffered = payableCents > 0 && stripeConfigured && !shippingRequired && typeof publishableKey === 'string' &&
    publishableKey.startsWith(`pk_${expectedMode}_`);
  const inlineAvailable = inlineOffered && !inline.unavailable;
  const checkoutRequest = () => ({
    lines: cartLines,
    ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }),
    ...(inlineAvailable ? { inline: true as const, inlinePublishableKey: publishableKey } : {}),
    expectedMode,
    ...inline.attemptFields(inlineAvailable, expectedMode),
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
    if (inlineSessionRequestKey.current !== null || !offersStillCurrent()) return;
    const code = checkoutState.pickupPointCode;
    paymentRedirect.forget();
    inlineSessionRequestKey.current = checkoutRequestKey;
    setSessionStock({ version: observedOffer?.contentVersion, cartKey: formatCartLinesParam(lines), products: new Map(readyItems.map(({ productId, product }) => [productId, product])) });
    checkoutSession.mutate(checkoutRequest(), {
      onSuccess: (data) => {
        if (inlineSessionRequestKey.current !== checkoutRequestKey) return;
        if (data.url !== undefined) paymentRedirect.leaveFor(data.url, { freeOrder: data.free === true });
        else setInlineError(null);
      },
      onError: (error) => {
        if (inlineSessionRequestKey.current === checkoutRequestKey) {
          inlineSessionRequestKey.current = null;
          setSessionStock(null);
        }
        if (error instanceof ApiError && error.appError.code === 'locker_phone_invalid') {
          dispatchCheckout({ type: 'lockerPhoneValidationFailed', phone: checkoutState.lockerPhone });
        }
        const refusal = error instanceof ApiError ? lockerRefusal(code, error.appError.details) : null;
        if (refusal !== null) dispatchCheckout({ type: 'lockerCheckChanged', check: refusal });
      },
    });
  };
  const checkoutRequestKey = JSON.stringify({ offerSnapshot, request: checkoutRequest(), currency, prices: readyItems.map(({ unitCents, product }) => [unitCents, product.prices]), payableCents, testEnabled, stripeConfigured, publishableKey, changingMode: testSession.isPending });
  const inlineSessionMatches = checkoutSession.data?.clientSecret !== undefined && inlineSessionRequestKey.current === checkoutRequestKey;
  const inlineClientSecret = inlineSessionMatches ? checkoutSession.data?.clientSecret : undefined;
  const resumePaymentUrl = inlineSessionRequestKey.current === checkoutRequestKey ? paymentRedirect.hostedUrl : null;
  useLayoutEffect(() => {
    if (inline.confirming || inlineSessionRequestKey.current === null || inlineSessionRequestKey.current === checkoutRequestKey) return;
    inlineSessionRequestKey.current = null;
    inlineConfirm.current = null;
    setSessionStock(null);
    if (checkoutSession.data?.clientSecret !== undefined) {
      inline.retire(checkoutSession.data.inlineGeneration);
      checkoutSession.reset();
    }
    setInlineError(null);
  }, [checkoutRequestKey, checkoutSession, inline]);
  const refreshingOffers = sourceRefreshPending || cartSources.some((source) => source.fetchStatus !== 'idle');
  const checkoutReady = offersAligned && !refreshingOffers && paymentConfig.isSuccess && cartSources.every((source) => source.isSuccess) &&
    allReady && currency !== null && delivery.status !== 'incomplete' && !testSession.isPending &&
    !checkoutSession.isPending && !inline.confirming && !couponResolving && !(testEnabled && payableCents === 0) &&
    (payableCents === 0 || stripeConfigured);
  const lockerHold = useLockerHold({
    state: checkoutState,
    delivery,
    checkLocker,
    ready: checkoutReady,
    requestKey: JSON.stringify({ offerSnapshot, payableCents, currency, testEnabled, stripeConfigured, request: checkoutRequest() }),
    proceed: startCheckout,
  });

  const changeLines = (next: readonly CartLine[]) => {
    if (inline.confirming) return;
    const nextEntries = offerEntriesForLines(next);
    if (nextEntries.some(({ source }) => !cartSources.includes(source))) refreshOfferEntries(nextEntries);
    const remainingConsents = new Set(next.flatMap((line) => productsById.get(line.productId)?.marketingConsents.map((entry) => entry.definitionId) ?? []));
    setMarketingConsentDefinitionIds((ids) => ids.filter((id) => remainingConsents.has(id)));
    setLines(next);
    setSessionStock(null);
    couponValidation.reset();
    inlineSessionRequestKey.current = null;
    inlineConfirm.current = null;
    setInlineError(null);
    inline.retire(checkoutSession.data?.inlineGeneration);
    checkoutSession.reset();
  };

  const loading = cartSources.some((source) => source.isPending) || paymentConfig.isPending;
  const failedOffer = cartSources.find((source) => source.isError && !(source.error instanceof ApiError && source.error.appError.code === 'not_found'));
  const socialLinks = tenant?.socialLinks ?? [];
  const socialFooter = socialLinks.length > 0 ? <TenantSocialLinks links={socialLinks} /> : undefined;

  if (paymentRedirect.submittedUrl !== null) return <CheckoutSubmissionNotice url={paymentRedirect.submittedUrl} footer={socialFooter} />;

  if (loading) {
    return (
      <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow} footer={socialFooter} width="wide">
        <StatusView state={{ kind: 'loading', label: t.checkout.loading }} />
      </FocusCard>
    );
  }

  if (sourceRefreshError !== null || failedOffer !== undefined || paymentConfig.isError) {
    return (
      <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.checkoutEyebrow} footer={socialFooter} width="wide">
        <StatusView state={{
          kind: 'error',
          message: localizeError(sourceRefreshError ?? failedOffer?.error ?? paymentConfig.error, t),
          retry: {
            label: t.common.retry,
            onRetry: () => {
              setSourceRefreshError(null);
              refreshOfferEntries(cartOfferEntries);
              void paymentConfig.refetch();
            },
          },
        }} />
      </FocusCard>
    );
  }

  if (items.length === 0) return <CartNotice title={t.checkout.cartEmptyTitle} body={t.checkout.cartEmptyBody} />;

  const suggestions = !allReady || currency === null ? [] : (catalogueData?.products ?? []).flatMap((product) => {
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
          amount: deliverySummary(delivery, money(deliveryCents), t),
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
  const pending = sourceRefreshPending || checkoutSession.isPending || lockerHold.holding || inline.confirming;

  const payReason = blockedByLines ? t.checkout.cartPayBlockedLines
    : delivery.status !== 'incomplete' ? null
      : delivery.missing === 'rate' ? t.checkout.payBlockedDelivery
        : delivery.missing === 'pickup_point' ? selectedShippingRate?.pickupPoint === 'furgonetka_point' ? t.checkout.payBlockedFurgonetkaPoint : t.checkout.payBlockedLocker
          : delivery.missing === 'locker_phone' ? t.checkout.payBlockedLockerPhone
            : t.checkout.payBlockedLockerRejected;

  const payDisabled = !checkoutReady || lockerHold.holding;
  const hosted = stripeConfigured && payableCents > 0 && allReady && currency !== null;
  const price = currency === null ? '—' : formatPrice(payableCents, currency, language);
  const payLabel = refreshingOffers ? t.checkout.loading : resumePaymentUrl !== null ? t.checkout.continuePayment : inlineSessionMatches ? inline.confirming ? t.checkout.payPending : t.checkout.payIdle({ price }) : inlineAvailable && checkoutSession.isPending ? t.checkout.inlineLoading : currency === null ? t.checkout.cartPay : payableCents === 0
    ? pending ? t.checkout.freePending : t.checkout.freeIdle({ price })
    : pending ? t.checkout.payPending : hosted ? t.checkout.goToPayment({ price }) : t.checkout.payIdle({ price });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (payDisabled || !offersStillCurrent()) return;
    if (resumePaymentUrl !== null) {
      paymentRedirect.leaveFor(resumePaymentUrl);
      return;
    }
    if (inlineSessionMatches) {
      if (inlineConfirm.current === null) setInlineError(t.checkout.inlineLoading);
      else void inlineConfirm.current();
      return;
    }
    if (inlineSessionRequestKey.current === null) lockerHold.submit();
  };
  const summary = (
    <Stack useFlexGap spacing="1.125rem">
      <CheckoutTitle variant="h1">{t.checkout.cartTitle}</CheckoutTitle>
      {offersAligned ? null : <Alert severity="warning" action={
        <Button type="button" color="inherit" disabled={refreshingOffers} onClick={() => refreshOfferEntries(cartOfferEntries)}>{t.common.retry}</Button>
      }>{t.checkout.cartOfferChanged}</Alert>}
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
      <Stack useFlexGap spacing="1.25rem" data-testid="cart-lines">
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
              <Button variant="outlined" type="button" aria-label={t.checkout.addItemFor({ title: product.title })}
                onClick={() => changeLines([...cartLines, line])}>{t.checkout.addItem}</Button>
            </CheckoutAddOn>
          ))}
        </Stack>
      )}
    </Stack>
  );
  return (
    <CheckoutLayout
      summary={summary}
      summaryTotal={allReady ? price : '—'}
      summaryNeedsAttention={blockedByLines || currency === null || readyItems.some((item) => item.quantityLowered) || couponValidation.isError}
      footer={socialFooter}
      onSubmit={submit}
      disabled={pending}
      payDisabled={payDisabled}
    >
      {returnUrl === null ? null : <MuiLink href={returnUrl} sx={{ alignSelf: 'flex-start' }}>{t.checkout.backToShop}</MuiLink>}
      {inlineClientSecret === undefined ? null : <div ref={setWalletTarget} />}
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
          furgonetkaMap={!testEnabled && paymentConfig.data.stripeConfigured && !paymentConfig.data.canTest && !mapIdentity.pending
            && mapIdentity.data?.impersonation == null && mapIdentity.data?.tenant?.staffRole == null ? paymentConfig.data.furgonetkaMap : undefined}
          disabled={pending}
        />
      ) : null}
      <Typography variant="h2">{t.checkout.paymentTitle}</Typography>
      {paymentConfig.data.canTest && (paymentConfig.data.testConfigured || testEnabled) ? <StripeTestModeControls
        testConfigured={paymentConfig.data.testConfigured}
        testEnabled={testEnabled}
        disabled={testSession.isPending || checkoutSession.isPending || inline.confirming}
        onChange={(enabled) => testSession.mutate({ enabled })}
        error={testSession.error}
      /> : null}
      <InvoiceFields invoice={invoice} />
      {consentRequired ? <TermsConsentField legal={legal} checked={termsAccepted} onChange={setTermsAccepted} /> : null}
      {inlineClientSecret !== undefined && typeof publishableKey === 'string' && walletTarget !== null ? (
        <Suspense fallback={<Typography role="status">{t.checkout.inlineLoading}</Typography>}>
          <LazyInlineStripePayment
            key={inlineClientSecret}
            clientSecret={inlineClientSecret}
            publishableKey={publishableKey}
            walletTarget={walletTarget}
            payableCents={payableCents}
            currency={currency ?? ''}
            testEnabled={testEnabled}
            verifyConfig={async () => {
              const fresh = await paymentConfig.refetch();
              return fresh.isSuccess && fresh.data.testEnabled === testEnabled && fresh.data.stripePublishableKey === publishableKey;
            }}
            lock={inline.lock}
            onUnavailable={inline.fallBack}
            onConfirmReady={(confirm) => { inlineConfirm.current = confirm; }}
            onError={setInlineError}
          />
        </Suspense>
      ) : null}
      <CheckoutPayBar
        testId="checkout-pay-cta"
        label={payLabel}
        disabled={payDisabled}
        reason={payReason === null ? null : <span data-testid="cart-pay-reason">{payReason}</span>}
        note={!inlineAvailable && payReason === null && hosted && !payDisabled ? t.checkout.nextStep({ email: false, address: shippingRequired, terms: false }) : null}
      />
      {currency !== null && payableCents > 0 && !stripeConfigured ? <Alert severity="error">{t.checkout.paymentUnavailable}</Alert> : null}
      {inline.unavailable && inlineOffered ? <Alert severity="info">{t.checkout.inlineUnavailable}</Alert> : null}
      {inlineError === null ? null : <Alert severity="error">{inlineError}</Alert>}
      {lockerHold.failed ? <Alert severity="error">{t.errors.messageUnknown}</Alert> : null}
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
