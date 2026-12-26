import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/query-core';

import {
  lessonPlaybackVideoSchema,
  type LessonPlaybackVideo,
  type StudentLessonPlaybackOutput,
} from '#core/contract/index.js';
import { ok, type AppError, type Result } from '#core/domain/index.js';

import { ApiError, apiFailureSource, createApiClient, unwrap } from './http.js';
import { publicParcelLockerQuery } from './queries.js';
import { createSignInClientApi, type SignInClientApi } from './sign-in-clients.js';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('createApiClient', () => {
  it('uses origin-only referrers and refuses redirects for OAuth consent calls', async () => {
    const baseUrl = 'https://api.example.test';
    const id = 'a'.repeat(43);
    const endpoint = `${baseUrl}/api/oauth2/consent-requests/${id}`;
    const request = {
      clientName: 'Example client', redirectHost: 'client.example.test', workspaceName: 'Example workspace',
      email: 'account@example.test', scopes: ['openid'], restartTo: '/api/oauth2/authorize?prompt=consent',
    };
    const decision = { redirectTo: 'https://client.example.test/callback?error=access_denied' };
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(init).toMatchObject({ credentials: 'include', redirect: 'error', referrerPolicy: 'origin', cache: 'no-store' });
      expect(input).toBe(init?.method === 'GET' ? endpoint : `${endpoint}/decision`);
      return jsonResponse(init?.method === 'GET' ? request : decision);
    };
    const client = createSignInClientApi({ baseUrl, fetchImpl });
    await expect(client.getOAuth2ConsentRequest(id)).resolves.toEqual(ok(request));
    await expect(client.decideOAuth2Consent({ id, decision: 'deny' })).resolves.toEqual(ok(decision));
  });

  const signInClientCommands = [
    ['requestSignInClientActivation', (client: SignInClientApi) => client.requestSignInClientActivation('client-1')],
    ['checkSignInClientActivation', (client: SignInClientApi) => client.checkSignInClientActivation('client-1')],
    ['approvePlatformSignInClient', (client: SignInClientApi) => client.approvePlatformSignInClient('client-1')],
    ['rejectPlatformSignInClient', (client: SignInClientApi) => client.rejectPlatformSignInClient('client-1')],
    ['attestPlatformSignInClientHost', (client: SignInClientApi) => client.attestPlatformSignInClientHost({ id: 'client-1', reason: 'Host attested' })],
  ] as const;
  const redirectAnswers = [
    ['a followed redirect', () => Object.defineProperty(jsonResponse({ ok: true, data: {} }), 'redirected', { value: true })],
    ['a 3xx status', () => new Response(null, { status: 307, headers: { location: 'https://other.example.test/api' } })],
  ] as const;

  it.each(signInClientCommands.flatMap(([name, call]) => redirectAnswers.map(([answer, respond]) => [name, answer, call, respond] as const)))(
    'refuses a redirect for %s after %s without a second request',
    async (_name, _answer, call, respond) => {
      const redirects: Array<RequestRedirect | undefined> = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        redirects.push(init?.redirect);
        return respond();
      };
      const result = await call(createSignInClientApi({ baseUrl: 'https://api.example.test', fetchImpl }));
      expect(result).toEqual({ ok: false, error: { code: 'internal', message: 'Request refused a redirect' } });
      expect(redirects).toEqual(['error']);
    },
  );

  it('preserves public coupon-unlocked shipping rates while stripping private ids from the SDK response', async () => {
    const breakdown = { couponId: 'coupon-1', code: 'EXAMPLE', originalCents: 100, discountCents: 1, finalCents: 99, lowestPriceLast30DaysCents: 100, currency: 'PLN' };
    const rate = { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none' };
    const api = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async () => jsonResponse({ ok: true, data: {
      breakdown, recurringDuration: 'first_invoice', unlockedShippingRates: [{ ...rate, unlockedByCouponIds: ['private-coupon'], code: 'private-code' }],
    } }) });
    const result = await api.validateCouponForCheckout({ productId: 'product-1', couponCode: 'EXAMPLE' });
    expect(result).toEqual(ok({ breakdown, recurringDuration: 'first_invoice', unlockedShippingRates: [rate] }));
    if (!result.ok) throw new Error('Expected coupon validation');
    expect(result.value.unlockedShippingRates?.[0]?.id).toBe('invited');
  });

  it('passes application key pagination and preserves the existing optional abort signal', async () => {
    const requests: Array<{ url: string; signal?: AbortSignal | null }> = [];
    const signal = new AbortController().signal;
    const api = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (url, init) => {
      requests.push({ url: String(url), ...(init?.signal === undefined ? {} : { signal: init.signal }) });
      return jsonResponse({ ok: true, data: { apiKeys: [], nextCursor: 'nextPage' } });
    } });
    expect(await api.listApplicationKeys(signal)).toEqual(ok({ apiKeys: [], nextCursor: 'nextPage' }));
    expect(await api.listApplicationKeys(signal, { limit: 2, cursor: 'nextPage' })).toEqual(ok({ apiKeys: [], nextCursor: 'nextPage' }));
    expect(requests).toEqual([
      { url: 'https://api.example.test/api/api-keys/application', signal },
      { url: 'https://api.example.test/api/api-keys/application?limit=2&cursor=nextPage', signal },
    ]);
  });

  it.each(['archive', 'restore'] as const)('posts the course %s action and preserves refusal details', async (action) => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe(`https://api.example.test/api/courses/${action}`);
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ courseId: 'course-1' }));
      return jsonResponse({ ok: false, error: { code: 'validation', message: 'Referenced by Sample product' } }, 400);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    const result = action === 'archive'
      ? await client.archiveCourse({ courseId: 'course-1' })
      : await client.restoreCourse({ courseId: 'course-1' });
    expect(result).toEqual({ ok: false, error: { code: 'validation', message: 'Referenced by Sample product' } });
  });

  it('posts a personalisation correction to the order route and surfaces a validation refusal', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/orders/order%2F1/personalization');
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ orderId: 'order/1', productId: 'book', text: 'For Alex' }));
      return jsonResponse({ ok: false, error: { code: 'validation', message: 'This order line has no personalisation' } }, 400);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    expect(await client.correctOrderPersonalization({ orderId: 'order/1', productId: 'book', text: 'For Alex' }))
      .toEqual({ ok: false, error: { code: 'validation', message: 'This order line has no personalisation' } });
  });

  it('posts delivery corrections to the tenant order route', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/orders/order%2F1/delivery-details');
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ orderId: 'order/1', expected: { phone: null }, phone: '500000000' }));
      return jsonResponse({ ok: false, error: { code: 'delivery_correction_shipment_bought', message: 'Already bought' } }, 409);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    expect(await client.correctOrderDelivery({ orderId: 'order/1', expected: { phone: null }, phone: '500000000' }))
      .toEqual({ ok: false, error: { code: 'delivery_correction_shipment_bought', message: 'Already bought' } });
  });

  it('parses a successful delivery correction with just the updated order', async () => {
    const order = {
      id: 'order-1', tenantId: 'tenant-1', memberId: 'member-1', productId: 'book', priceId: null, mode: 'live', kind: 'one_time',
      status: 'paid', amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
      createdAt: '2026-11-25T10:00:00.000Z', memberEmail: 'buyer@example.org', memberName: 'Buyer', productTitle: 'Book', couponCode: null,
    };
    const fetchImpl: typeof fetch = async () => jsonResponse({ ok: true, data: { order } });
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.correctOrderDelivery({ orderId: 'order-1', expected: { phone: null }, phone: '500000000' })).resolves.toEqual(ok({ order }));
  });

  it('selects archived courses without changing the active list request', async () => {
    const paths: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      paths.push(String(input));
      return jsonResponse({ ok: true, data: { courses: [] } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await client.listCourses();
    await client.listCourses(undefined, { archived: true });
    expect(paths).toEqual(['https://api.example.test/api/courses', 'https://api.example.test/api/courses?archived=true']);
  });

  it('deletes a product draft through the typed contract', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/products/delete');
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ productId: 'draft-1' }));
      return jsonResponse({ ok: true, data: { deleted: true } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.deleteProductDraft({ productId: 'draft-1' })).resolves.toEqual(ok({ deleted: true }));
  });

  it('reads and writes product stock through the typed contract and surfaces sold_out', async () => {
    const stock = { productId: 'poster/1', onHand: 2, reserved: 1, available: 1, lowStockThreshold: 1, lowStockNotifiedAt: null, low: true, soldOut: false, updatedAt: '2026-11-05T10:00:00.000Z' };
    const calls: Array<[string, string | undefined, unknown]> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push([String(input), init?.method, init?.body]);
      if (String(input).endsWith('/adjust')) return jsonResponse({ ok: false, error: { code: 'sold_out', message: '"Poster" is sold out' } }, 409);
      return jsonResponse({ ok: true, data: { stock } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.getProductStock('poster/1')).resolves.toEqual(ok({ stock }));
    await expect(client.enableProductStock({ productId: 'poster/1', onHand: 2, lowStockThreshold: 1 })).resolves.toEqual(ok({ stock }));
    await expect(client.setProductStockThreshold({ productId: 'poster/1', lowStockThreshold: 1 })).resolves.toEqual(ok({ stock }));
    await expect(client.adjustProductStock({ productId: 'poster/1', delta: -1, reason: 'damaged' })).resolves.toEqual({ ok: false, error: { code: 'sold_out', message: '"Poster" is sold out' } });
    expect(calls).toEqual([
      ['https://api.example.test/api/products/poster%2F1/stock', 'GET', null],
      ['https://api.example.test/api/products/stock/enable', 'POST', JSON.stringify({ productId: 'poster/1', onHand: 2, lowStockThreshold: 1 })],
      ['https://api.example.test/api/products/stock/threshold', 'POST', JSON.stringify({ productId: 'poster/1', lowStockThreshold: 1 })],
      ['https://api.example.test/api/products/stock/adjust', 'POST', JSON.stringify({ productId: 'poster/1', delta: -1, reason: 'damaged' })],
    ]);
  });

  it('reads, sets and clears surface assignments through the typed contract and preserves a refusal', async () => {
    const surfaces = {
      assignments: [{ role: 'main', domain: null }, { role: 'studio', domain: null }, { role: 'member', domain: null }, { role: 'storefront', domain: null }, { role: 'checkout', domain: 'shop.example.net' }],
      origins: [{ surface: 'studio', origin: 'https://acme.example.org' }, { surface: 'member', origin: 'https://acme.example.org' }, { surface: 'storefront', origin: 'https://acme.example.org' }, { surface: 'checkout', origin: 'https://shop.example.net' }],
    };
    const calls: Array<[string, string | undefined, unknown]> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push([String(input), init?.method, init?.body]);
      if (String(input).endsWith('/clear')) return jsonResponse({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } }, 403);
      return jsonResponse({ ok: true, data: { surfaces } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.getSurfaceAssignments()).resolves.toEqual(ok({ surfaces }));
    await expect(client.setSurfaceAssignment({ role: 'checkout', domain: 'shop.example.net' })).resolves.toEqual(ok({ surfaces }));
    await expect(client.clearSurfaceAssignment({ role: 'checkout' })).resolves.toEqual({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } });
    expect(calls).toEqual([
      ['https://api.example.test/api/tenant/surfaces', 'GET', null],
      ['https://api.example.test/api/tenant/surfaces', 'POST', JSON.stringify({ role: 'checkout', domain: 'shop.example.net' })],
      ['https://api.example.test/api/tenant/surfaces/clear', 'POST', JSON.stringify({ role: 'checkout' })],
    ]);
  });

  it.each(['live', 'test'] as const)('selects the %s KSeF credential slot for a connection test', async (mode) => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/integrations/ksef/test');
      expect(init?.body).toBe(JSON.stringify({ mode }));
      return jsonResponse({ ok: true, data: { ok: true, diagnostic: 'Connected' } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.testKsefConnection(mode)).resolves.toEqual(ok({ ok: true, diagnostic: 'Connected' }));
  });

  it('sends an invoice through the order route and preserves an authorization failure', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/orders/order%2Fone/invoice/send');
      expect(init?.method).toBe('POST');
      return jsonResponse({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } }, 403);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    await expect(client.sendInvoice('order/one')).resolves.toEqual({
      ok: false, error: { code: 'forbidden', message: 'Forbidden' },
    });
  });


  it('parses a successful envelope through the route output schema', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/health');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });

      return jsonResponse({
        ok: true,
        data: {
          status: 'ok',
          version: '0.1.0',
          sha: 'cafe1234',
          database: 'up',
          environment: 'production',
          production: true,
          commit: 'cafe1234',
          databaseFingerprint: 'b1bfbb98b4f7',
          expectedMigrations: 82,
          appliedMigrations: 82,
          schemaCurrent: true,
          schemaFingerprint: 'c087b16a6bb6',
          schemaFingerprintMatch: true,
          ksefValidator: 'ok',
        },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.health()).resolves.toEqual({
      ok: true,
      value: {
        status: 'ok',
        version: '0.1.0',
        sha: 'cafe1234',
        database: 'up',
        environment: 'production',
        production: true,
        commit: 'cafe1234',
        databaseFingerprint: 'b1bfbb98b4f7',
        expectedMigrations: 82,
        appliedMigrations: 82,
        schemaCurrent: true,
        schemaFingerprint: 'c087b16a6bb6',
        schemaFingerprintMatch: true,
        ksefValidator: 'ok',
      },
    });
  });

  it('parses the instance description of the health answer and rejects a malformed one', async () => {
    const answer = (instance: unknown): typeof fetch => async () => jsonResponse({
      ok: true,
      data: {
        status: 'ok', version: '0.1.0', sha: 'cafe1234', database: 'up', environment: 'production', production: true,
        commit: 'cafe1234', databaseFingerprint: 'b1bfbb98b4f7', expectedMigrations: 82, appliedMigrations: 82,
        schemaCurrent: true, schemaFingerprint: 'c087b16a6bb6', schemaFingerprintMatch: true, ksefValidator: 'ok', instance,
      },
    });
    const instance = { baseDomain: 'example.com', singleTenant: false, databaseIdentity: '0123456789abcdef' };
    await expect(createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: answer(instance) }).health())
      .resolves.toMatchObject({ ok: true, value: { instance } });
    await expect(createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: answer({ ...instance, databaseIdentity: 'postgres://db' }) }).health())
      .resolves.toMatchObject({ ok: false });
  });

  it('requests and parses signed student lesson playback', async () => {
    const video: LessonPlaybackVideo = {
      kind: 'bunny',
      storageKey: 'videos/one',
      videoId: 'video-1',
      libraryId: 'library-1',
      embedUrl: 'https://iframe.mediadelivery.net/embed/library-1/video-1',
      hlsUrl: 'https://vz-demo.b-cdn.net/video-1/playlist.m3u8',
      signed: true,
    };
    const output: StudentLessonPlaybackOutput = {
      lessonId: 'lesson/one',
      expiresAt: '1998-08-07T18:00:00.000Z',
      videos: [lessonPlaybackVideoSchema.parse(video)],
    };
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/student/lessons/lesson%2Fone/playback');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      return jsonResponse({ ok: true, data: output });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.studentLessonPlayback('lesson/one')).resolves.toEqual(ok(output));
  });

  it('posts the tenant domain storage CORS check to the contract route', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/tenant/domains/storage-cors/check');
      expect(init).toMatchObject({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ domain: 'courses.example.test' }),
      });
      return jsonResponse({
        ok: true,
        data: {
          routing: {
            tenantHost: 'academy.example.test',
            storageCorsOrigins: ['https://academy.example.test', 'https://courses.example.test'],
            canonicalOrigin: 'https://courses.example.test',
            customDomains: [{
              domain: 'courses.example.test',
              verified: true,
              status: 'active',
              records: [],
              lastCheckedAt: null,
              lastError: null,
              storageCorsStatus: 'ok',
            }],
            customDomainTarget: 'target.example.test',
            apexDomainsSupported: false,
            canAddCustomDomain: true,
          },
        },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.checkTenantDomainStorageCors({ domain: 'courses.example.test' }))
      .resolves.toMatchObject({ ok: true, value: { routing: { customDomains: [{ storageCorsStatus: 'ok' }] } } });
  });

  it('sends the shared secret header and parses the dispatch envelope', async () => {
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/internal/dispatch-email');
      expect(init).toMatchObject({ method: 'POST' });
      seen = new Headers(init?.headers);
      return jsonResponse({ ok: true, data: { attemptsMade: 3, sentCount: 2, failedCount: 1 } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.dispatchEmail('shhh')).resolves.toEqual({
      ok: true,
      value: { attemptsMade: 3, sentCount: 2, failedCount: 1 },
    });
    expect(seen?.get('x-email-dispatch-secret')).toBe('shhh');
  });

  it('leaves redirect handling to the transport unless the client opts into refusal', async () => {
    const seen: Array<RequestRedirect | undefined> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen.push(init?.redirect);
      return jsonResponse({ ok: true, data: { status: 'ok' } });
    };
    await createApiClient({ baseUrl: 'https://api.example.test', fetchImpl }).health();
    await createApiClient({ baseUrl: 'https://api.example.test', fetchImpl, refuseRedirects: true }).health();
    expect(seen).toEqual([undefined, 'error']);
  });

  it('fails closed when a refusing client still receives a redirect answer', async () => {
    const fetchImpl: typeof fetch = async () => new Response(null, { status: 308, headers: { location: 'https://other.example.test/api/health' } });
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl, refuseRedirects: true });
    await expect(client.health()).resolves.toEqual({ ok: false, error: { code: 'internal', message: 'Request refused a redirect' } });
  });

  it('sends the scheduler operator secret on bodyless GET requests', async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeNull();
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('x-scheduler-operator-secret')).toBe('operator-secret');
      return jsonResponse({ ok: true, data: { runs: [], nextCursor: null } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.listGlobalSchedulerRuns({}, 'operator-secret')).resolves.toEqual({
      ok: true,
      value: { runs: [], nextCursor: null },
    });
  });

  it('refuses redirect answers for both global scheduler commands', async () => {
    const fetchImpl: typeof fetch = async () => new Response(null, { status: 302 });
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
    const failure = { ok: false, error: { code: 'internal', message: 'Operator request refused a redirect' } };
    await expect(client.listGlobalSchedulerRuns({}, 'operator-fixture')).resolves.toEqual(failure);
    await expect(client.getGlobalSchedulerRun('run-id', 'operator-fixture')).resolves.toEqual(failure);
  });

  it('serializes campaign filters for tenant scheduler runs', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      expect(input).toBe('https://api.example.test/api/marketing/scheduler-runs?campaignId=campaign-1&includeIdle=true&limit=10');
      return jsonResponse({
        ok: true,
        data: {
          items: [],
          summary: { runsLast24Hours: 0, sentLast24Hours: 0, failedLast24Hours: 0, lastRun: null },
          nextCursor: null,
        },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.listTenantSchedulerRuns({ campaignId: 'campaign-1', includeIdle: true, limit: 10 })).resolves.toMatchObject({
      ok: true,
      value: { items: [], nextCursor: null },
    });
  });

  it('preserves source-app and transport filters in send-log exports', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe(
        'https://api.example.test/api/marketing/sends/export?format=csv&kind=transactional&transport=smtp&sourceApp=orders-app&recipient=member%40example.test',
      );
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      return jsonResponse({
        ok: true,
        data: {
          filename: 'email-sends-alpha.csv',
          mimeType: 'text/csv; charset=utf-8',
          content: 'source_app\norders-app',
        },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.exportEmailSends({
      format: 'csv',
      kind: 'transactional',
      transport: 'smtp',
      sourceApp: 'orders-app',
      recipient: 'member@example.test',
    })).resolves.toMatchObject({ ok: true, value: { filename: 'email-sends-alpha.csv' } });
  });

  it('keeps the selected list in session marketing contact list queries', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/marketing/contacts?listId=list-alpha&limit=25&search=member');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      return jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'Login required' } }, 401);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.listMarketingContacts({
      listId: 'list-alpha',
      limit: 25,
      search: 'member',
    })).resolves.toEqual({
      ok: false,
      error: { code: 'unauthorized', message: 'Login required' },
    });
  });

  it('keeps the selected list in M2M marketing contact list queries', async () => {
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/m2m/marketing/contacts?listId=list-beta&suppressed=false');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      seen = new Headers(init?.headers);
      return jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'Login required' } }, 401);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.listMarketingContacts(
      { listId: 'list-beta', suppressed: false },
      { apiKey: 'test-api-key' },
    )).resolves.toEqual({
      ok: false,
      error: { code: 'unauthorized', message: 'Login required' },
    });
    expect(seen?.get('x-api-key')).toBe('test-api-key');
  });

  it('keeps the selected list in marketing contact exports', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/marketing/contacts/export?listId=list-gamma&archived=false');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      return jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'Login required' } }, 401);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.exportMarketingContacts({
      listId: 'list-gamma',
      archived: false,
    })).resolves.toEqual({
      ok: false,
      error: { code: 'unauthorized', message: 'Login required' },
    });
  });

  it('keeps path identifiers out of marketing directory query strings', async () => {
    const urls: URL[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(new URL(String(input)));
      return jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'Login required' } }, 401);
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await client.getMarketingContact({ contactId: 'contact/one' });
    await client.getMarketingContactImport({ importId: 'import/one' });
    await client.getMarketingContactImportRows({ importId: 'import/one', offset: 10, limit: 20 });

    expect(urls.map((url) => url.pathname)).toEqual([
      '/api/marketing/contacts/contact%2Fone',
      '/api/marketing/contact-imports/import%2Fone',
      '/api/marketing/contact-imports/import%2Fone/rows',
    ]);
    expect(urls.map((url) => url.searchParams.has('contactId'))).toEqual([false, false, false]);
    expect(urls.map((url) => url.searchParams.has('importId'))).toEqual([false, false, false]);
    expect(urls[2]?.searchParams.get('offset')).toBe('10');
    expect(urls[2]?.searchParams.get('limit')).toBe('20');
  });

  it('serializes both lesson and space filters on post search', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      expect(input).toBe(
        'https://api.example.test/api/posts/search?query=silnik&limit=5&lessonId=l1&spaceId=s1&spaceId=s2',
      );
      return jsonResponse({ ok: true, data: { hits: [] } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.searchPosts({
      query: 'silnik',
      limit: 5,
      lessonIds: ['l1'],
      spaceIds: ['s1', 's2'],
    })).resolves.toEqual({ ok: true, value: { hits: [] } });
  });

  it('returns the contract AppError from a non-2xx envelope', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'Login required' } }, 401);
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.me()).resolves.toEqual({
      ok: false,
      error: { code: 'unauthorized', message: 'Login required' },
    });
  });

  it('uploads an image asset through begin, storage PUT, and complete', async () => {
    const requests: Array<{ url: string; method: string; body: BodyInit | null | undefined }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body });
      if (url.endsWith('/api/image-assets/branding/upload')) {
        return jsonResponse({
          ok: true,
          data: {
            key: 'image-assets/tenant-1/logo/00000000-0000-4000-8000-000000000001.png',
            servePath: '/api/public/assets/logo/00000000-0000-4000-8000-000000000001.png',
            upload: {
              url: 'https://storage.example.test/signed-put',
              headers: { 'content-type': 'image/png' },
              expiresAt: '2026-08-16T12:15:00.000Z',
            },
          },
        });
      }
      if (url === 'https://storage.example.test/signed-put') {
        expect(new Headers(init?.headers).get('content-type')).toBe('image/png');
        return new Response(null, { status: 200 });
      }
      return jsonResponse({
        ok: true,
        data: { url: '/api/public/assets/logo/00000000-0000-4000-8000-000000000001.png' },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    const result = await client.uploadBrandingAsset({
      kind: 'logo',
      fileName: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 5,
      body: new Blob(['image'], { type: 'image/png' }),
    });

    expect(result).toEqual(ok({
      url: '/api/public/assets/logo/00000000-0000-4000-8000-000000000001.png',
    }));
    expect(requests.map(({ url, method }) => ({ url, method }))).toEqual([
      { url: 'https://api.example.test/api/image-assets/branding/upload', method: 'POST' },
      { url: 'https://storage.example.test/signed-put', method: 'PUT' },
      { url: 'https://api.example.test/api/image-assets/branding/complete', method: 'POST' },
    ]);
    expect(JSON.parse(String(requests[2]?.body))).toEqual({
      key: 'image-assets/tenant-1/logo/00000000-0000-4000-8000-000000000001.png',
    });
  });

  it('turns malformed envelopes into failures', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status: 'ok' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
  });

  it('turns invalid response data into failures', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ ok: true, data: { status: 'ok', version: '0.1.0', database: 'unknown' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
  });

  it('injects the W3C traceparent header when a trace is active', async () => {
    const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen = new Headers(init?.headers);
      return jsonResponse({
        ok: true,
        data: {
          status: 'ok',
          version: '0.1.0',
          sha: 'test-sha',
          database: 'up',
          environment: 'test',
          production: false,
          commit: null,
          databaseFingerprint: null,
          expectedMigrations: 82,
          appliedMigrations: 82,
          schemaCurrent: true,
          schemaFingerprint: 'c087b16a6bb6',
          schemaFingerprintMatch: true,
          ksefValidator: 'ok',
        },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl, traceparent: () => traceparent });

    await client.health();

    expect(seen?.get('traceparent')).toBe(traceparent);
  });

  it('omits the traceparent header cleanly when no trace is active', async () => {
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen = new Headers(init?.headers);
      return jsonResponse({
        ok: true,
        data: {
          status: 'ok',
          version: '0.1.0',
          sha: 'test-sha',
          database: 'up',
          environment: 'test',
          production: false,
          commit: null,
          databaseFingerprint: null,
          expectedMigrations: 82,
          appliedMigrations: 82,
          schemaCurrent: true,
          schemaFingerprint: 'c087b16a6bb6',
          schemaFingerprintMatch: true,
          ksefValidator: 'ok',
        },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl, traceparent: () => undefined });

    await client.health();

    expect(seen?.has('traceparent')).toBe(false);
  });
});

