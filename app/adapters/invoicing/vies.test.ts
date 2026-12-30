import { describe, expect, it } from 'vitest';

import { createFakeVies, createVies } from './vies.js';

const clock = () => new Date('2026-12-21T10:00:00.000Z');
const query = { prefix: 'DE', number: '123456789', requesterNip: '5555555555' };

const answering = (status: number, body: unknown, requests: RequestInit[] = []): typeof fetch => async (_url, init) => {
  if (init !== undefined) requests.push(init);
  return new Response(JSON.stringify(body), { status });
};

describe('VIES consultation', () => {
  it('records the consultation number and the registered name of a valid VAT id', async () => {
    const requests: RequestInit[] = [];
    const vies = createVies(answering(200, { valid: true, requestDate: '2026-12-21T10:00:00Z', requestIdentifier: 'WAPIAAAAZ1x2y3', name: ' Example GmbH ' }, requests), clock);

    expect(await vies.checkVatNumber(query)).toStrictEqual({
      status: 'valid', countryCode: 'DE', vatNumber: '123456789', name: 'Example GmbH', requestIdentifier: 'WAPIAAAAZ1x2y3', requestDate: '2026-12-21T10:00:00Z', checkedAt: '2026-12-21T10:00:00.000Z',
    });
    expect(requests[0]?.body).toBe('{"countryCode":"DE","vatNumber":"123456789","requesterMemberStateCode":"PL","requesterNumber":"5555555555"}');
  });

  it('leaves the requester out when the seller NIP is not known', async () => {
    const requests: RequestInit[] = [];
    await createVies(answering(200, { valid: true }, requests), clock).checkVatNumber({ ...query, requesterNip: null });

    expect(requests[0]?.body).toBe('{"countryCode":"DE","vatNumber":"123456789"}');
  });

  it('keeps no name when the member state withholds it', async () => {
    expect((await createVies(answering(200, { valid: true, name: '---' }), clock).checkVatNumber(query)).name).toBeNull();
  });

  it('tells a rejected requester apart from an invalid VAT id', async () => {
    const answer = await createVies(answering(400, { actionSucceed: false, errorWrappers: [{ error: 'INVALID_REQUESTER_INFO' }] }), clock).checkVatNumber(query);
    expect(answer).toMatchObject({ status: 'requester_error', name: null, requestIdentifier: null });
  });

  it('reports an unregistered VAT id as invalid', async () => {
    expect((await createVies(answering(200, { valid: false }), clock).checkVatNumber(query)).status).toBe('invalid');
  });

  it.each([
    ['a member state outage', answering(200, { actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] })],
    ['a service outage', answering(400, { actionSucceed: false, errorWrappers: [{ error: 'SERVICE_UNAVAILABLE' }] })],
    ['a busy member state', answering(200, { actionSucceed: false, errorWrappers: [{ error: 'MS_MAX_CONCURRENT_REQ' }] })],
    ['a gateway error', answering(502, {})],
    ['an unreadable answer', answering(200, { unexpected: true })],
    ['no connection', async () => { throw new TypeError('fetch failed'); }],
  ] as const)('reports VIES as unavailable after %s', async (_name, fetchImpl) => {
    expect(await createVies(fetchImpl, clock).checkVatNumber(query)).toStrictEqual({
      status: 'unavailable', countryCode: 'DE', vatNumber: '123456789', name: null, requestIdentifier: null, requestDate: null, checkedAt: '2026-12-21T10:00:00.000Z',
    });
  });

  it('rejects malformed input without calling VIES', async () => {
    const requests: RequestInit[] = [];
    const vies = createVies(answering(200, { valid: true }, requests), clock);

    expect((await vies.checkVatNumber({ ...query, number: '12 34' })).status).toBe('invalid');
    expect((await createVies(answering(200, { actionSucceed: false, errorWrappers: [{ error: 'INVALID_INPUT' }] }), clock).checkVatNumber(query)).status).toBe('invalid');
    expect(requests).toHaveLength(0);
  });

  it('serves fixed answers from the fake, including an outage', async () => {
    const valid = new Map([['DE123456789', 'Example GmbH']]);

    expect(await createFakeVies({ valid }, clock).checkVatNumber(query)).toMatchObject({ name: 'Example GmbH', requestIdentifier: 'FAKEDE123456789' });
    expect((await createFakeVies({ valid }, clock).checkVatNumber({ ...query, number: '999999999' })).status).toBe('invalid');
    expect((await createFakeVies({ valid, down: true }, clock).checkVatNumber(query)).status).toBe('unavailable');
  });
});
