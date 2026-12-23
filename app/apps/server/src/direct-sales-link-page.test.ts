import { describe, expect, it, vi } from 'vitest';

import configuration from '../../../vercel.json' with { type: 'json' };
import { directSalesLinkCopyEn } from './direct-sales-link-copy.en.js';
import { directSalesLinkCopyPl } from './direct-sales-link-copy.pl.js';
import { renderDirectSalesLinkPage } from './direct-sales-link-page.js';
import { SOCIAL_CRAWLER_PATTERN } from './social-preview.js';

const page = {
  heading: 'Offer "<name>', description: 'A <bundle>', tenantName: 'Acme',
  faviconUrl: 'https://example.test/favicon.png', canonicalUrl: 'https://example.test/offer/bundle',
  language: 'en' as const, mode: 'live' as const, endpoint: '/api/public/sales-links/bundle/checkout', crawler: false, nonce: 'safe-nonce',
  homeUrl: 'https://example.test/',
};

const fakeDocument = (dataset: Record<string, string | undefined>, status = { textContent: '' }) => {
  const main = { dataset };
  const actions = { hidden: true };
  let retryListener: (() => void) | undefined;
  const retry = { hidden: false, focus: vi.fn(), addEventListener: (_type: string, listener: () => void) => { retryListener = listener; } };
  const document = {
    querySelector: (selector: string) => selector === 'main' ? main
      : selector === '[role="status"]' ? status
        : selector === '[data-error-actions]' ? actions : retry,
  };
  return { document, main, status, actions, retry, clickRetry: () => retryListener?.() };
};