describe('unwrap', () => {
  it('throws ApiError carrying the AppError', () => {
    const appError: AppError = { code: 'conflict', message: 'Already exists' };
    const result: Result<string, AppError> = { ok: false, error: appError };

    expect(() => unwrap(result)).toThrow(ApiError);

    try {
      unwrap(result);
      throw new Error('Expected unwrap to throw');
    } catch (error) {
      if (error instanceof ApiError) {
        expect(error.appError).toBe(appError);
        return;
      }

      throw error;
    }
  });
});


it('requests a product-specific checkout offer without changing the listing query', async () => {
  const urls: string[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async (input) => {
      urls.push(String(input));
      return jsonResponse({ ok: true, data: { tenant: { slug: 'acme', name: 'Acme' }, contentVersion: 1, products: [] } });
    },
  });
  expect((await client.publicOffer()).ok).toBe(true);
  expect((await client.publicOffer(undefined, 'direct-product')).ok).toBe(true);
  expect(urls).toEqual([
    'https://api.example.test/api/public/offer',
    'https://api.example.test/api/public/offer?productRef=direct-product',
  ]);
});

it('encodes a post purge id and parses its receipt', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async (url, init) => {
      expect(url).toBe('https://api.example.test/api/posts/post%2F1/permanent');
      expect(init?.method).toBe('DELETE');
      return jsonResponse({ ok: true, data: { id: 'post/1' } });
    },
  });
  expect(await client.purgePost({ id: 'post/1' })).toEqual({ ok: true, value: { id: 'post/1' } });
});


