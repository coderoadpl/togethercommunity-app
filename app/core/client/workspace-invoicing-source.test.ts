import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';

const source = {
  organization: { slug: 'holding', name: 'Holding' },
  source: 'organization' as const,
  series: 'ACME',
  workspaceConfigured: false,
  effectiveConfigured: true,
};
const changed = { changed: true, source: 'organization' as const, series: 'ACME' };

const calls = (api: ReturnType<typeof createApiClient>) => [
  api.switchOrganizationWorkspaceInvoicingSource({ organizationId: 'org/1', tenantId: 'workspace/1', source: 'organization', series: 'ACME' }),
  api.restoreWorkspaceInvoicingSource({ source: 'workspace' }),
  api.getWorkspaceInvoicingSource(),
];

describe('workspace invoicing source typed client', () => {
  it('uses the three contracts with encoded ids and refuses redirects', async () => {
    const seen: { url: string; method: string | undefined; body: unknown }[] = [];
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async (url, init) => {
        expect(init?.redirect).toBe('error');
        seen.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        return Response.json({ ok: true, data: init?.method === 'POST' ? changed : source });
      },
    });
    expect(await Promise.all(calls(api))).toEqual([{ ok: true, value: changed }, { ok: true, value: changed }, { ok: true, value: source }]);
    expect(seen).toEqual([
      { url: 'https://platform.example.test/api/organizations/org%2F1/workspaces/workspace%2F1/sources/invoicing', method: 'POST', body: { source: 'organization', series: 'ACME' } },
      { url: 'https://platform.example.test/api/tenant/config-sources/invoicing', method: 'POST', body: { source: 'workspace' } },
      { url: 'https://platform.example.test/api/tenant/config-sources/invoicing', method: 'GET', body: null },
    ]);
  });

  it('omits series when not supplied', async () => {
    let body: unknown = null;
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async (_url, init) => {
        body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        return Response.json({ ok: true, data: changed });
      },
    });
    expect(await api.switchOrganizationWorkspaceInvoicingSource({ organizationId: 'org-1', tenantId: 'ws-1', source: 'organization' })).toEqual({ ok: true, value: changed });
    expect(body).toEqual({ source: 'organization' });
  });

  it.each([
    { code: 'conflict', reason: 'configuration_changed', status: 409 },
    { code: 'conflict', reason: 'organization_invoicing_unconfigured', status: 409 },
    { code: 'conflict', reason: 'ksef_submission_in_progress', status: 409 },
    { code: 'conflict', reason: 'ifirma_invoices_present', status: 409 },
    { code: 'conflict', reason: 'invoice_series_taken', status: 409 },
    { code: 'conflict', reason: 'invoice_series_fixed', status: 409 },
    { code: 'conflict', reason: 'config_inherited', status: 409, unlisted: true },
    { code: 'integration_unavailable', reason: 'private-diagnostic', status: 503, unlisted: true },
  ])('keeps only the server code and an allow-listed reason for $reason', async ({ code, reason, status, unlisted }) => {
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async () => Response.json({
        ok: false, error: { code, message: 'private diagnostic', details: { reason, other: 'private diagnostic' } },
      }, { status }),
    });
    expect(await Promise.all(calls(api))).toEqual(Array.from({ length: 3 }, () => ({
      ok: false, error: { code, message: 'Request failed', ...(unlisted === true ? {} : { details: { reason } }) },
    })));
  });

  it('rejects unexpected fields and keeps transport failures and malformed answers free of request values', async () => {
    const sentinel = 'private-invoicing-sentinel';
    const extra = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async () => Response.json({ ok: true, data: { ...changed, token: sentinel } }),
    });
    expect(await extra.restoreWorkspaceInvoicingSource({ source: 'workspace' })).toMatchObject({ ok: false, error: { code: 'internal' } });
    for (const fetchImpl of [async () => { throw new Error(sentinel); }, async () => new Response('not-json')]) {
      const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl });
      const results = await Promise.all([
        api.switchOrganizationWorkspaceInvoicingSource({ organizationId: sentinel, tenantId: sentinel, source: 'organization', series: 'ACME' }),
        api.restoreWorkspaceInvoicingSource({ source: 'workspace' }),
        api.getWorkspaceInvoicingSource(),
      ]);
      expect(results.every((result) => !result.ok)).toBe(true);
      expect(JSON.stringify(results)).not.toContain(sentinel);
    }
  });
});
