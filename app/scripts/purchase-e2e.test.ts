import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH } from '#adapters/auth/create-auth.js';

import oldApiAddressPaid from '#adapters/payment/fixtures/checkout-completed-2020-03-02-address-paid.json' with { type: 'json' };
import oldApiLockerFree from '#adapters/payment/fixtures/checkout-completed-2020-03-02-locker-free.json' with { type: 'json' };
import cloverAddressPaid from '#adapters/payment/fixtures/checkout-completed-2025-09-30-address-paid.json' with { type: 'json' };
import cloverLockerFree from '#adapters/payment/fixtures/checkout-completed-2025-09-30-locker-free.json' with { type: 'json' };
import { createStripePaymentProvider } from '#adapters/payment/stripe.js';
import { API_KEY_HEADER, API_PATHS, healthOutputSchema, PURCHASE_SMOKE_ROUTES } from '#core/contract/index.js';
import { DEMO_SEED_PASSWORD, err, internal, PURCHASE_SMOKE_PHONE, orderSchema, purchaseSmokeCheckoutSchema, purchaseSmokeResultSchema, purchaseSmokeStartSchema, SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_ID, type PurchaseSmokeCheckout, type PurchaseSmokeResult, type PurchaseSmokeScenario } from '#core/domain/index.js';

import {
  assertTargetIdentity,
  FIXTURE,
  productionPurchaseOrigin,
  fixtureTestEndpoints,
  orderProblems,
  PURCHASE_CHECKS,
  purchaseE2eOptionsFromEnv,
  runPurchaseE2e,
  purchaseE2eExitCode,
  purchaseE2eLog,
  type OrderView,
  type PurchaseE2eOptions,
} from './purchase-e2e.js';
import {
  checkoutSessionIdFromUrl,
  confirmParams,
  eventPaymentIntent,
  generateForwardingSecret,
  HOSTED_CHECKOUT_ORIGIN,
  LEGACY_ACCOUNT_API_VERSION,
  listRecentEvents,
  listRecentRefundTotals,
  PurchaseProviderInventoryError,
  PROVIDER_API_ORIGIN,
  replayCheckoutSession,
  TEST_BUYER_ADDRESS,
  webhookSignatureHeader,
  type ProviderCheckoutSession,
} from './purchase-e2e-provider.js';
import { waitForAppCapacity, PurchaseRateLimitError } from './purchase-e2e-app-requests.js';

const PRODUCTION_FINGERPRINT = '0123456789ab';
const STAGING_FINGERPRINT = 'ba9876543210';

const productionEnv = {
  PURCHASE_E2E_PRODUCTION_SHOP_KEY: 'a'.repeat(43),
  PURCHASE_E2E_PRODUCTION_STRIPE_KEY: 'rk_test_production',
  PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY: 'pk_test_production',
  PURCHASE_E2E_RUN_ID: 'production-run-1',
  PRODUCTION_DATABASE_FINGERPRINT: PRODUCTION_FINGERPRINT,
  PURCHASE_E2E_BASE_URL: productionPurchaseOrigin(),
  PURCHASE_E2E_ENVIRONMENT: 'production',
};

const ignoredStaffEnv = {
  PURCHASE_E2E_STAFF_PASSWORD_STAGING: 'unused-staging-password',
  PURCHASE_E2E_STAFF_EMAIL: 'unused-staff@example.test',
  VERCEL_AUTOMATION_BYPASS_SECRET: 'unused-production-bypass',
};

const stagingEnv = {
  STRIPE_TEST_RESTRICTED_KEY_STAGING: 'rk_test_staging',
  STRIPE_TEST_PUBLISHABLE_KEY_STAGING: 'pk_test_staging',
  VERCEL_AUTOMATION_BYPASS_SECRET: 'bypass',
  PRODUCTION_DATABASE_FINGERPRINT: PRODUCTION_FINGERPRINT,
  PURCHASE_E2E_BASE_URL: 'https://acme.staging.togethercommunity.app',
  PURCHASE_E2E_STAGING_HOST: 'acme.staging.togethercommunity.app',
  PURCHASE_E2E_ENVIRONMENT: 'staging',
};


const health = (environment: string, production: boolean, databaseFingerprint = production ? PRODUCTION_FINGERPRINT : STAGING_FINGERPRINT) => ({
  status: 'ok',
  database: 'up',
  version: '0.1.0',
  sha: 'a'.repeat(40),
  environment,
  production,
  commit: 'a'.repeat(40),
  databaseFingerprint,
  expectedMigrations: 82,
  appliedMigrations: 82,
  schemaCurrent: true,
  schemaFingerprint: 'c087b16a6bb6',
  schemaFingerprintMatch: true,
  ksefValidator: 'ok',
});

const meData = {
  tenantAccess: 'staff',
  userId: 'user-1',
  email: SMOKE_TENANT_CREATOR_EMAIL,
  name: 'Acme Creator',
  emailVerified: true,
  tenant: { id: 'tenant-acme', slug: 'acme', name: 'Acme Courses', staffRole: 'owner', memberId: null, banned: false },
};

const options: PurchaseE2eOptions = {
  baseUrl: 'https://acme.staging.togethercommunity.app',
  environment: 'staging',
  stagingHost: 'acme.staging.togethercommunity.app',
  bypassSecret: 'bypass',
  staff: { email: SMOKE_TENANT_CREATOR_EMAIL, password: DEMO_SEED_PASSWORD },
  keys: { restricted: 'rk_test_example', publishable: 'pk_test_example' },
  lockerCode: 'WAW01M',
  runId: 'run-1',
  testOrderCap: 3,
  databaseFingerprint: { expected: STAGING_FINGERPRINT, production: PRODUCTION_FINGERPRINT },
};

const HOST_PROBLEM = 'PURCHASE_E2E_BASE_URL: the base URL must be the https origin of the staging acme fixture workspace';

const lockerOrder: OrderView = {
  id: 'order-1',
  status: 'paid',
  mode: 'test',
  amountCents: FIXTURE.parcelPriceCents + FIXTURE.rateCents,
  salesLinkId: null,
  providerObjectIds: { checkoutSession: 'cs_test_1' },
  lines: [
    { productId: 'product-parcel', productType: 'physical', grossCents: FIXTURE.parcelPriceCents },
    { productId: `shipping:${FIXTURE.rateId}`, productType: 'shipping', grossCents: FIXTURE.rateCents },
  ],
  shipping: { pickupPoint: { code: 'WAW01M' }, address: { country: 'PL' }, phone: '+48500000000' },
};

const lockerExpectation = {
  amountCents: FIXTURE.parcelPriceCents + FIXTURE.rateCents,
  productIds: ['product-parcel'],
  shippingCents: FIXTURE.rateCents,
  rateId: FIXTURE.rateId,
  lockerCode: 'WAW01M',
  salesLinkId: null,
};

const session = (overrides: Partial<ProviderCheckoutSession> = {}): ProviderCheckoutSession => ({
  id: 'cs_test_1',
  livemode: false,
  amount_total: 3799,
  payment_intent: null,
  payment_status: 'unpaid',
  status: 'open',
  ...overrides,
});

const unusedResolver = { resolve: async () => err(internal('unused')) };
const unusedCredentials = { resolver: unusedResolver, workspaceResolver: { scope: 'workspace' as const, ...unusedResolver } };

describe('purchaseE2eOptionsFromEnv', () => {
  it('reads the staging values and defaults the seeded staff account, the locker and the cap', () => {
    expect(purchaseE2eOptionsFromEnv({ ...stagingEnv, PURCHASE_E2E_RUN_ID: 'run-7' })).toMatchObject({
      options: {
        environment: 'staging',
        keys: { restricted: 'rk_test_staging', publishable: 'pk_test_staging' },
        staff: { email: SMOKE_TENANT_CREATOR_EMAIL, password: DEMO_SEED_PASSWORD },
        lockerCode: 'WAW01M',
        runId: 'run-7',
        bypassSecret: 'bypass',
        testOrderCap: 300,
        databaseFingerprint: { expected: null, production: PRODUCTION_FINGERPRINT },
      },
    });
  });

  it('reads only the production configuration and ignores credentials for staff and deployment protection', () => {
    expect(purchaseE2eOptionsFromEnv({ ...stagingEnv, ...productionEnv, ...ignoredStaffEnv })).toEqual({
      options: {
        environment: 'production',
        baseUrl: productionEnv.PURCHASE_E2E_BASE_URL,
        shopKey: productionEnv.PURCHASE_E2E_PRODUCTION_SHOP_KEY,
        keys: { restricted: 'rk_test_production', publishable: 'pk_test_production' },
        databaseFingerprint: { expected: PRODUCTION_FINGERPRINT, production: PRODUCTION_FINGERPRINT },
        runId: 'production-run-1',
      },
    });
  });

  it('refuses production without its own values even when the staging ones are set', () => {
    expect(purchaseE2eOptionsFromEnv({
      ...stagingEnv,
      PURCHASE_E2E_BASE_URL: productionEnv.PURCHASE_E2E_BASE_URL,
      PURCHASE_E2E_ENVIRONMENT: 'production',
    })).toEqual({
      problems: [
        'PURCHASE_E2E_PRODUCTION_SHOP_KEY is not configured',
        'PURCHASE_E2E_PRODUCTION_STRIPE_KEY is not configured',
        'PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY is not configured',
      ],
    });
  });

  it.each([
    'PURCHASE_E2E_PRODUCTION_SHOP_KEY',
    'PURCHASE_E2E_PRODUCTION_STRIPE_KEY',
    'PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY',
    'PURCHASE_E2E_BASE_URL',
    'PRODUCTION_DATABASE_FINGERPRINT',
  ])('refuses missing %s in production', (variable) => {
    expect(purchaseE2eOptionsFromEnv({ ...productionEnv, [variable]: undefined })).toEqual({ problems: [`${variable} is not configured`] });
  });

  it.each([
    ['PURCHASE_E2E_PRODUCTION_SHOP_KEY', 'shop key with spaces', 'must be a shop management key'],
    ['PURCHASE_E2E_PRODUCTION_STRIPE_KEY', 'rk_live_example', 'must be a test-mode key starting with rk_test_'],
    ['PURCHASE_E2E_PRODUCTION_STRIPE_KEY', 'sk_test_example', 'must be a test-mode key starting with rk_test_'],
    ['PURCHASE_E2E_PRODUCTION_STRIPE_KEY', 'rk_test_', 'is not a valid test-mode key'],
    ['PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY', 'pk_live_example', 'must be a test-mode key starting with pk_test_'],
    ['PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY', 'pk_test_ ', 'is not a valid test-mode key'],
    ['PRODUCTION_DATABASE_FINGERPRINT', 'invalid', 'must be a 12-digit hexadecimal fingerprint'],
    ['PURCHASE_E2E_RUN_ID', 'invalid run id', 'must be a purchase smoke run identifier'],
  ])('refuses malformed %s (%s) in production', (variable, value, problem) => {
    expect(purchaseE2eOptionsFromEnv({ ...productionEnv, [variable]: value })).toEqual({ problems: [`${variable} ${problem}`] });
  });

  it('refuses a staging host for production and the production host for staging', () => {
    expect(purchaseE2eOptionsFromEnv({ ...productionEnv, PURCHASE_E2E_BASE_URL: 'https://acme.staging.togethercommunity.app' }))
      .toEqual({ problems: ['PURCHASE_E2E_BASE_URL: the base URL must be the https origin of the production acme fixture workspace'] });
    expect(purchaseE2eOptionsFromEnv({ ...stagingEnv, PURCHASE_E2E_BASE_URL: productionEnv.PURCHASE_E2E_BASE_URL }))
      .toEqual({ problems: [HOST_PROBLEM] });
  });

  it.each([
    ['userinfo', productionEnv.PURCHASE_E2E_BASE_URL.replace('https://', 'https://fixture-user@')],
    ['a query', `${productionEnv.PURCHASE_E2E_BASE_URL}?fixture=true`],
    ['a fragment', `${productionEnv.PURCHASE_E2E_BASE_URL}#fixture`],
    ['a non-default port', `${productionEnv.PURCHASE_E2E_BASE_URL}:8443`],
    ['a non-root path', `${productionEnv.PURCHASE_E2E_BASE_URL}/fixture`],
    ['plain HTTP', productionEnv.PURCHASE_E2E_BASE_URL.replace('https:', 'http:')],
  ])('refuses a production base URL with %s', (_label, baseUrl) => {
    expect(purchaseE2eOptionsFromEnv({ ...productionEnv, PURCHASE_E2E_BASE_URL: baseUrl }))
      .toEqual({ problems: ['PURCHASE_E2E_BASE_URL: the base URL must be the https origin of the production acme fixture workspace'] });
  });

  it('keeps production on the platform domain whatever the domain override says', () => {
    expect(purchaseE2eOptionsFromEnv({ ...productionEnv, PURCHASE_E2E_PLATFORM_DOMAIN: 'example.test', PURCHASE_E2E_BASE_URL: 'https://acme.example.test' }))
      .toEqual({ problems: ['PURCHASE_E2E_BASE_URL: the base URL must be the https origin of the production acme fixture workspace'] });
  });

  it.each([
    ['togethercommunity.app', 'acme.togethercommunity.app'],
    ['other.example.test', 'acme.staging.other.example.test'],
    ['cluster.example.test', 'acme.cluster.example.test'],
    ['example.test', 'acme.togethercommunity.app.example.test'],
    ['nottogethercommunity.app', 'acme.staging.nottogethercommunity.app'],
    ['togethercommunity.app', 'studio.staging.togethercommunity.app'],
    ['togethercommunity.app', 'acme..togethercommunity.app'],
  ])('refuses a staging host outside the platform domain or fixture workspace even when the domain override is %s and the configured host is %s', (domain, host) => {
    expect(purchaseE2eOptionsFromEnv({
      ...stagingEnv,
      PURCHASE_E2E_PLATFORM_DOMAIN: domain,
      PURCHASE_E2E_STAGING_HOST: host,
      PURCHASE_E2E_BASE_URL: `https://${host}`,
    })).toEqual({ problems: [HOST_PROBLEM] });
  });

  it('accepts the configured staging fixture without a deployment bypass', () => {
    const parsed = purchaseE2eOptionsFromEnv({ ...stagingEnv,
      PURCHASE_E2E_STAGING_HOST: 'acme.cluster.togethercommunity.app',
      PURCHASE_E2E_BASE_URL: 'https://acme.cluster.togethercommunity.app',
      VERCEL_AUTOMATION_BYPASS_SECRET: undefined,
    });
    expect(parsed).toMatchObject({ options: { environment: 'staging', bypassSecret: null } });
  });

  it('refuses staging without its keys or configured host', () => {
    expect(purchaseE2eOptionsFromEnv({
      PURCHASE_E2E_BASE_URL: 'https://acme.staging.togethercommunity.app',
      PURCHASE_E2E_ENVIRONMENT: 'staging',
      PRODUCTION_DATABASE_FINGERPRINT: PRODUCTION_FINGERPRINT,
      STRIPE_TEST_RESTRICTED_KEY: 'rk_test_unsuffixed',
    })).toEqual({
      problems: [
        'PURCHASE_E2E_STAGING_HOST is not configured',
        'STRIPE_TEST_RESTRICTED_KEY_STAGING is not configured',
        'STRIPE_TEST_PUBLISHABLE_KEY_STAGING is not configured',
      ],
    });
  });

  it.each([
    ['rk_live_example', 'pk_test_example', 'STRIPE_TEST_RESTRICTED_KEY_STAGING must be a test-mode key starting with rk_test_'],
    ['sk_test_example', 'pk_test_example', 'STRIPE_TEST_RESTRICTED_KEY_STAGING must be a test-mode key starting with rk_test_'],
    ['rk_test_example', 'pk_live_example', 'STRIPE_TEST_PUBLISHABLE_KEY_STAGING must be a test-mode key starting with pk_test_'],
  ])('refuses %s with %s', (restricted, publishable, problem) => {
    expect(purchaseE2eOptionsFromEnv({
      ...stagingEnv,
      STRIPE_TEST_RESTRICTED_KEY_STAGING: restricted,
      STRIPE_TEST_PUBLISHABLE_KEY_STAGING: publishable,
    })).toEqual({ problems: [problem] });
  });

  it.each([
    'https://studio.staging.togethercommunity.app',
    'http://acme.staging.togethercommunity.app',
    'https://acme.staging.other.example.test',
    productionEnv.PURCHASE_E2E_BASE_URL,
    'https://acme.staging.togethercommunity.app:8443',
    'https://acme.staging.togethercommunity.app/path',
  ])('refuses %s', (baseUrl) => {
    expect(purchaseE2eOptionsFromEnv({ ...stagingEnv, PURCHASE_E2E_BASE_URL: baseUrl })).toEqual({ problems: [HOST_PROBLEM] });
  });

  it('refuses a production fingerprint the health endpoint would never report', () => {
    expect(purchaseE2eOptionsFromEnv({ ...stagingEnv, PRODUCTION_DATABASE_FINGERPRINT: ` ${PRODUCTION_FINGERPRINT}` })).toEqual({
      problems: ['PRODUCTION_DATABASE_FINGERPRINT must be a 12-digit hexadecimal fingerprint'],
    });
  });

  it('names every missing input', () => {
    expect(purchaseE2eOptionsFromEnv({ PURCHASE_E2E_ENVIRONMENT: '' })).toEqual({
      problems: [
        'PURCHASE_E2E_ENVIRONMENT must be staging or production',
        'PURCHASE_E2E_BASE_URL is not configured',
        'STRIPE_TEST_RESTRICTED_KEY_STAGING is not configured',
        'STRIPE_TEST_PUBLISHABLE_KEY_STAGING is not configured',
        'PURCHASE_E2E_STAFF_PASSWORD_STAGING is not configured',
        'PRODUCTION_DATABASE_FINGERPRINT is not configured',
      ],
    });
  });
});