describe('activity report client', () => {
  it('encodes report filters and uses the explicit API key transport', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      headers: () => ({ 'x-tenant': 'studio' }),
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        expect(url.pathname).toBe('/api/reports/member-activity');
        expect(url.searchParams.get('excludeEmailPatterns')).toBe('%@example.test,test_%,a+b%');
        expect(url.searchParams.get('cursor')).toBe('member&2');
        expect(new Headers(init?.headers).get('x-api-key')).toBe('secret');
        expect(new Headers(init?.headers).get('x-tenant')).toBe('studio');
        return jsonResponse({ ok: true, data: { members: [], nextCursor: null } });
      },
    });
    expect(await client.memberActivity({ from: '1998-08-01T00:00:00Z', to: '1998-09-01T00:00:00Z', pivot: '1998-08-15T00:00:00Z', excludeEmailPatterns: '%@example.test,test_%,a+b%', cursor: 'member&2' }, { apiKey: 'secret' })).toEqual(ok({ members: [], nextCursor: null }));
  });
  it('validates summary response counts', async () => {
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async () => jsonResponse({ ok: true, data: { days: [], totals: { membersTotal: -1, membersActive: 0 } } }) });
    expect((await client.activitySummary({ from: '1998-08-01T00:00:00Z', to: '1998-09-01T00:00:00Z' })).ok).toBe(false);
  });
});

