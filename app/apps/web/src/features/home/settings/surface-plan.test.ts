import { describe, expect, it } from 'vitest';

import type { FurgonetkaSettingsView } from '#core/domain/furgonetka.js';
import type { TenantRouting } from '#core/domain/index.js';

import {
  draftOf,
  needsFurgonetka,
  originOf,
  resolvedOrigins,
  roleOptions,
  savePlan,
  servedSurfaces,
  studioDestination,
  surfaceCatalog,
  surfaceConsequences,
  type SurfaceDraft,
} from './surface-plan.js';

const domainEntry = (domain: string, status: TenantRouting['customDomains'][number]['status'] = 'active') => ({
  domain,
  verified: status === 'active',
  status,
  records: [],
  lastCheckedAt: null,
  lastError: null,
  storageCorsStatus: 'ok' as const,
});

const catalog = surfaceCatalog({
  tenantHost: 'acme.together.test',
  storageCorsOrigins: ['https://acme.together.test', 'https://learn.example.com', 'https://shop.example.net'],
  customDomains: [domainEntry('learn.example.com'), domainEntry('shop.example.net'), domainEntry('new.example.org', 'pending-dns')],
});

const recoveringCatalog = { ...catalog, unreachableStudio: 'learn.example.com' };

const inherit: SurfaceDraft = { main: null, studio: null, member: null, storefront: null, checkout: null };

const furgonetka = (overrides: Partial<FurgonetkaSettingsView['slots']['production']> = {}): FurgonetkaSettingsView => ({
  source: 'workspace',
  redirectUri: 'https://acme.together.test/api/integrations/furgonetka/oauth/callback',
  slots: {
    sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
    production: { status: 'connected', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null, ...overrides },
  },
});

describe('surface catalog', () => {
  it('takes the platform and custom-domain origins from the routing view, keeping a local scheme and port', () => {
    const local = surfaceCatalog({
      tenantHost: 'acme.localhost:48730',
      storageCorsOrigins: ['http://acme.localhost:48730'],
      customDomains: [domainEntry('learn.example.com')],
    });
    expect(local.platformOrigin).toBe('http://acme.localhost:48730');
    expect(originOf(local, 'learn.example.com')).toBe('https://learn.example.com');
    expect(originOf(catalog, 'shop.example.net')).toBe('https://shop.example.net');
  });

  it('reads the saved draft from the assignments view', () => {
    expect(draftOf({
      assignments: [{ role: 'main', domain: 'learn.example.com' }, { role: 'checkout', domain: 'shop.example.net' }],
      origins: [],
    })).toEqual({ ...inherit, main: 'learn.example.com', checkout: 'shop.example.net' });
  });
});

describe('resolved origins', () => {
  it('resolves an override first, then the main domain, then the platform address', () => {
    expect(resolvedOrigins(inherit, catalog)).toEqual({
      studio: 'https://acme.together.test',
      member: 'https://acme.together.test',
      storefront: 'https://acme.together.test',
      checkout: 'https://acme.together.test',
    });
    expect(resolvedOrigins({ ...inherit, main: 'learn.example.com', storefront: 'shop.example.net' }, catalog)).toEqual({
      studio: 'https://learn.example.com',
      member: 'https://learn.example.com',
      storefront: 'https://shop.example.net',
      checkout: 'https://learn.example.com',
    });
  });

  it('ignores a domain that is not verified', () => {
    expect(resolvedOrigins({ ...inherit, studio: 'new.example.org' }, catalog).studio).toBe('https://acme.together.test');
  });
});

describe('role options', () => {
  it('lists every domain with its status and marks one that serves the other host class', () => {
    const draft = { ...inherit, storefront: 'shop.example.net' };
    expect(roleOptions('studio', draft, catalog)).toEqual([
      { domain: 'learn.example.com', status: 'active', verified: true, conflict: null },
      { domain: 'shop.example.net', status: 'active', verified: true, conflict: 'storefront' },
      { domain: 'new.example.org', status: 'pending-dns', verified: false, conflict: null },
    ]);
    expect(roleOptions('checkout', draft, catalog).map((option) => option.conflict)).toEqual([null, null, null]);
    expect(roleOptions('main', { ...inherit, studio: 'learn.example.com' }, catalog).map((option) => option.conflict))
      .toEqual([null, null, null]);
  });
});

