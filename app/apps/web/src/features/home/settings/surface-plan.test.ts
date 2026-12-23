import { describe, expect, it } from 'vitest';

import type { FurgonetkaSettingsView } from '#core/domain/furgonetka.js';
import type { TenantRouting } from '#core/domain/index.js';

import {
  draftOf,
  needsFurgonetka,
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
    expect(local.originOf('learn.example.com')).toBe('https://learn.example.com');
    expect(catalog.originOf('shop.example.net')).toBe('https://shop.example.net');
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
  it('clears before it sets', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com' },
      { ...inherit, main: 'learn.example.com', storefront: 'shop.example.net' },
    )).toEqual([
      { role: 'studio', domain: null },
      { role: 'main', domain: 'learn.example.com' },
      { role: 'storefront', domain: 'shop.example.net' },
    ]);
  });

  it('frees a domain held by the other host class before reusing it', () => {
    expect(savePlan(
      { ...inherit, studio: 'learn.example.com', storefront: 'shop.example.net' },
      { ...inherit, studio: 'shop.example.net', storefront: 'learn.example.com' },
    )).toEqual([
      { role: 'studio', domain: null },
      { role: 'storefront', domain: 'learn.example.com' },
      { role: 'studio', domain: 'shop.example.net' },
    ]);
  });

  it('is empty when nothing changed', () => {
    expect(savePlan(inherit, inherit)).toEqual([]);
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

describe('studio destination', () => {
  it('names the new Studio origin when the current host stops serving Studio', () => {
    expect(studioDestination(inherit, { ...inherit, studio: 'learn.example.com' }, catalog, 'acme.together.test'))
      .toBe('https://learn.example.com');
  });

  it('stays empty while the current host keeps serving Studio or never served it', () => {
    expect(studioDestination(inherit, { ...inherit, main: 'learn.example.com' }, catalog, 'acme.together.test')).toBeNull();
    expect(studioDestination(inherit, { ...inherit, studio: 'learn.example.com' }, catalog, 'localhost')).toBeNull();
  });
});

describe('consequences', () => {
  const consequences = (saved: SurfaceDraft, draft: SurfaceDraft, view?: FurgonetkaSettingsView) =>
    surfaceConsequences({ saved, draft, catalog, currentHostName: 'acme.together.test', furgonetka: view });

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

  it('has nothing to say about a public surface without Furgonetka', () => {
    expect(consequences(inherit, { ...inherit, storefront: 'shop.example.net' })).toEqual([]);
  });

  it('asks for the Furgonetka settings only when Studio or Checkout moves', () => {
    expect(needsFurgonetka(inherit, { ...inherit, storefront: 'shop.example.net' }, catalog)).toBe(false);
    expect(needsFurgonetka(inherit, { ...inherit, checkout: 'shop.example.net' }, catalog)).toBe(true);
  });
});
