import { Hono } from 'hono';
import { signStripeFixture } from '#adapters/payment/stripe-testing.js';
import { describe, expect, it, vi } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createOrganizationStripeWebhookReader } from '#adapters/db/organization-stripe-webhook.js';
import { createPaymentRefundRepository } from '#adapters/db/repositories.js';
import { organizations, tenants, members, products, orders } from '#adapters/db/schema.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createStripePaymentProvider } from '#adapters/payment/stripe.js';
import { err, internal, memberSubscriptionSchema, ok, type PaymentEventRejection, type StripeMode } from '#core/domain/index.js';
import type { OrganizationStripeWebhookReader, PaymentEventRejectionRepository, StripeWebhookSourcePort } from '#core/server/ports.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { createStripeWebhookSourceFake } from '#core/server/testing/payment-source-fake.js';
import { createOrganizationStripeFake } from '#core/server/testing/organization-stripe-fake.js';
import type { OrganizationStripeWebhookDeps } from '#core/server/usecases/organization-stripe-webhook.js';
import { fulfillStripeWebhook } from '#core/server/usecases/stripe-webhook.js';

import type { AppVars } from './app-vars.js';
import { registerOrganizationStripeWebhookRoute } from './organization-stripe-webhook-route.js';
import { respond } from './respond.js';

