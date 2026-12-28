import { and, eq, inArray, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import * as emailDomain from '#core/domain/email-outbox.js';

import { AUTH_BEARING_EMAIL_KINDS, REDACTED_AUTH_EMAIL_KINDS, EMAIL_TERMINAL_NEXT_ATTEMPT, EMAIL_USEFUL_AGE_MS_BY_KIND, emailOutboxPayloadSchema, emailSendError, err, internal, ok, type EmailOutboxPayload, type EmailSendFailure, type TransactionalEmailTransport } from '#core/domain/index.js';
import { emailDeadline } from '#core/server/usecases/email-outbox-policy.js';
import type { EmailPort, TransactionalEmailSender } from '#core/server/ports.js';
import { createLayeredTransactionalEmailSender } from '#core/server/usecases/layered-transactional-email.js';
import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { dispatchEmailBatch } from '#core/server/usecases/dispatch-email-batch.js';
import { InMemoryEmailEventRepository, InMemoryEmailOutboxRepository, InMemorySchedulerRunRepository } from '#core/server/testing/marketing-fakes.js';
import { transactionalEmailMessagesEn } from '#core/domain/transactional-email.en.js';
import { transactionalEmailMessagesPl } from '#core/domain/transactional-email.pl.js';
import { smtpSendFailure } from '#adapters/email/send-failure.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import { emailEvents, emailOutbox, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const queries: string[] = [];
let captureUpdate: ((query: string, params: unknown[]) => void) | undefined;
const NOW = '2026-09-09T10:00:00.000Z';
const payload: EmailOutboxPayload = { kind: 'm2m-transactional', subject: 'Receipt', text: 'Your order was accepted.' };
const purchase = (language: 'en' | 'pl'): EmailOutboxPayload => ({ kind: 'welcome-sign-in', language, tenantName: 'Example',
  actionUrl: 'https://example.test/magic?token=expired', tokenIssuedAt: NOW, productType: 'course', purchase: {
    orderNumber: 'order-1', verificationUrl: 'https://example.test/orders/order-1', qrImageUrl: 'https://example.test/qr/order-1',
    lines: [{ name: 'Course', grossCents: 100, vatRate: 23 }], currency: 'USD', totalCents: 100, signInPageUrl: 'https://example.test/login',
  } });
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
beforeAll(async () => {
  database = await createTestDatabase('together_provider_retry_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together', undefined, { logQuery: (query, params) => { queries.push(query); if (query.startsWith('update "email_outbox"')) captureUpdate?.(query, params); } });
  await database.db.insert(tenants).values([{ id: 'retry-a', slug: 'retry-a', name: 'Example A', createdAt: NOW }, { id: 'retry-b', slug: 'retry-b', name: 'Example B', createdAt: NOW }]);
}, 60_000);
afterAll(async () => { await database.close(); });
beforeEach(async () => { await database.db.delete(emailOutbox); await database.db.delete(emailEvents); });

type StoredState = { transport: TransactionalEmailTransport | null; status: 'queued' | 'sending' | 'sent' | 'failed'; attempts: number; cleanThroughAttempt: number | null; nextAttemptAt: string };
const harness = async (repository: 'memory' | 'postgres', options: { payload?: EmailOutboxPayload; failures?: EmailSendFailure[]; attemptsCap?: number } = {}) => {
  const id = `retry-${String(++sequence)}`;
  const memoryEvents = new InMemoryEmailEventRepository();
  const events = repository === 'memory' ? memoryEvents : createEmailEventRepository(database.db);
  const memory = new InMemoryEmailOutboxRepository(memoryEvents);
  const outbox = repository === 'memory' ? memory : createEmailOutboxRepository(database.db);
  const runs = repository === 'memory' ? new InMemorySchedulerRunRepository() : createSchedulerRunRepository(database.db);
  let now = Date.parse(NOW);
  const logger = { error: vi.fn<(message: string) => void>() };
  let calls = 0;
  const send = vi.fn<TransactionalEmailSender['send']>(async () => {
    const failure = options.failures?.[calls++];
    return failure === undefined ? ok({ messageId: `accepted-${id}`, transport: 'tenant-ses' }) : err({
      ...emailSendError(internal('Provider refusal'), failure), details: { transport: 'tenant-ses' },
    });
  });
  expect((await outbox.enqueue({ id, tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'recipient@example.test', payload: options.payload ?? payload, now: NOW })).ok).toBe(true);
  const deps = { emailOutbox: outbox, events, runs, email: { send }, clock: { nowIso: () => new Date(now).toISOString() },
    ids: { nextId: () => `event-${String(++sequence)}` }, logger, batchSize: 1, attemptsCap: options.attemptsCap ?? 5,
    backoffBaseMs: 1000, backoffCapMs: 900_000, trigger: 'manual' as const };
  const stateOf = async (rowId: string) => {
    if (repository === 'memory') {
      const row = memory.items.find((item) => item.id === rowId);
      if (row === undefined) throw new Error('Missing outbox row');
      return { ...row, cleanThroughAttempt: row.cleanThroughAttempt ?? null };
    }
    const [row] = await database.db.select().from(emailOutbox).where(eq(emailOutbox.id, rowId));
    if (row === undefined) throw new Error('Missing outbox row');
    return { ...row, nextAttemptAt: new Date(row.nextAttemptAt).toISOString() };
  };
  const state = () => stateOf(id);
  const mutate = async (values: Partial<StoredState>, rowId = id) => {
    if (repository === 'memory') {
      const row = memory.items.find((item) => item.id === rowId);
      if (row === undefined) throw new Error('Missing outbox row');
      Object.assign(row, values);
    } else await database.db.update(emailOutbox).set(values).where(eq(emailOutbox.id, rowId));
  };
  return { id, deps, events, outbox, send, state, stateOf, mutate, logger, memory, setNow: (value: number) => { now = value; },
    dispatch: () => dispatchEmailBatch(deps), due: async () => { now = Date.parse((await state()).nextAttemptAt); } };
};

const enqueueSibling = async (run: Awaited<ReturnType<typeof harness>>, input: { required: boolean; suffix?: string; consent?: boolean }) => {
  const id = `${run.id}-${input.suffix ?? 'sibling'}`;
  expect((await run.outbox.enqueue({ id, tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'another@example.test',
    payload: input.consent ? { kind: 'marketing-consent-confirmation', language: 'en', wording: 'Updates', confirmationUrl: 'https://example.test/confirm' } : payload,
    tenantTransportRequired: input.required, now: NOW })).ok).toBe(true);
  return id;
};

const rate: EmailSendFailure = { kind: 'retry_later', reason: 'rate', scope: 'account' };
const platformPort = () => ({
  send: vi.fn<EmailPort['send']>(async () => ok({ messageId: crypto.randomUUID() })),
  healthcheck: async () => ok({ healthy: true as const }),
  test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
} satisfies EmailPort);
const poolFixture = () => ({
  usage: async () => ({ sent: 0, reserved: 0 }), reserve: vi.fn(async () => true),
  settle: vi.fn(async () => undefined), recordCapExemptSend: vi.fn(async () => undefined),
});
const enqueueTransportSiblings = async (run: Awaited<ReturnType<typeof harness>>) => {
  const ordinaryId = `${run.id}-01-ordinary`;
  const authPayloads: EmailOutboxPayload[] = [
    { kind: 'welcome-sign-in', language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/start', productType: 'course' },
    { kind: 'reset-password', language: 'en', actionUrl: 'https://example.test/reset' },
    { kind: 'verify-email', language: 'en', actionUrl: 'https://example.test/verify' },
    { kind: 'magic-link', language: 'en', tenantName: 'Example', url: 'https://example.test/magic' },
    purchase('en'),
  ];
  const authIds = authPayloads.map((_payload, index) => `${run.id}-auth-${String(index)}`);
  for (const [index, queuedPayload] of [payload, ...authPayloads].entries()) {
    const id = index === 0 ? ordinaryId : authIds[index - 1];
    if (id === undefined) throw new Error('Missing fixture id');
    expect((await run.outbox.enqueue({ id, tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'recipient@example.test', payload: queuedPayload, now: NOW })).ok).toBe(true);
  }
  return { ordinaryId, authIds };
};

describe('set-based provider route deferral', () => {
  it('executes the locking subquery once with stale statistics and 300,000 older foreign rows', async () => {
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      await client.query('alter table email_outbox set (autovacuum_enabled = false)');
      await client.query(`insert into email_outbox (id, tenant_id, kind, "to", payload, next_attempt_at, created_at)
        select 'older-' || n, 'retry-b', 'm2m-transactional', 'recipient@example.test', $1::jsonb, $2::timestamptz, $2::timestamptz - interval '7 days'
        from generate_series(1, 300000) n`, [JSON.stringify(payload), NOW]);
      await client.query('analyze email_outbox');
      await client.query(`insert into email_outbox (id, tenant_id, kind, "to", payload, next_attempt_at, created_at)
        select 'stale-' || n, 'retry-a', 'm2m-transactional', 'recipient@example.test', $1::jsonb, $2::timestamptz, $2::timestamptz
        from generate_series(1, 10000) n`, [JSON.stringify(payload), NOW]);
      let statement: { text: string; values: unknown[] } | undefined;
      captureUpdate = (text, values) => { statement = { text, values }; throw new Error('Statement captured'); };
      await expect(createEmailOutboxRepository(database.db).deferTenant('retry-a', { now: NOW, nextAttemptAt: '2026-09-09T11:00:00.000Z', attemptsCap: 5 })).rejects.toThrow();
      captureUpdate = undefined;
      if (statement === undefined) throw new Error('Missing deferral statement');
      await client.query('begin');
      type PlanNode = { 'Node Type': string; 'Actual Loops': number; Plans?: PlanNode[] };
      const explained = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode; 'Execution Time': number }] }>(`explain (analyze, format json) ${statement.text}`, statement.values);
      const plan = explained.rows[0]?.['QUERY PLAN'][0];
      if (plan === undefined) throw new Error('Missing execution plan');
      const lockingLoops: number[] = [];
      const visit = (node: PlanNode): void => {
        if (node['Node Type'] === 'LockRows') lockingLoops.push(node['Actual Loops']);
        node.Plans?.forEach(visit);
      };
      visit(plan.Plan);
      process.stdout.write(`route-deferral stale statistics: execution=${String(plan['Execution Time'])}ms locking-loops=${JSON.stringify(lockingLoops)}\n`);
      const updated = await client.query<{ count: number }>(`select count(*)::integer as count from email_outbox where tenant_id = 'retry-a' and next_attempt_at = '2026-09-09T11:00:00.000Z'`);
      expect(updated.rows).toEqual([{ count: 10000 }]);
      expect(lockingLoops).toEqual([1]);
    } finally {
      captureUpdate = undefined;
      await client.query('rollback');
      await client.query('alter table email_outbox reset (autovacuum_enabled)');
      await client.end();
    }
  }, 240_000);

  it('preserves every row exactly as the previous IN-subquery update', async () => {
    const base = { tenantId: 'retry-a', kind: 'm2m-transactional', to: 'recipient@example.test', payload,
      nextAttemptAt: NOW, createdAt: new Date(Date.parse(NOW) - 22.5 * 3_600_000).toISOString() };
    await database.db.insert(emailOutbox).values([
      { ...base, id: 'same-queued', attempts: 8, cleanThroughAttempt: 8 },
      { ...base, id: 'same-legacy', status: 'failed', attempts: 2, cleanThroughAttempt: 2 },
      { ...base, id: 'same-consent', kind: 'marketing-consent-confirmation', payload: { kind: 'marketing-consent-confirmation' } },
      { ...base, id: 'same-required', tenantTransportRequired: true },
      { ...base, id: 'same-auth', kind: 'magic-link' },
      { ...base, id: 'same-expired', createdAt: '2026-09-07T10:00:00.000Z' },
      { ...base, id: 'same-sending', status: 'sending' },
      { ...base, id: 'same-foreign', tenantId: 'retry-b' },
      { ...base, id: 'same-unknown', kind: 'unlisted-kind' },
    ]);
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      let statement: { text: string; values: unknown[] } | undefined;
      captureUpdate = (text, values) => { statement = { text, values }; throw new Error('Statement captured'); };
      await expect(createEmailOutboxRepository(database.db).deferTenant('retry-a', { now: NOW, nextAttemptAt: '2026-09-09T11:00:00.000Z', attemptsCap: 5, tenantTransportRequired: false })).rejects.toThrow();
      captureUpdate = undefined;
      if (statement === undefined) throw new Error('Missing deferral statement');
      const age = sql`case ${sql.join(Object.entries(EMAIL_USEFUL_AGE_MS_BY_KIND).map(([kind, milliseconds]) => sql`when ${emailOutbox.kind} = ${kind} then ${milliseconds}::double precision`), sql` `)} end`;
      const deadline = sql`${emailOutbox.createdAt} + (${age} * interval '1 millisecond')`;
      const due = database.db.select({ id: emailOutbox.id }).from(emailOutbox).where(and(
        eq(emailOutbox.tenantId, 'retry-a'), lte(emailOutbox.nextAttemptAt, NOW), lt(emailOutbox.attempts, 2_147_483_647),
        notInArray(emailOutbox.kind, REDACTED_AUTH_EMAIL_KINDS), notInArray(emailOutbox.kind, AUTH_BEARING_EMAIL_KINDS),
        sql`${deadline} > ${NOW}::timestamptz`, eq(emailOutbox.tenantTransportRequired, false),
        or(eq(emailOutbox.status, 'queued'), and(eq(emailOutbox.status, 'failed'), lt(emailOutbox.attempts, 5), lt(emailOutbox.nextAttemptAt, EMAIL_TERMINAL_NEXT_ATTEMPT))),
      )).for('update', { skipLocked: true });
      const previous = database.db.update(emailOutbox).set({
        nextAttemptAt: sql`least(${'2026-09-09T11:00:00.000Z'}::timestamptz, ${deadline})`, status: 'queued',
        cleanThroughAttempt: sql`case when ${emailOutbox.status} = 'failed' then null else ${emailOutbox.cleanThroughAttempt} end`,
      }).where(and(eq(emailOutbox.tenantId, 'retry-a'), inArray(emailOutbox.id, due))).toSQL();
      await client.query('begin');
      await client.query(statement.text, statement.values);
      const actual = await client.query('select * from email_outbox order by id');
      await client.query('rollback');
      await client.query('begin');
      await client.query(previous.sql, previous.params);
      const reference = await client.query('select * from email_outbox order by id');
      expect(actual.rows).toEqual(reference.rows);
    } finally {
      captureUpdate = undefined;
      await client.query('rollback');
      await client.end();
    }
  });

  it('uses a constant number of statements for 10,000 rows without selecting payloads', async () => {
    await database.db.execute(sql`insert into email_outbox (id, tenant_id, kind, "to", payload, next_attempt_at, created_at)
      select 'bulk-' || n, 'retry-a', 'm2m-transactional', 'recipient@example.test', ${JSON.stringify(payload)}::jsonb, ${NOW}::timestamptz, ${NOW}::timestamptz
      from generate_series(1, 10000) n`);
    queries.length = 0;
    await createEmailOutboxRepository(database.db).deferTenant('retry-a', { now: NOW, nextAttemptAt: '2026-09-09T11:00:00.000Z', attemptsCap: 5 });
    const statements = [...queries];
    expect(statements).toHaveLength(1);
    expect(statements.filter((query) => query.startsWith('update'))).toHaveLength(1);
    expect(statements.some((query) => /select[^;]*"payload"/i.test(query))).toBe(false);
    const [count] = await database.db.select({ value: sql<number>`count(*)::integer` }).from(emailOutbox).where(eq(emailOutbox.nextAttemptAt, '2026-09-09T11:00:00.000Z'));
    expect(count?.value).toBe(10000);
  }, 60_000);

  it.each(emailOutboxPayloadSchema.options.map((option) => option.shape.kind.value).filter((kind) => !AUTH_BEARING_EMAIL_KINDS.includes(kind)))(
    'matches emailDeadline for deferrable kind %s', async (kind) => {
      const fixture = kind === 'm2m-transactional' ? payload : emailOutboxPayloadSchema.parse({ kind,
        language: 'en', tenantName: 'Example', lessonName: 'Lesson', authorDisplay: 'Author', snippet: 'Update', url: 'https://example.test/update',
        spaceName: 'Space', senderDisplay: 'Sender', productTitle: 'Product', accessEndsAt: NOW, billingPortalUrl: null, offerUrl: 'https://example.test/offer',
        shipment: { orderNumber: 'order-1', items: ['Product'], delivery: { method: 'Shipping', pickupPoint: null, address: null }, carrier: 'inpost', trackingNumber: '1234', trackingUrl: 'https://example.test/tracking' },
        memberEmail: 'member@example.test', memberDisplay: 'Member', subject: 'Subject', body: 'Body', requestedAt: NOW, dueAt: NOW, panelUrl: 'https://example.test/panel',
        status: 'warn', hardBounceRate: null, complaintRate: null, windowStart: NOW, windowEnd: NOW, dashboardUrl: 'https://example.test/dashboard',
        orderId: 'order-1', buyerEmail: 'buyer@example.test', amountCents: 100, currency: 'USD', productTitles: ['Product'], orderUrl: 'https://example.test/order', shopUrl: 'https://example.test/shop',
        alert: 'retrying', error: 'Unavailable', available: 1, threshold: null, oversold: false, studioUrl: 'https://example.test/studio', wording: 'Updates', confirmationUrl: 'https://example.test/confirm',
      });
      const run = await harness('postgres', { payload: fixture });
      await run.outbox.deferTenant('retry-a', { now: NOW, nextAttemptAt: '2026-09-11T10:00:00.000Z', attemptsCap: 5 });
      expect(Date.parse((await run.state()).nextAttemptAt)).toBe(emailDeadline({ createdAt: NOW }, fixture, NOW));
    },
  );
});

