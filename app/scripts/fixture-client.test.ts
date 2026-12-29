import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memberCommerceOutputSchema, memberSettingsOutputSchema, myProductsOutputSchema, publicOfferOutputSchema, publicPaymentConfigOutputSchema, tenantListOutputSchema, tenantSettingsOutputSchema } from '#core/contract/index.js';
import { cancellationHistorySchema, tenantSettingsSchema } from '#core/domain/index.js';
import { z } from 'zod';
import bootSplash from '../apps/web/src/stories/fixtures/boot-splash.json';
import login from '../apps/web/src/stories/fixtures/login.json';
import panelSettingsSecurity from '../apps/web/src/stories/fixtures/panel-settings-security.json';
import { fixtureCalls, fixtureClient, fixtureErrors, fixtureExpectationErrors, fixturePendingCalls, fixtureQueriesReady, fixtureSignInClientApi, selectFixture } from '../apps/web/src/stories/fixture-client.js';

const fixturesDirectory = new URL('../apps/web/src/stories/fixtures/', import.meta.url);

describe('recorded tenant settings', () => {
  it.each(readdirSync(fixturesDirectory).filter((name) => name.endsWith('.json')))('%s records settings and payment configuration defaults', (name) => {
    const fixture = z.object({
      calls: z.record(z.unknown()).optional(),
      brand: z.object({ settings: z.unknown() }).optional(),
    }).parse(JSON.parse(readFileSync(new URL(name, fixturesDirectory), 'utf8')));
    if (fixture.brand !== undefined) {
      const parsed = tenantSettingsSchema.parse(fixture.brand.settings);
      expect(fixture.brand.settings).toEqual(parsed);
      expect(parsed.ksefSubmissionMode).toBe('automatic');
      expect(parsed.checkoutAppearance).toBeNull();
    }
    const memberSettings = fixture.calls?.['getMemberSettings:[]'];
    if (memberSettings !== undefined) {
      const response = z.object({ ok: z.literal(true), value: z.unknown() }).parse(memberSettings);
      expect(response.value).toEqual(memberSettingsOutputSchema.parse(response.value));
    }
    const settings = fixture.calls?.['getTenantSettings:[]'];
    if (settings !== undefined) {
      const response = z.object({ ok: z.literal(true), value: z.unknown() }).parse(settings);
      const parsed = tenantSettingsOutputSchema.parse(response.value);
      expect(response.value).toEqual(parsed);
      expect(parsed.settings.ksefSubmissionMode).toBe('automatic');
      expect(parsed.settings.checkoutAppearance).toBeNull();
    }
    const paymentConfig = fixture.calls?.['publicPaymentConfig:[]'];
    if (paymentConfig !== undefined) {
      const response = z.object({ ok: z.literal(true), value: z.unknown() }).parse(paymentConfig);
      const parsed = publicPaymentConfigOutputSchema.parse(response.value);
      expect(response.value).toEqual(parsed);
    }
  });
});

