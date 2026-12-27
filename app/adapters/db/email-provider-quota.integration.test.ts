import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dispatchEmailBatch } from '#core/server/usecases/dispatch-email-batch.js';
import { createLayeredTransactionalEmailSender } from '#core/server/usecases/layered-transactional-email.js';
import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { InMemoryEmailEventRepository, InMemoryEmailOutboxRepository, InMemorySchedulerRunRepository } from '#core/server/testing/marketing-fakes.js';

import { createSesEmailPort } from '../email/ses.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '2026-09-09T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_provider_quota_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
}, 60_000);

afterAll(async () => { await database.close(); });

describe.each(['memory', 'postgres'] as const)('transactional daily quota regression (%s)', (repository) => {
  it('records the current loss after five attempts during a one-hour provider refusal', async () => {
    const events = repository === 'memory' ? new InMemoryEmailEventRepository() : createEmailEventRepository(database.db);
    const emailOutbox = repository === 'memory' ? new InMemoryEmailOutboxRepository() : createEmailOutboxRepository(database.db);
    const runs = repository === 'memory' ? new InMemorySchedulerRunRepository() : createSchedulerRunRepository(database.db);
    let now = Date.parse(NOW);
    let calls = 0;
    let accepted = 0;
    const platform = createSesEmailPort({ from: 'sender@example.test' }, {
      healthcheck: async () => undefined,
      send: async () => {
        calls += 1;
        if (now < Date.parse(NOW) + 3_600_000) {
          throw Object.assign(new Error('Daily message quota exceeded.'), { name: 'Throttling', $fault: 'client', $metadata: { httpStatusCode: 400 } });
        }
        accepted += 1;
        return { MessageId: 'accepted-after-quota', $metadata: {} };
      },
    });
    const email = createLayeredTransactionalEmailSender({
      platform,
      transports: orderedEmailTransports({ resolve: async () => null }),
      pool: { usage: async () => ({ sent: 0, reserved: 0 }), reserve: async () => true, settle: async () => undefined, recordCapExemptSend: async () => undefined },
      platformLimit: 1000,
    });
    expect((await emailOutbox.enqueue({
      id: `quota-${repository}`, tenantId: null, owner: { memberId: null, contactId: null }, to: 'recipient@example.test',
      payload: { kind: 'm2m-transactional', subject: 'Order confirmation', text: 'Your order was accepted.' }, now: NOW,
    })).ok).toBe(true);
    let sequence = 0;
    const deps = { emailOutbox, events, runs, email, clock: { nowIso: () => new Date(now).toISOString() },
      ids: { nextId: () => `quota-${repository}-${String(++sequence)}` }, logger: { error: () => undefined },
      batchSize: 10, attemptsCap: 5, backoffBaseMs: 1000, backoffCapMs: 900_000, trigger: 'manual' as const };
    for (let minute = 0; minute <= 61; minute += 1) {
      now = Date.parse(NOW) + minute * 60_000;
      expect((await dispatchEmailBatch(deps)).ok).toBe(true);
    }
    expect(calls).toBe(5);
    expect(accepted).toBe(0);
    expect(await emailOutbox.claimBatch({ now: new Date(now).toISOString(), limit: 10, attemptsCap: 5, runId: 'after-recovery' })).toEqual({ ok: true, value: [] });
  });
});
