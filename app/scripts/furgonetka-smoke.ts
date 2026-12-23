import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { z } from 'zod';

import { createAuthE2eClient, sessionCookieOf } from '#adapters/auth/e2e-http.js';
import { FAKE_FURGONETKA_POINT } from '#adapters/furgonetka/fake.js';
import {
  API_PATHS, API_ROUTES, EXIT_CODE_BY_ERROR_CODE, checkoutSessionOutputSchema, looseEnvelopeSchema,
  ordersListOutputSchema, publicPaymentConfigOutputSchema, shipxContracts, simulatePurchaseOutputSchema,
} from '#core/contract/index.js';
import { FURGONETKA_PATHS, furgonetkaContracts, furgonetkaOrderContracts } from '#core/contract/furgonetka.js';
import { checkoutShippingSnapshotSchema, SMOKE_TENANT_CREATOR_EMAIL, SMOKE_TENANT_ID, SMOKE_TENANT_SLUG, type ShippingRate } from '#core/domain/index.js';

import { createAuthE2eTransport } from './auth-e2e-transport.js';
import type { RunResult } from './server-harness.js';
import { SmokeFailure } from './smoke-failure.js';

const pointBuyer = 'furgonetka-point@example.org';
const doorBuyer = 'furgonetka-door@example.org';
const phone = '+48 500 000 000';
const pointFee = 1379;
const doorFee = 2179;
const checkoutSnapshotRow = z.object({ id: z.string(), shipping: checkoutShippingSnapshotSchema });
const shipmentMailRow = z.object({ payload: z.object({ shipment: z.object({ trackingNumber: z.string(), trackingUrl: z.string().nullable() }) }) });

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(`Furgonetka: ${message}`);
}

const readOk = <S extends z.ZodType>(schema: S, value: unknown, step: string): z.output<S> => {
  const result = looseEnvelopeSchema.safeParse(value);
  assert(result.success && result.data.ok, `${step} did not return a success envelope`);
  const data = schema.safeParse(result.data.data);
  assert(data.success, `${step} returned data outside the contract`);
  return data.data;
};
const cliOk = <S extends z.ZodType>(schema: S, result: RunResult, step: string): z.output<S> => {
  assert(result.code === 0, `${step} failed (CLI exit ${result.code})`);
  return readOk(schema, JSON.parse(result.stdout), step);
};
const cliError = (result: RunResult, code: 'validation', step: string): void => {
  const envelope = looseEnvelopeSchema.safeParse(JSON.parse(result.stdout));
  assert(result.code === EXIT_CODE_BY_ERROR_CODE[code] && envelope.success && !envelope.data.ok && envelope.data.error.code === code,
    `${step} did not return ${code}`);
};

