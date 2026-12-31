import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import pg from 'pg';
import { z } from 'zod';

import { createAuthE2eClient } from '#adapters/auth/e2e-http.js';
import {
  API_KEY_HEADER,
  API_ROUTES,
  apiKeysShopManagementCreateOutputSchema,
  changeProposalProposedOutputSchema,
  checkoutSessionOutputSchema,
  envelopeSchema,
  orderDetailOutputSchema,
  orderFulfilmentContracts,
  ordersListOutputSchema,
  productsCreateOutputSchema,
  SHOP_CATALOG_ROUTES,
  staffRefundContracts,
  stripeWebhookOutputSchema,
} from '#core/contract/index.js';
import { DEMO_SEED_PASSWORD } from '#core/domain/index.js';

import { createAuthE2eTransport } from './auth-e2e-transport.js';
import { bootServer, delay, ephemeralPort, killServer, readServerOutput, rootDir, run } from './server-harness.js';
import { baseDatabaseUrl, dropDatabase, migrateAndSeed, setupDatabase, smokeDatabaseUrl } from './smoke-database.js';

const tenantId = 'tenant-studio';
const ownerEmail = 'creator@together.dev';
const buyer = 'rollback-buyer@example.test';
const title = 'Rollback parcel fixture';
const priceCents = 4900;
const shippingCents = 1499;
const locker = 'WAW01M';
const lockerPhone = '+48500600700';
const trackingNumber = '520000011395200025754311';
const refundCents = 500;
const proposedDescription = 'Pending rollback fixture change.';
const webhookSecret = 'whsec_previous_release_e2e';
const compliance = {
  manufacturerName: 'Example Workshop',
  manufacturerAddress: '1 Example Road, Warsaw',
  manufacturerEmail: 'maker@example.test',
  modelIdentifier: 'ROLLBACK-1',
  safetyWarnings: 'Keep away from fire.',
};

