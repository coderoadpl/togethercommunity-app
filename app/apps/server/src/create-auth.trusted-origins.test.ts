import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ok, type Tenant } from '#core/domain/index.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import { customAccountDomainAddedAt, invalidateSurfaceOrigins, type TenantDomainRepository } from '#core/server/index.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createEmailOutboxRepository, createPlatformAuthSendLog } from '#adapters/db/email-outbox.js';
import { verification } from '#adapters/db/schema.js';
import { createDevEmailPort } from '#adapters/email/dev.js';

import { verifiedCustomHostCheck } from './composition.js';
import { createTrustedOrigins } from './trusted-origins.js';
import { BETTER_AUTH_MAGIC_LINK_PATH, createAuth } from '#adapters/auth/create-auth.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase(
    'together_auth_origins_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
});
afterAll(async () => { await database?.close(); });

const accountHost = 'studio.acme.example';
const publicHost = 'shop.acme.example';
const accountOrigin = `http://${accountHost}`;
const configuredOrigins = ['http://localhost:48730'];
const authPath = BETTER_AUTH_MAGIC_LINK_PATH.slice(0, -'/sign-in/magic-link'.length);
const acme: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const domains = [
  tenantDomainFixture({ id: 'main', tenantId: acme.id, domain: 'acme.example', verified: true }),
  tenantDomainFixture({ id: 'studio', tenantId: acme.id, domain: accountHost, verified: true }),
  tenantDomainFixture({ id: 'shop', tenantId: acme.id, domain: publicHost, verified: true }),
];
const split: SurfaceAssignment[] = [
  { role: 'main', domainId: 'main' },
  { role: 'studio', domainId: 'studio' },
  { role: 'member', domainId: 'studio' },
  { role: 'storefront', domainId: 'shop' },
  { role: 'checkout', domainId: 'shop' },
];

const workspaceHosts = (
  tenantDomains: TenantDomainRepository,
  listAssignments: (tenantId: string) => Promise<SurfaceAssignment[]>,
) => ({
  tenantDomains,
  tenants: {
    findById: async (id: string) => (id === acme.id ? acme : null),
    findBySlug: async (slug: string) => (slug === acme.slug ? acme : null),
    findSole: async () => null,
  },
  baseDomain: 'together.example',
  platformHost: null,
  singleTenantMode: false,
  surfaceOrigins: {
    appBaseUrl: configuredOrigins[0] ?? '',
    baseDomain: 'together.example',
    singleTenantMode: false,
    tenantDomains,
    surfaceAssignments: { listByTenant: listAssignments },
  },
});

const trustedOriginsOf = (hosts: ReturnType<typeof workspaceHosts>) => createTrustedOrigins({
  configuredOrigins,
  customDomainOrigins: (names) => names.map((name) => `http://${name}`),
  hosts,
});

const workspaceTrustedOrigins = (listAssignments: (tenantId: string) => Promise<SurfaceAssignment[]>) =>
  trustedOriginsOf(workspaceHosts(createInMemoryTenantDomainRepository(domains), listAssignments));

type HostChecks = Pick<Parameters<typeof createAuth>[1], 'isVerifiedCustomHost' | 'customAccountDomainAddedAt'>;

const buildAuth = async (
  trustedOrigins: (request?: Request) => Promise<string[]>,
  hostChecks: HostChecks = { isVerifiedCustomHost: async (host) => domains.some((domain) => domain.domain === host) },
) => {
  const db = database.db;
  const auth = createAuth(db, {
    secret: 'trusted-origins-test-secret-at-least-32-characters',
    baseUrl: configuredOrigins[0] ?? '',
    baseDomain: 'together.example',
    singleTenantMode: false,
    trustedOrigins,
    secureCookies: false,
    ...hostChecks,
    exposeMagicLinks: false,
    emailOutbox: createEmailOutboxRepository(db),
    emailSender: {
      send: async (message) => {
        const sent = await createDevEmailPort(db).send(message);
        return sent.ok ? ok({ ...sent.value, transport: 'platform' as const }) : sent;
      },
    },
    authSendLog: createPlatformAuthSendLog(db),
    ids: { nextId: () => crypto.randomUUID() },
    clock: { nowIso: () => new Date().toISOString() },
    dispatchEmail: () => undefined,
    defaultTenantName: 'Together',
    google: null,
  });
  // Better Auth skips origin validation in test mode unless explicitly enabled.
  (await auth.$context).skipOriginCheck = false;
  return auth;
};

const call = (
  auth: ReturnType<typeof createAuth>,
  host: string,
  path: string,
  body?: unknown,
) => auth.handler(new Request(`http://${host}${authPath}${path}`, {
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  headers: {
    'content-type': 'application/json',
    host,
    origin: `http://${host}`,
    'x-forwarded-for': '203.0.113.17',
  },
  redirect: 'manual',
}));

const invalidCallback = { message: 'Invalid callbackURL', code: 'INVALID_CALLBACK_URL' };

