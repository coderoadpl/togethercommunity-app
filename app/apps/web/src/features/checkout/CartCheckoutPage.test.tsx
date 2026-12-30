import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CART_CURRENCY_MISMATCH_MESSAGE, checkoutCartInputSchema, checkoutSessionInputSchema, HOSTED_CART_PATH } from '#core/domain/index.js';
import type { PublicOfferOutput } from '#core/contract/index.js';
import { storefrontCart } from '#core/domain/storefront-cart.js';
import { storefrontCheckoutAddress } from '#core/domain/storefront-product.js';

import { actions } from '../../api.js';
import { HostStorefrontContext, HostSurfaceOriginsContext } from '../../host-surfaces.js';
import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/language.js';
import { languagePreference } from '../../theme-mode.js';
import { pl } from '../../i18n/pl.js';
import { formatPrice } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CartCheckoutPage } from './CartCheckoutPage.js';
import { CheckoutPage } from './CheckoutPage.js';
import { expectedInlineUnavailablePl } from './inline-fallback.expected.pl.js';

const analytics = vi.hoisted(() => ({ loadGoogleTag: vi.fn(), loadMetaPixel: vi.fn(), trackCheckoutPurchase: vi.fn() }));
vi.mock('./analytics.js', () => analytics);

const poster = '00000000-0000-4000-8000-0000000000a1';
const ebook = '00000000-0000-4000-8000-0000000000a2';
const organizer = '00000000-0000-4000-8000-0000000000a3';
const journal = '00000000-0000-4000-8000-0000000000a4';
const bag = '00000000-0000-4000-8000-0000000000a5';
const mug = '00000000-0000-4000-8000-0000000000a6';
const pln = (cents: number) => formatPrice(cents, 'PLN', 'en');
const eur = (cents: number) => formatPrice(cents, 'EUR', 'en');
const exact = (value: string) => new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')}$`, 'u');
const lockerOption = new RegExp(`^Parcel locker — ${pln(1499).replace('.', '\\.')}`, 'u');
const shopReturnUrl = 'https://shop.example.test/cart?order=88&lang=en';
const analyticsConfig = { cookieScope: 'host' as const, metaPixelId: '12345678', tagId: 'G-ABC1234', consentCookieName: 'consent', consentCookieValue: null, loadWithoutConsent: true };

const products = {
  [poster]: {
    id: poster, type: 'physical', deliveryMethod: 'shipping', slug: 'poster', title: 'Poster', description: '', coverUrl: null,
    priceCents: 3500, currency: 'PLN', maxQuantity: 10, prices: [{ id: 'price-poster', kind: 'one_time', interval: null, amountCents: 3500, currency: 'PLN' }],
    marketingConsents: [{ definitionId: 'news', label: 'Send me news', doubleOptIn: false, documentUrl: null }],
    compliance: {
      manufacturerName: 'Print House', manufacturerAddress: 'Main Street 1', manufacturerEmail: 'safety@example.org', manufacturerOutsideEu: true,
      responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Example Street 2, Warsaw', responsiblePersonEmail: 'eu-rep@example.org',
      modelIdentifier: 'P-1', batchIdentifier: null, safetyWarningsHtml: '', instructionsUrl: null,
    },
  },
  [ebook]: {
    id: ebook, type: 'digital_download', deliveryMethod: 'pickup', slug: 'ebook', title: 'E-book', description: '', coverUrl: null,
    priceCents: 2500, currency: 'PLN', prices: [{ id: 'price-ebook', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN' }],
    marketingConsents: [{ definitionId: 'news', label: 'Send me news', doubleOptIn: false, documentUrl: null }],
  },
  [organizer]: {
    id: organizer, type: 'digital_download', deliveryMethod: 'pickup', slug: 'cart', title: 'Cart Organizer', description: '', coverUrl: null,
    priceCents: 1500, currency: 'PLN', prices: [{ id: 'price-organizer', kind: 'one_time', interval: null, amountCents: 1500, currency: 'PLN' }],
  },
  [journal]: {
    id: journal, type: 'digital_download', deliveryMethod: 'pickup', slug: 'journal', title: 'Journal', description: '', coverUrl: null,
    priceCents: 4000, currency: 'PLN', marketingConsents: [], prices: [
      { id: 'price-journal-monthly', kind: 'recurring', interval: 'month', amountCents: 900, currency: 'PLN' },
      { id: 'price-journal', kind: 'one_time', interval: null, amountCents: 4000, currency: 'PLN' },
    ],
  },
  [bag]: {
    id: bag, type: 'physical', deliveryMethod: 'pickup', slug: 'bag', title: 'Bag', description: '', coverUrl: null,
    priceCents: 1000, currency: 'PLN', maxQuantity: 10, marketingConsents: [], prices: [
      { id: 'price-bag-small', kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN' },
      { id: 'price-bag-large', kind: 'one_time', interval: null, amountCents: 1200, currency: 'PLN' },
    ],
  },
  [mug]: {
    id: mug, type: 'physical', deliveryMethod: 'shipping', slug: 'mug', title: 'Mug', description: '', coverUrl: null,
    priceCents: 1200, currency: 'EUR', maxQuantity: 10, marketingConsents: [], prices: [{ id: 'price-mug', kind: 'one_time', interval: null, amountCents: 1200, currency: 'EUR' }],
  },
};

const lowStock = (available: number) => ({ stock: { tracked: true, soldOut: false, low: true, available }, maxQuantity: available });
const soldOutStock = { stock: { tracked: true, soldOut: true, low: true, available: 0 }, maxQuantity: 0 };

const furgonetkaPointRate = {
  id: 'furgonetka-point', label: 'Furgonetka point', amountCents: 1377, carrier: 'furgonetka', pickupPoint: 'furgonetka_point',
  furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' },
} as const;
const shippingRates = [
  { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker' },
  { id: 'courier', label: 'Courier', amountCents: 1999, carrier: 'other', pickupPoint: 'none' },
];

const serve = (input: {
  catalogue?: readonly string[];
  token?: string | null;
  checkoutReturnOrigins?: string[];
  freeFromCents?: number;
  onlyRate?: string;
  shippingRates?: readonly (typeof shippingRates[number] | typeof furgonetkaPointRate)[];
  canTest?: boolean;
  testEnabled?: boolean;
  missing?: readonly string[];
  overrides?: Readonly<Record<string, Record<string, unknown>>>;
  requests?: string[];
  sessionError?: string;
  sessionRefusal?: { status: number; error: Record<string, unknown> };
  onSession?: (body: unknown) => void;
  onCoupon?: (body: unknown) => void;
} = {}) => {
  const record = (request: Request) => input.requests?.push(`${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`);
  const rates = input.shippingRates ?? shippingRates;
  server.use(
    http.get('/api/public/offer', ({ request }) => {
      record(request);
      const ref = new URL(request.url).searchParams.get('productRef') ?? '';
      if (ref === '' && input.catalogue !== undefined) return HttpResponse.json({ ok: true, data: {
        tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1,
        products: Object.values(products).filter((entry) => input.catalogue?.includes(entry.id))
          .map((entry) => ({ ...entry, vatRate: 23, ...input.overrides?.[entry.id] })),
      } });
      const product = Object.entries(products).find(([id, entry]) => (id === ref || entry.slug === ref) && !(input.missing ?? []).includes(id))?.[1];
      return product === undefined
        ? HttpResponse.json({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1, products: [] } })
        : HttpResponse.json({ ok: true, data: {
          tenant: { slug: 'acme', name: 'Acme School', legal: { termsUrl: 'https://acme.example/terms', privacyUrl: null } },
          contentVersion: 1, products: [{ ...product, ...input.overrides?.[product.id] }],
        } });
    }),
    http.get('/api/public/payment-config', ({ request }) => {
      record(request);
      return HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false, analytics: analyticsConfig,
        shippingRates: rates.filter((rate) => input.onlyRate === undefined || rate.id === input.onlyRate).map((rate) => rate.id === 'courier' ? { ...rate, freeFromCents: input.freeFromCents } : rate),
        checkoutReturnOrigins: input.checkoutReturnOrigins ?? [],
        inpostGeowidgetToken: input.token ?? null, canTest: input.canTest ?? false,
        testConfigured: input.canTest === true || input.testEnabled === true, testEnabled: input.testEnabled ?? false,
      } });
    }),
    http.post('/api/public/checkout/session', async ({ request }) => {
      record(request);
      input.onSession?.(await request.json());
      return input.sessionRefusal === undefined
        ? HttpResponse.json({ ok: false, error: { code: 'validation', message: input.sessionError ?? 'Stop before redirect' } }, { status: 400 })
        : HttpResponse.json({ ok: false, error: input.sessionRefusal.error }, { status: input.sessionRefusal.status });
    }),
    http.post('/api/public/checkout/coupon', async ({ request }) => {
      record(request);
      const body: unknown = await request.json();
      input.onCoupon?.(body);
      const currency = z.object({ currency: z.string().optional() }).parse(body).currency ?? 'PLN';
      const originalCents = currency === 'EUR' ? 500 : 9500;
      return HttpResponse.json({ ok: true, data: {
        breakdown: { couponId: 'coupon', code: 'CART', originalCents, discountCents: originalCents / 10, finalCents: originalCents * 0.9, lowestPriceLast30DaysCents: originalCents, currency },
        recurringDuration: 'first_invoice',
      } });
    }),
  );
};

const renderCart = (path: string, localized = false, storefront?: { mode: 'builtin' | 'external' }) => {
  window.history.replaceState(null, '', path);
  const root = createRootRoute({ component: CartCheckoutPage });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [path] }) });
  const page = <RouterProvider router={router} />;
  return renderWithProviders(
    <HostSurfaceOriginsContext value={{ member: 'https://members.example.net', storefront: 'https://shop.example.net', checkout: 'https://pay.example.net' }}>
      <HostStorefrontContext value={storefront === undefined ? undefined : { ...storefront, externalOrigin: null }}>
        {localized ? <LanguageProvider>{page}</LanguageProvider> : page}
      </HostStorefrontContext>
    </HostSurfaceOriginsContext>,
  );
};

const line = (productId: string) => within(screen.getByTestId(`cart-line-${productId}`));
const summaryAmount = (row: 'products' | 'discount' | 'delivery' | 'vat' | 'total') => within(screen.getByTestId(`cart-summary-${row}`)).getByRole('definition');
const summaryRows = () => within(screen.getByTestId('cart-summary')).getAllByRole('term').map((term) => `${term.textContent ?? ''} ${term.nextElementSibling?.textContent ?? ''}`);

const offerQueryKey = (ref: string) => ref === '' ? actions.publicOffer.queryKey : actions.checkoutOffer(ref).queryKey;

const returningSourceCases = [
  { name: 'initial offer', original: [ebook, organizer], removed: organizer, remaining: ebook, activeRef: ebook, returningRef: organizer },
  { name: 'catalogue', original: [ebook], removed: organizer, remaining: ebook, activeRef: ebook, returningRef: '' },
  { name: 'initial offer after catalogue refresh', original: [ebook], removed: ebook, remaining: organizer, activeRef: '', returningRef: ebook },
] as const;

