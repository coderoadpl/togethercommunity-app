import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DELETED_MEMBER_DISPLAY, err, internal, memberSchema, memberTombstone, ok, type EmailOutboxPayload, type Member, type ProductGrant } from '#core/domain/index.js';
import { dispatchEmailBatch, type EmailHmac, type TransactionalEmailSender } from '#core/server/index.js';

import { createEmailHmac } from '../crypto/email-hmac.js';

import { closeDb, createDb, type Db } from './client.js';
import { transactionalSuppressionDecision } from './email-outbox-suppression.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { lockEmailSuppression } from './email-suppression-lock.js';
import { createEmailOutboxRepository, createEnrollmentTransactionPort, createPlatformAuthSendLog, createPlatformTransactionalPool } from './email-outbox.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailSendRepository } from './email-sends.js';
import { createSuppressionRepository } from './marketing-repositories.js';
import { appendEmailSentMemberEvents, createMemberEventRepository } from './member-events.js';
import { createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import { emailEvents, emailOutbox, erasedContactAddresses, erasedMemberImports, marketingContacts, memberEvents, members, productGrants, products, schedulerRuns, suppressions, tenantTransactionalEmailPools, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';

const NOW = '2026-07-21T12:00:00.000Z';
const AFTER = '2026-07-21T12:01:00.000Z';
let db: Db;
let dbUrl: string;
let closeTestDatabase: () => Promise<void>;

afterAll(async () => {
  await closeTestDatabase();
});

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_email_outbox_test', baseDatabaseUrl);
  db = testDatabase.db;
  dbUrl = testDatabase.url;
  closeTestDatabase = testDatabase.close;
  await db.insert(tenants).values([
    { id: 'tenant-outbox', slug: 'outbox', name: 'Outbox', createdAt: NOW },
    { id: 'other-outbox', slug: 'other-outbox', name: 'Other', createdAt: NOW },
  ]);
  await db.insert(products).values({ id: 'product-outbox', tenantId: 'tenant-outbox', type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 0, currency: 'PLN', published: true, accessItems: [], createdAt: NOW });
}, 60000);

beforeEach(async () => {
  await db.delete(emailOutbox);
  await db.delete(emailEvents);
  await db.delete(erasedContactAddresses);
  await db.delete(erasedMemberImports);
  await db.delete(suppressions);
  await db.delete(tenantTransactionalEmailPools);
  await db.delete(schedulerRuns);
  await db.delete(productGrants);
  await db.delete(memberEvents);
  await db.delete(marketingContacts);
  await db.delete(members);
});

let schedulerRunId = 0;
const instrumentation = () => ({
  ids: { nextId: () => `scheduler-run-${String(++schedulerRunId)}` },
  runs: createSchedulerRunRepository(db),
  trigger: 'manual' as const,
});

const payload = (url = 'https://example.test/sign-in') => ({
  kind: 'magic-link' as const,
  language: 'en',
  tenantName: 'Together',
  url,
});

const enqueue = async (id: string, now = NOW, tenantId: string | null = null) => {
  const result = await createEmailOutboxRepository(db).enqueue({ id, tenantId, to: `${id}@example.test`, payload: payload(`https://example.test/${id}`), now });
  expect(result.ok).toBe(true);
};

const hmac: EmailHmac = createEmailHmac(Buffer.alloc(32, 1).toString('base64'));
const transactionalRow = (id: string, to: string, tenantId = 'tenant-outbox') => ({
  id, tenantId, to, kind: 'm2m-transactional' as const,
  payload: { kind: 'm2m-transactional' as const, subject: 'Receipt', text: 'Paid' },
  nextAttemptAt: NOW, createdAt: NOW, tenantTransportRequired: true,
});
const dispatch = (send: TransactionalEmailSender['send'], attemptsCap = 5, now = NOW) => {
  const deps = {
    emailOutbox: createEmailOutboxRepository(db, attemptsCap), events: createEmailEventRepository(db), email: { send }, hmac,
    clock: { nowIso: () => now }, logger: console, batchSize: 20, attemptsCap,
    backoffBaseMs: 1000, backoffCapMs: 10000, ...instrumentation(),
  };
  return dispatchEmailBatch(deps);
};
const accept = () => ok({ messageId: crypto.randomUUID(), transport: 'tenant-ses' as const });
const terminalSuppression = { status: 'failed' as const, attempts: 2_147_483_647, lastError: 'suppressed', lastErrorCode: 'suppressed' };

const expectSkipped = async (id: string, reason: string) => {
  expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))
    .toEqual([expect.objectContaining(terminalSuppression)]);
  expect(await createEmailEventRepository(db).listByRef('tenant-outbox', 'transactional', id))
    .toContainEqual(expect.objectContaining({ type: 'skipped', meta: { reason: `suppressed:${reason}` } }));
};

const seedSuppression = async (email: string, reason: 'complaint' | 'manual' | 'hard_bounce' | 'erasure', createdAt = NOW) => {
  const tenantId = 'tenant-outbox';
  const suppression = {
    id: crypto.randomUUID(), tenantId, email, emailHmac: hmac.compute(tenantId, email), reason,
    sourceRef: null, meta: null, createdAt, liftedAt: null, liftedBy: null,
  };
  if (reason === 'erasure') await db.insert(suppressions).values({ ...suppression, email: null });
  else expect(await createSuppressionRepository(db).record(tenantId, suppression)).toBe(true);
};