describe.each(['memory', 'postgres'] as const)('service provider retry policy (%s)', (repository) => {
  it('finds a statement timeout in the Drizzle cause chain without logging personal text', async () => {
    const run = await harness(repository);
    const cause = new Error('Failed query with recipient@example.test token=private', {
      cause: new Error('Database operation failed', { cause: new Error('canceling statement due to statement timeout') }),
    });
    run.send.mockRejectedValue(cause);
    await expect(run.dispatch()).rejects.toBe(cause);
    expect(run.logger.error).toHaveBeenCalledWith('[email-outbox] infrastructure failure operation=send code=internal diagnostic=canceling statement due to statement timeout');
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('token=private');
  });

  it.each(['start', 'finalize'] as const)('logs scheduler %s failures with their own operation', async (method) => {
    const run = await harness(repository);
    const cause = new Error('Scheduler unavailable recipient@example.test', { cause: new Error('Connection terminated unexpectedly') });
    vi.spyOn(run.deps.runs, method).mockRejectedValue(cause);
    await expect(run.dispatch()).rejects.toBe(cause);
    expect(run.logger.error).toHaveBeenCalledWith(`[email-outbox] infrastructure failure operation=run-${method} code=internal diagnostic=Connection terminated unexpectedly`);
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
  });

  it('labels an initial render exception as render rather than claim', async () => {
    const run = await harness(repository);
    const cause = new Error('Renderer unavailable recipient@example.test');
    const render = vi.spyOn(emailDomain, 'renderEmailOutboxPayload').mockImplementation(() => { throw cause; });
    try {
      await expect(run.dispatch()).rejects.toBe(cause);
      expect(run.logger.error).toHaveBeenCalledWith('[email-outbox] infrastructure failure operation=render code=internal diagnostic=Unexpected infrastructure error');
      expect(run.send).not.toHaveBeenCalled();
      expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
    } finally { render.mockRestore(); }
  });

  it.each(['markSent', 'markFailed'] as const)('counts the send when %s settlement fails or throws', async (method) => {
    for (const mode of ['returned', 'thrown'] as const) {
      const run = await harness(repository, { failures: method === 'markFailed' ? [rate] : [] });
      const finalize = vi.spyOn(run.deps.runs, 'finalize');
      const settle = vi.spyOn(run.outbox, method);
      if (mode === 'thrown') settle.mockRejectedValue(new Error('Settlement unavailable'));
      else settle.mockResolvedValue(err(internal('Settlement unavailable')));
      if (mode === 'thrown') await expect(run.dispatch()).rejects.toThrow('Settlement unavailable');
      else expect(await run.dispatch()).toMatchObject({ ok: false });
      expect(run.send).toHaveBeenCalledTimes(1);
      expect(finalize.mock.calls[0]?.[1]).toMatchObject({ idle: false, totals: { sendsAttempted: 1, failed: 0 }, tenants: [{ batchSize: 1, failed: 0 }] });
    }
  });

  it('logs a safe diagnostic before a thrown infrastructure error reaches its caller', async () => {
    const run = await harness(repository);
    run.send.mockRejectedValue(new Error('Connection terminated unexpectedly\nparams: recipient@example.test token=private'));
    await expect(run.dispatch()).rejects.toThrow('Connection terminated unexpectedly');
    expect(run.logger.error).toHaveBeenCalledWith(expect.stringContaining('Connection terminated unexpectedly'));
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('token=private');
  });

  it('allows repeated invalid-payload deferrals only until useful age and terminates the next claim', async () => {
    const run = await harness(repository);
    if (repository === 'memory') {
      const row = run.memory.items.find((item) => item.id === run.id);
      if (row === undefined) throw new Error('Missing fixture');
      row.payload = { kind: 'm2m-transactional' };
    } else await database.db.update(emailOutbox).set({ payload: { kind: 'm2m-transactional' } }).where(eq(emailOutbox.id, run.id));
    const later = new Date(Date.parse(NOW) + 60_000).toISOString();
    await run.outbox.deferTenant('retry-a', { now: NOW, nextAttemptAt: later, attemptsCap: 5 });
    expect((await run.state()).nextAttemptAt).toBe(later);
    const deadline = '2026-09-10T10:00:00.000Z';
    await run.outbox.deferTenant('retry-a', { now: later, nextAttemptAt: '2026-09-11T10:00:00.000Z', attemptsCap: 5 });
    expect((await run.state()).nextAttemptAt).toBe(deadline);
    await run.outbox.deferTenant('retry-a', { now: deadline, nextAttemptAt: '2026-09-11T10:00:00.000Z', attemptsCap: 5 });
    expect((await run.state()).nextAttemptAt).toBe(deadline);
    run.setNow(Date.parse(deadline));
    expect(await run.dispatch()).toMatchObject({ ok: true, value: { failedCount: 1 } });
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 1 });
    expect(run.send).not.toHaveBeenCalled();
  });

  it.each(['returned', 'thrown'] as const)('keeps a %s infrastructure failure out of personal scheduler telemetry', async (mode) => {
    const run = await harness(repository);
    const finalize = vi.spyOn(run.deps.runs, 'finalize');
    const text = 'Provider failed recipient@example.test token=private';
    if (mode === 'thrown') {
      run.send.mockRejectedValue(new Error(text));
      await expect(run.dispatch()).rejects.toThrow(text);
    } else {
      vi.spyOn(run.outbox, 'claimBatch').mockResolvedValue(err(internal(text)));
      expect(await run.dispatch()).toMatchObject({ ok: false, error: { message: text } });
    }
    expect(finalize.mock.calls[0]?.[1].error).toBe('internal');
    expect(JSON.stringify(finalize.mock.calls)).not.toContain('recipient@example.test');
    expect(JSON.stringify(finalize.mock.calls)).not.toContain('token=private');
    if (mode === 'thrown') expect(run.logger.error).toHaveBeenCalledWith(expect.stringContaining('operation=send'));
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('token=private');
  });

  it('prioritizes exhausted recovered leases over an older queued cap sweep', async () => {
    const run = await harness(repository);
    const older = '000-capped';
    await run.outbox.enqueue({ id: older, tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'recipient@example.test', payload, now: NOW });
    await run.mutate({ attempts: 5, cleanThroughAttempt: null }, older);
    await run.mutate({ status: 'sending', attempts: 4, cleanThroughAttempt: null, nextAttemptAt: new Date(Date.parse(NOW) - 960_000).toISOString() });
    await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'lower-cap' });
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 5 });
    expect(await run.stateOf(older)).toMatchObject({ status: 'queued', attempts: 5 });
  });

  it('settles every recovered exhausted lease even when the claim limit is one', async () => {
    const run = await harness(repository);
    const sibling = await enqueueSibling(run, { required: false });
    const stale = new Date(Date.parse(NOW) - 960_000).toISOString();
    for (const id of [run.id, sibling]) await run.mutate({ status: 'sending', attempts: 4, cleanThroughAttempt: null, nextAttemptAt: stale }, id);
    await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'lower-cap' });
    const rows = await Promise.all([run.state(), run.stateOf(sibling)]);
    expect(rows.filter((row) => row.status === 'queued')).toHaveLength(0);
    expect(rows.filter((row) => row.status === 'failed')).toHaveLength(1);
    const ended = rows.find((row) => row.status === 'failed');
    expect(ended).toMatchObject({ attempts: 5 });
    const later = await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 10, runId: 'higher-cap' });
    expect(later).toMatchObject({ ok: true });
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 5 });
  });

  it('ignores a stale quota refusal after a newer claim already succeeded', async () => {
    const run = await harness(repository);
    const sibling = await enqueueSibling(run, { required: false });
    const finalize = vi.spyOn(run.deps.runs, 'finalize');
    run.send.mockImplementation(async () => {
      const later = new Date(Date.parse(NOW) + 960_000).toISOString(); run.setNow(Date.parse(later));
      const claimed = await run.outbox.claimBatch({ now: later, limit: 1, attemptsCap: 5, runId: 'newer', excludedIds: [sibling] });
      expect(claimed).toMatchObject({ ok: true, value: [{ id: run.id, attempts: 1 }] });
      await run.outbox.markSent({ id: run.id, sentAt: later, sesMessageId: 'newer-accepted', transport: 'tenant-ses', runId: 'newer', claimedAttempts: 1, cleanThroughAttempt: null });
      return err({ ...emailSendError(internal('Daily refusal arrived late'), { kind: 'retry_later', reason: 'daily_quota', scope: 'account' }), details: { transport: 'tenant-ses' } });
    });
    expect(await run.dispatch()).toEqual(ok({ attemptsMade: 1, sentCount: 0, failedCount: 0 }));
    expect(await run.state()).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'queued', attempts: 0, nextAttemptAt: NOW });
    expect(run.logger.error).not.toHaveBeenCalled();
    expect(finalize.mock.calls[0]?.[1]).toMatchObject({ totals: { sendsAttempted: 1, failed: 0 }, tenants: [{ batchSize: 1, failed: 0 }] });
    expect((await run.events.listByRef('retry-a', 'transactional', run.id)).some((event) => event.type === 'failed')).toBe(false);
  });

  it.each([22.5, 23])('bounds grouped consent waiting by its own deadline at hour %s', async (hour) => {
    const run = await harness(repository, { failures: [{ kind: 'retry_later', reason: 'daily_quota', scope: 'account' }] });
    const sibling = await enqueueSibling(run, { required: false, consent: true });
    run.setNow(Date.parse(NOW) + hour * 3_600_000); await run.dispatch();
    const deadline = new Date(Date.parse(NOW) + 23 * 3_600_000).toISOString();
    expect((await run.stateOf(sibling)).nextAttemptAt).toBe(hour < 23 ? deadline : NOW);
    run.setNow(Date.parse(deadline)); await run.dispatch();
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'failed', attempts: 1 });
    expect(run.send).toHaveBeenCalledTimes(1);
  });

  it('defers an account route even when the refusing message exhausts its cap', async () => {
    const run = await harness(repository);
    await run.mutate({ attempts: 4, cleanThroughAttempt: null });
    const sibling = await enqueueSibling(run, { required: false });
    const healthy = `${run.id}-healthy`;
    await run.outbox.enqueue({ id: healthy, tenantId: 'retry-b', owner: { memberId: null, contactId: null }, to: 'healthy@example.test', payload,
      now: new Date(Date.parse(NOW) + 1).toISOString() });
    run.setNow(Date.parse(NOW) + 2);
    run.send.mockImplementation(async (message) => message.tenantId === 'retry-a'
      ? err({ ...emailSendError(internal('Account rate refusal'), rate), details: { transport: 'tenant-ses' } })
      : ok({ messageId: 'healthy', transport: 'tenant-ses' }));
    await run.dispatch(); await run.dispatch();
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 5 });
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await run.stateOf(healthy)).toMatchObject({ status: 'sent' });
  });

  it.each(['selection', 'reservation'] as const)('checks expiry after awaited %s and releases any pool reservation', async (step) => {
    const run = await harness(repository);
    const platform = platformPort(); const own = platformPort(); const pool = poolFixture();
    const expires = Date.parse(NOW) + 24 * 3_600_000;
    run.setNow(expires - 1);
    pool.reserve.mockImplementation(async () => { run.setNow(expires); return true; });
    const email = createLayeredTransactionalEmailSender({ platform, pool, platformLimit: 1000,
      transports: orderedEmailTransports({ resolve: async (_tenantId, selected) => {
        if (step === 'selection' && selected === 'ses') { run.setNow(expires); return own; }
        return null;
      } }) });
    await dispatchEmailBatch({ ...run.deps, email });
    expect(own.send).not.toHaveBeenCalled(); expect(platform.send).not.toHaveBeenCalled();
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 1 });
    if (step === 'reservation') expect(pool.settle).toHaveBeenCalledExactlyOnceWith('retry-a', false);
    else expect(pool.reserve).not.toHaveBeenCalled();
  });

  it('logs a repairable block without recipient or raw provider text', async () => {
    const run = await harness(repository);
    const finalize = vi.spyOn(run.deps.runs, 'finalize');
    run.send.mockResolvedValue(err({ ...emailSendError(internal('Provider blocked recipient@example.test token=private'), { kind: 'blocked', scope: 'account' }), details: { transport: 'tenant-ses' } }));
    await run.dispatch();
    expect(run.logger.error).toHaveBeenCalledTimes(1);
    for (const serialized of [JSON.stringify(run.logger.error.mock.calls), JSON.stringify(finalize.mock.calls)]) {
      expect(serialized).not.toContain('recipient@example.test'); expect(serialized).not.toContain('token=private');
      expect(serialized).not.toContain('Provider blocked'); expect(serialized).not.toContain('to=');
    }
  });

  it('documents the finite platform backlog delay without claiming next-pass fairness', async () => {
    const run = await harness(repository);
    for (let index = 0; index < 12; index += 1) await run.outbox.enqueue({ id: `${run.id}-backlog-${String(index)}`,
      tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'recipient@example.test', payload, now: NOW });
    const healthy = `${run.id}-healthy`;
    await run.outbox.enqueue({ id: healthy, tenantId: 'retry-b', owner: { memberId: null, contactId: null }, to: 'healthy@example.test', payload,
      now: new Date(Date.parse(NOW) + 1).toISOString() });
    run.setNow(Date.parse(NOW) + 2);
    run.send.mockImplementation(async (message) => message.tenantId === 'retry-a'
      ? err({ ...emailSendError(internal('Platform refusal'), rate), details: { transport: 'platform' } })
      : ok({ messageId: 'healthy', transport: 'platform' }));
    for (let pass = 0; pass <= Math.floor(13 / 5); pass += 1) {
      await dispatchEmailBatch({ ...run.deps, batchSize: 5 });
      expect(await run.stateOf(healthy)).toMatchObject({ status: pass < Math.floor(13 / 5) ? 'queued' : 'sent' });
    }
  });

  it('bounds a full-day clean wait to 99 provider calls and 400 history entries', async () => {
    const run = await harness(repository, { failures: Array.from({ length: 100 }, () => rate) });
    for (let attempt = 0; attempt < 100; attempt += 1) { await run.dispatch(); await run.due(); }
    expect(run.send).toHaveBeenCalledTimes(99);
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 100 });
    expect(await run.events.listByRef('retry-a', 'transactional', run.id)).toHaveLength(400);
    expect(run.logger.error).toHaveBeenCalledTimes(1);
  });

  it('logs a first block after a rate refusal and its lowered-cap end without the address', async () => {
    const run = await harness(repository, { failures: [rate, { kind: 'blocked', scope: 'account' }] });
    if (repository === 'postgres') await database.db.update(emailOutbox).set({ redactedAt: NOW }).where(eq(emailOutbox.id, run.id));
    const markFailed = run.outbox.markFailed.bind(run.outbox);
    vi.spyOn(run.outbox, 'markFailed').mockImplementation(async (input) => {
      const result = await markFailed(input);
      return result.ok ? ok({ ...result.value, redacted: true }) : result;
    });
    await run.dispatch(); await run.due(); await run.dispatch();
    expect(run.logger.error).toHaveBeenCalledTimes(1);
    await run.mutate({ cleanThroughAttempt: null }); run.deps.attemptsCap = 1; await run.dispatch();
    expect(run.logger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('recipient@example.test');
    expect(JSON.stringify(run.logger.error.mock.calls)).not.toContain('to=');
  });

  it.each([1, 8])('isolates removed required transport from pool delivery (batch %i)', async (batchSize) => {
    const run = await harness(repository);
    if (repository === 'memory') {
      const row = run.memory.items.find((item) => item.id === run.id);
      if (row === undefined) throw new Error('Missing fixture');
      row.tenantTransportRequired = true;
    } else await database.db.update(emailOutbox).set({ tenantTransportRequired: true }).where(eq(emailOutbox.id, run.id));
    await run.mutate({ transport: 'tenant-ses' });
    const sibling = await enqueueSibling(run, { required: false });
    const platform = platformPort();
    const email = createLayeredTransactionalEmailSender({ platform, pool: poolFixture(), platformLimit: 1000,
      transports: orderedEmailTransports({ resolve: async () => null }) });
    await dispatchEmailBatch({ ...run.deps, email, batchSize });
    if (batchSize === 1) await dispatchEmailBatch({ ...run.deps, email, batchSize });
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'sent', attempts: 0 });
    expect(await run.state()).toMatchObject({ status: 'queued', attempts: 1 });
    expect(platform.send).toHaveBeenCalledTimes(1);
  });

  it('isolates pool refusal from missing required transport admission', async () => {
    const run = await harness(repository);
    const sibling = await enqueueSibling(run, { required: true });
    const pool = poolFixture(); pool.reserve.mockResolvedValue(false);
    const email = createLayeredTransactionalEmailSender({ platform: platformPort(), pool, platformLimit: 1000,
      transports: orderedEmailTransports({ resolve: async () => null }) });
    await dispatchEmailBatch({ ...run.deps, email, batchSize: 8 });
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'queued', attempts: 1 });
    const events = await run.events.listByRef('retry-a', 'transactional', sibling);
    expect(events).toContainEqual(expect.objectContaining({ type: 'failed', meta: expect.objectContaining({ errorCode: 'integration_not_configured' }) }));
  });

  it.each(['RCPT TO', 'DATA'])('does not defer other buyers or consent for SMTP %s refusal', async (command) => {
    const run = await harness(repository);
    const sibling = await enqueueSibling(run, { required: false });
    const consent = await enqueueSibling(run, { required: false, consent: true, suffix: 'consent' });
    const failure = smtpSendFailure({ responseCode: 450, response: '450 4.1.2 Domain not found', command });
    run.send.mockImplementation(async (message) => message.to === 'recipient@example.test'
      ? err({ ...emailSendError(internal('Recipient refusal'), failure), details: { transport: 'smtp' } })
      : ok({ messageId: crypto.randomUUID(), transport: 'smtp' }));
    await dispatchEmailBatch({ ...run.deps, batchSize: 8 });
    expect(await run.stateOf(sibling)).toMatchObject({ status: 'sent' });
    expect(await run.stateOf(consent)).toMatchObject({ status: 'sent' });
  });

  it('excludes an early terminal rejection from pending campaign admission', async () => {
    const run = await harness(repository, { failures: [{ kind: 'rejected' }] });
    await run.dispatch();
    expect(await run.outbox.hasPendingForTenant?.('retry-a')).toBe(false);
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('does not duplicate after an old worker accepts then recovers a formerly clean row', async () => {
    const run = await harness(repository, { failures: [rate], attemptsCap: 2 });
    await run.dispatch(); await run.due();
    const at = (await run.state()).nextAttemptAt;
    const accepted = ['old-worker-accepted'];
    run.send.mockImplementation(async () => { accepted.push('new-worker-accepted'); return ok({ messageId: 'new', transport: 'tenant-ses' }); });
    const recoveredAt = new Date(Date.parse(at) + 960_000).toISOString();
    const staleBefore = new Date(Date.parse(recoveredAt) - 900_000).toISOString();
    if (repository === 'postgres') {
      await database.db.execute(sql`update email_outbox set status = 'sending', next_attempt_at = ${at}::timestamptz where id = ${run.id} and status = 'queued' and attempts < 5`);
      await database.db.execute(sql`update email_outbox set status = case when attempts + 1 >= 5 then 'failed' else 'queued' end, attempts = attempts + 1, next_attempt_at = ${recoveredAt}::timestamptz where id = ${run.id} and status = 'sending' and next_attempt_at < ${staleBefore}::timestamptz`);
    } else {
      await run.mutate({ status: 'sending' });
      await run.mutate({ status: 'queued', attempts: 2 });
    }
    run.setNow(Date.parse(recoveredAt)); await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(1);
    expect(accepted).toEqual(['old-worker-accepted']);
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it.each([1, 2])('ends an uncertain queued row at attempt %i with a lowered cap and failure event', async (attempts) => {
    const run = await harness(repository, { failures: [{ kind: 'ambiguous' }] });
    await run.dispatch(); await run.mutate({ attempts });
    run.deps.attemptsCap = 1;
    expect(await run.dispatch()).toMatchObject({ ok: true, value: { attemptsMade: 0, failedCount: 1 } });
    expect(await run.state()).toMatchObject({ status: 'failed', attempts });
    const events = await run.events.listByRef('retry-a', 'transactional', run.id);
    expect(events).toContainEqual(expect.objectContaining({ type: 'failed', meta: expect.objectContaining({ reason: 'attempts_cap', attempt: attempts }) }));
    expect(run.send).toHaveBeenCalledTimes(1);
    expect(await run.dispatch()).toMatchObject({ ok: true, value: { attemptsMade: 0, failedCount: 0 } });
  });

  it('logs the first block and terminal end but not repeated blocked attempts', async () => {
    const run = await harness(repository, { failures: Array.from({ length: 10 }, () => ({ kind: 'blocked', scope: 'account' })) });
    for (let attempt = 0; attempt < 4; attempt += 1) { await run.dispatch(); await run.due(); }
    expect(run.logger.error).toHaveBeenCalledTimes(1);
    run.setNow(Date.parse(NOW) + 86_400_000); await run.dispatch();
    expect(run.logger.error).toHaveBeenCalledTimes(2);
    expect(await run.state()).toMatchObject({ status: 'failed' });
  });

  it.each((['ses', 'smtp', 'resend'] as const).flatMap((transport) =>
    [rate, { kind: 'retry_later', reason: 'daily_quota', scope: 'account' } as const, { kind: 'blocked', scope: 'account' } as const].flatMap((failure) =>
      [1, 8].map((batchSize) => ({ transport, failure, batchSize })))))('keeps platform auth mail outside $transport deferral for $failure with batch $batchSize', async ({ transport, failure, batchSize }) => {
    const run = await harness(repository);
    const { ordinaryId, authIds } = await enqueueTransportSiblings(run);
    const platform = platformPort();
    const own = { ...platformPort(), send: vi.fn<EmailPort['send']>(async () => err(emailSendError(internal('Provider refusal'), failure))) };
    const pool = poolFixture();
    const email = createLayeredTransactionalEmailSender({ platform, pool, platformLimit: 1000,
      transports: orderedEmailTransports({ resolve: async (_tenantId, selected) => selected === transport ? own : null }) });
    for (let pass = 1; pass <= (batchSize === 1 ? 6 : 1); pass += 1) {
      expect((await dispatchEmailBatch({ ...run.deps, email, batchSize })).ok).toBe(true);
      expect(platform.send).toHaveBeenCalledTimes(Math.min(pass * batchSize - 1, authIds.length));
    }
    expect(own.send).toHaveBeenCalledTimes(1);
    expect(pool.reserve).not.toHaveBeenCalled();
    expect(pool.recordCapExemptSend).toHaveBeenCalledTimes(authIds.length);
    expect(await run.state()).toMatchObject({ status: 'queued', attempts: 1, cleanThroughAttempt: 1 });
    const ordinary = await run.stateOf(ordinaryId);
    expect(ordinary).toMatchObject({ status: 'queued', attempts: 0 });
    expect(ordinary.nextAttemptAt).toBe((await run.state()).nextAttemptAt);
    for (const id of authIds) expect(await run.stateOf(id)).toMatchObject({ status: 'sent', transport: 'platform', nextAttemptAt: NOW });
  });

  it.each([1, 8])('keeps an exhausted platform pool clean beyond the cap and defers only pool work (batch %i)', async (batchSize) => {
    const run = await harness(repository);
    await run.mutate({ transport: 'platform' });
    const { ordinaryId, authIds } = await enqueueTransportSiblings(run);
    const platform = platformPort();
    const own = platformPort();
    const pool = poolFixture();
    pool.reserve.mockResolvedValue(false);
    let configured = false;
    const email = createLayeredTransactionalEmailSender({ platform, pool, platformLimit: 1000,
      transports: orderedEmailTransports({ resolve: async (_tenantId, selected) => configured && selected === 'ses' ? own : null }) });
    const dispatch = () => dispatchEmailBatch({ ...run.deps, email, batchSize });
    await dispatch();
    expect(await run.state()).toMatchObject({ status: 'queued', attempts: 1, cleanThroughAttempt: 1 });
    for (let pass = 0; pass < (batchSize === 1 ? authIds.length : 0); pass += 1) await dispatch();
    expect(platform.send).toHaveBeenCalledTimes(authIds.length);
    expect(pool.recordCapExemptSend).toHaveBeenCalledTimes(authIds.length);
    for (let attempt = 2; attempt <= 9; attempt += 1) {
      await run.due(); await dispatch();
      expect(await run.state()).toMatchObject({ status: 'queued', attempts: attempt, cleanThroughAttempt: attempt });
    }
    expect(pool.reserve).toHaveBeenCalledTimes(9);
    expect(pool.settle).not.toHaveBeenCalled();
    expect(await run.stateOf(ordinaryId)).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await run.stateOf(ordinaryId)).nextAttemptAt).toBe((await run.state()).nextAttemptAt);
    for (const id of authIds) expect(await run.stateOf(id)).toMatchObject({ status: 'sent', transport: 'platform' });
    configured = true;
    await run.due(); await dispatch(); await dispatch();
    expect(await run.state()).toMatchObject({ status: 'sent', attempts: 9, cleanThroughAttempt: 9 });
    expect(await run.stateOf(ordinaryId)).toMatchObject({ status: 'sent', attempts: 0 });
    expect(own.send).toHaveBeenCalledTimes(2);
    expect(platform.send).toHaveBeenCalledTimes(authIds.length);
    expect(pool.reserve).toHaveBeenCalledTimes(9);
  });

  it('keeps clean refusals pending beyond the cap with unique lifecycle events', async () => {
    const run = await harness(repository, { failures: Array.from({ length: 10 }, () => rate) });
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect((await run.dispatch()).ok).toBe(true);
      expect(await run.state()).toMatchObject({ status: 'queued', attempts: attempt, cleanThroughAttempt: attempt });
      expect(await run.outbox.hasPendingForTenant?.('retry-a')).toBe(true);
      await run.due();
    }
    expect(await run.dispatch()).toMatchObject({ ok: true, value: { sentCount: 1 } });
    expect(run.send).toHaveBeenCalledTimes(11);
    await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(11);
    const events = await run.events.listByRef('retry-a', 'transactional', run.id);
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
  });

  it.each([rate, { kind: 'blocked', scope: 'account' } as const, { kind: 'retry_later', reason: 'daily_quota', scope: 'account' } as const].flatMap((clean) =>
    [0, 1, 2, 3, 4, 5, 6].map((position) => ({ clean, position }))))('permanently bounds attempts after ambiguity at $position mixed with $clean', async ({ position, clean }) => {
    const failures: EmailSendFailure[] = Array.from({ length: 12 }, (_, index) => index === position ? { kind: 'ambiguous' } : clean);
    const run = await harness(repository, { failures });
    const maximum = Math.max(5, position + 1);
    for (let index = 0; index < maximum; index += 1) { await run.dispatch(); await run.due(); }
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: maximum, cleanThroughAttempt: null });
    run.deps.attemptsCap = 20;
    run.setNow(Date.parse(NOW) + 10 * 3_600_000);
    await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(maximum);
  });

  it('re-reads repaired credentials after minutes and logs the first blocked response', async () => {
    const run = await harness(repository, { failures: [{ kind: 'blocked', scope: 'account' }, { kind: 'blocked', scope: 'account' }] });
    await run.dispatch();
    expect(Date.parse((await run.state()).nextAttemptAt)).toBe(Date.parse(NOW) + 60_000);
    await run.due(); await run.dispatch();
    expect(Date.parse((await run.state()).nextAttemptAt)).toBe(Date.parse(NOW) + 180_000);
    await run.due(); await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(3);
    expect(run.logger.error).toHaveBeenCalledTimes(1);
    expect(await run.state()).toMatchObject({ status: 'sent', cleanThroughAttempt: 2 });
  });

  it('terminates definite rejection without resetting or inflating its attempt number', async () => {
    const run = await harness(repository, { failures: [{ kind: 'rejected' }] });
    await run.dispatch();
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 1, cleanThroughAttempt: 1 });
    run.setNow(Date.parse(NOW) + 86_400_000); await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(1);
  });

  const consent: EmailOutboxPayload = { kind: 'marketing-consent-confirmation', language: 'en', wording: 'Updates', confirmationUrl: 'https://example.test/confirm' };
  const auth: EmailOutboxPayload = { kind: 'magic-link', language: 'en', tenantName: 'Example', url: 'https://example.test/magic', tokenIssuedAt: NOW };
  it.each([{ payload, age: 24 * 3_600_000 }, { payload: consent, age: 23 * 3_600_000 }, { payload: auth, age: 55 * 60_000 },
    { payload: { kind: 'reset-password', language: 'en', actionUrl: 'https://example.test/reset' } as const, age: 55 * 60_000 },
    { payload: { kind: 'verify-email', language: 'en', actionUrl: 'https://example.test/verify' } as const, age: 55 * 60_000 },
    { payload: { kind: 'welcome-sign-in', language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/start', productType: 'course' } as const, age: 55 * 60_000 },
    { payload: purchase('en'), age: 24 * 3_600_000 }]
    .flatMap((test) => [-1, 0].map((edge) => ({ ...test, edge }))))('checks first-send age $age at edge $edge', async (test) => {
    const run = await harness(repository, { payload: test.payload });
    run.setNow(Date.parse(NOW) + test.age + test.edge);
    await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(test.edge < 0 ? 1 : 0);
    expect(await run.state()).toMatchObject({ status: test.edge < 0 ? 'sent' : 'failed' });
  });

  it.each(['en', 'pl'] as const)('sends a late purchase once without its expired bearer or validity promise (%s)', async (language) => {
    const run = await harness(repository, { payload: purchase(language) });
    run.setNow(Date.parse(NOW) + 55 * 60_000);
    await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(1);
    const message = run.send.mock.calls[0]?.[0];
    expect(message?.text).toContain('https://example.test/login');
    expect(message?.html).not.toContain('token=expired');
    expect(message?.text).not.toContain('token=expired');
    expect(message?.text).not.toContain((language === 'en' ? transactionalEmailMessagesEn : transactionalEmailMessagesPl).purchase.signInValidity);
    await run.dispatch(); expect(run.send).toHaveBeenCalledTimes(1);
  });

  it('never restores an erased message while it is waiting', async () => {
    const run = await harness(repository, { failures: [rate] });
    await run.dispatch();
    await run.mutate({ attempts: 2_147_483_647, status: 'failed' });
    run.setNow(Date.parse(NOW) + 3_600_000); await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(1);
    expect(await run.state()).toMatchObject({ attempts: 2_147_483_647, status: 'failed' });
  });

  it('fences late failures and treats an expired lease as ambiguous with different process caps', async () => {
    const run = await harness(repository);
    const first = await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'worker-a' });
    expect(first).toMatchObject({ ok: true, value: [{ id: run.id, attempts: 0 }] });
    const later = new Date(Date.parse(NOW) + 960_000).toISOString();
    const second = await run.outbox.claimBatch({ now: later, limit: 1, attemptsCap: 3, runId: 'worker-b' });
    expect(second).toMatchObject({ ok: true, value: [{ id: run.id, attempts: 1, cleanThroughAttempt: null }] });
    const fail = (attempts: number) => run.outbox.markFailed({ id: run.id, attempts, failedAt: later, nextAttemptAt: later,
      error: 'Lost answer', errorCode: 'internal', transport: 'tenant-ses', runId: 'worker-a' });
    await fail(1);
    expect(await run.state()).toMatchObject({ attempts: 1, status: 'sending' });
    await fail(2);
    expect(await run.state()).toMatchObject({ attempts: 2, status: 'failed' });
    expect(await run.outbox.claimBatch({ now: later, limit: 1, attemptsCap: 2, runId: 'lower-cap' })).toEqual(ok([]));
    expect(await run.outbox.claimBatch({ now: later, limit: 1, attemptsCap: 5, runId: 'higher-cap' })).toMatchObject({ ok: true, value: [{ attempts: 2, cleanThroughAttempt: null }] });
  });

  it('checks age again after an awaited rendered event, immediately before sending', async () => {
    const run = await harness(repository, { payload: auth });
    const append = run.events.append.bind(run.events);
    vi.spyOn(run.events, 'append').mockImplementation(async (tenantId, event) => {
      await append(tenantId, event);
      if (event.type === 'rendered') run.setNow(Date.parse(NOW) + 55 * 60_000);
    });
    run.setNow(Date.parse(NOW) + 55 * 60_000 - 1);
    await run.dispatch();
    expect(run.send).not.toHaveBeenCalled();
    expect(await run.state()).toMatchObject({ status: 'failed' });
  });

  it('uses the token issue time rather than a later enqueue time', async () => {
    const run = await harness(repository, { payload: { ...auth, tokenIssuedAt: new Date(Date.parse(NOW) - 55 * 60_000).toISOString() } });
    await run.dispatch();
    expect(run.send).not.toHaveBeenCalled();
    expect(await run.state()).toMatchObject({ status: 'failed' });
  });

  it('honors configured ambiguous backoff without extending its total attempt budget', async () => {
    const run = await harness(repository, { failures: [{ kind: 'ambiguous' }, { kind: 'ambiguous' }], attemptsCap: 3 });
    run.deps.backoffBaseMs = 1500;
    run.deps.backoffCapMs = 2500;
    await run.dispatch();
    expect(Date.parse((await run.state()).nextAttemptAt)).toBe(Date.parse(NOW) + 1500);
    await run.due(); await run.dispatch();
    expect(Date.parse((await run.state()).nextAttemptAt)).toBe(Date.parse(NOW) + 4000);
    await run.due(); await run.dispatch();
    expect(await run.state()).toMatchObject({ status: 'sent', cleanThroughAttempt: null });
  });

  it('closes a quota wait at the age deadline without one last provider call', async () => {
    const run = await harness(repository, { failures: [{ kind: 'retry_later', reason: 'daily_quota', scope: 'account' }] });
    run.setNow(Date.parse(NOW) + 24 * 3_600_000 - 60_000);
    await run.dispatch();
    expect(Date.parse((await run.state()).nextAttemptAt)).toBe(Date.parse(NOW) + 24 * 3_600_000);
    await run.due(); await run.dispatch();
    expect(run.send).toHaveBeenCalledTimes(1);
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('retains the pre-existing unfenced late-success behavior without clearing later ambiguity', async () => {
    const run = await harness(repository);
    await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'old-claim' });
    const later = new Date(Date.parse(NOW) + 960_000).toISOString();
    await run.outbox.claimBatch({ now: later, limit: 1, attemptsCap: 5, runId: 'new-claim' });
    await run.outbox.markSent({ id: run.id, sentAt: later, sesMessageId: 'late-acceptance', transport: 'tenant-ses', runId: 'old-claim', claimedAttempts: 0, cleanThroughAttempt: 0 });
    expect(await run.state()).toMatchObject({ status: 'sent', attempts: 1, cleanThroughAttempt: null });
  });

  it('treats a NULL legacy proof with previous attempts as permanently ambiguous', async () => {
    const run = await harness(repository, { failures: [rate] });
    await run.mutate({ attempts: 4, cleanThroughAttempt: null });
    await run.dispatch();
    expect(await run.state()).toMatchObject({ status: 'failed', attempts: 5, cleanThroughAttempt: null });
    await run.dispatch(); expect(run.send).toHaveBeenCalledTimes(1);
  });

  it.each([1, 3])('defers a larger-than-batch refusing workspace and serves a healthy one by the next pass (batch %i)', async (batchSize) => {
    const run = await harness(repository);
    for (let index = 0; index < 8; index += 1) await run.outbox.enqueue({ id: `${run.id}-waiting-${String(index)}`, tenantId: 'retry-a', owner: { memberId: null, contactId: null }, to: 'waiting@example.test', payload, now: NOW });
    await run.outbox.enqueue({ id: `${run.id}-healthy`, tenantId: 'retry-b', owner: { memberId: null, contactId: null }, to: 'healthy@example.test', payload, now: new Date(Date.parse(NOW) + 1).toISOString() });
    run.setNow(Date.parse(NOW) + 2);
    run.send.mockImplementation(async (message) => message.tenantId === 'retry-a'
      ? err({ ...emailSendError(internal('Rate limit'), rate), details: { transport: 'tenant-ses' } })
      : ok({ messageId: 'healthy-accepted', transport: 'tenant-ses' }));
    run.deps.batchSize = batchSize;
    await run.dispatch(); await run.dispatch();
    expect(run.send.mock.calls.filter(([message]) => message.tenantId === 'retry-a')).toHaveLength(1);
    expect(run.send.mock.calls.filter(([message]) => message.tenantId === 'retry-b')).toHaveLength(1);
  });
});