describe('survey transport', () => {
  it('deletes through DELETE and encodes the survey identifier', async () => {
    const client = createApiClient({ baseUrl: 'https://example.test', fetchImpl: async (input, init) => {
      expect(input).toBe('https://example.test/api/surveys/survey%2Fone');
      expect(init?.method).toBe('DELETE');
      return jsonResponse({ ok: true, data: { deleted: true } });
    } });
    expect(await client.deleteSurvey({ id: 'survey/one' })).toEqual(ok({ deleted: true }));
  });

  it('sends public responses and parses only the returned ending', async () => {
    const response = { slug: 'feedback', token: 'form-token', score: 9, comment: 'Helpful', website: '' };
    const client = createApiClient({ baseUrl: 'https://example.test', fetchImpl: async (input, init) => {
      expect(input).toBe('https://example.test/api/public/surveys/feedback/submit');
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify(response));
      return jsonResponse({ ok: true, data: { ending: 'Thank you', endingHtml: '<p>Thank you</p>' } });
    } });
    expect(await client.submitSurvey(response)).toEqual(ok({ ending: 'Thank you', endingHtml: '<p>Thank you</p>' }));
  });

  it('puts results pagination in the query string', async () => {
    const client = createApiClient({ baseUrl: 'https://example.test', fetchImpl: async (input, init) => {
      expect(input).toBe('https://example.test/api/surveys/one/results?page=2&pageSize=10');
      expect(init?.method).toBe('GET');
      return jsonResponse({ ok: true, data: { results: { count: 0, nps: null, average: null, distribution: [], responses: [], page: 2, pageSize: 10, totalPages: 0 } } });
    } });
    expect((await client.getSurveyResults({ id: 'one', page: 2, pageSize: 10 })).ok).toBe(true);
  });
});

