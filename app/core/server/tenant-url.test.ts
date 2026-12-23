import { describe, expect, it } from 'vitest';

import { normalizeCustomDomain, normalizeDnsCustomDomain } from '#core/domain/custom-domain.js';
import { canonicalTenantDomain } from '#core/domain/surface-domain.js';

import { createInMemoryTenantDomainRepository, tenantDomainFixture } from './testing/tenant-domain-fakes.js';
import { resolveTenantOrigin } from './tenant-url.js';

const tenant = { id: 'tenant-1', slug: 'acme' };
const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
const domain = (id: string, host: string, verifiedAt: string | null, verified = true) =>
  tenantDomainFixture({ id, tenantId: tenant.id, domain: host, verified, verifiedAt });

const older = domain('older', 'courses.example.org', '2026-09-01T00:00:00.000Z');
const newer = domain('newer', 'academy.example.org', '2026-09-02T00:00:00.000Z');

describe('resolveTenantOrigin', () => {
  it.each([
    { name: 'no domains', domains: [], origin: 'https://acme.example.org' },
    { name: 'one active domain', domains: [older], origin: 'https://courses.example.org' },
    { name: 'several active domains in reverse verification order', domains: [newer, older], origin: 'https://courses.example.org' },
    { name: 'pending domains', domains: [domain('pending', 'pending.example.org', null, false)], origin: 'https://acme.example.org' },
    { name: 'pending before active', domains: [domain('pending', 'pending.example.org', null, false), newer], origin: 'https://academy.example.org' },
    { name: 'equal timestamps', domains: [older, { ...newer, verifiedAt: older.verifiedAt }], origin: 'https://academy.example.org' },
    { name: 'legacy verified row without timestamp', domains: [newer, { ...older, verifiedAt: null }], origin: 'https://courses.example.org' },
    { name: 'verified subdomain row', domains: [{ ...older, kind: 'subdomain' as const }], origin: 'https://acme.example.org' },
    { name: 'another tenant domain', domains: [{ ...older, tenantId: 'tenant-2' }], origin: 'https://acme.example.org' },
  ])('$name', async ({ domains, origin }) => {
    expect(await resolveTenantOrigin(tenant, { ...routing, tenantDomains: createInMemoryTenantDomainRepository(domains) })).toBe(origin);
  });

  it('preserves the previous canonical choice for every pair of accepted hostname fixtures', () => {
    const hosts = [
      'a10.example.net', 'a2.example.net', 'a-1.example.net', 'a.1.example.net',
      'a.example.net', 'a.example.net.a.example.net', 'xn--bcher-kva.example.net',
      ...Array.from('0123456789abcdefghijklmnopqrstuvwxyz', (character) => `${character}.example.net`),
    ];
    for (const host of hosts) {
      expect(normalizeCustomDomain(host, routing.baseDomain)).toEqual({ ok: true, value: host });
      expect(normalizeDnsCustomDomain(host, routing.baseDomain)).toEqual({ ok: true, value: host });
    }
    const domains = hosts.map((host, index) => domain(`accepted-${String(index)}`, host, '2026-09-01T00:00:00.000Z'));
    for (const left of domains) {
      for (const right of domains) {
        const pair = [left, right];
        const previous = pair.toSorted((first, second) => first.domain.localeCompare(second.domain))[0];
        expect(canonicalTenantDomain(pair)).toEqual(previous);
      }
    }
  });

  it.each([
    ['a.case.example.net', 'A.case.example.net', 'A.case.example.net'],
    ['\u00e9.unicode.example.net', 'z.unicode.example.net', 'z.unicode.example.net'],
    ['\u{10000}.codepoints.example.net', '\ue000.codepoints.example.net', '\ue000.codepoints.example.net'],
  ])('orders legacy domain bytes independently of input order: %s, %s', (left, right, expected) => {
    const domains = [domain('left', left, older.verifiedAt), domain('right', right, older.verifiedAt)];
    expect(canonicalTenantDomain(domains)?.domain).toBe(expected);
    expect(canonicalTenantDomain(domains.toReversed())?.domain).toBe(expected);
  });

  it('compares timestamp instants rather than offset spellings', () => {
    const domains = [
      domain('later', 'a.offset.example.net', '2026-09-01T00:30:00.000Z'),
      domain('earlier', 'z.offset.example.net', '2026-09-01T02:00:00.000+02:00'),
    ];
    expect(canonicalTenantDomain(domains)?.id).toBe('earlier');
  });

  it('uses the configured origin in single-tenant mode without an active custom domain', async () => {
    expect(await resolveTenantOrigin(tenant, {
      ...routing, singleTenantMode: true, tenantDomains: createInMemoryTenantDomainRepository(),
    })).toBe(routing.appBaseUrl);
  });
});