const openReturningSourceCart = async (scenario: typeof returningSourceCases[number]) => {
  const bodies: unknown[] = [];
  const reads: string[] = [];
  const state: { version: number; versionsByRef: Record<string, number>; failedRef: string | null; heldRef: string | null; barrier: Promise<void> } = {
    version: 1, versionsByRef: {}, failedRef: null, heldRef: null, barrier: Promise.resolve(),
  };
  serve({ onSession: (body) => bodies.push(body) });
  server.use(http.get('/api/public/offer', async ({ request }) => {
    const ref = new URL(request.url).searchParams.get('productRef') ?? '';
    reads.push(ref);
    if (ref === state.heldRef) await state.barrier;
    if (ref === state.failedRef) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Offer refresh refused' } }, { status: 500 });
    const version = state.versionsByRef[ref] ?? state.version;
    const increase = (version - 1) * 100;
    return HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School', legal: {
        termsUrl: `https://shop.example.test/terms-v${version}`, privacyUrl: `https://shop.example.test/privacy-v${version}`,
      }, socialLinks: [{ label: 'Seller', url: `https://shop.example.test/seller-v${version}` }] },
      contentVersion: version,
      products: [products[ebook], products[organizer]].filter((product) => ref === '' || product.id === ref).map((product) => ({
        ...product, vatRate: 23, priceCents: product.priceCents + increase,
        prices: product.prices.map((price) => ({ ...price, amountCents: price.amountCents + increase })),
      })),
    } });
  }));
  const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${scenario.original.map((id) => `${id}.1`).join('~')}`);
  await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
  await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
  if (!scenario.original.some((id) => id === organizer)) {
    await userEvent.click(await screen.findByRole('button', { name: en.checkout.addItemFor({ title: products[organizer].title }) }));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
  }
  await userEvent.click(line(scenario.removed).getByRole('button', { name: en.checkout.cartRemove({ title: products[scenario.removed].title }) }));
  const queryKey = offerQueryKey(scenario.activeRef);
  return {
    state, reads, bodies, queryClient,
    refreshRemaining: () => queryClient.refetchQueries({ queryKey, exact: true }),
    add: () => screen.getByRole('button', { name: en.checkout.addItemFor({ title: products[scenario.removed].title }) }),
    holdReturning: () => {
      let release: () => void = () => undefined;
      state.heldRef = scenario.returningRef;
      state.barrier = new Promise<void>((resolve) => { release = resolve; });
      reads.length = 0;
      return () => { state.heldRef = null; release(); };
    },
  };
};

const phoneStyle = (element: Element | null, property: string) => [...document.querySelectorAll('style')]
  .flatMap((style) => [...(style.sheet?.cssRules ?? [])])
  .flatMap((rule) => rule instanceof CSSMediaRule && rule.media.mediaText.replace(/\s/gu, '') === '(min-width:0px)' ? [...rule.cssRules] : [])
  .flatMap((rule) => rule instanceof CSSStyleRule && element?.matches(rule.selectorText) === true ? [rule.style.getPropertyValue(property)] : [])
  .find((value) => value !== '');

const SingleProductCheckout = () => <CheckoutPage productRef={useParams({ strict: false }).productRef ?? ''} />;

const renderCheckoutRoutes = (path: string, localized = false) => {
  window.history.replaceState(null, '', path);
  const root = createRootRoute({ component: Outlet });
  const cart = createRoute({ getParentRoute: () => root, path: HOSTED_CART_PATH, component: CartCheckoutPage });
  const single = createRoute({ getParentRoute: () => root, path: '/checkout/$productRef', component: SingleProductCheckout });
  const router = createRouter({ routeTree: root.addChildren([cart, single]), history: createMemoryHistory({ initialEntries: [path] }) });
  const page = <RouterProvider router={router} />;
  return renderWithProviders(localized ? <LanguageProvider>{page}</LanguageProvider> : page);
};

type ConfirmOutcome = { type: 'error'; error: { message: string } } | { type: 'success' };
const confirmPayment = vi.hoisted(() => vi.fn(async (): Promise<ConfirmOutcome> => ({ type: 'error', error: { message: 'Try another card' } })));
const stripeBoundary = vi.hoisted(() => ({ loads: true, pending: false, elementsFail: false }));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: async () => (stripeBoundary.pending ? new Promise(() => undefined) : stripeBoundary.loads ? {} : null) }));
vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutElementsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ExpressCheckoutElement: () => <div data-testid="express-wallet" />,
  PaymentElement: () => <div data-testid="card-fields" />,
  useCheckoutElements: () => stripeBoundary.elementsFail
    ? { type: 'error', error: { message: 'Elements failed' } }
    : { type: 'success', checkout: {
      id: 'cs_live_example', livemode: true, canConfirm: true, confirm: confirmPayment,
      currency: 'pln', total: { total: { amount: 'PLN 25.00', minorUnitsAmount: 2500 } },
    } },
}));

const requestSchemas = { cart: checkoutCartInputSchema, single: checkoutSessionInputSchema };

const inlineSessionBody = z.object({ inline: z.literal(true).optional(), expectedMode: z.enum(['live', 'test']).optional(), inlineAttemptId: z.string().optional() });

const serveInlineCheckout = () => {
  const bodies: z.infer<typeof inlineSessionBody>[] = [];
  const retired: unknown[] = [];
  serve();
  server.use(anonymousMe(),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false, stripePublishableKey: 'pk_live_example',
    } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      const body = inlineSessionBody.parse(await request.json());
      bodies.push(body);
      return HttpResponse.json({ ok: true, data: body.inline === true
        ? { clientSecret: 'cs_live_example_secret', inlineGeneration: bodies.length } : { url: 'https://checkout.example.test/hosted' } });
    }),
    http.post('/api/public/checkout/inline-retire', async ({ request }) => {
      retired.push(await request.json());
      return HttpResponse.json({ ok: true, data: { retired: true } });
    }),
  );
  return { bodies, retired };
};

const openInlineCheckout = async (kind: 'cart' | 'single') => {
  if (kind === 'cart') renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
  else renderCheckoutRoutes(`/checkout/${ebook}`);
  const email = await screen.findByLabelText(en.checkout.emailLabel);
  await userEvent.type(email, 'buyer@example.test');
  await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
  await userEvent.click(screen.getByTestId('checkout-pay-cta'));
  return email;
};

beforeEach(() => {
  stripeBoundary.loads = true;
  stripeBoundary.pending = false;
  stripeBoundary.elementsFail = false;
});

describe('inline payment attempt', () => {
  beforeEach(() => {
    confirmPayment.mockReset();
  });

  it.each([
    { kind: 'cart', viewer: 'a buyer', staff: { canTest: false } },
    { kind: 'single', viewer: 'a buyer', staff: { canTest: false } },
    { kind: 'cart', viewer: 'a staff session in live mode', staff: { canTest: true, testConfigured: true, testEnabled: false } },
    { kind: 'single', viewer: 'a staff session in live mode', staff: { canTest: true, testConfigured: true, testEnabled: false } },
    { kind: 'cart', viewer: 'a staff session in test mode', staff: { canTest: true, testConfigured: true, testEnabled: true } },
    { kind: 'single', viewer: 'a staff session in test mode', staff: { canTest: true, testConfigured: true, testEnabled: true } },
  ] as const)('names the shown mode and no inline attempt in a hosted $kind request for $viewer from a page that never held an inline session', async ({ kind, staff }) => {
    const bodies: unknown[] = [];
    serve();
    server.use(anonymousMe(),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false, ...staff } })),
      http.post('/api/public/checkout/session', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Stop before redirect' } }, { status: 400 });
      }),
    );
    await openInlineCheckout(kind);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty('inlineAttemptId');
    expect(bodies[0]).not.toHaveProperty('inline');
    expect(bodies[0]).toHaveProperty('expectedMode', 'testEnabled' in staff && staff.testEnabled ? 'test' : 'live');
    expect(requestSchemas[kind].safeParse(bodies[0]).success).toBe(true);
  });

  it.each(['cart', 'single'] as const)('freezes the order while a payment is confirming and retires the replaced session afterwards: %s', async (kind) => {
    const { bodies, retired } = serveInlineCheckout();
    let settle: (outcome: ConfirmOutcome) => void = () => undefined;
    confirmPayment.mockImplementation(() => new Promise<ConfirmOutcome>((resolve) => { settle = resolve; }));
    const email = await openInlineCheckout(kind);
    const card = await screen.findByTestId('card-fields');
    const pay = screen.getByTestId('checkout-pay-cta');
    await userEvent.click(pay);
    await waitFor(() => expect(confirmPayment).toHaveBeenCalledOnce());
    expect(pay).toHaveTextContent(en.checkout.payPending);
    expect(email).toBeDisabled();
    await userEvent.type(email, 'x');
    expect(email).toHaveValue('buyer@example.test');
    expect(screen.getByTestId('card-fields')).toBe(card);
    expect(retired).toEqual([]);

    await act(async () => settle({ type: 'error', error: { message: 'Try another card' } }));
    expect(await screen.findByText('Try another card')).toBeVisible();
    await userEvent.type(email, 'x');
    await waitFor(() => expect(screen.queryByTestId('card-fields')).toBeNull());
    const attemptId = bodies[0]?.inlineAttemptId;
    expect(attemptId).toEqual(expect.any(String));
    await waitFor(() => expect(retired).toEqual([{ attemptId, generation: 1 }]));

    await userEvent.click(pay);
    await screen.findByTestId('card-fields');
    expect(bodies.map((body) => body.inlineAttemptId)).toEqual([attemptId, attemptId]);
  });

  it.each([
    ['cart', 'loader'], ['single', 'loader'], ['cart', 'elements'], ['single', 'elements'],
  ] as const)('falls back to the hosted payment page with a fresh session when the %s form cannot start its %s', async (kind, failure) => {
    if (failure === 'loader') stripeBoundary.loads = false;
    else stripeBoundary.elementsFail = true;
    const { bodies, retired } = serveInlineCheckout();
    await openInlineCheckout(kind);
    expect(await screen.findByText(en.checkout.inlineUnavailable)).toBeVisible();
    expect(screen.queryByTestId('card-fields')).toBeNull();
    await waitFor(() => expect(retired).toEqual([{ attemptId: bodies[0]?.inlineAttemptId, generation: 1 }]));

    const assign = vi.fn();
    const current = window.location;
    vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...current, assign }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://checkout.example.test/hosted'));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty('inline');
    expect(bodies.map((body) => body.expectedMode)).toEqual(['live', 'live']);
    expect(bodies[1]?.inlineAttemptId).toBe(bodies[0]?.inlineAttemptId);
    expect(confirmPayment).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it.each(['idle', 'confirming'] as const)('keeps an %s inline session after its last unit is reserved', async (phase) => {
    const { retired, bodies } = serveInlineCheckout();
    let settle: (outcome: ConfirmOutcome) => void = () => undefined;
    confirmPayment.mockImplementation(() => new Promise<ConfirmOutcome>((resolve) => { settle = resolve; }));
    const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    const email = await screen.findByLabelText(en.checkout.emailLabel);
    await userEvent.type(email, 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    const card = await screen.findByTestId('card-fields');
    if (phase === 'confirming') {
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(confirmPayment).toHaveBeenCalledOnce());
    }
    await act(async () => {
      queryClient.setQueryData<PublicOfferOutput>(actions.checkoutOffer(ebook).queryKey, (data) => data === undefined ? undefined : {
        ...data, products: data.products.map((product) => ({ ...product, ...soldOutStock })),
      });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });
    expect(screen.getByTestId('card-fields')).toBe(card);
    expect(screen.queryByText(en.checkout.cartLineSoldOut, { exact: false })).not.toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(retired).toEqual([]);
    if (phase === 'confirming') {
      await act(async () => { settle({ type: 'error', error: { message: 'Reservation payment refused' } }); });
      expect(await screen.findByText('Reservation payment refused')).toBeVisible();
      expect(screen.getByTestId('card-fields')).toBe(card);
      expect(retired).toEqual([]);
    }
    await userEvent.type(email, 'x');
    await waitFor(() => expect(screen.queryByTestId('card-fields')).not.toBeInTheDocument());
    await waitFor(() => expect(retired).toHaveLength(1));
    expect(bodies).toHaveLength(1);
  });

  it('keeps the inline card form when only stock changes after session creation', async () => {
    const { retired } = serveInlineCheckout();
    const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    const card = await screen.findByTestId('card-fields');
    await act(async () => {
      queryClient.setQueryData<PublicOfferOutput>(actions.checkoutOffer(ebook).queryKey, (data) => data === undefined ? undefined : {
        ...data,
        products: data.products.map((product) => ({ ...product, stock: { ...product.stock, available: product.stock.available === null ? 9 : Math.max(0, product.stock.available - 1) } })),
      });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });
    expect(queryClient.getQueryData<PublicOfferOutput>(actions.checkoutOffer(ebook).queryKey)?.products[0]?.stock.available).not.toBeNull();
    expect(screen.getByTestId('card-fields')).toBe(card);
    expect(retired).toEqual([]);
  });
});

it.each([
  ['cart', 'en'], ['single', 'en'], ['cart', 'pl'], ['single', 'pl'],
] as const)('offers the existing hosted retry when a pending %s loader expires in %s', async (kind, language) => {
  stripeBoundary.pending = true;
  confirmPayment.mockReset();
  const { bodies, retired } = serveInlineCheckout();
  languagePreference.save(language);
  const messages = language === 'pl' ? pl : en;
  const schedule = vi.spyOn(globalThis, 'setTimeout');
  const assign = vi.fn();
  const current = window.location;
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...current, assign }));
  try {
    if (kind === 'cart') renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`, true);
    else renderCheckoutRoutes(`/checkout/${ebook}`, true);
    await userEvent.type(await screen.findByLabelText(messages.checkout.emailLabel), 'buyer@example.test');
    const checkboxes = screen.getAllByRole('checkbox');
    const terms = checkboxes.find((checkbox) => checkbox.getAttribute('required') !== null);
    expect(terms).toBeDefined();
    if (terms === undefined) throw new Error('Terms checkbox is missing');
    await userEvent.click(terms);
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await screen.findByText(messages.checkout.inlineLoading);
    const deadline = await waitFor(() => {
      const registered = schedule.mock.calls.find(([, delay]) => delay === 20_000)?.[0];
      if (typeof registered !== 'function') throw new Error('Stripe loader deadline is missing');
      return registered;
    });
    await act(async () => { deadline(); });
    const expectedSentence = language === 'pl'
      ? expectedInlineUnavailablePl
      : 'The payment form could not load. Continue on the secure payment page.';
    expect(await screen.findByText(expectedSentence)).toBeVisible();
    await waitFor(() => expect(retired).toEqual([{ attemptId: bodies[0]?.inlineAttemptId, generation: 1 }]));
    expect(screen.queryByTestId('card-fields')).toBeNull();
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://checkout.example.test/hosted'));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty('inline');
    expect(bodies[1]?.inlineAttemptId).toBe(bodies[0]?.inlineAttemptId);
    expect(confirmPayment).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['cart', 'single'])('creates one session only on explicit submit and invalidates it on buyer edit: %s', async (kind) => {
  const bodies: unknown[] = [];
  serve();
  server.use(anonymousMe(),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false, stripePublishableKey: 'pk_live_example',
    } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true, data: { clientSecret: 'cs_live_example_secret', inlineGeneration: 1 } });
    }),
  );
  if (kind === 'cart') renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
  else renderCheckoutRoutes(`/checkout/${ebook}`);
  const email = await screen.findByLabelText(en.checkout.emailLabel);
  await userEvent.type(email, 'buyer@example.test');
  await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
  expect(bodies).toHaveLength(0);
  const pay = screen.getByTestId('checkout-pay-cta');
  await userEvent.click(pay);
  const card = await screen.findByTestId('card-fields');
  expect(bodies).toEqual([expect.objectContaining({ inline: true, inlinePublishableKey: 'pk_live_example', expectedMode: 'live', email: 'buyer@example.test', termsAccepted: true })]);
  expect(screen.getByTestId('express-wallet').compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(en.checkout.paymentTitle).compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(card.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  confirmPayment.mockClear();
  await userEvent.click(pay);
  expect(await screen.findByText('Try another card')).toBeVisible();
  expect(confirmPayment).toHaveBeenCalledExactlyOnceWith({});
  expect(screen.getByTestId('card-fields')).toBe(card);
  await userEvent.type(email, 'x');
  expect(screen.queryByTestId('card-fields')).toBeNull();
  expect(bodies).toHaveLength(1);
});