describe('forwarded webhook signature', () => {
  it('is accepted by the adapter the webhook route uses, with the secret the run stored', async () => {
    const secret = generateForwardingSecret();
    const payloadRaw = JSON.stringify({ ...oldApiLockerFree, livemode: false });
    const verified = await createStripePaymentProvider(unusedCredentials).verifyWebhookEvent({
      tenantId: 'tenant-a',
      mode: 'test',
      payloadRaw,
      signatureHeader: webhookSignatureHeader(payloadRaw, secret, Math.floor(Date.now() / 1000)),
      webhookSecret: secret,
    });
    expect(verified).toMatchObject({ ok: true, value: { type: 'checkout.session.completed', livemode: false } });
  });

  it('is refused with any other secret', async () => {
    const payloadRaw = JSON.stringify({ ...oldApiLockerFree, livemode: false });
    const verified = await createStripePaymentProvider(unusedCredentials).verifyWebhookEvent({
      tenantId: 'tenant-a',
      mode: 'test',
      payloadRaw,
      signatureHeader: webhookSignatureHeader(payloadRaw, generateForwardingSecret(), Math.floor(Date.now() / 1000)),
      webhookSecret: generateForwardingSecret(),
    });
    expect(verified.ok).toBe(false);
  });
});

describe('listRecentEvents', () => {
  const event = (overrides: Record<string, unknown> = {}) => ({
    id: 'evt_1', object: 'event', type: 'checkout.session.completed', livemode: false, created: 1,
    data: { object: { id: 'cs_test_1', payment_intent: 'pi_1' } }, ...overrides,
  });

  it('asks only for the forwarded types since the run started and keeps the raw event', async () => {
    const urls: URL[] = [];
    const listed = await listRecentEvents(async (input) => {
      urls.push(new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url));
      return new Response(JSON.stringify({ object: 'list', data: [event()], has_more: false }), { status: 200 });
    }, 'rk_test_example', 1_795_000_000);
    expect([0, 1, 2].map((index) => urls[0]?.searchParams.get(`types[${String(index)}]`)))
      .toEqual(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'charge.refunded']);
    expect(urls[0]?.searchParams.get('created[gte]')).toBe('1795000000');
    expect(listed[0]?.raw).toEqual(event());
    expect(listed[0] === undefined ? null : eventPaymentIntent(listed[0].event)).toBe('pi_1');
  });

  it('pages past a full first page of events', async () => {
    const cursors: Array<string | null> = [];
    const listed = await listRecentEvents(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      cursors.push(url.searchParams.get('starting_after'));
      const data = cursors.length === 1 ? [event({ id: 'evt_a' }), event({ id: 'evt_b' })] : [event({ id: 'evt_c' })];
      return new Response(JSON.stringify({ object: 'list', data, has_more: cursors.length === 1 }), { status: 200 });
    }, 'rk_test_example', 1);
    expect(cursors).toEqual([null, 'evt_b']);
    expect(listed.map(({ event: listedEvent }) => listedEvent.id)).toEqual(['evt_a', 'evt_b', 'evt_c']);
  });

  it('refuses an unbounded event history', async () => {
    let calls = 0;
    await expect(listRecentEvents(async () => {
      calls += 1;
      return new Response(JSON.stringify({ object: 'list', data: [event({ id: `evt_${String(calls)}` })], has_more: true }), { status: 200 });
    }, 'rk_test_example', 1)).rejects.toThrow('more than 10 pages');
    expect(calls).toBe(10);
  });

  it('stops on a live-mode event', async () => {
    await expect(listRecentEvents(
      async () => new Response(JSON.stringify({ object: 'list', data: [event({ livemode: true })], has_more: false }), { status: 200 }),
      'rk_test_example',
      1,
    )).rejects.toThrow();
  });
});

describe('checkoutSessionIdFromUrl', () => {
  it('matches only the exact test-mode webhook endpoint of the fixture workspace', () => {
    const origin = 'https://acme.staging.togethercommunity.app';
    const path = API_PATHS.stripeWebhook.replace(':tenantId', SMOKE_TENANT_ID);
    const endpoints = [
      `${origin}${path}?mode=test`,
      `${origin}${path}-old?mode=test`,
      `${origin}${path}/extra?mode=test`,
      `${origin}${path}?mode=test&extra=1`,
      `${origin}${path}?mode=live`,
      `${productionEnv.PURCHASE_E2E_BASE_URL}${path}?mode=test`,
    ].map((url, index) => ({ id: `we_${String(index)}`, url }));
    expect(fixtureTestEndpoints(endpoints, origin).map(({ id }) => id)).toEqual(['we_0']);
  });

  it('reads the test-mode session id from the hosted payment page URL', () => {
    expect(checkoutSessionIdFromUrl(`${HOSTED_CHECKOUT_ORIGIN}/c/pay/cs_test_a1B2c3#fidkdWxOYHwnPyd1blpxYHZxWjA0`)).toBe('cs_test_a1B2c3');
  });

  it.each([
    `${HOSTED_CHECKOUT_ORIGIN}/c/pay/cs_live_a1B2c3`,
    `${productionEnv.PURCHASE_E2E_BASE_URL}/checkout/fake?session=fake_123`,
    'https://checkout.example.test/c/pay/cs_test_a1B2c3',
    `${productionEnv.PURCHASE_E2E_BASE_URL}/offer/x?status=success&session_id=cs_test_a1B2c3`,
  ])('refuses %s', (url) => {
    expect(() => checkoutSessionIdFromUrl(url)).toThrow('not a test-mode payment page');
  });
});

describe('confirmParams', () => {
  const buyer = { ...TEST_BUYER_ADDRESS, email: 'buyer@together.dev' };

  it('confirms a digital session with the card and the amount only', () => {
    expect(confirmParams(session(), 'pm_1', buyer)).toEqual({ payment_method: 'pm_1', expected_amount: '3799' });
  });

  it('adds the delivery address, the rate and the terms when the session collects them', () => {
    expect(confirmParams(session({
      shipping_address_collection: { allowed_countries: ['PL'] },
      shipping_options: [{ shipping_rate: { id: 'shr_1' } }],
      consent_collection: { terms_of_service: 'required' },
    }), 'pm_1', buyer)).toEqual({
      payment_method: 'pm_1',
      expected_amount: '3799',
      'shipping[name]': TEST_BUYER_ADDRESS.name,
      'shipping[address][line1]': TEST_BUYER_ADDRESS.line1,
      'shipping[address][city]': TEST_BUYER_ADDRESS.city,
      'shipping[address][postal_code]': TEST_BUYER_ADDRESS.postalCode,
      'shipping[address][country]': 'PL',
      'shipping[phone]': TEST_BUYER_ADDRESS.phone,
      shipping_rate: 'shr_1',
      'consent[terms_of_service]': 'accepted',
    });
  });
});

describe('assertTargetIdentity', () => {
  const fingerprints = { expected: STAGING_FINGERPRINT, production: PRODUCTION_FINGERPRINT };

  it('accepts the environment and the database the run targets', () => {
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('staging', false)), 'staging', fingerprints); }).not.toThrow();
  });

  it('refuses production when the run targets staging', () => {
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('production', true)), 'staging', fingerprints); }).toThrow('health reports environment "production"');
  });

  it('accepts production only on the pinned production database', () => {
    const production = { expected: PRODUCTION_FINGERPRINT, production: PRODUCTION_FINGERPRINT };
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('production', true)), 'production', production); }).not.toThrow();
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('production', true, 'c0ffee000000')), 'production', production); })
      .toThrow('production answers from database c0ffee000000');
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('production', false)), 'production', production); })
      .toThrow('health reports production=false for a production run');
  });

  it.each([
    [{ database: 'down' }, 'health reported the database down'],
    [{ databaseFingerprint: null }, 'health reported no database fingerprint'],
  ])('refuses production when %j', (override, problem) => {
    const production = { expected: PRODUCTION_FINGERPRINT, production: PRODUCTION_FINGERPRINT };
    const response = healthOutputSchema.parse({ ...health('production', true), ...override });
    expect(() => { assertTargetIdentity(response, 'production', production); }).toThrow(problem);
  });

  it('refuses a staging deployment on the production database', () => {
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('staging', false, PRODUCTION_FINGERPRINT)), 'staging', { expected: null, production: PRODUCTION_FINGERPRINT }); })
      .toThrow('staging answers from the production database');
  });

  it('refuses a database other than the pinned one', () => {
    expect(() => { assertTargetIdentity(healthOutputSchema.parse(health('staging', false, 'c0ffee000000')), 'staging', fingerprints); })
      .toThrow(`expected database fingerprint ${STAGING_FINGERPRINT}, received c0ffee000000`);
  });
});

describe('orderProblems', () => {
  it.each([{ quantity: 2, unitPriceCents: 1250 }, { quantity: 1, unitPriceCents: 2499 }])('checks saved quantities and unit prices %j', (patch) => {
    const order = { ...lockerOrder, lines: lockerOrder.lines?.map((line, index) => index === 0 ? { ...line, ...patch } : { ...line, unitPriceCents: line.grossCents }) };
    expect(orderProblems(order, { ...lockerExpectation, unitPrices: { 'product-parcel': 2500, [`shipping:${FIXTURE.rateId}`]: 1299 } }))
      .toContain('saved quantities or unit prices do not match the purchase fixture');
  });

  it('accepts a paid test order with its parcel-locker line', () => {
    expect(orderProblems(lockerOrder, lockerExpectation)).toEqual([]);
  });

  it('reports an order the webhook recorded without its delivery fee', () => {
    expect(orderProblems({
      ...lockerOrder,
      amountCents: FIXTURE.parcelPriceCents,
      lines: lockerOrder.lines?.slice(0, 1),
    }, lockerExpectation)).toEqual([
      `amount ${String(FIXTURE.parcelPriceCents)}, expected ${String(lockerExpectation.amountCents)}`,
      `shipping line [], expected one shipping:${FIXTURE.rateId} line of ${String(FIXTURE.rateCents)}`,
    ]);
  });

  it('accepts a paid courier order with its address and no locker', () => {
    expect(orderProblems({
      ...lockerOrder,
      amountCents: FIXTURE.parcelPriceCents + FIXTURE.courierRateCents,
      lines: [
        { productId: 'product-parcel', productType: 'physical', grossCents: FIXTURE.parcelPriceCents },
        { productId: `shipping:${FIXTURE.courierRateId}`, productType: 'shipping', grossCents: FIXTURE.courierRateCents },
      ],
      shipping: { pickupPoint: null, address: { country: 'PL' }, phone: '+48500000000' },
    }, {
      ...lockerExpectation,
      amountCents: FIXTURE.parcelPriceCents + FIXTURE.courierRateCents,
      shippingCents: FIXTURE.courierRateCents,
      rateId: FIXTURE.courierRateId,
      lockerCode: null,
    })).toEqual([]);
  });

  it('reports a different delivery phone without logging the number', () => {
    expect(orderProblems({
      ...lockerOrder,
      shipping: { pickupPoint: { code: 'WAW01M' }, address: { country: 'PL' }, phone: TEST_BUYER_ADDRESS.phone },
    }, lockerExpectation)).toEqual(['delivery phone does not match the purchase fixture']);
  });

  it('reports a live or unpaid order', () => {
    expect(orderProblems({ ...lockerOrder, mode: 'live', status: 'failed' }, lockerExpectation)).toEqual([
      'mode live, expected test',
      'status failed, expected paid',
    ]);
  });

  it('reports delivery on a digital order', () => {
    expect(orderProblems(lockerOrder, { ...lockerExpectation, productIds: ['product-parcel'], shippingCents: null, rateId: null, lockerCode: null })).toEqual([
      'a digital order carries delivery',
    ]);
  });
});

describe('replayCheckoutSession', () => {
  it.each([
    ['2020-03-02', oldApiAddressPaid, 9519, 1599],
    ['2025-09-30.clover', cloverAddressPaid, 9519, 1599],
    ['2020-03-02', oldApiLockerFree, 8800, 0],
    ['2025-09-30.clover', cloverLockerFree, 8800, 0],
  ])('reads the delivery and its fee from a recorded %s session', async (version, event, amountTotalCents, shippingCostCents) => {
    await expect(replayCheckoutSession(event.data.object, version, {
      tenantId: 'tenant-a',
      amountTotalCents,
      shippingCostCents,
      shippingCountry: 'PL',
    })).resolves.toEqual([]);
  });

  it('reports a session whose delivery fee the parse cannot find', async () => {
    const withoutTotals = Object.fromEntries(Object.entries(oldApiAddressPaid.data.object).filter(([key]) => key !== 'total_details'));
    await expect(replayCheckoutSession(withoutTotals, '2020-03-02', {
      tenantId: 'tenant-a',
      amountTotalCents: 9519,
      shippingCostCents: 1599,
      shippingCountry: 'PL',
    })).resolves.toEqual(['2020-03-02: shipping cost null instead of 1599']);
  });
});

const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

const stagingFixturePrerequisites = (settings: unknown, checkedAt: string) => {
  const stripeWebhookUrl = `${options.baseUrl}/api/webhooks/stripe/${SMOKE_TENANT_ID}?mode=test`;
  return new Map<string, unknown>([
    [`GET ${API_PATHS.health}`, health('staging', false)],
    [`GET ${API_PATHS.me}`, meData],
    [`GET ${API_PATHS.orders}`, { orders: [], total: 0, page: 1, pageSize: 100 }],
    [`GET ${API_PATHS.tenantSecrets}`, { secrets: [], stripeMode: null, stripeWebhookUrl, stripeTestLastEventAt: checkedAt }],
    [`POST ${API_PATHS.tenantSecrets}`, { secret: { key: 'stripe.testWebhookSecret', maskedPreview: 'masked', updatedAt: checkedAt } }],
    [`POST ${API_PATHS.stripeConfigure}`, { mode: 'test', webhookUrl: stripeWebhookUrl }],
    [`GET ${API_PATHS.tenantSettings}`, { settings }],
  ]);
};

const stagingSignIn = () => jsonResponse({ token: 'session-token', user: { id: 'user-1' } }, { headers: { 'set-auth-token': 'session-token' } });

const recordingFetch = (answer: (url: URL, init: RequestInit | undefined) => Response) => {
  const calls: Array<{ method: string; url: URL; redirect: RequestRedirect | undefined; init: RequestInit | undefined }> = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push({ method: init?.method ?? 'GET', url, redirect: init?.redirect, init });
    return answer(url, init);
  };
  return { calls, request };
};