it('rechecks the in-memory failure fence after awaiting history', async () => {
  const run = await harness('memory');
  await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'original' });
  vi.spyOn(run.events, 'listByRef').mockImplementationOnce(async () => {
    await run.outbox.markSent({ id: run.id, sentAt: NOW, sesMessageId: 'accepted-during-history', transport: 'tenant-ses', runId: 'newer' });
    return [];
  });
  const marked = await run.outbox.markFailed({ id: run.id, attempts: 1, failedAt: NOW, nextAttemptAt: NOW,
    error: 'Late refusal', errorCode: 'internal', transport: 'tenant-ses', runId: 'original', retryable: true });
  expect(marked).toMatchObject({ ok: true, value: { applied: false } });
  expect(await run.state()).toMatchObject({ status: 'sent', attempts: 0 });
});

it.each(['queued', 'sending'] as const)('skips locked %s group siblings, serves another workspace and eventually retries the skipped row', async (status) => {
  const run = await harness('postgres');
  const sibling = await enqueueSibling(run, { required: false });
  const staleAt = new Date(Date.parse(NOW) - 960_000).toISOString();
  if (status === 'sending') await run.mutate({ status, nextAttemptAt: staleAt }, sibling);
  const healthy = `${run.id}-healthy`;
  await run.outbox.enqueue({ id: healthy, tenantId: 'retry-b', owner: { memberId: null, contactId: null }, to: 'healthy@example.test', payload, now: NOW });
  run.send.mockImplementation(async (message) => message.tenantId === 'retry-a'
    ? err({ ...emailSendError(internal('Account refusal'), rate), details: { transport: 'tenant-ses' } })
    : ok({ messageId: 'healthy', transport: 'tenant-ses' }));
  let release: () => void = () => undefined; let acquired: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const lock = new Promise<void>((resolve) => { acquired = resolve; });
  const holder = database.db.transaction(async (tx) => {
    await tx.execute(sql`select id from email_outbox where id = ${sibling} for update`); acquired(); await gate;
  });
  await lock;
  const pass = dispatchEmailBatch({ ...run.deps, batchSize: 8 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completion = await Promise.race([pass.then(() => 'completed'), new Promise<string>((resolve) => { timer = setTimeout(() => resolve('blocked'), 1000); })]);
    expect(completion).toBe('completed');
    expect(await run.stateOf(healthy)).toMatchObject({ status: 'sent' });
    expect(await run.stateOf(sibling)).toMatchObject({ status, attempts: 0, nextAttemptAt: status === 'sending' ? staleAt : NOW });
  } finally { if (timer !== undefined) clearTimeout(timer); release(); await holder; await pass; }
  await run.dispatch();
  const waiting = await run.stateOf(sibling);
  expect(waiting).toMatchObject({ status: 'queued', attempts: status === 'sending' ? 2 : 1 });
  expect(Date.parse(waiting.nextAttemptAt)).toBeGreaterThan(Date.parse(NOW));
  run.send.mockImplementation(async () => ok({ messageId: crypto.randomUUID(), transport: 'tenant-ses' }));
  run.setNow(Date.parse(waiting.nextAttemptAt)); expect(await dispatchEmailBatch({ ...run.deps, batchSize: 8 })).toMatchObject({ ok: true });
  expect(await run.stateOf(sibling)).toMatchObject({ status: 'sent' });
});

it('old claim SQL skips a new claim and above-cap waiting rows, but can still claim below-cap rows', async () => {
  const run = await harness('postgres', { failures: [rate] });
  const oldClaim = async () => database.db.transaction(async (tx) => {
    const candidates = await tx.execute(sql`select id, payload, attempts, status from email_outbox where id = ${run.id}
      and status in ('queued', 'failed') and attempts < 5 and next_attempt_at <= ${NOW}::timestamptz
      order by next_attempt_at, created_at limit 1 for update skip locked`);
    if (typeof candidates !== 'object' || candidates === null || !('rows' in candidates) || !Array.isArray(candidates.rows)) throw new Error('Missing claim result');
    const rows: unknown[] = candidates.rows;
    if (rows.length > 0) await tx.execute(sql`update email_outbox set status = 'sending', next_attempt_at = ${NOW}::timestamptz where id = ${run.id}`);
    return rows;
  });
  await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'new-worker' });
  expect(await oldClaim()).toEqual([]);
  await run.mutate({ status: 'queued', attempts: 6, cleanThroughAttempt: 6, nextAttemptAt: NOW });
  expect(await oldClaim()).toEqual([]);
  await run.mutate({ attempts: 1 });
  expect(await oldClaim()).toEqual([expect.objectContaining({ id: run.id, attempts: 1, payload })]);
  expect(await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'new-after-old' })).toEqual(ok([]));
});

it('new SQL skips a row locked by an old claim before the old update commits', async () => {
  const run = await harness('postgres');
  let release: () => void = () => undefined;
  let acquired: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const lock = new Promise<void>((resolve) => { acquired = resolve; });
  const holder = database.db.transaction(async (tx) => {
    await tx.execute(sql`select id from email_outbox where id = ${run.id} and status in ('queued', 'failed')
      and attempts < 5 and next_attempt_at <= ${NOW}::timestamptz order by next_attempt_at, created_at limit 1 for update skip locked`);
    acquired();
    await gate;
    await tx.execute(sql`update email_outbox set status = 'sending', next_attempt_at = ${NOW}::timestamptz where id = ${run.id}`);
  });
  await lock;
  try {
    expect(await run.outbox.claimBatch({ now: NOW, limit: 1, attemptsCap: 5, runId: 'new-during-old' })).toEqual(ok([]));
  } finally { release(); await holder; }
  expect(await run.state()).toMatchObject({ status: 'sending', attempts: 0 });
});