describe('email outbox database adapter', () => {
  it('skips only dispatchable queued and retryable rows for the erased addresses', async () => {
    const tenantId = 'tenant-outbox';
    const email = 'erased@example.test';
    const alias = 'linked@example.test';
    const memberId = 'outbox-erased-member';
    const unrelated = 'unrelated@example.test';
    await db.insert(user).values({ id: memberId, name: 'Erased member', email });
    await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email, createdAt: NOW });
    await db.insert(marketingContacts).values([
      { id: 'linked-contact', tenantId, email: alias, emailHmac: hmac.compute(tenantId, alias), memberId, createdAt: NOW, updatedAt: NOW },
      { id: 'unlinked-contact', tenantId, email, emailHmac: hmac.compute(tenantId, email), createdAt: NOW, updatedAt: NOW },
    ]);
    await db.insert(emailOutbox).values([
      transactionalRow('erase-queued', email.toUpperCase()),
      { ...transactionalRow('erase-sending', alias), status: 'sending', attempts: 1 },
      { ...transactionalRow('erase-retry', alias), status: 'failed', attempts: 2, lastError: 'unavailable' },
      { ...transactionalRow('erase-exhausted', email), status: 'failed', attempts: 3, lastError: 'unavailable' },
      { ...transactionalRow('erase-queued-at-cap', email), attempts: 3 },
      { ...transactionalRow('already-sent', email), status: 'sent', attempts: 2, sentAt: NOW },
      transactionalRow('other-address', unrelated),
      transactionalRow('other-tenant', email, 'other-outbox'),
    ]);
    const auth = createPlatformAuthSendLog(db);
    expect(await auth.queue({ id: 'erase-auth', tenantId, to: email, kind: 'auth-magic-link', now: NOW })).toEqual(ok(undefined));
    const erasure = createMemberErasureRepository(db, hmac, 3);
    const tombstone = memberTombstone(memberId);
    expect(await erasure.pseudonymize(tenantId, {
      memberId, deletedAt: NOW, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).toMatchObject({ alreadyDeleted: false });

    const erasedContacts = await db.select().from(marketingContacts).where(eq(marketingContacts.tenantId, tenantId));
    expect(erasedContacts).toEqual(expect.arrayContaining([email, alias].map((address) => expect.objectContaining({
      email: expect.stringMatching(/^deleted-.+@anonymized\.invalid$/u), emailHmac: hmac.compute(tenantId, address), memberId: null, source: 'erasure',
    }))));
    expect(new Set(erasedContacts.map((row) => row.email)).size).toBe(2);
    for (const address of [email, alias]) {
      expect(await createSuppressionRepository(db).findActive(tenantId, hmac.compute(tenantId, address)))
        .toMatchObject({ reason: 'erasure', email: null, meta: null });
    }
    const outbox = createEmailOutboxRepository(db);
    for (const id of ['erase-queued', 'erase-retry']) await expectSkipped(id, 'erasure');
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'erase-sending') }))
      .toMatchObject({ status: 'sending', attempts: 1, lastErrorCode: null });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'erase-exhausted') }))
      .toMatchObject({ status: 'failed', attempts: 3, lastError: 'unavailable' });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'erase-queued-at-cap') }))
      .toMatchObject({ status: 'queued', attempts: 3 });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'already-sent') }))
      .toMatchObject({ status: 'sent', attempts: 2 });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'erase-auth') }))
      .toMatchObject({ status: 'queued', attempts: 1, lastErrorCode: null });
    expect(await auth.settle({ id: 'erase-auth', tenantId, at: NOW, outcome: ok({ messageId: 'provider-auth' }) })).toEqual(ok(undefined));
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'erase-auth') }))
      .toMatchObject({ status: 'sent', sesMessageId: 'provider-auth' });
    expect(await outbox.markSent({ id: 'erase-queued', attempts: 0, sentAt: NOW, sesMessageId: 'lost-provider-id',
      transport: 'platform', runId: 'stale-dispatch' })).toEqual(ok(false));
    expect(await outbox.markFailed({ id: 'erase-sending', attempts: 2, failedAt: NOW, nextAttemptAt: NOW,
      error: 'unavailable', errorCode: 'internal', transport: null, runId: 'stale-dispatch' })).toEqual(ok(true));
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send, 3)).toEqual(ok({ attemptsMade: 2, sentCount: 2, failedCount: 0 }));
    expect(send.mock.calls.map(([message]) => [message.tenantId, message.to])).toEqual(expect.arrayContaining([
      [tenantId, unrelated], ['other-outbox', email],
    ]));

    await expectSkipped('erase-sending', 'erasure');
    const sendLog = createEmailSendRepository(db);
    expect((await sendLog.listPage(tenantId, { kind: 'transactional', status: 'failed', limit: 10 })).sends.map(({ id }) => id))
      .toEqual(['erase-exhausted']);
    expect((await sendLog.listPage(tenantId, { kind: 'transactional', status: 'skipped', limit: 10 })).sends)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'erase-queued', status: 'skipped', skipReason: 'suppressed' })]));

    const suppressions = createSuppressionRepository(db);
    const active = await suppressions.findActive(tenantId, hmac.compute(tenantId, email));
    if (active === null) throw new Error('Expected active erasure suppression');
    expect(await suppressions.lift(tenantId, { ...active, liftedAt: NOW, liftedBy: 'operator' })).not.toBeNull();
    const fresh = transactionalRow('after-lift', email);
    expect(await createEmailOutboxRepository(db).enqueue({ ...fresh, now: AFTER, recipientSuppressionHmac: active.emailHmac }))
      .toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
    send.mockClear();
    expect(await dispatch(send, 3, AFTER)).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    await expectSkipped('erase-queued', 'erasure');
  });

  it('blocks both old and unowned new mail when only the contact history records the boundary', async () => {
    const tenantId = 'tenant-outbox';
    const email = 'contact-only@example.test';
    await db.insert(erasedContactAddresses).values({
      contactId: 'contact-only', tenantId, emailHmac: hmac.compute(tenantId, email), erasedAt: NOW,
    });
    await db.insert(emailOutbox).values([
      transactionalRow('contact-before-erasure', email),
      { ...transactionalRow('contact-after-erasure', email), createdAt: AFTER, nextAttemptAt: AFTER },
      transactionalRow('contact-other-tenant', email, 'other-outbox'),
    ]);
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send, 5, AFTER)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    await expectSkipped('contact-before-erasure', 'erasure');
    await expectSkipped('contact-after-erasure', 'erasure');
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'contact-other-tenant') })).toMatchObject({ status: 'sent' });
  });

  it('uses tenant and address indexes for the erasure boundary', async () => {
    const tenantId = 'tenant-outbox';
    const to = 'boundary-plan@example.test';
    const emailHmac = hmac.compute(tenantId, to);
    await db.insert(suppressions).values({ id: 'boundary-plan', tenantId, emailHmac, reason: 'erasure', createdAt: NOW, liftedAt: AFTER });
    await db.insert(erasedMemberImports).values({ memberId: 'boundary-plan', tenantId, emailHmac, erasedAt: NOW });
    await db.insert(erasedContactAddresses).values({ contactId: 'boundary-plan', tenantId, emailHmac, erasedAt: NOW });
    await db.insert(members).values({ id: 'boundary-plan', tenantId, userId: 'boundary-plan', email: to, createdAt: NOW });
    await db.execute(sql`
      insert into suppressions (id, tenant_id, email_hmac, reason, created_at, lifted_at)
      select 'plan-suppression-' || n, ${tenantId}, md5(n::text), 'erasure', ${NOW}::timestamptz, ${AFTER}::timestamptz
      from generate_series(1, 10000) as n
    `);
    await db.execute(sql`
      insert into erased_member_imports (member_id, tenant_id, email_hmac, erased_at)
      select 'plan-erasure-' || n, ${tenantId}, md5(n::text), ${NOW} from generate_series(1, 10000) as n
    `);
    await db.execute(sql`
      insert into erased_contact_addresses (contact_id, tenant_id, email_hmac, erased_at)
      select 'plan-contact-' || n, ${tenantId}, md5(n::text), ${NOW}::timestamptz from generate_series(1, 10000) as n
    `);
    await db.execute(sql`
      insert into members (id, tenant_id, user_id, email, created_at)
      select 'plan-member-' || n, ${tenantId}, 'plan-user-' || n, 'plan-' || n || '@example.test', ${NOW}
      from generate_series(1, 10000) as n
    `);
    for (const table of [members, suppressions, erasedMemberImports, erasedContactAddresses]) await db.execute(sql`analyze ${table}`);
    const lookup = transactionalSuppressionDecision(db, tenantId, { emailHmac, to, queuedAt: AFTER });
    const plan = JSON.stringify(await db.execute(sql`explain (format json) ${lookup}`));
    for (const index of ['members_tenant_live_email_idx', 'suppressions_tenant_email_hmac_idx', 'erased_member_imports_tenant_email_hmac_idx', 'erased_contact_addresses_tenant_email_hmac_idx']) {
      expect(plan).toContain(index);
    }
  });

  it('settles direct auth metadata independently from dispatch attempts', async () => {
    const id = 'direct-auth-settle';
    const tenantId = 'tenant-outbox';
    const auth = createPlatformAuthSendLog(db);
    expect(await auth.queue({ id, tenantId, to: 'direct-auth@example.test', kind: 'auth-password-reset', now: NOW }))
      .toEqual(ok(undefined));
    await db.update(emailOutbox).set(terminalSuppression).where(eq(emailOutbox.id, id));
    expect(await auth.settle({ id, tenantId, at: NOW, outcome: ok({ messageId: 'direct-auth-provider' }) }))
      .toEqual(ok(undefined));
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) }))
      .toMatchObject({ status: 'sent', sesMessageId: 'direct-auth-provider', lastErrorCode: null });
  });

  it('lifts only an active erasure suppression when a new member returns', async () => {
    const tenantId = 'tenant-outbox';
    const email = 'returning@example.test';
    const createMember = (id: string, address: string) => createMemberRepository(db, hmac).create(tenantId, memberSchema.parse({
      id, tenantId, userId: id, email: address, displayName: null, tags: [], marketingConsents: {},
      externalCustomerIds: {}, createdAt: NOW, deletedAt: null,
    }));
    await db.insert(user).values({ id: 'previous-member', name: 'Previous member', email });
    await createMember('previous-member', email);
    const tombstone = memberTombstone('previous-member');
    expect(await createMemberErasureRepository(db, hmac).pseudonymize(tenantId, {
      memberId: 'previous-member', deletedAt: NOW, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).toMatchObject({ alreadyDeleted: false });
    const repo = createSuppressionRepository(db);
    const addressKey = hmac.compute(tenantId, email);
    const active = await repo.findActive(tenantId, addressKey);
    expect(active).toMatchObject({ reason: 'erasure' });
    await createMember('new-member', email);
    expect(await repo.findActive(tenantId, addressKey)).toBeNull();
    expect(await repo.findById(tenantId, active?.id ?? '')).toMatchObject({ liftedAt: expect.any(String), liftedBy: 'rejoin', email: null, meta: null });

    for (const reason of ['hard_bounce', 'complaint'] as const) {
      const blocked = `return-${reason}@example.test`;
      await seedSuppression(blocked, reason);
      await createMember(`return-${reason}`, blocked);
      expect(await repo.findActive(tenantId, hmac.compute(tenantId, blocked))).toMatchObject({ reason, liftedAt: null });
    }
    const id = 'return-welcome';
    const welcome = { kind: 'welcome-sign-in' as const, language: 'en', tenantName: 'Together', actionUrl: 'https://example.test/welcome', productType: 'course' as const };
    expect(await createEmailOutboxRepository(db).enqueue({ id, tenantId, to: email, payload: welcome, now: AFTER })).toEqual(ok({ id }));
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send, 5, AFTER)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email }));

    await seedSuppression(email, 'erasure');
    await createMember('new-member', email);
    expect(await repo.findActive(tenantId, addressKey)).toMatchObject({ reason: 'erasure', liftedAt: null });
  });

  it('defers an unchanged attempt when a tenant lock is held and sends for another tenant', async () => {
    const slow = 'held-tenant@example.test';
    const fast = 'free-tenant@example.test';
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    await db.insert(emailOutbox).values([
      { ...transactionalRow('deferred-send', slow), attempts: 1, nextAttemptAt: '2026-07-21T11:59:00.000Z' },
      transactionalRow('other-tenant-send', fast, 'other-outbox'),
    ]);
    const blocker = createDb('node-postgres', dbUrl, { max: 1 });
    try {
      await blocker.transaction(async (tx) => {
        await lockEmailEventErasure(tx, 'tenant-outbox');
        const dispatched = dispatch(send);
        let result: Awaited<typeof dispatched> | undefined;
        void dispatched.then((value) => { result = value; });
        await expect.poll(() => result, { timeout: 3000 }).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: fast }));
        const row = await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'deferred-send') });
        expect(row).toMatchObject({ status: 'queued', attempts: 1 });
        expect(Date.parse(row?.nextAttemptAt ?? '')).toBeGreaterThan(Date.parse(NOW));
      });
    } finally {
      await closeDb(blocker);
    }
    expect(await createEmailOutboxRepository(db).claimBatch({ now: '2026-07-21T12:01:00.000Z', limit: 20, attemptsCap: 5, runId: 'after-defer' }))
      .toMatchObject({ ok: true, value: [{ id: 'deferred-send', attempts: 1 }] });
  });

  it.each(['complaint', 'erasure'] as const)('serializes enqueue and prepare with %s', async (reason) => {
    const tenantId = 'tenant-outbox';
    const to = `serialized-${reason}@example.test`;
    const key = hmac.compute(tenantId, to);
    const delivery = transactionalRow(`serialized-send-${reason}`, to);
    const memberId = `serialized-member-${reason}`;
    if (reason === 'erasure') {
      await db.insert(user).values({ id: memberId, name: 'Member', email: to });
      await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: to, createdAt: NOW });
    }
    const enqueueInput = { ...transactionalRow(`serialized-enqueue-${reason}`, to), now: NOW, recipientSuppressionHmac: key };
    await db.insert(emailOutbox).values({ ...delivery, status: 'sending' });
    const blocker = createDb('node-postgres', dbUrl, { max: 1 });
    const repo = createEmailOutboxRepository(db);
    let enqueueing: ReturnType<typeof repo.enqueue> | undefined;
    let preparing: ReturnType<typeof repo.prepareSend> | undefined;
    try {
      await blocker.transaction(async (tx) => {
        await lockEmailSuppression(tx, tenantId, key);
        enqueueing = repo.enqueue(enqueueInput);
        preparing = repo.prepareSend(tenantId, { id: delivery.id, attempts: 0, recipientSuppressionHmac: key, now: NOW });
        await expect.poll(async () => (await tx.select({ pid: sql<number>`pid` }).from(sql`pg_locks`)
          .where(sql`locktype = 'advisory' and not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`)).length,
        { timeout: 1200, interval: 20 }).toBe(2);
        if (reason === 'complaint') {
          expect(await createSuppressionRepository(tx).record(tenantId, {
            id: crypto.randomUUID(), tenantId, email: null, emailHmac: key, reason,
            sourceRef: null, meta: null, createdAt: NOW, liftedAt: null, liftedBy: null,
          })).toBe(true);
        } else {
          const tombstone = memberTombstone(memberId);
          expect(await createMemberErasureRepository(tx, hmac).pseudonymize(tenantId, {
            memberId, deletedAt: NOW, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId,
            postAuthorDisplay: DELETED_MEMBER_DISPLAY,
          })).toMatchObject({ alreadyDeleted: false });
        }
      });
    } finally {
      await Promise.all([enqueueing, preparing]);
      await closeDb(blocker);
    }
    const suppressed = { ok: false, error: { code: 'suppressed', details: { reason } } };
    expect(await enqueueing).toMatchObject(suppressed);
    expect(await repo.enqueue(enqueueInput)).toMatchObject(suppressed);
    expect(await preparing).toEqual(ok('skipped'));
    await expectSkipped(delivery.id, reason);
    expect(await createEmailEventRepository(db).listByRef(tenantId, 'transactional', enqueueInput.id)).toHaveLength(1);
  });

  it('skips a tenant system email that is not M2M', async () => {
    const id = 'welcome-suppression';
    const to = 'welcome-suppression@example.test';
    const welcome = { kind: 'welcome-sign-in' as const, language: 'en', tenantName: 'Together', actionUrl: 'https://example.test/welcome', productType: 'course' as const };
    expect(await createEmailOutboxRepository(db).enqueue({ id, tenantId: 'tenant-outbox', to, payload: welcome, now: NOW })).toEqual(ok({ id }));
    await seedSuppression(to, 'complaint');
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    await expectSkipped(id, 'complaint');
  });

  it.each(['complaint', 'hard_bounce', 'erasure'] as const)('skips transactional mail when %s is recorded after enqueue', async (reason) => {
    const email = `${reason}@example.test`;
    const id = `dispatch-suppression-${reason}`;
    await db.insert(emailOutbox).values(transactionalRow(id, email.toUpperCase()));
    await seedSuppression(email, reason);

    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    await expectSkipped(id, reason);
    const [run] = (await createSchedulerRunRepository(db).listPage({ limit: 1 })).runs;
    expect(run).toMatchObject({ idle: false, totals: { sendsAttempted: 0, skipped: 1 } });
    expect(await createSchedulerRunRepository(db).getWithTenants(run?.id ?? '')).toMatchObject({
      tenants: [{ tenantId: 'tenant-outbox', batchSize: 1, skipped: 1, budgetUsed: 0 }],
    });
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['rejoin', 'backdated-rejoin', 'email-update'] as const)('skips a stale claim and sends fresh mail after %s', async (path) => {
    const tenantId = 'tenant-outbox';
    const to = `${path}@example.test`;
    const oldId = `old-${path}`;
    const freshId = `fresh-${path}`;
    const oldMemberId = `old-member-${path}`;
    const newMemberId = `new-member-${path}`;
    const queuedAt = '2026-07-21T11:00:00.000Z';
    const erasedAt = '2026-07-21T11:30:00.000Z';
    const outbox = createEmailOutboxRepository(db);
    const membersRepo = createMemberRepository(db, hmac);
    const createMember = (id: string, email: string, createdAt: string) => membersRepo.create(tenantId, memberSchema.parse({
      id, tenantId, userId: id, email, displayName: null, tags: [], marketingConsents: {},
      externalCustomerIds: {}, createdAt, deletedAt: null,
    }));
    await db.insert(user).values({ id: oldMemberId, name: 'Previous member', email: to });
    await createMember(oldMemberId, to, queuedAt);
    if (path === 'email-update') await createMember(newMemberId, 'previous-address@example.test', queuedAt);
    const recipientSuppressionHmac = hmac.compute(tenantId, to);
    expect(await outbox.enqueue({ ...transactionalRow(oldId, to), now: queuedAt, recipientSuppressionHmac })).toEqual(ok({ id: oldId }));
    expect(await outbox.claimBatch({ now: queuedAt, limit: 1, attemptsCap: 5, runId: 'abandoned' }))
      .toMatchObject({ ok: true, value: [{ id: oldId }] });
    const tombstone = memberTombstone(oldMemberId);
    expect(await createMemberErasureRepository(db, hmac).pseudonymize(tenantId, {
      memberId: oldMemberId, deletedAt: erasedAt, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).toMatchObject({ alreadyDeleted: false });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, oldId) })).toMatchObject({ status: 'sending' });
    const suppressionRepo = createSuppressionRepository(db);
    if (path === 'email-update') {
      expect(await membersRepo.updateEmail(tenantId, newMemberId, to)).toMatchObject({ email: to });
      expect(await suppressionRepo.findActive(tenantId, recipientSuppressionHmac)).toMatchObject({ reason: 'erasure' });
    } else {
      await createMember(newMemberId, to, path === 'rejoin' ? NOW : queuedAt);
      expect(await suppressionRepo.findActive(tenantId, recipientSuppressionHmac)).toBeNull();
    }
    expect(await outbox.enqueue({ ...transactionalRow(freshId, to), now: NOW, recipientSuppressionHmac })).toEqual(ok({ id: freshId }));
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to }));
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, freshId) })).toMatchObject({ status: 'sent' });
    await expectSkipped(oldId, 'erasure');
  });

  it('skips old mail against the latest import erasure when only manual suppression remains', async () => {
    const tenantId = 'tenant-outbox';
    const to = 'historical-erasure@example.test';
    const emailHmac = hmac.compute(tenantId, to);
    const old = transactionalRow('historical-old-mail', to);
    await db.insert(members).values({ id: 'historical-live', tenantId, userId: 'historical-live', email: to, createdAt: NOW });
    await seedSuppression(to, 'manual');
    await db.insert(erasedMemberImports).values([
      { memberId: 'earlier-erasure', tenantId, emailHmac, erasedAt: '2026-07-21T11:00:00.000Z' },
      { memberId: 'latest-erasure', tenantId, emailHmac, erasedAt: '2026-07-21T11:59:00.000Z' },
      { memberId: 'other-tenant-erasure', tenantId: 'other-outbox', emailHmac, erasedAt: NOW },
    ]);
    await db.insert(emailOutbox).values([
      { ...old, createdAt: '2026-07-21T11:30:00.000Z' },
      transactionalRow('historical-fresh-mail', to),
    ]);
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, 'historical-fresh-mail') })).toMatchObject({ status: 'sent' });
    await expectSkipped(old.id, 'erasure');
  });

  it('skips a timestamp tie with the newest lifted erasure and sends mail one microsecond later', async () => {
    const tenantId = 'tenant-outbox';
    const to = 'erasure-tie@example.test';
    const emailHmac = hmac.compute(tenantId, to);
    const boundary = '2026-07-21T11:59:00.000001Z';
    await db.insert(members).values({ id: 'tie-live', tenantId, userId: 'tie-live', email: to, createdAt: NOW });
    await db.insert(suppressions).values(['2026-07-21T11:00:00.000Z', boundary].map((createdAt) => ({
      id: `lifted-erasure-${createdAt}`, tenantId, emailHmac, reason: 'erasure' as const, createdAt, liftedAt: NOW,
    })));
    await db.insert(erasedMemberImports).values({ memberId: 'tie-import', tenantId, emailHmac, erasedAt: '2026-07-21T11:30:00.000Z' });
    const tied = transactionalRow('tied-mail', to);
    const fresh = transactionalRow('later-mail', to);
    await db.insert(emailOutbox).values([
      { ...tied, createdAt: boundary },
      { ...fresh, createdAt: '2026-07-21T11:59:00.000002Z' },
    ]);
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, fresh.id) })).toMatchObject({ status: 'sent' });
    await expectSkipped(tied.id, 'erasure');
  });

  it.each(['2026-07-21T13:59:00.000+02:00', AFTER])('sends fresh mail to a live member with recorded creation time %s', async (createdAt) => {
    const tenantId = 'tenant-outbox';
    const to = 'rejoined@example.test';
    const recipientSuppressionHmac = hmac.compute(tenantId, to);
    const outbox = createEmailOutboxRepository(db);
    const welcome = { kind: 'welcome-sign-in' as const, language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/sign-in', productType: 'course' as const };
    const shipment: EmailOutboxPayload = {
      kind: 'order-shipped', language: 'en', tenantName: 'Example', shipment: {
        orderNumber: 'new-order', items: ['Printed item'], delivery: { method: 'ship', pickupPoint: null, address: null },
        carrier: 'other', trackingNumber: 'tracking-number', trackingUrl: null,
      },
    };
    expect(await outbox.enqueue({ id: 'old-welcome', tenantId, to, payload: welcome, now: '2026-07-21T11:58:00.000Z' }))
      .toEqual(ok({ id: 'old-welcome' }));
    await seedSuppression(to, 'erasure', '2026-07-21T11:58:30.000Z');
    await db.insert(members).values({ id: 'rejoined', tenantId, userId: 'rejoined', email: to.toUpperCase(), createdAt });

    expect(await outbox.enqueue({ id: 'new-welcome', tenantId, to, payload: welcome, now: NOW })).toEqual(ok({ id: 'new-welcome' }));
    expect(await outbox.enqueue({ id: 'new-shipment', tenantId, to, payload: shipment, now: NOW })).toEqual(ok({ id: 'new-shipment' }));
    expect(await outbox.enqueue({ ...transactionalRow('new-api-message', to), now: NOW, recipientSuppressionHmac }))
      .toEqual(ok({ id: 'new-api-message' }));
    expect(await createSuppressionRepository(db).findActive(tenantId, recipientSuppressionHmac))
      .toMatchObject({ reason: 'erasure', liftedAt: null });

    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 3, sentCount: 3, failedCount: 0 }));
    const rows = await db.select({ id: emailOutbox.id }).from(emailOutbox).where(eq(emailOutbox.status, 'sent'));
    expect(rows.map(({ id }) => id).sort()).toEqual(['new-api-message', 'new-shipment', 'new-welcome']);
    await expectSkipped('old-welcome', 'erasure');
  });

  it.each(['complaint', 'hard_bounce', 'erasure'] as const)('blocks %s at enqueue and dispatch without an applicable live member', async (reason) => {
    const tenantId = 'tenant-outbox';
    const to = `member-block-${reason}@example.test`;
    await db.insert(members).values([
      { id: 'member-block', tenantId, userId: 'member-block', email: to, createdAt: NOW, deletedAt: reason === 'erasure' ? NOW : null },
      { id: 'other-member-block', tenantId: 'other-outbox', userId: 'other-member-block', email: to, createdAt: NOW },
    ]);
    await seedSuppression(to, reason);
    const queued = transactionalRow(`member-queued-${reason}`, to);
    expect(await createEmailOutboxRepository(db).enqueue({ ...queued, now: NOW, recipientSuppressionHmac: hmac.compute(tenantId, to) }))
      .toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason } } });
    await db.insert(emailOutbox).values(queued);
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    await expectSkipped(queued.id, reason);
  });

  it('checks suppression again for each claimed row before sending it', async () => {
    const first = 'first@example.test';
    const second = 'second@example.test';
    await db.insert(emailOutbox).values([
      { ...transactionalRow('first-claimed', first), nextAttemptAt: '2026-07-21T11:59:00.000Z' },
      transactionalRow('second-claimed', second),
    ]);
    const send = vi.fn<TransactionalEmailSender['send']>(async (message) => {
      if (message.to === first) await seedSuppression(second, 'complaint');
      return accept();
    });
    await dispatch(send);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: first }));
    await expectSkipped('second-claimed', 'complaint');
  });

  it('does not block transactional dispatch on an active marketing-only suppression', async () => {
    const email = 'manual@example.test';
    await db.insert(emailOutbox).values(transactionalRow('manual-suppression', email));
    await seedSuppression(email, 'manual');
    const send = vi.fn<TransactionalEmailSender['send']>(async () => accept());
    expect(await dispatch(send)).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email }));
  });
  it('atomically deduplicates concurrent notification enqueues and their queued events', async () => {
    const repo = createEmailOutboxRepository(db);
    const input = { id: 'notification:retry-1', tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW, onConflict: 'keep-existing' as const };
    const results = await Promise.all(Array.from({ length: 4 }, () => repo.enqueue(input)));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toHaveLength(1);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${input.id}:queued`))).toHaveLength(1);
    await db.update(emailOutbox).set({ status: 'sent', sentAt: NOW }).where(eq(emailOutbox.id, input.id));
    expect((await repo.enqueue(input)).ok).toBe(true);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toEqual([
      expect.objectContaining({ status: 'sent', to: input.to }),
    ]);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${input.id}:queued`))).toHaveLength(1);
  });

  it('keeps an existing message after recipient and payload changes only when explicitly requested', async () => {
    const repo = createEmailOutboxRepository(db);
    const input = { id: 'notification:context-change', tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW };
    expect((await repo.enqueue(input)).ok).toBe(true);
    await db.update(emailOutbox).set({ status: 'sent', sentAt: NOW }).where(eq(emailOutbox.id, input.id));
    const original = await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id));
    const changed = { ...input, to: 'changed@example.test', payload: { ...payload('https://example.test/changed'), language: 'pl' } };
    expect(await repo.enqueue(changed)).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await repo.enqueue({ ...changed, onConflict: 'keep-existing' })).toEqual(ok({ id: input.id }));
    expect(await repo.enqueue({ ...changed, tenantId: null, onConflict: 'keep-existing' }))
      .toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toEqual(original);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.refId, input.id))).toEqual([
      expect.objectContaining({ type: 'queued' }),
    ]);
  });

  it.each([
    { field: 'tenant', replacement: { tenantId: null } },
    { field: 'recipient', replacement: { to: 'another@example.test' } },
    { field: 'payload', replacement: { payload: payload('https://example.test/another') } },
    { field: 'source app', replacement: { sourceApp: 'another-app' } },
    { field: 'transport requirement', replacement: { tenantTransportRequired: true } },
  ])('rejects a conflicting $field without changing the existing message', async ({ field, replacement }) => {
    const repo = createEmailOutboxRepository(db);
    const input = { id: 'collision-' + field, tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW };
    expect((await repo.enqueue(input)).ok).toBe(true);
    expect(await repo.enqueue({ ...input, ...replacement })).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id)))
      .toEqual([expect.objectContaining({ tenantId: input.tenantId, to: input.to, payload: input.payload, sourceApp: null, tenantTransportRequired: false })]);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, input.id + ':queued'))).toHaveLength(1);
  });

  it('emits a typed member event when a transactional email is sent', async () => {
    await db.insert(members).values({
      id: 'member-email-sent',
      tenantId: 'tenant-outbox',
      userId: 'user-email-sent',
      email: 'email-sent@example.test',
      createdAt: NOW,
    });
    await enqueue('email-sent', NOW, 'tenant-outbox');
    const repo = createEmailOutboxRepository(db);
    await repo.claimBatch({ limit: 10, now: NOW, attemptsCap: 5, runId: 'run-email-sent' });
    await repo.markSent({
      id: 'email-sent', attempts: 0,
      sentAt: NOW,
      sesMessageId: 'ses-email-sent',
      transport: 'platform',
      runId: 'run-email-sent',
    });

    expect(await createMemberEventRepository(db).listForMember(
      'tenant-outbox',
      'member-email-sent',
    )).toContainEqual(expect.objectContaining({
      type: 'email-sent',
      payload: expect.objectContaining({
        sendId: 'email-sent',
        mailKind: 'transactional',
        source: 'magic-link',
        transport: 'platform',
      }),
    }));
  });

  it('records platform auth mail as redacted sent metadata', async () => {
    const token = 'auth-token-never-store';
    await db.insert(members).values({
      id: 'member-auth-log',
      tenantId: 'tenant-outbox',
      userId: 'user-auth-log',
      email: 'auth-log@example.test',
      createdAt: NOW,
    });

    const authSendLog = createPlatformAuthSendLog(db);
    expect(await authSendLog.queue({
      id: 'auth-log-send',
      tenantId: 'tenant-outbox',
      to: 'auth-log@example.test',
      kind: 'auth-magic-link',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-log-send',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: ok({ messageId: 'ses-auth-log', transport: 'platform' }),
    })).toEqual(ok(undefined));

    const [stored] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'auth-log-send'));
    expect(stored).toMatchObject({
      kind: 'auth-magic-link',
      status: 'sent',
      sesMessageId: 'ses-auth-log',
      transport: 'platform',
    });
    const serializedRow = JSON.stringify(stored);
    expect(serializedRow).not.toContain('http');
    expect(serializedRow).not.toContain(token);

    const page = await createEmailSendRepository(db).listPage('tenant-outbox', { limit: 10 });
    expect(page.sends).toContainEqual(expect.objectContaining({
      id: 'auth-log-send',
      source: 'auth-magic-link',
      sourceKind: 'auth-magic-link',
      subject: 'auth-magic-link',
      recipient: 'auth-log@example.test',
      status: 'sent',
      transport: 'platform',
    }));

    const events = await createEmailEventRepository(db).listByRef('tenant-outbox', 'transactional', 'auth-log-send');
    expect(events.map((event) => event.type)).toEqual(['queued', 'accepted']);
    for (const event of events) {
      const serializedPayload = JSON.stringify(event.meta);
      expect(serializedPayload).not.toContain('http');
      expect(serializedPayload).not.toContain(token);
    }

    const memberHistory = await createMemberEventRepository(db).listForMember('tenant-outbox', 'member-auth-log');
    expect(memberHistory).toContainEqual(expect.objectContaining({
      type: 'email-sent',
      payload: expect.objectContaining({
        sendId: 'auth-log-send',
        source: 'auth-magic-link',
        subject: 'auth-magic-link',
        transport: 'platform',
      }),
    }));
    expect(JSON.stringify(memberHistory)).not.toContain('http');
    expect(JSON.stringify(memberHistory)).not.toContain(token);

    expect(await authSendLog.queue({
      id: 'auth-log-failed',
      tenantId: 'tenant-outbox',
      to: 'auth-log@example.test',
      kind: 'auth-password-reset',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-log-failed',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: err(internal(`https://example.test/reset?token=${token}&code=123456`)),
    })).toEqual(ok(undefined));
    const [failed] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'auth-log-failed'));
    const failedEvents = await createEmailEventRepository(db).listByRef('tenant-outbox', 'transactional', 'auth-log-failed');
    expect(failed).toMatchObject({
      kind: 'auth-password-reset',
      status: 'failed',
      transport: 'platform',
      lastError: null,
      lastErrorCode: 'internal',
    });
    expect(failedEvents.map((event) => event.type)).toEqual(['queued', 'failed']);
    expect(JSON.stringify({ failed, failedEvents })).not.toContain('http');
    expect(JSON.stringify({ failed, failedEvents })).not.toContain(token);
    expect(JSON.stringify({ failed, failedEvents })).not.toContain('123456');
  });

  it('finalizes a reclaimed send when its member event already has an earlier sent time', async () => {
    const tenantId = 'tenant-outbox';
    const memberId = 'member-reclaimed';
    const sentAt = '2026-07-21T12:16:00.000Z';
    await db.insert(members).values({
      id: memberId, tenantId, userId: 'user-reclaimed',
      email: 'reclaimed@example.test', createdAt: NOW,
    });
    await enqueue('reclaimed', NOW, tenantId);
    const repository = createEmailOutboxRepository(db);
    const claim = { limit: 10, now: NOW, attemptsCap: 5, runId: 'run-reclaimed' };
    await repository.claimBatch(claim);
    await appendEmailSentMemberEvents(db, {
      tenantId, recipient: 'reclaimed@example.test', sendId: 'reclaimed',
      mailKind: 'transactional', subject: 'Original subject', source: 'magic-link',
      transport: 'platform', occurredAt: NOW,
    });
    const reclaimed = await repository.claimBatch({ ...claim, now: sentAt });
    expect(reclaimed).toMatchObject({ ok: true, value: [expect.objectContaining({ id: 'reclaimed' })] });
    expect(await repository.markSent({
      id: 'reclaimed', attempts: 1, sentAt, sesMessageId: 'ses-reclaimed',
      transport: 'platform', runId: 'run-reclaimed',
    })).toEqual(ok(true));
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'reclaimed'));
    expect(row).toMatchObject({ status: 'sent' });
    expect(new Date(row?.sentAt ?? '').toISOString()).toBe(sentAt);
    expect(await createMemberEventRepository(db).listForMember(tenantId, memberId)).toEqual([
      expect.objectContaining({ type: 'email-sent', occurredAt: NOW }),
    ]);
    expect(await repository.claimBatch({ ...claim, now: sentAt })).toEqual(ok([]));
  });

  it('atomically reserves only the remaining platform pool capacity', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 998,
      reserved: 0,
    });
    const pool = createPlatformTransactionalPool(db);

    const reservations = await Promise.all(
      Array.from({ length: 5 }, () => pool.reserve('tenant-outbox', 1000)),
    );

    expect(reservations.filter(Boolean)).toHaveLength(2);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 998, reserved: 2 });
    await Promise.all([pool.settle('tenant-outbox', true), pool.settle('tenant-outbox', false)]);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 999, reserved: 0 });
  });

  it('counts cap-exempt sends past the platform limit without a reservation', async () => {
    const pool = createPlatformTransactionalPool(db);

    await pool.recordCapExemptSend('tenant-outbox');
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1, reserved: 0 });

    await db.update(tenantTransactionalEmailPools)
      .set({ sent: 1000 })
      .where(eq(tenantTransactionalEmailPools.tenantId, 'tenant-outbox'));
    await pool.recordCapExemptSend('tenant-outbox');

    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1001, reserved: 0 });
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(false);
  });

  it('reclaims platform reservations abandoned by a crashed dispatcher', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 999,
      reserved: 1,
      reservedAt: new Date(Date.now() - 16 * 60 * 1000).toISOString(),
    });
    const pool = createPlatformTransactionalPool(db);

    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 999, reserved: 0 });
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(true);
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(false);
  });

  it('keeps an abandoned reservation ageing while later sends reserve and settle', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 0,
      reserved: 1,
      reservedAt: new Date(Date.now() - 14 * 60 * 1000).toISOString(),
    });
    const pool = createPlatformTransactionalPool(db);

    expect(await pool.reserve('tenant-outbox', 1000)).toBe(true);
    await pool.settle('tenant-outbox', true);

    const [row] = await db.select({
      stillAgeing: sql<boolean>`${tenantTransactionalEmailPools.reservedAt} < now() - interval '13 minutes'`,
    }).from(tenantTransactionalEmailPools)
      .where(eq(tenantTransactionalEmailPools.tenantId, 'tenant-outbox'));

    expect(row?.stillAgeing).toBe(true);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1, reserved: 1 });
  });

  it('rolls member, grant, and outbox writes back together', async () => {
    const member: Member = { id: 'member-rollback', tenantId: 'tenant-outbox', userId: 'user-rollback', email: 'rollback@example.test', displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: NOW, deletedAt: null, bannedAt: null, bannedReason: null, bannedByUserId: null, dmOptOutAt: null };
    const grant: ProductGrant = {
      mode: 'live', id: 'grant-rollback', tenantId: 'tenant-outbox', memberId: member.id, productId: 'product-outbox', source: 'manual', startsAt: NOW, expiresAt: null, legacyId: null, createdAt: NOW };
    const result = await createEnrollmentTransactionPort(db).run(async (transaction) => {
      await transaction.members.create('tenant-outbox', member);
      await transaction.grants.createGrant('tenant-outbox', grant);
      await transaction.emailOutbox.enqueue({ id: 'email-rollback', tenantId: 'tenant-outbox', to: member.email, payload: payload(), now: NOW });
      return err(internal('forced rollback'));
    });
    expect(result).toEqual(err(internal('forced rollback')));
    expect(await db.select().from(members).where(eq(members.id, member.id))).toEqual([]);
    expect(await db.select().from(productGrants).where(eq(productGrants.id, grant.id))).toEqual([]);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'email-rollback'))).toEqual([]);
  });

  it('reclaims stale sending rows without touching fresh leases or exceeding the attempts cap', async () => {
    await Promise.all([
      enqueue('stale-sending'),
      enqueue('fresh-sending'),
      enqueue('exhausted-sending', NOW, 'tenant-outbox'),
    ]);
    const staleAt = new Date(Date.parse(NOW) - 16 * 60 * 1000).toISOString();
    await db
      .update(emailOutbox)
      .set({ status: 'sending', nextAttemptAt: staleAt })
      .where(eq(emailOutbox.id, 'stale-sending'));
    await db
      .update(emailOutbox)
      .set({ status: 'sending', nextAttemptAt: NOW })
      .where(eq(emailOutbox.id, 'fresh-sending'));
    await db
      .update(emailOutbox)
      .set({ status: 'sending', attempts: 2, nextAttemptAt: staleAt })
      .where(eq(emailOutbox.id, 'exhausted-sending'));

    const sent: string[] = [];
    const result = await dispatchEmailBatch({
      emailOutbox: createEmailOutboxRepository(db, 3),
      events: createEmailEventRepository(db),
      hmac,
      email: {
        send: async (message) => {
          sent.push(message.to);
          return ok({ messageId: message.to, transport: 'platform' as const });
        },
      },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });

    expect(result).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(sent).toEqual(['stale-sending@example.test']);
    const rows = await db.select().from(emailOutbox);
    expect(rows.find((row) => row.id === 'stale-sending')).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
    const fresh = rows.find((row) => row.id === 'fresh-sending');
    expect(fresh).toMatchObject({
      status: 'sending',
      attempts: 0,
    });
    expect(new Date(fresh?.nextAttemptAt ?? '').toISOString()).toBe(NOW);
    expect(rows.find((row) => row.id === 'exhausted-sending')).toMatchObject({
      status: 'failed',
      attempts: 3,
    });
    await expect(
      createEmailOutboxRepository(db, 3).hasPendingForTenant?.('tenant-outbox'),
    ).resolves.toBe(false);
  });

  it('excludes redacted auth rows from marketing dispatcher claims and tenant pending checks', async () => {
    const authSendLog = createPlatformAuthSendLog(db);
    expect(await authSendLog.queue({
      id: 'auth-queued',
      tenantId: 'tenant-outbox',
      to: 'auth-queued@example.test',
      kind: 'auth-magic-link',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.queue({
      id: 'auth-failed',
      tenantId: 'tenant-outbox',
      to: 'auth-failed@example.test',
      kind: 'auth-password-reset',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-failed',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: err(internal('platform transport failed')),
    })).toEqual(ok(undefined));

    const repository = createEmailOutboxRepository(db);
    await expect(repository.hasPendingForTenant?.('tenant-outbox')).resolves.toBe(false);

    await enqueue('regular-pending', NOW, 'tenant-outbox');
    await expect(repository.hasPendingForTenant?.('tenant-outbox')).resolves.toBe(true);

    const sent: string[] = [];
    const result = await dispatchEmailBatch({
      emailOutbox: repository,
      events: createEmailEventRepository(db),
      hmac,
      email: {
        send: async (message) => {
          sent.push(message.to);
          return ok({ messageId: message.to, transport: 'platform' as const });
        },
      },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });

    expect(result).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(sent).toEqual(['regular-pending@example.test']);
    expect(await repository.hasPendingForTenant?.('tenant-outbox')).toBe(false);

    const rows = await db.select().from(emailOutbox);
    expect(rows.find((row) => row.id === 'auth-queued')).toMatchObject({
      status: 'queued',
      attempts: 1,
      transport: 'platform',
    });
    expect(rows.find((row) => row.id === 'auth-failed')).toMatchObject({
      status: 'failed',
      attempts: 1,
      transport: 'platform',
    });
    expect(rows.find((row) => row.id === 'regular-pending')).toMatchObject({
      status: 'sent',
      attempts: 0,
    });
  });

  it('never sends a row twice when dispatchers race', async () => {
    await enqueue('race-one');
    const sent: string[] = [];
    const deps = {
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      hmac,
      email: { send: async (message: { to: string }) => { sent.push(message.to); return ok({ messageId: message.to, transport: 'platform' as const }); } },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    };
    await Promise.all([dispatchEmailBatch(deps), dispatchEmailBatch(deps)]);
    expect(sent.filter((to) => to === 'race-one@example.test')).toHaveLength(1);
  });

  it('limits a claim to the configured batch size', async () => {
    await Promise.all(Array.from({ length: 5 }, (_, index) => enqueue(`rate-${String(index)}`)));
    const result = await dispatchEmailBatch({
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      hmac,
      email: { send: async (message: { to: string }) => ok({ messageId: message.to, transport: 'platform' as const }) },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 2,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });
    expect(result).toEqual(ok({ attemptsMade: 2, sentCount: 2, failedCount: 0 }));
  });

  it('backs off exponentially and logs a terminal failure at the attempts cap', async () => {
    const id = 'terminal-failure';
    await enqueue(id);
    let now = NOW;
    const logger = { error: vi.fn() };
    const deps = {
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      hmac,
      email: { send: async () => err(internal('sender unavailable')) },
      clock: { nowIso: () => now },
      logger,
      batchSize: 1,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    };
    const nextTimes: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await dispatchEmailBatch(deps);
      const row = (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
      expect(row).toBeDefined();
      nextTimes.push(row?.nextAttemptAt ?? '');
      now = row === undefined ? now : new Date(row.nextAttemptAt).toISOString();
    }
    expect(Date.parse(nextTimes[1] ?? '') - Date.parse(nextTimes[0] ?? '')).toBe(2000);
    const row = (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
    expect(row).toMatchObject({ status: 'failed', attempts: 3, lastError: 'sender unavailable' });
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
