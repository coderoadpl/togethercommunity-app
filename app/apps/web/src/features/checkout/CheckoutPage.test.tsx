import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { en } from '../../i18n/en.js';
import { stylesAt } from '../../lib/stylesheet.js';
import { formatPrice } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CheckoutPage } from './CheckoutPage.js';

const offerBody = {
  tenant: { slug: 'acme', name: 'Acme School' },
  contentVersion: 1,
  products: [
    {
      id: 'course-1',
      type: 'course',
      slug: 'intro-course',
      title: 'Intro Course',
      description: 'Start here.',
      coverUrl: null,
      priceCents: 4900,
      currency: 'PLN',
      prices: [{ id: 'price-configured', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN' }],
    },
  ],
};

const shopReturnUrl = 'https://shop.example.test/cart?order=88&lang=en';
const pln = (cents: number) => formatPrice(cents, 'PLN', 'en');

const textPattern = (value: string) =>
  new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')}$`, 'u');

const renderCheckout = (productRef: string) => {
  const root = createRootRoute({ component: () => <CheckoutPage productRef={productRef} /> });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({
      initialEntries: [`${window.location.pathname}${window.location.search}`],
    }),
  });
  return renderWithProviders(<RouterProvider router={router} />);
};

describe('CheckoutPage', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/checkout/course-1');
    server.use(anonymousMe(), http.get('/api/public/checkout/session-status', () =>
      HttpResponse.json({ ok: true, data: { status: 'paid' } }),
    ));
  });

  it.each(['typed', 'prefilled'] as const)('shows code-unlocked delivery for a %s code and clears it when the code is removed', async (entry) => {
    if (entry === 'prefilled') window.history.replaceState(null, '', '/checkout/course-1?code=EXAMPLE');
    const unlocked = { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none' };
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: { ...offerBody, products: [{ ...offerBody.products[0], type: 'physical', deliveryMethod: 'shipping' }] } })),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false, shippingRates: [{ ...unlocked, id: 'courier', label: 'Courier', amountCents: 100 }] } })),
      http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
        breakdown: { couponId: 'coupon-1', code: 'EXAMPLE', originalCents: 4900, discountCents: 1, finalCents: 4899, lowestPriceLast30DaysCents: 4900, currency: 'PLN' },
        recurringDuration: 'first_invoice', unlockedShippingRates: [unlocked],
      } })),
    );
    renderCheckout('course-1');
    await screen.findByTestId('checkout-delivery');
    await waitFor(() => expect(screen.getByRole('radio', { name: /Courier/u })).toBeChecked());
    if (entry === 'prefilled') await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    if (entry === 'typed') {
      expect(screen.queryByTestId('checkout-delivery-invited')).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
      await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'EXAMPLE');
      await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    }
    const radio = await screen.findByRole('radio', { name: new RegExp(`Invited collection.*${en.shipping.withCoupon}`, 'u') });
    expect(screen.getByText(en.shipping.couponDeliveryUnlocked)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Courier/u })).toBeChecked());
    expect(radio).not.toBeChecked();
    await userEvent.click(radio);
    expect(radio).toBeChecked();
    await userEvent.click(screen.getByTestId('checkout-coupon-remove'));
    await waitFor(() => expect(screen.queryByTestId('checkout-delivery-invited')).not.toBeInTheDocument());
    expect(screen.getByText(en.shipping.couponDeliveryCleared)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Courier/u })).not.toBeChecked();
    expect(screen.queryByText(en.shipping.couponDeliveryUnlocked)).not.toBeInTheDocument();
  });

  it('clears coupon delivery and requires a new selection after a simulated checkout refusal', async () => {
    const invited = { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none' };
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: { ...offerBody, products: [{ ...offerBody.products[0], type: 'physical', deliveryMethod: 'shipping' }] } })),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true, shippingRates: [{ ...invited, id: 'courier', label: 'Courier', amountCents: 100 }] } })),
      http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
        breakdown: { couponId: 'coupon-1', code: 'EXAMPLE', originalCents: 4900, discountCents: 1, finalCents: 4899, lowestPriceLast30DaysCents: 4900, currency: 'PLN' },
        recurringDuration: 'first_invoice', unlockedShippingRates: [invited],
      } })),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        expect(await request.json()).toMatchObject({ couponCode: 'EXAMPLE', shipping: { rateId: 'invited' } });
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'The selected delivery option is not available' } }, { status: 400 });
      }),
    );
    renderCheckout('course-1');
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'EXAMPLE');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await userEvent.click(await screen.findByRole('radio', { name: /Invited collection/u }));
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.submitIdle({ price: pln(4899) })) }));
    await waitFor(() => expect(screen.queryByTestId('checkout-coupon-remove')).not.toBeInTheDocument());
    expect(screen.queryByTestId('checkout-delivery-invited')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Courier/u })).not.toBeChecked();
    expect(screen.getByText(en.shipping.couponDeliveryCleared)).toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
  });

  it('loads the public offer and completes the simulated purchase flow', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({
        ok: true,
        data: {
          ...offerBody,
          products: [{ ...offerBody.products[0], coverUrl: 'https://cdn.test/intro.jpg' }],
        },
      })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', () =>
        HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: null,
            orderId: null,
            magicLink: {
              email: 'buyer@together.dev',
              url: 'https://acme.test/magic',
              token: 'token-1',
            },
          },
        }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
    const cover = screen.getByTestId('checkout-product-cover');
    expect(cover).toHaveAttribute('src', 'https://cdn.test/intro.jpg');
    expect(stylesAt(cover, 1440)).toMatchObject({
      'aspect-ratio': '16/9',
      'object-fit': 'cover',
      width: '100%',
    });
    expect(stylesAt(cover, 1440)['max-height']).toBeUndefined();
    expect(screen.getByTestId('checkout-summary-total')).toHaveTextContent(textPattern(pln(4900)));
    expect(screen.getByText(en.checkout.orderEyebrow)).toBeInTheDocument();
    expect(screen.getByText(en.checkout.simulatedPaymentNote)).toBeInTheDocument();

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) }));

    const link = await screen.findByRole('link', { name: en.checkout.openCourse });
    expect(link).toHaveAttribute('href', 'https://acme.test/magic');
    expect(screen.getByRole('heading', { name: en.checkout.accessGrantedTitle })).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.alreadyOwnedTitle)).not.toBeInTheDocument();
    expect(screen.getByText(en.checkout.productionNote)).toBeInTheDocument();
  });

  it('disables the pay button with a sold-out label when the tracked product is sold out', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({
        ok: true,
        data: { ...offerBody, products: [{ ...offerBody.products[0], type: 'physical', stock: { tracked: true, soldOut: true, low: true } }] },
      })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    const pay = await screen.findByTestId('checkout-pay-cta');
    expect(pay).toHaveTextContent(en.checkout.soldOut);
    expect(pay).toBeDisabled();
    expect(screen.getByRole('button', { name: textPattern(en.checkout.submitIdle({ price: pln(4900) })) })).toBeDisabled();
  });

  it('keeps the pay button available for an in-stock tracked product', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({
        ok: true,
        data: { ...offerBody, products: [{ ...offerBody.products[0], type: 'physical', stock: { tracked: true, soldOut: false, low: true } }] },
      })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false } }),
      ),
    );

    renderCheckout('course-1');

    const pay = await screen.findByTestId('checkout-pay-cta');
    await waitFor(() => expect(pay).toHaveTextContent(textPattern(en.checkout.goToPayment({ price: pln(4900) }))));
    expect(pay).toBeEnabled();
  });

  it('leaves out the cover block entirely for a product without a cover', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByText(en.checkout.checkoutEyebrow)).toBeInTheDocument();
    expect(screen.queryByTestId('checkout-product-cover-fallback')).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-product-cover')).not.toBeInTheDocument();
  });

  it('shows the product gallery with thumbnails when the offer carries further images', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({
        ok: true,
        data: {
          ...offerBody,
          products: [{ ...offerBody.products[0], coverUrl: 'https://cdn.test/intro.jpg', images: [{ url: 'https://cdn.test/intro-2.jpg', alt: 'The second lesson' }] }],
        },
      })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByTestId('product-gallery')).toBeInTheDocument();
    expect(screen.getByTestId('checkout-product-cover')).toHaveAttribute('src', 'https://cdn.test/intro.jpg');
    expect(screen.getByTestId('product-gallery-thumbnail')).toHaveAccessibleName(en.productGallery.thumbnail({ position: 2, total: 2, alt: 'The second lesson' }));
  });

  it('renders tenant social links after the payment controls', async () => {
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            tenant: {
              ...offerBody.tenant,
              branding: { logoUrl: null, accentColor: null, faviconUrl: null },
              socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
            },
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({
          ok: true,
          data: { stripeConfigured: false, simulatedPaymentsEnabled: true },
        }),
      ),
    );

    renderCheckout('course-1');

    const submit = await screen.findByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) });
    const socialLink = await screen.findByRole('link', { name: 'YouTube' });
    expect(submit.compareDocumentPosition(socialLink))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('uses free-claim copy for a zero-price product', async () => {
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            products: [{
              ...offerBody.products[0],
              prices: [
                { id: 'price-free', kind: 'one_time', interval: null, amountCents: 0, currency: 'PLN' },
              ],
            }],
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('button', { name: textPattern(en.checkout.freeOrderIdle) })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: textPattern(en.checkout.goToPayment({ price: pln(4900) })) })).not.toBeInTheDocument();
    expect(screen.getByText(en.common.free)).toBeInTheDocument();
  });

  it('resolves the checkout product from its slug and purchases by product id', async () => {
    window.history.replaceState(null, '', '/checkout/intro-course');
    const requests: unknown[] = [];
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: null,
            orderId: 'order-1',
            magicLink: null,
          },
        });
      }),
    );

    renderCheckout('intro-course');

    expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) }));

    expect(await screen.findByRole('heading', { name: en.checkout.accessGrantedTitle })).toBeInTheDocument();
    expect(requests).toEqual([{
      invoiceRequested: false,
      email: 'buyer@together.dev',
      productId: 'course-1',
      priceId: 'price-configured',
      language: 'en',
    }]);
  });

  it('prefills an affiliate code and renders the required Omnibus breakdown before purchase', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?code=partner20');
    const purchases: unknown[] = [];
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/public/checkout/coupon', () =>
        HttpResponse.json({
          ok: true,
          data: {
            recurringDuration: 'first_invoice',
            breakdown: {
              couponId: 'coupon-1',
              code: 'PARTNER20',
              originalCents: 4900,
              discountCents: 980,
              finalCents: 3920,
              lowestPriceLast30DaysCents: 4500,
              currency: 'PLN',
            },
          },
        }),
      ),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        purchases.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: null,
            orderId: 'order-1',
            magicLink: null,
          },
        });
      }),
    );
    renderCheckout('course-1');

    expect(await screen.findByLabelText(en.checkout.couponLabel)).toHaveValue('partner20');
    expect(screen.getByTestId('checkout-coupon-input')).toBeInTheDocument();
    expect(screen.getByTestId('checkout-coupon-apply')).toBeInTheDocument();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    expect(await screen.findByText(textPattern(en.checkout.couponAfterDiscount({ price: pln(3920) })))).toBeInTheDocument();
    expect(screen.getByTestId('checkout-coupon-breakdown')).toBeInTheDocument();
    expect(screen.getByTestId('checkout-coupon-final')).toHaveTextContent(
      textPattern(en.checkout.couponAfterDiscount({ price: pln(3920) })),
    );
    expect(screen.getByText(textPattern(en.checkout.omnibusLowest({ price: pln(4500) })))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(3920) })) }));
    expect(purchases).toMatchObject([{ couponCode: 'partner20' }]);
  });

  it('explains a forever coupon on a recurring price', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?code=partner20');
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            products: [{
              ...offerBody.products[0],
              prices: [{
                id: 'price-monthly',
                kind: 'recurring',
                interval: 'month',
                amountCents: 4900,
                currency: 'PLN',
              }],
            }],
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({
          ok: true,
          data: { stripeConfigured: false, simulatedPaymentsEnabled: true },
        }),
      ),
      http.post('/api/public/checkout/coupon', () =>
        HttpResponse.json({
          ok: true,
          data: {
            recurringDuration: 'forever',
            breakdown: {
              couponId: 'coupon-1',
              code: 'PARTNER20',
              originalCents: 4900,
              discountCents: 980,
              finalCents: 3920,
              lowestPriceLast30DaysCents: 4900,
              currency: 'PLN',
            },
          },
        }),
      ),
    );
    renderCheckout('course-1');

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    expect(screen.getByText(textPattern(en.checkout.subscribeMonthlyPrice({ price: pln(4900) })))).toBeVisible();
    expect(await screen.findByText(en.checkout.couponForever)).toBeInTheDocument();
  });

  it('shows a uniform inline reason for a rejected code', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({
          ok: true,
          data: { stripeConfigured: false, simulatedPaymentsEnabled: true },
        }),
      ),
      http.post('/api/public/checkout/coupon', () =>
        HttpResponse.json(
          {
            ok: false,
            error: { code: 'validation', message: 'Coupon cannot be applied' },
          },
          { status: 400 },
        ),
      ),
    );
    renderCheckout('course-1');

    await userEvent.click(await screen.findByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'OLD20');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    expect(await screen.findByText(en.checkout.couponUnavailable)).toBeInTheDocument();
    expect(screen.getByTestId('checkout-coupon-error')).toBeInTheDocument();
  });

  it.each([false, true])('sends the purchase consent and invoice choice (%s)', async (invoiceRequested) => {
    const requests: unknown[] = [];
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            tenant: {
              ...offerBody.tenant,
              legal: {
                termsUrl: 'https://acme.test/terms',
                privacyUrl: 'https://acme.test/privacy',
              },
            },
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: null,
            orderId: 'order-1',
            magicLink: null,
          },
        });
      }),
    );

    renderCheckout('course-1');

    const checkbox = await screen.findByRole('checkbox');
    expect(checkbox).toBeRequired();
    expect(screen.getByRole('link', { name: en.consent.terms })).toHaveAttribute(
      'href',
      'https://acme.test/terms',
    );
    expect(screen.getByRole('link', { name: en.consent.privacy })).toHaveAttribute(
      'href',
      'https://acme.test/privacy',
    );

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    if (invoiceRequested) {
      await userEvent.click(screen.getByRole('button', { name: en.checkout.invoiceReveal }));
      await userEvent.type(screen.getByLabelText(en.checkout.companyNameLabel), 'Buyer Ltd');
      await userEvent.type(screen.getByLabelText(en.checkout.addressLabel), 'Main Street 2');
      await userEvent.type(screen.getByLabelText(en.checkout.postalCodeLabel), '00-001');
      await userEvent.type(screen.getByLabelText(en.checkout.cityLabel), 'Warsaw');
    }
    await userEvent.click(checkbox);
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) }));

    expect(await screen.findByRole('heading', { name: en.checkout.accessGrantedTitle })).toBeInTheDocument();
    expect(requests).toEqual([{
      invoiceRequested,
      ...(invoiceRequested ? { billing: { nip: null, companyName: 'Buyer Ltd', address: 'Main Street 2', postalCode: '00-001', city: 'Warsaw', country: 'PL' } } : {}),
      email: 'buyer@together.dev',
      productId: 'course-1',
      priceId: 'price-configured',
      language: 'en',
      termsAccepted: true,
    }]);
  });

  it('shows no consent checkbox when the tenant has no configured documents', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('renders attached marketing consent unchecked and submits it only after an explicit tick', async () => {
    const requests: unknown[] = [];
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            products: [{
              ...offerBody.products[0],
              marketingConsents: [{
                definitionId: 'consent-news',
                label: 'I want to receive updates about new courses.',
                doubleOptIn: true,
                documentUrl: 'https://acme.test/marketing',
              }],
            }],
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: null,
            orderId: 'order-1',
            magicLink: null,
          },
        });
      }),
    );

    renderCheckout('course-1');

    const checkbox = await screen.findByRole('checkbox', {
      name: /I want to receive updates about new courses/,
    });
    expect(checkbox).not.toBeChecked();
    expect(checkbox).not.toBeRequired();
    expect(screen.getByRole('link', { name: en.checkout.marketingConsentDocument }))
      .toHaveAttribute('href', 'https://acme.test/marketing');

    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    await userEvent.click(checkbox);
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) }));

    expect(await screen.findByRole('heading', { name: en.checkout.accessGrantedTitle })).toBeInTheDocument();
    expect(requests).toEqual([{
      invoiceRequested: false,
      email: 'buyer@together.dev',
      productId: 'course-1',
      priceId: 'price-configured',
      language: 'en',
      marketingConsentDefinitionIds: ['consent-news'],
    }]);
  });

  it('tells a repeat buyer they already own the product', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', () =>
        HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: true,
            subscriptionId: null,
            orderId: null,
            magicLink: {
              email: 'buyer@together.dev',
              url: 'https://acme.test/magic',
              token: 'token-1',
            },
          },
        }),
      ),
    );

    renderCheckout('course-1');

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(4900) })) }));

    expect(await screen.findByRole('heading', { name: en.checkout.alreadyOwnedTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.alreadyOwnedNote)).toBeInTheDocument();
  });

  it('shows the Stripe primary action when the tenant is configured', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('button', { name: textPattern(en.checkout.goToPayment({ price: pln(4900) })) })).toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: textPattern(en.checkout.submitIdle({ price: pln(4900) })) })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.simulatedPaymentNote)).toBeInTheDocument();
  });

  it('renders a picker for multiple prices and sends the recurring choice', async () => {
    const requests: unknown[] = [];
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            products: [{
              ...offerBody.products[0],
              prices: [
                { id: 'price-once', kind: 'one_time', interval: null, amountCents: 39_900, currency: 'PLN' },
                { id: 'price-monthly', kind: 'recurring', interval: 'month', amountCents: 3_900, currency: 'PLN' },
              ],
            }],
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } }),
      ),
      http.post('/api/dev/simulate-purchase', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: 'm1',
            productId: 'course-1',
            alreadyOwned: false,
            subscriptionId: 'sub-1',
            orderId: 'order-1',
            magicLink: null,
          },
        });
      }),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('radio', { name: textPattern(en.checkout.buyPrice({ price: pln(39900) })) })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: textPattern(en.checkout.subscribeMonthlyPrice({ price: pln(3900) })) }));
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    await userEvent.click(screen.getByRole('button', { name: textPattern(en.checkout.payIdle({ price: pln(3900) })) }));

    expect(requests).toEqual([{
      invoiceRequested: false,
      email: 'buyer@together.dev',
      productId: 'course-1',
      priceId: 'price-monthly',
      language: 'en',
    }]);
    expect(await screen.findByRole('heading', { name: en.checkout.subscriptionSuccessTitle })).toBeInTheDocument();
  });

  it('keeps a single active price as the existing non-picker checkout', async () => {
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: {
            ...offerBody,
            products: [{
              ...offerBody.products[0],
              prices: [
                { id: 'price-once', kind: 'one_time', interval: null, amountCents: 4_900, currency: 'PLN' },
              ],
            }],
          },
        }),
      ),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByTestId('checkout-summary-total')).toHaveTextContent(textPattern(pln(4900)));
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: textPattern(en.checkout.goToPayment({ price: pln(4900) })) })).toBeInTheDocument();
  });

  it('renders webhook-driven success guidance without fulfilling from the page', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?status=success&session_id=cs_live_example');
    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: en.checkout.successTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.successBody)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveAttribute('href', '/login');
  });

  it('renders subscription-specific webhook success guidance', async () => {
    window.history.replaceState(
      null,
      '',
      '/checkout/course-1?status=success&purchase_kind=subscription&session_id=cs_test_example',
    );
    server.use(http.get('/api/public/checkout/session-status', () =>
      HttpResponse.json({ ok: true, data: { status: 'paid', mode: 'live', purchaseKind: 'subscription' } })));
    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: en.checkout.successTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.subscriptionSuccessEyebrow)).toBeInTheDocument();
    expect(screen.getByText(en.checkout.subscriptionSuccessBody)).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.successBody)).not.toBeInTheDocument();
  });

  it('hides the staff test-mode switch from ordinary visitors', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false } }),
      ),
    );

    renderCheckout('course-1');

    expect(await screen.findByTestId('checkout-pay-cta')).toBeInTheDocument();
    expect(screen.queryByTestId('checkout-test-mode-switch')).not.toBeInTheDocument();
  });

  it('hides the switch from staff until the tenant stores a sandbox key', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false,
        canTest: true, testConfigured: false, testEnabled: false,
      } })),
    );

    renderCheckout('course-1');

    expect(await screen.findByTestId('checkout-pay-cta')).toBeInTheDocument();
    expect(screen.queryByTestId('checkout-test-mode-switch')).not.toBeInTheDocument();
  });

  it('lets staff switch the checkout into the sandbox and blocks coupons while it is on', async () => {
    const sessions: unknown[] = [];
    let testEnabled = false;
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false,
        canTest: true, testConfigured: true, testEnabled,
      } })),
      http.post('/api/checkout/stripe-test-session', async ({ request }) => {
        const body = await request.json();
        sessions.push(body);
        testEnabled = true;
        return HttpResponse.json({ ok: true, data: { enabled: true } });
      }),
    );

    renderCheckout('course-1');

    expect(await screen.findByRole('button', { name: en.checkout.couponReveal })).toBeEnabled();
    await userEvent.click(await screen.findByTestId('checkout-test-mode-switch'));

    expect(await screen.findByTestId('checkout-test-mode-hint')).toHaveTextContent(en.checkout.testModeHint);
    expect(sessions).toEqual([{ enabled: true }]);
    expect(screen.getByTestId('checkout-coupon-blocked')).toHaveTextContent(en.checkout.testModeCouponBlocked);
    expect(screen.getByRole('button', { name: en.checkout.couponReveal })).toBeDisabled();
  });

  it('warns staff when the switch is on without a configured sandbox', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false,
        canTest: true, testConfigured: false, testEnabled: true,
      } })),
    );

    renderCheckout('course-1');

    expect(await screen.findByTestId('checkout-test-mode-hint'))
      .toHaveTextContent(en.checkout.testModeUnavailable);
    expect(screen.getByText(en.checkout.paymentUnavailable)).toBeInTheDocument();
  });

  it('keeps the live success copy when a buyer opens a forged test-purchase return URL', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?status=success&test_purchase=1&session_id=cs_live_example');
    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: en.checkout.successTitle })).toBeInTheDocument();
    expect(screen.getByText(en.checkout.successBody)).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.testPurchase)).not.toBeInTheDocument();
  });

  it('marks the return page as a test purchase for staff of the same tenant', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?status=success&test_purchase=1&session_id=cs_test_example');
    server.use(
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false,
        canTest: true, testConfigured: true, testEnabled: false,
      } })),
      http.get('/api/public/checkout/session-status', () =>
        HttpResponse.json({ ok: true, data: { status: 'paid', mode: 'test', purchaseKind: 'one_time' } })),
    );
    renderCheckout('course-1');

    expect(await screen.findByText(en.checkout.testPurchase)).toBeInTheDocument();
    expect(await screen.findByText(en.checkout.testPurchaseBody)).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.successBody)).not.toBeInTheDocument();
  });

  it('describes a paid return by the confirmed order, not by what the return address claims', async () => {
    window.history.replaceState(
      null,
      '',
      '/checkout/course-1?status=success&test_purchase=1&purchase_kind=subscription&session_id=cs_live_example',
    );
    server.use(
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: false,
        canTest: true, testConfigured: true, testEnabled: false,
      } })),
      http.get('/api/public/checkout/session-status', () =>
        HttpResponse.json({ ok: true, data: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } })),
    );
    renderCheckout('course-1');

    expect(await screen.findByText(en.checkout.successBody)).toBeInTheDocument();
    expect(screen.queryByText(en.checkout.testPurchaseBody)).not.toBeInTheDocument();
    expect(screen.queryByText(en.checkout.subscriptionSuccessBody)).not.toBeInTheDocument();
  });

  it('renders an unavailable offer as a not-found state with an escape action', async () => {
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true } }),
      ),
    );

    renderCheckout('missing-product');

    const heading = await screen.findByRole('heading', { name: en.checkout.unavailableTitle });
    expect(heading.closest('[data-state]')).toHaveAttribute('data-state', 'not-found');
    expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveAttribute('href', '/login');
  });

  it.each([
    ['allowed', '', shopReturnUrl, shopReturnUrl],
    ['unlisted', '', 'https://other.example.test/cart', null],
    ['allowed after cancellation', 'status=cancelled&utm_source=meta&utm_medium=paid&fbclid=X&', shopReturnUrl, shopReturnUrl],
  ])('only links and submits the single-product return address when allowed: %s', async (_label, parameters, requested, accepted) => {
    window.history.replaceState(null, '', `/checkout/course-1?${parameters}return=${encodeURIComponent(requested)}`);
    let payload: unknown;
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true, checkoutReturnOrigins: ['https://shop.example.test'] } }),
      ),
      http.post('/api/public/checkout/session', async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Checkout unavailable' } }, { status: 400 });
      }),
    );
    renderCheckout('course-1');

    if (parameters !== '') {
      expect(await screen.findByRole('heading', { name: en.checkout.cancelledTitle })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: en.checkout.retry }));
      expect(new URLSearchParams(window.location.search).get('return')).toBe(requested);
    }
    expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
    const link = screen.queryByRole('link', { name: en.checkout.backToShop });
    if (accepted === null) {
      expect(link).not.toBeInTheDocument();
    } else {
      expect(link).toBeInstanceOf(HTMLAnchorElement);
      expect(link).toHaveAttribute('href', accepted);
    }
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(payload).toHaveProperty('productId', 'course-1'));
    if (accepted === null) expect(payload).not.toHaveProperty('returnUrl');
    else expect(payload).toHaveProperty('returnUrl', accepted);
    expect(payload).not.toHaveProperty('cancelUrl');
    if (parameters !== '') expect(payload).toHaveProperty('attribution', { utmSource: 'meta', utmMedium: 'paid', fbclid: 'X' });
  });

  it('keeps the coupon code from the cancelled return URL when retrying', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?status=cancelled&code=SAVE&utm_source=meta');
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: true } }),
      ),
    );
    renderCheckout('course-1');

    expect(await screen.findByRole('heading', { name: en.checkout.cancelledTitle })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.checkout.retry }));
    expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
    const retried = new URLSearchParams(window.location.search);
    expect(retried.get('code')).toBe('SAVE');
    expect(retried.get('utm_source')).toBe('meta');
    expect(retried.get('status')).toBeNull();
    expect(screen.getByLabelText(en.checkout.couponLabel)).toHaveValue('SAVE');
  });

  it('blocks payment until the coupon code from the URL has been validated', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?code=save');
    let releaseCoupon = () => {};
    const couponGate = new Promise<void>((resolve) => { releaseCoupon = resolve; });
    let couponRequested = false;
    let payload: unknown;
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false } }),
      ),
      http.post('/api/public/checkout/coupon', async () => {
        couponRequested = true;
        await couponGate;
        return HttpResponse.json({
          ok: true,
          data: {
            recurringDuration: 'first_invoice',
            breakdown: {
              couponId: 'coupon-1', code: 'SAVE', originalCents: 4900, discountCents: 980,
              finalCents: 3920, lowestPriceLast30DaysCents: 4900, currency: 'PLN',
            },
          },
        });
      }),
      http.post('/api/public/checkout/session', async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Checkout unavailable' } }, { status: 400 });
      }),
    );
    renderCheckout('course-1');

    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@together.dev');
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    await waitFor(() => expect(couponRequested).toBe(true));
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    releaseCoupon();
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(textPattern(en.checkout.goToPayment({ price: pln(3920) })));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(payload).toMatchObject({ couponCode: 'save' }));
  });

  it('re-validates the coupon code from the URL after the e-mail changes and keeps payment blocked meanwhile', async () => {
    window.history.replaceState(null, '', '/checkout/course-1?code=save');
    const couponRequests: unknown[] = [];
    let payload: unknown;
    server.use(
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offerBody })),
      http.get('/api/public/payment-config', () =>
        HttpResponse.json({ ok: true, data: { stripeConfigured: true, simulatedPaymentsEnabled: false } }),
      ),
      http.post('/api/public/checkout/coupon', async ({ request }) => {
        couponRequests.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: {
            recurringDuration: 'first_invoice',
            breakdown: {
              couponId: 'coupon-1', code: 'SAVE', originalCents: 4900, discountCents: 980,
              finalCents: 3920, lowestPriceLast30DaysCents: 4900, currency: 'PLN',
            },
          },
        });
      }),
      http.post('/api/public/checkout/session', async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Checkout unavailable' } }, { status: 400 });
      }),
    );
    renderCheckout('course-1');

    const emailField = await screen.findByLabelText(en.checkout.emailLabel);
    await userEvent.type(emailField, 'buyer@together.de');
    await waitFor(() => expect(couponRequests).toMatchObject([{ email: 'buyer@together.de', couponCode: 'save' }]));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
    await userEvent.type(emailField, 'v');
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    await waitFor(() => expect(couponRequests).toMatchObject([{ email: 'buyer@together.de' }, { email: 'buyer@together.dev', couponCode: 'save' }]));
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled());
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(textPattern(en.checkout.goToPayment({ price: pln(3920) })));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(payload).toMatchObject({ email: 'buyer@together.dev', couponCode: 'save' }));
  });
});


it('loads a direct unlisted checkout and enables a free purchase without a payment provider', async () => {
  server.use(
    anonymousMe(),
    http.get('/api/public/offer', ({ request }) => {
      const direct = new URL(request.url).searchParams.get('productRef') === 'course-1';
      return HttpResponse.json({ ok: true, data: {
        ...offerBody, products: direct ? [{ ...offerBody.products[0], priceCents: 0, prices: [{ id: 'price-free', kind: 'one_time', interval: null, amountCents: 0, currency: 'PLN' }] }] : [],
      } });
    }),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: false, simulatedPaymentsEnabled: false,
    } })),
  );
  renderCheckout('course-1');
  expect(await screen.findByRole('heading', { name: 'Intro Course' })).toBeInTheDocument();
  expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
  expect(screen.queryByText(en.checkout.paymentUnavailable)).not.toBeInTheDocument();
});