describe('save plan', () => {
  const ready = (steps: unknown[]) => ({ kind: 'ready', steps });

  it('clears before it sets', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com' },
      { ...inherit, main: 'learn.example.com', storefront: 'shop.example.net' },
      catalog,
      'acme.together.test',
    )).toEqual(ready([
      { role: 'studio', domain: null },
      { role: 'main', domain: 'learn.example.com' },
      { role: 'storefront', domain: 'shop.example.net' },
    ]));
  });

  it('frees a domain held by the other host class before reusing it', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com', storefront: 'shop.example.net' },
      { ...inherit, studio: 'shop.example.net', storefront: 'learn.example.com' },
      catalog,
      'acme.together.test',
    )).toEqual(ready([
      { role: 'studio', domain: null },
      { role: 'storefront', domain: 'learn.example.com' },
      { role: 'studio', domain: 'shop.example.net' },
    ]));
  });

  it('is empty when nothing changed', () => {
    expect(savePlan(inherit, inherit, catalog, 'acme.together.test')).toEqual(ready([]));
  });

  it('orders a swap so the current address keeps an account part until the last step', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com', checkout: 'shop.example.net' },
      { ...inherit, studio: 'shop.example.net', checkout: 'learn.example.com' },
      catalog,
      'learn.example.com',
    )).toEqual(ready([
      { role: 'checkout', domain: null },
      { role: 'studio', domain: 'shop.example.net' },
      { role: 'checkout', domain: 'learn.example.com' },
    ]));
  });

  it.each([
    { name: 'moves Studio away and gives two public parts to this address', draft: { studio: 'shop.example.net', storefront: 'learn.example.com', checkout: 'learn.example.com' } },
    { name: 'gives two public parts to the address Studio inherits', draft: { storefront: 'learn.example.com', checkout: 'learn.example.com' } },
  ])('refuses a change that $name, and names an address that can save it', ({ draft }) => {
    expect(savePlan(inherit, { ...inherit, ...draft }, catalog, 'learn.example.com'))
      .toEqual({ kind: 'strands-host', alternative: 'https://acme.together.test' });
    expect(savePlan(inherit, { ...inherit, ...draft }, catalog, 'acme.together.test').kind).toBe('ready');
  });

  it('names no other address when none serves Studio today', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com', member: 'learn.example.com' },
      { ...inherit, studio: 'shop.example.net', member: 'shop.example.net', storefront: 'learn.example.com', checkout: 'learn.example.com' },
      catalog,
      'learn.example.com',
    )).toEqual({ kind: 'strands-host', alternative: null });
  });

  it('does not guard an address the workspace does not know', () => {
    expect(savePlan(inherit, { ...inherit, storefront: 'learn.example.com', checkout: 'learn.example.com' }, catalog, 'localhost'))
      .toEqual(ready([
        { role: 'storefront', domain: 'learn.example.com' },
        { role: 'checkout', domain: 'learn.example.com' },
      ]));
  });
});

describe('served surfaces', () => {
  const draft = { ...inherit, main: 'learn.example.com', storefront: 'shop.example.net', checkout: 'shop.example.net' };

  it('serves every surface without an override on the platform and main hosts', () => {
    expect(servedSurfaces(draft, catalog, 'acme.together.test')).toEqual(['studio', 'member']);
    expect(servedSurfaces(draft, catalog, 'learn.example.com')).toEqual(['studio', 'member']);
  });

  it('serves only its overrides on an override host and nothing on an unknown host', () => {
    expect(servedSurfaces(draft, catalog, 'shop.example.net')).toEqual(['storefront', 'checkout']);
    expect(servedSurfaces(draft, catalog, 'elsewhere.example')).toEqual([]);
  });

  it('treats a verified domain without an assignment as an alias of the main host', () => {
    expect(servedSurfaces({ ...inherit, studio: 'learn.example.com' }, catalog, 'shop.example.net'))
      .toEqual(['member', 'storefront', 'checkout']);
  });
});

describe('Studio recovery', () => {
  const saved = { ...inherit, studio: 'learn.example.com' };

  it('reads the unreachable Studio host from its published origin', () => {
    const routing = { tenantHost: 'acme.together.test', storageCorsOrigins: [], customDomains: [domainEntry('learn.example.com')] };
    expect(surfaceCatalog(routing, 'https://learn.example.com').unreachableStudio).toBe('learn.example.com');
    expect(surfaceCatalog(routing).unreachableStudio).toBeNull();
  });

  it('keeps Studio on the platform host while the unreachable domain stays assigned', () => {
    expect(servedSurfaces(saved, catalog, 'acme.together.test')).not.toContain('studio');
    expect(servedSurfaces(saved, recoveringCatalog, 'acme.together.test')).toEqual(['studio', 'member', 'storefront', 'checkout']);
    expect(servedSurfaces(saved, recoveringCatalog, 'shop.example.net')).not.toContain('studio');
    expect(studioDestination(saved, recoveringCatalog, 'acme.together.test')).toBeNull();
  });

  it('names the new Studio address once another domain is chosen', () => {
    expect(studioDestination({ ...inherit, studio: 'shop.example.net' }, recoveringCatalog, 'acme.together.test'))
      .toBe('https://shop.example.net');
  });
});