it.each(['pending', 'paid'] as const)('requests public checkout status %s with an encoded session and abort signal', async (status) => {
  const controller = new AbortController();
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(input).toBe('https://api.example.test/api/public/checkout/session-status?session_id=cs_test_one%26other%3Dvalue&statusVersion=2');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeNull();
    expect(init?.signal).toBe(controller.signal);
    return jsonResponse({ ok: true, data: { status } });
  };
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

  await expect(client.publicCheckoutSessionStatus('cs_test_one&other=value', controller.signal))
    .resolves.toEqual(ok({ status }));
});

it('reads the surface map of the host and rejects an answer with a domain id', async () => {
  const map = {
    surfaces: ['storefront', 'checkout'],
    origins: { member: 'https://example.net', storefront: 'https://shop.example.net', checkout: 'https://shop.example.net' },
  };
  const requests: string[] = [];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input, init) => {
    requests.push(`${init?.method ?? ''} ${String(input)}`);
    return jsonResponse({ ok: true, data: map });
  } });
  await expect(client.publicSurfaces()).resolves.toEqual(ok(map));
  expect(requests).toEqual(['GET https://api.example.test/api/public/surfaces']);

  const leaking = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async () => jsonResponse({ ok: true, data: { ...map, domainId: 'domain-1' } }),
  });
  expect((await leaking.publicSurfaces()).ok).toBe(false);
});

