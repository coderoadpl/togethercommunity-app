import { describe, expect, it } from 'vitest';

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
        attachmentCreated: true,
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

  it('refuses a same-project 409 by default without attempting reuse', async () => {
    const host = 'courses.example.net';
    const { subject, recorded } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain already exists' } } },
      [`GET /v9/projects/prj_1/domains/${host}`]: { status: 200,
        payload: { name: host, projectId: 'prj_1', verified: true, verification: [] } },
    });
    expect(await subject.add(host)).toMatchObject({ ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Domain already exists' } });
    expect(recorded).toHaveLength(1);
  });

  it.each([false, true])('reuses a 409 only after reading the same project and hostname (verified=%s)', async (verified) => {
    const host = 'courses.example.net';
    const { subject, recorded } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain already exists' } } },
      [`GET /v9/projects/prj_1/domains/${host}`]: { status: 200, payload: { name: host, projectId: 'prj_1', verified, verification: [] } },
    }, [], { teamId: 'team_1' });
    expect(await subject.add(host, { reuseExpiredAttachment: true })).toEqual({ ok: true, value: { verified, verification: [], records: [], attachmentCreated: false } });
    expect(recorded.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST https://api.vercel.com/v10/projects/prj_1/domains?teamId=team_1',
      `GET https://api.vercel.com/v9/projects/prj_1/domains/${host}?teamId=team_1`,
    ]);
  });

  it.each([
    { name: 'courses.example.net', projectId: 'prj_other', verified: true },
    { name: 'other.example.net', projectId: 'prj_1', verified: true },
    { name: 'courses.example.net', projectId: 'prj_1' },
    {},
  ])('refuses reuse without an exact project-domain identity: %j', async (payload) => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain is unavailable' } } },
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 200, payload },
    });
    expect(await subject.add('courses.example.net', { reuseExpiredAttachment: true })).toEqual({ ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Domain is unavailable' } });
  });

  it.each([403, 404, 500])('keeps the original conflict when the project-domain read answers %s', async (status) => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain belongs to another project or account' } } },
      'GET /v9/projects/prj_1/domains/courses.example.net': { status },
    });
    expect(await subject.add('courses.example.net', { reuseExpiredAttachment: true })).toEqual({ ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Domain belongs to another project or account' } });
  });

  it('does not turn a non-conflict refusal into reuse', async () => {
    const { subject, recorded } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 403, payload: { error: { message: 'Domain access denied' } } },
    });
    expect(await subject.add('courses.example.net')).toMatchObject({ ok: false });
    expect(recorded).toHaveLength(1);
  });

  it('reuses an explicitly requested attachment on the matching branch', async () => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain already exists' } } },
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 200,
        payload: { name: 'courses.example.net', projectId: 'prj_1', verified: false, gitBranch: 'staging' } },
    }, [], { gitBranch: 'staging' });
    expect(await subject.add('courses.example.net', { reuseExpiredAttachment: true })).toMatchObject({ ok: true,
      value: { attachmentCreated: false } });
  });

  it.each([
    { configured: 'staging', returned: 'main' },
    { configured: undefined, returned: 'staging' },
    { configured: 'staging', returned: null },
    { configured: 'staging', returned: undefined },
  ])('requires the requested branch when reusing an attachment: %j', async ({ configured, returned }) => {
    const { subject } = provisioner({
      'POST /v10/projects/prj_1/domains': { status: 409, payload: { error: { message: 'Domain already exists' } } },
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 200,
        payload: { name: 'courses.example.net', projectId: 'prj_1', verified: true, gitBranch: returned } },
    }, [], configured === undefined ? {} : { gitBranch: configured });
    expect(await subject.add('courses.example.net', { reuseExpiredAttachment: true })).toMatchObject({ ok: false });
  });

  it('requires the configured branch during an ordinary ownership observation', async () => {
    const { subject, recorded } = provisioner({
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 200,
        payload: { name: 'courses.example.net', projectId: 'prj_1', verified: true, gitBranch: 'main' } },
      'GET /v6/domains/courses.example.net/config': { status: 200, payload: { misconfigured: false } },
    }, [], { gitBranch: 'staging' });
    expect(await subject.status('courses.example.net')).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(recorded).toHaveLength(1);
  });

  it('distinguishes an absent attachment from an unavailable ownership observation', async () => {
    const { subject, recorded } = provisioner({
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 404 },
      'GET /v9/projects/prj_1': { status: 200, payload: { id: 'prj_1' } },
    });
    expect(await subject.status('courses.example.net')).toEqual({ ok: true,
      value: { verified: false, misconfigured: true, verification: [], records: [] } });
    expect(recorded).toHaveLength(2);
  });

  it.each([{}, { id: 'prj_other' }])('defers an absent-domain observation without the exact visible project: %j', async (payload) => {
    const { subject } = provisioner({
      'GET /v9/projects/prj_1/domains/courses.example.net': { status: 404 },
      'GET /v9/projects/prj_1': { status: 200, payload },
    });
    expect(await subject.status('courses.example.net')).toMatchObject({ ok: false });
  });

  it.each([{}, null, { verified: 'false' }])('refuses incomplete ownership state: %j', async (payload) => {
    const { subject } = provisioner({ 'GET /v9/projects/prj_1/domains/courses.example.net': { status: 200, payload },
      'GET /v6/domains/courses.example.net/config': { status: 200, payload: { misconfigured: true } } });
    expect(await subject.status('courses.example.net')).toMatchObject({ ok: false });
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
