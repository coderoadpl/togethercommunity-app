import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';

const status = { mode: 'test', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: '2026-11-25T12:00:00.000Z' };

describe('organization Stripe typed client', () => {
  it('uses the configuration, status and removal contracts with encoded organization ids', async () => {
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];
    const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async (url, init) => {
      expect(init?.redirect).toBe('error');
      calls.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      return Response.json({ ok: true, data: init?.method === 'POST' ? status : init?.method === 'DELETE' ? { removed: true } : { modes: [status] } });
    } });
    expect(await api.configureOrganizationStripe({ organizationId: 'org/1', mode: 'test', restrictedKey: 'rk_test_private_1234' })).toEqual({ ok: true, value: status });
    expect(await api.getOrganizationStripeStatus({ organizationId: 'org/1' })).toEqual({ ok: true, value: { modes: [status] } });
    expect(await api.removeOrganizationStripeMode({ organizationId: 'org/1', mode: 'test' })).toEqual({ ok: true, value: { removed: true } });
    expect(calls).toEqual([
      { url: 'https://platform.example.test/api/organizations/org%2F1/stripe', method: 'POST', body: { mode: 'test', restrictedKey: 'rk_test_private_1234' } },
      { url: 'https://platform.example.test/api/organizations/org%2F1/stripe', method: 'GET', body: null },
      { url: 'https://platform.example.test/api/organizations/org%2F1/stripe/test', method: 'DELETE', body: null },
    ]);
  });

  it.each(['not-json', '{}', '{"ok":true,"data":{}}'])('redacts every malformed response for all three operations: %s', async (body) => {
    const organizationId = 'private-organization-sentinel';
    const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async () => new Response(body) });
    const results = [
      await api.configureOrganizationStripe({ organizationId, mode: 'test', restrictedKey: 'rk_test_private_1234' }),
      await api.getOrganizationStripeStatus({ organizationId }),
      await api.removeOrganizationStripeMode({ organizationId, mode: 'test' }),
    ];
    expect(results).toHaveLength(3);
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(results)).not.toContain(organizationId);
  });

  it.each([{ status: 302, redirected: false }, { status: 200, redirected: true }])('answers a returned redirect under a labelled policy with a fixed text for all three operations: %j', async ({ status, redirected }) => {
    const organizationId = 'private-organization-sentinel';
    const api = createApiClient({
      baseUrl: 'https://platform.example.test', refuseRedirects: { label: 'Labelled' },
      fetchImpl: async () => {
        const response = new Response(null, { status, headers: { location: `https://elsewhere.example.test/${organizationId}` } });
        if (redirected) Object.defineProperty(response, 'redirected', { value: true });
        return response;
      },
    });
    const results = [
      await api.configureOrganizationStripe({ organizationId, mode: 'test', restrictedKey: 'rk_test_private_1234' }),
      await api.getOrganizationStripeStatus({ organizationId }),
      await api.removeOrganizationStripeMode({ organizationId, mode: 'test' }),
    ];
    expect(results).toEqual(Array.from({ length: 3 }, () => ({ ok: false, error: { code: 'internal', message: 'Operator request refused a redirect' } })));
    expect(JSON.stringify(results)).not.toContain(organizationId);
  });

  it.each([
    { code: 'conflict', reason: 'configuration_changed', status: 409 },
    { code: 'conflict', reason: 'provider_account_mismatch', status: 409 },
    { code: 'conflict', reason: 'config_inherited', status: 409 },
    { code: 'validation', reason: 'stripe_permissions_missing', status: 400 },
    { code: 'validation', reason: 'private-diagnostic', status: 400, unlisted: true },
  ])('keeps only the server code and an allow-listed reason for $reason', async ({ code, reason, status, unlisted }) => {
    const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async () => Response.json({
      ok: false, error: { code, message: 'private diagnostic', details: { reason, other: 'private diagnostic' } },
    }, { status }) });
    const organizationId = 'org-1';
    const results = [
      await api.configureOrganizationStripe({ organizationId, mode: 'test', restrictedKey: 'rk_test_private_1234' }),
      await api.getOrganizationStripeStatus({ organizationId }),
      await api.removeOrganizationStripeMode({ organizationId, mode: 'test' }),
    ];
    expect(results).toEqual(Array.from({ length: 3 }, () => ({
      ok: false, error: { code, message: 'Request failed', ...(unlisted === true ? {} : { details: { reason } }) },
    })));
  });

  it('rejects unexpected fields and redacts transport and server error details', async () => {
    const secret = 'rk_test_private_1234';
    const extra = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async () => Response.json({ ok: true, data: { ...status, secret } }) });
    expect(await extra.configureOrganizationStripe({ organizationId: 'org-1', mode: 'test', restrictedKey: secret })).toMatchObject({ ok: false, error: { code: 'internal' } });
    for (const fetchImpl of [
      async () => Response.json({ ok: false, error: { code: 'conflict', message: secret, details: { secret } } }, { status: 409 }),
      async () => { throw new Error(secret); },
    ]) {
      const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl });
      const results = [await api.configureOrganizationStripe({ organizationId: 'org-1', mode: 'test', restrictedKey: secret }), await api.getOrganizationStripeStatus({ organizationId: 'org-1' }), await api.removeOrganizationStripeMode({ organizationId: 'org-1', mode: 'test' })];
      expect(results.every((result) => !result.ok)).toBe(true);
      expect(JSON.stringify(results)).not.toContain(secret);
    }
  });
});
