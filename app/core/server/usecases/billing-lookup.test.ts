import { describe, expect, it, vi } from 'vitest';

import { appError, err, integrationUnavailable, ok, rateLimited } from '#core/domain/index.js';

import type { PublicRateLimitRepository, VatRegister } from '../ports.js';
import { claimCheckoutBillingMinute, lookupCheckoutBilling } from './billing-lookup.js';

const harness = (result: Awaited<ReturnType<VatRegister['lookup']>>, now = '2026-03-28T23:15:00.000Z') => {
  const lookup = vi.fn<VatRegister['lookup']>(async () => result);
  const claim = vi.fn<PublicRateLimitRepository['claim']>(async () => true);
  return { lookup, claim, deps: { register: { lookup }, buckets: { claim, purgeExpired: async () => 0 }, clock: { nowIso: () => now } } };
};

const nip = '0000000000';
const publicInput = { nip, tenantId: 't-1', clientAddress: '192.0.2.1' };
const subject = { name: '  Example   Company  ', workingAddress: ' Main Street  7, 00-001   Annex,  00-916   Warsaw ', residenceAddress: 'Unused Street 1' };

describe('billing lookup', () => {
  it('normalizes formatted NIP, prefers the working address and splits on the last postal marker', async () => {
    const h = harness(ok(subject));
    expect(await lookupCheckoutBilling({ ...publicInput, nip: ' 000-000 00-00 ' }, h.deps)).toEqual({ ok: true, value: {
      companyName: 'Example Company', address: 'Main Street 7, 00-001 Annex', postalCode: '00-916', city: 'Warsaw', country: 'PL',
    } });
    expect(h.lookup).toHaveBeenCalledExactlyOnceWith(nip, '2026-03-29');
    const windows = { windowStartedAt: '2026-03-28T23:00:00.000Z', expiresAt: '2026-03-29T22:00:00.000Z' };
    expect(h.claim.mock.calls).toEqual([
      [{ ...windows, scope: 'billing-lookup:ip:daily', key: '192.0.2.1:2026-03-29', limit: 10 }],
      [{ ...windows, scope: 'vat-register:tenant:daily', key: 't-1:2026-03-29', limit: 30 }],
      [{ ...windows, scope: 'vat-register:public:daily', key: 'platform:2026-03-29', limit: 60 }],
      [{ ...windows, scope: 'vat-register:daily', key: 'platform:2026-03-29', limit: 80 }],
    ]);
    expect(h.claim.mock.invocationCallOrder[3]).toBeLessThan(h.lookup.mock.invocationCallOrder[0] ?? 0);
  });

  it.each([
    [null, 'Registry street 1'],
    ['   ', 'Registry street 1'],
    ['No postal marker', 'No postal marker'],
  ])('keeps unsplittable addresses whole and falls back from an absent working address', async (workingAddress, address) => {
    const h = harness(ok({ ...subject, residenceAddress: ' Registry street 1 ', workingAddress }));
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: true, value: { address, postalCode: '', city: '', country: 'PL' } });
  });

  it('supports a subject without an address', async () => {
    const h = harness(ok({ name: 'Example Company' }));
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: true, value: { address: '', postalCode: '', city: '' } });
  });

  it.each(['0000000001', '0000000300', '000000000', '000/0000000'])('rejects an invalid NIP without claiming quota or calling the register', async (invalidNip) => {
    const h = harness(ok(subject));
    expect(await lookupCheckoutBilling({ ...publicInput, nip: invalidNip }, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
  });

  it.each([['not_found', ok(null)], ['integration_unavailable', err(integrationUnavailable())], ['rate_limited', err(rateLimited())]] as const)(
    'preserves the %s result from an outbound lookup', async (code, result) => {
      const h = harness(result);
      expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: false, error: { code } });
      expect(h.claim).toHaveBeenCalledTimes(4);
    },
  );

  it('asks a register-limited caller to retry at the next Warsaw midnight unless the register named a delay', async () => {
    const h = harness(err(rateLimited()));
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toEqual({
      ok: false, error: { code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 81_900 } },
    });
    const late = harness(err(rateLimited()), '2026-03-29T21:59:59.500Z');
    expect(await lookupCheckoutBilling(publicInput, late.deps)).toMatchObject({ ok: false, error: { details: { retryAfterSeconds: 1 } } });
    const named = harness(err(appError('rate_limited', 'Too many requests', { retryAfterSeconds: 30 })));
    expect(await lookupCheckoutBilling(publicInput, named.deps)).toMatchObject({ ok: false, error: { details: { retryAfterSeconds: 30 } } });
  });

  it.each([
    ['a primitive', 30],
    ['a null', null],
    ['a negative delay', { retryAfterSeconds: -5 }],
    ['a zero delay', { retryAfterSeconds: 0 }],
    ['a fractional delay', { retryAfterSeconds: 1.5 }],
    ['a non-finite delay', { retryAfterSeconds: Number.POSITIVE_INFINITY }],
    ['a delay above one day', { retryAfterSeconds: 86_401 }],
    ['a textual delay', { retryAfterSeconds: '30' }],
  ])('falls back to the next Warsaw midnight when the register limit carries %s', async (_shape, details) => {
    const h = harness(err(appError('rate_limited', 'Too many requests', details)));
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 81_900 } } });
  });

  it('does not call the register when Warsaw midnight passes while a claim is pending', async () => {
    const h = harness(ok(subject));
    let instant = '2026-10-25T22:59:59.900Z';
    const deps = { ...h.deps, clock: { nowIso: () => instant } };
    h.claim.mockImplementation(async ({ scope }) => {
      if (scope === 'vat-register:daily') instant = '2026-10-25T23:00:00.100Z';
      return true;
    });
    expect(await lookupCheckoutBilling(publicInput, deps)).toEqual({
      ok: false, error: { code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 1 } },
    });
    expect(h.claim.mock.calls.map(([claim]) => claim.key)).toEqual([
      '192.0.2.1:2026-10-25', 't-1:2026-10-25', 'platform:2026-10-25', 'platform:2026-10-25',
    ]);
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it('does not call the register when the shared budget is exhausted and resets at Warsaw midnight', async () => {
    const h = harness(ok(subject), '2026-10-25T22:58:00.000Z');
    h.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 120 } } });
    expect(h.claim.mock.calls[3]?.[0]).toMatchObject({ key: 'platform:2026-10-25', windowStartedAt: '2026-10-24T22:00:00.000Z', expiresAt: '2026-10-25T23:00:00.000Z' });
    expect(h.lookup).not.toHaveBeenCalled();
    expect((await lookupCheckoutBilling(publicInput, { ...h.deps, clock: { nowIso: () => '2026-10-25T23:00:00.000Z' } })).ok).toBe(true);
    expect(h.claim.mock.calls[7]?.[0]).toMatchObject({ key: 'platform:2026-10-26', windowStartedAt: '2026-10-25T23:00:00.000Z' });
    expect(h.lookup).toHaveBeenCalledExactlyOnceWith(nip, '2026-10-26');
  });

  it('keys the per-minute address claim by its fixed minute', async () => {
    const h = harness(ok(subject), '2026-03-28T23:15:42.123Z');
    expect(await claimCheckoutBillingMinute('192.0.2.1', h.deps)).toEqual({ ok: true, value: undefined });
    expect(h.claim).toHaveBeenCalledExactlyOnceWith({
      scope: 'billing-lookup:ip', key: '192.0.2.1:2026-03-28T23:15:00.000Z', limit: 5,
      windowStartedAt: '2026-03-28T23:15:00.000Z', expiresAt: '2026-03-28T23:16:00.000Z',
    });
  });
});