describe('direct sales-link page', () => {
  it('renders checkout branding and escapes interpolated HTML attributes and names', () => {
    const html = renderDirectSalesLinkPage({
      ...page,
      branding: {
        displayName: 'Acme <"Studio">',
        logoUrl: 'https://example.test/logo.png?label="<brand>"&size=2',
        buttonColor: '#123456',
        backgroundColor: '#abcdef',
      },
      tenantName: 'Fallback <"name">',
      endpoint: '/checkout?label="<value>"&source=offer',
      canonicalUrl: 'https://example.test/offer?label="<value>"&source=offer',
      faviconUrl: 'https://example.test/favicon.png?label="<value>"&size=2',
      nonce: 'nonce"<value>',
    });
    expect(html).toContain('<h1>Acme &lt;&quot;Studio&quot;&gt;</h1>');
    expect(html).toContain('<img class="logo" src="https://example.test/logo.png?label=&quot;&lt;brand&gt;&quot;&amp;size=2" alt="">');
    expect(html).toContain('style="--accent: #123456; --background: #abcdef"');
    expect(html).toContain('content="Fallback &lt;&quot;name&quot;&gt;"');
    expect(html).toContain('data-endpoint="/checkout?label=&quot;&lt;value&gt;&quot;&amp;source=offer"');
    expect(html).toContain('href="https://example.test/offer?label=&quot;&lt;value&gt;&quot;&amp;source=offer"');
    expect(html).toContain('href="https://example.test/favicon.png?label=&quot;&lt;value&gt;&quot;&amp;size=2"');
    expect(html).toContain('<script nonce="nonce&quot;&lt;value&gt;">');
    expect(html).not.toContain('<brand>');
    expect(html).not.toContain('<value>');
    expect(html).not.toContain('<"Studio">');
  });

  it('uses the tenant name without a configured logo and supports system color schemes', () => {
    const html = renderDirectSalesLinkPage(page);
    expect(html).toContain('<h1>Acme</h1>');
    expect(html).not.toContain('<img');
    expect(html).toContain('font-family: system-ui');
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain('prefers-reduced-motion: reduce');
    expect(html).toContain('<div class="spinner" aria-hidden="true"></div>');
    expect(html).not.toContain('<strong>TEST</strong>');
    expect(html).not.toContain('name="mode"');
  });

  it.each([
    { language: 'en', copy: directSalesLinkCopyEn },
    { language: 'pl', copy: directSalesLinkCopyPl },
  ] as const)('renders the $language status copy and working fallback form', ({ language, copy }) => {
    const html = renderDirectSalesLinkPage({ ...page, language });
    expect(html).toContain(`<p role="status">${copy.redirecting}</p>`);
    expect(html).toContain(`<form method="post" action="${page.endpoint}"><button type="submit">${copy.continueToPayment}</button></form>`);
  });

  it('posts attribution and redirects to the checkout response URL', async () => {
    const html = renderDirectSalesLinkPage(page);
    const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
    if (script === undefined) throw new Error('Missing checkout script');
    const fake = fakeDocument({ endpoint: page.endpoint, redirecting: directSalesLinkCopyEn.redirecting, temporaryProblem: directSalesLinkCopyEn.temporaryProblem });
    const status = fake.status;
    const replace = vi.fn();
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, data: { url: 'https://example.test/payment' } }) }));
    await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(fake.document, fetch, { replace });
    expect(fake.actions.hidden).toBe(true);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(page.endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"attribution":{}}',
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith('https://example.test/payment');
    expect(status.textContent).toBe(directSalesLinkCopyEn.redirecting);
  });

  it('escapes the return address in both attributes and submits its original text', async () => {
    const returnUrl = 'https://sales.example/offer?section="details"&value=<item>#buy';
    const html = renderDirectSalesLinkPage({ ...page, returnUrl });
    const escaped = 'https://sales.example/offer?section=&quot;details&quot;&amp;value=&lt;item&gt;#buy';
    expect(html).toContain(`data-return-url="${escaped}"`);
    expect(html).toContain(`<input type="hidden" name="returnUrl" value="${escaped}">`);
    expect(html).not.toContain(returnUrl);
    const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
    if (script === undefined) throw new Error('Missing checkout script');
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, data: { url: 'https://example.test/payment' } }) }));
    const replace = vi.fn();
    await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(fakeDocument({ endpoint: page.endpoint, returnUrl }).document, fetch, { replace });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(page.endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attribution: {}, returnUrl }),
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith('https://example.test/payment');
  });

  it('renders crawler metadata without automatic checkout or a spinner', () => {
    const html = renderDirectSalesLinkPage({ ...page, crawler: true });
    expect(html).toContain('property="og:site_name" content="Acme"');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<div class="spinner"');
  });

  it.each(['unavailable', 'soldOut'] as const)('renders the Polish %s state with a way to the workspace home and no checkout actions', (error) => {
    const html = renderDirectSalesLinkPage({ ...page, language: 'pl', error, total: { cents: 9900, currency: 'PLN' } });
    expect(html).toContain('<html lang="pl">');
    expect(directSalesLinkCopyPl[error]).not.toBe(directSalesLinkCopyEn[error]);
    expect(html).toContain(`<p role="status">${directSalesLinkCopyPl[error]}</p>`);
    expect(html).toContain(`<div class="actions"><a href="https://example.test/">${directSalesLinkCopyPl.homeLink}</a></div>`);
    expect(html).not.toContain('class="total"');
    expect(html).not.toContain('class="offer"');
    expect(html).toContain('data-state="error"');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<form');
    const known = renderDirectSalesLinkPage({ ...page, language: 'pl', error, offerKnown: true, total: { cents: 9900, currency: 'PLN' } });
    expect(known).toContain('<p class="offer">Offer &quot;&lt;name&gt;</p>');
    expect(known).not.toContain('class="total"');
  });

  it('names the offer and its total under the workspace name, and hides the total behind an applied coupon', () => {
    const html = renderDirectSalesLinkPage({ ...page, total: { cents: 12_450, currency: 'PLN' } });
    expect(html).toContain('<h1>Acme</h1>\n\n<p class="offer">Offer &quot;&lt;name&gt;</p>\n<p class="total">PLN\u00a0124.50</p>');
    expect(html).toContain(`<div class="actions" data-error-actions hidden><button type="button" data-retry>${directSalesLinkCopyEn.tryAgain}</button><a href="https://example.test/">${directSalesLinkCopyEn.homeLink}</a></div>`);
    const coupon = { couponId: 'coupon', code: 'SAVE', currency: 'PLN', discountCents: 1000, finalCents: 11_450, lowestPriceLast30DaysCents: 12_450, originalCents: 12_450 };
    expect(renderDirectSalesLinkPage({ ...page, total: { cents: 12_450, currency: 'PLN' }, coupon })).not.toContain('class="total"');
  });

  it.each(['validation', 'malformed', 'network'] as const)('renders a %s failure using fallback copy without exposing server or network messages', async (failure) => {
    const html = renderDirectSalesLinkPage({ ...page, language: 'pl' });
    expect(html).toContain(`data-temporary-problem="${directSalesLinkCopyPl.temporaryProblem}"`);
    const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
    if (script === undefined) throw new Error('Missing checkout script');
    const fake = fakeDocument({ endpoint: page.endpoint, redirecting: directSalesLinkCopyPl.redirecting, temporaryProblem: directSalesLinkCopyPl.temporaryProblem });
    const replace = vi.fn();
    let attempts = 0;
    const fetch = vi.fn(async () => {
      attempts += 1;
      if (attempts > 1) return { ok: true, json: async () => ({ ok: true, data: { url: 'https://example.test/payment' } }) };
      if (failure === 'network') throw new Error('Network failure');
      return { ok: false, json: async () => failure === 'malformed' ? null : { ok: false, error: { message: 'Stripe is not configured for this tenant' } } };
    });
    await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(fake.document, fetch, { replace });
    expect(fake.status.textContent).toBe(directSalesLinkCopyPl.temporaryProblem);
    expect(fake.actions.hidden).toBe(false);
    expect(fake.main.dataset['state']).toBe('error');
    expect(fetch).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();

    expect(fake.retry.hidden).toBe(false);
    expect(fake.retry.focus).not.toHaveBeenCalled();

    fake.clickRetry();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('https://example.test/payment'));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fake.actions.hidden).toBe(true);
    expect(fake.status.textContent).toBe(directSalesLinkCopyPl.redirecting);
  });

  it.each([
    ['sold_out', 'soldOut'],
    ['not_found', 'unavailable'],
  ] as const)('shows the real %s cause without a retry when the handoff is refused for good', async (code, key) => {
    const html = renderDirectSalesLinkPage({ ...page, language: 'pl' });
    expect(html).toContain(`data-sold-out="${directSalesLinkCopyPl.soldOut}"`);
    const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
    if (script === undefined) throw new Error('Missing checkout script');
    const fake = fakeDocument({ endpoint: page.endpoint, redirecting: directSalesLinkCopyPl.redirecting, temporaryProblem: directSalesLinkCopyPl.temporaryProblem, soldOut: directSalesLinkCopyPl.soldOut, unavailable: directSalesLinkCopyPl.unavailable });
    const fetch = vi.fn(async () => ({ ok: false, json: async () => ({ ok: false, error: { code, message: 'refused' } }) }));
    await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(fake.document, fetch, { replace: vi.fn() });
    expect(fake.status.textContent).toBe(directSalesLinkCopyPl[key]);
    expect(fake.actions.hidden).toBe(false);
    expect(fake.retry.hidden).toBe(true);
  });

  it('returns focus to Try again when a retried handoff fails again', async () => {
    const html = renderDirectSalesLinkPage(page);
    const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
    if (script === undefined) throw new Error('Missing checkout script');
    const fake = fakeDocument({ endpoint: page.endpoint, redirecting: directSalesLinkCopyEn.redirecting, temporaryProblem: directSalesLinkCopyEn.temporaryProblem });
    const fetch = vi.fn(async () => { throw new Error('Network failure'); });
    await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(fake.document, fetch, { replace: vi.fn() });
    expect(fake.retry.focus).not.toHaveBeenCalled();
    fake.clickRetry();
    await vi.waitFor(() => expect(fake.retry.focus).toHaveBeenCalledOnce());
    expect(fake.status.textContent).toBe(directSalesLinkCopyEn.temporaryProblem);
  });

  it('escapes public metadata and localizes the redirect and form', () => {
    const html = renderDirectSalesLinkPage({ ...page, language: 'pl', mode: 'test' });
    expect(html).toContain('<title>Offer &quot;&lt;name&gt;</title>');
    expect(html).toContain('property="og:description" content="A &lt;bundle&gt;"');
    expect(html).toContain(directSalesLinkCopyPl.redirecting);
    expect(html).toContain(directSalesLinkCopyPl.continueToPayment);
    expect(html).toContain('<strong>TEST</strong>');
    expect(html).toContain('<script nonce="safe-nonce">');
  });

  it('forwards crawlers before offer fallbacks and handoffs before the SPA rewrite', () => {
    const crawlerIndex = configuration.rewrites.findIndex((rewrite) => rewrite.has?.some((condition) => condition.key === 'user-agent'));
    expect(crawlerIndex).toBeGreaterThanOrEqual(0);
    const crawlerRewrite = configuration.rewrites[crawlerIndex];
    expect(crawlerRewrite?.destination).toBe('/api/index');
    const crawlerValue = crawlerRewrite?.has?.find((condition) => condition.key === 'user-agent')?.value;
    expect(crawlerValue).toBe(`.*(${SOCIAL_CRAWLER_PATTERN.source}).*`);
    const offerRewrites = configuration.rewrites.filter((rewrite) => rewrite.source === '/offer/(.*)');
    expect(offerRewrites).toEqual([
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }], destination: '/index.html' },
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'success|cancelled' }], destination: '/index.html' },
      { source: '/offer/(.*)', destination: '/api/index' },
    ]);
    for (const offerRewrite of offerRewrites) {
      expect(configuration.rewrites.indexOf(offerRewrite)).toBeGreaterThan(crawlerIndex);
    }
    const spaIndex = configuration.rewrites.findIndex((rewrite) => rewrite.source === '/(.*)' && rewrite.has === undefined);
    const handoffIndex = configuration.rewrites.findIndex((rewrite) => rewrite.source === '/offer/(.*)' && rewrite.has === undefined);
    expect(spaIndex).toBeGreaterThan(handoffIndex);
    const staticPolicy = configuration.headers.find((header) => header.source.includes('?!api/'));
    expect(staticPolicy?.source).toContain('|offer/');
    const checkoutFormHeaders = staticPolicy?.headers.map((header) => header.key === 'Content-Security-Policy'
      ? { ...header, value: header.value
        .replace("script-src 'self'", "script-src 'self' https://geowidget.inpost.pl https://js.stripe.com https://*.js.stripe.com")
        .replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://geowidget.inpost.pl")
        .replace("connect-src 'self' https:", "connect-src 'self' https: https://api.stripe.com")
        .replace('frame-src https:', 'frame-src https: https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com') }
      : header);
    const notSuccess = [{ type: 'query', key: 'status', value: 'success' }];
    expect(configuration.headers.filter((header) => header.source === '/offer/(.*)')).toEqual([
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }], missing: notSuccess, headers: checkoutFormHeaders },
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'cancelled' }], missing: notSuccess, headers: checkoutFormHeaders },
      {
        source: '/offer/(.*)',
        has: [{ type: 'query', key: 'status', value: 'success' }],
        headers: staticPolicy?.headers.map((header) => header.key === 'Content-Security-Policy'
          ? { ...header, value: header.value.replace("script-src 'self'", "script-src 'self' https://www.googletagmanager.com/gtag/ https://connect.facebook.net") }
          : header),
      },
    ]);
  });
});