it('reads the storefront of the surface map and rejects any other storefront field', async () => {
  const map = {
    surfaces: ['member'],
    origins: { member: 'https://example.net', storefront: 'https://shop.example.net', checkout: 'https://shop.example.net' },
    storefront: { mode: 'external', externalOrigin: 'https://store.example.org' },
  };
  const clientAnswering = (data: unknown) =>
    createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async () => jsonResponse({ ok: true, data }) });

  await expect(clientAnswering(map).publicSurfaces()).resolves.toEqual(ok(map));
  expect((await clientAnswering({ ...map, storefront: { ...map.storefront, tenantId: 't-1' } }).publicSurfaces()).ok).toBe(false);
});

it('looks a parcel locker up by its encoded code alone', async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(input).toBe('https://api.example.test/api/public/parcel-lockers/WAW01M%3Fx%3D1');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeNull();
    return jsonResponse({ ok: true, data: { status: 'unavailable' } });
  };
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

  await expect(client.publicParcelLocker('WAW01M?x=1')).resolves.toEqual(ok({ status: 'unavailable' }));
});

it('marks a parcel locker lookup that never reached the server as a network-stage failure and a server refusal as server-stage', async () => {
  const offline = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  const unreachable = await offline.publicParcelLocker('WAW01M');
  expect(unreachable.ok ? null : apiFailureSource(unreachable.error)).toBe('network');
  const refusing = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async () => jsonResponse({ ok: false, error: { code: 'rate_limited', message: 'Slow down' } }, 429),
  });
  const refused = await refusing.publicParcelLocker('WAW01M');
  expect(refused.ok ? null : apiFailureSource(refused.error)).toBe('server');
});