describe('runPurchaseE2e', () => {
  it.each([
    ['the production host', { baseUrl: productionEnv.PURCHASE_E2E_BASE_URL }],
    ['another workspace', { baseUrl: 'https://studio.staging.togethercommunity.app' }],
    ['a live key', { keys: { restricted: 'rk_live_example', publishable: 'pk_test_example' } }],
    ['no production fingerprint', { databaseFingerprint: { expected: null, production: null } }],
    ['a malformed production fingerprint', { databaseFingerprint: { expected: null, production: PRODUCTION_FINGERPRINT.toUpperCase() } }],
  ])('sends no request at all for %s', async (_name, override) => {
    const { calls, request } = recordingFetch(() => jsonResponse({ ok: true, data: health('staging', false) }));
    const result = await runPurchaseE2e({ ...options, ...override }, request);
    expect(result.failing).toEqual(['target-identity']);
    expect(calls).toEqual([]);
  });


  it('writes nothing when the host is not the targeted environment', async () => {
    const { calls, request } = recordingFetch(() => jsonResponse({ ok: true, data: health('production', true) }));
    const result = await runPurchaseE2e(options, request);
    expect(result.failing).toEqual(['target-identity']);
    expect(result.checks.filter((check) => check.status === 'skipped')).toHaveLength(PURCHASE_CHECKS.length - 1);
    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(['GET /api/health']);
  });

  it('writes nothing once the workspace holds the capped number of test orders', async () => {
    const { calls, request } = recordingFetch((url) => {
      if (url.pathname === '/api/health') return jsonResponse({ ok: true, data: health('staging', false) });
      if (url.pathname === BETTER_AUTH_PASSWORD_SIGN_IN_PATH) return jsonResponse({ token: 'session-token', user: { id: 'user-1' } }, { headers: { 'content-type': 'application/json', 'set-auth-token': 'session-token' } });
      if (url.pathname === '/api/me') return jsonResponse({ ok: true, data: meData });
      if (url.pathname === '/api/orders') return jsonResponse({ ok: true, data: { orders: [], total: 3, page: 1, pageSize: 100 } });
      return jsonResponse({ ok: false, error: { code: 'internal', message: `unexpected ${url.pathname}` } }, { status: 500 });
    });
    const result = await runPurchaseE2e(options, request);
    expect(result.checks.slice(0, 3).map((check) => [check.name, check.status])).toEqual([
      ['target-identity', 'ok'],
      ['staff-sign-in', 'ok'],
      ['test-order-cap', 'failed'],
    ]);
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.url.pathname)).toEqual([BETTER_AUTH_PASSWORD_SIGN_IN_PATH]);
    expect(calls.every((call) => call.url.origin !== PROVIDER_API_ORIGIN)).toBe(true);
    expect(calls.every((call) => call.redirect === 'error')).toBe(true);
  });

  it('reports a refused test slot configuration by its code only', async () => {
    const marker = 'rk_test_marker_in_provider_message';
    const { request } = recordingFetch((url, init) => {
      const method = init?.method ?? 'GET';
      if (url.pathname === API_PATHS.health) return jsonResponse({ ok: true, data: health('staging', false) });
      if (url.pathname === BETTER_AUTH_PASSWORD_SIGN_IN_PATH) return jsonResponse({ token: 'session-token', user: { id: 'user-1' } }, { headers: { 'set-auth-token': 'session-token' } });
      if (url.pathname === API_PATHS.me) return jsonResponse({ ok: true, data: meData });
      if (url.pathname === API_PATHS.orders) return jsonResponse({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 100 } });
      if (method === 'GET' && url.pathname === API_PATHS.tenantSecrets) {
        return jsonResponse({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: `${options.baseUrl}/api/webhooks/stripe/${SMOKE_TENANT_ID}?mode=test`, stripeTestLastEventAt: null } });
      }
      if (url.pathname === API_PATHS.stripeConfigure) {
        return jsonResponse({ ok: false, error: { code: 'validation', message: `Invalid API Key provided: ${marker}` } }, { status: 400 });
      }
      throw new Error(`unexpected ${method} ${url.pathname}`);
    });
    const result = await runPurchaseE2e({ ...options, testOrderCap: 4 }, request);
    expect(result.checks.find(({ name }) => name === 'test-slot-configure')).toMatchObject({ status: 'failed', detail: 'test slot configuration failed with validation' });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it.each(['historic-dpd', FIXTURE.rateId])('does not write fixture settings with an unsupported saved shipping rate (%s)', async (id) => {
    const settings = { name: 'Acme Courses', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
      { id, label: 'Historic pickup', amountCents: 1599, vatRatePercent: 23, carrier: 'dpd', pickupPoint: 'dpd_pickup', active: true },
    ] };
    const responses = stagingFixturePrerequisites(settings, '2026-11-25T12:00:00.000Z');
    const { calls, request } = recordingFetch((url, init) => {
      if (url.pathname === BETTER_AUTH_PASSWORD_SIGN_IN_PATH) return stagingSignIn();
      const method = init?.method ?? 'GET';
      const data = responses.get(`${method} ${url.pathname}`);
      if (data !== undefined) return jsonResponse({ ok: true, data });
      throw new Error(`unexpected ${method} ${url.pathname}`);
    });
    const result = await runPurchaseE2e({ ...options, testOrderCap: 4 }, request, scriptedTiming());
    expect(result.failing).toEqual(['fixtures']);
    expect(result.checks.find(({ name }) => name === 'fixtures')).toMatchObject({
      status: 'failed', detail: 'Purchase fixture requires all saved shipping rates to be supported by settings writes',
    });
    expect(calls.at(-1)).toMatchObject({ method: 'GET', url: new URL(API_PATHS.tenantSettings, options.baseUrl) });
    expect(calls.some(({ method, url }) => method === 'POST' && url.pathname === API_PATHS.tenantSettingsUpdate)).toBe(false);
  });

  it('preserves supported rates and sends the fixture phone only on physical staging checkouts', async () => {
    const createdAt = '2026-11-25T12:00:00.000Z';
    const parcelId = 'product-parcel';
    const salesLinkId = 'bundle-1';
    const product = {
      id: parcelId, tenantId: SMOKE_TENANT_ID, type: 'physical', slug: FIXTURE.parcelSlug, title: FIXTURE.parcelTitle,
      description: '', coverUrl: null, priceCents: FIXTURE.parcelPriceCents, currency: 'PLN', published: true,
      deliveryMethod: 'shipping', accessItems: [], legacyId: null, vatRate: 23, createdAt,
    };
    const savedRate = { id: 'existing', label: 'Existing courier', amountCents: 1599, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true };
    const settings = { name: 'Acme Courses', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [savedRate] };
    const responses = new Map<string, unknown>([
      ...stagingFixturePrerequisites(settings, createdAt),
      [`POST ${API_PATHS.tenantSettingsUpdate}`, { settings }],
      [`GET ${API_PATHS.products}`, { products: [product, { ...product, id: FIXTURE.digitalProductId, type: 'course', slug: 'fixture-course' }] }],
      [`GET ${API_PATHS.productPrices.replace(':productId', parcelId)}`, { prices: [{
        id: 'price-1', tenantId: SMOKE_TENANT_ID, productId: parcelId, kind: 'one_time', interval: null,
        amountCents: FIXTURE.parcelPriceCents, currency: 'PLN', active: true, createdAt,
      }] }],
      [`GET ${API_PATHS.productStock.replace(':productId', parcelId)}`, { stock: {
        productId: parcelId, onHand: 10, reserved: 0, lowStockThreshold: null, lowStockNotifiedAt: null,
        updatedAt: createdAt, available: 10, low: false, soldOut: false,
      } }],
      [`GET ${API_PATHS.listSalesLinks}`, { salesLinks: [{
        id: salesLinkId, tenantId: SMOKE_TENANT_ID, slug: FIXTURE.bundleSlug, title: 'Bundle', heading: 'Bundle',
        productIds: [parcelId, FIXTURE.digitalProductId], active: true, revision: 1, createdAt, updatedAt: createdAt,
      }] }],
    ]);
    const refusal = 'Test checkout requires a paid price without a coupon';
    const checkoutBodies: unknown[] = [];
    const { calls, request } = recordingFetch((url, init) => {
      const method = init?.method ?? 'GET';
      if (url.pathname === BETTER_AUTH_PASSWORD_SIGN_IN_PATH) return stagingSignIn();
      if (method === 'POST' && url.pathname === API_PATHS.stripeTestSession) {
        return jsonResponse({ ok: true, data: { enabled: true } }, { headers: { 'set-cookie': 'together_stripe_test=enabled' } });
      }
      if (method === 'POST' && url.pathname === API_PATHS.checkoutSession) {
        checkoutBodies.push(JSON.parse(String(init?.body)));
        const message = checkoutBodies.length === 1 ? refusal : 'Stop before payment rk_test_marker_in_checkout_message';
        return jsonResponse({ ok: false, error: { code: /daily checkout limit|test order cap/.test(message) ? 'rate_limited' : 'validation', message } }, { status: /daily checkout limit|test order cap/.test(message) ? 429 : 400 });
      }
      const data = responses.get(`${method} ${url.pathname}`);
      if (data !== undefined) return jsonResponse({ ok: true, data });
      throw new Error(`unexpected ${method} ${url.pathname}`);
    });
    const result = await runPurchaseE2e({ ...options, testOrderCap: 4 }, request, scriptedTiming());
    expect(result.checks.find(({ name }) => name === 'fixtures')).toMatchObject({ status: 'ok' });
    const update = calls.find(({ method, url }) => method === 'POST' && url.pathname === API_PATHS.tenantSettingsUpdate);
    expect(JSON.parse(String(update?.init?.body))).toMatchObject({
      shippingRates: [savedRate, { id: FIXTURE.rateId }, { id: FIXTURE.courierRateId }],
    });
    expect(result.checks.find(({ name }) => name === 'coupon-refused-in-test-mode')).toMatchObject({ status: 'ok' });
    const lockerShipping = { rateId: FIXTURE.rateId, phone: PURCHASE_SMOKE_PHONE, pickupPoint: { provider: 'inpost', code: options.lockerCode } };
    expect(checkoutBodies).toMatchObject([
      { productId: FIXTURE.digitalProductId, couponCode: 'PURCHASE-E2E' },
      { productId: FIXTURE.digitalProductId },
      { productId: parcelId, shipping: lockerShipping },
      { productId: parcelId, shipping: { rateId: FIXTURE.courierRateId, phone: PURCHASE_SMOKE_PHONE } },
      { productId: parcelId, salesLinkId, shipping: lockerShipping },
    ]);
    expect(checkoutBodies[1]).not.toHaveProperty('shipping');
    expect(result.checks.find(({ name }) => name === 'digital-purchase')).toMatchObject({ status: 'failed', detail: 'checkout failed with validation' });
    expect(JSON.stringify(result)).not.toContain('rk_test_marker_in_checkout_message');
  });
});

const productionOptions = () => {
  const parsed = purchaseE2eOptionsFromEnv({ ...stagingEnv, ...productionEnv, ...ignoredStaffEnv });
  if ('problems' in parsed || parsed.options.environment !== 'production') throw new Error('invalid fake production configuration');
  return parsed.options;
};

const scriptedTiming = () => {
  let now = Date.parse('2026-11-25T12:00:00.000Z');
  return {
    pollIntervalMs: 10,
    webhookTimeoutMs: 20,
    refundTimeoutMs: 20,
    now: () => now,
    wait: async (ms: number) => { now += ms; },
  };
};

const productionScenarios = ([
  { scenario: 'digital-course', index: 1, amount: 9900 },
  { scenario: 'parcel-courier', index: 2, amount: 4099 },
  { scenario: 'parcel-locker', index: 3, amount: 3799 },
  { scenario: 'bundle-locker', index: 4, amount: 13699 },
] as const).map(({ scenario, index, amount }) => ({
  scenario,
  amount,
  sessionId: `cs_test_${String(index)}`,
  reference: `00000000-0000-4000-8000-00000000000${String(index)}`,
  paymentIntent: `pi_${String(index)}`,
  eventId: `evt_checkout_${String(index)}`,
}));

const productionResult = (data: Omit<PurchaseSmokeResult, 'paid' | 'refundState' | 'courseAccess' | 'refundedAmountCents'> &
  Partial<Pick<PurchaseSmokeResult, 'courseAccess' | 'refundedAmountCents'>>, corruptRefundReceipt = false): PurchaseSmokeResult => {
  const status = data.order === null ? null : orderSchema.shape.status.parse(data.order.status);
  const paid = ['paid', 'partially_refunded', 'refunded'].includes(status ?? '');
  if (status === 'partially_refunded' && !corruptRefundReceipt && !data.receipts.some((receipt) => receipt.type === 'charge.refunded' && (receipt.refundedAmountCents ?? 0) > 0)) throw new Error('Partially refunded fixture requires a refund receipt');
  const retaining = data.courseAccess?.retainedByOtherOrder ?? false;
  const courseAccess = data.order === null || data.scenario !== 'digital-course' ? null : {
    productId: 'product-acme-purchase-course', courseId: 'course-acme-purchase', linkedToOrder: paid,
    active: paid && (status !== 'refunded' || retaining), retainedByOtherOrder: retaining,
    ...data.courseAccess,
    ...(!paid ? { active: false, linkedToOrder: false } : {}),
  };
  return { ...data, courseAccess, paid,
    refundedAmountCents: Math.max(0, ...data.receipts.map(({ refundedAmountCents }) => refundedAmountCents ?? 0)),
    refundState: status === 'refunded' ? 'full' : status === 'partially_refunded' ? 'partial' : 'none',
  };
};

const withProductionOrder = async (response: Response, status: z.output<typeof orderSchema>['status'] | null): Promise<Response> => {
  const body = z.object({ ok: z.literal(true), data: purchaseSmokeResultSchema }).parse(await response.json());
  const data = body.data;
  if (status !== null && data.order === null) throw new Error('Missing fixture order');
  const receipts = status === 'pending' ? [] : status === 'paid' ? data.receipts.filter(({ type }) => type !== 'charge.refunded')
    : status === 'refunded' ? [...data.receipts.filter(({ type }) => type !== 'charge.refunded'), {
      eventId: 'evt_full_refund', type: 'charge.refunded' as const, apiVersion: '2025-09-30.clover', appliedAt: '2026-11-25T12:00:02.000Z',
      refundedAmountCents: data.order?.amountCents ?? data.refundedAmountCents,
    }] : data.receipts;
  return jsonResponse({ ok: true, data: productionResult({ ...data, receipts,
    order: status === null || data.order === null ? null : { ...data.order, status },
    courseAccess: data.courseAccess === null ? null : { ...data.courseAccess,
      linkedToOrder: status !== 'pending', active: status !== 'pending' && (status !== 'refunded' || data.courseAccess.retainedByOtherOrder),
    },
  }) });
};

interface FakeProductionOverrides {
  orderPatch?: Record<string, unknown>;
  courseAccessPatch?: Record<string, unknown>;
  accessSurvivesCleanup?: boolean;
  accessRevokedWithOtherOrder?: boolean;
  noCheckoutReceipt?: PurchaseSmokeScenario;
  wrongCheckoutEvent?: PurchaseSmokeScenario;
  noReceiptVersion?: PurchaseSmokeScenario;
  settledLater?: PurchaseSmokeScenario;
  receiptOnUnpaidCompletion?: boolean;
  onlyUnpaidCompletion?: PurchaseSmokeScenario;
  publicStatusStaysPending?: PurchaseSmokeScenario;
  ownStatusStaysUnpaid?: PurchaseSmokeScenario;
  publicPaidIdentity?: Partial<{ mode: 'live' | 'test'; purchaseKind: 'one_time' | 'subscription'; clientReference: string }>;
  missingPublicPaidIdentity?: boolean;
  wrongResultIdentity?: Partial<Pick<PurchaseSmokeCheckout, 'runId' | 'scenario' | 'reference' | 'sessionId'>>;
  startSessionOverride?: Pick<PurchaseSmokeCheckout, 'scenario' | 'sessionId'>;
  fixtureEndpointCount?: number;
  moreEndpoints?: boolean;
  endpointVersion?: string | null;
  noRefundReceipt?: boolean;
  noEventPaymentIntent?: PurchaseSmokeScenario;
  wrongRefundPaymentIntent?: boolean;
  pendingWebhooks?: number;
}