it('passes attribution in the script POST and every noscript hidden field', async () => {
  const attribution = { utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'launch', utmContent: 'card', utmTerm: 'guide', fbclid: 'X', gclid: 'G' };
  const html = renderDirectSalesLinkPage({ ...page, attribution });
  for (const [name, value] of [['utm_source', 'meta'], ['utm_medium', 'paid'], ['utm_campaign', 'launch'], ['utm_content', 'card'], ['utm_term', 'guide'], ['fbclid', 'X'], ['gclid', 'G']]) {
    expect(html).toContain(`<input type="hidden" name="${name}" value="${value}">`);
  }
  expect(html).toContain('data-attribution="{&quot;utmSource&quot;:&quot;meta&quot;');
  const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
  if (script === undefined) throw new Error('Missing checkout script');
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, data: { url: 'https://example.test/payment' } }) }));
  await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(
    fakeDocument({ endpoint: page.endpoint, attribution: JSON.stringify(attribution) }).document,
    fetch, { replace: vi.fn() },
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(page.endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attribution }),
  });
});

it('escapes a coupon in the page and noscript form and submits it in JSON', async () => {
  const couponCode = 'SAVE<"&';
  const html = renderDirectSalesLinkPage({ ...page, couponCode, coupon: null });
  expect(html).toContain('data-coupon-code="SAVE&lt;&quot;&amp;"');
  expect(html).toContain('name="couponCode" value="SAVE&lt;&quot;&amp;"');
  expect(html).toContain(directSalesLinkCopyEn.couponUnavailable);
  expect(html).not.toContain('Lowest price in the last 30 days');
  const script = html.match(/<script nonce="safe-nonce">([\s\S]*?)<\/script>/)?.[1];
  if (script === undefined) throw new Error('Missing checkout script');
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, data: { url: 'https://example.test/payment' } }) }));
  const replace = vi.fn();
  await new Function('document', 'fetch', 'location', `return ${script.trim()}`)(
    fakeDocument({ endpoint: page.endpoint, couponCode }).document,
    fetch, { replace },
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(page.endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ couponCode, attribution: {} }),
  });
  expect(replace).toHaveBeenCalledExactlyOnceWith('https://example.test/payment');
});

it.each([
  { language: 'en', copy: directSalesLinkCopyEn },
  { language: 'pl', copy: directSalesLinkCopyPl },
] as const)('renders the validated discount and final amount in $language', ({ language, copy }) => {
  const format = (cents: number) => new Intl.NumberFormat(language, { style: 'currency', currency: 'PLN', minimumFractionDigits: 0 }).format(cents / 100);
  const html = renderDirectSalesLinkPage({ ...page, language, couponCode: 'SAVE', coupon: {
    couponId: 'coupon', code: 'SAVE', originalCents: 15900, discountCents: 6000, finalCents: 9900, lowestPriceLast30DaysCents: 15900, currency: 'PLN',
  } });
  expect(html).toContain(copy.couponApplied('SAVE', format(6000), format(9900)));
  expect(html).toContain(copy.couponLowestPrice(format(15900)));
  expect(html).not.toContain(copy.couponUnavailable);
});