const at = '2026-11-25T12:00:00.000Z';
const current = 'whsec_current_organization';
const previous = 'whsec_previous_organization';
const testSecret = 'whsec_test_organization';
const restrictedKey = 'rk_live_organization_private';
const endpointId = 'we_organization_private';
const crypto = createSecretCrypto(Buffer.alloc(32, 17).toString('base64'));
const checkout = (metadata: Record<string, string> = { tenantId: legacyTenant.id, productId: 'course-1' }, livemode = true) => ({
  id: 'evt_paid', type: 'checkout.session.completed', livemode,
  data: { object: { id: 'cs_paid', object: 'checkout.session', metadata, customer: 'cus_buyer', customer_email: 'buyer@example.test',
    payment_status: 'paid', payment_intent: 'pi_paid', amount_total: 4900, currency: 'pln' } },
});
const invoice = () => ({
  id: 'evt_invoice_paid', type: 'invoice.paid', livemode: true,
  data: { object: { id: 'in_paid', object: 'invoice', subscription: 'sub_existing', payment_intent: 'pi_paid',
    charge: 'ch_paid', amount_paid: 4900, currency: 'pln' } },
});
const setup = () => {
  const h = createLegacyCheckoutHarness();
  h.setNow(at);
  const organization = createOrganizationStripeFake();
  for (const mode of ['live', 'test'] as const) organization.states.set(`org-1:${mode}`, {
    key: { id: mode, organizationId: 'org-1', key: mode === 'live' ? 'stripe.restrictedKey' : 'stripe.testRestrictedKey',
      ...crypto.encrypt(mode === 'live' ? restrictedKey : 'rk_test_organization_private'), maskedPreview: '••••vate', updatedAt: at },
    endpoint: { organizationId: 'org-1', mode, endpointId, ...crypto.encrypt(mode === 'live' ? current : testSecret),
      previousCiphertext: null, previousIv: null, previousAuthTag: null, previousExpiresAt: null,
      apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner' }, inherited: true,
  });
  const state = organization.states.get('org-1:live');
  if (state?.endpoint === null || state?.endpoint === undefined) throw new Error('Missing endpoint');
  const old = crypto.encrypt(previous);
  state.endpoint.previousCiphertext = old.ciphertext;
  state.endpoint.previousIv = old.iv;
  state.endpoint.previousAuthTag = old.authTag;
  state.endpoint.previousExpiresAt = '2026-11-26T12:00:00.000Z';
  const readSource = vi.fn<StripeWebhookSourcePort['read']>(async (tenantId) => tenantId !== legacyTenant.id ? null : ({
    organizationId: 'org-1', source: 'organization', latestSwitch: null, credentialDigest: '', observedAt: '2026-01-01T00:00:00.000Z',
  }));
  const findOwners = vi.fn<OrganizationStripeWebhookReader['findOwners']>(async () => []);
  const rejections: PaymentEventRejection[] = [];
  const record: PaymentEventRejectionRepository['record'] = vi.fn(async (tenantId, input) => {
    const { seenAt, ...rest } = input;
    const row = { ...rest, tenantId, firstSeenAt: seenAt, lastSeenAt: seenAt, attempts: 1, resolvedAt: null };
    rejections.push(row);
    return row;
  });
  const clientFactory = vi.fn(() => { throw new Error('Unexpected provider request'); });
  const resolve = vi.fn(async () => { throw new Error('Effective resolver must not be used'); });
  const provider = createStripePaymentProvider({
    resolver: { resolve },
    workspaceResolver: { scope: 'workspace', resolve: async () => { throw new Error('Workspace resolver must not be used'); } },
    clientFactory,
  });
  const claim = vi.spyOn(h.webhookDeps.processedPaymentEvents, 'claim');
  const upsert = vi.fn(h.checkoutDeps.tenantSecrets.upsert);
  if (h.checkoutDeps.tenants === undefined) throw new Error('Missing tenant repository');
  const deps: OrganizationStripeWebhookDeps & { tenantSecrets: typeof h.checkoutDeps.tenantSecrets } = {
    ...h.webhookDeps, tenants: { ...h.checkoutDeps.tenants, findById: async (id) => ({ ...legacyTenant, id }) }, payment: provider,
    organizationStripe: organization.repository, organizationStripeWebhook: { findOwners, isLinked: vi.fn(async (tenantId) => tenantId === legacyTenant.id || tenantId === 'own-source-workspace') },
    stripeWebhookSource: createStripeWebhookSourceFake(() => deps, readSource),
    secretCrypto: crypto, tenantSecrets: { ...h.checkoutDeps.tenantSecrets, upsert },
    paymentEventRejections: { recordSourceRefusal: vi.fn(async (tenantId, input) => { await record(tenantId, input); }), record, resolve: vi.fn(async () => undefined), listUnresolved: async () => rejections },
  };
  const app = new Hono<AppVars>();
  const seamFailures: unknown[] = [];
  app.onError((error) => {
    seamFailures.push(error);
    return respond(err(internal()));
  });
  registerOrganizationStripeWebhookRoute(app, deps);
  const deliver = async (body: unknown = checkout(), secret = current, mode: StripeMode = 'live', org = 'org-1') => {
    const payload = JSON.stringify(body);
    const response = await app.request(`http://localhost/api/webhooks/stripe-organization/${org}${mode === 'test' ? '?mode=test' : ''}`, {
      method: 'POST', body: payload, headers: { 'stripe-signature': signStripeFixture(payload, secret) },
    });
    return { status: response.status, body: await response.json() };
  };
  const untouched = (errors: readonly string[] = []) => {
    expect(claim).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(h.orders).toEqual([]);
    expect(h.errors).toEqual(errors);
    expect(h.warnings).toEqual([]);
  };
  return { h, organization, state, readSource, findOwners, claim, upsert, deps, deliver, untouched, rejections, provider, seamFailures, clientFactory, resolve };
};
const ignored = { status: 200, body: { ok: true, data: { received: true, processed: false } } };

describe('organization Stripe webhook route', () => {
  it('records an unambiguous previous owner without metadata but never an ambiguous owner', async () => {
    const t = setup();
    t.readSource.mockResolvedValue({ organizationId: 'org-1', source: 'workspace', credentialDigest: 'digest', observedAt: at,
      latestSwitch: { id: 'return', organizationId: 'org-1', at, change: { to: 'workspace', sameAccountProof: false } } });
    const database = await createTestDatabase('together_inactive_owner_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
    try {
      await database.db.insert(organizations).values({ id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
      const addOwner = async (tenantId: string) => {
        await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', organizationId: 'org-1', createdAt: at });
        await database.db.insert(members).values({ id: 'buyer', tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: at });
        await database.db.insert(products).values({ id: 'course', tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
        await database.db.insert(orders).values({ id: `order-${tenantId}`, tenantId, memberId: 'buyer', productId: 'course', kind: 'one_time',
          status: 'paid', provider: 'stripe', providerObjectIds: { invoice: 'in_paid' }, amountCents: 4900, currency: 'PLN', createdAt: at });
      };
      await addOwner(legacyTenant.id);
      t.findOwners.mockImplementation(createOrganizationStripeWebhookReader(database.db).findOwners);
      t.deps.paymentRefunds = createPaymentRefundRepository(database.db);
      expect(await t.deliver(invoice())).toEqual(ignored);
      expect(t.rejections).toMatchObject([{ eventId: 'evt_invoice_paid', eventType: 'invoice.paid', reasonCode: 'conflict' }]);
      expect(t.claim).not.toHaveBeenCalled();
      expect(t.clientFactory).not.toHaveBeenCalled();
      expect(t.upsert).not.toHaveBeenCalled();
      await addOwner('other');
      expect(await t.deliver(invoice())).toEqual(ignored);
      expect(t.rejections).toHaveLength(1);
    } finally { await database.close(); }
  }, 60_000);

  it('fulfills a signed current-secret event once with the existing fulfillment and duplicate rule', async () => {
    const t = setup();
    expect(await t.deliver()).toEqual({ status: 200, body: { ok: true, data: { received: true, processed: true } } });
    expect(t.h.orders).toHaveLength(1);
    expect(t.h.orders[0]).toMatchObject({ tenantId: legacyTenant.id, status: 'paid', amountCents: 4900, providerObjectIds: { checkoutSession: 'cs_paid' } });
    expect(await t.deliver()).toEqual(ignored);
    const payloadRaw = JSON.stringify(checkout());
    const mapped = await t.provider.verifyWebhookEvent({ tenantId: legacyTenant.id, mode: 'live', payloadRaw, webhookSecret: current,
      signatureHeader: signStripeFixture(payloadRaw, current) });
    if (!mapped.ok) throw new Error('Expected mapped event');
    expect(await fulfillStripeWebhook(legacyTenant, { ...mapped.value, mode: 'live' }, t.h.webhookDeps)).toEqual(ok({ processed: false }));
    expect(t.h.orders).toHaveLength(1);
    expect(t.findOwners).not.toHaveBeenCalled();
  });

  it.each(['foreign-workspace', 'own-source-workspace'])('ignores metadata naming %s without workspace writes', async (tenantId) => {
    const t = setup();
    expect(await t.deliver(checkout({ tenantId, productId: 'course-1' }))).toEqual(ignored);
    t.untouched(tenantId === 'foreign-workspace' ? [] : [`[organization-stripe-webhook] inactive-source tenant=${tenantId} mode=live event=evt_paid type=checkout.session.completed`]);
    expect(t.findOwners).not.toHaveBeenCalled();
  });

  it('treats a workspace linked elsewhere exactly like an unknown id before tenant access or locking', async () => {
    const t = setup();
    const findById = vi.spyOn(t.deps.tenants, 'findById');
    const inspect = vi.spyOn(t.deps.stripeWebhookSource, 'inspect');
    const run = vi.spyOn(t.deps.stripeWebhookSource, 'run');
    const recheck = vi.spyOn(t.deps.stripeWebhookSource, 'recheckAndRun');
    const foreign = await t.deliver(checkout({ tenantId: 'foreign-workspace' }));
    expect(await t.deliver(checkout({ tenantId: 'unknown-workspace' }))).toEqual(foreign);
    expect(foreign).toEqual(ignored);
    expect(t.deps.organizationStripeWebhook.isLinked).toHaveBeenCalledWith('foreign-workspace', 'org-1');
    expect(findById).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(recheck).not.toHaveBeenCalled();
    expect(t.readSource).not.toHaveBeenCalled();
    expect(t.resolve).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
    t.untouched();
  });

  it('returns the workspace webhook not-found response for a resolved suspended workspace without writes', async () => {
    const t = setup();
    const findById = vi.spyOn(t.deps.tenants, 'findById').mockResolvedValue({ ...legacyTenant, status: 'suspended' });
    expect(await t.deliver(checkout(undefined, false), testSecret, 'test')).toEqual({
      status: 404, body: { ok: false, error: { code: 'not_found', message: 'Not found' } },
    });
    expect(findById).toHaveBeenCalledExactlyOnceWith(legacyTenant.id);
    t.untouched();
  });

  it('acknowledges a resolved workspace that no longer exists without writing', async () => {
    const t = setup();
    const findById = vi.spyOn(t.deps.tenants, 'findById').mockResolvedValue(null);
    expect(await t.deliver()).toEqual(ignored);
    expect(findById).toHaveBeenCalledExactlyOnceWith(legacyTenant.id);
    t.untouched();
  });

  it('ignores conflicting signed metadata rather than falling back to a stored owner', async () => {
    const t = setup();
    t.findOwners.mockResolvedValue([legacyTenant.id]);
    const body = checkout();
    expect(await t.deliver({ ...body, data: { object: { ...body.data.object, customer: { id: 'cus_buyer', metadata: { tenantId: 'other' } } } } })).toEqual(ignored);
    t.untouched();
    expect(t.findOwners).not.toHaveBeenCalled();
  });

  it.each(['expanded payment', 'nested list', 'empty workspace id'])('checks all signed metadata including %s', async (location) => {
    const t = setup();
    const body = checkout();
    const extra = location === 'expanded payment'
      ? { payment_intent: { id: 'pi_paid', metadata: { tenantId: 'other' } } }
      : location === 'nested list'
        ? { lines: { data: [{ metadata: { tenantId: 'other' } }] } }
        : { metadata: { ...body.data.object.metadata, tenantId: '' } };
    expect(await t.deliver({ ...body, data: { object: { ...body.data.object, ...extra } } })).toEqual(ignored);
    t.untouched();
    expect(t.findOwners).not.toHaveBeenCalled();
  });

  it.each([
    { owners: [], errors: [] },
    { owners: [legacyTenant.id, 'other'], errors: ['[organization-stripe-webhook] owner-conflict'] },
  ])('acknowledges a metadata-free checkout with $owners.length eligible stored owners', async ({ owners, errors }) => {
    const t = setup();
    t.findOwners.mockResolvedValue(owners);
    expect(await t.deliver(checkout({ productId: 'course-1' }))).toEqual(ignored);
    t.untouched(errors);
  });

  it('resolves a metadata-free event only through the organization and mode scoped owner reader', async () => {
    const t = setup();
    t.findOwners.mockResolvedValue([legacyTenant.id]);
    const stored = memberSubscriptionSchema.parse({ id: 'local-subscription', tenantId: legacyTenant.id,
      memberId: 'member-buyer', productId: 'course-1', priceId: 'price-1', provider: 'stripe',
      providerSubscriptionId: 'sub_existing', status: 'active', currentPeriodEnd: at, cancelAtPeriodEnd: false,
      couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: at, updatedAt: at });
    t.deps.subscriptions.findByProviderSubscriptionId = async (tenantId, subscriptionId) =>
      tenantId === legacyTenant.id && subscriptionId === 'sub_existing' ? stored : null;
    const update = vi.spyOn(t.deps.subscriptions, 'update');
    expect(await t.deliver({ id: 'evt_subscription', type: 'customer.subscription.updated', livemode: true,
      data: { object: { id: 'sub_existing', customer: 'cus_buyer', status: 'canceled', cancel_at_period_end: false } } }))
      .toEqual({ status: 200, body: { ok: true, data: { received: true, processed: true } } });
    expect(t.findOwners).toHaveBeenCalledWith('org-1', 'live', { subscription: 'sub_existing', customer: 'cus_buyer' });
    expect(t.readSource).toHaveBeenCalledWith(legacyTenant.id, 'live', 'org-1');
    expect(update).toHaveBeenCalledWith(legacyTenant.id, expect.objectContaining({ id: 'local-subscription', status: 'canceled' }));
    expect(t.h.errors).not.toContain('[organization-stripe-webhook] owner-conflict');
  });

  it.each([
    { owners: [], tenantId: null },
    { owners: [legacyTenant.id], tenantId: legacyTenant.id },
    { owners: [legacyTenant.id, 'other'], tenantId: null },
  ])('looks up all invoice references and verifies again only for one linked owner: $owners', async ({ owners, tenantId }) => {
    const t = setup();
    t.findOwners.mockResolvedValue(owners);
    const verify = vi.spyOn(t.provider, 'verifyWebhookEvent');
    expect(await t.deliver(invoice())).toEqual(ignored);
    expect(t.findOwners).toHaveBeenCalledExactlyOnceWith('org-1', 'live', {
      invoice: 'in_paid', subscription: 'sub_existing', paymentIntent: 'pi_paid', charge: 'ch_paid',
    });
    expect(verify.mock.calls.map(([input]) => input.tenantId)).toEqual(tenantId === null ? [null] : [null, tenantId]);
  });

  it('routes tenant-bound invoice verification rejections through the internal error seam', async () => {
    const t = setup();
    t.findOwners.mockResolvedValue([legacyTenant.id]);
    const findBySubscription = vi.spyOn(t.deps.subscriptions, 'findByProviderSubscriptionId')
      .mockRejectedValueOnce(new Error('Invoice ownership lookup failed'));
    expect(await t.deliver(invoice())).toEqual({
      status: 500, body: { ok: false, error: { code: 'internal', message: 'Internal error' } },
    });
    expect(findBySubscription).toHaveBeenCalledExactlyOnceWith(legacyTenant.id, 'sub_existing');
    expect(t.seamFailures).toEqual([new Error('Organization webhook processing failed')]);
    t.untouched();
  });

  it('returns the same public failure for every unauthenticated slot and signature failure', async () => {
    const wrongSignature = setup();
    const expected = await wrongSignature.deliver(checkout(), 'whsec_wrong');
    expect(expected.status).toBe(400);
    const unknown = setup();
    expect(await unknown.deliver(checkout(), current, 'live', 'missing')).toEqual(expected);
    for (const failure of ['missing-key', 'missing-endpoint', 'unreadable-key', 'unreadable-secret', 'wrong-mode'] as const) {
      const t = setup();
      const { key, endpoint } = t.state;
      if (key === null || endpoint === null) throw new Error('Missing fixture');
      if (failure === 'missing-key') t.state.key = null;
      if (failure === 'missing-endpoint') t.state.endpoint = null;
      if (failure === 'unreadable-key') key.ciphertext = 'unreadable';
      if (failure === 'wrong-mode') Object.assign(key, crypto.encrypt('rk_test_wrong_slot'));
      if (failure === 'unreadable-secret') {
        endpoint.ciphertext = 'unreadable';
        endpoint.previousExpiresAt = null;
      }
      expect(await t.deliver(), failure).toEqual(expected);
      t.untouched();
    }
  });

  it('gives a stored slot that cannot be parsed the same public failure and one fixed marker', async () => {
    const expected = await setup().deliver(checkout(), 'whsec_wrong');
    const t = setup();
    t.organization.repository.loadSlot = async () => ({ status: 'unreadable' });
    const answer = await t.deliver();
    expect(answer).toEqual(expected);
    expect(t.h.errors).toEqual(['[organization-stripe-webhook] slot-unreadable']);
    expect(t.seamFailures).toEqual([]);
    t.h.errors.length = 0;
    t.untouched();
    expect(JSON.stringify(answer)).not.toMatch(/whsec_|rk_live_/);
  });

  it('passes an unavailable database to the error seam as an infrastructure failure, not a signature failure', async () => {
    const t = setup();
    t.organization.repository.loadSlot = async () => { throw new Error(`database unavailable ${restrictedKey}`); };
    const answer = await t.deliver();
    expect(answer).toEqual({ status: 500, body: { ok: false, error: { code: 'internal', message: 'Internal error' } } });
    expect(t.seamFailures).toHaveLength(1);
    expect(t.h.errors).toEqual([]);
    t.untouched();
    expect(JSON.stringify([answer, String(t.seamFailures[0])])).not.toContain(restrictedKey);
  });

  it('accepts the previous secret before expiry', async () => {
    const t = setup();
    expect(await t.deliver(checkout(), previous)).toMatchObject({ status: 200, body: { data: { processed: true } } });
  });

  it('accepts an unexpired previous secret when the current secret cannot decrypt', async () => {
    const t = setup();
    if (t.state.endpoint === null) throw new Error('Missing endpoint');
    t.state.endpoint.ciphertext = 'unreadable';
    expect(await t.deliver(checkout(), previous)).toEqual({
      status: 200, body: { ok: true, data: { received: true, processed: true } },
    });
  });

  it.each(['2026-11-26T12:00:00.000Z', '2026-11-27T12:00:00.000Z'])('refuses the previous secret at or after expiry: %s', async (now) => {
    const t = setup();
    t.h.setNow(now);
    expect(await t.deliver(checkout(), previous)).toMatchObject({ status: 400, body: { ok: false } });
    t.untouched();
  });

  it.each(['whsec_wrong', 'whsec_other_organization', testSecret])('rejects an unrelated signing secret: %s', async (secret) => {
    const t = setup();
    const result = await t.deliver(checkout(), secret);
    expect(result).toMatchObject({ status: 400, body: { ok: false } });
    for (const value of [secret, current, previous, restrictedKey, endpointId]) expect(JSON.stringify(result)).not.toContain(value);
    t.untouched();
  });

  it.each(['live', 'test'] as const)('ignores an event from the other mode on the %s slot', async (mode) => {
    const t = setup();
    expect(await t.deliver(checkout(undefined, mode === 'test'), mode === 'test' ? testSecret : current, mode)).toEqual(ignored);
    t.untouched();
  });

  it('accepts the test slot and records its timestamp only for the resolved workspace', async () => {
    const t = setup();
    expect(await t.deliver(checkout(undefined, false), testSecret, 'test')).toEqual(ignored);
    expect(t.upsert).toHaveBeenCalledOnce();
    expect(t.upsert).toHaveBeenCalledWith(legacyTenant.id, expect.objectContaining({ tenantId: legacyTenant.id, key: 'stripe.testLastEventAt' }));
    expect(t.h.orders).toEqual([]);
  });

  it('does not accept this organization secret on another configured organization', async () => {
    const t = setup();
    if (t.state.endpoint === null || t.state.key === null) throw new Error('Missing configuration');
    t.organization.states.set('org-2:live', {
      key: { ...t.state.key, organizationId: 'org-2' }, inherited: false,
      endpoint: { ...t.state.endpoint, organizationId: 'org-2', ...crypto.encrypt('whsec_org2'),
        previousCiphertext: null, previousIv: null, previousAuthTag: null, previousExpiresAt: null },
    });
    expect(await t.deliver(checkout(), current, 'live', 'org-2')).toMatchObject({ status: 400 });
    t.untouched();
  });

  it('records a resolved paid-checkout refusal through the existing refusal repository', async () => {
    const t = setup();
    expect(await t.deliver(checkout({ tenantId: legacyTenant.id, productId: 'missing-product' }))).toMatchObject({ body: { ok: false } });
    expect(t.rejections).toHaveLength(1);
    expect(t.rejections[0]).toMatchObject({ tenantId: legacyTenant.id, eventId: 'evt_paid' });
    for (const value of [current, previous, restrictedKey, endpointId]) expect(JSON.stringify(t.rejections)).not.toContain(value);
  });

  it.each(['refused', 'accepted'] as const)('preserves the provider answer when recording an %s outcome throws and settles the retry', async (outcome) => {
    const body = outcome === 'refused' ? checkout({ tenantId: legacyTenant.id, productId: 'missing-product' }) : checkout();
    const expected = await setup().deliver(body);
    const t = setup();
    const write = outcome === 'refused'
      ? vi.spyOn(t.deps.paymentEventRejections, 'record')
      : vi.spyOn(t.deps.paymentEventRejections, 'resolve');
    write.mockRejectedValueOnce(new Error('Outcome persistence unavailable'));

    expect(await t.deliver(body)).toEqual(expected);
    expect(write).toHaveBeenCalledOnce();
    expect(t.h.errors.filter((message) => message.includes('could not record outcome'))).toEqual([
      `[stripe-webhook] could not record outcome tenant=${legacyTenant.id} event=evt_paid`,
    ]);
    expect(t.seamFailures).toEqual([]);
    expect(t.rejections).toEqual([]);
    expect(t.h.orders).toHaveLength(outcome === 'accepted' ? 1 : 0);

    expect(await t.deliver(body)).toEqual(outcome === 'accepted' ? ignored : expected);
    expect(write).toHaveBeenCalledTimes(2);
    expect(t.rejections).toHaveLength(outcome === 'refused' ? 1 : 0);
    if (outcome === 'refused') expect(t.rejections[0]).toMatchObject({ eventId: 'evt_paid', reasonCode: 'not_found', resolvedAt: null });
    expect(t.h.orders).toHaveLength(outcome === 'accepted' ? 1 : 0);
    expect(t.h.errors.filter((message) => message.includes('could not record outcome'))).toHaveLength(1);
    expect(t.seamFailures).toEqual([]);
  });

  it('records an internal refusal and returns 500 when fulfillment cannot claim a paid checkout', async () => {
    const t = setup();
    t.claim.mockRejectedValueOnce(new Error('Payment event claim failed'));
    expect(await t.deliver()).toEqual({ status: 500, body: { ok: false, error: { code: 'internal', message: 'Internal error' } } });
    expect(t.claim).toHaveBeenCalledOnce();
    expect(t.rejections).toMatchObject([{
      tenantId: legacyTenant.id, eventId: 'evt_paid', checkoutSessionId: 'cs_paid',
      reasonCode: 'internal', reasonMessage: 'Payment processing failed unexpectedly',
    }]);
    expect(t.seamFailures).toEqual([new Error('Organization webhook processing failed')]);
    expect(t.h.orders).toEqual([]);
  });

  it('rechecks inheritance before applying the event and releases the claim', async () => {
    const t = setup();
    const state = await t.readSource(legacyTenant.id, 'live');
    t.readSource.mockClear().mockResolvedValueOnce(state).mockResolvedValue(null);
    const release = vi.spyOn(t.deps.processedPaymentEvents, 'release');
    expect(await t.deliver()).toEqual(ignored);
    expect(t.claim).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledExactlyOnceWith(legacyTenant.id, 'evt_paid', expect.any(String));
    expect(t.h.orders).toEqual([]);
    expect(t.upsert).not.toHaveBeenCalled();
    expect(t.deps.paymentEventRejections.record).not.toHaveBeenCalled();
    expect(t.deps.paymentEventRejections.resolve).not.toHaveBeenCalled();
    expect(t.h.errors).toEqual([`[organization-stripe-webhook] inactive-source tenant=${legacyTenant.id} mode=live event=evt_paid type=checkout.session.completed`]);
  });

  it.each(['inactive source', 'suspended workspace'] as const)('does not look up refund coverage for an %s', async (scenario) => {
    const t = setup();
    if (scenario === 'inactive source') t.readSource.mockResolvedValue(null);
    else vi.spyOn(t.deps.tenants, 'findById').mockResolvedValue({ ...legacyTenant, status: 'suspended' });
    const body = { id: 'evt_refunded', type: 'charge.refunded', livemode: true,
      data: { object: { id: 'ch_paid', metadata: { tenantId: legacyTenant.id }, payment_intent: 'pi_paid',
        refunded: true, amount: 4900, amount_refunded: 4900 } },
    };
    expect(await t.deliver(body)).toEqual(scenario === 'inactive source' ? ignored : {
      status: 404, body: { ok: false, error: { code: 'not_found', message: 'Not found' } },
    });
    expect(t.clientFactory).not.toHaveBeenCalled();
    expect(t.claim).not.toHaveBeenCalled();
    expect(t.h.orders).toEqual([]);
  });

  it('retries a refund without claiming it when lookup was refused before its source became active', async () => {
    const t = setup();
    const state = await t.readSource(legacyTenant.id, 'live', 'org-1');
    t.readSource.mockClear().mockResolvedValueOnce(null).mockResolvedValue(state);
    const enrich = vi.spyOn(t.provider, 'enrichWebhookInvoice');
    const body = { id: 'evt_refund_source_changed', type: 'charge.refunded', livemode: true,
      data: { object: { id: 'ch_paid', metadata: { tenantId: legacyTenant.id }, payment_intent: 'pi_paid',
        refunded: true, amount: 4900, amount_refunded: 4900 } },
    };
    expect(await t.deliver(body)).toMatchObject({ status: 500, body: { ok: false, error: { code: 'internal' } } });
    expect(t.readSource).toHaveBeenCalledTimes(2);
    expect(t.clientFactory).not.toHaveBeenCalled();
    expect(t.claim).not.toHaveBeenCalled();
    expect(enrich).not.toHaveBeenCalled();
    expect(t.rejections).toEqual([]);
    expect(t.h.orders).toEqual([]);
  });

  it('checks locked admission before enriching or writing a provider event', async () => {
    const t = setup();
    t.readSource.mockResolvedValue(null);
    t.deps.stripeWebhookSource.inspect = async (_tenantId, _mode, decide) => decide({ state: null, restrictedKey: null });
    const enrich = vi.spyOn(t.provider, 'enrichWebhookInvoice');
    expect(await t.deliver()).toEqual(ignored);
    t.untouched([`[organization-stripe-webhook] inactive-source tenant=${legacyTenant.id} mode=live event=evt_paid type=checkout.session.completed`]);
    expect(enrich).not.toHaveBeenCalled();
  });
});