const productionFetch = (overrides: FakeProductionOverrides = {}) => {
  const confirmed = new Set<string>();
  const refunds = new Map<string, number>();
  const publicReads = new Map<string, number>();
  const refundReads = new Map<string, number>();
  const okResponse = (data: unknown) => jsonResponse({ ok: true, data });
  const receipt = (eventId: string, type: PurchaseSmokeResult['receipts'][number]['type'], apiVersion: string | null, refundedAmountCents: number | null = null) =>
    ({ eventId, type, apiVersion, appliedAt: '2026-11-25T12:00:02.000Z', refundedAmountCents });
  const recorded = recordingFetch((url, init) => {
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    if (url.origin === PROVIDER_API_ORIGIN) {
      const credential = headers.get('authorization');
      const expanded = [...url.searchParams.keys(), ...new URLSearchParams(String(init?.body ?? '')).keys()].some((name) => name.startsWith('expand'));
      const allowed = credential === `Bearer ${productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_KEY}`
        ? (method === 'GET' && (/^\/v1\/checkout\/sessions(?:\/cs_test_[A-Za-z0-9]+)?$/.test(url.pathname)
          || ['/v1/events', '/v1/webhook_endpoints', '/v1/refunds'].includes(url.pathname))) || (method === 'POST' && url.pathname === '/v1/refunds')
        : credential === `Bearer ${productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY}` &&
          ((method === 'POST' && url.pathname === '/v1/payment_methods') || (method === 'GET' && /^\/v1\/payment_pages\/cs_test_[A-Za-z0-9]+$/.test(url.pathname))
            || (method === 'POST' && /^\/v1\/payment_pages\/cs_test_[A-Za-z0-9]+\/confirm$/.test(url.pathname)));
      if (!allowed || expanded) return jsonResponse({ error: { message: 'Permission denied' } }, { status: 403 });
    }
    if (url.origin === productionEnv.PURCHASE_E2E_BASE_URL) {
      if (url.pathname === API_PATHS.health) return okResponse(health('production', true));
      if (url.pathname.endsWith('/00000000-0000-4000-8000-000000000000/result')) return jsonResponse({ ok: false, error: { code: 'not_found', message: 'not found' } }, { status: 404 });
      if (method === 'POST' && url.pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        const started = purchaseSmokeStartSchema.parse(JSON.parse(String(init?.body)));
        const selected = productionScenarios.find(({ scenario }) => scenario === started.scenario);
        if (selected === undefined) throw new Error('unexpected scenario');
        const sessionId = overrides.startSessionOverride?.scenario === started.scenario ? overrides.startSessionOverride.sessionId : selected.sessionId;
        return okResponse({ ...started, reference: selected.reference, sessionId, url: `${HOSTED_CHECKOUT_ORIGIN}/c/pay/${sessionId}` });
      }
      const scenario = productionScenarios.find(({ reference, sessionId }) =>
        url.pathname === PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', reference) ||
        (url.pathname === API_PATHS.publicCheckoutSessionStatus && url.searchParams.get('session_id') === sessionId));
      if (method === 'GET' && scenario !== undefined) {
        const { sessionId, reference, eventId } = scenario;
        const paid = confirmed.has(sessionId);
        if (url.pathname === API_PATHS.publicCheckoutSessionStatus) {
          const count = (publicReads.get(sessionId) ?? 0) + 1;
          publicReads.set(sessionId, count);
          const status = paid && count > 1 && scenario.scenario !== overrides.publicStatusStaysPending ? 'paid' : 'pending';
          return okResponse({ status, ...(status !== 'paid' || overrides.missingPublicPaidIdentity === true ? {}
            : { mode: 'test', purchaseKind: 'one_time', clientReference: reference, ...overrides.publicPaidIdentity }) });
        }
        const refunded = refunds.get(sessionId) ?? 0;
        const count = (refundReads.get(sessionId) ?? 0) + 1;
        if (refunded > 0) refundReads.set(sessionId, count);
        const reflected = count > 1 ? refunded : 0;
        return okResponse(productionResult({
          runId: productionEnv.PURCHASE_E2E_RUN_ID, scenario: scenario.scenario, reference, sessionId,
          ...(scenario.scenario === 'digital-course' ? overrides.wrongResultIdentity : undefined),
          order: {
            mode: 'test', status: !paid || scenario.scenario === overrides.ownStatusStaysUnpaid ? 'pending' : reflected === scenario.amount ? 'refunded' : reflected > 0 ? 'partially_refunded' : 'paid',
            currency: 'PLN', amountCents: scenario.amount,
            salesLinkId: scenario.scenario === 'bundle-locker' ? 'sales-link-acme-purchase-bundle' : null,
            lines: [
              ...(scenario.scenario === 'digital-course' || scenario.scenario === 'bundle-locker'
                ? [{ productId: 'product-acme-purchase-course', productType: 'course', quantity: 1, unitPriceCents: 9900, grossCents: 9900 }] : []),
              ...(scenario.scenario !== 'digital-course'
                ? [{ productId: 'product-acme-purchase-parcel', productType: 'physical', quantity: 1, unitPriceCents: 2500, grossCents: 2500 },
                  { productId: `shipping:${scenario.scenario === 'parcel-courier' ? FIXTURE.courierRateId : FIXTURE.rateId}`,
                    productType: 'shipping', quantity: 1, unitPriceCents: scenario.scenario === 'parcel-courier' ? 1599 : 1299,
                    grossCents: scenario.scenario === 'parcel-courier' ? 1599 : 1299 }] : []),
            ],
            shipping: scenario.scenario === 'digital-course' ? null : {
              kind: scenario.scenario === 'parcel-courier' ? 'courier' : 'locker',
              pickupPoint: scenario.scenario === 'parcel-courier' ? null : { code: 'WAW01M' },
              addressMatches: true, phoneMatches: true,
            },
            ...overrides.orderPatch,
          },
          courseAccess: scenario.scenario === 'digital-course' ? {
            productId: 'product-acme-purchase-course', courseId: 'course-acme-purchase', linkedToOrder: true,
            active: overrides.accessSurvivesCleanup === true || reflected < scenario.amount
              || (overrides.accessRevokedWithOtherOrder !== true && confirmed.has('cs_test_4') && (refunds.get('cs_test_4') ?? 0) < 13699),
            retainedByOtherOrder: confirmed.has('cs_test_4') && (refunds.get('cs_test_4') ?? 0) < 13699,
            ...overrides.courseAccessPatch,
          } : null,
          refundedAmountCents: reflected,
          receipts: [
            ...(paid && scenario.scenario !== overrides.ownStatusStaysUnpaid && scenario.scenario !== overrides.noCheckoutReceipt
              ? [scenario.scenario === overrides.settledLater && overrides.receiptOnUnpaidCompletion === true
                ? receipt(`evt_unpaid_${sessionId}`, 'checkout.session.completed', '2025-09-30.clover')
                : receipt(scenario.scenario === overrides.wrongCheckoutEvent ? 'evt_wrong_checkout' : eventId,
                scenario.scenario === overrides.settledLater ? 'checkout.session.async_payment_succeeded' : 'checkout.session.completed',
                scenario.scenario === overrides.noReceiptVersion ? null : '2025-09-30.clover')]
              : []),
            ...(reflected > 0 && overrides.noRefundReceipt !== true
              ? [receipt(`evt_refund_${sessionId}`, 'charge.refunded', '2025-09-30.clover', reflected)]
              : []),
          ],
        }, overrides.noRefundReceipt === true));
      }
    }
    if (url.origin === PROVIDER_API_ORIGIN) {
      if (method === 'GET' && url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: productionScenarios.filter(({ sessionId }) => confirmed.has(sessionId)).map((scenario) => ({
        id: scenario.sessionId, created: Date.parse('2026-11-25T12:00:00.000Z') / 1000, livemode: false, amount_total: scenario.amount, payment_intent: scenario.paymentIntent, payment_status: 'paid',
        metadata: { tenantId: SMOKE_TENANT_ID, purchaseSmokeReference: scenario.reference },
      })), has_more: false });
      if (method === 'GET' && url.pathname === '/v1/refunds') {
        if (url.searchParams.has('created[gte]')) return jsonResponse({ data: productionScenarios.flatMap((scenario) => {
          const amount = refunds.get(scenario.sessionId) ?? 0;
          return amount === 0 ? [] : [{ id: `re_existing${scenario.sessionId}`, amount, status: 'succeeded', payment_intent: scenario.paymentIntent }];
        }), has_more: false });
        const scenario = productionScenarios.find(({ paymentIntent }) => paymentIntent === url.searchParams.get('payment_intent'));
        if (scenario === undefined) throw new Error('unknown refund query');
        const amount = refunds.get(scenario.sessionId) ?? 0;
        return jsonResponse({ data: amount === 0 ? [] : [{ id: 're_existing', amount, status: 'succeeded', payment_intent: scenario.paymentIntent }], has_more: false });
      }
      if (method === 'POST' && url.pathname === '/v1/payment_methods') return jsonResponse({ id: 'pm_fixture' });
      if (method === 'GET' && url.pathname === '/v1/events') {
        const event = (id: string, type: string, scenario: string, sessionId: string, paymentIntent: string, paymentStatus = 'paid') => ({
          id, type, livemode: false, api_version: '2020-03-02',
          pending_webhooks: overrides.pendingWebhooks ?? 5,
          data: { object: {
            id: sessionId, payment_status: paymentStatus,
            ...(scenario === overrides.noEventPaymentIntent ? {} : { payment_intent: paymentIntent }),
          } },
        });
        return jsonResponse({ data: productionScenarios.filter(({ sessionId }) => confirmed.has(sessionId)).flatMap(({ scenario, sessionId, paymentIntent, eventId }) =>
          scenario === overrides.onlyUnpaidCompletion
            ? [event(`evt_unpaid_${sessionId}`, 'checkout.session.completed', scenario, sessionId, paymentIntent, 'unpaid')]
            : scenario === overrides.settledLater
            ? [event(`evt_unpaid_${sessionId}`, 'checkout.session.completed', scenario, sessionId, paymentIntent, 'unpaid'),
              event(eventId, 'checkout.session.async_payment_succeeded', scenario, sessionId, paymentIntent)]
            : [event(eventId, 'checkout.session.completed', scenario, sessionId, paymentIntent)]), has_more: false });
      }
      if (method === 'GET' && url.pathname === '/v1/webhook_endpoints') {
        const webhookPath = API_PATHS.stripeWebhook.replace(':tenantId', SMOKE_TENANT_ID);
        const data = Array.from({ length: overrides.fixtureEndpointCount ?? 1 }, (_entry, index) => ({
          id: `we_production_${String(index)}`, url: `${productionEnv.PURCHASE_E2E_BASE_URL}${webhookPath}?mode=test`,
          api_version: overrides.endpointVersion === undefined ? '2025-09-30.clover' : overrides.endpointVersion, livemode: false,
        }));
        return jsonResponse({ data, has_more: overrides.moreEndpoints === true });
      }
      if (method === 'POST' && url.pathname === '/v1/refunds') {
        const params = new URLSearchParams(String(init?.body));
        const intent = params.get('payment_intent');
        const scenario = productionScenarios.find(({ paymentIntent }) => paymentIntent === intent);
        if (scenario === undefined || !confirmed.has(scenario.sessionId)) throw new Error('refund of an unconfirmed payment');
        const amount = Number(params.get('amount'));
        refunds.set(scenario.sessionId, (refunds.get(scenario.sessionId) ?? 0) + amount);
        return jsonResponse({ id: 're_fixture', amount, payment_intent: intent });
      }
      const scenario = productionScenarios.find(({ sessionId }) => [
        `/v1/checkout/sessions/${sessionId}`, `/v1/payment_pages/${sessionId}`, `/v1/payment_pages/${sessionId}/confirm`,
      ].includes(url.pathname));
      if (scenario !== undefined) {
        const { sessionId, amount, paymentIntent } = scenario;
        if (method === 'POST' && url.pathname.endsWith('/confirm')) {
          confirmed.add(sessionId);
          return jsonResponse({ livemode: false });
        }
        if (method === 'GET' && url.pathname === `/v1/payment_pages/${sessionId}`) return jsonResponse({ livemode: false });
        if (method === 'GET' && url.pathname === `/v1/checkout/sessions/${sessionId}`) {
          const paid = confirmed.has(sessionId);
          const version = headers.get('stripe-version');
          const raw = version === LEGACY_ACCOUNT_API_VERSION ? oldApiAddressPaid.data.object : cloverLockerFree.data.object;
          return jsonResponse({
            ...(version === null ? {} : { ...raw, metadata: { ...raw.metadata, tenantId: SMOKE_TENANT_ID }, total_details: { amount_shipping: FIXTURE.rateCents },
              ...(version === LEGACY_ACCOUNT_API_VERSION ? {} : { shipping_cost: { amount_total: FIXTURE.rateCents } }) }),
            id: sessionId, livemode: false, amount_total: amount, payment_status: paid ? 'paid' : 'unpaid',
            payment_intent: paid ? (overrides.wrongRefundPaymentIntent === true && scenario.scenario === 'digital-course' ? 'pi_other' : paymentIntent) : null,
          });
        }
      }
    }
    throw new Error(`unexpected request: ${method} ${url.href}`);
  });
  return { ...recorded, confirmed, refunds };
};

const historicalRefundReceipt = (amount: number): PurchaseSmokeResult['receipts'] => amount === 0 ? [] : [{
  eventId: 'evt_historical_refund', type: 'charge.refunded', apiVersion: '2025-09-30.clover', appliedAt: '2026-11-25T12:00:02.000Z', refundedAmountCents: amount,
}];

const checkByName = (result: Awaited<ReturnType<typeof runPurchaseE2e>>, name: string) =>
  result.checks.find((check) => check.name === name);