describe('custom-domain sign-in with surface assignments', () => {
  it('trusts only the account host, refuses on a failed lookup and keeps the session cookie host-only', async () => {
    const listAssignments = vi.fn<(tenantId: string) => Promise<SurfaceAssignment[]>>()
      .mockRejectedValueOnce(new Error('Connection terminated due to connection timeout'))
      .mockResolvedValue(split);
    const auth = await buildAuth(workspaceTrustedOrigins(listAssignments));
    const email = `origins-surface-${crypto.randomUUID()}@example.com`;
    const callbackURL = `${accountOrigin}/my`;
    auth.setMagicLinkDeliveryContext(email, { language: 'en', mode: 'capture', baseUrl: accountOrigin });

    await expect(call(auth, accountHost, '/sign-in/magic-link', { email, callbackURL }))
      .rejects.toThrow('Connection terminated due to connection timeout');
    expect(auth.consumeCapturedMagicLink(email)).toBeNull();
    expect(await database.db.select().from(verification)).toHaveLength(0);

    const issued = await call(auth, accountHost, '/sign-in/magic-link', { email, callbackURL });
    expect(issued.status).toBe(200);
    expect(listAssignments).toHaveBeenCalledTimes(2);
    const captured = auth.consumeCapturedMagicLink(email);
    expect(captured?.url).toContain(accountOrigin);
    const verifyUrl = new URL(captured?.url ?? '');
    const verified = await call(auth, accountHost, `${verifyUrl.pathname.slice(authPath.length)}${verifyUrl.search}`);
    expect(verified.status).toBe(302);
    expect(verified.headers.get('location')).toBe(callbackURL);
    const sessionCookie = verified.headers.getSetCookie().find((entry) =>
      entry.startsWith('better-auth.session_token=') && !entry.includes('Max-Age=0'));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).not.toMatch(/;\s*domain=/i);

    for (const host of [publicHost, 'acme.example', 'unverified.example']) {
      const refused = await call(auth, host, '/sign-in/magic-link', { email, callbackURL: `http://${host}/my` });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual(invalidCallback);
    }
  });

  it('trusts every verified domain of a workspace without assignments', async () => {
    const auth = await buildAuth(workspaceTrustedOrigins(async () => []));
    const email = `origins-base-${crypto.randomUUID()}@example.com`;
    auth.setMagicLinkDeliveryContext(email, { language: 'en', mode: 'capture', baseUrl: `http://${publicHost}` });
    const issued = await call(auth, publicHost, '/sign-in/magic-link', { email, callbackURL: `http://${publicHost}/my` });
    expect(issued.status).toBe(200);
    expect(auth.consumeCapturedMagicLink(email)?.url).toContain(`http://${publicHost}`);
  });
});

describe('a custom domain in the first moments after its verification', () => {
  const newHost = 'new.acme.example';

  const verificationTransition = async () => {
    const rows = [
      tenantDomainFixture({ id: 'main', tenantId: acme.id, domain: 'acme.example', verified: true }),
      tenantDomainFixture({ id: 'new', tenantId: acme.id, domain: newHost, verified: false }),
    ];
    const hosts = workspaceHosts(createInMemoryTenantDomainRepository(rows), async () => []);
    let clock = 0;
    const accountDomainLookup = vi.fn((host: string) => customAccountDomainAddedAt(host, hosts));
    const auth = await buildAuth(trustedOriginsOf(hosts), {
      isVerifiedCustomHost: verifiedCustomHostCheck(hosts.tenantDomains, { now: () => clock }),
      customAccountDomainAddedAt: accountDomainLookup,
    });
    const verify = () => {
      for (const row of rows) if (row.id === 'new') row.verified = true;
      invalidateSurfaceOrigins(acme.id, hosts.surfaceOrigins);
      clock += 1;
    };
    return { auth, verify, accountDomainLookup };
  };

  it('offers passkeys on the host at once and runs the account-host lookup', async () => {
    const { auth, verify, accountDomainLookup } = await verificationTransition();
    const pending = await call(auth, newHost, '/passkey/generate-authenticate-options');
    expect(pending.status).toBe(403);
    expect(await pending.json()).toMatchObject({ code: 'PASSKEY_UNAVAILABLE_ON_HOST' });

    verify();

    const offered = await call(auth, newHost, '/passkey/generate-authenticate-options');
    expect(offered.status, await offered.clone().text()).toBe(200);
    expect(await offered.json()).toMatchObject({ rpId: newHost });
    expect(accountDomainLookup).toHaveBeenCalledWith(newHost);
  });

  it('sets a host-only session cookie on the host at once', async () => {
    const { auth, verify } = await verificationTransition();
    expect((await call(auth, newHost, '/passkey/generate-authenticate-options')).status).toBe(403);

    verify();

    const email = `origins-new-${crypto.randomUUID()}@example.com`;
    const callbackURL = `http://${newHost}/my`;
    auth.setMagicLinkDeliveryContext(email, { language: 'en', mode: 'capture', baseUrl: `http://${newHost}` });
    expect((await call(auth, newHost, '/sign-in/magic-link', { email, callbackURL })).status).toBe(200);
    const verifyUrl = new URL(auth.consumeCapturedMagicLink(email)?.url ?? '');
    const verified = await call(auth, newHost, `${verifyUrl.pathname.slice(authPath.length)}${verifyUrl.search}`);
    expect(verified.status).toBe(302);
    const sessionCookie = verified.headers.getSetCookie().find((entry) =>
      entry.startsWith('better-auth.session_token=') && !entry.includes('Max-Age=0'));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).not.toMatch(/;\s*domain=/i);
  });
});