it('asks for a failed parcel locker lookup once even when the query client retries by default', async () => {
  let requests = 0;
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async () => {
      requests += 1;
      throw new TypeError('Failed to fetch');
    },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } });
  const lookup = publicParcelLockerQuery(client, 'WAW01M');
  expect(lookup.meta).toEqual({ background: true });
  await expect(queryClient.fetchQuery(lookup)).rejects.toThrow();
  expect(requests).toBe(1);
});

it('rejects checkout status responses containing extra data', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    fetchImpl: async () => jsonResponse({ ok: true, data: { status: 'paid', orderId: 'order-1' } }),
  });

  await expect(client.publicCheckoutSessionStatus('cs_test_one')).resolves.toMatchObject({
    ok: false, error: { code: 'internal' },
  });
});

it.each([
  { variant: undefined, query: '' },
  { variant: [], query: '' },
  { variant: ['black.white', 'guide.guide/v2&other=value'], query: '?variant=black.white&variant=guide.guide%2Fv2%26other%3Dvalue' },
])('requests a public sales-link offer with variant query $query and an abort signal', async ({ variant, query }) => {
  const controller = new AbortController();
  const refusal = { ok: false, error: { code: 'not_found', message: 'Sales link was not found' } };
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(input).toBe(`https://api.example.test/api/public/sales-links/offer%2Fone${query}`);
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeNull();
    expect(init?.signal).toBe(controller.signal);
    return jsonResponse(refusal, 404);
  };
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
  await expect(client.getPublicSalesLink({ slug: 'offer/one', variant }, controller.signal)).resolves.toEqual(refusal);
});

it('starts direct sales-link checkout with an encoded slug and empty body', async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(input).toBe('https://api.example.test/api/public/sales-links/offer%2Fone/checkout');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
    return jsonResponse({ ok: true, data: { url: 'https://checkout.stripe.test/session' } });
  };
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
  await expect(client.directSalesLinkCheckout({ slug: 'offer/one' })).resolves.toEqual(ok({ url: 'https://checkout.stripe.test/session' }));
});

it.each(['test', 'live'])('preserves obsolete direct checkout mode %s for server rejection', async (mode) => {
  const refusal = { ok: false, error: { code: 'validation', message: 'Invalid checkout payload' } };
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(input).toBe('https://api.example.test/api/public/sales-links/offer%2Fone/checkout');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ mode }));
    return jsonResponse(refusal, 400);
  };
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });
  const input = { slug: 'offer/one', mode };
  await expect(client.directSalesLinkCheckout(input)).resolves.toEqual(refusal);
});


it('reads the order change feed with the cursor, limit and mode in the query', async () => {
  const urls: string[] = [];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input) => {
    urls.push(String(input));
    return jsonResponse({ ok: true, data: { changes: [], nextCursor: '42.7' } });
  } });
  expect(await client.orderChanges({ after: '42.7', limit: 50, mode: 'live' })).toEqual({ ok: true, value: { changes: [], nextCursor: '42.7' } });
  await client.orderChanges();
  expect(urls).toEqual([
    'https://api.example.test/api/orders/changes?after=42.7&limit=50&mode=live',
    'https://api.example.test/api/orders/changes',
  ]);
});

it('returns a feed reset as its own error with the fresh cursor, and refuses a reset without one', async () => {
  const cursor = '0123456789abcdef0123456789abcdef.12.4';
  const error = { code: 'feed_cursor_reset', message: 'Order change feed reset: resync from the order list, then start from the cursor in this answer' };
  const answers = [{ ...error, details: { cursor } }, error, { ...error, details: { cursor: '12.4' } }];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async () => jsonResponse({ ok: false, error: answers.shift() }, 409) });
  expect(await client.orderChanges({ after: `${'f'.repeat(32)}.1.1` })).toEqual({ ok: false, error: { ...error, details: { cursor } } });
  for (let index = 0; index < 2; index += 1) {
    expect(await client.orderChanges({ after: `${'f'.repeat(32)}.1.1` })).toEqual({ ok: false, error: { code: 'internal', message: 'Response from /api/orders/changes does not match the contract' } });
  }
});

it('sends source filters for order listing and export and parses tenant source options', async () => {
  const urls: string[] = [];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input) => {
    urls.push(String(input));
    return String(input).includes('/export')
      ? jsonResponse({ ok: true, data: { filename: 'orders.json', mimeType: 'application/json', content: '[]' } })
      : jsonResponse({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 20, sources: ['meta / ads'] } });
  } });
  expect(await client.listOrders({ source: 'meta / ads' })).toMatchObject({ ok: true, value: { sources: ['meta / ads'] } });
  await client.exportOrders({ source: 'none', format: 'json' });
  await client.listOrders({ source: 'none', sourceMatch: 'exact' });
  await client.exportOrders({ source: 'none', sourceMatch: 'exact', format: 'csv' });
  await client.listOrders({ fulfilmentStatus: 'to_pack' });
  await client.exportOrders({ fulfilmentStatus: 'to_pack', format: 'csv' });
  expect(urls).toEqual([
    'https://api.example.test/api/orders?source=meta+%2F+ads',
    'https://api.example.test/api/orders/export?format=json&source=none',
    'https://api.example.test/api/orders?source=none&sourceMatch=exact',
    'https://api.example.test/api/orders/export?format=csv&source=none&sourceMatch=exact',
    'https://api.example.test/api/orders?fulfilmentStatus=to_pack',
    'https://api.example.test/api/orders/export?format=csv&fulfilmentStatus=to_pack',
  ]);
});