describe('production purchase machine run', () => {
  it('derives normal fixture states from the order and retained receipts', async () => {
    const fake = productionFetch();
    const url = new URL(PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', productionScenarios[0]?.reference ?? ''), productionEnv.PURCHASE_E2E_BASE_URL);
    const read = async () => z.object({ data: purchaseSmokeResultSchema }).parse(await (await fake.request(url)).json()).data;
    expect(await read()).toMatchObject({ paid: false, refundState: 'none', refundedAmountCents: 0, courseAccess: { active: false, linkedToOrder: false } });
    fake.confirmed.add('cs_test_1');
    expect(await read()).toMatchObject({ paid: true, courseAccess: { active: true, linkedToOrder: true } });
    fake.refunds.set('cs_test_1', 9900);
    await read();
    const refunded = await read();
    expect(refunded).toMatchObject({ refundState: 'full', refundedAmountCents: 9900, courseAccess: { active: false, linkedToOrder: true } });
    const absent = z.object({ data: purchaseSmokeResultSchema }).parse(await (await withProductionOrder(jsonResponse({ ok: true, data: refunded }), null)).json()).data;
    expect(absent).toMatchObject({ order: null, courseAccess: null, paid: false, refundState: 'none', refundedAmountCents: 9900 });
    const invalid = productionFetch({ orderPatch: { status: 'invalid' } });
    await expect(invalid.request(url)).rejects.toThrow();
  });

  it('keeps failed orders without access and requires refund evidence for partial states', async () => {
    const fake = productionFetch();
    const reference = productionScenarios[0]?.reference ?? '';
    const response = await fake.request(new URL(PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', reference), productionEnv.PURCHASE_E2E_BASE_URL));
    const data = z.object({ data: purchaseSmokeResultSchema }).parse(await response.json()).data;
    if (data.order === null || data.courseAccess === null) throw new Error('fixture missing');
    const order = data.order;
    const failed = productionResult({ ...data, order: { ...order, status: 'failed' }, courseAccess: { ...data.courseAccess, active: true, linkedToOrder: true } });
    expect(failed).toMatchObject({ paid: false, courseAccess: { active: false, linkedToOrder: false } });
    expect(() => productionResult({ ...data, order: { ...order, status: 'partially_refunded' }, receipts: [] })).toThrow('requires a refund receipt');
    expect(productionResult({ ...data, order: { ...order, status: 'partially_refunded' }, receipts: historicalRefundReceipt(500) }))
      .toMatchObject({ refundState: 'partial', refundedAmountCents: 500 });
  });

  it.each([
    ['GET', '/v1/payment_intents/pi_1', 'restricted'],
    ['POST', '/v1/checkout/sessions', 'restricted'],
    ['GET', '/v1/payment_pages/cs_test_1', 'restricted'],
    ['GET', '/v1/events', 'publishable'],
    ['GET', '/v1/checkout/sessions?expand[]=data.payment_intent.latest_charge', 'restricted'],
  ])('denies provider calls outside existing permissions: %s %s (%s)', async (method, path, kind) => {
    const fake = productionFetch();
    const credential = kind === 'restricted' ? productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_KEY : productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY;
    expect((await fake.request(new URL(path, PROVIDER_API_ORIGIN), { method, headers: { authorization: `Bearer ${credential}` } })).status).toBe(403);
  });

  it.each([401, 403])('classifies denied provider permissions as error with fixed guidance (HTTP %s)', async (status) => {
    for (const [path, method, permission] of [
      ['/v1/checkout/sessions', 'GET', 'Checkout Sessions: Read'],
      ['/v1/events', 'GET', 'Events: Read'],
      ['/v1/webhook_endpoints', 'GET', 'Webhook Endpoints: Read'],
      ['/v1/refunds', 'GET', 'Charges and Refunds: Read'],
      ['/v1/refunds', 'POST', 'Charges and Refunds: Write'],
      ['/v1/payment_methods', 'POST', 'sandbox publishable key payment confirmation'],
    ]) {
      const fake = productionFetch();
      const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === PROVIDER_API_ORIGIN && url.pathname === path && (init?.method ?? 'GET') === method) {
          return jsonResponse({ error: { code: 'private_provider_code', message: 'private_provider_detail' } }, { status });
        }
        return fake.request(input, init);
      }, scriptedTiming());
      expect(result, purchaseE2eLog(result)).toMatchObject({ ok: false, commitStatus: 'error' });
      expect(purchaseE2eLog(result)).toContain(`provider authorization rejected; verify ${permission}`);
      expect(purchaseE2eLog(result)).not.toContain('private_provider');
    }
  });

  it.each([
    { amountCents: 1 }, { currency: 'EUR' }, { salesLinkId: 'other' }, { lines: [] },
    { shipping: { kind: 'locker', pickupPoint: { code: 'OTHER' }, addressMatches: false, phoneMatches: false } },
  ])('rejects saved production order mismatch %j', async (orderPatch) => {
    const { request } = productionFetch({ orderPatch });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(checkByName(result, 'order-content')?.status).toBe('failed');
  });

  it.each([{ linkedToOrder: false }, { active: false }, { productId: 'other' }, { courseId: 'other' }])('rejects missing order-linked access %j', async (courseAccessPatch) => {
    const { request } = productionFetch({ courseAccessPatch });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(checkByName(result, 'course-access')?.status).toBe('failed');
  });

  it('rejects revocation while another paid bundle retains access', async () => {
    const { request } = productionFetch({ accessRevokedWithOtherOrder: true });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(checkByName(result, 'refund-full')?.status).toBe('failed');
  });

  it('rejects access that survives the last refund', async () => {
    const { request } = productionFetch({ accessSurvivesCleanup: true });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(checkByName(result, 'course-access-refunded')?.status).toBe('failed');
  });

  it('runs the four test scenarios, attributes applied receipts and confines all credentials by route and origin', async () => {
    const { calls, request } = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual([]);
    expect(result.checks.map(({ name, status }) => [name, status])).toEqual([
      'target', 'shop-key', 'cleanup-previous', 'preflight', 'key-expiry', ...productionScenarios.flatMap(({ scenario }) => [`start-${scenario}`, `pay-${scenario}`, `paid-${scenario}`]),
      'order-content', 'course-access', 'delivery', 'api-version', 'refund-full', 'refund-partial', 'replay', 'cleanup', 'course-access-refunded', 'target-final',
    ].map((name) => [name, 'ok']));
    expect(checkByName(result, 'delivery')?.detail).toContain('pending_webhooks=5');
    expect(checkByName(result, 'api-version')?.detail).toContain('test endpoint: 2025-09-30.clover; checkout receipts: digital-course: 2025-09-30.clover');
    expect(checkByName(result, 'refund-full')?.detail).toContain('The production refund check proves inbound refund reconciliation (a provider-side refund reaches the order), NOT the staff refund flow.');
    expect(calls.filter(({ url }) => url.pathname === API_PATHS.publicCheckoutSessionStatus)).toHaveLength(8);
    expect(calls.filter(({ method, url }) => method === 'POST' && url.pathname === '/v1/refunds').map(({ init }) => [
      new Headers(init?.headers).get('idempotency-key'), String(init?.body),
    ])).toEqual([
      ['purchase-e2e:production-run-1:digital-course', 'payment_intent=pi_1&amount=9900'],
      ['purchase-e2e:production-run-1:parcel-courier', 'payment_intent=pi_2&amount=500'],
      ['purchase-cleanup:cs_test_2:500', 'payment_intent=pi_2&amount=3599'],
      ['purchase-cleanup:cs_test_3:0', 'payment_intent=pi_3&amount=3799'],
      ['purchase-cleanup:cs_test_4:0', 'payment_intent=pi_4&amount=13699'],
    ]);
    expect(calls.filter(({ url }) => url.pathname === PURCHASE_SMOKE_ROUTES.start.path).map(({ init }) => JSON.parse(String(init?.body))))
      .toEqual(productionScenarios.map(({ scenario }) => ({ runId: productionEnv.PURCHASE_E2E_RUN_ID, scenario })));
    expect(calls.filter(({ url }) => url.pathname.endsWith('/result'))).toHaveLength(19);
    for (const { url, init, redirect } of calls) {
      const headers = new Headers(init?.headers);
      expect(redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      expect(headers.has('cookie')).toBe(false);
      expect(headers.has('x-vercel-protection-bypass')).toBe(false);
      expect(url.pathname).not.toBe(BETTER_AUTH_PASSWORD_SIGN_IN_PATH);
      const sent = `${url.href} ${JSON.stringify([...headers])} ${String(init?.body)}`;
      for (const value of Object.values(ignoredStaffEnv)) expect(sent).not.toContain(value);
      if (url.origin === PROVIDER_API_ORIGIN) {
        expect(sent).not.toContain(productionEnv.PURCHASE_E2E_PRODUCTION_SHOP_KEY);
        const key = url.pathname === '/v1/payment_methods' || url.pathname.startsWith('/v1/payment_pages/')
          ? productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY
          : productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_KEY;
        expect(headers.get('authorization')).toBe(`Bearer ${key}`);
      } else {
        expect(url.origin).toBe(productionEnv.PURCHASE_E2E_BASE_URL);
        expect(sent).not.toContain(productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_KEY);
        expect(sent).not.toContain(productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY);
        expect(headers.has('authorization')).toBe(false);
        const machinePath = url.pathname.endsWith('/00000000-0000-4000-8000-000000000000/result') || url.pathname === PURCHASE_SMOKE_ROUTES.start.path || productionScenarios.some(({ reference }) =>
          url.pathname === PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', reference));
        if (machinePath) expect(headers.get(API_KEY_HEADER)).toBe(productionEnv.PURCHASE_E2E_PRODUCTION_SHOP_KEY);
        else expect(sent).not.toContain(productionEnv.PURCHASE_E2E_PRODUCTION_SHOP_KEY);
      }
    }
  });

  it.each([
    { noCheckoutReceipt: 'digital-course' },
    { wrongCheckoutEvent: 'digital-course' },
    { publicStatusStaysPending: 'digital-course' },
    { ownStatusStaysUnpaid: 'digital-course' },
  ] as const)('fails paid proof when either surface has no valid evidence (%o), even with no pending webhooks', async (overrides) => {
    const { request } = productionFetch({ ...overrides, pendingWebhooks: 0 });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['paid-digital-course']);
    expect(checkByName(result, 'delivery')?.detail).toContain('digital-course: evt_checkout_1 pending_webhooks=0');
    expect(checkByName(result, 'refund-full')?.status).toBe('skipped');
  });

  it.each([
    { runId: 'another-run' },
    { scenario: 'parcel-courier' },
    { reference: '00000000-0000-4000-8000-000000000002' },
    { sessionId: 'cs_test_2' },
  ] as const)('fails paid proof when the own-checkout result changes identity (%o)', async (wrongResultIdentity) => {
    const { request } = productionFetch({ wrongResultIdentity });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['paid-digital-course']);
    expect(checkByName(result, 'paid-digital-course')?.detail).toBe('the purchase smoke result does not belong to this checkout');
    expect(checkByName(result, 'refund-full')?.status).toBe('skipped');
  });

  it.each([
    { publicPaidIdentity: { mode: 'live' } },
    { publicPaidIdentity: { purchaseKind: 'subscription' } },
    { publicPaidIdentity: { clientReference: 'another-purchase-reference' } },
    { missingPublicPaidIdentity: true },
  ] as const)('rejects paid public status without the expected saved purchase identity (%o)', async (overrides) => {
    const fake = productionFetch(overrides);
    const result = await runPurchaseE2e(productionOptions(), fake.request, scriptedTiming());
    expect(result.commitStatus).toBe('failure');
    expect(result.failing).toContain('paid-digital-course');
    expect(checkByName(result, 'paid-digital-course')?.detail).toBe('public paid checkout does not match the test purchase reference and kind');
    expect(checkByName(result, 'refund-full')?.status).toBe('skipped');
    for (const scenario of productionScenarios) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
  });

  it('verifies saved order contents and order-linked access on production', async () => {
    const { request } = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.outcome).toBe('passed');
    expect(checkByName(result, 'order-content')?.status).toBe('ok');
    expect(checkByName(result, 'course-access')?.status).toBe('ok');
    expect(checkByName(result, 'course-access-refunded')?.status).toBe('ok');
  });

  it('refuses a checkout start that reuses the test session from a previous scenario', async () => {
    const { calls, request } = productionFetch({ startSessionOverride: { scenario: 'parcel-courier', sessionId: 'cs_test_1' } });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['start-parcel-courier']);
    expect(checkByName(result, 'start-parcel-courier')?.detail).toBe('the purchase smoke start did not return a distinct test session for this run and scenario');
    expect(checkByName(result, 'pay-parcel-courier')?.status).toBe('skipped');
    expect(checkByName(result, 'paid-parcel-courier')?.status).toBe('skipped');
    expect(calls.filter(({ method, url }) => method === 'POST' && url.pathname === '/v1/payment_pages/cs_test_1/confirm')).toHaveLength(1);
  });

  it.each([0, 2])('fails the API version check when there are %i fixture test endpoints', async (fixtureEndpointCount) => {
    const { request } = productionFetch({ fixtureEndpointCount });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['api-version']);
    expect(checkByName(result, 'api-version')?.detail).toBe('the provider must list exactly one test-mode endpoint of the fixture workspace');
  });

  it('fails the API version check when the provider has more endpoints than one page lists', async () => {
    const { request } = productionFetch({ moreEndpoints: true });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['api-version']);
    expect(checkByName(result, 'api-version')?.detail).toContain('cannot be shown to be unique');
  });

  it.each([null, '2020-03-02'])('rejects an unpinned test endpoint API version (%s)', async (endpointVersion) => {
    const fake = productionFetch({ endpointVersion });
    const result = await runPurchaseE2e(productionOptions(), fake.request, scriptedTiming());
    expect(result.failing).toEqual(['api-version']);
    expect(checkByName(result, 'api-version')?.detail).toBe('the fixture test endpoint does not use the pinned webhook API version');
  });

  it('accepts the receipt of a payment that settled after an unpaid checkout completion', async () => {
    const { request } = productionFetch({ settledLater: 'parcel-courier' });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual([]);
    expect(checkByName(result, 'paid-parcel-courier')?.detail).toBe('public status paid; applied evt_checkout_2');
    expect(checkByName(result, 'refund-partial')?.status).toBe('ok');
  });

  it('refuses a receipt of the unpaid checkout completion as proof of a payment that settled later', async () => {
    const { request } = productionFetch({ settledLater: 'parcel-courier', receiptOnUnpaidCompletion: true });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toContain('paid-parcel-courier');
    expect(checkByName(result, 'paid-parcel-courier')?.detail).toContain('matching checkout receipt=false');
  });

  it('describes delivery from an unpaid checkout completion without taking it as paid proof', async () => {
    const { request } = productionFetch({ onlyUnpaidCompletion: 'digital-course', pendingWebhooks: 0 });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['paid-digital-course']);
    expect(checkByName(result, 'delivery')?.detail).toContain('digital-course: evt_unpaid_cs_test_1 pending_webhooks=0');
    expect(checkByName(result, 'refund-full')?.status).toBe('skipped');
  });

  it('fails the API version check when the app did not record the received version', async () => {
    const { request } = productionFetch({ noReceiptVersion: 'parcel-locker' });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['api-version']);
    expect(checkByName(result, 'api-version')?.detail).toContain('parcel-locker: missing');
  });

  it('fails both refunds when the order shows the correct amounts but has no applied refund receipts', async () => {
    const { request } = productionFetch({ noRefundReceipt: true, pendingWebhooks: 0 });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['refund-full', 'refund-partial']);
    expect(checkByName(result, 'refund-full')?.detail).toContain('state=full, refunded=0, matching refund receipt=false');
    expect(checkByName(result, 'refund-partial')?.detail).toContain('state=partial, refunded=0, matching refund receipt=false');
  });

  it('refuses to refund when the applied checkout event has no payment intent', async () => {
    const { calls, request } = productionFetch({ noEventPaymentIntent: 'digital-course' });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['refund-full']);
    expect(checkByName(result, 'refund-full')?.detail).toBe('the checkout event for cs_test_1 names no payment intent');
    expect(calls.filter(({ method, url }) => method === 'POST' && url.pathname === '/v1/refunds').map(({ init }) => String(init?.body)))
      .toEqual(['payment_intent=pi_2&amount=500', 'payment_intent=pi_1&amount=9900', 'payment_intent=pi_2&amount=3599', 'payment_intent=pi_3&amount=3799', 'payment_intent=pi_4&amount=13699']);
  });

  it('refuses to refund when the provider reports a different payment intent for the confirmed session', async () => {
    const { calls, request } = productionFetch({ wrongRefundPaymentIntent: true });
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['refund-full', 'cleanup']);
    expect(calls.filter(({ method, url }) => method === 'POST' && url.pathname === '/v1/refunds').map(({ init }) => String(init?.body)))
      .toEqual(['payment_intent=pi_2&amount=500', 'payment_intent=pi_2&amount=3599', 'payment_intent=pi_3&amount=3799', 'payment_intent=pi_4&amount=13699']);
  });

  it.each(['https://acme.other.example.test', 'https://other.example.test', 'https://studio.example.test'])(
    'refuses production host %s before any request or credential use', async (baseUrl) => {
      const { calls, request } = recordingFetch(() => { throw new Error('a refused target must never reach fetch'); });
      const result = await runPurchaseE2e({ ...productionOptions(), baseUrl }, request, scriptedTiming());
      expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'error', failing: ['target'] });
      expect(result.checks.filter(({ status }) => status !== 'skipped').map(({ name }) => name)).toEqual(['target']);
      expect(calls).toEqual([]);
      for (const value of [productionEnv.PURCHASE_E2E_PRODUCTION_SHOP_KEY,
        productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_KEY, productionEnv.PURCHASE_E2E_PRODUCTION_STRIPE_PUBLISHABLE_KEY]) {
        expect(purchaseE2eLog(result)).not.toContain(value);
      }
    },
  );

  it('refuses a different production database before sending any credentials', async () => {
    const { calls, request } = recordingFetch(() => jsonResponse({ ok: true, data: health('production', true, STAGING_FINGERPRINT) }));
    const result = await runPurchaseE2e(productionOptions(), request, scriptedTiming());
    expect(result.failing).toEqual(['target']);
    expect(calls.map(({ url }) => url.pathname)).toEqual([API_PATHS.health]);
    expect(new Headers(calls[0]?.init?.headers).has(API_KEY_HEADER)).toBe(false);
  });
});

