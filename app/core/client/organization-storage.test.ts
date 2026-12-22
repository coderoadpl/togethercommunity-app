import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';

const connection = {
  provider: 'cloudflare_r2' as const, endpoint: 'https://objects.example.test', region: 'auto', bucket: 'holding-bucket',
  accessKeyId: 'ORGANIZATIONACCESSKEYID', secretAccessKey: 'organization-storage-private-secret', rootPrefix: 'shops',
};
const location = { provider: 'cloudflare_r2', endpoint: 'https://objects.example.test', region: 'auto', bucket: 'holding-bucket', rootPrefix: 'shops' };
const status = { connection: location, updatedAt: '2026-12-18T12:00:00.000Z', inheritingWorkspaces: 2 };
const diagnostic = { code: 'storage.available', message: 'Storage available' };
const source = { source: 'organization', subfolder: 'shop-a', organization: { slug: 'holding', name: 'Holding' }, configured: true };
const changed = { changed: true };

const answers: Readonly<Record<string, unknown>> = {
  'GET /api/organizations/org%2F1/storage': status,
  'POST /api/organizations/org%2F1/storage/probe': { diagnostic },
  'POST /api/organizations/org%2F1/storage/configure': { diagnostic, status },
  'POST /api/organizations/org%2F1/workspaces/workspace%2F1/sources': changed,
  'POST /api/tenant/config-sources': changed,
  'GET /api/tenant/config-sources/storage': source,
};

const calls = (api: ReturnType<typeof createApiClient>) => [
  api.getOrganizationStorage({ organizationId: 'org/1' }),
  api.probeOrganizationStorage({ organizationId: 'org/1', ...connection }),
  api.configureOrganizationStorage({ organizationId: 'org/1', ...connection, objectsCopied: true }),
  api.switchOrganizationWorkspaceStorageSource({ organizationId: 'org/1', tenantId: 'workspace/1', group: 'storage', source: 'organization', subfolder: 'shop-a' }),
  api.restoreWorkspaceStorageSource({ group: 'storage', source: 'workspace', objectsCopied: true }),
  api.getWorkspaceStorageSource(),
];

describe('organization storage typed client', () => {
  it('uses the six contracts with encoded ids and keeps the ids out of the body', async () => {
    const seen: { route: string; body: unknown }[] = [];
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async (url, init) => {
        const route = `${init?.method ?? ''} ${new URL(String(url)).pathname}`;
        seen.push({ route, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        return Response.json({ ok: true, data: answers[route] });
      },
    });
    expect(await Promise.all(calls(api))).toEqual([
      { ok: true, value: status },
      { ok: true, value: { diagnostic } },
      { ok: true, value: { diagnostic, status } },
      { ok: true, value: changed },
      { ok: true, value: changed },
      { ok: true, value: source },
    ]);
    expect(seen).toEqual([
      { route: 'GET /api/organizations/org%2F1/storage', body: null },
      { route: 'POST /api/organizations/org%2F1/storage/probe', body: connection },
      { route: 'POST /api/organizations/org%2F1/storage/configure', body: { ...connection, objectsCopied: true } },
      { route: 'POST /api/organizations/org%2F1/workspaces/workspace%2F1/sources', body: { group: 'storage', source: 'organization', subfolder: 'shop-a' } },
      { route: 'POST /api/tenant/config-sources', body: { group: 'storage', source: 'workspace', objectsCopied: true } },
      { route: 'GET /api/tenant/config-sources/storage', body: null },
    ]);
  });

  it.each([
    'organization_storage_unconfigured',
    'configuration_changed',
    'stored_objects_present',
    'stored_objects_unverified',
    'inheriting_workspaces_present',
  ])('hands the refusal reason %s to the caller', async (reason) => {
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async () => Response.json({ ok: false, error: { code: 'conflict', message: 'Refused', details: { reason } } }, { status: 409 }),
    });
    for (const result of await Promise.all(calls(api))) {
      expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason } } });
    }
  });

  it('rejects an answer that carries credentials or any other unexpected field', async () => {
    const leaking: Readonly<Record<string, unknown>> = {
      ...answers,
      'GET /api/organizations/org%2F1/storage': { ...status, accessKeyId: connection.accessKeyId },
      'POST /api/organizations/org%2F1/storage/configure': { diagnostic, status: { ...status, secretAccessKey: connection.secretAccessKey } },
      'POST /api/organizations/org%2F1/storage/probe': { diagnostic, secretAccessKey: connection.secretAccessKey },
      'POST /api/organizations/org%2F1/workspaces/workspace%2F1/sources': { ...changed, keyPrefix: 'shops/workspaces/workspace-1' },
      'POST /api/tenant/config-sources': { ...changed, keyPrefix: 'shops/workspaces/workspace-1' },
      'GET /api/tenant/config-sources/storage': { ...source, bucket: 'holding-bucket' },
    };
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async (url, init) =>
        Response.json({ ok: true, data: leaking[`${init?.method ?? ''} ${new URL(String(url)).pathname}`] }),
    });
    const results = await Promise.all(calls(api));
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(results)).not.toContain(connection.secretAccessKey);
  });

  it('drops credentials nested in the answered location', async () => {
    const api = createApiClient({
      baseUrl: 'https://platform.example.test',
      fetchImpl: async () => Response.json({
        ok: true,
        data: { ...status, connection: { ...location, accessKeyId: connection.accessKeyId, secretAccessKey: connection.secretAccessKey } },
      }),
    });
    expect(await api.getOrganizationStorage({ organizationId: 'org-1' })).toEqual({ ok: true, value: status });
  });
});
