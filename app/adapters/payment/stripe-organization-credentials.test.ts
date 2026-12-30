import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';

import { ok } from '#core/domain/index.js';

import { createStripePaymentProvider } from './stripe.js';

import { verifyAndEnrichStripeFixture } from './stripe-testing.js';

const secret = 'whsec_organization_live';
const signer = new Stripe('sk_test_unused');
const invoice = (tenantIds: string[] = []) => JSON.stringify({
  id: 'evt_renewal', type: 'invoice.paid', livemode: true,
  data: { object: {
    id: 'in_renewal', payments: { data: [] },
    metadata: tenantIds[0] === undefined ? {} : { tenantId: tenantIds[0] },
    parent: { subscription_details: { subscription: 'sub_renewal',
      metadata: tenantIds[1] === undefined ? {} : { tenantId: tenantIds[1] } } },
    amount_paid: 4900, amount_due: 4900, currency: 'pln',
    lines: { data: [{ parent: { type: 'subscription_item_details', subscription_item_details: { proration: false } }, period: { end: 916_387_200 } }] },
  } },
});
const setup = () => {
  const authorizations: Array<string | null> = [];
  const resolve = vi.fn(async () => ok('rk_live_workspace'));
  const provider = createStripePaymentProvider({
    resolver: { resolve }, workspaceResolver: { scope: 'workspace', resolve },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
        authorizations.push(new Request(input, init).headers.get('authorization'));
        return new Response(JSON.stringify({ id: 'in_renewal', payments: { data: [] } }), {
          status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_renewal' },
        });
      }),
    }),
  });
  return { provider, resolve, authorizations };
};
const signed = (payloadRaw: string) => ({
  payloadRaw, webhookSecret: secret,
  signatureHeader: signer.webhooks.generateTestHeaderString({ payload: payloadRaw, secret }),
  mode: 'live' as const,
  credentialSource: { kind: 'organization' as const, restrictedKey: 'rk_live_organization' },
});

describe('organization webhook credential source', () => {
  it('inspects signed ownership without resolving a workspace or fetching an invoice', async () => {
    const { provider, resolve, authorizations } = setup();
    const result = await verifyAndEnrichStripeFixture(provider, { ...signed(invoice(['studio', 'acme'])), tenantId: null });
    expect(result).toMatchObject({ ok: true, value: {
      tenantIds: ['studio', 'acme'], objectId: 'in_renewal', invoice: { subscriptionId: 'sub_renewal' },
    } });
    expect(resolve).not.toHaveBeenCalled();
    expect(authorizations).toEqual([]);
  });

  it('enriches a resolved invoice with the explicit organization key only', async () => {
    const { provider, resolve, authorizations } = setup();
    expect(await verifyAndEnrichStripeFixture(provider, { ...signed(invoice(['studio'])), tenantId: 'studio' }))
      .toMatchObject({ ok: true, value: { objectId: 'in_renewal' } });
    expect(authorizations).toEqual(['Bearer rk_live_organization']);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('keeps workspace metadata and invoice ownership checks before organization lookups', async () => {
    const { provider, resolve, authorizations } = setup();
    expect(await verifyAndEnrichStripeFixture(provider, { ...signed(invoice(['acme'])), tenantId: 'studio' }))
      .toMatchObject({ ok: true, value: { foreignTenant: true } });
    const validateInvoiceTenant = vi.fn(async () => ok('unknown' as const));
    expect(await verifyAndEnrichStripeFixture(provider, { ...signed(invoice()), tenantId: 'studio', validateInvoiceTenant }))
      .toMatchObject({ ok: true, value: { invoice: null } });
    expect(validateInvoiceTenant).toHaveBeenCalledOnce();
    expect(authorizations).toEqual([]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('does not enrich an invoice delivered to the other mode', async () => {
    const { provider, authorizations } = setup();
    expect(await verifyAndEnrichStripeFixture(provider, { ...signed(invoice()), tenantId: 'studio', mode: 'test' }))
      .toMatchObject({ ok: true });
    expect(authorizations).toEqual([]);
  });
});