describe('purchase result and cleanup contract', () => {
  it.each(['health', 'key', 'preflight'])('keeps application HTTP 500 during %s red', async (step) => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const path = new URL(String(input)).pathname;
      if ((step === 'health' && path === API_PATHS.health)
        || (step === 'key' && path.endsWith('/00000000-0000-4000-8000-000000000000/result'))
        || (step === 'preflight' && path === PURCHASE_SMOKE_ROUTES.start.path)) {
        return jsonResponse({ ok: false, error: { code: 'internal', message: 'Internal error' } }, { status: 500 });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'failure' });
    expect(purchaseE2eLog(result)).toContain('purchase-e2e: STATUS failure');
    expect(purchaseE2eExitCode(result.outcome, result.inconclusiveReason)).toBe(1);
    expect(fake.confirmed.size).toBe(0);
  });

  it.each(['TimeoutError', 'TypeError'])('keeps application %s separate from provider downtime', async (name) => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (new URL(String(input)).pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        expect(init?.redirect).toBe('error');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        throw new DOMException('request timed out or redirected', name);
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'failure', failing: ['preflight'] });
    expect(purchaseE2eExitCode(result.outcome, result.inconclusiveReason)).toBe(1);
  });

  it('classifies a provider network timeout as inconclusive', async () => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (new URL(String(input)).origin === PROVIDER_API_ORIGIN) throw new DOMException('timeout', 'TimeoutError');
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'inconclusive', commitStatus: 'error', inconclusiveReason: 'provider' });
    expect(purchaseE2eExitCode(result.outcome, result.inconclusiveReason)).toBe(3);
  });

  it('refuses automatic retry after a confirmation may already have reached the provider', async () => {
    const fake = productionFetch();
    let interrupted = false;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (interrupted && url.origin === PROVIDER_API_ORIGIN) throw new DOMException('timeout', 'TimeoutError');
      const response = await fake.request(input, init);
      if (url.pathname === '/v1/payment_pages/cs_test_1/confirm') {
        interrupted = true;
        throw new DOMException('timeout after confirmation', 'TimeoutError');
      }
      return response;
    }, scriptedTiming());
    expect(fake.confirmed.has('cs_test_1')).toBe(true);
    expect(result).toMatchObject({ outcome: 'inconclusive' });
    expect(purchaseE2eLog(result)).not.toContain('RETRY_SAFE');
  });

  it('classifies a cleanup-only failure as an operational error', async () => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && init?.method === 'POST' && String(init.body).includes('payment_intent=pi_4')) {
        return jsonResponse({ error: { message: 'refund refused' } }, { status: 400 });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'error', failing: ['cleanup'] });
    expect(purchaseE2eExitCode(result.outcome)).toBe(1);
  });

  it.each([false, true])('withholds success when the served SHA changes, including after an application failure: %s', async (applicationFailed) => {
    const fake = productionFetch(applicationFailed ? { publicStatusStaysPending: 'digital-course' } : {});
    let healthReads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (new URL(String(input)).pathname === API_PATHS.health && ++healthReads > 1) {
        return jsonResponse({ ok: true, data: { ...health('production', true), sha: 'b'.repeat(40) } });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(healthReads).toBe(2);
    expect(result).toMatchObject({ outcome: 'inconclusive', commitStatus: 'error', inconclusiveReason: 'deployment' });
    expect(result.failing).toContain('target-final');
    expect(purchaseE2eExitCode(result.outcome, result.inconclusiveReason)).toBe(4);
    expect(purchaseE2eLog(result)).toContain('purchase-e2e: INCONCLUSIVE deployment');
    if (applicationFailed) expect(purchaseE2eLog(result)).toContain('purchase-e2e: ORIGINAL_FAILURE failing=paid-digital-course');
    else expect(purchaseE2eLog(result)).not.toContain('ORIGINAL_FAILURE');
    expect(purchaseE2eLog(result)).not.toMatch(/cs_test_|pi_|evt_/);
    for (const scenario of productionScenarios) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
  });

  it('does not query refunds for a long expired history while recovering recent owned payments', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const cutoff = Math.floor((timing.now() - 7 * 86_400_000) / 1000);
    const queries: string[] = [];
    const refundQueries: string[] = [];
    fake.confirmed.add('cs_test_1');
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === PROVIDER_API_ORIGIN && url.pathname === '/v1/checkout/sessions') {
        const since = url.searchParams.get('created[gte]');
        queries.push(since ?? '');
        const response = await fake.request(input, init);
        const recent = z.object({ data: z.array(z.record(z.unknown())), has_more: z.boolean() }).parse(await response.json());
        const session = recent.data[0];
        if (session === undefined) throw new Error('recent session missing');
        const history = Array.from({ length: 3000 }, (_, index) => ({
          ...session, id: `cs_test_old_${String(index)}`, created: cutoff - index - 1,
        }));
        return jsonResponse({ data: [...history, ...recent.data], has_more: false });
      }
      if (url.origin === PROVIDER_API_ORIGIN && url.pathname === '/v1/refunds' && init?.method !== 'POST') refundQueries.push(url.searchParams.get('payment_intent') ?? '');
      if (init?.method === 'POST' && url.pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        return jsonResponse({ ok: false, error: { code: 'validation', message: 'Purchase fixture settings do not match' } }, { status: 400 });
      }
      return fake.request(input, init);
    }, timing);
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(queries).toEqual([String(cutoff)]);
    expect(refundQueries).toEqual(['', 'pi_1', 'pi_1']);
    expect(fake.refunds.get('cs_test_1')).toBe(9900);
  });

  it('classifies a database outage separately from a fingerprint mismatch before buying', async () => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (new URL(String(input)).pathname === API_PATHS.health) {
        return jsonResponse({ ok: true, data: { ...health('production', true), database: 'down', databaseFingerprint: null } });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'failure', failing: ['target'] });
    expect(purchaseE2eLog(result)).toContain('application database unavailable');
    expect(purchaseE2eLog(result)).not.toContain('fingerprint mismatch');
    expect(fake.calls).toEqual([]);
  });

  it('uses only the bulk refund inventory for owned sessions already fully refunded by the server', async () => {
    const fake = productionFetch();
    for (const scenario of productionScenarios) {
      fake.confirmed.add(scenario.sessionId);
      fake.refunds.set(scenario.sessionId, scenario.amount);
    }
    let refundQueries = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds') refundQueries++;
      if (init?.method === 'POST' && url.pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        return jsonResponse({ ok: false, error: { code: 'validation', message: 'Purchase fixture settings do not match' } }, { status: 400 });
      }
      const response = await fake.request(input, init);
      if (url.pathname.endsWith('/result') && !url.pathname.includes('/00000000-0000-4000-8000-000000000000/')) {
        return withProductionOrder(response, 'refunded');
      }
      return response;
    }, scriptedTiming());
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(refundQueries).toBe(1);
  });

  it.each([false, true])('waits for the application after a full provider refund (already recorded: %s)', async (alreadyRefunded) => {
    const fake = productionFetch();
    const timing = { ...scriptedTiming(), refundTimeoutMs: 40 };
    fake.confirmed.add('cs_test_1');
    if (alreadyRefunded) fake.refunds.set('cs_test_1', 9900);
    let started = false;
    let pendingReads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        expect(pendingReads).toBe(4);
        started = true;
      }
      const response = await fake.request(input, init);
      if (!started && url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        pendingReads++;
        return withProductionOrder(response, pendingReads >= 4 ? 'refunded' : 'paid');
      }
      return response;
    }, timing);
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(started).toBe(true);
    expect(fake.calls.some(({ url }) => url.pathname.endsWith('/confirm'))).toBe(true);
  });

  it.each([false, true])('stops before starting or paying when the application never applies a provider refund (already recorded: %s)', async (alreadyRefunded) => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const began = timing.now();
    fake.confirmed.add('cs_test_1');
    if (alreadyRefunded) fake.refunds.set('cs_test_1', 9900);
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const response = await fake.request(input, init);
      if (new URL(String(input)).pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        return withProductionOrder(response, 'paid');
      }
      return response;
    }, timing);
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(purchaseE2eLog(result)).toContain('provider refund not applied by the application; rechecked only while the session is under ten minutes old; inspect persistent state');
    expect(timing.now() - began).toBe(timing.refundTimeoutMs);
    expect(fake.calls.some(({ url }) => url.pathname === PURCHASE_SMOKE_ROUTES.start.path || url.pathname.endsWith('/confirm'))).toBe(false);
  });

  it('uses one reconciliation deadline for several pending sessions without extending it per session', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const began = timing.now();
    for (const scenario of productionScenarios) {
      fake.confirmed.add(scenario.sessionId);
      fake.refunds.set(scenario.sessionId, scenario.amount);
    }
    const reads = new Map<string, number>();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      const scenario = productionScenarios.find(({ reference }) => url.pathname.endsWith(`/${reference}/result`));
      const response = await fake.request(input, init);
      if (scenario !== undefined) {
        const count = (reads.get(scenario.sessionId) ?? 0) + 1;
        reads.set(scenario.sessionId, count);
        return withProductionOrder(response, scenario.scenario === 'digital-course' && count >= 3 ? 'refunded' : 'paid');
      }
      return response;
    }, timing);
    expect(result).toMatchObject({ outcome: 'failed', commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(timing.now() - began).toBe(timing.refundTimeoutMs);
    expect(reads.get('cs_test_1')).toBe(3);
    for (const scenario of productionScenarios.slice(1)) expect(reads.get(scenario.sessionId)).toBe(3);
    expect(fake.calls.some(({ url }) => url.pathname === PURCHASE_SMOKE_ROUTES.start.path)).toBe(false);
  });

  it('completes recovery and all four scenarios within the seven-minute workflow budget with production polling windows', async () => {
    const fake = productionFetch();
    const timing = { ...scriptedTiming(), pollIntervalMs: 3000, webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
    const began = timing.now();
    const reference = '00000000-0000-4000-8000-000000000009';
    const sessionId = 'cs_test_previous';
    let reconciliationReads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === PROVIDER_API_ORIGIN && url.pathname === '/v1/checkout/sessions') {
        return jsonResponse({ data: [{ id: sessionId, created: began / 1000, livemode: false, amount_total: 9900,
          payment_intent: 'pi_previous', payment_status: 'paid', metadata: { tenantId: SMOKE_TENANT_ID, purchaseSmokeReference: reference } }], has_more: false });
      }
      if (url.origin === PROVIDER_API_ORIGIN && url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) {
        return jsonResponse({ data: [{ id: 're_previous', amount: 9900, status: 'succeeded', payment_intent: 'pi_previous' }], has_more: false });
      }
      if (url.origin === PROVIDER_API_ORIGIN && url.pathname === '/v1/refunds' && url.searchParams.get('payment_intent') === 'pi_previous') {
        return jsonResponse({ data: [{ id: 're_previous', amount: 9900, status: 'succeeded', payment_intent: 'pi_previous' }], has_more: false });
      }
      if (url.pathname.endsWith(`/${reference}/result`)) {
        reconciliationReads++;
        const applied = timing.now() - began >= 57_000;
        return jsonResponse({ ok: true, data: productionResult({ runId: 'previous-run', scenario: 'digital-course', reference, sessionId,
          order: { mode: 'test', status: applied ? 'refunded' : 'paid', amountCents: 9900, currency: 'PLN', salesLinkId: null, lines: [], shipping: null },
          courseAccess: null, receipts: applied ? historicalRefundReceipt(9900) : [] }) });
      }
      return fake.request(input, init);
    }, timing);
    expect(result.ok).toBe(true);
    expect(reconciliationReads).toBeGreaterThan(1);
    expect(reconciliationReads).toBeLessThanOrEqual(32);
    expect(timing.now() - began).toBeGreaterThanOrEqual(57_000);
    expect(timing.now() - began).toBeLessThan(7 * 60_000);
    expect(fake.confirmed.size).toBe(4);
    for (const scenario of productionScenarios) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
  });

  it.each([0, 500, 9900])('refunds the provider remainder without waiting for a reseeded order (%i already refunded)', async (amount) => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const began = timing.now();
    fake.confirmed.add('cs_test_1');
    fake.refunds.set('cs_test_1', amount);
    let started = false;
    let oldReads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (!started && url.pathname === PURCHASE_SMOKE_ROUTES.start.path) {
        expect(timing.now()).toBe(began);
        expect(fake.refunds.get('cs_test_1')).toBe(9900);
        fake.confirmed.clear(); fake.refunds.clear(); started = true;
      }
      const response = await fake.request(input, init);
      if (!started && url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        oldReads++;
        return withProductionOrder(response, null);
      }
      return response;
    }, timing);
    expect(checkByName(result, 'cleanup-previous')).toMatchObject({ status: 'ok' });
    expect(started).toBe(true);
    expect(oldReads).toBe(1);
    expect(fake.refunds.get('cs_test_1')).toBe(9900);
    expect(timing.now() - began).toBeLessThan(100);
  });

  it('uses retained full-refund receipts after reseed with one refund inventory read', async () => {
    const fake = productionFetch();
    fake.confirmed.add('cs_test_1');
    fake.refunds.set('cs_test_1', 9900);
    let started = false;
    let refundQueries = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === PURCHASE_SMOKE_ROUTES.start.path) started = true;
      if (!started && url.pathname === '/v1/refunds') refundQueries++;
      if (!started && url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        await fake.request(input, init);
        return withProductionOrder(await fake.request(input, init), null);
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(started).toBe(true);
    expect(refundQueries).toBe(1);
  });

  it.each(['reseed', 'not_found'])('resolves pending reconciliation when ownership becomes %s', async (state) => {
    const fake = productionFetch();
    fake.confirmed.add('cs_test_1');
    fake.refunds.set('cs_test_1', 9900);
    let started = false;
    let reads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === PURCHASE_SMOKE_ROUTES.start.path) started = true;
      const response = await fake.request(input, init);
      if (!started && url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        reads++;
        if (reads > 1 && state === 'not_found') return jsonResponse({ ok: false, error: { code: 'not_found', message: 'not found' } }, { status: 404 });
        return withProductionOrder(response, reads === 1 ? 'paid' : null);
      }
      return response;
    }, scriptedTiming());
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(reads).toBe(2);
    expect(started).toBe(true);
  });

  it('classifies an aborted reconciliation request as error before the injected clock reaches its deadline', async () => {
    const fake = productionFetch();
    fake.confirmed.add('cs_test_1');
    fake.refunds.set('cs_test_1', 9900);
    const timing = scriptedTiming();
    const began = timing.now();
    const controller = new AbortController();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === timing.refundTimeoutMs ? controller.signal : realTimeout(ms));
    let reads = 0;
    try {
      const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
        if (new URL(String(input)).pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
          reads++;
          if (reads > 1) return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            queueMicrotask(() => controller.abort());
          });
          return withProductionOrder(await fake.request(input, init), 'paid');
        }
        return fake.request(input, init);
      }, timing);
      expect(result).toMatchObject({ commitStatus: 'error', failing: ['cleanup-previous'] });
      expect(timing.now()).toBe(began);
      expect(fake.calls.some(({ url }) => url.pathname === PURCHASE_SMOKE_ROUTES.start.path)).toBe(false);
    } finally { timeout.mockRestore(); }
  });

  it('bounds a slow provider sweep before starting a checkout', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (new URL(String(input)).pathname === '/v1/checkout/sessions') await timing.wait(90_000);
      return fake.request(input, init);
    }, timing);
    expect(result).toMatchObject({ commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(purchaseE2eLog(result)).toContain('sweep exceeded 90 seconds; next run retries');
    expect(fake.confirmed.size).toBe(0);
  });

  it.each([0, 6, 8].flatMap((days) => [true, false].map((refunded) => ({ days, refunded }))))(
    'purchases, reseeds and completes two more runs with $days-day-old history (refunded: $refunded)', async ({ days, refunded }) => {
      const first = productionFetch();
      const firstTiming = scriptedTiming();
      const firstResult = await runPurchaseE2e(productionOptions(), async (input, init) => {
        if (!refunded && init?.method === 'POST' && new URL(String(input)).pathname === '/v1/refunds') return jsonResponse({ error: 'unavailable' }, { status: 503 });
        return first.request(input, init);
      }, firstTiming);
      expect(first.confirmed.size).toBe(4);
      expect(firstResult.ok).toBe(refunded);
      type Archived = { data: PurchaseSmokeResult; amount: number; refunded: number; created: number; intent: string };
      const history = new Map<string, Archived>();
      const archive = async (fake: ReturnType<typeof productionFetch>, round: number, reseed: boolean, created: number) => {
        for (const [index, scenario] of productionScenarios.entries()) {
          const url = new URL(PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', scenario.reference), productionEnv.PURCHASE_E2E_BASE_URL);
          await fake.request(url);
          const response = await fake.request(url);
          const body = z.object({ data: purchaseSmokeResultSchema }).parse(await response.json());
          const reference = `20000000-0000-4000-8000-${String(round * 10 + index).padStart(12, '0')}`;
          const sessionId = `cs_test_history_${String(round)}_${String(index)}`;
          history.set(reference, { data: productionResult({ ...body.data, reference, sessionId, order: reseed ? null : body.data.order }),
            amount: scenario.amount, refunded: fake.refunds.get(scenario.sessionId) ?? 0, created: Math.floor(created), intent: `pi_history${String(round)}${String(index)}` });
        }
      };
      await archive(first, 1, true, firstTiming.now() / 1000);
      const nextTiming = () => {
        const timing = scriptedTiming();
        return { ...timing, now: () => timing.now() + days * 86_400_000 };
      };
      for (const round of [2, 3]) {
        const next = productionFetch();
        const timing = nextTiming();
        const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
          const url = new URL(String(input));
          const own = [...history.values()].find(({ data }) => url.pathname.endsWith(`/${data.reference}/result`));
          if (own !== undefined) return jsonResponse({ ok: true, data: own.data });
          const providerSession = (entry: Archived) => {
            return { id: entry.data.sessionId, created: entry.created, livemode: false, amount_total: entry.amount,
              payment_status: 'paid', payment_intent: entry.intent, metadata: { tenantId: SMOKE_TENANT_ID, purchaseSmokeReference: entry.data.reference } };
          };
          if (url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: [...history.values()]
            .filter(({ created }) => created >= Number(url.searchParams.get('created[gte]'))).map(providerSession), has_more: false });
          const session = [...history.values()].find(({ data }) => url.pathname === `/v1/checkout/sessions/${data.sessionId}`);
          if (session !== undefined) return jsonResponse(providerSession(session));
          if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return jsonResponse({ data: [...history.values()]
            .filter(({ created, refunded }) => created >= Number(url.searchParams.get('created[gte]')) && refunded > 0)
            .map((entry) => ({ id: `re_${entry.intent}`, amount: entry.refunded, status: 'succeeded', payment_intent: entry.intent })), has_more: false });
          const intent = init?.method === 'POST' ? new URLSearchParams(String(init.body)).get('payment_intent') : url.searchParams.get('payment_intent');
          const payment = [...history.values()].find((entry) => entry.intent === intent);
          if (url.pathname === '/v1/refunds' && payment !== undefined) {
            if (init?.method === 'POST') {
              const amount = Number(new URLSearchParams(String(init.body)).get('amount'));
              payment.refunded += amount;
              return jsonResponse({ id: 're_history', amount, payment_intent: payment.intent });
            }
            return jsonResponse({ data: payment.refunded === 0 ? [] : [{ id: 're_history', amount: payment.refunded, status: 'succeeded', payment_intent: payment.intent }], has_more: false });
          }
          return next.request(input, init);
        }, timing);
        expect(result.ok, JSON.stringify(result.checks.filter(({ status }) => status === 'failed'))).toBe(true);
        expect(next.confirmed.size).toBe(4);
        for (const entry of [...history.values()].slice(0, 4)) expect(entry.refunded).toBe(days > 7 && !refunded ? 0 : entry.amount);
        await archive(next, round, false, timing.now() / 1000);
      }
    });

  it('marks a disappearing order as inconclusive while refunding every attempted payment', async () => {
    const fake = productionFetch();
    let reads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const response = await fake.request(input, init);
      if (new URL(String(input)).pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) {
        reads++;
        if (reads > 1) return withProductionOrder(response, null);
      }
      return response;
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'inconclusive', commitStatus: 'error', inconclusiveReason: 'deployment' });
    expect(purchaseE2eLog(result)).toContain('fixture reseed or lost purchase order');
    expect(checkByName(result, 'cleanup')?.status).toBe('ok');
    expect(fake.confirmed.size).toBe(1);
    expect(fake.refunds.get('cs_test_1')).toBe(9900);
  });

  it('marks a changed served SHA as inconclusive after refunding all payments', async () => {
    const fake = productionFetch();
    let healthReads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const response = await fake.request(input, init);
      if (new URL(String(input)).pathname === API_PATHS.health && ++healthReads > 1) {
        return jsonResponse({ ok: true, data: { ...health('production', true), sha: 'b'.repeat(40) } });
      }
      return response;
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'inconclusive', commitStatus: 'error', inconclusiveReason: 'deployment' });
    expect(checkByName(result, 'cleanup')?.status).toBe('ok');
  });

  it('adds no result queries before starting when there are no previous payments', async () => {
    const fake = productionFetch();
    let started = false;
    const recoveryReads: string[] = [];
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === PURCHASE_SMOKE_ROUTES.start.path) started = true;
      if (!started && productionScenarios.some(({ reference }) => url.pathname.endsWith(`/${reference}/result`))) recoveryReads.push(url.pathname);
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result.ok).toBe(true);
    expect(recoveryReads).toEqual([]);
  });

  it('distinguishes a fingerprint mismatch from deployment SHA drift before sending credentials', async () => {
    const fake = productionFetch();
    const fingerprint = await runPurchaseE2e({ ...productionOptions(), databaseFingerprint: { expected: STAGING_FINGERPRINT, production: STAGING_FINGERPRINT } }, fake.request, scriptedTiming());
    expect(purchaseE2eLog(fingerprint)).toContain('database fingerprint mismatch');
    const commit = await runPurchaseE2e({ ...productionOptions(), expectedCommit: 'b'.repeat(40) }, fake.request, scriptedTiming());
    expect(purchaseE2eLog(commit)).toContain('deployment commit mismatch');
    expect(fake.calls.every(({ init }) => !new Headers(init?.headers).has(API_KEY_HEADER))).toBe(true);
  });

  it.each(['health', 'key', 'preflight'])('classifies application network failures during %s as failed', async (step) => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if ((step === 'health' && url.pathname === API_PATHS.health)
        || (step === 'key' && url.pathname.endsWith('/00000000-0000-4000-8000-000000000000/result'))
        || (step === 'preflight' && url.pathname === PURCHASE_SMOKE_ROUTES.start.path)) throw new TypeError('fetch failed');
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result.outcome).toBe('failed');
    expect(result.commitStatus).toBe('failure');
    expect(purchaseE2eExitCode(result.outcome, result.inconclusiveReason)).toBe(1);
    expect(purchaseE2eLog(result)).toContain('application request');
    expect(fake.confirmed.size).toBe(0);
  });

  it('warns about the key expiry without printing its timestamp or any provider identifier', async () => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const response = await fake.request(input, init);
      if (init?.method !== 'POST' || !String(input).endsWith(PURCHASE_SMOKE_ROUTES.start.path)) return response;
      const body = z.object({ ok: z.literal(true), data: purchaseSmokeCheckoutSchema }).parse(await response.json());
      return jsonResponse({ ...body, data: { ...body.data, keyExpiresAt: '2026-11-26T12:00:00.000Z' } });
    }, scriptedTiming());
    expect(result.ok).toBe(true);
    expect(purchaseE2eLog(result)).toContain('expires within 7 days');
    expect(purchaseE2eLog(result)).toContain('::warning::Purchase smoke key');
    expect(purchaseE2eLog(result)).not.toContain('2026-11-26');
  });

  it('skips unfinished sessions owned by a different purchase key', async () => {
    const fake = productionFetch();
    fake.confirmed.add('cs_test_1');
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (String(input).endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) return jsonResponse({ ok: false, error: { code: 'not_found', message: 'not found' } }, { status: 404 });
      if (init?.method === 'POST' && String(input).endsWith(PURCHASE_SMOKE_ROUTES.start.path)) return jsonResponse({ ok: false, error: { code: 'validation', message: 'Purchase fixture settings do not match' } }, { status: 400 });
      return fake.request(input, init);
    }, scriptedTiming());
    expect(checkByName(result, 'cleanup-previous')?.status).toBe('ok');
    expect(fake.refunds.size).toBe(0);
  });

  it.each([429, 500, 503])('reports provider HTTP %s as inconclusive without starting another checkout', async (status) => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === PROVIDER_API_ORIGIN) return new Response('{}', { status });
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result.outcome).toBe('inconclusive');
    expect(purchaseE2eExitCode(result.outcome)).toBe(3);
    expect(purchaseE2eLog(result)).toMatch(/purchase-e2e: RESULT inconclusive\n$/);
    expect(fake.calls.some(({ method }) => method === 'POST')).toBe(false);
  });

  it.each([
    ['Invalid API key', 'shop key rejected'],
    ['Purchase smoke key is no longer active', 'shop key expired or revoked'],
  ])('names %s and gives the owner the rotation destination', async (message, detail) => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (String(input).endsWith('/00000000-0000-4000-8000-000000000000/result')) {
        return jsonResponse({ ok: false, error: { code: 'unauthorized', message } }, { status: 401 });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result.outcome).toBe('failed');
    expect(result.commitStatus).toBe('error');
    expect(result.failing).toEqual(['shop-key']);
    expect(purchaseE2eLog(result)).toContain(detail);
    expect(purchaseE2eLog(result)).toContain('PURCHASE_E2E_PRODUCTION_SHOP_KEY');
  });

  it.each([
    ['Purchase smoke test payment credentials are unavailable', 'payment test slot missing or unsafe'],
    ['Purchase fixture settings do not match', 'purchase fixtures missing or stale'],
    ['Purchase smoke test order cap reached; reseed the fixture before buying', 'test-order-cap reached'],
    ['Purchase smoke daily checkout limit reached', 'daily-checkout-cap reached'],
    ['leftover paid test order; reseed required', 'leftover paid test order; reseed required'],
  ])('stops before payment when preflight says %s', async (message, detail) => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const began = timing.now();
    let attempts = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith(PURCHASE_SMOKE_ROUTES.start.path)) {
        attempts++;
        return jsonResponse({ ok: false, error: { code: /daily checkout limit|test order cap/.test(message) ? 'rate_limited' : 'validation', message } }, { status: /daily checkout limit|test order cap/.test(message) ? 429 : 400 });
      }
      return fake.request(input, init);
    }, timing);
    expect(attempts).toBe(1);
    expect(timing.now()).toBe(began);
    expect(result.failing).toEqual(['preflight']);
    expect(result.commitStatus).toBe('error');
    expect(purchaseE2eLog(result)).toContain(detail);
    expect(fake.confirmed.size).toBe(0);
  });

  it('keeps application errors red and leaves session identifiers, personal data and arbitrary errors out of the log', async () => {
    const fake = productionFetch({ publicStatusStaysPending: 'digital-course' });
    const result = await runPurchaseE2e(productionOptions(), fake.request, scriptedTiming());
    expect(purchaseE2eExitCode(result.outcome)).toBe(1);
    const logged = purchaseE2eLog(result);
    expect(logged).toContain('[failed] paid-digital-course');
    expect(logged).not.toContain('cs_test_');
    expect(logged).not.toContain('pi_');
    expect(logged).not.toContain('@');
    for (const secret of Object.values(ignoredStaffEnv)) expect(logged).not.toContain(secret);
    for (const scenario of productionScenarios) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
  });

  it.each(productionScenarios.map(({ sessionId }) => sessionId))('sweeps the owned payment after interruption at %s before the next run buys', async (interruptedSession) => {
    const fake = productionFetch();
    let interrupted = false;
    await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (interrupted && url.origin === PROVIDER_API_ORIGIN) throw new Error('test interruption');
      const response = await fake.request(input, init);
      if (url.pathname === `/v1/payment_pages/${interruptedSession}/confirm`) {
        interrupted = true;
        throw new Error('test interruption after provider confirmation');
      }
      return response;
    }, scriptedTiming());
    expect(fake.confirmed.has(interruptedSession)).toBe(true);
    const next = await runPurchaseE2e(productionOptions(), async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith(PURCHASE_SMOKE_ROUTES.start.path)) {
        return jsonResponse({ ok: false, error: { code: 'validation', message: 'Purchase fixture settings do not match' } }, { status: 400 });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(checkByName(next, 'cleanup-previous')?.status).toBe('ok');
    for (const scenario of productionScenarios.filter(({ sessionId }) => fake.confirmed.has(sessionId))) {
      expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
    }
  });
});

