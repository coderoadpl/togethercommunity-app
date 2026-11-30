import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';

const sources = {
  organization: { slug: 'holding', name: 'Holding' },
  payments: [
    { group: 'payments_live', source: 'organization', workspaceConfigured: false, effectiveConfigured: true },
    { group: 'payments_test', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
  ],
};
const calls = (api: ReturnType<typeof createApiClient>) => [
  api.switchOrganizationWorkspacePaymentSource({ organizationId: 'org/1', tenantId: 'workspace/1', group: 'payments_live', source: 'organization' }),
  api.restoreWorkspacePaymentSource({ group: 'payments_test', source: 'workspace' }),
  api.getWorkspacePaymentSources(),
];

describe('workspace payment source typed client', () => {
  it('uses the three contracts with encoded ids and refuses redirects', async () => {
    const seen: { url: string; method: string | undefined; body: unknown }[] = [];
    const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async (url, init) => {
      expect(init?.redirect).toBe('error');
      seen.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      return Response.json({ ok: true, data: init?.method === 'POST' ? { changed: true } : sources });
    } });
    expect(await Promise.all(calls(api))).toEqual([{ ok: true, value: { changed: true } }, { ok: true, value: { changed: true } }, { ok: true, value: sources }]);
    expect(seen).toEqual([
      { url: 'https://platform.example.test/api/organizations/org%2F1/workspaces/workspace%2F1/sources', method: 'POST', body: { group: 'payments_live', source: 'organization' } },
      { url: 'https://platform.example.test/api/tenant/config-sources', method: 'POST', body: { group: 'payments_test', source: 'workspace' } },
      { url: 'https://platform.example.test/api/tenant/config-sources', method: 'GET', body: null },
    ]);
  });

  it.each([
    { code: 'conflict', reason: 'configuration_changed', status: 409 },
    { code: 'conflict', reason: 'provider_account_mismatch', status: 409 },
    { code: 'conflict', reason: 'organization_payments_unconfigured', status: 409 },
    { code: 'conflict', reason: 'workspace_payments_unconfigured', status: 409 },
    { code: 'conflict', reason: 'provider_objects_present', status: 409 },
    { code: 'conflict', reason: 'checkout_in_progress', status: 409 },
    { code: 'conflict', reason: 'config_inherited', status: 409, unlisted: true },
    { code: 'integration_unavailable', reason: 'private-diagnostic', status: 503, unlisted: true },
  ])('keeps only the server code and an allow-listed reason for $reason', async ({ code, reason, status, unlisted }) => {
    const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async () => Response.json({
      ok: false, error: { code, message: 'private diagnostic', details: { reason, other: 'private diagnostic' } },
    }, { status }) });
    expect(await Promise.all(calls(api))).toEqual(Array.from({ length: 3 }, () => ({
      ok: false, error: { code, message: 'Request failed', ...(unlisted === true ? {} : { details: { reason } }) },
    })));
  });

  it('rejects unexpected fields and keeps transport failures and malformed answers free of request values', async () => {
    const sentinel = 'private-workspace-sentinel';
    const extra = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async () => Response.json({ ok: true, data: { changed: true, endpointId: sentinel } }) });
    expect(await extra.restoreWorkspacePaymentSource({ group: 'payments_live', source: 'workspace' })).toMatchObject({ ok: false, error: { code: 'internal' } });
    for (const fetchImpl of [async () => { throw new Error(sentinel); }, async () => new Response('not-json')]) {
      const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl });
      const results = await Promise.all([
        api.switchOrganizationWorkspacePaymentSource({ organizationId: sentinel, tenantId: sentinel, group: 'payments_live', source: 'organization' }),
        api.restoreWorkspacePaymentSource({ group: 'payments_live', source: 'workspace' }),
        api.getWorkspacePaymentSources(),
      ]);
      expect(results.every((result) => !result.ok)).toBe(true);
      expect(JSON.stringify(results)).not.toContain(sentinel);
    }
  });
});
