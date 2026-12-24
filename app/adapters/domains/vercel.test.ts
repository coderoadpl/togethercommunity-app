import { describe, expect, it } from 'vitest';

import { ok, type Identity, type TenantDomain } from '#core/domain/index.js';
import type { DomainProvisioner, TenantDomainEventInput } from '#core/server/index.js';
import { createInMemorySurfaceAssignmentRepository } from '#core/server/testing/surface-assignment-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { addTenantDomain, type TenantDomainDeps } from '#core/server/usecases/tenant-domains.js';

import { createVercelDomainProvisioner } from './vercel.js';

interface Recorded {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

const stubFetch = (
  responses: Record<string, { status: number; payload?: unknown }>,
  recorded: Recorded[],
): typeof fetch =>
  async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    recorded.push({
      method,
      url: url.toString(),
      authorization: headers.get('authorization'),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const match = responses[`${method} ${url.pathname}`];
    if (match === undefined) throw new Error(`unstubbed ${method} ${url.pathname}`);
    return new Response(
      match.payload === undefined ? null : JSON.stringify(match.payload),
      { status: match.status, headers: { 'content-type': 'application/json' } },
    );
  };

const provisioner = (
  responses: Record<string, { status: number; payload?: unknown }>,
  recorded: Recorded[] = [],
  overrides: { teamId?: string; gitBranch?: string } = {},
) => ({
  recorded,
  subject: createVercelDomainProvisioner({
    token: 'vercel-token',
    projectId: 'prj_1',
    fetchImpl: stubFetch(responses, recorded),
    ...overrides,
  }),
});

const TXT = {
  type: 'TXT',
  domain: '_vercel.course.acme.example',
  value: 'vc-domain-verify=course.acme.example,abc',
};

const ATTACHED = { name: 'course.acme.example', apexName: 'acme.example', projectId: 'prj_1', verified: true };

const owner: Identity = {
  userId: 'u-1',
  email: 'owner@acme.example',
  name: 'Owner',
  emailVerified: true,
  tenantAccess: 'staff',
  tenantId: 't-acme',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

const unused = () => Promise.reject(new Error('not used when a domain is added'));

const domainDeps = (
  rows: TenantDomain[],
  events: TenantDomainEventInput[],
  domainProvisioner: DomainProvisioner,
): TenantDomainDeps => {
  const tenantDomains = createInMemoryTenantDomainRepository(rows, events);
  const routing = { appBaseUrl: 'https://start.together.example', baseDomain: 'together.example', singleTenantMode: false };
  let nextId = 0;
  return {
    tenantDomains,
    surfaceOrigins: { ...routing, tenantDomains, surfaceAssignments: createInMemorySurfaceAssignmentRepository(rows) },
    domainEvents: { append: async (_tenantId, event) => { events.push(event); } },
    provisioner: domainProvisioner,
    rateLimit: { claim: async () => true, purgeExpired: async () => 0 },
    notifications: {
      insert: unused,
      insertMany: unused,
      listForRecipient: unused,
      markRead: unused,
      markAllRead: unused,
      unreadCount: unused,
      hasUnreadDmNotification: unused,
      markDmConversationRead: unused,
    },
    tenantAccess: { listTenantsForStaff: unused, listStaffForTenant: unused, findStaffGrant: unused, findMember: unused },
    realtimeBus: { publish: () => undefined, subscribe: () => () => undefined },
    ids: { nextId: () => `id-${String((nextId += 1))}` },
    clock: { nowIso: () => '2026-09-08T00:00:00.000Z' },
    storage: {
      list: unused,
      getObject: unused,
      putObject: unused,
      objectUrl: (configuration, key) => new URL(key, configuration.endpoint),
      probe: unused,
      probeCors: unused,
      presignPut: (input) => ok(input.url),
      presignGet: (input) => ok(input.url),
      delete: unused,
      head: unused,
      copyObject: unused,
      digestObject: unused,
      healthcheck: unused,
      test: unused,
    },
    secretResolver: { resolve: unused },
    routing,
    customDomainTarget: 'cname.vercel-dns.com',
  };
};

describe('adding a host whose expired claim is still attached to the project', () => {
  const addAttachedHost = async (claim: Pick<TenantDomain, 'tenantId' | 'provider'>) => {
    const rows = [tenantDomainFixture({ id: 'd-expired', domain: 'course.acme.example', ...claim })];
    const events: TenantDomainEventInput[] = [];
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': {
        status: 409,
        payload: { error: { code: 'domain_taken', message: 'Domain is already in use' } },
      },
      'GET /v9/projects/prj_1/domains/course.acme.example': {
        status: 200,
        payload: { ...ATTACHED, verified: false, verification: [TXT] },
      },
    });
    const result = await addTenantDomain({ identity: owner }, { domain: 'course.acme.example' }, domainDeps(rows, events, subject));
    return { result, rows, events };
  };

  it.each([
    ['another workspace', 't-other', 'vercel'],
    ['the same workspace', 't-acme', 'vercel'],
    ['another workspace, attached by the operator', 't-other', 'manual'],
  ] as const)('replaces the expired claim of %s', async (_holder, tenantId, provider) => {
    const { result, rows, events } = await addAttachedHost({ tenantId, provider });

    expect(result.ok).toBe(true);
    expect(rows).toEqual([expect.objectContaining({
      id: 'id-1',
      tenantId: 't-acme',
      domain: 'course.acme.example',
      provider: 'vercel',
      verified: false,
      createdAt: '2026-09-08T00:00:00.000Z',
      verification: [{ type: 'TXT', name: TXT.domain, value: TXT.value }],
    })]);
    expect(events.map((event) => [event.kind, event.tenantId])).toEqual([
      ['domain_expired', tenantId],
      ['domain_added', 't-acme'],
    ]);
  });

  it('refuses a host whose expired claim never attached it', async () => {
    const { result, rows } = await addAttachedHost({ tenantId: 't-other', provider: 'dns' });

    expect(result).toEqual({
      ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Domain is already in use' },
    });
    expect(rows.map((row) => row.id)).toEqual(['d-expired']);
  });
});