describe('purchase refund inventory', () => {
  it('paginates the same seven-day window and counts only unique succeeded refunds', async () => {
    const since = 123456;
    const calls: URL[] = [];
    const totals = await listRecentRefundTotals(async (input) => {
      const url = new URL(String(input)); calls.push(url);
      expect(url.pathname).toBe('/v1/refunds');
      expect(url.searchParams.get('created[gte]')).toBe(String(since));
      expect(url.searchParams.get('limit')).toBe('100');
      expect([...url.searchParams.keys()].some((key) => key.startsWith('expand'))).toBe(false);
      if (calls.length === 1) return jsonResponse({ data: Array.from({ length: 100 }, (_, index) => ({ id: `re_${String(index)}`, amount: 1, status: 'succeeded', payment_intent: 'pi_inventory' })), has_more: true });
      expect(url.searchParams.get('starting_after')).toBe('re_99');
      return jsonResponse({ data: [
        { id: 're_99', amount: 1, status: 'succeeded', payment_intent: 'pi_inventory' },
        ...['pending', 'failed', 'canceled', 'succeeded'].map((status) => ({ id: `re_${status}`, amount: 10, status, payment_intent: 'pi_inventory' })),
        { id: 're_nointent', amount: 10, status: 'succeeded', payment_intent: null },
      ], has_more: false });
    }, 'rk_test_production', since);
    expect(calls).toHaveLength(2);
    expect([...totals]).toEqual([['pi_inventory', 110]]);
  });

  it.each(['overflow', 'malformed'])('treats %s inventory as configuration error before buying', async (kind) => {
    const fake = productionFetch(); fake.confirmed.add('cs_test_1');
    let pages = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) {
        pages++;
        return jsonResponse(kind === 'malformed' ? {} : { data: [{ id: `re_${String(pages)}`, amount: 1, status: 'succeeded', payment_intent: 'pi_1' }], has_more: true });
      }
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(pages).toBe(kind === 'malformed' ? 1 : 20);
    expect(fake.calls.some(({ url }) => url.pathname === PURCHASE_SMOKE_ROUTES.start.path)).toBe(false);
  });

  it('rejects malformed inventory with its own error type', async () => {
    await expect(listRecentRefundTotals(async () => jsonResponse({}), 'rk_test_production', 0)).rejects.toBeInstanceOf(PurchaseProviderInventoryError);
  });
});

