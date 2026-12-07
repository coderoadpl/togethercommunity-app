import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { emailOutbox, members, orders, productGrants, products, tenantAdmins, tenantAuditEvents, tenants, user } from '#adapters/db/schema.js';
import { API_PATHS, memberCreateOutputSchema } from '#core/contract/index.js';
import { DELETED_MEMBER_DISPLAY, memberTombstone } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const origin = 'http://acme.localhost:48730';
const at = '2026-07-12T10:00:00.000Z';
const tombstone = memberTombstone('erased-member');
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is required for the member creation integration test');
  database = await createTestDatabase('together_member_creation_test', url);
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: 'http://localhost:48730', APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake',
    BETTER_AUTH_SECRET: 'member-creation-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => at } });
  app = buildApp({
    ...deps,
    authPort: {
      ...deps.authPort,
      getAuthenticatedUser: async (headers) => {
        const principal = headers.get('cookie') === 'test_role=admin' ? 'admin' : 'learner';
        return {
          sessionId: 'test-session', userId: `${principal}-user`, email: `${principal}@example.test`,
          name: principal, emailVerified: true, image: null,
        };
      },
    },
  });
  await database.db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Acme', createdAt: at },
    { id: 'studio', slug: 'studio', name: 'Studio', createdAt: at },
  ]);
  await database.db.insert(tenantAdmins).values({ id: 'admin-grant', tenantId: 'acme', userId: 'admin-user', role: 'admin' });
  await database.db.insert(members).values([
    { id: 'admin-member', tenantId: 'acme', userId: 'admin-user', email: 'admin@example.test', createdAt: at },
    { id: 'learner-member', tenantId: 'acme', userId: 'learner-user', email: 'learner@example.test', createdAt: at },
    { id: 'erased-member', tenantId: 'acme', email: tombstone.email, userId: tombstone.userId, deletedAt: at, createdAt: at },
  ]);
  await database.db.insert(products).values([
    { id: 'acme-guide', tenantId: 'acme', slug: 'guide', title: 'Guide' },
    { id: 'acme-course', tenantId: 'acme', slug: 'course', title: 'Course' },
    { id: 'studio-guide', tenantId: 'studio', slug: 'guide', title: 'Other Guide' },
  ].map((product) => ({
    ...product, type: 'digital_download' as const, description: '', priceCents: 0, currency: 'PLN' as const,
    published: true, accessItems: [], createdAt: at,
  })));
}, 120_000);

afterAll(async () => {
  await deps?.close();
  await database?.close();
});

const post = (body: unknown, principal = 'admin', requestOrigin = origin) => app.request(`${origin}${API_PATHS.memberCreate}`, {
  method: 'POST',
  headers: { host: new URL(origin).host, 'content-type': 'application/json', origin: requestOrigin, cookie: `test_role=${principal}` },
  body: JSON.stringify(body),
});

const createdId = async (response: Response) => {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  if (body === null || typeof body !== 'object' || !('data' in body)) throw new Error('Missing member creation response data');
  return memberCreateOutputSchema.parse(body.data).memberId;
};

const counts = async () => ({
  users: (await database.db.select({ id: user.id }).from(user)).length,
  members: (await database.db.select({ id: members.id }).from(members)).length,
  grants: (await database.db.select({ id: productGrants.id }).from(productGrants)).length,
  audits: (await database.db.select({ id: tenantAuditEvents.id }).from(tenantAuditEvents)).length,
});

describe('POST /api/members against PostgreSQL', () => {
  it('creates a normalized member and a passwordless identity, without grants when omitted', async () => {
    const email = 'new-member@example.test';
    const memberId = await createdId(await post({ email: ` NEW-MEMBER@Example.TEST `, displayName: '  New Member  ' }));
    const saved = await deps.members.findById('acme', memberId);
    expect(saved).toMatchObject({ email, displayName: 'New Member', deletedAt: null });
    expect(await deps.authPort.findUserByEmail(email)).toEqual({ userId: saved?.userId, emailVerified: false });
    expect(await deps.grants.listForMemberWithProductNames('acme', memberId, at)).toEqual([]);
  });

  it('creates manual grants and a tenant audit event without an order or email', async () => {
    const memberId = await createdId(await post({ email: 'with-products@example.test', productIds: ['acme-guide', 'acme-course'] }));
    const grants = await deps.grants.listForMemberWithProductNames('acme', memberId, at);
    expect(grants).toHaveLength(2);
    expect(grants).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'acme-guide', source: 'manual', mode: 'live', expiresAt: null }),
      expect.objectContaining({ productId: 'acme-course', source: 'manual', mode: 'live', expiresAt: null }),
    ]));
    const { events } = await deps.auditEvents.list('acme', { limit: 25 });
    expect(events).toContainEqual(expect.objectContaining({
      tenantId: 'acme', kind: 'member.created', actorUserId: 'admin-user', actorEmail: 'admin@example.test', subjectMemberId: memberId,
    }));
    expect(await database.db.select().from(orders)).toEqual([]);
    expect(await database.db.select().from(emailOutbox)).toEqual([]);
  });

  it('returns a conflict without overwriting an active member or adding any grants', async () => {
    const memberId = await createdId(await post({ email: 'existing@example.test', displayName: 'Original' }));
    const before = await counts();
    const response = await post({ email: 'EXISTING@example.test', displayName: 'Changed', productIds: ['acme-guide'] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'member_email_exists' } });
    expect(await deps.members.findById('acme', memberId)).toMatchObject({ displayName: 'Original' });
    expect(await counts()).toEqual(before);
  });

  it('does not restore an erased row, and allows a fresh membership at the former address', async () => {
    const before = await counts();
    const response = await post({ email: tombstone.email, productIds: ['acme-guide'] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await counts()).toEqual(before);
    const email = 'returning@example.test';
    const original = await createdId(await post({ email }));
    const erased = memberTombstone(original);
    expect(await deps.memberErasure.pseudonymize('acme', {
      memberId: original, deletedAt: at, tombstoneEmail: erased.email, severedUserId: erased.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).not.toBeNull();
    const replacement = await createdId(await post({ email }));
    expect(replacement).not.toBe(original);
    expect(await deps.members.findById('acme', original)).toMatchObject({ email: erased.email, userId: erased.userId, deletedAt: at });
  });

  it('rolls back the identity, member, earlier grant and audit when a later product is from another tenant', async () => {
    const before = await counts();
    const response = await post({ email: 'wrong-tenant@example.test', productIds: ['acme-guide', 'studio-guide'] });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await counts()).toEqual(before);
  });

  it('rejects concurrent duplicate requests with exactly one member and one audit event', async () => {
    const before = await counts();
    const results = await Promise.all([post({ email: 'concurrent@example.test' }), post({ email: 'CONCURRENT@example.test' })]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await counts()).toEqual({ ...before, users: before.users + 1, members: before.members + 1, audits: before.audits + 1 });
  });

  it('rejects non-staff sessions, foreign origins, duplicate products and unknown fields without writes', async () => {
    const before = await counts();
    const email = 'refused@example.test';
    expect((await post({ email }, 'learner')).status).toBe(403);
    expect((await post({ email }, 'admin', 'https://other.example.test')).status).toBe(403);
    expect((await post({ email, productIds: ['acme-guide', 'acme-guide'] })).status).toBe(400);
    expect((await post({ email, tenantId: 'studio' })).status).toBe(400);
    expect(await counts()).toEqual(before);
  });
});