describe('vercel domain provisioner', () => {
  it('adds the domain with the configured git branch and team scope', async () => {
    const { subject, recorded } = provisioner(
      { 'POST /v10/projects/prj_1/domains': { status: 200, payload: { verified: false, verification: [TXT] } } },
      [],
      { teamId: 'team_1', gitBranch: 'staging' },
    );

    const result = await subject.add('course.acme.example');

    expect(result).toEqual({
      ok: true,
      value: {
        verified: false,
        verification: [{
          type: 'TXT',
          name: '_vercel.course.acme.example',
          value: 'vc-domain-verify=course.acme.example,abc',
        }],
        records: [{ type: 'TXT', name: '_vercel.course.acme.example', value: 'vc-domain-verify=course.acme.example,abc', purpose: 'ownership' }],
      },
    });
    expect(recorded).toEqual([{
      method: 'POST',
      url: 'https://api.vercel.com/v10/projects/prj_1/domains?teamId=team_1',
      authorization: 'Bearer vercel-token',
      body: { name: 'course.acme.example', gitBranch: 'staging' },
    }]);
  });

  it('lets the caller override the git branch of a single add', async () => {
    const { subject, recorded } = provisioner(
      { 'POST /v10/projects/prj_1/domains': { status: 200, payload: { verified: true, verification: [] } } },
      [],
      { gitBranch: 'staging' },
    );

    await subject.add('course.acme.example', { gitBranch: 'main' });

    expect(recorded[0]?.body).toEqual({ name: 'course.acme.example', gitBranch: 'main' });
  });

  it('reads verification records and the DNS configuration for the status', async () => {
    const { subject } = provisioner({
      'GET /v9/projects/prj_1/domains/course.acme.example': {
        status: 200,
        payload: { verified: false, verification: [TXT] },
      },
      'GET /v6/domains/course.acme.example/config': {
        status: 200,
        payload: { misconfigured: true },
      },
    });

    const result = await subject.status('course.acme.example');

    expect(result).toEqual({
      ok: true,
      value: {
        verified: false,
        misconfigured: true,
        verification: [{
          type: 'TXT',
          name: '_vercel.course.acme.example',
          value: 'vc-domain-verify=course.acme.example,abc',
        }],
        records: [{ type: 'TXT', name: '_vercel.course.acme.example', value: 'vc-domain-verify=course.acme.example,abc', purpose: 'ownership' }],
      },
    });
  });

  it.each([{}, { misconfigured: 'no' }])(
    'treats a config response without a boolean flag as misconfigured: %j',
    async (payload) => {
      const { subject } = provisioner({
        'POST /v9/projects/prj_1/domains/course.acme.example/verify': {
          status: 200,
          payload: { verified: true },
        },
        'GET /v9/projects/prj_1/domains/course.acme.example': {
          status: 200,
          payload: { verified: true, verification: [] },
        },
        'GET /v6/domains/course.acme.example/config': { status: 200, payload },
      });
      const expected = {
        ok: true,
        value: { verified: true, misconfigured: true, verification: [], records: [] },
      };

      expect(await subject.status('course.acme.example')).toEqual(expected);
      expect(await subject.verify('course.acme.example')).toEqual(expected);
    },
  );

  it('triggers verification and re-reads the resulting state', async () => {
    const { subject, recorded } = provisioner({
      'POST /v9/projects/prj_1/domains/course.acme.example/verify': { status: 200, payload: { verified: true } },
      'GET /v9/projects/prj_1/domains/course.acme.example': {
        status: 200,
        payload: { verified: true, verification: [] },
      },
      'GET /v6/domains/course.acme.example/config': { status: 200, payload: { misconfigured: false } },
    });

    const result = await subject.verify('course.acme.example');

    expect(result).toEqual({ ok: true, value: { verified: true, misconfigured: false, verification: [], records: [] } });
    expect(recorded.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'POST /v9/projects/prj_1/domains/course.acme.example/verify',
      'GET /v9/projects/prj_1/domains/course.acme.example',
      'GET /v6/domains/course.acme.example/config',
    ]);
  });

  it('reads the state of a domain whose TXT challenge is not published yet', async () => {
    const { subject } = provisioner({
      'POST /v9/projects/prj_1/domains/course.acme.example/verify': {
        status: 400,
        payload: {
          error: {
            code: 'missing_txt_record',
            message: 'Domain does not have a TXT record verifying the project domain',
          },
        },
      },
      'GET /v9/projects/prj_1/domains/course.acme.example': {
        status: 200,
        payload: { verified: false, verification: [TXT] },
      },
      'GET /v6/domains/course.acme.example/config': { status: 200, payload: { misconfigured: false } },
    });

    expect(await subject.verify('course.acme.example')).toEqual({
      ok: true,
      value: {
        verified: false,
        misconfigured: false,
        verification: [{
          type: 'TXT',
          name: '_vercel.course.acme.example',
          value: 'vc-domain-verify=course.acme.example,abc',
        }],
        records: [{ type: 'TXT', name: '_vercel.course.acme.example', value: 'vc-domain-verify=course.acme.example,abc', purpose: 'ownership' }],
      },
    });
  });

  it('treats a domain the project no longer holds as removed', async () => {
    const { subject } = provisioner({
      'DELETE /v9/projects/prj_1/domains/course.acme.example': { status: 404 },
    });

    expect(await subject.remove('course.acme.example')).toEqual({ ok: true, value: undefined });
  });

  it('reports a project the token cannot reach instead of a pending domain', async () => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': {
        status: 404,
        payload: { error: { code: 'not_found', message: 'Project not found' } },
      },
      'GET /v9/projects/prj_1/domains/course.acme.example': { status: 404 },
      'GET /v6/domains/course.acme.example/config': { status: 200, payload: { misconfigured: false } },
    });

    expect(await subject.add('course.acme.example')).toEqual({
      ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Project not found' },
    });
    expect(await subject.status('course.acme.example')).toEqual({
      ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel responded with HTTP 404.' },
    });
  });

  it('surfaces the provider message as an integration failure', async () => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': {
        status: 409,
        payload: { error: { code: 'domain_taken', message: 'Domain is already in use by another project' } },
      },
    });

    expect(await subject.add('course.acme.example')).toEqual({
      ok: false,
      error: {
        code: 'integration_unavailable',
        message: 'Vercel: Domain is already in use by another project',
      },
    });
  });

  describe('re-attaching a host the caller already claimed', () => {
    const POST_DOMAIN = 'POST /v10/projects/prj_1/domains';
    const GET_DOMAIN = 'GET /v9/projects/prj_1/domains/course.acme.example';
    const conflict = (message: string) => ({ status: 409, payload: { error: { code: 'domain_taken', message } } });
    const calls = (recorded: Recorded[]) => recorded.map((call) => `${call.method} ${new URL(call.url).pathname}`);

    it('returns the state of a host already attached to this project', async () => {
      const { subject, recorded } = provisioner({
        [POST_DOMAIN]: conflict('Domain is already in use'),
        [GET_DOMAIN]: { status: 200, payload: { ...ATTACHED, verified: false, verification: [TXT] } },
      }, [], { teamId: 'team_1' });

      expect(await subject.add('course.acme.example', { reattach: true })).toEqual({
        ok: true,
        value: {
          verified: false,
          verification: [{ type: 'TXT', name: TXT.domain, value: TXT.value }],
          records: [{ type: 'TXT', name: TXT.domain, value: TXT.value, purpose: 'ownership' }],
        },
      });
      expect(calls(recorded)).toEqual([POST_DOMAIN, GET_DOMAIN]);
      expect(recorded[1]?.url).toBe('https://api.vercel.com/v9/projects/prj_1/domains/course.acme.example?teamId=team_1');
    });

    it.each([
      ['does not hold the host', { status: 404, payload: { error: { code: 'not_found', message: 'Domain not found' } } }],
      ['answers with another host', { status: 200, payload: { ...ATTACHED, name: 'other.acme.example' } }],
      ['answers without a host', { status: 200, payload: { verified: true } }],
      ['cannot be read', { status: 500 }],
    ])('keeps the conflict when this project %s', async (_case, read) => {
      const { subject } = provisioner({
        [POST_DOMAIN]: conflict('Domain is already in use by another project'),
        [GET_DOMAIN]: read,
      });

      expect(await subject.add('course.acme.example', { reattach: true })).toEqual({
        ok: false,
        error: { code: 'integration_unavailable', message: 'Vercel: Domain is already in use by another project' },
      });
    });

    it.each([400, 402, 403, 404, 429, 500])('keeps any other refusal without reading the project: %i', async (status) => {
      const { subject, recorded } = provisioner({
        [POST_DOMAIN]: { status, payload: { error: { code: 'refused', message: 'Refused' } } },
        [GET_DOMAIN]: { status: 200, payload: ATTACHED },
      });

      expect(await subject.add('course.acme.example', { reattach: true })).toEqual({
        ok: false,
        error: { code: 'integration_unavailable', message: 'Vercel: Refused' },
      });
      expect(calls(recorded)).toEqual([POST_DOMAIN]);
    });

    it('refuses an attached host the caller holds no claim on', async () => {
      const { subject, recorded } = provisioner({
        [POST_DOMAIN]: conflict('Domain is already in use'),
        [GET_DOMAIN]: { status: 200, payload: ATTACHED },
      });

      expect(await subject.add('course.acme.example')).toEqual({
        ok: false,
        error: { code: 'integration_unavailable', message: 'Vercel: Domain is already in use' },
      });
      expect(calls(recorded)).toEqual([POST_DOMAIN]);
    });
  });

  it('hides project and team identifiers from the provider message', async () => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': {
        status: 403,
        payload: {
          error: {
            code: 'forbidden',
            message: 'Not authorized to access project prj_9aBcD under team_XyZ12',
          },
        },
      },
    });

    expect(await subject.add('course.acme.example')).toEqual({
      ok: false,
      error: {
        code: 'integration_unavailable',
        message: 'Vercel: Not authorized to access project … under …',
      },
    });
  });

  it('gives up on a call whose caller deadline has already passed', async () => {
    const subject = createVercelDomainProvisioner({
      token: 'vercel-token',
      projectId: 'prj_1',
      fetchImpl: async (_input, init) => {
        if (init?.signal?.aborted === true) throw new Error('The operation was aborted');
        return new Response('{}', { status: 200 });
      },
    });

    expect(await subject.status('course.acme.example', { signal: AbortSignal.abort() })).toEqual({
      ok: false,
      error: {
        code: 'integration_unavailable',
        message: 'Vercel is unreachable: The operation was aborted',
      },
    });
  });

  it('reports an unreachable API instead of throwing', async () => {
    const subject = createVercelDomainProvisioner({
      token: 'vercel-token',
      projectId: 'prj_1',
      fetchImpl: () => Promise.reject(new Error('ECONNRESET')),
    });

    expect(await subject.status('course.acme.example')).toMatchObject({
      ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel is unreachable: ECONNRESET' },
    });
  });
});