describe('page fixture client', () => {
  it.each(readdirSync(fixturesDirectory).filter((name) => name.endsWith('.json')))('%s provides strict cancellation history for every recorded Stripe commerce row', async (name) => {
    const input: unknown = JSON.parse(readFileSync(new URL(name, fixturesDirectory), 'utf8'));
    const fixture = z.object({ calls: z.record(z.unknown()).optional() }).parse(input);
    const commerceCalls = Object.entries(fixture.calls ?? {}).filter(([key]) => key.startsWith('memberCommerce:'));
    if (commerceCalls.length === 0) return;
    selectFixture(input);
    for (const [, response] of commerceCalls) {
      const commerce = z.object({ ok: z.literal(true), value: memberCommerceOutputSchema }).parse(response);
      for (const subscription of commerce.value.activeSubscriptions) {
        if (subscription.provider !== 'stripe') continue;
        const history = await fixtureClient.subscriptionCancellations(subscription.id);
        expect(history.ok).toBe(true);
        if (history.ok) expect(cancellationHistorySchema.parse(history.value)).toEqual(history.value);
      }
    }
    expect([...fixtureErrors]).toEqual([]);
    expect(fixtureExpectationErrors()).toEqual([]);
  });
  it.each(readdirSync(fixturesDirectory).filter((name) => name.endsWith('.json')))('%s provides products for recorded member navigation', async (name) => {
    const fixture = z.object({ calls: z.record(z.unknown()).optional() }).parse(JSON.parse(
      readFileSync(new URL(name, fixturesDirectory), 'utf8'),
    ));
    if (fixture.calls === undefined || !Object.hasOwn(fixture.calls, 'memberNavigation:[]')) return;
    selectFixture(JSON.parse(readFileSync(new URL(name, fixturesDirectory), 'utf8')));
    const response = await fixtureClient.myProducts();
    expect(z.object({ ok: z.literal(true), value: myProductsOutputSchema }).safeParse(response).success).toBe(true);
    expect([...fixtureErrors]).toEqual([]);
  });

  it('holds the splash identity while resolving the seed public offer', async () => {
    selectFixture(bootSplash);
    let settled = false;
    void fixtureClient.me().finally(() => { settled = true; });
    const offer = await fixtureClient.publicOffer();
    expect(offer.ok).toBe(true);
    if (offer.ok) expect(publicOfferOutputSchema.safeParse(offer.value).success).toBe(true);
    expect(settled).toBe(false);
    expect([...fixturePendingCalls]).toEqual(['me:[]']);
    expect([...fixtureErrors]).toEqual([]);
  });

  it('provides the tenant list with the OIDC provider disabled for settings stories', async () => {
    selectFixture(panelSettingsSecurity);
    const response = await fixtureClient.listTenants();
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const tenants = tenantListOutputSchema.parse(response.value);
    expect(response.value).toEqual(tenants);
    expect(tenants).not.toHaveProperty('oidcProviderEnabled');
    expect([...fixtureErrors]).toEqual([]);
  });

  it('clears pending state on selection and reports unrecorded calls', async () => {
    selectFixture(bootSplash);
    void fixtureClient.me();
    selectFixture(login);
    expect([...fixturePendingCalls]).toEqual([]);
    expect(await fixtureClient.me()).toEqual(login.calls['me:[]']);
    expect(() => fixtureClient.publicPaymentConfig()).toThrow('Missing fixture call publicPaymentConfig:[] in login');
    expect([...fixtureErrors]).toEqual(['Missing fixture call publicPaymentConfig:[] in login']);
  });

  it('rejects expectations for calls that were not recorded', () => {
    expect(() => selectFixture({ ...login, pending: [{ call: 'missing:[]', queryKeys: [] }] })).toThrow('Unrecorded fixture expectation missing:[]');
    expect(() => selectFixture({ ...login, expectedErrors: { 'missing:[]': 'not_found' } })).toThrow('Unrecorded fixture expectation missing:[]');
    expect(() => selectFixture({ ...bootSplash, expectedErrors: { 'me:[]': 'unauthorized' } })).toThrow('Expected fixture error unauthorized for me:[]');
  });

  it('reports declared pending and error calls until they are exercised', async () => {
    selectFixture({ ...bootSplash, expectedErrors: { 'publicOffer:[]': 'not_found' }, calls: { ...bootSplash.calls, 'publicOffer:[]': { ok: false, error: { code: 'not_found' } } } });
    expect(fixtureExpectationErrors()).toEqual(['Unused fixture expectation me:[]', 'Unused fixture expectation publicOffer:[]']);
    void fixtureClient.me();
    await fixtureClient.publicOffer();
    expect(fixtureExpectationErrors()).toEqual([]);
  });

  it('allows multiple held queries for one call without ignoring other fetching queries', () => {
    selectFixture({ ...bootSplash, pending: [{ call: 'me:[]', queryKeys: [['identity'], ['identity', 'panel']] }] });
    expect(fixtureQueriesReady([['identity']])).toBe(false);
    void fixtureClient.me();
    void fixtureClient.me();
    expect(fixtureQueriesReady([['identity'], ['identity', 'panel']])).toBe(true);
    expect(fixtureQueriesReady([['identity'], ['publicOffer']])).toBe(false);
  });

  it('allows a held call outside the query cache', () => {
    selectFixture({ ...bootSplash, pending: [{ call: 'me:[]', queryKeys: [] }] });
    void fixtureClient.me();
    expect(fixtureQueriesReady([])).toBe(true);
    expect(fixtureQueriesReady([['publicOffer']])).toBe(false);
    expect(fixtureExpectationErrors()).toEqual([]);
  });
});

describe('fixture sign-in client', () => {
  it('resolves without being treated as a thenable fixture call', async () => {
    fixtureCalls.clear();
    fixtureErrors.clear();
    const client = await fixtureSignInClientApi();
    expect(Reflect.get(client, 'then')).toBeUndefined();
    expect(typeof client.getOAuth2ConsentRequest).toBe('function');
    expect([...fixtureCalls, ...fixtureErrors]).toEqual([]);
  });
});
