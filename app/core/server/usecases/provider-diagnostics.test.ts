import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { describe, expect, it, vi } from 'vitest';
import { mainDomainSurfaceOrigins, SURFACE_SCENARIOS } from '../testing/surface-origin-fakes.js';

import type { EmailIntegrationTransport, Identity, Language, StaffRole } from '#core/domain/index.js';
import { err, integrationAuth, notFound, ok, tenantSettingsSchema } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { PaymentProvider } from '../ports.js';
import { testIntegration, type TestIntegrationDeps } from './provider-diagnostics.js';

const ctx = (
  staffRole: StaffRole | null,
  tenantId: string | null = 't1',
  memberLanguage: Language | null = null,
): Ctx => ({
  identity: {
    userId: 'u1',
    email: 'owner@together.dev',
    name: 'Owner',
    emailVerified: true,
    tenantAccess: tenantId === null ? 'none' : staffRole === null ? 'member' : 'staff',
    tenantId,
    tenantSlug: tenantId ? 'acme' : null,
    tenantName: tenantId ? 'Acme' : null,
    staffRole,
    memberId: null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage,
    memberVideoAutoplay: false,
  } satisfies Identity,
});

const fakePayment = (
  tested: string[],
  options: { testFails?: boolean } = {},
): PaymentProvider => ({
  test: async () => {
    tested.push('payment');
    if (options.testFails) return err(notFound('No "stripe.restrictedKey" secret is configured'));
    return ok({
      code: 'payment.available',
      message: 'Stripe accepted the credentials and the test session was expired.',
    });
  },
  createCheckoutSession: async () =>
    ok({ url: 'https://fake.checkout.local/cs_test_1', sessionId: 'cs_test_1' }),
  expireCheckoutSession: async () => ok({ expired: true }),
  cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
  verifyWebhookEvent: async () =>
    ok({ id: 'evt_1', type: 'checkout.session.completed', objectId: 'cs_1', checkoutSession: null }),
});

const fakeDeps = (
  tested: string[],
  options: {
    emailMissing?: boolean;
    sendFails?: boolean;
    subjects?: string[];
    tenantLanguage?: Language;
    testFails?: boolean;
    tenantTransports?: EmailIntegrationTransport[];
    transportTestFails?: boolean;
  } = {},
): TestIntegrationDeps => ({
  appBaseUrl: 'https://acme.example.com',
  baseDomain: 'example.com', singleTenantMode: false,
  surfaceOrigins: mainDomainSurfaceOrigins('t1', 'learn.example.com', { appBaseUrl: 'https://acme.example.com', baseDomain: 'example.com', singleTenantMode: false }),
  payment: fakePayment(tested, options),
  email: {
    send: async () => ok({ messageId: 'message-1' }),
    healthcheck: async () => ok({ healthy: true }),
    test: async () => {
      tested.push('email');
      if (options.testFails) return err(notFound('No email transport is configured'));
      return ok({ code: 'email.available', message: 'SMTP accepted the connection settings.' });
    },
  },
  emailSender: {
    send: async (message) => {
      tested.push(`email-send:${message.tenantId}:${message.to}`);
      options.subjects?.push(message.subject);
      return options.sendFails
        ? err(notFound('Platform email send failed'))
        : ok({ messageId: 'message-1', transport: 'platform' });
    },
  },
  emailTransports: orderedEmailTransports({
    resolve: async (_tenantId, transport) =>
      options.emailMissing === true
      || !(options.tenantTransports ?? ['ses', 'smtp', 'resend']).includes(transport)
        ? null
        : ({
          send: async (message) => {
            tested.push(`${transport}-send:${message.to}`);
            options.subjects?.push(message.subject);
            return options.sendFails
              ? err(notFound(`${transport} send failed`))
              : ok({ messageId: `${transport}-message-1` });
          },
          healthcheck: async () => ok({ healthy: true }),
          test: async () => {
            tested.push(transport);
            return options.transportTestFails === true
              ? err(integrationAuth(`${transport} rejected the stored key`))
              : ok({ code: 'email.available', message: `${transport} accepted the settings.` });
          },
        }),
  }),
  tenants: {
    findSettings: async () =>
      tenantSettingsSchema.parse({
        name: 'Acme',
        billingPortalUrl: null,
        bunnyStreamLibraryId: null,
        ...(options.tenantLanguage === undefined ? {} : { defaultLanguage: options.tenantLanguage }),
      }),
  },
  storage: {
    putObject: async () => ok(undefined),
    list: async () => ok({ objects: [], continuationToken: null }),
    getObject: async () => ok(new Uint8Array()),
    objectUrl: (input, key) => new URL(`${input.endpoint}/${input.bucket}/${key}`),
    probe: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
    copyObject: () => Promise.reject(new Error('copyObject is not used here')),
    digestObject: () => Promise.reject(new Error('digestObject is not used here')),
    probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
    presignPut: (input) => ok(input.url),
    presignGet: (input) => ok(input.url),
    delete: async () => ok({ deleted: true }),
    head: async () => ok({ sizeBytes: 1 }),
    healthcheck: async () => ok({ healthy: true }),
    test: async () => {
      tested.push('storage');
      if (options.testFails) return err(notFound('No "s3.accessKeyId" secret is configured'));
      return ok({ code: 'storage.available', message: 'Storage credentials are available.' });
    },
  },
});

