import { MetaCapiConsent } from './MetaCapiConsent.js';
import { CheckoutAnalytics } from './CheckoutAnalytics.js';
import { checkoutModeChanged, checkoutSessionError, completeEmail, deliverySummary, lockerRefusalError, CouponInputs, couponNeedsEmail, CouponTestModeNote, InvoiceFields, MarketingConsentFields, StripeTestModeControls, useInvoiceFields } from './CheckoutFormParts.js';
import { CheckoutLayout } from './CheckoutLayout.js';
import { Cover } from '../../components/ui/Cover.js';
import { DeliveryStep } from './DeliveryStep.js';
import { useCouponShipping } from './use-coupon-shipping.js';
import { PersonalizationField, usePersonalizations } from './PersonalizationField.js';
import { ProductVariantChips } from './ProductSafetyInfo.js';
import { ProductSafetySummary } from './ProductSafetySummary.js';
import { lazy, Suspense, useLayoutEffect, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  AlertTitle,
  Button,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Link as MuiLink,
  LinearProgress,
  OutlinedInput,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { attributionFromSearchParams, attributionToSearchParams, CHECKOUT_RETURN_PARAM, CHECKOUT_TERMS_ON_PAGE, CHECKOUT_TERMS_PARAM, checkoutReturnLink, effectiveShippingCents, splitProductGross, formatSalesLinkVariantParam, isStripeTermsUrlMissing, resolveHostedCheckoutReturnUrl, resolveSellableOneTimePrice, SALES_LINK_VARIANT_PARAM, SUPPORTED_CURRENCIES, currencyParameterSchema, supportedCurrencySchema } from '#core/domain/index.js';
import { ApiError } from '#core/client/index.js';

import { actions } from '../../api.js';
import { useHostSession } from '../../host-surfaces.js';
import { BrandMark, TenantSocialLinks } from '../../branding.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { StatusView } from '../../components/layout/StatusView.js';
import { CheckoutDisclosureRow, CheckoutPayBar, CheckoutPriceBreakdown, CheckoutSummaryRow } from '../../components/ui/CheckoutStepParts.js';
import { useSuppressGlobalChrome } from '../../components/ui/app-chrome.js';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher.js';
import { OfferLines } from '../../components/ui/OfferLines.js';
import { PostContent } from '../../components/ui/PostContent.js';
import { hasGalleryImages, ProductGallery } from '../../components/ui/ProductGallery.js';
import { RichTextContent } from '../../components/ui/RichTextContent.js';
import { TermsConsentField } from '../../components/ui/TermsConsentField.js';
import { localizeError, useLanguage, useTranslations } from '../../i18n/index.js';
import { useSurfaceLink } from '../../host-surfaces.js';
import { formatOfferPrice, formatPrice } from '../../lib/format.js';
import {
  CardTitle,
  CheckoutLineTitle,
  CheckoutThumb,
  CheckoutNoWrap,
  CheckoutPriceOption,
  CheckoutTitle,
  CheckoutVariantGroup,
  FinePrint,
} from '../../theme.js';
import { createCheckoutState, geowidgetAccess, lockerRefusal, reduceCheckoutState, selectDelivery } from './index.web.js';
import { useLockerCheck, useLockerHold } from './use-locker-check.js';
import { useInlineCheckoutAttempt } from './use-inline-checkout-attempt.js';
import { usePaymentRedirect } from './use-payment-redirect.js';
import { CheckoutSubmissionNotice } from './CheckoutSubmissionNotice.js';
import { useCheckoutTestToken } from './use-checkout-test-token.js';
const LazyInlineStripePayment = lazy(() => import('./InlineStripePayment.js').then(({ InlineStripePayment }) => ({ default: InlineStripePayment })));

type OfferPrice = {
  id: string;
  kind: 'one_time' | 'recurring';
  interval: 'day' | 'week' | 'month' | 'year' | null;
  amountCents: number;
  currency: string;
};

const stripeTermsRefused = (error: unknown): boolean =>
  error instanceof ApiError && isStripeTermsUrlMissing(error.appError);

const priceLabel = (
  price: OfferPrice,
  formattedPrice: string,
  t: ReturnType<typeof useTranslations>,
): string => {
  if (price.kind === 'one_time') return t.checkout.buyPrice({ price: formattedPrice });
  if (price.interval === 'year') return t.checkout.subscribeYearlyPrice({ price: formattedPrice });
  return t.checkout.subscribeMonthlyPrice({ price: formattedPrice });
};

const CheckoutEmailField = ({ value, onChange, hint, required, optional = false }: {
  optional?: boolean;
  value: string;
  onChange: (value: string) => void;
  hint: string;
  required: boolean;
}) => {
  const t = useTranslations();
  const hintId = useId();
  return (
    <FormControl fullWidth>
      <FormLabel htmlFor="checkout-email">{optional ? t.checkout.optionalEmail : t.checkout.emailLabel}</FormLabel>
      <OutlinedInput
        id="checkout-email"
        type="email"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="email"
        required={required}
        inputProps={{ 'aria-describedby': hintId }}
      />
      <FormHelperText id={hintId} sx={{ mx: 0 }}>{hint}</FormHelperText>
    </FormControl>
  );
};

const TermsFallbackLead = ({ line, children }: { line: string | null; children: ReactNode }) => {
  const leadRef = useRef<HTMLDivElement>(null);
  const leading = line !== null;
  useEffect(() => {
    if (!leading) return;
    const control = leadRef.current?.querySelector('input');
    if (control == null) return;
    control.scrollIntoView({ block: 'center' });
    control.focus({ preventScroll: true });
  }, [leading]);
  if (line === null) return children;
  return (
    <Stack ref={leadRef} useFlexGap spacing="0.5rem">
      <Typography role="alert" variant="body2" data-testid="checkout-terms-fallback-line">{line}</Typography>
      {children}
    </Stack>
  );
};

export const CheckoutPage = ({ productRef: routeProductRef, salesLinkSlug }: { productRef: string; salesLinkSlug?: string }) => {
  const surfaceLink = useSurfaceLink();
  const loginLink = surfaceLink('/login');
  const homeLink = surfaceLink('/');
  useSuppressGlobalChrome();
  const t = useTranslations();
  const { language } = useLanguage();
  const [variant, setVariant] = useState<{ route: string; slug: string } | null>(null);
  const productRef = variant?.route === routeProductRef && window.location.pathname === `/checkout/${encodeURIComponent(variant.slug)}`
    ? variant.slug : routeProductRef;
  const search = new URLSearchParams(window.location.search);
  const currencyQuery = currencyParameterSchema.safeParse(search.getAll('currency'));
  const requestedCurrency = currencyQuery.success ? currencyQuery.data : undefined;
  const [checkoutStatus, setCheckoutStatus] = useState(() => search.get('status'));
  const statusPage = checkoutStatus === 'success' || checkoutStatus === 'cancelled';
  const singleOffer = useQuery({ ...actions.checkoutOffer(productRef), enabled: !statusPage && salesLinkSlug === undefined });
  const bundleOffer = useQuery({ ...actions.salesLinks.publicOffer(salesLinkSlug ?? '', search.getAll(SALES_LINK_VARIANT_PARAM), requestedCurrency), enabled: !statusPage && salesLinkSlug !== undefined });
  const offer = salesLinkSlug === undefined ? singleOffer : bundleOffer;
  const paymentConfig = useQuery(actions.publicPaymentConfig);
  const testToken = useCheckoutTestToken();
  const returnParam = salesLinkSlug === undefined ? search.get(CHECKOUT_RETURN_PARAM) : null;
  const returnUrl = resolveHostedCheckoutReturnUrl(returnParam, paymentConfig.data?.checkoutReturnOrigins ?? []);
  const me = useHostSession({ enabled: !statusPage });
  const signedInEmail = (me.data !== undefined && me.data.impersonation === null ? me.data.email : null) ?? paymentConfig.data?.testBuyerEmail ?? null;
  const sessionId = new URLSearchParams(window.location.search).get('session_id');
  const hasSessionId = sessionId !== null && sessionId !== '';
  const [statusDeadline, setStatusDeadline] = useState(() => Date.now() + 180_000);
  const [statusTimedOut, setStatusTimedOut] = useState(false);
  const paymentStatus = useQuery({
    ...actions.publicCheckoutSessionStatus(sessionId ?? '', language),
    enabled: (query) => checkoutStatus === 'success' && hasSessionId &&
      !statusTimedOut && (query.state.data?.status ?? 'pending') === 'pending',
    refetchInterval: (query) => (query.state.data?.status ?? 'pending') !== 'pending' || query.state.status === 'error' ||
      statusTimedOut || Date.now() >= statusDeadline ? false : 3000,
    retry: 1,
    retryDelay: 1000,
  });
  const paymentPaid = hasSessionId && paymentStatus.data?.status === 'paid';
  const soldOutRefund = hasSessionId && paymentStatus.data?.status === 'cancelled';
  const paymentSettled = paymentPaid || soldOutRefund;
  const legacyFreeReturn = sessionId !== null && /^free_[A-Za-z0-9-]{1,100}$/.test(sessionId) &&
    paymentStatus.error instanceof ApiError && paymentStatus.error.appError.code === 'validation' &&
    paymentStatus.error.appError.message === 'Invalid checkout session id';
  const unverifiedOrderReturn = !paymentSettled && (!hasSessionId || legacyFreeReturn);
  const statusRequestFailed = paymentStatus.isError && !paymentSettled && !unverifiedOrderReturn;
  const workspaceOffer = useQuery({ ...actions.publicOffer, enabled: checkoutStatus === 'success' });
  const supportUrl = workspaceOffer.data?.tenant.support.url ?? null;
  const returnTitle = useRef<HTMLHeadingElement | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const checkAgain = () => {
    const wasFailed = statusRequestFailed;
    setStatusTimedOut(false);
    setStatusDeadline(Date.now() + 180_000);
    setRechecking(true);
    if (!wasFailed) window.requestAnimationFrame(() => returnTitle.current?.focus());
    void paymentStatus.refetch().finally(() => {
      setRechecking(false);
      if (wasFailed) window.requestAnimationFrame(() => returnTitle.current?.focus());
    });
  };

  useEffect(() => {
    if (checkoutStatus !== 'success' || paymentSettled || !hasSessionId) return;
    const timeout = window.setTimeout(() => setStatusTimedOut(true), Math.max(0, statusDeadline - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [checkoutStatus, paymentSettled, statusDeadline, hasSessionId]);
  const testSession = useMutation({
    ...actions.stripeTestSession,
    onSuccess: async () => { await paymentConfig.refetch(); },
  });
  const testEnabled = paymentConfig.data?.testEnabled === true;
  const testPurchase = paymentConfig.data?.canTest === true &&
    new URLSearchParams(window.location.search).get('test_purchase') === '1';
  const stripeConfigured = testEnabled ? paymentConfig.data?.testConfigured === true : paymentConfig.data?.stripeConfigured === true;
  const [email, setEmail] = useState('');
  const invoice = useInvoiceFields();
  const initialCouponCode = new URLSearchParams(window.location.search).get('code') ?? '';
  const [checkoutState, dispatchCheckout] = useReducer(
    reduceCheckoutState,
    initialCouponCode,
    createCheckoutState,
  );
  const checkLocker = useLockerCheck(checkoutState, dispatchCheckout);
  const { couponVisible, couponCode, selectedPriceId } = checkoutState;
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [marketingConsentDefinitionIds, setMarketingConsentDefinitionIds] = useState<string[]>([]);
  const [purchaseComplete, setPurchaseComplete] = useState(false);
  const [magicLinkUrl, setMagicLinkUrl] = useState<string | null>(null);
  const [walletTarget, setWalletTarget] = useState<HTMLDivElement | null>(null);
  const inlineConfirm = useRef<(() => Promise<void>) | null>(null);
  const inlineSessionRequestKey = useRef<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const inline = useInlineCheckoutAttempt();
  const bundle = bundleOffer.data;
  const variantSelections = useMemo(() => salesLinkSlug === undefined ? [] : (bundle?.lines ?? []).flatMap((line) =>
    line.baseProductId === undefined || line.baseProductId === line.productId ? [] : [{ productId: line.baseProductId, variantProductId: line.productId }]), [bundle, salesLinkSlug]);
  const bundleVariantHref = useCallback((baseId: string, chosenId: string): string => {
    const search = new URLSearchParams(window.location.search);
    const params = attributionToSearchParams(attributionFromSearchParams(search));
    if (search.get('checkout') === 'together') params.set('checkout', 'together');
    const currency = supportedCurrencySchema.safeParse(search.get('currency')).data;
    if (currency !== undefined) params.set('currency', currency);
    const code = search.get('code');
    if (code) params.set('code', code);
    if (search.get('test_purchase') === '1') params.set('test_purchase', '1');
    for (const line of bundle?.lines ?? []) {
      const productId = line.baseProductId ?? line.productId;
      const variantProductId = productId === baseId ? chosenId : line.productId;
      if (variantProductId !== productId) params.append(SALES_LINK_VARIANT_PARAM, formatSalesLinkVariantParam({ productId, variantProductId }));
    }
    return `${window.location.pathname}?${params}`;
  }, [bundle]);
  const confirmingInline = inline.confirming;
  const changeSelection = useCallback((href: string) => {
    if (confirmingInline) return;
    window.history.replaceState(window.history.state, '', href);
    setMarketingConsentDefinitionIds([]);
    setTermsAccepted(false);
    dispatchCheckout({ type: 'priceSelected', priceId: null });
  }, [confirmingInline]);
  const renderBundleLineVariants = useCallback((line: NonNullable<typeof bundle>['lines'][number]) =>
    bundle === undefined || (line.variants?.length ?? 0) < 2 ? null : <ProductVariantChips
      productId={line.productId} variants={line.variants ?? []}
      label={t.productVariants.offerLabelFor({ title: line.name })} ariaCurrent="true"
      takenProductIds={new Set(bundle.lines.filter((other) => other.productId !== line.productId).map((other) => other.productId))}
      onSelect={(href) => changeSelection(href)}
      hrefFor={(variant) => bundleVariantHref(line.baseProductId ?? line.productId, variant.productId)}
    />, [bundle, bundleVariantHref, changeSelection, t]);
  const referencedProduct = useMemo(() => {
    const offered = singleOffer.data?.products ?? [];
    return offered.find((candidate) => candidate.id === productRef) ?? offered.find((candidate) => candidate.slug === productRef);
  }, [productRef, singleOffer.data]);
  const product = useMemo(() => {
    const emptyPrices: OfferPrice[] = [];
    return salesLinkSlug === undefined ? referencedProduct : bundle === undefined ? undefined : { id: bundle.lines[0]?.baseProductId ?? bundle.lines[0]?.productId ?? '', title: bundle.salesLink.heading, description: '', coverUrl: null, vatRate: null, vatExemptionBasis: null, priceCents: bundle.totalCents, currency: bundle.currency, prices: emptyPrices, marketingConsents: bundle.marketingConsents };
  }, [bundle, referencedProduct, salesLinkSlug]);
  const productId = product?.id ?? productRef;
  const offerProduct = salesLinkSlug === undefined ? singleOffer.data?.products.find((candidate) => candidate.id === productId) : undefined;
  const soldOut = salesLinkSlug === undefined
    ? referencedProduct?.stock.soldOut === true
    : bundle?.soldOut === true;
  const safetyEntries = salesLinkSlug === undefined
    ? offerProduct?.compliance == null ? [] : [{ productId: offerProduct.id, title: offerProduct.title, coverUrl: offerProduct.coverUrl, compliance: offerProduct.compliance }]
    : (bundle?.lines ?? []).flatMap((line) => line.compliance == null ? [] : [{ productId: line.productId, title: line.name, coverUrl: line.coverUrl, compliance: line.compliance }]);
  const multiProduct = (bundle?.lines.length ?? 0) > 1;
  const oneTimePrices = product?.prices.filter((price) => price.kind === 'one_time') ?? [];
  const currencyPrices = salesLinkSlug === undefined
    ? SUPPORTED_CURRENCIES.flatMap((currency) => {
      const resolution = resolveSellableOneTimePrice(oneTimePrices, currency);
      return resolution.kind === 'selected' ? [resolution.price] : [];
    })
    : (bundle?.prices ?? []).filter((price) => supportedCurrencySchema.safeParse(price.currency).success).map((price) => ({ id: price.currency, currency: price.currency, amountCents: price.totalCents }));
  const currencySwitch = currencyPrices.length > 1 && (salesLinkSlug !== undefined ||
    (oneTimePrices.length === product?.prices.length && currencyPrices.length === oneTimePrices.length));
  const defaultResolution = resolveSellableOneTimePrice(oneTimePrices, requestedCurrency, product?.currency);
  const defaultPrice = requestedCurrency === undefined
    ? product?.prices[0]
    : defaultResolution.kind === 'selected' ? defaultResolution.price : undefined;
  const chosenPrice = product?.prices.find((price) => price.id === selectedPriceId);
  const selectedPrice = (chosenPrice !== undefined && (requestedCurrency === undefined || chosenPrice.currency === requestedCurrency) ? chosenPrice : defaultPrice) ?? null;
  const priceBlocked = salesLinkSlug === undefined && requestedCurrency !== undefined && selectedPrice === null;
  const priceBlockedReason = !priceBlocked ? null : defaultResolution.kind === 'ambiguous' ? t.checkout.priceSelectionRequired : t.checkout.currencyUnavailable;
  const priceOptions = requestedCurrency !== undefined && oneTimePrices.length === product?.prices.length
    ? oneTimePrices.filter((price) => price.currency === requestedCurrency) : product?.prices ?? [];
  const selectedAmountCents = priceBlocked ? 0 : selectedPrice?.amountCents ?? product?.priceCents ?? 0;
  const personalization = usePersonalizations(salesLinkSlug === undefined ? offerProduct === undefined || selectedPrice?.kind === 'recurring' ? [] : [{ productId: offerProduct.id, name: offerProduct.title, personalization: offerProduct.personalization }] : bundle?.lines ?? []);
  const shippingRequired = salesLinkSlug === undefined
    ? singleOffer.data?.products.find((candidate) => candidate.id === productId)?.deliveryMethod === 'shipping'
    : bundle?.lines.some((line) => line.deliveryMethod === 'shipping') === true;
  const [couponEmailRequested, setCouponEmailRequested] = useState(false);
  const couponValidation = useMutation({
    ...actions.validateCouponForCheckout,
    onError: (error) => {
      if (couponNeedsEmail(error)) setCouponEmailRequested(true);
    },
  });
  const couponValidatedFor = (couponValidation.variables?.variantSelections ?? []).map(formatSalesLinkVariantParam).sort().join('&');
  const variantKey = variantSelections.map(formatSalesLinkVariantParam).sort().join('&');
  const appliedCoupon = !testEnabled && !priceBlocked && couponValidation.isSuccess && couponValidation.variables.couponCode === couponCode
    && couponValidation.variables.productId === productId
    && couponValidatedFor === variantKey
    && couponValidation.variables.priceId === selectedPrice?.id
    && (couponValidation.variables.email === undefined || couponValidation.variables.email === (signedInEmail ?? email))
    && couponValidation.data.breakdown.currency === (selectedPrice?.currency ?? requestedCurrency ?? product?.currency ?? '')
    && couponValidation.data.breakdown.originalCents === selectedAmountCents
    ? couponValidation.data : undefined;
  const { rates: shippingRates, unlockedRateIds } = useCouponShipping(checkoutState, dispatchCheckout, paymentConfig.data?.shippingRates ?? [], appliedCoupon?.unlockedShippingRates);
  const resetCouponOnRefusal = (error: unknown) => {
    if (error instanceof ApiError && ['Coupon cannot be applied', 'The selected delivery option is not available', 'An email is required to validate this coupon'].includes(error.appError.message)) couponValidation.reset();
  };
  const delivery = selectDelivery(checkoutState, { required: shippingRequired, rates: shippingRates });
  const deliveryRate = delivery.status === 'ready' ? shippingRates.find((rate) => rate.id === delivery.shipping.rateId) : undefined;
  const shipping = delivery.status === 'ready' ? { shipping: delivery.shipping } : {};

  const simulationStarted = useRef(false);
  const simulatePurchase = useMutation({
    ...actions.simulatePurchase,
    onSuccess: (data) => {
      setPurchaseComplete(true);
      setMagicLinkUrl(data.magicLink?.url ?? null);
    },
    onError: (error) => {
      simulationStarted.current = false;
      resetCouponOnRefusal(error);
    },
    onSettled: () => { inline.lock.release(); },
  });

  const [termsOnPageFallback, setTermsOnPageFallback] = useState(() =>
    new URLSearchParams(window.location.search).get(CHECKOUT_TERMS_PARAM) === CHECKOUT_TERMS_ON_PAGE);
  const [termsFallbackLed, setTermsFallbackLed] = useState(false);
  const paymentRedirect = usePaymentRedirect(() => { inlineSessionRequestKey.current = null; });
  const checkoutSession = useMutation({
    ...actions.createCheckoutSession,
    onSuccess: (data) => {
      if (data.clientSecret !== undefined) inline.markSessionHeld();
    },
    onError: (error) => {
      resetCouponOnRefusal(error);
      if (checkoutModeChanged(error)) void paymentConfig.refetch();
      if (!stripeTermsRefused(error) || termsOnPageFallback) return;
      setTermsOnPageFallback(true);
      setTermsFallbackLed(true);
    },
  });
  const selectedCurrency = selectedPrice?.currency ?? requestedCurrency ?? product?.currency ?? '';
  const checkoutCurrency = requestedCurrency;
  const productsPayableCents = appliedCoupon?.breakdown.finalCents ?? selectedAmountCents;
  const deliveryCents = deliveryRate === undefined ? 0 : effectiveShippingCents(deliveryRate, selectedAmountCents, productsPayableCents);
  const payableCents = productsPayableCents + deliveryCents;

  const legal = offer.data?.tenant.legal ?? null;
  const consentRequired = legal !== null && (legal.termsUrl !== null || legal.privacyUrl !== null);
  const brokerRateSelected = shippingRequired && shippingRates.some((rate) => rate.id === checkoutState.shippingRateId && rate.carrier === 'furgonetka');
  const simulationOffered = selectedAmountCents > 0 && stripeConfigured && paymentConfig.data?.simulatedPaymentsEnabled === true && (!brokerRateSelected || testEnabled);
  const publishableKey = paymentConfig.data?.stripePublishableKey;
  const expectedMode = testEnabled ? 'test' as const : 'live' as const;
  const inlineOffered = payableCents > 0 && stripeConfigured && !shippingRequired && typeof publishableKey === 'string' &&
    publishableKey.startsWith(`pk_${expectedMode}_`);
  const inlineAvailable = inlineOffered && !inline.unavailable;
  const pageCollectsBuyer = inlineOffered || termsOnPageFallback || !stripeConfigured || !legal?.termsUrl || !legal.privacyUrl || simulationOffered;
  const viaStripe = stripeConfigured && payableCents > 0;
  const stripeCollectsBuyer = viaStripe && !pageCollectsBuyer;
  const emailPlacement = signedInEmail !== null ? null
    : pageCollectsBuyer ? 'details'
      : couponEmailRequested ? 'coupon'
        : payableCents === 0 ? 'details' : null;
  const optionalEmail = signedInEmail === null && emailPlacement === null && stripeCollectsBuyer && !testEnabled;
  const typedEmail = (emailPlacement === null && !optionalEmail) || !completeEmail(email) ? undefined : email;
  const buyerEmail = signedInEmail ?? (emailPlacement === 'details' || (optionalEmail && email !== '') ? email : typedEmail);

  const termsOnPage = consentRequired && !stripeCollectsBuyer;
  const consent = termsOnPage ? { termsAccepted } : {};

  const emailMattersForCoupon = signedInEmail === null && (pageCollectsBuyer || couponEmailRequested);
  const couponEmail = signedInEmail ?? (emailMattersForCoupon ? typedEmail : undefined);
  const [autoCouponCode, setAutoCouponCode] = useState(initialCouponCode);
  const [autoValidatedFor, setAutoValidatedFor] = useState<string | null>(null);
  const autoValidationKey = `${productId}|${couponEmail ?? ''}|${selectedPrice?.id ?? ''}|${selectedCurrency}|${String(selectedAmountCents)}|${JSON.stringify(variantSelections)}`;
  const rememberedCode = autoCouponCode !== '' && couponCode === autoCouponCode;
  const autoValidationDue = currencyQuery.success && !priceBlocked && rememberedCode &&
    (!emailMattersForCoupon || typedEmail !== undefined) && autoValidatedFor !== autoValidationKey;
  const discardCouponResult = () => {
    couponValidation.reset();
    setAutoValidatedFor(null);
  };
  const couponResolving = couponValidation.isPending || autoValidationDue;

  useEffect(() => {
    if (!autoValidationDue || product === undefined || me.pending || paymentConfig.isPending) return;
    const timeout = window.setTimeout(() => {
      setAutoValidatedFor(autoValidationKey);
      couponValidation.mutate({
        productId,
        ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }),
        ...(salesLinkSlug === undefined ? {} : { salesLinkSlug }),
        ...(variantSelections.length === 0 ? {} : { variantSelections }),
        ...(selectedPrice === null ? {} : { priceId: selectedPrice.id }),
        ...(couponEmail === undefined ? {} : { email: couponEmail }),
        couponCode: autoCouponCode,
      });
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [autoCouponCode, autoValidationDue, autoValidationKey, checkoutCurrency, couponEmail, couponValidation, me.pending, paymentConfig.isPending, product, productId, salesLinkSlug, selectedPrice, variantSelections]);

  const purchaseRequest = () => ({
    productId,
    ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }),
    ...(salesLinkSlug === undefined ? {} : { salesLinkSlug }),
    ...(variantSelections.length === 0 ? {} : { variantSelections }),
    language,
    ...(marketingConsentDefinitionIds.length === 0 ? {} : { marketingConsentDefinitionIds }),
    ...consent,
    ...((inlineOffered || termsOnPageFallback) && termsOnPage ? { termsOnPage: true as const } : {}),
    ...invoice.request,
    ...shipping,
    ...personalization.request,
    ...(selectedPrice === null ? {} : { priceId: selectedPrice.id }),
    ...(appliedCoupon === undefined ? {} : { couponCode }),
  });
  const purchaseRequestKey = JSON.stringify({ request: purchaseRequest(), buyerEmail: buyerEmail?.trim().toLowerCase(), selectedCurrency, selectedAmountCents, returnUrl, attribution: attributionFromSearchParams(search), payableCents, testEnabled, stripeConfigured, publishableKey, changingMode: testSession.isPending, inlineAvailable });
  const inlineSessionMatches = checkoutSession.data?.clientSecret !== undefined && inlineSessionRequestKey.current === purchaseRequestKey;
  const inlineClientSecret = inlineSessionMatches ? checkoutSession.data?.clientSecret : undefined;
  const resumePaymentUrl = inlineSessionRequestKey.current === purchaseRequestKey ? paymentRedirect.hostedUrl : null;
  useLayoutEffect(() => {
    if (inline.confirming || inlineSessionRequestKey.current === null || inlineSessionRequestKey.current === purchaseRequestKey) return;
    inlineSessionRequestKey.current = null;
    inlineConfirm.current = null;
    if (checkoutSession.data?.clientSecret !== undefined) {
      inline.retire(checkoutSession.data.inlineGeneration);
      checkoutSession.reset();
    }
    setInlineError(null);
  }, [checkoutSession, inline, purchaseRequestKey]);
  const refuseLocker = (code: string) => (error: unknown) => {
    if (error instanceof ApiError && error.appError.code === 'locker_phone_invalid') {
      dispatchCheckout({ type: 'lockerPhoneValidationFailed', phone: checkoutState.lockerPhone });
    }
    const refusal = error instanceof ApiError ? lockerRefusal(code, error.appError.details) : null;
    if (refusal !== null) dispatchCheckout({ type: 'lockerCheckChanged', check: refusal });
  };
  const simulate = () => {
    if (simulationStarted.current || checkoutSession.isPending || lockerHold.isHolding() ||
      (inlineSessionRequestKey.current !== null && !inlineSessionMatches) || !inline.lock.acquire()) return;
    simulationStarted.current = true;
    lockerHold.clearFailure();
    inlineSessionRequestKey.current = null;
    inlineConfirm.current = null;
    inline.retire(checkoutSession.data?.inlineGeneration);
    checkoutSession.reset();
    setInlineError(null);
    simulatePurchase.mutate({ email: buyerEmail ?? email, ...purchaseRequest() }, { onError: refuseLocker(checkoutState.pickupPointCode) });
  };

  const proceed = () => {
    if (simulationStarted.current || inlineSessionRequestKey.current !== null) return;
    if (stripeConfigured || payableCents === 0) {
      const codeAtSubmit = appliedCoupon === undefined ? null : couponCode;
      const keyAtSubmit = autoValidationKey;
      paymentRedirect.forget();
      inlineSessionRequestKey.current = purchaseRequestKey;
      checkoutSession.mutate({
        ...(inlineAvailable ? { inline: true as const, inlinePublishableKey: publishableKey } : {}),
        expectedMode,
        ...inline.attemptFields(inlineAvailable, expectedMode),
        attribution: attributionFromSearchParams(search),
        ...(returnUrl === null ? {} : { returnUrl }),
        ...(buyerEmail === undefined ? {} : { email: buyerEmail }),
        ...purchaseRequest(),
      }, {
        onSuccess: (data) => {
          if (inlineSessionRequestKey.current !== purchaseRequestKey) return;
          if (data.url !== undefined) paymentRedirect.leaveFor(data.url, { freeOrder: data.free === true });
          else setInlineError(null);
        },
        onError: (error) => {
          if (inlineSessionRequestKey.current === purchaseRequestKey) inlineSessionRequestKey.current = null;
          refuseLocker(checkoutState.pickupPointCode)(error);
          if (codeAtSubmit === null || !stripeTermsRefused(error)) return;
          setAutoCouponCode(codeAtSubmit);
          setAutoValidatedFor(keyAtSubmit);
        },
      });
      return;
    }
    simulate();
  };

  const checkoutReady = currencyQuery.success && !priceBlocked && !soldOut && !simulatePurchase.isPending &&
    !checkoutSession.isPending && !inline.confirming && !testSession.isPending && delivery.status !== 'incomplete' &&
    !personalization.blocked && !couponResolving && !(testEnabled && payableCents === 0) &&
    (payableCents === 0 || stripeConfigured || paymentConfig.data?.simulatedPaymentsEnabled === true);
  const lockerHold = useLockerHold({
    state: checkoutState,
    delivery,
    checkLocker,
    ready: checkoutReady,
    requestKey: JSON.stringify({ email: buyerEmail ?? email, payableCents, currency: selectedCurrency, testEnabled, stripeConfigured, request: purchaseRequest() }),
    proceed,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (payDisabled || simulationStarted.current) return;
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

  const togetherCheckout = search.get('checkout') === 'together';
  const retryParams = attributionToSearchParams(attributionFromSearchParams(search));
  if (togetherCheckout) retryParams.set('checkout', 'together');
  const retryCouponCode = search.get('code');
  if (retryCouponCode !== null && retryCouponCode !== '') retryParams.set('code', retryCouponCode);
  if (requestedCurrency !== undefined) retryParams.set('currency', requestedCurrency);
  if (returnParam !== null) retryParams.set(CHECKOUT_RETURN_PARAM, returnParam);
  for (const value of search.getAll(SALES_LINK_VARIANT_PARAM)) retryParams.append(SALES_LINK_VARIANT_PARAM, value);
  const retryUrl = `${window.location.pathname}${retryParams.size === 0 ? '' : `?${retryParams.toString()}`}`;
  const retry = () => {
    window.history.replaceState(null, '', retryUrl);
    setCheckoutStatus(null);
  };

  const socialLinks = offer.data?.tenant.socialLinks ?? [];
  const socialFooter = socialLinks.length > 0
    ? <TenantSocialLinks links={socialLinks} />
    : undefined;
  const frame = {
    brand: <BrandMark size="compact" />,
    headerAction: <LanguageSwitcher inline />,
    align: 'start',
    gutters: 'tight',
    footer: socialFooter,
  } as const;

  if (paymentRedirect.submittedUrl !== null) return <CheckoutSubmissionNotice url={paymentRedirect.submittedUrl} footer={socialFooter} />;

  if (!currencyQuery.success && checkoutStatus !== 'success') return <FocusCard {...frame} eyebrow={t.checkout.orderEyebrow}><Alert severity="error">{t.checkout.invalidCurrency}</Alert></FocusCard>;

  if (checkoutStatus === 'success') {
    const paidStatus = paymentStatus.data?.status === 'paid' ? paymentStatus.data : undefined;
    const subscriptionSuccess = paidStatus?.purchaseKind === 'subscription';
    const confirmedTest = paidStatus?.mode === 'test' || (paidStatus !== undefined && paidStatus.mode === undefined && sessionId?.startsWith('cs_test_') === true);
    const testNotice = paymentPaid ? confirmedTest : testPurchase;
    const waiting = !paymentSettled;
    const failed = waiting && statusRequestFailed;
    const timedOut = waiting && !failed && !unverifiedOrderReturn && statusTimedOut;
    const title = unverifiedOrderReturn ? t.checkout.orderSentTitle : soldOutRefund
      ? t.checkout.soldOutRefundTitle
      : paymentPaid
        ? t.checkout.successTitle
        : failed ? t.checkout.statusErrorTitle : timedOut ? t.checkout.successTimedOutTitle : t.checkout.successPendingTitle;
    const shopLink = paidStatus?.returnUrl === undefined || paidStatus.checkoutRef === undefined ? null : checkoutReturnLink(paidStatus.returnUrl, {
      checkoutRef: paidStatus.checkoutRef, status: 'paid', clientReference: paidStatus.clientReference,
    });
    const eyebrow = unverifiedOrderReturn ? t.checkout.orderEyebrow : soldOutRefund
      ? t.checkout.soldOutRefundEyebrow
      : paymentPaid
        ? subscriptionSuccess ? t.checkout.subscriptionSuccessEyebrow : sessionId?.startsWith('free_') === true ? t.checkout.successConfirmedEyebrow : t.checkout.successPaidEyebrow
        : t.checkout.successPendingEyebrow;
    const body = unverifiedOrderReturn ? [t.checkout.orderSentBody, t.checkout.successSpam, t.checkout.successPendingContact] : testNotice && !failed && !timedOut
      ? [t.checkout.testPurchaseBody]
      : soldOutRefund
        ? paymentStatus.data?.charged === false
          ? [t.checkout.soldOutNothingChargedBody]
          : [t.checkout.soldOutRefundBody, t.checkout.soldOutRefundStarted, t.checkout.soldOutRefundTiming]
        : paymentPaid
          ? [subscriptionSuccess ? t.checkout.subscriptionSuccessBody : t.checkout.successBody]
          : failed
            ? [t.checkout.statusErrorBody]
            : timedOut
              ? [t.checkout.successPendingTimeout, ...(supportUrl === null ? [] : [t.checkout.successPendingContact])]
              : [t.checkout.successPendingBody];
    const paidLines = paymentPaid && !confirmedTest && !soldOutRefund && !subscriptionSuccess
      ? [t.checkout.successBody, `${t.checkout.successWhere} ${t.checkout.successShipping}`, t.checkout.successSpam]
      : null;
    const failedContact = failed && statusTimedOut && supportUrl !== null;
    const offersRecheck = hasSessionId && (failed || timedOut || unverifiedOrderReturn);
    const externalContact = supportUrl !== null && !supportUrl.toLowerCase().startsWith('mailto:');
    const contactLink = supportUrl !== null && (soldOutRefund || timedOut || failedContact || unverifiedOrderReturn)
      ? externalContact
        ? <Button href={supportUrl} target="_blank" rel="noopener noreferrer" variant="outlined" fullWidth>{t.checkout.contactSeller}</Button>
        : <Button href={supportUrl} variant="outlined" fullWidth>{t.checkout.contactSeller}</Button>
      : null;
    return (
      <FocusCard {...frame} eyebrow={eyebrow}>
        <Stack useFlexGap spacing="1rem">
          {paymentConfig.data?.analytics ? <CheckoutAnalytics
            config={paymentConfig.data.analytics}
            sessionId={sessionId}
            purchase={paymentStatus.data?.status === 'paid' ? paymentStatus.data.analytics : undefined}
            testMode={testEnabled || confirmedTest || sessionId?.startsWith('cs_test_') === true || new URLSearchParams(window.location.search).get('test_purchase') === '1'}
          /> : null}
          {testNotice ? <Alert severity="info">{t.checkout.testPurchase}</Alert> : null}
          <Stack useFlexGap spacing="1rem" role="status" aria-live="polite" aria-atomic="true" data-testid="checkout-return-status">
            <CardTitle variant="h1" ref={returnTitle} tabIndex={-1}>{title}</CardTitle>
            {failed ? (
              <>
                <Alert severity="error" role="none" data-testid="checkout-return-error">{body[0]}</Alert>
                {failedContact ? <Typography variant="body1">{t.checkout.successPendingContact}</Typography> : null}
              </>
            ) : (paidLines ?? body).map((line) => <Typography key={line} variant="body1">{line}</Typography>)}
          </Stack>
          {paymentSettled || !hasSessionId || offersRecheck ? null : <LinearProgress aria-label={title} />}
          {offersRecheck ? (
            <Button variant="contained" fullWidth onClick={checkAgain} disabled={rechecking}>
              {t.checkout.checkAgain}
            </Button>
          ) : null}
          {shopLink === null ? null : <Button href={shopLink} variant="contained" fullWidth>{t.checkout.backToShop}</Button>}
          {soldOutRefund && homeLink !== null ? <Button href={homeLink} variant="contained" fullWidth>{t.checkout.backToShop}</Button> : null}
          {contactLink}
          {soldOutRefund || loginLink === null ? null : (
            <Button component={Link} to={loginLink} variant={shopLink !== null ? 'outlined' : paymentPaid ? 'contained' : 'text'} fullWidth>
              {t.checkout.goToLogin}
            </Button>
          )}
          {sessionId && paymentStatus.data?.status === 'paid' && paymentStatus.data.metaCapi && !testEnabled && !testPurchase && !confirmedTest ? <MetaCapiConsent key={sessionId} sessionId={sessionId} config={paymentStatus.data.metaCapi} /> : null}
        </Stack>
      </FocusCard>
    );
  }

  if (checkoutStatus === 'cancelled') {
    return (
      <FocusCard {...frame} eyebrow={t.checkout.cancelledEyebrow}>
        <Stack useFlexGap spacing="1rem">
          <CardTitle variant="h1">{t.checkout.cancelledTitle}</CardTitle>
          <Typography variant="body1">{t.checkout.cancelledBody}</Typography>
          <Button variant="contained" {...(salesLinkSlug === undefined || togetherCheckout ? { onClick: retry } : { href: retryUrl })}>
            {t.checkout.retry}
          </Button>
        </Stack>
      </FocusCard>
    );
  }

  if (offer.isPending || paymentConfig.isPending || me.pending || testToken.redeeming) {
    return (
      <FocusCard
        {...frame}
        eyebrow={t.checkout.orderEyebrow}
        width="wide"
      >
        <StatusView state={{ kind: 'loading', label: t.checkout.loading }} />
      </FocusCard>
    );
  }

  if ((offer.isError && !(offer.error instanceof ApiError && offer.error.appError.code === 'not_found')) || paymentConfig.isError) {
    return (
      <FocusCard
        {...frame}
        eyebrow={t.checkout.orderEyebrow}
        width="wide"
      >
        <StatusView
          state={{
            kind: 'error',
            message: localizeError(offer.error ?? paymentConfig.error, t),
            retry: {
              label: t.common.retry,
              onRetry: () => {
                void offer.refetch();
                void paymentConfig.refetch();
              },
            },
          }}
        />
      </FocusCard>
    );
  }

  if (!product) {
    return (
      <FocusCard
        {...frame}
        eyebrow={t.checkout.orderEyebrow}
      >
        <StatusView
          state={salesLinkSlug === undefined ? {
            kind: 'not-found',
            title: t.checkout.unavailableTitle,
            body: t.checkout.unavailableBody,
            action: loginLink === null ? null : (
              <Button component={Link} to={loginLink} variant="contained">
                {t.checkout.goToLogin}
              </Button>
            ),
          } : {
            kind: 'not-found',
            title: t.salesLinks.offerUnavailableTitle,
            body: t.salesLinks.offerUnavailableBody,
            action: homeLink === null ? null : <Button href={homeLink} variant="contained">{t.salesLinks.goHome}</Button>,
          }}
        />
      </FocusCard>
    );
  }

  if (salesLinkSlug !== undefined && (!legal?.termsUrl || !legal.privacyUrl)) {
    return (
      <FocusCard {...frame} eyebrow={t.checkout.orderEyebrow}>
        <StatusView
          state={{
            kind: 'not-found',
            title: t.salesLinks.offerUnavailableTitle,
            body: t.salesLinks.offerUnavailableBody,
            action: homeLink === null ? null : <Button href={homeLink} variant="contained">{t.salesLinks.goHome}</Button>,
          }}
        />
      </FocusCard>
    );
  }

  const formattedPayable = formatPrice(payableCents, selectedCurrency, language);
  const money = (cents: number) => formatPrice(cents, selectedCurrency, language);
  const itemPrice = formatOfferPrice(selectedAmountCents, selectedCurrency, language, t.common.free);
  const productTax = bundle === undefined
    ? product.vatRate == null ? null : splitProductGross(productsPayableCents, product.vatRate).vatCents
    : appliedCoupon !== undefined || bundle.lines.some((line) => line.vatRate === null) ? null
      : bundle.lines.reduce((sum, line) => sum + line.vatCents, 0);
  const priceBreakdown = {
    lines: [
      { label: t.checkout.breakdownProducts, amount: money(appliedCoupon?.breakdown.originalCents ?? selectedAmountCents), testId: 'checkout-breakdown-products' },
      ...(appliedCoupon === undefined ? [] : [{ label: t.checkout.breakdownDiscount, discount: true, amount: `−${money(appliedCoupon.breakdown.discountCents)}`, testId: 'checkout-breakdown-discount' }]),
      ...(shippingRequired ? [{ label: t.checkout.breakdownDelivery, amount: deliverySummary(delivery, money(deliveryCents), t), testId: 'checkout-breakdown-delivery' }] : []),
      ...(productTax === null ? [] : [{ label: t.checkout.productsVat, amount: money(productTax), testId: 'checkout-breakdown-vat' }]),
    ],
    total: { label: t.checkout.breakdownTotal, amount: formattedPayable, testId: 'checkout-breakdown-total' },
  };

  if (purchaseComplete) {
    return (
      <FocusCard
        {...frame}
        eyebrow={t.checkout.paymentSimulatedEyebrow}
      >
        <Stack useFlexGap spacing="1rem">
          <CardTitle variant="h1">
            {simulatePurchase.data?.alreadyOwned
              ? t.checkout.alreadyOwnedTitle
              : simulatePurchase.data?.subscriptionId
                ? t.checkout.subscriptionSuccessTitle
                : t.checkout.accessGrantedTitle}
          </CardTitle>
          {simulatePurchase.data?.alreadyOwned ? (
            <Typography variant="body1">{t.checkout.alreadyOwnedNote}</Typography>
          ) : null}
          <Typography variant="body1">{product.title}</Typography>
          {magicLinkUrl ? <MuiLink href={magicLinkUrl}>{t.checkout.openCourse}</MuiLink> : null}
          <FinePrint variant="caption" component="p">
            {magicLinkUrl ? t.checkout.productionNote : t.checkout.noMagicLinkNote}
          </FinePrint>
        </Stack>
      </FocusCard>
    );
  }

  const pending = simulatePurchase.isPending || checkoutSession.isPending || lockerHold.holding || inline.confirming;
  const paymentUnavailable = payableCents > 0 && !stripeConfigured && !paymentConfig.data.simulatedPaymentsEnabled;
  const testModeFreeOrder = testEnabled && payableCents === 0;
  const payDisabled = !checkoutReady || lockerHold.holding;
  const payBlockedReason = priceBlockedReason !== null ? priceBlockedReason : soldOut || pending ? null
    : delivery.status === 'incomplete' ? delivery.missing === 'rate' ? t.checkout.payBlockedDelivery
      : delivery.missing === 'locker_phone' ? t.checkout.payBlockedLockerPhone
        : delivery.missing === 'pickup_point_rejected' ? t.checkout.payBlockedLockerRejected : t.checkout.payBlockedLocker
      : personalization.reason === 'text' ? t.checkout.payBlockedPersonalizationText
        : personalization.reason === 'condition' ? t.checkout.payBlockedPersonalizationCondition
          : couponResolving ? t.checkout.payBlockedCoupon
            : testModeFreeOrder ? t.checkout.testModeCouponBlocked
              : null;
  const payLabel = resumePaymentUrl !== null ? t.checkout.continuePayment : inlineSessionMatches ? inline.confirming ? t.checkout.payPending : t.checkout.payIdle({ price: formattedPayable }) : inlineAvailable && checkoutSession.isPending ? t.checkout.inlineLoading : priceBlocked ? defaultResolution.kind === 'ambiguous' ? t.checkout.priceChoiceLabel : t.checkout.currencyChoiceLabel
    : soldOut ? t.checkout.soldOut
    : payableCents === 0 ? pending ? t.checkout.freePending : t.checkout.freeOrderIdle
      : stripeConfigured ? checkoutSession.isPending || lockerHold.holding ? t.checkout.payPending : t.checkout.goToPayment({ price: formattedPayable })
        : simulatePurchase.isPending || lockerHold.holding ? t.checkout.submitPending : t.checkout.payIdle({ price: formattedPayable });
  const simulatedPrimary = payableCents > 0 && !stripeConfigured && paymentConfig.data.simulatedPaymentsEnabled;
  const payNote = inlineAvailable || payBlockedReason !== null ? null : viaStripe
    ? t.checkout.nextStep({ email: buyerEmail === undefined && !testEnabled, address: shippingRequired, terms: stripeCollectsBuyer })
    : simulatedPrimary ? t.checkout.simulatedPaymentNote : null;
  const singleProductDetails = product.coverUrl !== null || hasGalleryImages(offerProduct?.images) || product.description.trim() !== '' || product.vatRate != null;
  const couponOffered = !priceBlocked && (selectedAmountCents > 0 || couponCode.trim() !== '');
  const removeCoupon = () => {
    dispatchCheckout({ type: 'couponCodeChanged', couponCode: '' });
    discardCouponResult();
  };
  const variantLines = (bundle?.lines ?? []).flatMap((line) => {
    const chips = renderBundleLineVariants(line);
    return chips === null ? [] : [{ line, chips }];
  });
  const emailField = (hint: string, required: boolean) => (
    <CheckoutEmailField
      value={email}
      hint={hint}
      optional={optionalEmail}
      required={required}
      onChange={(value) => {
        setEmail(value);
        const keptResult = rememberedCode && couponValidation.data !== undefined && (emailPlacement !== 'coupon' || completeEmail(value));
        if (emailMattersForCoupon && !keptResult) discardCouponResult();
      }}
    />
  );

  const summary = (
    <Stack data-testid="checkout-summary" useFlexGap spacing="1.125rem">
      <CheckoutTitle variant="h1">{bundle?.salesLink.heading ?? t.checkout.orderEyebrow}</CheckoutTitle>
      {bundle?.soldOut === true ? (() => {
        const soldOutLines = bundle.lines.filter((line) => line.maxQuantity === 0);
        const takenProducts = new Set(bundle.lines.map((line) => line.productId));
        const variantLeft = soldOutLines.length > 0 && soldOutLines.every((line) =>
          line.variants.some((variant) => !variant.soldOut && variant.productId !== line.productId && !takenProducts.has(variant.productId)));
        const names = soldOutLines.map((line) => {
          const current = line.variants.find((variant) => variant.productId === line.productId);
          return variantLeft && current !== undefined ? `${line.name} (${current.label})` : line.name;
        }).join(', ');
        return (
          <Alert severity="warning" data-testid="bundle-sold-out-notice">
            <AlertTitle>{variantLeft ? t.salesLinks.variantSoldOutTitle : t.salesLinks.soldOutTitle}</AlertTitle>
            {soldOutLines.length === 0 ? null : variantLeft ? t.salesLinks.variantSoldOutLines({ names }) : t.salesLinks.soldOutLines({ names })}
          </Alert>
        );
      })() : null}
      {bundle === undefined ? (
        <Stack direction="row" spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
          <CheckoutThumb><Cover src={product.coverUrl ?? offerProduct?.images?.[0]?.url ?? null} title={product.title} alt="" /></CheckoutThumb>
          <CheckoutLineTitle component="h2" sx={{ flex: 1 }}>{product.title}</CheckoutLineTitle>
          <strong>{priceBlocked ? '—' : selectedPrice?.kind === 'recurring' ? priceLabel(selectedPrice, itemPrice, t) : itemPrice}</strong>
        </Stack>
      ) : (
        <Stack useFlexGap spacing="0.875rem">
          {bundle.lines.map((line) => (
            <Stack key={line.productId} direction="row" spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
              <CheckoutThumb><Cover src={line.coverUrl ?? line.images?.[0]?.url ?? null} title={line.name} alt="" /></CheckoutThumb>
              <CheckoutLineTitle component="h2" sx={{ flex: 1 }}>{line.name}</CheckoutLineTitle>
              <strong>{money(line.grossCents)}</strong>
            </Stack>
          ))}
        </Stack>
      )}
      <CheckoutSummaryRow
        items={t.checkout.itemCount({ count: bundle?.lines.length ?? 1 })}
        detailsLabel={t.checkout.summaryDetails}
      >
        {bundle === undefined ? !singleProductDetails ? null : (
          <Stack useFlexGap spacing="0.75rem">
            <ProductGallery
              coverUrl={product.coverUrl}
              images={offerProduct?.images}
              title={product.title}
              frame="standalone"
              whenMissing="omit"
              testId="checkout-product-cover"
              fallbackTestId="checkout-product-cover-fallback"
            />
            <RichTextContent html={product.description} />
            {product.vatRate == null ? null : (
              <Typography variant="body2" color="text.secondary">{t.salesLinks.vatRate}: {product.vatRate === 'exempt' ? t.salesLinks.exempt : `${product.vatRate}%`}{product.vatExemptionBasis ? ` · ${product.vatExemptionBasis}` : ''}</Typography>
            )}
          </Stack>
        ) : (
          <Stack useFlexGap spacing="1rem">
            <PostContent html={bundle.descriptionHtml} format="markdown" />
            <OfferLines lines={bundle.lines} currency={bundle.currency} cells="grid" />
          </Stack>
        )}
      </CheckoutSummaryRow>
      {offerProduct === undefined || offerProduct.variants.length < 2 ? null : (
        <CheckoutVariantGroup>
          <Stack useFlexGap spacing="0.4rem">
            <Typography variant="body2" color="text.secondary">{t.productVariants.offerLabel}</Typography>
            <ProductVariantChips productId={offerProduct.id} variants={offerProduct.variants} onSelect={(href, chosen) => {
              if (inline.confirming) return;
              setVariant({ route: routeProductRef, slug: chosen.slug });
              if (couponCode !== initialCouponCode) {
                removeCoupon();
                setAutoCouponCode('');
                setCouponEmailRequested(false);
              }
              changeSelection(href);
            }} hrefFor={(variant) => {
              const params = attributionToSearchParams(attributionFromSearchParams(search));
              if (requestedCurrency !== undefined) params.set('currency', requestedCurrency);
              if (returnUrl !== null) params.set(CHECKOUT_RETURN_PARAM, returnUrl);
              const code = search.get('code');
              if (code) params.set('code', code);
              return `/checkout/${encodeURIComponent(variant.slug)}${params.size === 0 ? '' : `?${params}`}`;
            }} />
          </Stack>
        </CheckoutVariantGroup>
      )}
      {variantLines.length === 0 ? null : (
        <CheckoutVariantGroup>
          <Stack useFlexGap spacing="0.75rem">
            {variantLines.map(({ line, chips }) => (
              <Stack key={line.productId} useFlexGap spacing="0.4rem">
                <Typography variant="body2" color="text.secondary">{line.name}</Typography>
                {chips}
              </Stack>
            ))}
          </Stack>
        </CheckoutVariantGroup>
      )}
      {currencySwitch ? (
        <FormControl>
          <FormLabel id="checkout-currency-choice">{t.checkout.currencyChoiceLabel}</FormLabel>
          <RadioGroup
            aria-labelledby="checkout-currency-choice"
            value={selectedCurrency}
            onChange={(event) => {
              const params = new URLSearchParams(window.location.search);
              params.set('currency', event.target.value);
              if (salesLinkSlug !== undefined) {
                params.delete(SALES_LINK_VARIANT_PARAM);
                for (const selection of variantSelections) params.append(SALES_LINK_VARIANT_PARAM, formatSalesLinkVariantParam(selection));
              }
              changeSelection(`${window.location.pathname}?${params.toString()}`);
            }}
          >
            {currencyPrices.map((price) => (
              <CheckoutPriceOption key={price.id} variant="outlined" selected={price.currency === selectedCurrency} sx={{ px: '0.75rem', my: '0.3rem' }}>
                <FormControlLabel
                  value={price.currency}
                  control={<Radio />}
                  label={`${price.currency} — ${formatOfferPrice(price.amountCents, price.currency, language, t.common.free)}`}
                  data-testid={`checkout-currency-${price.currency}`}
                />
              </CheckoutPriceOption>
            ))}
          </RadioGroup>
        </FormControl>
      ) : null}
      {priceOptions.length > 0 && !currencySwitch && (product.prices.length > 1 || priceBlocked) ? (
        <FormControl>
          <FormLabel id="checkout-price-choice">{t.checkout.priceChoiceLabel}</FormLabel>
          <RadioGroup
            aria-labelledby="checkout-price-choice"
            value={selectedPrice?.id ?? ''}
            onChange={(event) => {
              const price = product.prices.find((candidate) => candidate.id === event.target.value);
              if (requestedCurrency !== undefined && price !== undefined) {
                const params = new URLSearchParams(window.location.search);
                if (supportedCurrencySchema.safeParse(price.currency).success) params.set('currency', price.currency);
                else params.delete('currency');
                window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
              }
              dispatchCheckout({ type: 'priceSelected', priceId: event.target.value });
              if (appliedCoupon !== undefined) setAutoCouponCode(couponCode);
              discardCouponResult();
            }}
          >
            {priceOptions.map((price) => (
              <CheckoutPriceOption
                key={price.id}
                variant="outlined"
                selected={price.id === selectedPrice?.id}
                sx={{ px: '0.75rem', my: '0.3rem' }}
              >
                <FormControlLabel
                  value={price.id}
                  control={<Radio />}
                  label={priceLabel(
                    price,
                    formatOfferPrice(price.amountCents, price.currency, language, t.common.free),
                    t,
                  )}
                  data-testid={`checkout-price-${price.id}`}
                />
              </CheckoutPriceOption>
            ))}
          </RadioGroup>
        </FormControl>
      ) : null}
      {priceBlocked && !currencySwitch && priceOptions.length === 0 ? (
        <Button
          variant="text"
          data-testid="checkout-currency-reset"
          onClick={() => {
            const params = new URLSearchParams(window.location.search);
            params.delete('currency');
            changeSelection(`${window.location.pathname}?${params.toString()}`);
          }}
        >
          {t.checkout.currencyChoiceLabel}
        </Button>
      ) : null}
      {couponOffered ? (
        <CheckoutDisclosureRow
          label={appliedCoupon === undefined ? t.checkout.couponReveal : couponVisible ? t.checkout.couponLabel : (
            <>
              {t.checkout.couponAppliedRow({ code: appliedCoupon.breakdown.code })}{' '}
              <CheckoutNoWrap>{`−${money(appliedCoupon.breakdown.discountCents)}`}</CheckoutNoWrap>
            </>
          )}
          open={couponVisible && !testEnabled}
          onToggle={() => dispatchCheckout({ type: 'couponVisibilityChanged', visible: !couponVisible })}
          disabled={testEnabled}
          testId="checkout-coupon-reveal"
          after={testEnabled ? <CouponTestModeNote /> : null}
        >
          <CouponInputs
            code={couponCode}
            onCodeChange={(code) => {
              dispatchCheckout({ type: 'couponCodeChanged', couponCode: code });
              discardCouponResult();
            }}
            onApply={() => {
              if (priceBlocked) return;
              setAutoCouponCode(couponCode);
              setAutoValidatedFor(autoValidationKey);
              couponValidation.mutate({
                productId,
                ...(checkoutCurrency === undefined ? {} : { currency: checkoutCurrency }),
                ...(salesLinkSlug === undefined ? {} : { salesLinkSlug }),
                ...(variantSelections.length === 0 ? {} : { variantSelections }),
                ...(selectedPrice === null ? {} : { priceId: selectedPrice.id }),
                ...(couponEmail === undefined ? {} : { email: couponEmail }),
                couponCode,
              });
            }}
            validation={{ ...couponValidation, data: appliedCoupon }}
            currency={selectedCurrency}
            language={language}
            recurring={selectedPrice?.kind === 'recurring'}
            showLowestPrice={appliedCoupon?.breakdown.currency === selectedCurrency}
            variant="row"
            onRemove={removeCoupon}
          >
            {emailPlacement === 'coupon' ? emailField(t.checkout.couponEmailHint, false) : null}
          </CouponInputs>
        </CheckoutDisclosureRow>
      ) : null}
      {priceBlocked ? null : <CheckoutPriceBreakdown {...priceBreakdown} />}
    </Stack>
  );

  return (
    <CheckoutLayout
      summary={summary}
      summaryTotal={priceBlocked ? '—' : selectedPrice?.kind === 'recurring' ? priceLabel(selectedPrice, formattedPayable, t) : formattedPayable}
      summaryNeedsAttention={priceBlocked || soldOut || couponValidation.isError}
      footer={socialFooter}
      onSubmit={submit}
      disabled={pending}
      payDisabled={payDisabled}
    >
      {returnUrl === null ? null : <MuiLink href={returnUrl} sx={{ alignSelf: 'flex-start' }}>{t.checkout.backToShop}</MuiLink>}
      {inlineClientSecret === undefined ? null : <div ref={setWalletTarget} />}
      {signedInEmail !== null || emailPlacement === 'details' || optionalEmail || product.marketingConsents.length > 0 ? (
        <Stack useFlexGap spacing="0.625rem">
          <Typography variant="h2">{t.checkout.contactTitle}</Typography>
          {signedInEmail === null ? null : <Typography>{signedInEmail}</Typography>}
          {optionalEmail ? emailField(t.checkout.hostedEmailHint, false) : null}
          {emailPlacement === 'details' ? (
            <TermsFallbackLead line={termsFallbackLed ? t.checkout.termsOnPageFallbackEmail : null}>
              {emailField(t.checkout.emailHint, true)}
            </TermsFallbackLead>
          ) : null}
          <MarketingConsentFields
            consents={product.marketingConsents}
            selected={marketingConsentDefinitionIds}
            onChange={(definitionId, checked) => setMarketingConsentDefinitionIds((current) =>
              checked ? [...current, definitionId] : current.filter((id) => id !== definitionId))}
          />
        </Stack>
      ) : null}
      {shippingRequired && !priceBlocked ? (
        <DeliveryStep
          rates={shippingRates}
          unlockedRateIds={unlockedRateIds}
          productsTotalCents={selectedAmountCents}
          productsPayableCents={productsPayableCents}
          state={checkoutState}
          dispatch={dispatchCheckout}
          checkLocker={checkLocker}
          currency={selectedCurrency}
          language={language}
          geowidget={paymentConfig.data.inpostGeowidgetWithheld ? { status: 'withheld_for_staff' } : geowidgetAccess({
            token: paymentConfig.data.inpostGeowidgetToken,
            staffSession: paymentConfig.data.canTest,
            testMode: testEnabled,
          })}
          furgonetkaMap={!testEnabled && paymentConfig.data.stripeConfigured && !paymentConfig.data.canTest && !me.pending && me.data?.impersonation == null && me.data?.tenant?.staffRole == null ? paymentConfig.data.furgonetkaMap : undefined}
          disabled={pending}
          layout="cards"
        />
      ) : null}
      <PersonalizationField state={personalization} disabled={pending} />
      <Typography variant="h2">{t.checkout.paymentTitle}</Typography>
      <InvoiceFields invoice={invoice} />
      {termsOnPage ? (
        <TermsFallbackLead line={termsFallbackLed && emailPlacement !== 'details' ? t.checkout.termsOnPageFallbackTerms : null}>
          <TermsConsentField legal={legal} checked={termsAccepted} onChange={setTermsAccepted} />
        </TermsFallbackLead>
      ) : null}
      {testEnabled && !paymentConfig.data.canTest ? <Alert severity="info" data-testid="checkout-test-purchase-link">{t.checkout.testPurchaseLinkActive}</Alert> : null}
      {testToken.refused && !testEnabled ? <Alert severity="warning" data-testid="checkout-test-purchase-refused">{t.checkout.testPurchaseLinkRefused}</Alert> : null}
      {paymentConfig.data.canTest && (paymentConfig.data.testConfigured || testEnabled) ? <StripeTestModeControls
        testConfigured={paymentConfig.data.testConfigured}
        testEnabled={testEnabled}
        disabled={testSession.isPending || checkoutSession.isPending || inline.confirming}
        onChange={(enabled) => testSession.mutate({ enabled })}
        error={testSession.error}
      /> : null}
      <ProductSafetySummary entries={safetyEntries} multiProduct={multiProduct} />
      {inlineClientSecret !== undefined && typeof publishableKey === 'string' && walletTarget !== null ? (
        <Suspense fallback={<Typography role="status">{t.checkout.inlineLoading}</Typography>}>
          <LazyInlineStripePayment
            key={inlineClientSecret}
            clientSecret={inlineClientSecret}
            publishableKey={publishableKey}
            walletTarget={walletTarget}
            payableCents={payableCents}
            currency={selectedCurrency}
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
        label={payLabel}
        disabled={payDisabled}
        reason={payBlockedReason}
        note={payNote}
        testId="checkout-pay-cta"
        messages={(
          <>
            {paymentUnavailable ? <Alert severity="error">{t.checkout.paymentUnavailable}</Alert> : null}
            {lockerHold.failed ? <Alert severity="error">{t.errors.messageUnknown}</Alert> : null}
            {inline.unavailable && inlineOffered ? <Alert severity="info">{t.checkout.inlineUnavailable}</Alert> : null}
            {inlineError === null ? null : <Alert severity="error">{inlineError}</Alert>}
            {checkoutSession.isError && !stripeTermsRefused(checkoutSession.error) && !lockerRefusalError(checkoutSession.error)
              ? <Alert severity="error">{checkoutSessionError(checkoutSession.error, t)}</Alert> : null}
            {simulatePurchase.isError && !lockerRefusalError(simulatePurchase.error)
              ? <Alert severity="error">{checkoutSessionError(simulatePurchase.error, t)}</Alert> : null}
          </>
        )}
      />
      {simulationOffered ? (
        <Stack useFlexGap spacing="0.35rem">
          <Button
            type="button"
            variant="outlined"
            disabled={priceBlocked || couponResolving || soldOut || delivery.status === 'incomplete' || personalization.blocked || pending}
            onClick={simulate}
          >
            {payableCents === 0
              ? simulatePurchase.isPending
                ? t.checkout.freePending
                : t.checkout.freeOrderIdle
              : simulatePurchase.isPending
                ? t.checkout.submitPending
                : t.checkout.submitIdle({ price: formattedPayable })}
          </Button>
          <FinePrint component="p" variant="caption">
            {t.checkout.simulatedPaymentNote}
          </FinePrint>
        </Stack>
      ) : null}
    </CheckoutLayout>
  );
};
