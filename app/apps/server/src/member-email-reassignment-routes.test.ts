import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { members, productGrants, products, tenantAdmins, tenantAuditEvents, tenants } from '#adapters/db/schema.js';
import { API_PATHS } from '#core/contract/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const origin = 'http://acme.localhost:48730';
const at = '2026-07-12T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
const loggedErrors: string[] = [];

beforeAll(async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is required for the member e-mail reassignment route test');
  database = await createTestDatabase('together_member_email_reassignment_routes_test', url);
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: 'http://localhost:48730', APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake',
    BETTER_AUTH_SECRET: 'member-email-reassignment-routes-secret-32-characters',
  }), { db: database.db, clock: { nowIso: () => at } });
  app = buildApp({
    ...deps,
    logger: { ...deps.logger, error: (message) => { loggedErrors.push(message); } },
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
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', createdAt: at });
  await database.db.insert(tenantAdmins).values({ id: 'admin-grant', tenantId: 'acme', userId: 'admin-user', role: 'admin' });
  await database.db.insert(members).values([
    { id: 'admin-member', tenantId: 'acme', userId: 'admin-user', email: 'admin@example.test', createdAt: at },
    { id: 'learner-member', tenantId: 'acme', userId: 'learner-user', email: 'learner@example.test', createdAt: at },
    { id: 'changing-member', tenantId: 'acme', userId: 'changing-user', email: 'changing@example.test', createdAt: at },
    { id: 'giving-member', tenantId: 'acme', userId: 'giving-user', email: 'giving@example.test', createdAt: at },
  ]);
  await database.db.insert(products).values({
    id: 'acme-guide', tenantId: 'acme', slug: 'guide', title: 'Guide', type: 'digital_download', description: '',
    priceCents: 0, currency: 'PLN', published: true, accessItems: [], createdAt: at,
  });
  await database.db.insert(productGrants).values({
    id: 'giving-grant', tenantId: 'acme', memberId: 'giving-member', productId: 'acme-guide', source: 'manual',
    startsAt: at, expiresAt: null, createdAt: at,
  });
}, 120_000);

afterAll(async () => {
  await deps?.close();
  await database?.close();
});

const post = (path: string, body: unknown, principal: 'admin' | 'learner') => app.request(`${origin}${path}`, {
  method: 'POST',
  headers: { host: new URL(origin).host, 'content-type': 'application/json', origin, cookie: `test_role=${principal}` },
  body: JSON.stringify(body),
});

const memberRows = () => database.db.select({ id: members.id, email: members.email }).from(members);

const emailOf = async (memberId: string) => (await memberRows()).find(({ id }) => id === memberId)?.email;

const holdersOfGuide = async () =>
  (await database.db.select({ memberId: productGrants.memberId, expiresAt: productGrants.expiresAt }).from(productGrants))
    .filter(({ expiresAt }) => expiresAt === null).map(({ memberId }) => memberId);

const auditKindsAbout = async (subjectMemberId: string) =>
  (await database.db.select({ kind: tenantAuditEvents.kind, subject: tenantAuditEvents.subjectMemberId }).from(tenantAuditEvents))
    .filter(({ subject }) => subject === subjectMemberId).map(({ kind }) => kind);

describe('member e-mail reassignment routes against PostgreSQL', () => {
  it('refuses an e-mail change from a session without the capability and accepts it from staff', async () => {
    const body = { memberId: 'changing-member', email: 'changed@example.test' };
    const refused = await post(API_PATHS.memberEmailChange, body, 'learner');
    expect(refused.status).toBe(403);
    expect(await emailOf('changing-member')).toBe('changing@example.test');
    expect(await auditKindsAbout('changing-member')).toEqual([]);

    const accepted = await post(API_PATHS.memberEmailChange, body, 'admin');
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(200);
    expect(await emailOf('changing-member')).toBe('changed@example.test');
    expect(await auditKindsAbout('changing-member')).toEqual(['member.email_changed']);
  });

  it('refuses an access transfer from a session without the capability and accepts it from staff', async () => {
    const body = { memberId: 'giving-member', email: 'receiving@example.test' };
    const refused = await post(API_PATHS.memberAccessTransfer, body, 'learner');
    expect(refused.status).toBe(403);
    expect(await holdersOfGuide()).toEqual(['giving-member']);
    expect(await auditKindsAbout('giving-member')).toEqual([]);

    const accepted = await post(API_PATHS.memberAccessTransfer, body, 'admin');
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(200);
    const receiving = (await memberRows()).find(({ email }) => email === 'receiving@example.test')?.id;
    expect(await holdersOfGuide()).toEqual([receiving]);
    expect(await auditKindsAbout('giving-member')).toEqual(['member.access_transferred']);
  });
});

describe('member e-mail reassignment routes when a notice cannot be queued', () => {
  beforeAll(async () => {
    await database.db.insert(members).values([
      { id: 'unchanged-member', tenantId: 'acme', userId: 'unchanged-user', email: 'unchanged@example.test', createdAt: at },
      { id: 'keeping-member', tenantId: 'acme', userId: 'keeping-user', email: 'keeping@example.test', createdAt: at },
    ]);
    await database.db.insert(productGrants).values({
      id: 'keeping-grant', tenantId: 'acme', memberId: 'keeping-member', productId: 'acme-guide', source: 'manual',
      startsAt: at, expiresAt: null, createdAt: at,
    });
    await database.db.execute(`alter table "email_outbox" add constraint "refuse_unqueueable" check ("to" not like 'unqueueable%') not valid`);
  });

  afterAll(async () => {
    await database.db.execute('alter table "email_outbox" drop constraint "refuse_unqueueable"');
  });

  beforeEach(() => {
    loggedErrors.length = 0;
  });

  it.each([
    ['an e-mail change', API_PATHS.memberEmailChange, 'unchanged-member', '[member-email-change]'],
    ['an access transfer', API_PATHS.memberAccessTransfer, 'keeping-member', '[member-access-transfer]'],
  ])('answers %s with the generic internal error and logs the cause once with the workspace', async (_action, path, memberId, label) => {
    const response = await post(path, { memberId, email: 'unqueueable@example.test', reason: 'Typo at checkout' }, 'admin');

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'internal', message: 'Internal error' } });
    expect(loggedErrors).toHaveLength(1);
    const [line] = loggedErrors;
    expect(line).toContain(`${label} tenant=acme error=internal:Could not enqueue email: Failed query: insert into "email_outbox"`);
    for (const privateText of ['@', 'params:', 'Acme', 'Typo at checkout', memberId]) expect(line).not.toContain(privateText);
  });
});