describe('testIntegration', () => {
  it('refuses default diagnostics for blocked inherited mail without testing or sending on the platform', async () => {
    const deps = fakeDeps([]);
    deps.emailTransports.resolveFirst = async () => ({ outcome: 'blocked' });
    const test = vi.spyOn(deps.email, 'test');
    const send = vi.spyOn(deps.emailSender, 'send');
    expect(await testIntegration(ctx('owner'), { provider: 'email' }, deps)).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(test).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('resolves checkout appearance and canonical tenant branding for the payment connection test', async () => {
    const deps = fakeDeps([]);
    deps.tenants.findSettings = async () => tenantSettingsSchema.parse({
      name: 'Studio', billingPortalUrl: null, bunnyStreamLibraryId: null, logoUrl: '/logo.png', faviconUrl: '/favicon.png', accentColor: '#112233',
      checkoutAppearance: { displayName: 'Store', backgroundColor: '#ffffff' },
    });
    const test = vi.spyOn(deps.payment, 'test');
    expect(await testIntegration(ctx('owner'), { provider: 'payment' }, deps)).toMatchObject({ ok: true });
    expect(test).toHaveBeenCalledExactlyOnceWith({
      tenantId: 't1', appBaseUrl: 'https://acme.example.com',
      checkoutBranding: { displayName: 'Store', logoUrl: 'https://learn.example.com/logo.png',
        iconUrl: 'https://learn.example.com/favicon.png', buttonColor: '#112233', backgroundColor: '#ffffff' },
    });
  });

  it.each(SURFACE_SCENARIOS)('brands the payment connection test from the Checkout origin: $name', async (scenario) => {
    const deps = { ...fakeDeps([]), surfaceOrigins: scenario.origins('t1') };
    deps.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: 'Studio', billingPortalUrl: null, bunnyStreamLibraryId: null, logoUrl: '/logo.png' });
    const test = vi.spyOn(deps.payment, 'test');
    await testIntegration(ctx('owner'), { provider: 'payment' }, deps);
    expect(test.mock.lastCall?.[0].checkoutBranding?.logoUrl).toBe(`https://${scenario.host('checkout', 'acme.togethercommunity.app')}/logo.png`);
  });

  it('dispatches storage, email and payment through the same diagnostic result', async () => {
    const tested: string[] = [];
    const deps = fakeDeps(tested, { tenantTransports: [] });

    await expect(
      testIntegration(ctx('owner'), { provider: 'storage' }, deps),
    ).resolves.toMatchObject({ ok: true, value: { diagnostic: { code: 'storage.available' } } });
    await expect(testIntegration(ctx('owner'), { provider: 'email' }, deps)).resolves.toMatchObject({
      ok: true,
      value: { diagnostic: { code: 'email.available' } },
    });
    await expect(
      testIntegration(ctx('owner'), { provider: 'payment' }, deps),
    ).resolves.toMatchObject({ ok: true, value: { diagnostic: { code: 'payment.available' } } });

    expect(tested).toEqual(['storage', 'email', 'email-send:t1:owner@together.dev', 'payment']);
  });

  it('tests SMTP, SES and Resend and delivers each test message to the creator', async () => {
    const tested: string[] = [];
    const deps = fakeDeps(tested);

    for (const emailTransport of ['smtp', 'ses', 'resend'] as const) {
      await expect(
        testIntegration(ctx('owner'), { provider: 'email', emailTransport }, deps),
      ).resolves.toMatchObject({
        ok: true,
        value: { diagnostic: { code: 'email.available' } },
      });
    }

    expect(tested).toEqual([
      'smtp',
      'smtp-send:owner@together.dev',
      'ses',
      'ses-send:owner@together.dev',
      'resend',
      'resend-send:owner@together.dev',
    ]);
  });

  it('writes the test message in the language stored for the staff member', async () => {
    const subjects: string[] = [];

    await testIntegration(
      ctx('owner', 't1', 'en'),
      { provider: 'email', emailTransport: 'ses' },
      fakeDeps([], { subjects, tenantLanguage: 'pl' }),
    );

    expect(subjects).toEqual(['Together test e-mail (ses)']);
  });

  it('falls back to the tenant default language without a stored staff preference', async () => {
    const subjects: string[] = [];

    await testIntegration(
      ctx('owner'),
      { provider: 'email', emailTransport: 'ses' },
      fakeDeps([], { subjects, tenantLanguage: 'en' }),
    );

    expect(subjects).toEqual(['Together test e-mail (ses)']);
  });

  it('writes the test message in English without any stored language', async () => {
    const subjects: string[] = [];

    await testIntegration(
      ctx('owner'),
      { provider: 'email', emailTransport: 'ses' },
      fakeDeps([], { subjects }),
    );

    expect(subjects).toEqual(['Together test e-mail (ses)']);
  });

  it('tests the tenant transport the layered sender would use instead of the platform port', async () => {
    const tested: string[] = [];

    await expect(
      testIntegration(ctx('owner'), { provider: 'email' }, fakeDeps(tested, { tenantTransports: ['ses'] })),
    ).resolves.toMatchObject({
      ok: true,
      value: { diagnostic: { code: 'email.available', details: { transport: 'tenant-ses' } } },
    });

    expect(tested).toEqual(['ses', 'email-send:t1:owner@together.dev']);
  });

  it('falls back to the platform port when the tenant has no transport configured', async () => {
    const tested: string[] = [];

    await expect(
      testIntegration(ctx('owner'), { provider: 'email' }, fakeDeps(tested, { tenantTransports: [] })),
    ).resolves.toMatchObject({
      ok: true,
      value: { diagnostic: { code: 'email.available', details: { transport: 'platform' } } },
    });

    expect(tested).toEqual(['email', 'email-send:t1:owner@together.dev']);
  });

  it('attributes a broken tenant transport to that transport instead of the platform', async () => {
    const tested: string[] = [];

    await expect(
      testIntegration(
        ctx('owner'),
        { provider: 'email' },
        fakeDeps(tested, { tenantTransports: ['ses'], transportTestFails: true }),
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'integration_auth', message: 'ses rejected the stored key' },
    });

    expect(tested).toEqual(['ses']);
  });

  it('reports an unconfigured selected email transport without attempting a test or send', async () => {
    const tested: string[] = [];

    await expect(
      testIntegration(ctx('owner'), { provider: 'email', emailTransport: 'smtp' }, fakeDeps(tested, { emailMissing: true })),
    ).resolves.toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });

    expect(tested).toEqual([]);
  });

  it('returns a send failure after a selected email transport passes diagnostics', async () => {
    const tested: string[] = [];

    await expect(
      testIntegration(ctx('owner'), { provider: 'email', emailTransport: 'resend' }, fakeDeps(tested, { sendFails: true })),
    ).resolves.toMatchObject({ ok: false, error: { code: 'not_found' } });

    expect(tested).toEqual(['resend', 'resend-send:owner@together.dev']);
  });

  it('returns a non-empty user-facing message for every provider', async () => {
    const deps = fakeDeps([]);
    for (const provider of ['storage', 'email', 'payment'] as const) {
      const result = await testIntegration(ctx('owner'), { provider }, deps);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.diagnostic.message.length).toBeGreaterThan(0);
    }
  });

  it('forbids an admin from testing any provider', async () => {
    const tested: string[] = [];
    const deps = fakeDeps(tested);
    for (const provider of ['storage', 'email', 'payment'] as const) {
      await expect(testIntegration(ctx('admin'), { provider }, deps)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    }
    expect(tested).toEqual([]);
  });

  it('surfaces the adapter failure for every provider', async () => {
    const deps = fakeDeps([], { testFails: true, tenantTransports: [] });
    for (const provider of ['storage', 'email', 'payment'] as const) {
      await expect(testIntegration(ctx('owner'), { provider }, deps)).resolves.toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
  });

  it('requires a selected tenant', async () => {
    const deps = fakeDeps([]);
    await expect(
      testIntegration(ctx('owner', null), { provider: 'payment' }, deps),
    ).resolves.toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });
});