describe('hosted cart checkout', () => {
  it.each(['replace', 'email', 'refused'] as const)('removes unlocked delivery and clears its selection when the coupon becomes invalid by %s', async (change) => {
    serve({ onlyRate: 'courier' });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon', code: 'EXAMPLE', originalCents: 9500, discountCents: 1, finalCents: 9499, lowestPriceLast30DaysCents: 9500, currency: 'PLN' },
      recurringDuration: 'first_invoice', unlockedShippingRates: [{ id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none' }],
    } })));
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(screen.queryByTestId('checkout-delivery-invited')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Courier/u })).toBeChecked());
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'EXAMPLE');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    const radio = await screen.findByRole('radio', { name: /Invited collection/u });
    expect(screen.getByText(en.shipping.couponDeliveryUnlocked)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Courier/u })).toBeChecked());
    expect(radio).not.toBeChecked();
    await userEvent.click(radio);
    if (change === 'email') await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'x');
    else if (change === 'replace') await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'X');
    else {
      server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Coupon cannot be applied' } }, { status: 400 })));
      await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
      expect(await screen.findByTestId('checkout-coupon-error')).toBeInTheDocument();
    }
    await waitFor(() => expect(screen.queryByTestId('checkout-delivery-invited')).not.toBeInTheDocument());
    expect(screen.getByText(en.shipping.couponDeliveryCleared)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Courier/u })).not.toBeChecked();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.queryByText(en.shipping.couponDeliveryUnlocked)).not.toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    analytics.loadGoogleTag.mockReturnValue(true);
    analytics.loadMetaPixel.mockReturnValue(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.getElementById('inpost-geowidget-script')?.remove();
    document.getElementById('inpost-geowidget-style')?.remove();
  });

  const narrowScreen = () => vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media.startsWith('not all and'), media,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));

  it('keeps contact and the live total visible before add-ons and preserves edits when toggling the mobile cart', async () => {
    narrowScreen();
    serve({ catalogue: [ebook, organizer] });
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    const toggle = await screen.findByRole('button', { name: en.checkout.summaryShow });
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    const total = screen.getByTestId('checkout-mobile-summary-total');
    const email = screen.getByLabelText(en.checkout.emailLabel);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(panel).not.toBeVisible();
    expect(screen.queryByRole('button', { name: /^Add: /u })).not.toBeInTheDocument();
    expect(total).toHaveTextContent(exact(pln(2500)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveAccessibleDescription(en.checkout.nextStep({ email: false, address: false, terms: false }));
    expect(email).toBeVisible();
    await userEvent.type(email, 'buyer@example.org');
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: en.checkout.addItemFor({ title: 'Cart Organizer' }) }));
    expect(total).toHaveTextContent(exact(pln(4000)));
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(panel).not.toBeVisible();
    expect(email).toHaveValue('buyer@example.org');
    expect(total).toHaveTextContent(exact(pln(4000)));
    await userEvent.click(screen.getByRole('button', { name: en.checkout.cartTitle }));
    expect(screen.getByRole('complementary')).toHaveFocus();
    expect(screen.getByTestId(`cart-line-${organizer}`)).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveFocus();
    expect(panel).not.toBeVisible();
  });

  it('exposes the required removal action for a sold-out line on mobile', async () => {
    narrowScreen();
    serve({ overrides: { [poster]: soldOutStock } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    expect(await screen.findByTestId('checkout-summary-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(line(poster).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) })).toBeVisible();
  });

  it('adds only available same-currency offers to the cart without losing contact, recalculating VAT and the submitted lines', async () => {
    const bodies: unknown[] = [];
    serve({ catalogue: [poster, ebook, organizer, mug, bag], overrides: { [poster]: soldOutStock, [ebook]: { vatRate: 23 } }, onSession: (body) => bodies.push(body) });
    const cart = renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    const rail = await screen.findByRole('complementary', { name: en.checkout.cartTitle });
    const add = await within(rail).findByRole('button', { name: en.checkout.addItemFor({ title: 'Cart Organizer' }) });
    expect(within(rail).getAllByRole('button', { name: /^Add: /u })).toEqual([add]);
    const contact = screen.getByLabelText(en.checkout.emailLabel);
    await userEvent.type(contact, 'buyer@example.org');
    await userEvent.click(add);
    expect(contact).toHaveValue('buyer@example.org');
    expect(window.location.search).not.toContain('buyer');
    expect(within(rail).getByTestId(`cart-line-${organizer}`)).toBeVisible();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(4000)));
    expect(within(screen.getByTestId('cart-summary-vat')).getByRole('definition')).toHaveTextContent(exact(pln(747)));
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ email: 'buyer@example.org', lines: [{ productId: ebook, quantity: 1 }, { productId: organizer, quantity: 1 }] }));
    cart.unmount();
    renderCart(`${HOSTED_CART_PATH}?status=cancelled&lines=${ebook}.1~${organizer}.1`);
    await userEvent.click(await screen.findByRole('button', { name: en.checkout.retry }));
    expect(await screen.findByTestId(`cart-line-${organizer}`)).toBeVisible();
    expect(screen.getByTestId(`cart-line-${ebook}`)).toBeVisible();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(4000)));
  });

  it.each(['single', 'cart'] as const)('renders and submits an explicit EUR fixed price on the %s page', async (path) => {
    const bodies: unknown[] = [];
    const coupons: unknown[] = [];
    server.use(anonymousMe());
    serve({ overrides: { [ebook]: { prices: [...products[ebook].prices,
      { id: 'price-ebook-eur', kind: 'one_time', interval: null, amountCents: 500, currency: 'EUR' }],
    } }, onSession: (body) => bodies.push(body), onCoupon: (body) => coupons.push(body) });
    if (path === 'cart') renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1&currency=EUR`);
    else {
      window.history.replaceState(null, '', `/checkout/${ebook}?currency=EUR`);
      const root = createRootRoute({ component: () => <CheckoutPage productRef={ebook} /> });
      const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [`/checkout/${ebook}?currency=EUR`] }) });
      renderWithProviders(<RouterProvider router={router} />);
    }
    const choices = await screen.findByRole('radiogroup', { name: en.checkout.currencyChoiceLabel });
    expect(within(choices).getByRole('radio', { name: /EUR/u })).toBeChecked();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(eur(500));
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ currency: 'EUR' }));
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await waitFor(() => expect(coupons[0]).toMatchObject({ currency: 'EUR', couponCode: 'CART' }));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(eur(450)));
    expect(await screen.findByText(en.checkout.omnibusLowest({ price: eur(500) }))).toBeVisible();
  });

  it('requires an explicit choice among duplicate prices in the requested currency', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCheckoutRoutes('/checkout/bag?currency=PLN');
    const prices = await screen.findByRole('radiogroup', { name: en.checkout.priceChoiceLabel });
    expect(within(prices).getAllByRole('radio').every((radio) => !radio.hasAttribute('checked'))).toBe(true);
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    await userEvent.click(within(screen.getByTestId('checkout-price-price-bag-large')).getByRole('radio'));
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ priceId: 'price-bag-large', currency: 'PLN' }));
  });

  it.each([
    { name: 'duplicate base-currency prices', slug: 'bag', id: bag, prices: products[bag].prices, expected: null },
    { name: 'a one-time price in another currency listed before the base-currency prices', slug: 'bag', id: bag,
      prices: [{ id: 'bag-eur', kind: 'one_time', interval: null, amountCents: 500, currency: 'EUR' }, ...products[bag].prices], expected: null },
    { name: 'a one-time price in another currency listed before a recurring base-currency price', slug: 'journal', id: journal,
      prices: [{ id: 'journal-eur', kind: 'one_time', interval: null, amountCents: 500, currency: 'EUR' }, ...products[journal].prices.slice(0, 1)], expected: 'journal-eur' },
    { name: 'a recurring price listed before a one-time price', slug: 'journal', id: journal, prices: products[journal].prices, expected: 'price-journal' },
  ])('uses the configured default or requires a choice without a named currency: $name', async ({ slug, id, prices, expected }) => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body), overrides: { [id]: { prices } } });
    renderCheckoutRoutes(`/checkout/${slug}`);
    await screen.findByRole('radiogroup', { name: en.checkout.priceChoiceLabel });
    const selected = expected ?? prices[0]?.id;
    if (expected === null) {
      expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
      expect(screen.getByText(en.checkout.priceSelectionRequired)).toBeVisible();
      await userEvent.click(within(screen.getByTestId(`checkout-price-${selected}`)).getByRole('radio'));
    }
    expect(within(screen.getByTestId(`checkout-price-${selected}`)).getByRole('radio')).toBeChecked();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ priceId: selected }));
    expect(bodies[0]).not.toHaveProperty('currency');
  });

  it.each([0, 4900])('blocks an unpriced standalone product despite its base amount of %i', async (priceCents) => {
    const requests: string[] = [];
    serve({ requests, overrides: { [ebook]: { prices: [], priceCents } } });
    renderCheckoutRoutes('/checkout/ebook?code=CART');
    await screen.findByRole('heading', { name: 'E-book' });
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.getByText('No price is available in the requested currency. Choose another currency.')).toBeVisible();
    expect(screen.queryByText(en.common.free)).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-breakdown-total')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(requests.some((request) => request.startsWith('POST'))).toBe(false);
  });

  it('blocks payment and coupon previews when the requested currency has no price', async () => {
    const requests: string[] = [];
    serve({ requests });
    renderCheckoutRoutes('/checkout/ebook?currency=USD&code=CART');
    await screen.findByRole('heading', { name: 'E-book' });
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.getByText('No price is available in the requested currency. Choose another currency.')).toBeVisible();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(en.checkout.currencyChoiceLabel);
    expect(screen.queryByText(en.common.free)).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-breakdown-total')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(requests.some((request) => request.startsWith('POST'))).toBe(false);
  });

  it('hides delivery rates and offers a way back when the requested currency has no price', async () => {
    serve({});
    const location = window.location;
    const assign = vi.fn();
    const spy = vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
    try {
      renderCheckoutRoutes('/checkout/poster?currency=USD&code=CART');
      await screen.findByRole('heading', { name: 'Poster' });
      expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
      expect(screen.queryByText(/Courier/u)).not.toBeInTheDocument();
      expect(screen.queryByText(/Parcel locker/u)).not.toBeInTheDocument();
      expect(screen.queryByTestId('checkout-breakdown-total')).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('checkout-currency-reset'));
      expect(assign).not.toHaveBeenCalled();
      const url = new URL(window.location.href);
      expect(url.pathname).toBe('/checkout/poster');
      expect(url.searchParams.has('currency')).toBe(false);
      expect(url.searchParams.get('code')).toBe('CART');
    } finally {
      spy.mockRestore();
    }
  });

  it.each((['single', 'cart'] as const).flatMap((page) => ['currency=', 'currency=EUR&currency=PLN'].map((query) => ({ page, query }))))('refuses an invalid currency on the cancelled-payment return of the $page page: $query', async ({ page, query }) => {
    serve();
    const path = page === 'single' ? '/checkout/ebook?status=cancelled' : `${HOSTED_CART_PATH}?lines=${ebook}.1&status=cancelled`;
    renderCheckoutRoutes(`${path}&${query}`);
    expect(await screen.findByText(en.checkout.invalidCurrency)).toBeVisible();
    expect(screen.queryByRole('link', { name: en.checkout.retry })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.checkout.retry })).not.toBeInTheDocument();
  });

  it('keeps the query and submitted currency aligned when selecting a recurring plan', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body), overrides: { [journal]: { prices: [...products[journal].prices,
      { id: 'journal-eur', kind: 'one_time', interval: null, amountCents: 500, currency: 'EUR' }] } } });
    renderCheckoutRoutes('/checkout/journal?currency=EUR');
    await userEvent.click(within(await screen.findByTestId('checkout-price-price-journal-monthly')).getByRole('radio'));
    expect(new URLSearchParams(window.location.search).get('currency')).toBe('PLN');
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ priceId: 'price-journal-monthly', currency: 'PLN' }));
  });

  it.each((['single', 'cart'] as const).flatMap((page) => ['currency=eur', 'currency=GBP', 'currency=', 'currency=EUR&currency=PLN'].map((query) => ({ page, query }))))('blocks invalid and repeated currency parameters on the $page page: $query', async ({ page, query }) => {
    serve();
    const path = page === 'single' ? '/checkout/ebook' : `${HOSTED_CART_PATH}?lines=${ebook}.1`;
    renderCheckoutRoutes(`${path}${path.includes('?') ? '&' : '?'}${query}`);
    expect(await screen.findByText('Choose exactly one supported currency: PLN, EUR or USD.')).toBeVisible();
    expect(screen.queryByTestId('checkout-pay-cta')).not.toBeInTheDocument();
  });

  it('retains the chosen currency and attribution in standalone variant links', async () => {
    serve({ overrides: { [ebook]: { variants: [
      { productId: ebook, slug: 'ebook', label: 'Original', soldOut: false },
      { productId: organizer, slug: 'cart', label: 'Alternate', soldOut: false },
    ], prices: [...products[ebook].prices, { id: 'ebook-eur', kind: 'one_time', interval: null, currency: 'EUR', amountCents: 500 }] } } });
    renderCheckoutRoutes('/checkout/ebook?currency=EUR&utm_source=newsletter');
    expect(await screen.findByRole('link', { name: 'Alternate' })).toHaveAttribute('href', '/checkout/cart?utm_source=newsletter&currency=EUR');
  });

  it('switches currency with current quantities, removed lines and unavailable lines preserved', async () => {
    const prices = (id: typeof poster | typeof ebook) => [...products[id].prices, { id: `${id}-eur`, kind: 'one_time', interval: null, currency: 'EUR', amountCents: 500 }];
    serve({ missing: [organizer], overrides: { [poster]: { prices: prices(poster), ...lowStock(3) }, [ebook]: { prices: prices(ebook) } } });
    const location = window.location;
    const assign = vi.fn();
    const spy = vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
    try {
      const view = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.9~${ebook}.1~${organizer}.1`);
      await screen.findByRole('heading', { name: en.checkout.cartTitle });
      await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) }));
      await userEvent.click(line(ebook).getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
      const email = screen.getByLabelText(en.checkout.emailLabel);
      await userEvent.type(email, 'buyer@example.org');
      await userEvent.click(screen.getByTestId('cart-currency-EUR'));
      expect(screen.getByLabelText(en.checkout.emailLabel)).toHaveValue('buyer@example.org');
      expect(summaryAmount('products')).toHaveTextContent(exact(eur(1000)));
      expect(assign).not.toHaveBeenCalled();
      const url = new URL(window.location.href);
      expect(url.searchParams.get('lines')).toBe(`${poster}.2~${organizer}.1`);
      expect(url.searchParams.get('currency')).toBe('EUR');
      view.unmount();
      spy.mockRestore();
      renderCart(`${url.pathname}${url.search}`);
      expect(await screen.findByTestId(`cart-quantity-${poster}`)).toHaveTextContent('2');
      expect(screen.queryByTestId(`cart-line-${ebook}`)).not.toBeInTheDocument();
      expect(screen.getByTestId(`cart-line-${organizer}`)).toBeInTheDocument();
    } finally { spy.mockRestore(); }
  });

  it.each(['single', 'cart'] as const)('fills editable invoice fields without submitting the %s checkout', async (page) => {
    const onSession = vi.fn();
    serve({ onSession });
    server.use(http.post('/api/public/checkout/billing-lookup', () => HttpResponse.json({ ok: true, data: {
      companyName: 'Example Company', address: 'Example Street 12', postalCode: '00-916', city: 'Warsaw', country: 'PL',
    } })));
    renderCheckoutRoutes(page === 'cart' ? `${HOSTED_CART_PATH}?lines=${ebook}.1` : '/checkout/ebook');
    const row = await screen.findByRole('button', { name: en.checkout.invoiceReveal });
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    await userEvent.type(screen.getByLabelText(en.checkout.nipLabel), '0000000000');
    await userEvent.click(screen.getByRole('button', { name: en.billingLookup.action }));
    const address = await screen.findByDisplayValue('Example Street 12');
    await userEvent.type(address, ' unit 2');
    expect(address).toHaveValue('Example Street 12 unit 2');
    expect(onSession).not.toHaveBeenCalled();
  });

  it.each(['single', 'cart'] as const)('drops and revalidates a stale coupon after the %s offer amount changes', async (page) => {
    const overrides = { [ebook]: { prices: [{ ...products[ebook].prices[0], amountCents: 9500 }] } };
    let amount = 9500;
    const preview = vi.fn();
    serve({ overrides });
    server.use(http.post('/api/public/checkout/coupon', () => {
      preview();
      return HttpResponse.json({ ok: true, data: { breakdown: { couponId: 'coupon', code: 'CART', originalCents: amount, discountCents: amount / 10, finalCents: amount * 0.9, lowestPriceLast30DaysCents: amount, currency: 'PLN' }, recurringDuration: 'first_invoice' } });
    }));
    const view = renderCheckoutRoutes(page === 'cart' ? `${HOSTED_CART_PATH}?lines=${ebook}.1` : '/checkout/ebook');
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(/85[.,]50/u));
    amount = 12000;
    overrides[ebook].prices = [{ ...products[ebook].prices[0], amountCents: amount }];
    await act(async () => { await view.queryClient.invalidateQueries(); });
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(/108[.,]00/u));
  });

  it.each(['single', 'cart'] as const)('does not apply a coupon preview in another currency on the %s page', async (page) => {
    serve({ overrides: { [ebook]: { prices: [...products[ebook].prices,
      { id: 'ebook-eur', kind: 'one_time', interval: null, currency: 'EUR', amountCents: 500 }] } } });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon', code: 'CART', originalCents: 500, discountCents: 50, finalCents: 450, lowestPriceLast30DaysCents: 500, currency: 'PLN' }, recurringDuration: 'first_invoice',
    } })));
    renderCheckoutRoutes(page === 'cart' ? `${HOSTED_CART_PATH}?lines=${ebook}.1&currency=EUR` : '/checkout/ebook?currency=EUR');
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await waitFor(() => expect(screen.getByTestId('checkout-coupon-apply')).toBeEnabled());
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(eur(500));
    expect(screen.queryByTestId(page === 'cart' ? 'cart-summary-discount' : 'checkout-breakdown-discount')).not.toBeInTheDocument();
  });

  it('keeps a legacy price selectable by id without advertising a legacy currency parameter', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body), overrides: { [ebook]: { prices: [...products[ebook].prices,
      { id: 'ebook-gbp', kind: 'one_time', interval: null, currency: 'GBP', amountCents: 500 }] } } });
    renderCheckoutRoutes('/checkout/ebook');
    await userEvent.click(within(await screen.findByTestId('checkout-price-ebook-gbp')).getByRole('radio'));
    expect(screen.queryByTestId('checkout-currency-GBP')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies[0]).toMatchObject({ priceId: 'ebook-gbp' }));
    expect(bodies[0]).not.toHaveProperty('currency');
  });

  it('uses the configured one-time default in a mixed-price standalone offer', async () => {
    serve();
    renderCheckoutRoutes('/checkout/journal');
    const monthly = await screen.findByTestId('checkout-price-price-journal-monthly');
    expect(within(monthly).getByRole('radio')).not.toBeChecked();
    expect(within(screen.getByTestId('checkout-price-price-journal')).getByRole('radio')).toBeChecked();
    expect(screen.queryByRole('radiogroup', { name: en.checkout.currencyChoiceLabel })).not.toBeInTheDocument();
  });

  it('offers the unambiguous currency intersection even when another currency has duplicate prices', async () => {
    const prices = (id: string) => [
      { id: `${id}-pln-1`, kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN' },
      { id: `${id}-pln-2`, kind: 'one_time', interval: null, amountCents: 1200, currency: 'PLN' },
      { id: `${id}-eur`, kind: 'one_time', interval: null, amountCents: 500, currency: 'EUR' },
      { id: `${id}-usd`, kind: 'one_time', interval: null, amountCents: 600, currency: 'USD' },
    ];
    serve({ overrides: { [ebook]: { prices: prices(ebook) }, [organizer]: { prices: prices(organizer) } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1~${organizer}.1&currency=EUR`);
    const choices = await screen.findByRole('radiogroup', { name: en.checkout.currencyChoiceLabel });
    expect(within(choices).getAllByRole('radio')).toHaveLength(2);
    expect(within(choices).getByRole('radio', { name: 'EUR' })).toBeChecked();
    expect(within(choices).getByRole('radio', { name: 'USD' })).not.toBeChecked();
    expect(within(choices).queryByRole('radio', { name: 'PLN' })).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(eur(1000));
  });

  it.each([
    [shopReturnUrl, shopReturnUrl],
    ['https://other.example.test/cart', null],
  ])('only links and submits the hosted cart return address when allowed: %s', async (requested, accepted) => {
    const bodies: unknown[] = [];
    serve({ checkoutReturnOrigins: ['https://shop.example.test'], onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1&return=${encodeURIComponent(requested)}`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });

    const link = screen.queryByRole('link', { name: en.checkout.backToShop });
    if (accepted === null) {
      expect(link).not.toBeInTheDocument();
    } else {
      expect(link).toBeInstanceOf(HTMLAnchorElement);
      expect(link).toHaveAttribute('href', accepted);
    }

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    if (accepted === null) expect(bodies[0]).not.toHaveProperty('returnUrl');
    else expect(bodies[0]).toHaveProperty('returnUrl', accepted);
    expect(bodies[0]).not.toHaveProperty('cancelUrl');
    expect(bodies[0]).toHaveProperty('invoiceRequested', false);
    expect(bodies[0]).not.toHaveProperty('billing');
  });

  it.each([
    { quantity: 1, posted: { productId: poster } },
    { quantity: 3, posted: { lines: [{ productId: poster, quantity: 3 }] } },
  ])('opens the address of the storefront product page for $quantity of the chosen variant', async ({ quantity, posted }) => {
    const bodies: unknown[] = [];
    serve({ checkoutReturnOrigins: ['https://shop.example.test'], onSession: (body) => bodies.push(body) });
    const address = new URL(storefrontCheckoutAddress({
      checkoutOrigin: 'https://pay.example.test', storefrontOrigin: 'https://shop.example.test', product: { id: poster, slug: 'poster' }, quantity,
    }));
    renderCheckoutRoutes(`${address.pathname}${address.search}`);

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      ...posted,
      returnUrl: 'https://shop.example.test/p/poster',
    });
  });

  it('opens the address of the storefront cart with its lines and returns to the cart', async () => {
    const bodies: unknown[] = [];
    serve({ checkoutReturnOrigins: ['https://shop.example.test'], onSession: (body) => bodies.push(body) });
    const lines = [{ productId: poster, quantity: 2 }, { productId: ebook, quantity: 1 }];
    const { handoff } = storefrontCart({
      checkoutOrigin: 'https://pay.example.test', storefrontOrigin: 'https://shop.example.test', cartOrigin: 'https://alias.example.test', handoffId: 'handoff-one', lines,
      products: lines.map(({ productId }) => ({
        id: productId, slug: productId, title: 'Product', type: 'physical', currency: 'PLN', vatRate: 23, personalization: null, maxQuantity: 5,
        prices: [{ kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN' }], stock: { soldOut: false, low: false },
      })),
    });
    if (handoff?.kind !== 'open') throw new Error('The cart has no handoff');
    const address = new URL(handoff.address);
    renderCheckoutRoutes(`${address.pathname}${address.search}`);

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines, returnUrl: 'https://shop.example.test/cart?host=alias.example.test&handoff=handoff-one' });
  });

  it('lets a cart line with gallery images open its photos from the cover thumbnail', async () => {
    serve({ overrides: { [ebook]: { coverUrl: 'https://cdn.test/ebook.jpg', images: [{ url: 'https://cdn.test/ebook-page.jpg', alt: 'A sample page' }] } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });

    expect(line(poster).queryByTestId(`cart-line-gallery-${poster}`)).toBeNull();
    const thumb = line(ebook).getByTestId(`cart-line-gallery-${ebook}`);
    expect(thumb).toHaveAccessibleName(en.productGallery.openGallery({ title: 'E-book', count: 2 }));
    expect(within(thumb).getByTestId('product-gallery-count')).toHaveTextContent(en.productGallery.morePhotos({ count: 1 }));

    await userEvent.click(thumb);
    const viewer = screen.getByRole('dialog', { name: en.productGallery.viewerLabel({ title: 'E-book' }) });
    await userEvent.click(within(viewer).getByRole('button', { name: en.productGallery.next }));
    expect(within(viewer).getByTestId('product-gallery-viewer-image')).toHaveAttribute('src', 'https://cdn.test/ebook-page.jpg');
  });

  it('renders the lines of the query string and posts the cart payload through the client', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1&utm_source=meta`);

    expect(await screen.findByRole('heading', { name: en.checkout.cartTitle })).toBeInTheDocument();
    expect(line(poster).getByRole('heading', { name: 'Poster' })).toBeInTheDocument();
    expect(line(poster).getByText(exact(en.checkout.cartUnitPrice({ price: pln(3500) })))).toBeInTheDocument();
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('2');
    expect(line(poster).getByTestId(`cart-line-total-${poster}`)).toHaveTextContent(exact(pln(7000)));
    expect(line(ebook).getByRole('heading', { name: 'E-book' })).toBeInTheDocument();
    expect(line(ebook).queryByTestId(`cart-quantity-${ebook}`)).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(9500)));
    expect(screen.getByText(en.productSafety.offerHeadingFor({ title: 'Poster' }))).toBeInTheDocument();
    expect(screen.getByTestId('product-safety-responsible-person')).toHaveTextContent('Example EU Representative, Example Street 2, Warsaw');
    expect(within(screen.getByTestId('product-safety-responsible-person')).getByRole('link', { name: 'eu-rep@example.org' })).toHaveAttribute('href', 'mailto:eu-rep@example.org');
    expect(screen.getAllByText('Send me news')).toHaveLength(1);

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('button', { name: en.checkout.invoiceReveal }));
    await userEvent.type(screen.getByLabelText(en.checkout.companyNameLabel), 'Buyer Ltd');
    await userEvent.type(screen.getByLabelText(en.checkout.addressLabel), 'Main Street 2');
    await userEvent.type(screen.getByLabelText(en.checkout.postalCodeLabel), '00-001');
    await userEvent.type(screen.getByLabelText(en.checkout.cityLabel), 'Warsaw');
    await userEvent.click(screen.getByRole('checkbox', { name: /Send me news/u }));
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(1999)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(11499) })));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      expectedMode: 'live',
      lines: [{ productId: poster, quantity: 2 }, { productId: ebook, quantity: 1 }],
      attribution: { utmSource: 'meta' },
      email: 'buyer@example.org',
      language: 'en',
      marketingConsentDefinitionIds: ['news'],
      termsAccepted: true,
      invoiceRequested: true,
      billing: { nip: null, companyName: 'Buyer Ltd', address: 'Main Street 2', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
      shipping: { rateId: 'courier' },
    });
  });

  it('shows the responsible person in the shape of the manufacturer, each e-mail row closer to its party than to the other party', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    const person = await screen.findByTestId('product-safety-responsible-person');
    const manufacturer = screen.getByTestId('product-safety-manufacturer');
    for (const [party, label, nameAndAddress, email] of [
      [manufacturer, en.productSafety.manufacturer, 'Print House, Main Street 1', 'safety@example.org'],
      [person, en.productSafety.responsiblePerson, 'Example EU Representative, Example Street 2, Warsaw', 'eu-rep@example.org'],
    ] as const) {
      const [identity, contact, ...rest] = [...party.children];
      expect(rest).toEqual([]);
      expect(identity).toHaveTextContent(exact(`${label}: ${nameAndAddress}`));
      expect(contact).toHaveTextContent(exact(`${en.productSafety.contact}: ${email}`));
      expect(within(party).getByRole('link', { name: email })).toHaveAttribute('href', `mailto:${email}`);
      expect(party).toHaveStyle({ gap: '0.125rem' });
    }
    expect(manufacturer.parentElement).toBe(person.parentElement);
    expect(manufacturer.nextElementSibling).toBe(person);
    expect(person.parentElement).toHaveStyle({ gap: '0.5rem' });
  });

  it('keeps each stepper within the line limits and posts the changed quantities', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.9~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });

    const increasePoster = line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) });
    await userEvent.click(increasePoster);
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('10');
    expect(increasePoster).toBeDisabled();
    expect(line(poster).getByText(en.checkout.cartQuantityLimit({ max: 10 }))).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
    expect(screen.queryByTestId(`cart-line-${ebook}`)).not.toBeInTheDocument();
    for (let step = 0; step < 9; step += 1) {
      await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) }));
    }
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('1');
    expect(line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) })).toBeDisabled();
    await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) }));

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines: [{ productId: poster, quantity: 2 }] });
  });

  it('finds the products of upper-case IDs and posts the lower-case IDs the platform issues', async () => {
    const bodies: unknown[] = [];
    const requests: string[] = [];
    serve({ requests, onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster.toUpperCase()}.1~${ebook.toUpperCase()}.1`);
    expect(await screen.findByRole('heading', { name: en.checkout.cartTitle })).toBeInTheDocument();
    expect(line(poster).getByRole('heading', { name: 'Poster' })).toBeInTheDocument();
    expect(line(ebook).getByRole('heading', { name: 'E-book' })).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.cartProductMissing)).not.toBeInTheDocument();
    expect(requests).toContain(`GET /api/public/offer?productRef=${poster}`);

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines: [{ productId: poster, quantity: 1 }, { productId: ebook, quantity: 1 }] });
  });

  it('caps a quantity above the line limit at the limit', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.25~${ebook}.3`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('10');
    expect(line(ebook).queryByTestId(`cart-quantity-${ebook}`)).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(37500)));
  });

  it('hides product VAT once a coupon applies to the cart', async () => {
    serve({ overrides: { [poster]: { vatRate: 23 }, [ebook]: { vatRate: 23 } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    expect(await screen.findByText(en.checkout.productsVat)).toBeVisible();
    expect(summaryAmount('vat')).toHaveTextContent(exact(pln(1776)));

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await screen.findByTestId('cart-summary-discount');
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(8550)));
    expect(screen.queryByText(en.checkout.productsVat)).not.toBeInTheDocument();
  });

  it('hides product VAT until the cart line without a rate is removed', async () => {
    serve({ overrides: { [poster]: { vatRate: 23 }, [ebook]: { vatRate: null } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    await screen.findByTestId('cart-summary-products');
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(6000)));
    expect(screen.queryByText(en.checkout.productsVat)).not.toBeInTheDocument();

    await userEvent.click(line(ebook).getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(3500)));
    expect(summaryAmount('vat')).toHaveTextContent(exact(pln(654)));
  });

  it('sums the cart in one summary rail linked to the checkout form, the total last', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(summaryRows()).toEqual([
      `${en.checkout.breakdownProducts} ${pln(9500)}`,
      `${en.checkout.breakdownDelivery} ${en.checkout.cartDeliveryNotChosen}`,
      `${en.checkout.breakdownTotal} ${pln(9500)}`,
    ]);
    const rail = screen.getByRole('complementary', { name: en.checkout.cartTitle });
    expect(rail).toContainElement(screen.getByTestId('cart-summary'));
    expect(rail).not.toContainElement(screen.getByTestId('checkout-pay-cta'));
    expect(rail.closest('form')).toBe(screen.getByTestId('checkout-pay-cta').closest('form'));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    expect(summaryRows()).toEqual([
      `${en.checkout.breakdownProducts} ${pln(9500)}`,
      `${en.checkout.breakdownDelivery} ${pln(1999)}`,
      `${en.checkout.breakdownTotal} ${pln(11499)}`,
    ]);
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(11499)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveAccessibleDescription(en.checkout.nextStep({ email: false, address: true, terms: false }));
  });

  it('explains the missing delivery choice and clears the reason when delivery becomes complete', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    const pay = await screen.findByTestId('checkout-pay-cta');
    expect(pay).toBeDisabled();
    expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedDelivery);
    expect(pay).toHaveAccessibleDescription(en.checkout.payBlockedDelivery);
    expect(screen.queryByText(en.checkout.nextStep({ email: false, address: true, terms: false }))).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: exact(`Courier — ${pln(1999)}`) }));
    expect(screen.queryByTestId('cart-pay-reason')).not.toBeInTheDocument();
    expect(pay).toHaveAccessibleDescription(en.checkout.nextStep({ email: false, address: true, terms: false }));
  });

  it('explains that an InPost pickup point is required', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    const pay = screen.getByTestId('checkout-pay-cta');
    expect(pay).toBeDisabled();
    expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedLocker);
    expect(pay).toHaveAccessibleDescription(en.checkout.payBlockedLocker);
    expect(screen.queryByText(en.checkout.nextStep({ email: false, address: true, terms: false }))).not.toBeInTheDocument();
  });

  it('uses Furgonetka pickup-point guidance for a missing Furgonetka point', async () => {
    serve({ shippingRates: [furgonetkaPointRate, ...shippingRates.slice(1)] });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    await userEvent.click(await screen.findByRole('radio', { name: exact(`Furgonetka point — ${pln(1377)}`) }));
    const pay = screen.getByTestId('checkout-pay-cta');
    expect(pay).toBeDisabled();
    expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedFurgonetkaPoint);
    expect(pay).toHaveAccessibleDescription(en.checkout.payBlockedFurgonetkaPoint);
    expect(screen.queryByText(en.checkout.payBlockedLocker)).not.toBeInTheDocument();
  });

  it('preselects and prices the only delivery option of the cart without a click', async () => {
    serve({ onlyRate: 'courier' });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    expect(await screen.findByRole('radio', { name: exact(`Courier — ${pln(1999)}`) })).toBeChecked();
    expect(screen.queryByText(en.shipping.chooseDelivery)).not.toBeInTheDocument();
    expect(summaryRows()).toEqual([
      `${en.checkout.breakdownProducts} ${pln(9500)}`,
      `${en.checkout.breakdownDelivery} ${pln(1999)}`,
      `${en.checkout.breakdownTotal} ${pln(11499)}`,
    ]);
  });

  it('updates the chosen delivery price when a quantity change reaches the free-delivery threshold', async () => {
    serve({ freeFromCents: 9500 });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    const hint = en.shipping.freeDeliveryFrom({ price: pln(9500) });
    await userEvent.click(await screen.findByRole('radio', { name: exact(`Courier — ${pln(1999)}, ${hint}`) }));
    expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(1999)));
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(7999)));
    await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) }));
    expect(screen.getByRole('radio', { name: exact(`Courier — ${en.common.free}`) })).toBeChecked();
    expect(screen.queryByText(exact(hint))).not.toBeInTheDocument();
    expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(0)));
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(9500)));
  });

  it('keeps delivery free when a partial coupon takes the payable total below the threshold', async () => {
    serve({ freeFromCents: 9500 });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    const courier = await screen.findByRole('radio', { name: exact(`Courier — ${en.common.free}`) });
    await userEvent.click(courier);
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));

    await waitFor(() => expect(summaryAmount('total')).toHaveTextContent(exact(pln(8550))));
    expect(screen.getByRole('radio', { name: exact(`Courier — ${en.common.free}`) })).toBeChecked();
    expect(screen.queryByText(exact(en.shipping.freeDeliveryFrom({ price: pln(9500) })))).not.toBeInTheDocument();
    expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(0)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(8550) })));
  });

  it.each(['en', 'pl'] as const)('shows the computed per-unit cart discount and unchanged delivery in %s', async (language) => {
    languagePreference.save(language);
    const t = language === 'pl' ? pl : en;
    const money = (amount: number) => formatPrice(amount, 'PLN', language);
    serve({ onlyRate: 'courier' });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon', code: 'PERUNIT', originalCents: 13000, discountCents: 3000, finalCents: 10000, lowestPriceLast30DaysCents: 13000, currency: 'PLN' },
      recurringDuration: 'first_invoice',
    } })));
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.3~${ebook}.1`, true);
    await screen.findByRole('heading', { name: t.checkout.cartTitle });
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'PERUNIT');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await waitFor(() => expect(summaryAmount('total')).toHaveTextContent(exact(money(11999))));
    expect(summaryAmount('discount')).toHaveTextContent(exact(`−${money(3000)}`));
    expect(summaryAmount('products')).toHaveTextContent(exact(money(13000)));
    expect(summaryAmount('delivery')).toHaveTextContent(exact(money(1999)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(t.checkout.goToPayment({ price: money(11999) })));
  });

  it('charges the base delivery price when a coupon fully discounts a qualifying cart', async () => {
    serve({ freeFromCents: 9000 });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon', code: 'FULL', originalCents: 9500, discountCents: 9500, finalCents: 0, lowestPriceLast30DaysCents: 9500, currency: 'PLN' },
      recurringDuration: 'first_invoice',
    } })));
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await userEvent.click(await screen.findByRole('radio', { name: exact(`Courier — ${en.common.free}`) }));
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'FULL');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));

    expect(await screen.findByRole('radio', { name: exact(`Courier — ${pln(1999)}`) })).toBeChecked();
    expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(1999)));
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(1999)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(1999) })));
  });

  it('shows no delivery row for a cart that ships nothing', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(summaryRows()).toEqual([
      `${en.checkout.breakdownProducts} ${pln(2500)}`,
      `${en.checkout.breakdownTotal} ${pln(2500)}`,
    ]);
  });

  it('caps a stepper at the pieces left, says the quantity was lowered, and drops that once the buyer changes it', async () => {
    serve({ overrides: { [poster]: lowStock(2) } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.5`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('2');
    expect(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) })).toBeDisabled();
    expect(line(poster).getByText(exact(en.checkout.cartStockLowered({ count: 2 })))).toBeInTheDocument();
    expect(line(poster).queryByText(en.checkout.cartQuantityLimit({ max: 10 }))).not.toBeInTheDocument();
    await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) }));
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('1');
    expect(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) })).toBeEnabled();
    expect(line(poster).getByText(exact(en.checkout.cartStockLimit({ count: 2 })))).toBeInTheDocument();
    expect(line(poster).queryByText(en.checkout.cartStockLowered({ count: 2 }))).not.toBeInTheDocument();
  });

  it('says how many are left without a lowered quantity when the link asks for no more than the stock', async () => {
    serve({ overrides: { [poster]: lowStock(2) } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).getByText(exact(en.checkout.cartStockLimit({ count: 2 })))).toBeInTheDocument();
  });

  it.each([
    ['one piece asked', 1, en.checkout.cartStockLimit({ count: 1 })],
    ['three pieces asked', 3, en.checkout.cartStockLowered({ count: 1 })],
  ])('keeps the stock note on a line with one piece left and %s, with no stepper', async (_case, asked, note) => {
    serve({ overrides: { [poster]: lowStock(1) } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.${String(asked)}`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).queryByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) })).not.toBeInTheDocument();
    expect(line(poster).getByText(exact(note))).toBeInTheDocument();
    expect(line(poster).getByTestId(`cart-line-total-${poster}`)).toHaveTextContent(exact(pln(3500)));
    expect(line(poster).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) })).toBeEnabled();
  });

  it('aligns Remove under the amount and keeps the quantity limit below the phone stepper', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    const remove = line(poster).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) });
    const decrease = line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) });
    const grid = remove.parentElement;
    expect(phoneStyle(grid, 'grid-template-areas')).toBe('"cover info amount" "controls controls remove" "note note note"');
    expect(decrease.parentElement?.parentElement).toBe(grid);
    expect(decrease).toHaveStyle({ marginLeft: '-0.75rem' });
    expect(remove).toHaveStyle({ gridArea: 'remove' });
  });

  it('aligns Remove under the amount on lines without steppers, with or without a stock note', async () => {
    serve({ overrides: { [poster]: lowStock(1) } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    for (const [id, title] of [[poster, 'Poster'], [ebook, 'E-book']] as const) {
      const remove = line(id).getByRole('button', { name: en.checkout.cartRemove({ title }) });
      expect(remove.parentElement).toHaveStyle({ gridTemplateAreas: '"cover info amount" "cover note remove"' });
      expect(remove).toHaveStyle({ gridArea: 'remove', justifySelf: 'end' });
      expect(line(id).getByTestId(`cart-line-total-${id}`).parentElement).toHaveStyle({ gridArea: 'amount', justifySelf: 'end' });
    }
  });

  it('sets the stock note apart from the order-limit note and draws live stepper icons in the text colour', async () => {
    serve({ overrides: { [poster]: lowStock(2) } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).getByText(exact(en.checkout.cartStockLimit({ count: 2 })))).toHaveStyle({ fontWeight: '600' });
    expect(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) })).toHaveClass('MuiIconButton-colorInherit');
    expect(line(poster).getByRole('button', { name: en.checkout.cartDecrease({ title: 'Poster' }) })).toHaveClass('MuiIconButton-colorInherit');
  });

  it('keeps the order limit note while the stock is not the cap', async () => {
    serve({ overrides: { [poster]: { ...lowStock(12), maxQuantity: 10 } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(poster).getByText(exact(en.checkout.cartQuantityLimit({ max: 10 })))).toBeInTheDocument();
    expect(line(poster).queryByText(en.checkout.cartStockLimit({ count: 12 }))).not.toBeInTheDocument();
  });

  it('shows no stepper and no limit note for a product type sold one per order, only Remove', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(line(ebook).queryByRole('button', { name: en.checkout.cartIncrease({ title: 'E-book' }) })).not.toBeInTheDocument();
    expect(line(ebook).queryByRole('button', { name: en.checkout.cartDecrease({ title: 'E-book' }) })).not.toBeInTheDocument();
    expect(line(ebook).queryByText(en.checkout.cartQuantityLimit({ max: 1 }))).not.toBeInTheDocument();
    expect(line(ebook).queryByText(en.checkout.cartStockLimit({ count: 1 }))).not.toBeInTheDocument();
    expect(line(ebook).getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) })).toBeEnabled();
  });

  it('turns a sold-out line into an alert with Remove and keeps the amount on the disabled pay button with its reason', async () => {
    const bodies: unknown[] = [];
    serve({ overrides: { [poster]: soldOutStock }, onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    const soldOutLine = await screen.findByTestId(`cart-line-${poster}`);
    expect(soldOutLine).toHaveAttribute('role', 'alert');
    expect(soldOutLine).toHaveTextContent(`Poster: ${en.checkout.cartLineSoldOut}`);
    expect(within(soldOutLine).getByText('Poster', { selector: 'strong' })).toBeInTheDocument();
    expect(soldOutLine.querySelector('.MuiAlert-action')).toBeNull();
    expect(phoneStyle(within(soldOutLine).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) }).parentElement?.parentElement ?? null, 'grid-template-columns'))
      .toBe('minmax(0, 1fr)');
    expect(within(soldOutLine).queryByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) })).not.toBeInTheDocument();
    const pay = screen.getByTestId('checkout-pay-cta');
    expect(pay).toBeDisabled();
    expect(pay).toHaveTextContent(exact(en.checkout.payIdle({ price: pln(2500) })));
    expect(pay).toHaveAccessibleDescription(en.checkout.cartPayBlockedLines);

    await userEvent.click(within(soldOutLine).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) }));
    expect(screen.queryByTestId(`cart-line-${poster}`)).not.toBeInTheDocument();
    expect(screen.queryByText(en.checkout.cartPayBlockedLines)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines: [{ productId: ebook, quantity: 1 }] });
  });

  it('refetches the offers on a sold-out refusal and names the product from the refusal', async () => {
    const requests: string[] = [];
    serve({
      requests,
      sessionRefusal: { status: 409, error: { code: 'sold_out', message: '"Poster" is sold out', details: { productId: poster } } },
    });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    const offerReads = (productId: string) => requests.filter((request) => request === `GET /api/public/offer?productRef=${productId}`).length;
    expect(offerReads(poster)).toBe(1);
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));

    expect(await screen.findByText(en.checkout.cartStockRefusal({ title: 'Poster' }))).toBeInTheDocument();
    await waitFor(() => expect(offerReads(poster)).toBe(2));
    expect(offerReads(ebook)).toBe(2);
    expect(screen.queryByText(en.errors.messageSoldOut)).not.toBeInTheDocument();
  });

  describe('with an order refused for lack of stock', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    const refusedOrder = async (input: { returnUrl: string; mode: 'builtin' | 'external' | null; details: Record<string, unknown> }) => {
      const assign = vi.fn();
      const current = window.location;
      const requests: string[] = [];
      serve({
        requests, checkoutReturnOrigins: ['https://shop.example.net', 'https://shop.example.test'],
        sessionRefusal: { status: 409, error: { code: 'sold_out', message: '"E-book" is sold out', details: input.details } },
      });
      renderCart(`${HOSTED_CART_PATH}?${new URLSearchParams({ lines: `${ebook}.1`, return: input.returnUrl }).toString()}`, false, input.mode === null ? undefined : { mode: input.mode });
      vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...current, assign }));
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      return { assign, offerReads: () => requests.filter((request) => request === `GET /api/public/offer?productRef=${ebook}`).length };
    };
    const storefrontCartUrl = 'https://shop.example.net/cart';

    it.each([
      ['the Storefront domain', `${storefrontCartUrl}?handoff=one`, `${storefrontCartUrl}?status=sold_out&product=${ebook}`],
      ['an alias domain', `${storefrontCartUrl}?host=alias.example.net&handoff=one`, `${storefrontCartUrl}?host=alias.example.net&status=sold_out&product=${ebook}`],
      ['the platform subdomain', `${storefrontCartUrl}?host=acme.example.org&handoff=one`, `${storefrontCartUrl}?host=acme.example.org&status=sold_out&product=${ebook}`],
    ])('returns a buyer who shopped on %s to the cart of the built-in storefront', async (_name, returnUrl, address) => {
      const { assign, offerReads } = await refusedOrder({ returnUrl, mode: 'builtin', details: { productId: ebook } });

      await waitFor(() => expect(assign.mock.calls).toEqual([[address]]));
      expect(offerReads()).toBe(1);
    });

    it.each<[string, Parameters<typeof refusedOrder>[0]]>([
      ['came from an external shop', { returnUrl: `${storefrontCartUrl}?handoff=one`, mode: 'external', details: { productId: ebook } }],
      ['came while the storefront is switched off', { returnUrl: `${storefrontCartUrl}?handoff=one`, mode: null, details: { productId: ebook } }],
      ['came from another page of the shop', { returnUrl: 'https://shop.example.net/p/ebook', mode: 'builtin', details: { productId: ebook } }],
      ['came with a parameter the cart does not write', { returnUrl: `${storefrontCartUrl}?host=alias.example.net&handoff=one&order=88`, mode: 'builtin', details: { productId: ebook } }],
      ['came with a fragment the cart does not write', { returnUrl: `${storefrontCartUrl}?handoff=one#top`, mode: 'builtin', details: { productId: ebook } }],
      ['came from a cart address without the id of a checkout link', { returnUrl: storefrontCartUrl, mode: 'builtin', details: { productId: ebook } }],
      ['came from another shop', { returnUrl: 'https://shop.example.test/cart?handoff=one', mode: 'builtin', details: { productId: ebook } }],
      ['added the product at the checkout', { returnUrl: `${storefrontCartUrl}?handoff=one`, mode: 'builtin', details: { productId: poster } }],
      ['has a refusal that names no product', { returnUrl: `${storefrontCartUrl}?handoff=one`, mode: 'builtin', details: {} }],
    ])('keeps a buyer who %s at the checkout with fresh stock', async (_name, order) => {
      const { assign, offerReads } = await refusedOrder(order);

      await waitFor(() => expect(offerReads()).toBe(2));
      expect(assign).not.toHaveBeenCalled();
    });
  });

  it('drops a hand-typed discount once a stock reload changes the lines it was checked for', async () => {
    const overrides: Record<string, Record<string, unknown>> = { [poster]: lowStock(3) };
    serve({
      overrides,
      onSession: () => { overrides[poster] = lowStock(1); },
      sessionRefusal: { status: 409, error: { code: 'sold_out', message: '"Poster" is sold out', details: { productId: poster } } },
    });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    expect(await screen.findByTestId('cart-summary-discount')).toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(10549) })));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));

    expect(await screen.findByText(en.checkout.cartStockRefusal({ title: 'Poster' }))).toBeInTheDocument();
    await waitFor(() => expect(line(poster).getByTestId(`cart-line-total-${poster}`)).toHaveTextContent(exact(pln(3500))));
    expect(screen.queryByTestId('cart-summary-discount')).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-coupon-breakdown')).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(6000)));
    expect(summaryAmount('total')).toHaveTextContent(exact(pln(7999)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(7999) })));
  });

  it.each([
    ['no lines parameter', HOSTED_CART_PATH],
    ['an empty lines parameter', `${HOSTED_CART_PATH}?lines=`],
    ['a product reference that is not a UUID', `${HOSTED_CART_PATH}?lines=poster.1`],
    ['a zero quantity', `${HOSTED_CART_PATH}?lines=${poster}.0`],
    ['a duplicate product', `${HOSTED_CART_PATH}?lines=${poster}.1~${poster}.2`],
    ['a duplicate product that differs only in case', `${HOSTED_CART_PATH}?lines=${poster}.1~${poster.toUpperCase()}.2`],
  ])('shows an error and sends no request for %s', async (_case, path) => {
    const requests: string[] = [];
    serve({ requests });
    renderCart(path);
    expect(await screen.findByRole('heading', { level: 1, name: en.checkout.cartInvalidTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.cartInvalidBody)).toBeInTheDocument();
    expect(screen.getByText(en.checkout.cartInvalidBody).closest('.MuiPaper-elevation1')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveStyle({ alignItems: 'flex-start', textAlign: 'start' });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
    expect(requests.filter((request) => request !== 'GET /api/public/offer')).toEqual([]);
  });

  it('shows the empty cart as the page heading on the card, with no card inside it', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await userEvent.click(await screen.findByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
    expect(screen.getByRole('heading', { level: 1, name: en.checkout.cartEmptyTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.cartEmptyBody).closest('.MuiPaper-elevation1')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: en.checkout.cartEmptyTitle }).parentElement).toHaveStyle({ alignItems: 'flex-start', textAlign: 'start' });
  });

  it.each(['initial offer', 'catalogue'] as const)('uses the present line %s legal data after removal and Retry', async (source) => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    let phase: 'initial' | 'failed' | 'updated' = 'initial';
    const currentId = source === 'initial offer' ? ebook : organizer;
    const currentRef = source === 'initial offer' ? ebook : '';
    const queryKey = source === 'initial offer' ? actions.checkoutOffer(ebook).queryKey : actions.publicOffer.queryKey;
    server.use(http.get('/api/public/offer', ({ request }) => {
      const ref = new URL(request.url).searchParams.get('productRef') ?? '';
      if (phase === 'failed' && ref === currentRef) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Offer refresh refused' } }, { status: 500 });
      const version = phase === 'updated' ? 'v2' : 'v1';
      const selected = ref === '' ? [{ ...products[organizer], vatRate: 23 }]
        : ref === poster ? [{ ...products[poster], marketingConsents: [{ definitionId: 'poster-news', label: 'Poster news', doubleOptIn: false, documentUrl: null }] }]
          : [products[ebook]];
      return HttpResponse.json({ ok: true, data: {
        tenant: { slug: 'acme', name: 'Acme School', legal: { termsUrl: `https://shop.example.test/terms-${version}`, privacyUrl: `https://shop.example.test/privacy-${version}` },
          socialLinks: [{ label: 'Seller', url: `https://shop.example.test/seller-${version}` }] },
        contentVersion: phase === 'updated' ? 2 : 1, products: selected,
      } });
    }));
    const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Poster news' }));
    if (source === 'catalogue') await userEvent.click(await screen.findByRole('button', { name: en.checkout.addItemFor({ title: 'Cart Organizer' }) }));
    await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartRemove({ title: 'Poster' }) }));
    if (source === 'catalogue') await userEvent.click(line(ebook).getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
    expect(screen.queryByRole('checkbox', { name: 'Poster news' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /^Courier/u })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v1');
    phase = 'failed';
    await act(async () => { await queryClient.refetchQueries({ queryKey, exact: true }); });
    const retry = await screen.findByRole('button', { name: en.common.retry });
    phase = 'updated';
    await userEvent.click(retry);
    const pay = await screen.findByTestId('checkout-pay-cta');
    expect(pay).toBeEnabled();
    expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
    expect(screen.getByRole('link', { name: en.consent.privacy })).toHaveAttribute('href', 'https://shop.example.test/privacy-v2');
    expect(screen.getByRole('link', { name: 'Seller' })).toHaveAttribute('href', 'https://shop.example.test/seller-v2');
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(source === 'initial offer' ? 2500 : 1500)));
    await userEvent.click(pay);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines: [{ productId: currentId, quantity: 1 }] });
    expect(bodies[0]).not.toHaveProperty('marketingConsentDefinitionIds');
  });

  describe.each(returningSourceCases)('reactivating $name', (scenario) => {
    describe('offer revision coherence', () => {
      it.each([1, 2])('aligns the whole cart with a fresh client after revision %s', async (previousVersion) => {
        const fixture = await openReturningSourceCart(scenario);
        if (previousVersion === 2) {
          fixture.state.failedRef = scenario.activeRef;
          await act(async () => { await fixture.refreshRemaining(); });
          const retry = await screen.findByRole('button', { name: en.common.retry });
          fixture.state.failedRef = null;
          fixture.state.version = 2;
          await userEvent.click(retry);
          await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        }
        fixture.state.version = previousVersion + 1;
        await userEvent.click(fixture.add());
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        const freshClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        try {
          const fresh = await Promise.all([ebook, organizer].map((id) => freshClient.fetchQuery(actions.checkoutOffer(id))));
          expect(fresh.map((offer) => offer.contentVersion)).toEqual([previousVersion + 1, previousVersion + 1]);
          const freshProducts = fresh.flatMap((offer) => offer.products);
          expect(freshProducts).toHaveLength(2);
          expect(summaryAmount('products')).toHaveTextContent(exact(pln(freshProducts.reduce((total, product) => total + product.priceCents, 0))));
          expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', fresh[0]?.tenant.legal.termsUrl);
          expect(screen.getByRole('link', { name: en.consent.privacy })).toHaveAttribute('href', fresh[0]?.tenant.legal.privacyUrl);
        } finally {
          freshClient.clear();
        }
        await userEvent.click(screen.getByTestId('checkout-pay-cta'));
        await waitFor(() => expect(fixture.bodies).toHaveLength(1));
        expect(fixture.bodies[0]).toMatchObject({ termsAccepted: true, lines: [
          { productId: scenario.remaining, quantity: 1 }, { productId: scenario.removed, quantity: 1 },
        ] });
      });

      it('requires Retry when successful sources return unequal revisions', async () => {
        const fixture = await openReturningSourceCart(scenario);
        fixture.state.version = 2;
        fixture.state.versionsByRef[scenario.activeRef] = 1;
        await userEvent.click(fixture.add());
        await waitFor(() => {
          for (const ref of [scenario.activeRef, scenario.returningRef]) {
            expect(fixture.queryClient.getQueryState(offerQueryKey(ref))).toMatchObject({ status: 'success', fetchStatus: 'idle' });
          }
        });
        expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        const retry = screen.getByRole('button', { name: en.common.retry });
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
        const form = screen.getByLabelText(en.checkout.emailLabel).closest('form');
        if (form === null) throw new Error('Checkout form is missing');
        fireEvent.submit(form);
        expect(fixture.bodies).toEqual([]);
        fixture.state.versionsByRef = {};
        fixture.state.version = 3;
        await userEvent.click(retry);
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        expect(summaryAmount('products')).toHaveTextContent(exact(pln(4400)));
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v3');
        await userEvent.click(screen.getByTestId('checkout-pay-cta'));
        await waitFor(() => expect(fixture.bodies).toHaveLength(1));
      });

      it('retains the newest known revision after its line is removed and an older answer arrives', async () => {
        const fixture = await openReturningSourceCart(scenario);
        await userEvent.click(fixture.add());
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        fixture.state.version = 2;
        await act(async () => { await fixture.refreshRemaining(); });
        await userEvent.click(line(scenario.remaining).getByRole('button', { name: en.checkout.cartRemove({ title: products[scenario.remaining].title }) }));
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
        expect(screen.getByRole('link', { name: 'Seller' })).toHaveAttribute('href', 'https://shop.example.test/seller-v2');
        expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        fixture.state.versionsByRef[scenario.activeRef] = 1;
        await act(async () => { await fixture.refreshRemaining(); });
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
        expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        fixture.reads.length = 0;
        await userEvent.click(screen.getByRole('button', { name: en.common.retry }));
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        expect(fixture.reads).toEqual([scenario.returningRef]);
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
        await userEvent.click(screen.getByTestId('checkout-pay-cta'));
        await waitFor(() => expect(fixture.bodies).toHaveLength(1));
        expect(fixture.bodies[0]).toMatchObject({ lines: [{ productId: scenario.removed, quantity: 1 }] });
      });

      it.each(['one source', 'all sources'] as const)('checks live revisions before React commits %s', async (changed) => {
        const fixture = await openReturningSourceCart(scenario);
        await userEvent.click(fixture.add());
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        const form = screen.getByLabelText(en.checkout.emailLabel).closest('form');
        if (form === null) throw new Error('Checkout form is missing');
        act(() => {
          const refs = changed === 'one source' ? [scenario.activeRef] : [scenario.activeRef, scenario.returningRef];
          for (const ref of refs) {
            fixture.queryClient.setQueryData<PublicOfferOutput>(offerQueryKey(ref), (data) => data === undefined ? undefined : {
              ...data, contentVersion: 2, tenant: { ...data.tenant, legal: { termsUrl: 'https://shop.example.test/terms-v2', privacyUrl: null } },
            });
          }
          fireEvent.submit(form);
        });
        expect(fixture.queryClient.getMutationCache().getAll()).toHaveLength(0);
        expect(fixture.bodies).toEqual([]);
        await waitFor(() => expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2'));
        if (changed === 'one source') expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        else expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
      });

      it('labels offer refresh without claiming a payment redirect', async () => {
        const fixture = await openReturningSourceCart(scenario);
        const release = fixture.holdReturning();
        try {
          fireEvent.click(fixture.add());
          expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(en.checkout.loading);
          expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
          expect(fixture.bodies).toEqual([]);
        } finally {
          release();
        }
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
      });
    });

    it.each(['Retry', 'refresh'] as const)('refreshes an absent source after another source changes through %s', async (refresh) => {
      const fixture = await openReturningSourceCart(scenario);
      if (refresh === 'Retry') {
        fixture.state.failedRef = scenario.activeRef;
        await act(async () => { await fixture.refreshRemaining(); });
        const retry = await screen.findByRole('button', { name: en.common.retry });
        fixture.state.failedRef = null;
        fixture.state.version = 2;
        await userEvent.click(retry);
      } else {
        fixture.state.version = 2;
        await act(async () => { await fixture.refreshRemaining(); });
      }
      await waitFor(() => expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2'));
      await userEvent.click(fixture.add());
      await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
      await userEvent.click(line(scenario.remaining).getByRole('button', { name: en.checkout.cartRemove({ title: products[scenario.remaining].title }) }));
      expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
      expect(screen.getByRole('link', { name: en.consent.privacy })).toHaveAttribute('href', 'https://shop.example.test/privacy-v2');
      expect(screen.getByRole('link', { name: 'Seller' })).toHaveAttribute('href', 'https://shop.example.test/seller-v2');
      expect(summaryAmount('products')).toHaveTextContent(exact(pln(products[scenario.removed].priceCents + 100)));
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(fixture.bodies).toHaveLength(1));
      expect(fixture.bodies[0]).toMatchObject({ lines: [{ productId: scenario.removed, quantity: 1 }] });
    });

    it('blocks payment during reactivation and shows Retry if its request fails', async () => {
      const fixture = await openReturningSourceCart(scenario);
      fixture.state.failedRef = scenario.returningRef;
      const release = fixture.holdReturning();
      try {
        fireEvent.click(fixture.add());
        expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        await waitFor(() => expect([...fixture.reads].sort()).toEqual([scenario.activeRef, scenario.returningRef].sort()));
        expect(fixture.bodies).toEqual([]);
      } finally {
        release();
      }
      const retry = await screen.findByRole('button', { name: en.common.retry });
      expect(screen.queryByTestId('checkout-pay-cta')).not.toBeInTheDocument();
      expect(fixture.bodies).toEqual([]);
      fixture.state.failedRef = null;
      fixture.state.version = 2;
      await userEvent.click(retry);
      await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
      await userEvent.click(line(scenario.remaining).getByRole('button', { name: en.checkout.cartRemove({ title: products[scenario.remaining].title }) }));
      expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2');
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(fixture.bodies).toHaveLength(1));
      expect(fixture.bodies[0]).toMatchObject({ lines: [{ productId: scenario.removed, quantity: 1 }] });
    });

    it('unblocks payment when an unchanged reactivation response settles', async () => {
      const fixture = await openReturningSourceCart(scenario);
      const form = screen.getByLabelText(en.checkout.emailLabel).closest('form');
      if (form === null) throw new Error('Checkout form is missing');
      const release = fixture.holdReturning();
      try {
        act(() => {
          fireEvent.click(fixture.add());
          fireEvent.submit(form);
        });
        expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
        await waitFor(() => expect([...fixture.reads].sort()).toEqual([scenario.activeRef, scenario.returningRef].sort()));
        expect(fixture.bodies).toEqual([]);
      } finally {
        release();
      }
      await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
      expect([...fixture.reads].sort()).toEqual([scenario.activeRef, scenario.returningRef].sort());
      expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v1');
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(fixture.bodies).toHaveLength(1));
      expect(fixture.bodies[0]).toMatchObject({ lines: [
        { productId: scenario.remaining, quantity: 1 }, { productId: scenario.removed, quantity: 1 },
      ] });
    });
  });

  it.each(['initial offer', 'catalogue'] as const)('shows the unavailable-product message when the present line %s returns not_found after success', async (source) => {
    const fixture = { catalogue: [organizer] };
    serve(fixture);
    const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await screen.findByTestId(`cart-line-${ebook}`);
    if (source === 'catalogue') {
      await userEvent.click(await screen.findByRole('button', { name: en.checkout.addItemFor({ title: 'Cart Organizer' }) }));
      await userEvent.click(line(ebook).getByRole('button', { name: en.checkout.cartRemove({ title: 'E-book' }) }));
    }
    const currentId = source === 'initial offer' ? ebook : organizer;
    const queryKey = source === 'initial offer' ? actions.checkoutOffer(ebook).queryKey : actions.publicOffer.queryKey;
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
    server.use(http.get('/api/public/offer', () => HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Product was not found' } }, { status: 404 })));
    await act(async () => { await queryClient.refetchQueries({ queryKey, exact: true }); });
    await waitFor(() => expect(line(currentId).getByText(en.checkout.cartProductMissing)).toBeVisible());
    expect(line(currentId).getByRole('button', { name: en.checkout.cartRemoveLine })).toBeEnabled();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveAccessibleDescription(en.checkout.cartPayBlockedLines);
    serve(fixture);
    await act(async () => { await queryClient.refetchQueries({ queryKey, exact: true }); });
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
  });

  it('hides product VAT and asks to remove a product that is no longer available before paying', async () => {
    serve({ missing: [ebook], overrides: { [poster]: { vatRate: 23 } } });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
    expect(await screen.findByText(en.checkout.cartProductMissing)).toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(3500)));
    expect(screen.queryByText(en.checkout.productsVat)).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId(`cart-line-${ebook}`)).getByRole('button', { name: en.checkout.cartRemoveLine }));
    expect(screen.queryByText(en.checkout.cartProductMissing)).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(3500)));
    expect(summaryAmount('vat')).toHaveTextContent(exact(pln(654)));
    await userEvent.click(screen.getByRole('radio', { name: /^Courier/u }));
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
  });

  it('enables Pay for the remaining cart after removing a line whose offer returned not_found', async () => {
    serve();
    server.use(http.get('/api/public/offer', ({ request }) => {
      const ref = new URL(request.url).searchParams.get('productRef');
      return ref === organizer
        ? HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Product was not found' } }, { status: 404 })
        : HttpResponse.json({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1, products: ref === ebook ? [products[ebook]] : [] } });
    }));
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1~${organizer}.1`);
    expect(await screen.findByTestId(`cart-line-${organizer}`)).toHaveTextContent(en.checkout.cartProductMissing);
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    await userEvent.click(line(organizer).getByRole('button', { name: en.checkout.cartRemoveLine }));
    expect(screen.queryByTestId(`cart-line-${organizer}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
  });

  it('takes the single one-time price of a product that also has a recurring price, as the server does', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${journal}.1~${ebook}.1`);
    expect(await screen.findByRole('heading', { name: en.checkout.cartTitle })).toBeInTheDocument();
    expect(line(journal).getByText(exact(en.checkout.cartUnitPrice({ price: pln(4000) })))).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.cartLineUnavailable, { exact: false })).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(6500)));

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ lines: [{ productId: journal, quantity: 1 }, { productId: ebook, quantity: 1 }] });
  });

  it('refuses a product with two one-time prices, as the server does', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${bag}.1~${ebook}.1`);
    expect(await screen.findByTestId(`cart-line-${bag}`)).toHaveTextContent(`Bag: ${en.checkout.cartLineUnavailable}`);
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(line(bag).getByRole('button', { name: en.checkout.cartRemove({ title: 'Bag' }) })).toBeEnabled();
  });

  it('refuses a cart in two currencies as the server does, with no total, payment or coupon check', async () => {
    const requests: string[] = [];
    serve({ requests });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1~${mug}.2&code=CART`);
    expect(await screen.findByTestId('cart-currency-refusal')).toHaveTextContent(exact(en.checkout.cartCurrencyMismatch));
    expect(line(mug).getByTestId(`cart-line-total-${mug}`)).toHaveTextContent(exact(eur(2400)));
    expect(screen.queryByTestId('cart-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-coupon-reveal')).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.cartPay));

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await act(() => new Promise((resolve) => { setTimeout(resolve, 400); }));
    expect(requests.filter((request) => request.startsWith('POST'))).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: en.checkout.cartRemove({ title: 'Mug' }) }));
    expect(screen.queryByTestId('cart-currency-refusal')).not.toBeInTheDocument();
    expect(summaryAmount('products')).toHaveTextContent(exact(pln(3500)));
    await waitFor(() => expect(requests).toContain('POST /api/public/checkout/coupon'));
  });

  it('prices a cart in the currency of its products', async () => {
    serve();
    renderCart(`${HOSTED_CART_PATH}?lines=${mug}.1`);
    expect(await screen.findByTestId('cart-summary-products')).toHaveTextContent(exact(`${en.checkout.breakdownProducts}${eur(1200)}`));
    expect(screen.getByLabelText(exact(`Courier — ${eur(1999)}`))).toBeInTheDocument();
  });

  it('shows no amount while no line has a price', async () => {
    serve({ missing: [poster] });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    expect(await screen.findByText(en.checkout.cartProductMissing)).toBeInTheDocument();
    expect(screen.queryByTestId('cart-summary')).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.cartPay));
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
  });

  it('shows the server\'s currency refusal in the buyer\'s language', async () => {
    serve({ sessionError: CART_CURRENCY_MISMATCH_MESSAGE });
    renderCart(`${HOSTED_CART_PATH}?lines=${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    expect(await screen.findByText(en.checkout.cartCurrencyMismatch)).toBeInTheDocument();
  });

  it('checks a coupon with the lines, the email and the code only', async () => {
    const coupons: unknown[] = [];
    const bodies: unknown[] = [];
    serve({ onCoupon: (body) => coupons.push(body), onSession: (body) => bodies.push(body) });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.2~${ebook}.1`);
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'CART');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    const panel = within(await screen.findByTestId('checkout-coupon-breakdown'));
    expect(panel.getByText(exact(en.checkout.couponDiscount({ price: pln(950) })))).toBeInTheDocument();
    expect(panel.getByText(exact(en.checkout.omnibusLowest({ price: pln(9500) })))).toBeInTheDocument();
    expect(panel.queryByText(en.checkout.couponOriginal({ price: pln(9500) }))).not.toBeInTheDocument();
    expect(panel.queryByTestId('checkout-coupon-final')).not.toBeInTheDocument();
    expect(coupons).toEqual([{ lines: [{ productId: poster, quantity: 2 }, { productId: ebook, quantity: 1 }], email: 'buyer@example.org', couponCode: 'CART' }]);

    await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(10549) })));
    expect(summaryRows()).toEqual([
      `${en.checkout.breakdownProducts} ${pln(9500)}`,
      `${en.checkout.breakdownDiscount} −${pln(950)}`,
      `${en.checkout.breakdownDelivery} ${pln(1999)}`,
      `${en.checkout.breakdownTotal} ${pln(10549)}`,
    ]);
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ couponCode: 'CART' });

    await userEvent.click(line(poster).getByRole('button', { name: en.checkout.cartIncrease({ title: 'Poster' }) }));
    expect(screen.queryByTestId('checkout-coupon-breakdown')).not.toBeInTheDocument();
  });

  it('loads no analytics vendor on the cart form even when the workspace configured analytics', async () => {
    serve({ token: 'public-map-token' });
    renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
    await screen.findByRole('heading', { name: en.checkout.cartTitle });
    expect(analytics.loadGoogleTag).not.toHaveBeenCalled();
    expect(analytics.loadMetaPixel).not.toHaveBeenCalled();
    expect(document.querySelector('script[src*="googletagmanager"], script[src*="facebook"]')).toBeNull();
  });

  it('shows the shared success document on the cart success return', async () => {
    serve();
    server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'pending' } })));
    renderCart(`${HOSTED_CART_PATH}?status=success&purchase_kind=one_time&session_id=cs_live_one`);
    expect(await screen.findByRole('heading', { name: en.checkout.successPendingTitle })).toBeInTheDocument();
    await waitFor(() => expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(analyticsConfig));
  });

  it('offers the same cart and return link again after a cancelled payment', async () => {
    serve({ checkoutReturnOrigins: ['https://shop.example.test'] });
    renderCart(`${HOSTED_CART_PATH}?status=cancelled&lines=${poster}.2~${ebook}.1&code=CART&utm_source=meta&return=${encodeURIComponent(shopReturnUrl)}`);
    expect(await screen.findByRole('heading', { name: en.checkout.cancelledTitle })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.checkout.retry }));
    expect(await screen.findByRole('heading', { name: en.checkout.cartTitle })).toBeInTheDocument();
    expect(line(poster).getByTestId(`cart-quantity-${poster}`)).toHaveTextContent('2');
    expect(window.location.search).toBe(`?lines=${poster}.2~${ebook}.1&utm_source=meta&code=CART&return=${encodeURIComponent(shopReturnUrl)}`);
    expect(screen.getByRole('link', { name: en.checkout.backToShop })).toHaveAttribute('href', shopReturnUrl);
    expect(screen.getByTestId('checkout-coupon-input')).toHaveValue('CART');
    expect(analytics.loadGoogleTag).not.toHaveBeenCalled();
  });

  describe('address', () => {
    it.each(['/checkout/cart', `/checkout/cart?lines=${poster}.1`])('keeps %s an ordinary single-product checkout for the product whose slug is "cart"', async (path) => {
      const requests: string[] = [];
      serve({ requests });
      renderCheckoutRoutes(path);
      expect(await screen.findByRole('heading', { name: en.checkout.orderEyebrow, level: 1 })).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Cart Organizer', level: 2 })).toBeVisible();
      expect(requests).toContain('GET /api/public/offer?productRef=cart');
      expect(screen.queryByRole('heading', { name: en.checkout.cartTitle })).not.toBeInTheDocument();
      expect(screen.queryByTestId(`cart-line-${poster}`)).not.toBeInTheDocument();
    });

    it('serves the hosted cart only at an address no single product reference can take', async () => {
      expect(HOSTED_CART_PATH.split('/').filter((segment) => segment !== '')).toHaveLength(3);
      serve();
      renderCheckoutRoutes(`${HOSTED_CART_PATH}?lines=${poster}.1~${ebook}.1`);
      expect(await screen.findByRole('heading', { name: en.checkout.cartTitle })).toBeInTheDocument();
      expect(await screen.findByTestId(`cart-line-${poster}`)).toBeInTheDocument();
    });
  });

  describe('parcel locker map', () => {
    it('blocks a missing or autofilled foreign phone and shows a server phone refusal inline', async () => {
      const bodies: unknown[] = [];
      serve({ onSession: (body) => bodies.push(body), sessionRefusal: { status: 400, error: { code: 'locker_phone_invalid', message: 'Invalid locker phone' } } });
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      expect(summaryAmount('delivery')).toHaveTextContent(exact(en.checkout.deliveryDetailsPending));
      fireEvent.change(screen.getByLabelText(en.shipping.lockerCodeLabel), { target: { value: 'ABC01M' } });
      expect(summaryAmount('delivery')).toHaveTextContent(exact(en.checkout.deliveryDetailsPending));
      const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
      const pay = screen.getByTestId('checkout-pay-cta');
      expect(pay).toBeDisabled();
      expect(pay).toHaveAccessibleDescription(en.checkout.payBlockedLockerPhone);
      fireEvent.input(phone, { target: { value: '+44 7700 900000' } });
      expect(phone).toHaveAttribute('aria-invalid', 'true');
      expect(pay).toBeDisabled();
      expect(bodies).toEqual([]);
      fireEvent.change(phone, { target: { value: '500000000' } });
      await userEvent.click(pay);
      expect(await screen.findByRole('alert')).toHaveTextContent(en.shipping.lockerPhoneInvalid);
      expect(summaryAmount('delivery')).toHaveTextContent(exact(en.checkout.deliveryDetailsPending));
      expect(screen.getAllByText(en.shipping.lockerPhoneInvalid)).toHaveLength(1);
      expect(pay).toBeDisabled();
      expect(bodies[0]).toMatchObject({ shipping: { phone: '+48500000000' } });
      fireEvent.change(phone, { target: { value: '500 000 000' } });
      expect(pay).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('loads the map only with a token, after the locker option is chosen and the picker is opened, in live mode, for a buyer', async () => {
      serve({ token: 'public-map-token' });
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.click(await screen.findByLabelText(exact(`Courier — ${pln(1999)}`)));
      expect(document.getElementById('inpost-geowidget-script')).toBeNull();
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      expect(document.getElementById('inpost-geowidget-script')).toBeNull();
      expect(document.querySelector('inpost-geowidget')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
      expect(await screen.findByTestId('checkout-inpost-geowidget')).toBeInTheDocument();
      expect(document.getElementById('inpost-geowidget-script')).toHaveAttribute('src', 'https://geowidget.inpost.pl/inpost-geowidget.js');
      expect(document.getElementById('inpost-geowidget-style')).toHaveAttribute('href', 'https://geowidget.inpost.pl/inpost-geowidget.css');
    });

    it('leaves the cart by a document navigation once the map was loaded', async () => {
      serve({ token: 'public-map-token' });
      window.history.replaceState(null, '', `${HOSTED_CART_PATH}?lines=${poster}.1`);
      const location = window.location;
      const assign = vi.fn();
      vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
      vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const history = createBrowserHistory();
      const root = createRootRoute({ component: Outlet });
      const cart = createRoute({ getParentRoute: () => root, path: HOSTED_CART_PATH, component: CartCheckoutPage });
      const login = createRoute({ getParentRoute: () => root, path: '/login', component: () => <p>Sign-in view</p> });
      const router = createRouter({ routeTree: root.addChildren([cart, login]), history });
      try {
        renderWithProviders(<RouterProvider router={router} />);
        await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
        await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
        await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
        await screen.findByTestId('checkout-inpost-geowidget');
        act(() => { void router.navigate({ to: '/login' }); });
        await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/login'));
        expect(router.state.location.pathname).toBe(HOSTED_CART_PATH);
        expect(screen.queryByText('Sign-in view')).not.toBeInTheDocument();
      } finally {
        history.destroy();
        vi.restoreAllMocks();
      }
    });

    it('places the locker block right after the locker option, before the next option, also once a locker is chosen', async () => {
      serve({ token: 'public-map-token' });
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      const option = screen.getByTestId('checkout-delivery-option-locker');
      const block = screen.getByTestId('checkout-locker-picker');
      expect(option.nextElementSibling).toBe(block);
      expect(block.nextElementSibling).toBe(screen.getByTestId('checkout-delivery-option-courier'));
      expect(within(block).getByRole('button', { name: en.shipping.lockerChoose })).toBeVisible();
      expect(within(block).getByRole('button', { name: en.shipping.lockerKnowCode })).toBeVisible();

      await userEvent.click(within(block).getByRole('button', { name: en.shipping.lockerChoose }));
      const dialog = await screen.findByRole('dialog', { name: en.shipping.lockerChoose });
      const widget = dialog.querySelector('inpost-geowidget');
      act(() => {
        document.dispatchEvent(new CustomEvent(widget?.getAttribute('onpoint') ?? '', { detail: { name: 'KRA010', location_description: 'Next to the shop', address: { line1: 'Main Street 1', line2: '30-001 Cracow' } } }));
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      const chosen = screen.getByTestId('checkout-locker-picker');
      expect(option.nextElementSibling).toBe(chosen);
      expect(within(chosen).getByTestId('checkout-pickup-point-selected')).toHaveTextContent('KRA010 · Next to the shop');
      expect(within(chosen).getByRole('button', { name: en.shipping.lockerKnowCode })).toBeVisible();

      await userEvent.click(screen.getByRole('radio', { name: exact(`Courier — ${pln(1999)}`) }));
      expect(screen.queryByTestId('checkout-locker-picker')).not.toBeInTheDocument();
    });

    it('chooses a locker in the same full-screen picker and sends its name and address', async () => {
      const bodies: unknown[] = [];
      serve({ token: 'public-map-token', onSession: (body) => bodies.push(body) });
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
      const dialog = await screen.findByRole('dialog', { name: en.shipping.lockerChoose });
      const widget = dialog.querySelector('inpost-geowidget');
      act(() => {
        document.dispatchEvent(new CustomEvent(widget?.getAttribute('onpoint') ?? '', { detail: { name: 'KRA010', location_description: 'Next to the shop', address: { line1: 'Main Street 1', line2: '30-001 Cracow' } } }));
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('checkout-pickup-point-selected')).toHaveTextContent('KRA010 · Next to the shop');
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'KRA010', name: 'Next to the shop', address: 'Main Street 1, 30-001 Cracow' } } });
    });

    it.each([
      { viewer: 'without a workspace token', token: null, canTest: false, testEnabled: false },
      { viewer: 'for a staff session in live mode', token: 'public-map-token', canTest: true, testEnabled: false },
      { viewer: 'for a staff session in test mode', token: 'public-map-token', canTest: true, testEnabled: true },
      { viewer: 'in test mode without a staff session', token: 'public-map-token', canTest: false, testEnabled: true },
    ])('never loads the map $viewer and takes the typed locker code', async ({ token, canTest, testEnabled }) => {
      const bodies: unknown[] = [];
      serve({ token, canTest, testEnabled, onSession: (body) => bodies.push(body) });
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      expect(await screen.findByLabelText(en.shipping.lockerCodeLabel)).toBeInTheDocument();
      expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
      expect(document.querySelector('inpost-geowidget')).toBeNull();
      expect(document.getElementById('inpost-geowidget-script')).toBeNull();
      expect(document.getElementById('inpost-geowidget-style')).toBeNull();
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'WAW01M' } } });
    });

    it('checks a typed locker code at the carrier and keeps the cart payment disabled for an unknown one', async () => {
      const bodies: unknown[] = [];
      const lookups: string[] = [];
      serve({ onSession: (body) => bodies.push(body) });
      server.use(http.get('/api/public/parcel-lockers/:code', ({ params }) => {
        lookups.push(String(params.code));
        return HttpResponse.json({ ok: true, data: params.code === 'WAW01M'
          ? { status: 'found', code: 'WAW01M', name: 'Next to the main entrance', address: 'Main Street 1, 00-001 Warsaw', usable: true, reason: null }
          : { status: 'not_found' } });
      }));
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      const field = screen.getByLabelText(en.shipping.lockerCodeLabel);
      await userEvent.type(field, 'missing1');
      await userEvent.tab();
      await waitFor(() => expect(screen.getByTestId('checkout-pickup-point-check')).toHaveTextContent(en.shipping.lockerRejected.not_found));
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
      expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedLockerRejected);
      expect(screen.getByTestId('checkout-pay-cta')).toHaveAccessibleDescription(en.checkout.payBlockedLockerRejected);
      expect(summaryAmount('delivery')).toHaveTextContent(exact(en.checkout.deliveryDetailsPending));
      await userEvent.clear(field);
      await userEvent.type(field, 'waw01m');
      await userEvent.tab();
      await waitFor(() => expect(screen.getByTestId('checkout-pickup-point-check')).toHaveTextContent('WAW01M · Next to the main entrance'));
      expect(summaryAmount('delivery')).toHaveTextContent(exact(pln(1499)));
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(lookups).toEqual(['MISSING1', 'WAW01M']);
      expect(screen.queryByTestId('cart-pay-reason')).not.toBeInTheDocument();
    });

    it.each([
      ['the locker code', () => fireEvent.change(screen.getByLabelText(en.shipping.lockerCodeLabel), { target: { value: 'KRA010' } })],
      ['the e-mail address', () => fireEvent.change(screen.getByLabelText(en.checkout.emailLabel), { target: { value: 'other@example.org' } })],
      ['nothing', () => undefined],
    ])('locks the cart while the submit-time check runs and starts it only from the unchanged form when %s changes', async (change, edit) => {
      const bodies: unknown[] = [];
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      serve({ onSession: (body) => bodies.push(body) });
      server.use(http.get('/api/public/parcel-lockers/:code', async () => {
        await gate;
        return HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: null, usable: true, reason: null } });
      }));
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      const pay = screen.getByTestId('checkout-pay-cta');
      await userEvent.click(pay);
      await waitFor(() => expect(pay).toBeDisabled());
      expect(pay).toHaveTextContent(en.checkout.payPending);
      for (const button of line(poster).getAllByRole('button')) expect(button).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: /terms/iu })).toBeDisabled();
      edit();
      release?.();
      await waitFor(() => expect(pay).not.toHaveTextContent(en.checkout.payPending));
      if (change === 'nothing') {
        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(bodies[0]).toMatchObject({ email: 'buyer@example.org', termsAccepted: true, lines: [{ productId: poster, quantity: 1 }],
          shipping: { rateId: 'locker', pickupPoint: { code: 'WAW01M' } } });
      } else {
        expect(bodies).toEqual([]);
      }
    });

    it('shows a server refusal of the typed locker once, next to the field, with no alert under the cart payment', async () => {
      serve({ sessionRefusal: { status: 400, error: { code: 'validation', message: 'This InPost parcel locker is not operating',
        details: { pickupPointReason: 'not_operating' } } } });
      server.use(http.get('/api/public/parcel-lockers/:code', () =>
        HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: null, usable: true, reason: null } })));
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      const field = screen.getByLabelText(en.shipping.lockerCodeLabel);
      await userEvent.type(field, 'waw01m');
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
      expect(screen.getByTestId('checkout-pickup-point-check')).toHaveTextContent(en.shipping.lockerRejected.not_operating);
      expect(screen.getAllByText(en.shipping.lockerRejected.not_operating)).toHaveLength(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedLockerRejected);
      expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    });

    it('opens the collapsed code field when the server refuses the typed locker of the cart, with the reason once and no alert under the payment', async () => {
      serve({ token: 'public-map-token', sessionRefusal: { status: 400, error: { code: 'validation', message: 'This InPost parcel locker is not operating',
        details: { pickupPointReason: 'not_operating' } } } });
      server.use(http.get('/api/public/parcel-lockers/:code', () =>
        HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: null, usable: true, reason: null } })));
      renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      const toggle = screen.getByRole('button', { name: en.shipping.lockerKnowCode });
      await userEvent.click(toggle);
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      await userEvent.click(toggle);
      expect(screen.queryByLabelText(en.shipping.lockerCodeLabel)).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('checkout-pay-cta'));
      await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
      expect(screen.getByLabelText(en.shipping.lockerCodeLabel)).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getAllByText(en.shipping.lockerRejected.not_operating)).toHaveLength(1);
      expect(screen.getByRole('alert')).toHaveTextContent(en.shipping.lockerRejected.not_operating);
      expect(screen.getByTestId('cart-pay-reason')).toHaveTextContent(en.checkout.payBlockedLockerRejected);
      expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    });

    it('abandons a locker hold after the added product catalogue fails and accepts Pay after recovery', async () => {
      const bodies: unknown[] = [];
      let release: () => void = () => undefined;
      const lookup = new Promise<void>((resolve) => { release = resolve; });
      const fixture = { catalogue: [poster, organizer], onSession: (body: unknown) => bodies.push(body) };
      serve(fixture);
      server.use(http.get('/api/public/parcel-lockers/:code', async () => {
        await lookup;
        return HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: null, usable: true, reason: null } });
      }));
      const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.click(await screen.findByRole('button', { name: en.checkout.addItemFor({ title: 'Cart Organizer' }) }));
      expect(screen.getByTestId(`cart-line-${organizer}`)).toBeVisible();
      await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      const pay = screen.getByTestId('checkout-pay-cta');
      fireEvent.click(pay);
      await waitFor(() => expect(pay).toHaveTextContent(en.checkout.payPending));
      server.use(http.get('/api/public/offer', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Catalogue refresh refused' } }, { status: 500 })));
      await act(async () => { await queryClient.refetchQueries({ queryKey: actions.publicOffer.queryKey, exact: true }); });
      await waitFor(() => expect(screen.queryByTestId('checkout-pay-cta')).toBeNull());
      await act(async () => { release(); });
      expect(bodies).toHaveLength(0);
      serve(fixture);
      await userEvent.click(screen.getByRole('button', { name: en.common.retry }));
      const recoveredPay = await screen.findByTestId('checkout-pay-cta');
      await waitFor(() => expect(recoveredPay).toBeEnabled());
      fireEvent.click(recoveredPay);
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ lines: [{ productId: poster, quantity: 1 }, { productId: organizer, quantity: 1 }] });
      await waitFor(() => expect(recoveredPay).toBeEnabled());
    });

    it('requires a new Pay press after an offer revision changes without changing prices', async () => {
      const bodies: unknown[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      serve({ onSession: (body) => bodies.push(body) });
      server.use(http.get('/api/public/parcel-lockers/:code', async () => {
        await gate;
        return HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: 'Version fence checkpoint', usable: true, reason: null } });
      }));
      const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      const pay = screen.getByTestId('checkout-pay-cta');
      await userEvent.click(pay);
      await waitFor(() => expect(pay).toHaveTextContent(en.checkout.payPending));
      try {
        await act(async () => {
          for (const key of [actions.publicOffer.queryKey, actions.checkoutOffer(poster).queryKey]) {
            queryClient.setQueryData<PublicOfferOutput>(key, (data) => data === undefined ? undefined : {
              ...data, contentVersion: 2, tenant: { ...data.tenant, legal: { termsUrl: 'https://shop.example.test/terms-v2', privacyUrl: null } },
            });
          }
        });
        await waitFor(() => expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v2'));
      } finally {
        release();
      }
      await waitFor(() => expect(screen.getByTestId('checkout-pickup-point-check')).toHaveTextContent('Version fence checkpoint'));
      await waitFor(() => expect(pay).toBeEnabled());
      expect(bodies).toEqual([]);
      await userEvent.click(pay);
      await waitFor(() => expect(bodies).toHaveLength(1));
    });

    it.each([{ available: 1, quantity: 1, remaining: 0 }, { available: 3, quantity: 2, remaining: 1 }])(
      'keeps the hosted session after reserving $quantity of $available units', async ({ available, quantity, remaining }) => {
        const bodies: unknown[] = [];
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        serve({ overrides: { [poster]: lowStock(available) } });
        server.use(http.post('/api/public/checkout/session', async ({ request }) => {
          bodies.push(await request.json());
          await gate;
          return HttpResponse.json({ ok: true, data: { url: 'https://checkout.example.test/held-stock' } });
        }));
        const assign = vi.fn();
        const current = window.location;
        vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...current, assign }));
        try {
          const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.${quantity}`);
          await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
          await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
          await userEvent.click(screen.getByRole('radio', { name: /^Courier/u }));
          await userEvent.click(screen.getByTestId('checkout-pay-cta'));
          await waitFor(() => expect(bodies).toHaveLength(1));
          serve({ overrides: { [poster]: remaining === 0 ? soldOutStock : lowStock(remaining) } });
          await act(async () => {
            await queryClient.refetchQueries({ queryKey: actions.checkoutOffer(poster).queryKey, exact: true });
            await new Promise((resolve) => { setTimeout(resolve, 0); });
          });
          expect(queryClient.getQueryData<PublicOfferOutput>(actions.checkoutOffer(poster).queryKey)?.products[0]?.stock.available).toBe(remaining);
          expect(line(poster).queryByText(en.checkout.cartLineSoldOut, { exact: false })).not.toBeInTheDocument();
          if (quantity > 1) expect(screen.getByTestId(`cart-quantity-${poster}`)).toHaveTextContent(String(quantity));
          expect(summaryAmount('products')).toHaveTextContent(exact(pln(3500 * quantity)));
          release();
          await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://checkout.example.test/held-stock'));
          expect(bodies).toHaveLength(1);
          expect(bodies[0]).toMatchObject({ lines: [{ productId: poster, quantity }] });
        } finally {
          release();
          vi.restoreAllMocks();
        }
      },
    );

    it.each(['activation', 'revision-warning Retry'] as const)('cancels a hanging %s refresh and recovers through Retry', async (entry) => {
      const scenario = returningSourceCases[0];
      const fixture = await openReturningSourceCart(scenario);
      if (entry === 'revision-warning Retry') {
        fixture.state.version = 2;
        fixture.state.versionsByRef[scenario.activeRef] = 1;
        await userEvent.click(fixture.add());
        await screen.findByRole('button', { name: en.common.retry });
      }
      const schedule = vi.spyOn(window, 'setTimeout');
      const cancellation = vi.spyOn(fixture.queryClient, 'cancelQueries');
      const release = fixture.holdReturning();
      try {
        fireEvent.click(entry === 'activation' ? fixture.add() : screen.getByRole('button', { name: en.common.retry }));
        await waitFor(() => expect(fixture.reads).toContain(scenario.returningRef));
        const deadline = await waitFor(() => {
          const registered = schedule.mock.calls.find(([, delay]) => delay === 10_000)?.[0];
          if (typeof registered !== 'function') throw new Error('Offer refresh deadline is missing');
          return registered;
        });
        await act(async () => { deadline(); });
        expect(cancellation).toHaveBeenCalledWith(expect.objectContaining({ queryKey: offerQueryKey(scenario.returningRef), exact: true }));
        await waitFor(() => expect(fixture.queryClient.getQueryState(offerQueryKey(scenario.returningRef))?.fetchStatus).toBe('idle'));
        const retry = await screen.findByRole('button', { name: en.common.retry });
        expect(screen.queryByTestId('checkout-pay-cta')).not.toBeInTheDocument();
        expect(fixture.bodies).toEqual([]);
        fixture.state.heldRef = null;
        fixture.state.versionsByRef = {};
        fixture.state.version = 3;
        await userEvent.click(retry);
        await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
        expect(line(scenario.removed).getByRole('button', { name: en.checkout.cartRemove({ title: products[scenario.removed].title }) })).toBeEnabled();
        fixture.state.version = 9;
        await act(async () => {
          release();
          await new Promise((resolve) => { setTimeout(resolve, 0); });
        });
        expect(fixture.queryClient.getQueryData<PublicOfferOutput>(offerQueryKey(scenario.returningRef))?.contentVersion).toBe(3);
        expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute('href', 'https://shop.example.test/terms-v3');
        expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
      } finally {
        schedule.mockRestore();
        cancellation.mockRestore();
        release();
      }
    });

    it('does not start the cart payment when the price changes while the submit-time check runs', async () => {
      const bodies: unknown[] = [];
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      serve({ onSession: (body) => bodies.push(body) });
      server.use(http.get('/api/public/parcel-lockers/:code', async () => {
        await gate;
        return HttpResponse.json({ ok: true, data: { status: 'found', code: 'WAW01M', name: null, address: null, usable: true, reason: null } });
      }));
      const { queryClient } = renderCart(`${HOSTED_CART_PATH}?lines=${poster}.1`);
      await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await userEvent.click(screen.getByRole('checkbox', { name: /terms/iu }));
      await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
      const pay = screen.getByTestId('checkout-pay-cta');
      await userEvent.click(pay);
      await waitFor(() => expect(pay).toHaveTextContent(en.checkout.payPending));
      serve({ onSession: (body) => bodies.push(body), overrides: { [poster]: {
        priceCents: 3900, prices: [{ id: 'price-poster', kind: 'one_time', interval: null, amountCents: 3900, currency: 'PLN' }],
      } } });
      await act(() => queryClient.refetchQueries({ type: 'active' }));
      await waitFor(() => expect(summaryAmount('total')).toHaveTextContent(exact(pln(3900 + 1499))));
      release?.();
      await waitFor(() => expect(pay).not.toHaveTextContent(en.checkout.payPending));
      expect(bodies).toEqual([]);
    });
  });
});
