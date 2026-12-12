import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHostControlDns } from './host-control-dns.js';

const dns = vi.hoisted(() => ({ resolveTxt: vi.fn(), cancel: vi.fn(), construct: vi.fn() }));
vi.mock('node:dns/promises', () => ({
  Resolver: class {
    resolveTxt = dns.resolveTxt;
    cancel = dns.cancel;
    constructor(options: unknown) { dns.construct(options); }
  },
}));

const name = '_together-sign-in.client.example.test';

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('host control DNS', () => {
  it('joins TXT chunks without altering the value and enforces the UTF-8 byte limit', async () => {
    dns.resolveTxt.mockResolvedValue([['tc-host-', 'proof=example'], ['é'.repeat(127), 'a'], ['é'.repeat(128)]]);
    expect(await createHostControlDns().resolveTxt(name)).toEqual(['tc-host-proof=example', `${'é'.repeat(127)}a`]);
    expect(dns.construct).toHaveBeenCalledWith({ timeout: 5000, tries: 1 });
    expect(dns.resolveTxt).toHaveBeenCalledWith(name);
  });

  it('refuses oversized responses and never queries names that exceed the DNS limit', async () => {
    dns.resolveTxt.mockResolvedValue(Array.from({ length: 21 }, () => ['proof']));
    const resolver = createHostControlDns();
    expect(await resolver.resolveTxt(name)).toEqual([]);
    expect(await resolver.resolveTxt('a'.repeat(254))).toEqual([]);
    expect(dns.resolveTxt).toHaveBeenCalledTimes(1);
  });

  it('cancels the isolated lookup at five seconds and hides resolver errors', async () => {
    vi.useFakeTimers();
    const query = new Promise((_, reject) => dns.cancel.mockImplementation(() => reject(new Error('resolver detail'))));
    dns.resolveTxt.mockReturnValue(query);
    const response = createHostControlDns().resolveTxt(name);
    await vi.advanceTimersByTimeAsync(4999);
    expect(dns.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(dns.cancel).toHaveBeenCalledOnce();
    expect(await response).toEqual([]);
  });
});