describe('studio destination', () => {
  it('names the Studio origin when a state leaves the current host without Studio', () => {
    expect(studioDestination({ ...inherit, studio: 'learn.example.com' }, catalog, 'acme.together.test'))
      .toBe('https://learn.example.com');
  });

  it('names it for a final state whose Studio already left the host in an earlier saved step', () => {
    const final = { ...inherit, studio: 'shop.example.net', checkout: 'learn.example.com' };
    expect(studioDestination(final, catalog, 'learn.example.com')).toBe('https://shop.example.net');
  });

  it('stays empty while the current host serves Studio or is not a host of the workspace', () => {
    expect(studioDestination({ ...inherit, main: 'learn.example.com' }, catalog, 'acme.together.test')).toBeNull();
    expect(studioDestination({ ...inherit, studio: 'learn.example.com' }, catalog, 'localhost')).toBeNull();
  });
});

describe('consequences', () => {
  const consequences = (saved: SurfaceDraft, draft: SurfaceDraft, view?: FurgonetkaSettingsView) =>
    surfaceConsequences({ saved, draft, catalog, currentHostName: 'acme.together.test', furgonetka: view });

  it('does not announce a Studio move when Studio already left the current host', () => {
    const saved = { ...inherit, studio: 'learn.example.com' };
    expect(consequences(saved, { ...saved, checkout: 'shop.example.net' }).map(({ kind }) => kind)).not.toContain('studio-moves');
  });

  it('lists sign-in, passkeys, Google and the new Studio address when Studio moves to a custom domain', () => {
    expect(consequences(inherit, { ...inherit, studio: 'learn.example.com' })).toEqual([
      { kind: 'studio-moves', origin: 'https://learn.example.com' },
      { kind: 'sign-in-again', moves: [{ surface: 'studio', origin: 'https://learn.example.com' }] },
      { kind: 'passkeys' },
      { kind: 'google' },
    ]);
  });

  it('leaves Google out when the account surfaces move back to the platform address', () => {
    expect(consequences({ ...inherit, member: 'learn.example.com' }, inherit).map((item) => item.kind))
      .toEqual(['sign-in-again', 'passkeys']);
  });

  it('adds the Furgonetka redirect address and the map only when they are in use', () => {
    const studioMove = { ...inherit, main: 'learn.example.com', checkout: 'shop.example.net' };
    const mapped = furgonetka({ map: { origin: 'https://acme.together.test', status: 'configured', managed: false } });
    expect(consequences(inherit, studioMove, mapped).filter((item) => item.kind.startsWith('furgonetka'))).toEqual([
      { kind: 'furgonetka-redirect', redirectUri: 'https://learn.example.com/api/integrations/furgonetka/oauth/callback' },
      { kind: 'furgonetka-map', origin: 'https://shop.example.net' },
    ]);
    expect(consequences(inherit, studioMove, furgonetka({ status: 'disconnected' })).map((item) => item.kind))
      .not.toContain('furgonetka-redirect');
  });

  it('leaves the Furgonetka redirect out when the connection comes from the organization', () => {
    const studioMove = { ...inherit, main: 'learn.example.com' };
    const inherited: FurgonetkaSettingsView = { ...furgonetka(), source: 'organization', organizationStatus: 'active' };
    expect(consequences(inherit, studioMove, inherited).map((item) => item.kind)).not.toContain('furgonetka-redirect');
    expect(consequences(inherit, studioMove, furgonetka()).map((item) => item.kind)).toContain('furgonetka-redirect');
  });

  it('has nothing to say about a public surface without Furgonetka', () => {
    expect(consequences(inherit, { ...inherit, storefront: 'shop.example.net' })).toEqual([]);
  });

  it('asks for the Furgonetka settings only when Studio or Checkout moves', () => {
    expect(needsFurgonetka(inherit, { ...inherit, storefront: 'shop.example.net' }, catalog)).toBe(false);
    expect(needsFurgonetka(inherit, { ...inherit, checkout: 'shop.example.net' }, catalog)).toBe(true);
  });
});
