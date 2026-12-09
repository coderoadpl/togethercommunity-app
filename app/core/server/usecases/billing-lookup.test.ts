import { describe, expect, it, vi } from 'vitest';

import { err, integrationUnavailable, ok, rateLimited } from '#core/domain/index.js';

import type { PublicRateLimitRepository, VatRegister } from '../ports.js';
import { lookupCheckoutBilling } from './billing-lookup.js';

const harness = (result: Awaited<ReturnType<VatRegister['lookup']>>, now = '2026-03-28T23:15:00.000Z') => {
  const lookup = vi.fn<VatRegister['lookup']>(async () => result);
  const claim = vi.fn<PublicRateLimitRepository['claim']>(async () => true);
  return { lookup, claim, deps: { register: { lookup }, buckets: { claim, purgeExpired: async () => 0 }, clock: { nowIso: () => now } } };
};

const nip = '0000000000';
const publicInput = { nip, clientAddress: '192.0.2.1' };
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
      [{ ...windows, scope: 'vat-register:public:daily', key: 'platform:2026-03-29', limit: 60 }],
      [{ ...windows, scope: 'vat-register:daily', key: 'platform:2026-03-29', limit: 80 }],
    ]);
    expect(h.claim.mock.invocationCallOrder[2]).toBeLessThan(h.lookup.mock.invocationCallOrder[0] ?? 0);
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
      expect(h.claim).toHaveBeenCalledTimes(3);
    },
  );

  it('does not call the register when the shared budget is exhausted and resets at Warsaw midnight', async () => {
    const h = harness(ok(subject), '2026-10-25T22:58:00.000Z');
    h.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await lookupCheckoutBilling(publicInput, h.deps)).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 120 } } });
    expect(h.claim.mock.calls[2]?.[0]).toMatchObject({ key: 'platform:2026-10-25', windowStartedAt: '2026-10-24T22:00:00.000Z', expiresAt: '2026-10-25T23:00:00.000Z' });
    expect(h.lookup).not.toHaveBeenCalled();
    expect((await lookupCheckoutBilling(publicInput, { ...h.deps, clock: { nowIso: () => '2026-10-25T23:00:00.000Z' } })).ok).toBe(true);
    expect(h.claim.mock.calls[5]?.[0]).toMatchObject({ key: 'platform:2026-10-26', windowStartedAt: '2026-10-25T23:00:00.000Z' });
    expect(h.lookup).toHaveBeenCalledExactlyOnceWith(nip, '2026-10-26');
  });
});