describe('purchase application request capacity', () => {
  const historyOf = (count: number, now: number) => Array.from({ length: count }, (_, index) => {
    const scenario = productionScenarios[index % 4];
    if (scenario === undefined) throw new Error('scenario missing');
    return {
      id: `cs_test_history${String(index)}`,
      reference: `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      created: Math.floor((now - 20 * 60_000 - Math.floor(index / 40) * 86_400_000 - (index % 40) * 60_000) / 1000),
      intent: `pi_history${String(index)}`, amount: Number(scenario.amount), refunded: Number(scenario.amount),
      scenario: scenario.scenario, runId: `historical-run-${String(Math.floor(index / 4))}`,
    };
  });
  type HistoricalSession = ReturnType<typeof historyOf>[number];
  const providerEntry = (entry: HistoricalSession) => ({
    id: entry.id, created: entry.created, livemode: false, amount_total: entry.amount, payment_status: 'paid',
    payment_intent: entry.intent,
    metadata: { tenantId: SMOKE_TENANT_ID, purchaseSmokeReference: entry.reference },
  });
  const refundInventory = (history: HistoricalSession[], url: URL) => {
    const refunds = history.filter(({ refunded, created }) => refunded > 0 && created >= Number(url.searchParams.get('created[gte]')));
    const cursor = url.searchParams.get('starting_after');
    const start = cursor === null ? 0 : refunds.findIndex(({ intent }) => `re_${intent}` === cursor) + 1;
    return jsonResponse({ data: refunds.slice(start, start + 100).map((entry) => ({ id: `re_${entry.intent}`, amount: entry.refunded, status: 'succeeded', payment_intent: entry.intent })), has_more: start + 100 < refunds.length });
  };
  const historicalResult = (entry: HistoricalSession) => productionResult({
    runId: entry.runId, scenario: entry.scenario, reference: entry.reference, sessionId: entry.id,
    order: { mode: 'test', status: entry.refunded === entry.amount ? 'refunded' : 'paid', amountCents: entry.amount, currency: 'PLN', salesLinkId: null, lines: [], shipping: null },
    receipts: historicalRefundReceipt(entry.refunded),
  });
  const rateLimited = (retryAfterSeconds: number) => jsonResponse({ ok: false, error: {
    code: 'rate_limited', message: 'Too many requests', details: { period: 'minute', retryAfterSeconds },
  } }, { status: 429 });

  it('caps cleanup at 32 application attempts including rate-limited responses', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const history = historyOf(8, timing.now()).map((entry) => ({ ...entry, created: Math.floor(timing.now() / 1000) }));
    let reads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return refundInventory(history, url);
      if (url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: history.map(providerEntry), has_more: false });
      if (history.some(({ reference }) => url.pathname.endsWith(`/${reference}/result`))) { reads++; return rateLimited(1); }
      return fake.request(input, init);
    }, timing);
    expect(result).toMatchObject({ commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(reads).toBe(32);
    expect(purchaseE2eLog(result)).toContain('cleanup application request budget reached');
    expect(fake.confirmed.size).toBe(0);
  });

  it('makes progress through an unrefunded backlog before starting new purchases', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const history = historyOf(9, timing.now()).map((entry) => ({ ...entry, refunded: 0 }));
    const request: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return refundInventory(history, url);
      if (url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: history.map(providerEntry), has_more: false });
      const own = history.find(({ reference }) => url.pathname.endsWith(`/${reference}/result`));
      if (own !== undefined) return jsonResponse({ ok: true, data: productionResult({ ...historicalResult(own), order: null }) });
      const session = history.find(({ id }) => url.pathname === `/v1/checkout/sessions/${id}`);
      if (session !== undefined) return jsonResponse({ id: session.id, livemode: false, payment_status: 'paid', amount_total: session.amount, payment_intent: session.intent });
      if (url.pathname === '/v1/refunds') {
        const intent = init?.method === 'POST' ? new URLSearchParams(String(init.body)).get('payment_intent') : url.searchParams.get('payment_intent');
        const entry = history.find((item) => item.intent === intent);
        if (entry !== undefined) {
          if (init?.method === 'POST') { entry.refunded = entry.amount; return jsonResponse({ id: 're_history', amount: entry.amount, payment_intent: entry.intent }); }
          return jsonResponse({ data: entry.refunded === 0 ? [] : [{ id: 're_history', amount: entry.refunded, status: 'succeeded', payment_intent: entry.intent }], has_more: false });
        }
      }
      return fake.request(input, init);
    };
    const first = await runPurchaseE2e(productionOptions(), request, timing);
    expect(first).toMatchObject({ commitStatus: 'error', failing: ['cleanup-previous'] });
    expect(history.filter(({ amount, refunded }) => amount === refunded)).toHaveLength(8);
    expect(fake.confirmed.size).toBe(0);
    const second = await runPurchaseE2e(productionOptions(), request, timing);
    expect(second, purchaseE2eLog(second)).toMatchObject({ ok: true });
    expect(history.every(({ amount, refunded }) => amount === refunded)).toBe(true);
    expect(fake.confirmed.size).toBe(4);
  });

  it('ignores twenty not-found sessions after key rotation without consuming owned slots', async () => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const history = historyOf(21, timing.now()).map((entry) => ({ ...entry, refunded: 0 }));
    const owned = history[20];
    if (owned === undefined) throw new Error('owned history missing');
    let reads = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return refundInventory(history, url);
      if (url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: history.map(providerEntry), has_more: false });
      const entry = history.find(({ reference }) => url.pathname.endsWith(`/${reference}/result`));
      if (entry !== undefined) {
        reads++;
        return entry === owned ? jsonResponse({ ok: true, data: productionResult({ ...historicalResult(owned), order: null }) })
          : jsonResponse({ ok: false, error: { code: 'not_found', message: 'not found' } }, { status: 404 });
      }
      if (url.pathname === `/v1/checkout/sessions/${owned.id}`) return jsonResponse(providerEntry(owned));
      if (url.pathname === '/v1/refunds') {
        const intent = init?.method === 'POST' ? new URLSearchParams(String(init.body)).get('payment_intent') : url.searchParams.get('payment_intent');
        if (history.some((entry) => entry.intent === intent)) {
          expect(intent).toBe(owned.intent);
          if (init?.method === 'POST') { owned.refunded = owned.amount; return jsonResponse({ amount: owned.amount, payment_intent: owned.intent }); }
          return jsonResponse({ data: owned.refunded === 0 ? [] : [{ id: 're_owned', amount: owned.amount, status: 'succeeded', payment_intent: owned.intent }], has_more: false });
        }
      }
      return fake.request(input, init);
    }, timing);
    expect(result, purchaseE2eLog(result)).toMatchObject({ ok: true });
    expect(reads).toBe(21);
    expect(owned.refunded).toBe(owned.amount);
    expect(history.filter(({ refunded }) => refunded === 0)).toHaveLength(20);
    expect(fake.confirmed.size).toBe(4);
  });

  it.each(['pending', 'stale-amount'])('handles %s historical refunds without an application failure', async (kind) => {
    const fake = productionFetch();
    const timing = scriptedTiming();
    const history = historyOf(1, timing.now());
    const entry = history[0];
    if (entry === undefined) throw new Error('history missing');
    if (kind === 'stale-amount') { entry.amount = 100; entry.refunded = 100; }
    let reads = 0;
    let posts = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/checkout/sessions') return jsonResponse({ data: [providerEntry(entry)], has_more: false });
      if (url.pathname.endsWith(`/${entry.reference}/result`)) {
        reads++;
        return jsonResponse({ ok: true, data: productionResult({ ...historicalResult(entry), order: { mode: 'test', status: 'paid', amountCents: entry.amount, currency: 'PLN', salesLinkId: null, lines: [], shipping: null }, receipts: [] }) });
      }
      if (url.pathname === `/v1/checkout/sessions/${entry.id}`) return jsonResponse(providerEntry(entry));
      if (url.pathname === '/v1/refunds' && (url.searchParams.has('created[gte]') || url.searchParams.get('payment_intent') === entry.intent || new URLSearchParams(String(init?.body)).get('payment_intent') === entry.intent)) {
        if (init?.method === 'POST') posts++;
        return jsonResponse({ data: [{ id: 're_old', amount: entry.refunded, status: kind === 'pending' ? 'pending' : 'succeeded', payment_intent: entry.intent }], has_more: false });
      }
      return fake.request(input, init);
    }, timing);
    expect(posts).toBe(0);
    expect(reads).toBe(kind === 'pending' ? 1 : 0);
    expect(result, purchaseE2eLog(result)).toMatchObject(kind === 'pending' ? { commitStatus: 'error', failing: ['cleanup-previous'] } : { ok: true });
    if (kind === 'pending') expect(fake.confirmed.size).toBe(0);
  });

  it.each([undefined, null, 0, -1, 0.5, '2', Number.POSITIVE_INFINITY])('does not retry missing or invalid retryAfterSeconds %s', async (retryAfterSeconds) => {
    const timing = scriptedTiming();
    const began = timing.now();
    let calls = 0;
    const response = err({ code: 'rate_limited' as const, message: 'Purchase smoke test order cap reached', details: { retryAfterSeconds } });
    expect(await waitForAppCapacity(async () => { calls++; return response; }, timing, began + 60_000)).toEqual(response);
    expect(calls).toBe(1);
    expect(timing.now()).toBe(began);
  });

  it('rejects a wait that cannot fit immediately without sleeping the remaining deadline', async () => {
    const timing = scriptedTiming();
    const began = timing.now();
    await expect(waitForAppCapacity(async () => err({ code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 2 } }), timing, began + 1000)).rejects.toBeInstanceOf(PurchaseRateLimitError);
    expect(timing.now()).toBe(began);
  });

  it('refunds current-run paid purchases after rejecting a capacity wait near the measurement deadline', async () => {
    const fake = productionFetch();
    const timing = { ...scriptedTiming(), webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
    const began = timing.now();
    let delayed = false;
    let rejected = false;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (!delayed && url.pathname.endsWith('/confirm')) { delayed = true; await timing.wait(235_000); }
      if (!rejected && delayed && url.pathname === API_PATHS.publicCheckoutSessionStatus) { rejected = true; return rateLimited(60); }
      return fake.request(input, init);
    }, timing);
    expect(result).toMatchObject({ commitStatus: 'error' });
    expect(purchaseE2eLog(result)).toContain('capacity deadline reached');
    expect(checkByName(result, 'cleanup')?.status).toBe('ok');
    expect(rejected).toBe(true);
    expect(fake.confirmed.size).toBeGreaterThan(0);
    for (const scenario of productionScenarios.filter(({ sessionId }) => fake.confirmed.has(sessionId))) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
    expect(timing.now() - began).toBeLessThan(240_000);
  });

  it('runs four cleanup lanes concurrently with at most four bounded requests in each lane', async () => {
    const fake = productionFetch();
    let cleanup = false;
    let active = 0;
    let maximum = 0;
    const laneRequests = new Map<string, number>();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (cleanup && url.origin === PROVIDER_API_ORIGIN) {
        const intent = url.pathname === '/v1/refunds' ? init?.method === 'POST'
          ? new URLSearchParams(String(init.body)).get('payment_intent') : url.searchParams.get('payment_intent') : null;
        const lane = productionScenarios.find(({ sessionId, paymentIntent }) => url.pathname === `/v1/checkout/sessions/${sessionId}` || intent === paymentIntent);
        if (lane === undefined) throw new Error('unexpected cleanup request');
        laneRequests.set(lane.sessionId, (laneRequests.get(lane.sessionId) ?? 0) + 1);
        active++; maximum = Math.max(maximum, active);
        try { await Promise.resolve(); return await fake.request(input, init); } finally { active--; }
      }
      const response = await fake.request(input, init);
      if (url.pathname === '/v1/checkout/sessions/cs_test_3' && new Headers(init?.headers).get('stripe-version') === '2025-09-30.clover') cleanup = true;
      return response;
    }, scriptedTiming());
    expect(result, purchaseE2eLog(result)).toMatchObject({ ok: true });
    expect(maximum).toBe(4);
    expect([...laneRequests.values()]).toEqual([2, 4, 4, 4]);
    for (const scenario of productionScenarios) expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
  });

  it('preserves the cleanup reserve after a provider measurement crosses four minutes', async () => {
    const fake = productionFetch();
    const timing = { ...scriptedTiming(), webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
    const began = timing.now();
    let crossed = false;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      if (!crossed && url.pathname === '/v1/events') { crossed = true; await timing.wait(240_000); }
      return fake.request(input, init);
    }, timing);
    expect(result).toMatchObject({ commitStatus: 'error' });
    expect(purchaseE2eLog(result)).toContain('purchase measurement deadline reached; cleanup follows');
    expect(checkByName(result, 'cleanup')?.status).toBe('ok');
    expect(fake.confirmed.size).toBe(1);
    expect(fake.refunds.get('cs_test_1')).toBe(9900);
    expect(timing.now() - began).toBeLessThan(7 * 60_000);
  });

  it('enforces 60 requests per minute across twenty previous runs and three consecutive purchases', async () => {
    const timing = { ...scriptedTiming(), pollIntervalMs: 3000, webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
    const history = historyOf(80, timing.now());
    const buckets = new Map<number, number>();
    let limits = 0;
    let oldReads = 0;
    for (const round of [1, 2, 3]) {
      const fake = productionFetch();
      const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return refundInventory(history, url);
        if (url.origin === productionEnv.PURCHASE_E2E_BASE_URL && new Headers(init?.headers).has('X-API-Key')) {
          const bucket = Math.floor(timing.now() / 60_000);
          const used = buckets.get(bucket) ?? 0;
          if (used >= 60) { limits++; return rateLimited(60 - Math.floor((timing.now() % 60_000) / 1000)); }
          buckets.set(bucket, used + 1);
        }
        if (url.pathname === '/v1/checkout/sessions') {
          const offset = url.searchParams.get('starting_after');
          const start = offset === null ? 0 : history.findIndex(({ id }) => id === offset) + 1;
          return jsonResponse({ data: history.slice(start, start + 100).map(providerEntry), has_more: start + 100 < history.length });
        }
        const old = history.find(({ reference }) => url.pathname.endsWith(`/${reference}/result`));
        if (old !== undefined) { oldReads++; return jsonResponse({ ok: true, data: historicalResult(old) }); }
        if (url.pathname === '/v1/refunds' && init?.method !== 'POST') {
          const old = history.find(({ intent }) => intent === url.searchParams.get('payment_intent'));
          if (old !== undefined) return jsonResponse({ data: [{ id: 're_history', amount: old.refunded, status: 'succeeded', payment_intent: old.intent }], has_more: false });
        }
        return fake.request(input, init);
      }, timing);
      if (!result.ok) expect(limits, 'the baseline must reach the real fixed-minute limit').toBeGreaterThan(0);
      expect(result, `${purchaseE2eLog(result)}capacity responses: ${String(limits)}; old reads: ${String(oldReads)}`).toMatchObject({ ok: true, commitStatus: 'success' });
      for (const [index, scenario] of productionScenarios.entries()) {
        expect(fake.refunds.get(scenario.sessionId)).toBe(scenario.amount);
        history.push({ id: `cs_test_round${String(round)}${String(index)}`, reference: `40000000-0000-4000-8000-${String(round * 10 + index).padStart(12, '0')}`,
          created: Math.floor(timing.now() / 1000), intent: `pi_round${String(round)}${String(index)}`, amount: scenario.amount, refunded: scenario.amount, scenario: scenario.scenario, runId: `round-${String(round)}` });
      }
    }
    expect(limits).toBeGreaterThan(0);
    expect(oldReads).toBeLessThanOrEqual(12);
    expect(Math.max(...buckets.values())).toBe(60);
  });

  it('reaches an unrefunded session behind 279 refunded sessions with 400ms request latency', async () => {
    const fake = productionFetch();
    const timing = { ...scriptedTiming(), pollIntervalMs: 3000, webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
    const began = timing.now();
    const history = historyOf(280, began);
    const unpaid = history[279];
    if (unpaid === undefined) throw new Error('history missing');
    unpaid.refunded = 0;
    let reads = 0;
    let pages = 0;
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      await timing.wait(400);
      const url = new URL(String(input));
      if (url.pathname === '/v1/refunds' && url.searchParams.has('created[gte]')) return refundInventory(history, url);
      if (url.pathname === '/v1/checkout/sessions') {
        pages++;
        expect([...url.searchParams.keys()].some((key) => key.startsWith('expand'))).toBe(false);
        const offset = url.searchParams.get('starting_after');
        const start = offset === null ? 0 : history.findIndex(({ id }) => id === offset) + 1;
        return jsonResponse({ data: history.slice(start, start + 100).map(providerEntry), has_more: start + 100 < history.length });
      }
      const old = history.find(({ reference }) => url.pathname.endsWith(`/${reference}/result`));
      if (old !== undefined) { reads++; return jsonResponse({ ok: true, data: historicalResult(old) }); }
      if (url.pathname === '/v1/refunds') {
        const intent = init?.method === 'POST' ? new URLSearchParams(String(init.body)).get('payment_intent') : url.searchParams.get('payment_intent');
        if (intent === unpaid.intent) {
          if (init?.method === 'POST') { expect(reads).toBeGreaterThan(0); unpaid.refunded = unpaid.amount; return jsonResponse({ id: 're_history', amount: unpaid.amount, payment_intent: unpaid.intent }); }
          return jsonResponse({ data: unpaid.refunded === 0 ? [] : [{ id: 're_history', amount: unpaid.refunded, status: 'succeeded', payment_intent: unpaid.intent }], has_more: false });
        }
      }
      if (url.pathname === `/v1/checkout/sessions/${unpaid.id}`) return jsonResponse({ id: unpaid.id, livemode: false, payment_status: 'paid', amount_total: unpaid.amount, payment_intent: unpaid.intent });
      return fake.request(input, init);
    }, timing);
    expect(result, purchaseE2eLog(result)).toMatchObject({ ok: true });
    expect(pages).toBe(3);
    expect(reads).toBe(2);
    expect(unpaid.refunded).toBe(unpaid.amount);
    expect(timing.now() - began).toBeLessThan(7 * 60_000);
  });

  it.each(['key', 'start', 'paid-own', 'paid-public', 'refund', 'recovery'])(
    'waits for retryAfterSeconds during %s without repeating the purchase', async (step) => {
      const fake = productionFetch();
      const timing = { ...scriptedTiming(), webhookTimeoutMs: 45_000, refundTimeoutMs: 60_000 };
      if (step === 'recovery') { fake.confirmed.add('cs_test_1'); fake.refunds.set('cs_test_1', 9900); }
      const began = timing.now();
      let limited = false;
      let reset = false;
      const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
        const url = new URL(String(input));
        if (step === 'recovery' && !reset && url.pathname === PURCHASE_SMOKE_ROUTES.start.path) { fake.confirmed.clear(); fake.refunds.clear(); reset = true; }
        const own = url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`);
        const match = step === 'key' ? url.pathname.endsWith('/00000000-0000-4000-8000-000000000000/result')
          : step === 'start' ? url.pathname === PURCHASE_SMOKE_ROUTES.start.path
          : step === 'paid-own' ? own && fake.confirmed.has('cs_test_1')
          : step === 'paid-public' ? url.pathname === API_PATHS.publicCheckoutSessionStatus && fake.confirmed.has('cs_test_1')
          : step === 'refund' ? own && (fake.refunds.get('cs_test_1') ?? 0) > 0
          : own;
        if (!limited && match) { limited = true; return rateLimited(2); }
        return fake.request(input, init);
      }, timing);
      expect(result, purchaseE2eLog(result)).toMatchObject({ ok: true });
      expect(limited).toBe(true);
      expect(timing.now() - began).toBeGreaterThanOrEqual(2000);
      expect(fake.calls.filter(({ method, url }) => method === 'POST' && url.pathname === PURCHASE_SMOKE_ROUTES.start.path)).toHaveLength(4);
    });

  it.each(['key', 'paid', 'recovery'])('classifies exhausted %s capacity as error', async (step) => {
    const fake = productionFetch();
    if (step === 'recovery') fake.confirmed.add('cs_test_1');
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const url = new URL(String(input));
      const match = step === 'key' ? url.pathname.endsWith('/00000000-0000-4000-8000-000000000000/result')
        : url.pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`) && (step === 'recovery' || fake.confirmed.has('cs_test_1'));
      if (match) return rateLimited(600);
      return fake.request(input, init);
    }, scriptedTiming());
    expect(result).toMatchObject({ ok: false, commitStatus: 'error' });
    expect(purchaseE2eLog(result)).toContain('capacity deadline reached');
  });

  it('treats a missing order on the first read after a successful start as inconclusive and refunds it', async () => {
    const fake = productionFetch();
    const result = await runPurchaseE2e(productionOptions(), async (input, init) => {
      const response = await fake.request(input, init);
      if (new URL(String(input)).pathname.endsWith(`/${productionScenarios[0]?.reference ?? ''}/result`)) return withProductionOrder(response, null);
      return response;
    }, scriptedTiming());
    expect(result).toMatchObject({ outcome: 'inconclusive', commitStatus: 'error' });
    expect(fake.refunds.get('cs_test_1')).toBe(9900);
  });
});