export const runFurgonetkaSmoke = async ({ url, databaseUrl, productId, productCents, webhookSecret, legacyRate, cli }: {
  url: string; databaseUrl: string; productId: string; productCents: number; webhookSecret: string; legacyRate: ShippingRate;
  cli(args: string[], actor: 'owner' | 'buyer', env?: NodeJS.ProcessEnv): Promise<RunResult>;
}): Promise<void> => {
  const origin = new URL(url);
  origin.hostname = `${SMOKE_TENANT_SLUG}.localhost`;
  const transport = createAuthE2eTransport(url, origin.origin);
  const login = await createAuthE2eClient(transport).signInEmailResponse({ email: SMOKE_TENANT_CREATOR_EMAIL, password: 'demo-password-15' });
  const cookie = sessionCookieOf(login);
  assert(login.status === 200 && cookie !== null, 'verified owner did not get a browser session');
  const request = (path: string, body?: unknown) => transport.request(new URL(path, url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin: origin.origin, cookie: `${cookie.name}=${cookie.value}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const listServices = async (slot: 'sandbox' | 'production') => {
    const clientSecret = `fake-app-${slot}-fixture`;
    const configured = cliOk(furgonetkaContracts.configure.output, await cli([
      'tenant', 'furgonetka-set', '--slot', slot, '--client-id', `fake-app-${slot}`, '--client-secret-env', 'SMOKE_FURGONETKA_SECRET',
    ], 'owner', { SMOKE_FURGONETKA_SECRET: clientSecret }), `configure ${slot}`);
    assert(configured.status === 'disconnected' && configured.clientSecret !== null && configured.clientSecret !== clientSecret,
      `${slot} did not mask the OAuth app secret`);
    const settings = cliOk(furgonetkaContracts.settings.output, await cli(['tenant', 'furgonetka'], 'owner'), 'show settings');
    assert(settings.redirectUri === new URL(FURGONETKA_PATHS.callback, origin).href, 'OAuth callback is not on the canonical workspace origin');
    const started = await request(FURGONETKA_PATHS.start, { slot });
    assert(started.ok, `OAuth start failed for ${slot} (HTTP ${started.status})`);
    const { url: next } = readOk(furgonetkaContracts.start.output, await started.json(), 'OAuth start');
    const callback = new URL(next);
    assert(`${callback.origin}${callback.pathname}` === settings.redirectUri, 'fake OAuth tried to leave the callback origin');
    const finish = () => request(`${callback.pathname}${callback.search}`);
    const connected = await finish();
    assert(connected.status === 303 && connected.headers.get('location') === '/panel/integrations?furgonetka=connected#carriers'
      && connected.headers.get('cache-control')?.includes('no-store') && connected.headers.get('referrer-policy') === 'no-referrer',
    `OAuth callback failed or returned unsafe headers for ${slot} (HTTP ${connected.status})`);
    const replay = await finish();
    assert(replay.status === 303 && replay.headers.get('location') === '/panel/integrations?furgonetka=failed#carriers', 'OAuth callback replay succeeded');
    return cliOk(furgonetkaContracts.services.output, await cli(['tenant', 'furgonetka-services', '--slot', slot], 'owner'), `list ${slot} services`);
  };
  const [sandboxPoint, sandboxDoor] = await listServices('sandbox');
  const [productionPoint, productionDoor] = await listServices('production');
  const defaults = {
    sender: { name: 'Example Sender', email: 'sender@example.org', phone: '+48500000000', street: 'Example Street 1', city: 'Warsaw', postcode: '00-001' },
    sendingPoints: { dpd: 'any_apm', orlen: null }, parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1, contents: 'Example parcel' },
    labelMode: 'digital',
  };
  const savedDefaults = await request(FURGONETKA_PATHS.configure, { slot: 'sandbox', defaults });
  assert(savedDefaults.ok, `save sandbox defaults failed (HTTP ${savedDefaults.status})`);
  const settings = cliOk(furgonetkaContracts.settings.output, await cli(['tenant', 'furgonetka'], 'owner'), 'read both connections');
  assert(settings.slots.sandbox.status === 'connected' && settings.slots.production.status === 'connected'
    && settings.slots.sandbox.defaults?.labelMode === 'digital' && settings.slots.sandbox.defaults.sendingPoints['dpd'] === 'any_apm'
    && settings.slots.sandbox.defaults.printFormat === 'pdf_a6' && settings.slots.production.defaults === null,
  'sandbox sender and label defaults did not stay in their slot');
  assert(sandboxPoint !== undefined && sandboxDoor !== undefined && productionPoint !== undefined && productionDoor !== undefined
    && sandboxPoint.companyId !== productionPoint.companyId && sandboxDoor.serviceId !== productionDoor.serviceId,
  'fake catalogue did not separate the slots');
  const binding = ({ companyId, serviceId }: typeof sandboxPoint) => ({ companyId, serviceId });
  const point: ShippingRate = { id: 'broker-point', label: 'Broker parcel locker', amountCents: pointFee, vatRatePercent: 23, active: true,
    carrier: 'furgonetka', pickupPoint: 'furgonetka_point', furgonetka: { carrierCode: productionPoint.carrierCode,
      carrierLabel: productionPoint.carrierLabel, pointType: 'parcel_machine', services: { sandbox: binding(sandboxPoint), production: binding(productionPoint) } } };
  const door: ShippingRate = { id: 'broker-door', label: 'Broker courier', amountCents: doorFee, vatRatePercent: 23, active: true,
    carrier: 'furgonetka', pickupPoint: 'none', furgonetka: { carrierCode: sandboxDoor.carrierCode,
      carrierLabel: sandboxDoor.carrierLabel, services: { sandbox: binding(sandboxDoor) } } };
  const saveRates = async (pointRate: ShippingRate) => {
    const result = await cli(['tenant', 'settings-set', '--shipping-rates', JSON.stringify([legacyRate, pointRate, door])], 'owner');
    assert(result.code === 0, `save delivery options failed (CLI exit ${result.code})`);
  };
  await saveRates(point);
  const payment = await transport.request(new URL(API_PATHS.publicPaymentConfig, url));
  const packet: unknown = await payment.json();
  const config = readOk(publicPaymentConfigOutputSchema, packet, 'public payment configuration');
  assert(config.stripeConfigured && config.furgonetkaMap === undefined && config.shippingRates.some((rate) => rate.id === legacyRate.id)
    && config.shippingRates.some((rate) => rate.id === point.id && rate.amountCents === pointFee)
    && !config.shippingRates.some((rate) => rate.id === door.id) && !/"(?:serviceId|companyId)"/u.test(JSON.stringify(packet)),
  'public configuration did not keep ShipX, sandbox-only rates or internal bindings correctly separated');
  const pointCheckout = ['checkout', 'session', '--product', productId, '--email', pointBuyer, '--accept-terms', '--shipping-rate', point.id,
    '--shipping-phone', phone, '--pickup-point-provider', 'furgonetka', '--pickup-point'];
  cliError(await cli([...pointCheckout, FAKE_FURGONETKA_POINT.code.toUpperCase()], 'buyer'), 'validation', 'wrong-case point');
  const checkout = cliOk(checkoutSessionOutputSchema, await cli([...pointCheckout, FAKE_FURGONETKA_POINT.code], 'buyer'), 'point checkout');
  if (checkout.url === undefined) throw new Error('Expected a hosted checkout URL');
  const sessionUrl = new URL(checkout.url);
  assert(sessionUrl.origin === 'https://fake.checkout.local', 'checkout did not select the fake payment adapter');
  const sessionId = sessionUrl.pathname.slice(1);

  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    const snapshot = checkoutSnapshotRow.parse((await db.query(
      'select id, shipping from checkout_snapshots where tenant_id = $1 and provider_session_id = $2', [SMOKE_TENANT_ID, sessionId],
    )).rows[0]);
    assert(snapshot.shipping.furgonetka?.companyId === productionPoint.companyId && snapshot.shipping.furgonetka.serviceId === productionPoint.serviceId
      && snapshot.shipping.pickupPoint?.code === FAKE_FURGONETKA_POINT.code && snapshot.shipping.pickupPoint.name === FAKE_FURGONETKA_POINT.name
      && snapshot.shipping.pickupPoint.verified !== false && snapshot.shipping.amountCents === pointFee, 'point checkout snapshot lost the verified production selection');
    await saveRates({ ...point, amountCents: pointFee + 100 });
    const event = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'checkout.session.completed', livemode: true, data: { object: {
      id: sessionId, payment_status: 'paid', amount_total: productCents + pointFee, shipping_cost: { amount_total: pointFee },
      customer_details: { email: pointBuyer }, metadata: { tenantId: SMOKE_TENANT_ID, productId, checkoutSnapshotId: snapshot.id },
      collected_information: { shipping_details: { name: 'Example Buyer', address: { line1: 'Example Street 2', postal_code: '00-001', city: 'Warsaw', country: 'PL' } } },
    } } });
    const paid = cliOk(z.object({ processed: z.boolean() }), await cli([
      'stripe', 'deliver-webhook', '--tenant-id', SMOKE_TENANT_ID, '--webhook-secret', webhookSecret, '--event', event,
    ], 'buyer'), 'complete point checkout');
    assert(paid.processed, 'fake Stripe webhook did not fulfil the checkout');
    const simulated = cliOk(simulatePurchaseOutputSchema, await cli([
      'simulate-purchase', '--product', productId, '--email', doorBuyer, '--shipping-rate', door.id, '--shipping-phone', phone, '--accept-terms',
    ], 'buyer'), 'simulate sandbox door checkout');
    const orders = cliOk(ordersListOutputSchema, await cli(['orders', 'list', '--fulfilment', 'to_pack'], 'owner'), 'read orders to pack').orders;
    const live = orders.find((order) => order.memberEmail === pointBuyer);
    const test = orders.find((order) => order.id === simulated.orderId);
    assert(live !== undefined && live.shipping?.furgonetka?.serviceId === productionPoint.serviceId && live.shipping.amountCents === pointFee
      && live.shipping.pickupPoint?.code === FAKE_FURGONETKA_POINT.code, 'paid order did not keep its immutable point snapshot');
    assert(test !== undefined && test.shipping?.furgonetka?.serviceId === sandboxDoor.serviceId && test.shipping.furgonetka.companyId === sandboxDoor.companyId
      && test.shipping.pickupPoint === null && test.shipping.amountCents === doorFee && test.shipping.address.country === 'PL',
    'door order did not keep its sandbox service and delivery address');
    const wrongCarrier = cliOk(shipxContracts.shipxShipment.output, await cli(['orders', 'shipx', 'show', live.id], 'owner'), 'ShipX readiness');
    assert(wrongCarrier.reason === 'not_inpost', 'ShipX accepted a Furgonetka order');
    assert((await request(FURGONETKA_PATHS.configure, { slot: 'production', defaults })).ok, 'save production sender defaults for fake purchase');
    const buy = async (orderId: string, args: string[]) => {
      const trackingFrom = (result: RunResult) => cliOk(furgonetkaOrderContracts.furgonetkaBuy.output, result, 'quote-confirmed purchase');
      const command = async () => {
        const quote = cliOk(furgonetkaOrderContracts.furgonetkaQuote.output, await cli(['orders', 'furgonetka', 'quote', orderId, ...args], 'owner'), 'quote');
        assert(quote.grossCents === 1549, 'carrier quote did not use the provider price');
        return trackingFrom(await cli(['orders', 'furgonetka', 'buy', orderId, ...args, '--confirmation', quote.handle], 'owner'));
      };
      const terms = await command();
      assert(terms.state === 'regulations_required' && terms.consent !== undefined, 'initial purchase skipped owner consent');
      const accept = await request(API_ROUTES.furgonetkaConsent.path.replace(':orderId', encodeURIComponent(orderId)), { consent: terms.consent });
      const accepted = readOk(furgonetkaOrderContracts.furgonetkaConsent.output, await accept.json(), 'accept carrier terms');
      assert(accepted.state === 'staged', 'carrier consent placed a paid order');
      const bought = await command();
      assert(bought.state === 'bought' && bought.packageId === terms.packageId && bought.trackingNumber !== null, 'purchase did not confirm the staged package and store tracking');
      return bought;
    };
    const printed = await buy(live.id, ['--format', 'pdf_a6', '--receiver-company', 'Example Company']);
    const digital = await buy(test.id, []);
    const label = await request(API_ROUTES.furgonetkaLabel.path.replace(':orderId', encodeURIComponent(live.id)), {});
    assert(label.status === 200 && label.headers.get('content-type') === 'application/pdf' && (await label.text()).startsWith('%PDF-'), 'printed order did not return a PDF label');
    const code = await request(API_ROUTES.furgonetkaSendingCode.path.replace(':orderId', encodeURIComponent(test.id)), {});
    assert(readOk(furgonetkaOrderContracts.furgonetkaSendingCode.output, await code.json(), 'read sending code').code !== null, 'digital order did not return a sending code');
    for (const [order, expected] of [[live, printed], [test, digital]] as const) {
      assert(expected.trackingNumber !== null, 'tracking was not available for dispatch');
      const dispatch = async () => {
        const refreshed = cliOk(furgonetkaOrderContracts.furgonetkaRefresh.output,
          await cli(['orders', 'furgonetka', 'refresh', order.id, '--mark-shipped'], 'owner'), 'dispatch through Furgonetka');
        assert(refreshed.state === 'bought' && refreshed.trackingNumber === expected.trackingNumber, 'dispatch changed the confirmed tracking number');
        const shipped = cliOk(ordersListOutputSchema, await cli(['orders', 'list', '--fulfilment', 'shipped'], 'owner'), 'read shipped orders')
          .orders.find((candidate) => candidate.id === order.id);
        assert(shipped?.fulfilmentStatus === 'shipped' && shipped.shipment?.carrier === 'furgonetka' && shipped.shipment.trackingNumber === expected.trackingNumber,
          'Furgonetka did not dispatch the order with its confirmed tracking number');
      };
      await dispatch();
      await dispatch();
    }
    const mail = (recipient: string) => db.query(`select payload from email_outbox where tenant_id = $1 and "to" = $2 and kind = 'order-shipped'`, [SMOKE_TENANT_ID, recipient]);
    const liveMail = z.array(shipmentMailRow).parse((await mail(pointBuyer)).rows);
    assert(liveMail.length === 1 && liveMail[0]?.payload.shipment.trackingNumber === printed.trackingNumber && liveMail[0].payload.shipment.trackingUrl === null,
      'live dispatch did not record exactly one tracking message without a ShipX URL');
    assert((await mail(doorBuyer)).rows.length === 0, 'simulated Furgonetka dispatch queued tracking mail');
  } finally {
    await db.end();
  }
};