const command = async (program: string, args: string[], cwd = rootDir, label = `${program} ${args.join(' ')}`): Promise<string> => {
  const result = await run(program, args, {}, cwd);
  assert.equal(result.code, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
};

const releaseTag = /^v\d+\.\d+\.\d+$/u;
const previousRelease = async () => {
  const override = process.env['PREVIOUS_RELEASE_TAG'];
  const tag = override ?? (await command('git', ['tag', '--merged', 'HEAD', '--no-contains', 'HEAD', '--sort=-version:refname']))
    .split('\n').find((name) => releaseTag.test(name));
  assert(tag !== undefined && releaseTag.test(tag), 'No previous release tag found; fetch full Git history and tags or set PREVIOUS_RELEASE_TAG=vX.Y.Z');
  const sha = await command('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);
  const head = await command('git', ['rev-parse', 'HEAD']);
  assert.notEqual(sha, head, 'The previous release must not be HEAD');
  return { tag, sha };
};

const withReleaseCheckout = async <T>(release: { tag: string; sha: string }, action: (appDir: string) => Promise<T>): Promise<T> => {
  const checkoutRoot = process.env['PREVIOUS_RELEASE_CHECKOUT_ROOT'] ?? join(tmpdir(), 'together-previous-release');
  await mkdir(checkoutRoot, { recursive: true });
  const temporaryDir = await mkdtemp(join(checkoutRoot, 'checkout-'));
  try {
    const checkout = join(temporaryDir, 'source');
    const archive = join(temporaryDir, 'release.tar');
    await mkdir(checkout);
    await command('git', ['archive', '--format=tar', `--output=${archive}`, release.sha], dirname(rootDir), `${release.tag} source archive`);
    await command('tar', ['-xf', archive, '-C', checkout], rootDir, `${release.tag} source extraction`);
    const appDir = join(checkout, 'app');
    await command('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], appDir, `${release.tag} dependency install`);
    return await action(appDir);
  } finally {
    await rm(temporaryDir, { recursive: true, force: true });
  }
};

const withServer = async <T>(appDir: string, label: string, action: (transport: ReturnType<typeof createAuthE2eTransport>) => Promise<T>): Promise<T> => {
  const port = await ephemeralPort();
  const connectUrl = `http://127.0.0.1:${port}`;
  const origin = `http://studio.localhost:${port}`;
  const server = await bootServer({
    appDir,
    port,
    // Fresh HEAD databases may have no legacy migration journal. Probe liveness, not deploy readiness.
    healthUrl: `${connectUrl}${API_ROUTES.healthLive.path}`,
    healthFallbackUrl: `${connectUrl}${API_ROUTES.health.path}`,
    env: {
      DATABASE_URL: smokeDatabaseUrl,
      NODE_ENV: 'test',
      APP_BASE_URL: `http://localhost:${port}`,
      APP_BASE_DOMAIN: 'localhost',
      PAYMENT_PROVIDER: 'fake',
      EMAIL_PROVIDER: 'dev',
      SHOP_MANAGEMENT_KEYS: 'enabled',
      TOGETHER_VISUAL_CLOCK: undefined,
    },
    timeoutMs: 45_000,
  });
  try {
    return await action(createAuthE2eTransport(connectUrl, origin, 5_000));
  } catch (error) {
    throw new Error(`${label}: ${String(error)}\n${readServerOutput(server)}`, { cause: error });
  } finally {
    await killServer(server);
  }
};

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
  status?: number;
}

const apiFor = (transport: ReturnType<typeof createAuthE2eTransport>, sessionToken: string) =>
  async <S extends z.ZodTypeAny>(label: string, path: string, schema: S, options: RequestOptions = {}): Promise<z.output<S>> => {
    const { method = 'GET', body, headers, status = 200 } = options;
    const response = await transport.request(new URL(path, transport.connectUrl), {
      method,
      headers: {
        origin: transport.origin,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(headers ?? { authorization: `Bearer ${sessionToken}` }),
      },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const payload: unknown = await response.json().catch(() => null);
    const envelope = envelopeSchema(z.unknown()).safeParse(payload);
    const reason = envelope.success && !envelope.data.ok ? ` (${envelope.data.error.code}: ${envelope.data.error.message})` : '';
    assert.equal(response.status, status, `${label}: expected HTTP ${status}, got HTTP ${response.status}${reason}`);
    assert(envelope.success && envelope.data.ok, `${label}: expected a successful JSON response${reason}`);
    const parsed = schema.safeParse(envelope.data.data);
    assert(parsed.success, `${label}: malformed API response: ${parsed.error?.message ?? ''}`);
    return parsed.data;
  };

type Api = ReturnType<typeof apiFor>;
const authenticateOwner = async (transport: ReturnType<typeof createAuthE2eTransport>): Promise<Api> => {
  const signedIn = await createAuthE2eClient(transport).signInEmail({ email: ownerEmail, password: DEMO_SEED_PASSWORD });
  assert(signedIn.status === 200 && signedIn.token !== null, `Seeded owner sign-in failed (HTTP ${signedIn.status})`);
  return apiFor(transport, signedIn.token);
};

const orderPath = (orderId: string) => API_ROUTES.order.path.replace(':orderId', encodeURIComponent(orderId));
const refundMailPath = (refundId: string) => API_ROUTES.emailSend.path.replace(':kind', 'transactional')
  .replace(':id', encodeURIComponent(`order-refund-issued:${refundId}`));

const deliverPaymentEvent = async (api: Api, type: string, object: Record<string, unknown>) => {
  const body = JSON.stringify({ id: `evt_${randomUUID()}`, type, livemode: true, data: { object } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', webhookSecret).update(`${timestamp}.${body}`).digest('hex');
  const response = await api(`Deliver ${type}`, API_ROUTES.stripeWebhook.path.replace(':tenantId', tenantId), stripeWebhookOutputSchema, {
    method: 'POST', body, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
  });
  assert(response.processed, `Fake Stripe ${type} was not processed`);
};

const snapshotIdFor = async (sessionId: string): Promise<string> => {
  const client = new pg.Client({ connectionString: smokeDatabaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT id FROM checkout_snapshots WHERE tenant_id = $1 AND provider_session_id = $2', [tenantId, sessionId]);
    assert.equal(rows.length, 1, 'Expected one checkout snapshot for the fake Stripe session');
    return z.object({ id: z.string().min(1) }).parse(rows[0]).id;
  } finally {
    await client.end();
  }
};

const writeFixtures = async (api: Api) => {
  for (const [key, value] of [['stripe.restrictedKey', 'rk_live_previous_release_e2e'], ['stripe.webhookSecret', webhookSecret]]) {
    await api(`Configure fake ${key}`, API_ROUTES.tenantSecrets.path, z.unknown(), { method: 'POST', body: { key, value } });
  }
  await api('Set parcel locker rate', API_ROUTES.tenantSettingsUpdate.path, z.unknown(), { method: 'POST', body: {
    shippingRates: [{ id: 'locker', label: 'Parcel locker', amountCents: shippingCents, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true }],
  } });
  const { product } = await api('Create parcel product', API_ROUTES.productsCreate.path, productsCreateOutputSchema, { method: 'POST', body: {
    title, type: 'physical', deliveryMethod: 'shipping', priceCents, vatRate: 23, compliance,
  } });
  await api('Add parcel price', API_ROUTES.productPricesCreate.path, z.unknown(), { method: 'POST', body: { productId: product.id, kind: 'one_time', amountCents: priceCents } });
  await api('Publish parcel product', API_ROUTES.productsPublish.path, z.unknown(), { method: 'POST', body: { id: product.id } });
  const { url } = await api('Start parcel checkout', API_ROUTES.checkoutSession.path, checkoutSessionOutputSchema, { method: 'POST', body: {
    productId: product.id, email: buyer, termsAccepted: true,
    shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: locker }, phone: lockerPhone },
  } });
  if (url === undefined) throw new Error('Expected a hosted checkout URL');
  const sessionId = new URL(url).pathname.slice(1);
  assert(sessionId.startsWith('cs_fake_'), 'Checkout did not return a fake Stripe session');
  const paymentIntentId = `pi_${randomUUID()}`;
  await deliverPaymentEvent(api, 'checkout.session.completed', {
    id: sessionId, payment_intent: paymentIntentId, payment_status: 'paid', currency: 'pln',
    amount_total: priceCents + shippingCents, shipping_cost: { amount_total: shippingCents },
    customer_details: { email: buyer, phone: lockerPhone },
    shipping_details: { name: 'Example Buyer', address: { line1: '1 Example Road', postal_code: '00-001', city: 'Warsaw', country: 'PL' } },
    metadata: { tenantId, productId: product.id, checkoutSnapshotId: await snapshotIdFor(sessionId) },
  });
  const { orders } = await api('Find new parcel order', `${API_ROUTES.orders.path}?productId=${encodeURIComponent(product.id)}`, ordersListOutputSchema);
  const [order] = orders;
  assert(orders.length === 1 && order !== undefined, 'Expected exactly one order for the parcel fixture');
  await api('Ship parcel order', API_ROUTES.shipOrder.path.replace(':orderId', encodeURIComponent(order.id)), orderFulfilmentContracts.shipOrder.output,
    { method: 'POST', body: { carrier: 'inpost', trackingNumber } });
  const { refundable, remainderCents } = await api('Preview staff refund', API_ROUTES.orderRefundPreview.path.replace(':orderId', encodeURIComponent(order.id)),
    staffRefundContracts.orderRefundPreview.output);
  assert(refundable && remainderCents === priceCents + shippingCents, 'Expected the entire charge to be refundable');
  const { refund, created } = await api('Request staff refund', API_ROUTES.orderRefundCreate.path.replace(':orderId', encodeURIComponent(order.id)),
    staffRefundContracts.orderRefundCreate.output, { method: 'POST', body: { requestKey: 'rollback-fixture', amountCents: refundCents, expectedRemainderCents: remainderCents } });
  assert(created && refund.amountCents === refundCents, 'HEAD did not create the staff refund');
  const deadline = Date.now() + 10_000;
  for (;;) {
    const details = await api('Wait for refund settlement', orderPath(order.id), orderDetailOutputSchema);
    const stored = details.staffRefunds.find((item) => item.id === refund.id);
    if (stored?.status === 'succeeded' && stored.providerRefundId !== null) break;
    assert(Date.now() < deadline, `HEAD staff refund did not settle: ${stored?.status ?? 'missing'}`);
    await delay(150);
  }
  await deliverPaymentEvent(api, 'charge.refunded', {
    id: 'ch_rollback_fixture', payment_intent: paymentIntentId, amount: priceCents + shippingCents,
    amount_refunded: refundCents, refunded: false, currency: 'pln',
  });
  const { secret } = await api('Issue propose-mode key', API_ROUTES.apiKeysShopManagementCreate.path, apiKeysShopManagementCreateOutputSchema, { method: 'POST', body: {
    name: 'Rollback proposal fixture', mode: 'propose', scopes: ['shop:catalog:read', 'shop:catalog:write'],
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  } });
  const { proposal } = await api('Submit product proposal', SHOP_CATALOG_ROUTES.updateProduct.path, changeProposalProposedOutputSchema, {
    method: 'POST', status: 202, headers: { [API_KEY_HEADER]: secret }, body: { id: product.id, description: proposedDescription },
  });
  assert.equal(proposal.status, 'pending', 'HEAD did not leave the proposal pending');
  return { orderId: order.id, productId: product.id, refundId: refund.id, proposalId: proposal.id };
};

const readFixtures = async (api: Api, fixture: Awaited<ReturnType<typeof writeFixtures>>) => {
  const checks = await Promise.allSettled([
    api('Previous release reads shipped parcel order', orderPath(fixture.orderId), z.object({
      order: z.object({
        id: z.literal(fixture.orderId),
        status: z.literal('partially_refunded'),
        amountCents: z.literal(priceCents + shippingCents),
        fulfilmentStatus: z.literal('shipped'),
        shipment: z.object({ trackingNumber: z.literal(trackingNumber) }),
        shipping: z.object({ pickupPoint: z.object({ code: z.literal(locker) }) }),
        lines: z.array(z.object({ productType: z.string() })).refine((lines) => lines.some((line) => line.productType === 'shipping'), 'Missing shipping line'),
      }),
      staffRefunds: z.array(z.object({ id: z.string(), amountCents: z.number(), status: z.string() }))
        .refine((refunds) => refunds.some((refund) => refund.id === fixture.refundId && refund.amountCents === refundCents && refund.status === 'succeeded'), 'Missing settled staff refund')
        .optional(),
    })),
    // Releases predating staff refunds expose the compatible buyer notice, not the staff-only row.
    api('Previous release reads staff refund notice', refundMailPath(fixture.refundId), z.object({ send: z.object({
      id: z.literal(`order-refund-issued:${fixture.refundId}`), recipient: z.literal(buyer),
      sourceApp: z.literal('staff-refunds'), sourceKind: z.literal('m2m-transactional'), subject: z.string().min(1),
    }) })),
    api('Previous release reads product safety information', API_ROUTES.products.path, z.object({
      products: z.array(z.object({ id: z.string() }).passthrough()),
    }).transform(({ products }) => products.find((product) => product.id === fixture.productId)).pipe(z.object({
      title: z.literal(title), compliance: z.object({
        manufacturerName: z.literal(compliance.manufacturerName), modelIdentifier: z.literal(compliance.modelIdentifier),
        safetyWarnings: z.literal(compliance.safetyWarnings),
      }),
    }))),
    api('Previous release reads pending proposal', API_ROUTES.changeProposal.path.replace(':id', encodeURIComponent(fixture.proposalId)), z.object({
      proposal: z.object({
        id: z.literal(fixture.proposalId),
        target: z.object({ kind: z.literal('product'), id: z.literal(fixture.productId) }),
        operation: z.literal('product.update'),
        status: z.literal('pending'),
        input: z.object({ description: z.literal(proposedDescription) }),
      }),
    })),
  ]);
  const failures = checks.flatMap((check) => check.status === 'rejected' ? [String(check.reason)] : []);
  assert(failures.length === 0, failures.join('\n'));
};

const started = performance.now();
try {
  const release = await previousRelease();
  console.log(`previous-release-e2e: testing ${release.tag} (${release.sha})`);
  await setupDatabase(baseDatabaseUrl);
  try {
    await migrateAndSeed(smokeDatabaseUrl);
    const fixture = await withServer(rootDir, 'HEAD writes', async (transport) => writeFixtures(await authenticateOwner(transport)));
    await withReleaseCheckout(release, (appDir) => withServer(appDir, `${release.tag} reads`, async (transport) =>
      readFixtures(await authenticateOwner(transport), fixture)));
  } finally {
    await dropDatabase(baseDatabaseUrl);
  }
  console.log(`previous-release-e2e: passed in ${((performance.now() - started) / 1000).toFixed(1)}s`);
} catch (error) {
  console.error(`previous-release-e2e: ${String(error)}`);
  process.exitCode = 1;
}