it('sends the invoice, billing and sort parameters to the order list and the export alike', async () => {
  const urls: string[] = [];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input) => {
    urls.push(String(input));
    return String(input).includes('/export')
      ? jsonResponse({ ok: true, data: { filename: 'orders.csv', mimeType: 'text/csv', content: '' } })
      : jsonResponse({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 20, sources: [] } });
  } });
  const filters = { invoice: 'without', billing: 'company', invoiceRequested: 'unknown', sortBy: 'amountCents', sortDirection: 'asc' } as const;
  await client.listOrders(filters);
  await client.exportOrders({ ...filters, format: 'csv' });
  expect(urls).toEqual([
    'https://api.example.test/api/orders?invoice=without&billing=company&invoiceRequested=unknown&sortBy=amountCents&sortDirection=asc',
    'https://api.example.test/api/orders/export?format=csv&invoice=without&billing=company&invoiceRequested=unknown&sortBy=amountCents&sortDirection=asc',
  ]);
});

it('reads, saves and resets a saved list layout on the panel route', async () => {
  const layout = { version: 1 as const, columns: [{ field: 'createdAt', visible: true }], sort: null, filters: {} };
  const calls: Array<{ url: string; method: string | undefined; expectedUserId: string | null; body: unknown }> = [];
  const answers = [{ layout: null }, { layout }, { reset: true }];
  const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input, init) => {
    calls.push({ url: String(input), method: init?.method, expectedUserId: new Headers(init?.headers).get('X-Expected-User-Id'), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    return jsonResponse({ ok: true, data: answers.shift() });
  } });
  expect(await client.getListLayout({ listId: 'orders', expectedUserId: 'user-1' })).toEqual({ ok: true, value: { layout: null } });
  expect(await client.saveListLayout({ listId: 'orders', expectedUserId: 'user-1', layout })).toEqual({ ok: true, value: { layout } });
  expect(await client.resetListLayout({ listId: 'orders', expectedUserId: 'user-1' })).toEqual({ ok: true, value: { reset: true } });
  expect(calls).toEqual([
    { url: 'https://api.example.test/api/panel/list-layouts/orders', method: 'GET', expectedUserId: 'user-1', body: null },
    { url: 'https://api.example.test/api/panel/list-layouts/orders', method: 'PUT', expectedUserId: 'user-1', body: { layout } },
    { url: 'https://api.example.test/api/panel/list-layouts/orders', method: 'DELETE', expectedUserId: 'user-1', body: null },
  ]);
});

describe('sign-in client transport', () => {
  it('sends each operation under the registry path and parses the correct response', async () => {
    const draft = { name: 'Application', redirectUris: ['https://callback.example.test/return'] };
    const client = {
      ...draft, id: `sc_${'p'.repeat(22)}`, redirectHost: 'callback.example.test', state: 'pending_activation', credentialVersion: 1,
      createdAt: '2026-11-27T12:00:00.000Z', updatedAt: '2026-11-27T12:00:00.000Z',
      secretRotatedAt: null, secretExpiresAt: '2027-02-25T12:00:00.000Z', retiredAt: null, hostVerifiedAt: null, activatedAt: null,
    };
    const retired = { ...client, state: 'retired', retiredAt: client.updatedAt, credentialVersion: 3, name: null, redirectUris: [], secretExpiresAt: null };
    const rotated = { ...client, credentialVersion: 2, secretRotatedAt: client.updatedAt };
    const first = { client, secret: `tc_sc_${'a'.repeat(43)}` };
    const replacement = { client: rotated, secret: `tc_sc_${'b'.repeat(43)}` };
    const page = { clients: [client], nextCursor: null };
    const lifecycle = [
      { path: '/api/sign-in-clients', method: 'POST', input: draft, output: first, status: 201 },
      { path: `/api/sign-in-clients?cursor=${client.id}&limit=25`, method: 'GET', input: undefined, output: page, status: 200 },
      { path: '/api/sign-in-clients/client%2F1/rotate-secret', method: 'POST', input: { expectedCredentialVersion: 1 }, output: replacement, status: 200 },
      { path: '/api/sign-in-clients/client%2F1/disable', method: 'POST', input: undefined, output: { client: retired }, status: 200 },
    ];
    const api = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl: async (input, init) => {
      const step = lifecycle.shift();
      if (step === undefined) throw new Error('Unexpected sign-in client request');
      expect(input).toBe(`https://api.example.test${step.path}`);
      expect(init?.method).toBe(step.method);
      expect(init?.body).toBe(step.input === undefined ? null : JSON.stringify(step.input));
      return jsonResponse({ ok: true, data: step.output }, step.status);
    } });
    expect(await api.createSignInClient(draft)).toEqual(ok(first));
    expect(await api.listSignInClients({ cursor: client.id, limit: 25 })).toEqual(ok(page));
    expect(await api.rotateSignInClientSecret({ id: 'client/1', expectedCredentialVersion: 1 })).toEqual(ok(replacement));
    expect(await api.disableSignInClient({ id: 'client/1' })).toEqual(ok({ client: retired }));
    expect(lifecycle).toEqual([]);
  });
});
