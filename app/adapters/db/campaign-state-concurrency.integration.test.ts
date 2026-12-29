import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ok, type Campaign } from '#core/domain/index.js';
import {
  campaignTick,
  cancelCampaign,
  deleteCampaign,
  pauseCampaign,
  returnMarketingCampaignToDraft,
  scheduleCampaign,
  setMarketingCampaignAudience,
  updateMarketingCampaign,
  type CampaignReadState,
  type CampaignRepository,
  type CampaignTransitionChanges,
} from '#core/server/index.js';
import { InMemoryCampaignRepository } from '#core/server/testing/marketing-fakes.js';

import { createDevMarketingScheduler } from '../scheduler/marketing.js';
import type { Db } from './client.js';
import { createMarketingOutboxRepository } from './marketing-outbox.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createCampaignRepository, createCampaignSendRepository, createMarketingThrottleRepository } from './marketing-repositories.js';
import { serializationFailure } from './pg-errors.js';
import { campaigns, members } from './schema.js';

const TENANT = 'delivery-a';
const CAMPAIGN = 'campaign-a';
const WORKER = 'worker';
const TOMORROW = '2026-09-10T10:00:00.000Z';
const EMPTY_AUDIENCE = { version: 2 as const, includeLists: [], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: true };

const PRODUCT_FILTER = { audienceFilter: { productIds: ['product-a'] } };
const firstRun = { sendAt: null, audienceVersion: 1 as const, consentDefinitionId: 'consent', audienceFilter: null, runNumber: 0 };

const SESSION_DEFAULTS = ['read committed', 'repeatable read'] as const;
const SERIALIZATION_FAILURE = 'serialization failure';
const LOCK_WAIT_LIMIT_MS = 10_000;

let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
const useFixture = (isolation: (typeof SESSION_DEFAULTS)[number]) => {
  beforeEach(async () => {
    vi.stubEnv('PGOPTIONS', `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`);
    fixture = await createContactCampaignFixture();
    const [session] = await fixture.db.select({ isolation: sql<string>`current_setting('default_transaction_isolation')` }).from(sql`(select 1) as session`);
    expect(session).toEqual({ isolation });
  }, 60_000);
  afterEach(async () => {
    await fixture?.close();
    vi.unstubAllEnvs();
  });
  return {
    expectAfterWaiting: (outcome: unknown, expected: object) => isolation === 'read committed'
      ? expect(outcome).toMatchObject(expected)
      : expect(outcome).toBe(SERIALIZATION_FAILURE),
  };
};

type FixtureDeps = typeof fixture.deps;
type StaffChange = (deps: FixtureDeps) => Promise<{ ok: boolean }>;

const cancel: StaffChange = (deps) => cancelCampaign(deliveryCtx(), { campaignId: CAMPAIGN }, deps);
const pause: StaffChange = (deps) => pauseCampaign(deliveryCtx(), { campaignId: CAMPAIGN }, deps);
const resume: StaffChange = (deps) => pauseCampaign(deliveryCtx(), { campaignId: CAMPAIGN, resume: true }, deps);
const schedule: StaffChange = (deps) => scheduleCampaign(deliveryCtx(), { campaignId: CAMPAIGN, sendAt: TOMORROW }, deps);
const remove: StaffChange = (deps) => deleteCampaign(deliveryCtx(), { campaignId: CAMPAIGN }, deps);
const returnToDraft: StaffChange = (deps) => returnMarketingCampaignToDraft(deliveryCtx(), { campaignId: CAMPAIGN }, deps);
const changeAudience: StaffChange = (deps) => setMarketingCampaignAudience(
  deliveryCtx(), { campaignId: CAMPAIGN, audience: EMPTY_AUDIENCE }, { ...deps.contactAudienceDeps, campaigns: deps.campaigns },
);
const editWith = (productIds: string[]): StaffChange => (deps) => updateMarketingCampaign(deliveryCtx(), {
  campaignId: CAMPAIGN, name: 'Edited', subject: 'Edited', bodyHtml: '<p>Edited</p>', consentDefinitionId: 'consent', productIds, layoutId: null,
}, deps);
const edit = editWith([]);
const narrowToProduct = editWith(PRODUCT_FILTER.audienceFilter.productIds);
const pauseAutomatically: StaffChange = async (deps) => {
  const runNumber = await deps.campaigns.findRunNumber(TENANT, CAMPAIGN);
  if (runNumber === null) throw new Error('The campaign has no run number');
  await deps.campaigns.pauseRunning(TENANT, CAMPAIGN, 'Reputation', { runNumber });
  return { ok: true };
};
const inOrder = (...changes: StaffChange[]): StaffChange => async (deps) => {
  for (const change of changes) {
    const result = await change(deps);
    if (!result.ok) return result;
  }
  return { ok: true };
};

const seedCampaign = async (values: Partial<typeof campaigns.$inferInsert>) => {
  await fixture.db.insert(campaigns).values({
    id: CAMPAIGN, tenantId: TENANT, name: 'News', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>',
    consentDefinitionId: 'consent', status: 'draft', createdAt: DELIVERY_NOW, ...values,
  });
};

const seedRecipients = async () => {
  for (const id of ['member-1', 'member-2']) {
    const email = `${id}@example.test`;
    await fixture.db.insert(members).values({ id, tenantId: TENANT, userId: `user-${id}`, email, displayName: id, createdAt: DELIVERY_NOW });
    await fixture.consent(email, id);
  }
};

const storedCampaign = () => createCampaignRepository(fixture.db).findById(TENANT, CAMPAIGN);

const sessionBlockedBy = async (blockerPid: number): Promise<boolean> => {
  const waiting = await fixture.db.select({ pid: sql<number>`pid` }).from(sql`pg_stat_activity`)
    .where(sql`datname = current_database() and ${blockerPid} = any(pg_blocking_pids(pid))`);
  return waiting.length > 0;
};

const startUncommitted = async (change: StaffChange) => {
  let commit = (): void => undefined;
  const committed = new Promise<void>((resolve) => { commit = resolve; });
  let markChanged: (pid: number) => void = () => undefined;
  const changed = new Promise<number>((resolve) => { markChanged = resolve; });
  const transaction = fixture.db.transaction(async (tx: Db) => {
    const result = await change({
      ...fixture.deps, campaigns: createCampaignRepository(tx), sends: createCampaignSendRepository(tx),
      marketingOutbox: createMarketingOutboxRepository(tx), throttle: createMarketingThrottleRepository(tx),
    });
    if (!result.ok) throw new Error('The competing change was refused');
    const [backend] = await tx.select({ pid: sql<number>`pid` }).from(sql`pg_backend_pid() as pid`);
    if (backend === undefined) throw new Error('The session has no backend id');
    markChanged(backend.pid);
    await committed;
  });
  const finishedEarly = transaction.then(() => { throw new Error('The competing change ended before its commit was allowed'); });
  const pid = await Promise.race([changed, finishedEarly]);
  return { pid, commit: async () => { commit(); await transaction; } };
};

const overlappedBy = async <Outcome>(
  change: StaffChange,
  operation: (interrupt: () => Promise<void>) => Promise<Outcome>,
): Promise<{ waited: boolean; outcome: Outcome | typeof SERIALIZATION_FAILURE }> => {
  let markInterrupted: (change: Awaited<ReturnType<typeof startUncommitted>>) => void = () => undefined;
  const interrupted = new Promise<Awaited<ReturnType<typeof startUncommitted>>>((resolve) => { markInterrupted = resolve; });
  let settled = false;
  const running = operation(async () => { markInterrupted(await startUncommitted(change)); }).catch((cause: unknown): typeof SERIALIZATION_FAILURE => {
    if (serializationFailure(cause)) return SERIALIZATION_FAILURE;
    throw cause;
  }).finally(() => { settled = true; });
  const finishedEarly = running.then(() => { throw new Error('The operation finished without being interrupted'); });
  const uncommitted = await Promise.race([interrupted, finishedEarly]);
  let waited = false;
  try {
    const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
    while (!settled && !waited && Date.now() < deadline) waited = await sessionBlockedBy(uncommitted.pid);
  } finally {
    await uncommitted.commit();
  }
  return { waited, outcome: await running };
};

const interruptedAfterRead = (
  interrupt: () => Promise<void>,
  matches: (campaign: Campaign) => boolean = () => true,
): CampaignRepository => {
  let interrupted = false;
  return {
    ...fixture.deps.campaigns,
    findById: async (tenantId, campaignId) => {
      const read = await fixture.deps.campaigns.findById(tenantId, campaignId);
      if (!interrupted && read !== null && matches(read)) {
        interrupted = true;
        await interrupt();
      }
      return read;
    },
  };
};

const staffOverlap = (operation: StaffChange, change: StaffChange) => overlappedBy(
  change, (interrupt) => operation({ ...fixture.deps, campaigns: interruptedAfterRead(interrupt) }),
);

type TickOverrides = Partial<Parameters<typeof campaignTick>[2]>;
const tick = (overrides: TickOverrides = {}) => campaignTick(
  deliveryWorkerCtx(), { campaignId: CAMPAIGN, workerId: WORKER, tickSeconds: 50 }, { ...fixture.deps, ...overrides },
);
const readAfterSending = (sent: number) => (campaign: Campaign) => campaign.lockedBy === WORKER && campaign.sent === sent;

const recordingScheduler = () => {
  const ticks: string[] = [];
  return {
    ticks,
    scheduler: { ...fixture.deps.scheduler, scheduleCampaignTick: async (_tenantId: string, campaignId: string) => { ticks.push(campaignId); return ok(undefined); } },
  };
};

describe.each(SESSION_DEFAULTS)('a delivery tick overlapping a staff change of the same campaign with %s as the session default', (isolation) => {
  useFixture(isolation);
  const due = { status: 'scheduled' as const, sendAt: DELIVERY_NOW, snapshotMaxMemberId: 'member-2', toSend: 2 };
  const running = { ...due, status: 'running' as const, startedAt: DELIVERY_NOW };

  it('does not start a campaign cancelled after the tick read it as due', async () => {
    await seedRecipients();
    await seedCampaign(due);

    const { waited, outcome } = await overlappedBy(cancel, (interrupt) => tick({ campaigns: interruptedAfterRead(interrupt) }));

    expect(await storedCampaign()).toMatchObject({ status: 'cancelled', startedAt: null, sent: 0 });
    expect(fixture.sent).toEqual([]);
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
  });

  it('does not start a campaign moved to a later time after the tick read it as due', async () => {
    await seedRecipients();
    await seedCampaign(due);

    const { waited, outcome } = await overlappedBy(
      inOrder(returnToDraft, schedule), (interrupt) => tick({ campaigns: interruptedAfterRead(interrupt) }),
    );

    expect(await storedCampaign()).toMatchObject({ status: 'scheduled', sendAt: TOMORROW, sent: 0 });
    expect(fixture.sent).toEqual([]);
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
  });

  it('keeps the lease of another worker that started the campaign after the tick read it as due', async () => {
    await seedRecipients();
    await seedCampaign(due);
    const lockedUntil = '2026-09-09T10:00:50.000Z';

    const { waited, outcome } = await overlappedBy(async (deps) => {
      const read = { ...firstRun, status: 'scheduled' as const, sendAt: DELIVERY_NOW };
      const started = await deps.campaigns.transition(TENANT, CAMPAIGN, read, { status: 'running', startedAt: DELIVERY_NOW });
      const leased = await deps.campaigns.acquireLease(TENANT, CAMPAIGN, { workerId: 'other-worker', now: DELIVERY_NOW, lockedUntil });
      return { ok: started !== null && leased };
    }, (interrupt) => tick({ campaigns: interruptedAfterRead(interrupt) }));

    expect(await storedCampaign()).toMatchObject({ status: 'running', lockedBy: 'other-worker', lockedUntil, sent: 0 });
    expect(fixture.sent).toEqual([]);
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
  });

  it.each([
    ['cancelled', cancel, { status: 'cancelled' }],
    ['paused', pause, { status: 'paused', pausedReason: 'Paused by staff' }],
  ] as const)('keeps a campaign %s while the tick releases its lease', async (_state, change, expected) => {
    await seedRecipients();
    await seedCampaign(running);
    const { ticks, scheduler } = recordingScheduler();

    const { waited, outcome } = await overlappedBy(change, (interrupt) => tick({
      batchCap: 1, scheduler, campaigns: interruptedAfterRead(interrupt, readAfterSending(1)),
    }));

    expect(await storedCampaign()).toMatchObject({ ...expected, sent: 1 });
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: true, sent: 1 } });
    expect(ticks).toEqual([]);
  });

  it('keeps delivery counts and the lease of another worker while the tick releases its lease', async () => {
    await seedRecipients();
    await seedCampaign(running);
    const { ticks, scheduler } = recordingScheduler();
    const lockedUntil = '2026-09-09T10:05:00.000Z';

    const { waited, outcome } = await overlappedBy(async (deps) => {
      await deps.campaigns.addDeliveryCounts(TENANT, CAMPAIGN, { sent: 0, failed: 1 });
      return { ok: await deps.campaigns.acquireLease(TENANT, CAMPAIGN, { workerId: 'other-worker', now: lockedUntil, lockedUntil }) };
    }, (interrupt) => tick({ batchCap: 1, scheduler, campaigns: interruptedAfterRead(interrupt, readAfterSending(1)) }));

    expect(await storedCampaign()).toMatchObject({ status: 'running', sent: 1, failed: 1, lockedBy: 'other-worker', lockedUntil });
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: true, sent: 1 } });
    expect(ticks).toEqual([]);
  });

  it.each([
    ['cancelled', cancel, { status: 'cancelled' }],
    ['paused', pause, { status: 'paused', pausedReason: 'Paused by staff' }],
  ] as const)('keeps a campaign %s while the tick finishes it', async (_state, change, expected) => {
    await seedRecipients();
    await seedCampaign(running);

    const { waited, outcome } = await overlappedBy(change, (interrupt) => tick({ campaigns: interruptedAfterRead(interrupt, readAfterSending(2)) }));

    expect(await storedCampaign()).toMatchObject({ ...expected, sent: 2, finishedAt: null });
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: true, sent: 2 } });
  });

  it('keeps a cancellation while the tick finishes a campaign without recipients', async () => {
    await seedCampaign({ ...running, snapshotMaxMemberId: null, toSend: 0 });

    const { waited, outcome } = await overlappedBy(cancel, (interrupt) => tick({
      emailTransport: { ...fixture.deps.emailTransport, read: async (tenantId) => { await interrupt(); return fixture.deps.emailTransport.read(tenantId); } },
    }));

    expect(await storedCampaign()).toMatchObject({ status: 'cancelled', finishedAt: null });
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
  });
});

describe.each(SESSION_DEFAULTS)('development tick lock waits with %s as the session default', (isolation) => {
  useFixture(isolation);
  const running = { status: 'running' as const, sendAt: DELIVERY_NOW, startedAt: DELIVERY_NOW, snapshotMaxMemberId: 'member-2', toSend: 2 };

  const queueOneRecipient = async () => {
    await seedRecipients();
    await seedCampaign(running);
    expect(await tick({ batchCap: 1, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null } })).toMatchObject({ ok: true });
    const [send] = await fixture.deps.sends.listByCampaign(TENANT, CAMPAIGN);
    if (send === undefined) throw new Error('The recipient was not queued');
    return send;
  };

  it('finishes both recipients when the resumed tick waits for the earlier delivery count write', async () => {
    await seedRecipients();
    await seedCampaign(running);
    const scheduler = createDevMarketingScheduler();
    let countsWritten = (): void => undefined;
    const written = new Promise<void>((resolve) => { countsWritten = resolve; });
    let resumed: Promise<Awaited<ReturnType<typeof campaignTick>> | '40001'> | undefined;
    let settled = false;
    scheduler.setCampaignHandler(async (tenantId, campaignId) => {
      await written;
      resumed = campaignTick(deliveryWorkerCtx(tenantId), { campaignId, workerId: 'resumed-worker', tickSeconds: 50 }, {
        ...fixture.deps, scheduler, batchCap: 1,
      }).catch((cause: unknown): '40001' => {
        if (serializationFailure(cause)) return '40001';
        throw cause;
      }).finally(() => { settled = true; });
      await resumed;
    });
    let waited = false;
    const delivery = fixture.deps.delivery;
    const earlier = await tick({
      scheduler, batchCap: 1,
      ses: { send: async (message) => {
        expect(await pauseCampaign(deliveryCtx(), { campaignId: CAMPAIGN }, { ...fixture.deps, scheduler })).toMatchObject({ ok: true });
        expect(await pauseCampaign(deliveryCtx(), { campaignId: CAMPAIGN, resume: true }, { ...fixture.deps, scheduler })).toMatchObject({ ok: true });
        return fixture.deps.ses.send(message);
      } },
      delivery: { run: (tenantId, operation) => delivery.run(tenantId, (repos) => operation({
        ...repos, campaigns: { ...repos.campaigns, addDeliveryCounts: async (workspaceId, campaignId, counts) => {
          await repos.campaigns.addDeliveryCounts(workspaceId, campaignId, counts);
          const writers = await fixture.db.select({ pid: sql<number>`activity.pid` }).from(sql`pg_stat_activity as activity`).where(sql`
            activity.datname = current_database() and activity.state = 'idle in transaction'
            and exists (select 1 from pg_locks where pid = activity.pid and relation = 'campaigns'::regclass
              and mode = 'RowExclusiveLock' and granted)
          `);
          expect(writers).toHaveLength(1);
          const [writer] = writers;
          if (writer === undefined) throw new Error('The delivery transaction has no campaign lock');
          countsWritten();
          const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
          while (!settled && !waited && Date.now() < deadline) waited = await sessionBlockedBy(writer.pid);
        } },
      })) },
    });
    const resumedOutcome = await resumed;

    expect(waited).toBe(true);
    expect(earlier).toMatchObject({ ok: true, value: { sent: 1 } });
    expect.soft(resumedOutcome).not.toBe('40001');
    expect(await storedCampaign()).toMatchObject({ status: 'finished', sent: 2, toSend: 2 });
    expect(resumedOutcome).toMatchObject({ ok: true, value: { sent: 1 } });
    expect(fixture.sent.map((message) => message.to).sort()).toEqual(['member-1@example.test', 'member-2@example.test']);
  });

  it('keeps a standalone throttle claim after waiting for another claim', async () => {
    const input = { requested: 1, now: DELIVERY_NOW, ratePerSecond: 5, dailyQuota: 10000, sentLast24Hours: 0, quotaSnapshotAt: DELIVERY_NOW };
    expect(await fixture.deps.throttle.claim(TENANT, { ...input, requested: 0 })).toBe(true);

    const { waited, outcome } = await overlappedBy(
      async (deps) => ({ ok: await deps.throttle.claim(TENANT, input) }),
      async (interrupt) => { await interrupt(); return fixture.deps.throttle.claim(TENANT, input); },
    );

    expect(waited).toBe(true);
    expect(outcome).toBe(true);
  });

  it('keeps a standalone outbox deferral after waiting for a row write', async () => {
    await queueOneRecipient();
    const row = await fixture.deps.marketingOutbox.claim(TENANT, { workerId: WORKER, now: DELIVERY_NOW, lockedUntil: TOMORROW });
    if (row === null) throw new Error('The outbox row was not claimed');

    const { waited, outcome } = await overlappedBy(
      async (deps) => ({ ok: await deps.marketingOutbox.save(TENANT, { ...row, lastError: 'Earlier write' }) }),
      async (interrupt) => { await interrupt(); return fixture.deps.marketingOutbox.save(TENANT, { ...row, lockedBy: null, lockedUntil: null }); },
    );

    expect(waited).toBe(true);
    expect(outcome).toBe(true);
  });

  it.each(['without redaction lookup', 'with redaction lookup'] as const)('reads a dispatch send %s after waiting for its update', async (lookup) => {
    const send = await queueOneRecipient();

    const { waited, outcome } = await overlappedBy(
      async (deps) => ({ ok: await deps.sends.update(TENANT, { ...send, status: 'failed' }) !== null }),
      async (interrupt) => {
        await interrupt();
        return fixture.deps.sends.findById(TENANT, send.id, lookup === 'with redaction lookup' ? fixture.deps.hmac : undefined);
      },
    );

    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ id: send.id, status: 'failed' });
  });
});

describe.each(SESSION_DEFAULTS)('a staff change overlapping another committed change of the same campaign with %s as the session default', (isolation) => {
  const { expectAfterWaiting } = useFixture(isolation);
  const draft = { status: 'draft' as const };
  const contactDraft = { ...draft, audienceVersion: 2 as const, audience: EMPTY_AUDIENCE };
  const scheduled = { status: 'scheduled' as const, sendAt: TOMORROW };
  const running = { status: 'running' as const, sendAt: DELIVERY_NOW, startedAt: DELIVERY_NOW };
  const paused = { ...running, status: 'paused' as const, pausedReason: 'Paused by staff' };

  it.each<[string, string, StaffChange, StaffChange, Partial<typeof campaigns.$inferInsert>, Partial<Campaign>]>([
    ['pause', 'cancellation', pause, cancel, running, { status: 'cancelled', pausedReason: null }],
    ['cancellation', 'schedule', cancel, schedule, draft, { status: 'scheduled', sendAt: TOMORROW }],
    ['schedule', 'cancellation', schedule, cancel, draft, { status: 'cancelled', sendAt: null }],
    ['schedule', 'audience change', schedule, changeAudience, draft, { status: 'draft', sendAt: null, audienceVersion: 2, audience: EMPTY_AUDIENCE }],
    ['return to draft', 'cancellation', returnToDraft, cancel, scheduled, { status: 'cancelled', sendAt: TOMORROW }],
    ['edit of a draft', 'cancellation', edit, cancel, draft, { status: 'cancelled', subject: 'News' }],
    ['edit of a scheduled campaign', 'cancellation', edit, cancel, scheduled, { status: 'cancelled', subject: 'News' }],
    ['audience change', 'cancellation', changeAudience, cancel, draft, { status: 'cancelled', audienceVersion: 1 }],
    ['audience change', 'schedule', changeAudience, schedule, draft, { status: 'scheduled', sendAt: TOMORROW, audienceVersion: 1 }],
    ['pause', 'start of the next run', pause, inOrder(pause, resume), running, { status: 'running', pausedReason: null }],
    ['cancellation', 'start of the next run', cancel, inOrder(pause, resume), running, { status: 'running' }],
    ['cancellation', 'automatic pause of the next run', cancel, inOrder(resume, pauseAutomatically), paused, { status: 'paused', pausedReason: 'Reputation' }],
    ['schedule', 'edit of the product filter', schedule, narrowToProduct, draft, { status: 'draft', sendAt: null, ...PRODUCT_FILTER, toSend: 0 }],
    ['deletion', 'schedule', remove, schedule, draft, { status: 'scheduled', sendAt: TOMORROW }],
    ['deletion', 'cancellation', remove, cancel, draft, { status: 'cancelled' }],
  ])('refuses the %s that lost to the %s', async (_operation, _change, operation, change, before, after) => {
    await seedCampaign(before);

    const { waited, outcome } = await staffOverlap(operation, change);

    expect(await storedCampaign()).toMatchObject(after);
    expect(waited).toBe(true);
    expectAfterWaiting(outcome, { ok: false, error: { code: 'conflict' } });
  });

  it.each<[string, StaffChange, Partial<Campaign>]>([
    ['cancellation', cancel, { status: 'cancelled', pausedReason: 'Paused by staff' }],
    ['automatic pause of the next run', inOrder(resume, pauseAutomatically), { status: 'paused', pausedReason: 'Reputation' }],
  ])('refuses the resumption that lost to the %s', async (_change, change, after) => {
    await seedCampaign(paused);

    const { waited, outcome } = await staffOverlap(resume, change);

    expect(await storedCampaign()).toMatchObject(after);
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses the schedule of a contact audience that lost to the cancellation', async () => {
    await seedCampaign(contactDraft);

    const { waited, outcome } = await staffOverlap(schedule, cancel);

    expect(await storedCampaign()).toMatchObject({ status: 'cancelled', sendAt: null, audienceSnapshotId: null });
    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('schedules a draft whose text changed after the schedule read it', async () => {
    await seedRecipients();
    await seedCampaign(draft);

    const { waited, outcome } = await staffOverlap(schedule, edit);

    expect(await storedCampaign()).toMatchObject(isolation === 'read committed'
      ? { status: 'scheduled', sendAt: TOMORROW, subject: 'Edited', toSend: 2 }
      : { status: 'draft', sendAt: null, subject: 'Edited', toSend: 0 });
    expect(waited).toBe(true);
    expectAfterWaiting(outcome, { ok: true });
  });

  it('keeps a schedule that the edit of the same draft waited for', async () => {
    await seedCampaign(draft);

    const { waited, outcome } = await staffOverlap(edit, schedule);

    expect(await storedCampaign()).toMatchObject({ status: 'scheduled', sendAt: TOMORROW, subject: isolation === 'read committed' ? 'Edited' : 'News' });
    expect(waited).toBe(true);
    expectAfterWaiting(outcome, { ok: true });
  });
});

describe.each(['database', 'in-memory'] as const)('campaign writes of the %s repository', (kind) => {
  useFixture('read committed');
  const LEASED_UNTIL = '2026-09-09T10:01:00.000Z';
  const leased = { status: 'running' as const, lockedBy: WORKER, lockedUntil: LEASED_UNTIL };
  const release = { workerId: WORKER, lockedUntil: DELIVERY_NOW };
  const finish = { workerId: WORKER, finishedAt: DELIVERY_NOW };

  const repositoryWith = async (values: Partial<typeof campaigns.$inferInsert>): Promise<CampaignRepository> => {
    await seedCampaign(values);
    const stored = await storedCampaign();
    if (stored === null) throw new Error('The campaign was not stored');
    return kind === 'database' ? createCampaignRepository(fixture.db) : new InMemoryCampaignRepository([stored]);
  };

  const changedAfterRead = async (repository: CampaignRepository, change: StaffChange, operation: StaffChange) => {
    const readStored = repository.findById.bind(repository);
    const deps = { ...fixture.deps, campaigns: repository };
    vi.spyOn(repository, 'findById').mockImplementationOnce(async (tenantId, campaignId) => {
      const read = await readStored(tenantId, campaignId);
      expect(await change(deps)).toMatchObject({ ok: true });
      return read;
    });
    return operation(deps);
  };

  describe.each([
    ['without a lease', { lockedBy: null, lockedUntil: null }],
    ['with its expired lease', { lockedBy: WORKER, lockedUntil: DELIVERY_NOW }],
    ['with another worker\'s expired lease', { lockedBy: 'other-worker', lockedUntil: DELIVERY_NOW }],
  ])('lease acquisition %s', (_description, storedLease) => {
    it.each(['draft', 'scheduled', 'paused', 'cancelled', 'finished'] as const)('refuses a %s campaign without changing it', async (status) => {
      const repository = await repositoryWith({ status, ...storedLease, sent: 17, failed: 3, skipped: 5, errorCount: 2, cursorContactId: 'preserved-cursor' });
      const stored = await repository.findById(TENANT, CAMPAIGN);
      const lease = { workerId: WORKER, now: DELIVERY_NOW, lockedUntil: LEASED_UNTIL };

      expect(await repository.acquireLease('delivery-b', CAMPAIGN, lease)).toBe(false);
      expect(await repository.acquireLease(TENANT, CAMPAIGN, lease)).toBe(false);
      expect(await repository.findById(TENANT, CAMPAIGN)).toEqual(stored);
      expect(await repository.findRunNumber(TENANT, CAMPAIGN)).toBe(0);
    });
  });

  it('takes an available running lease, refuses an active lease, and takes it again at expiry', async () => {
    const repository = await repositoryWith({ status: 'running' });
    const lease = { workerId: WORKER, now: DELIVERY_NOW, lockedUntil: LEASED_UNTIL };

    expect(await repository.acquireLease('delivery-b', CAMPAIGN, lease)).toBe(false);
    expect(await repository.acquireLease(TENANT, CAMPAIGN, lease)).toBe(true);
    expect(await repository.acquireLease(TENANT, CAMPAIGN, lease)).toBe(false);
    expect(await repository.acquireLease(TENANT, CAMPAIGN, { ...lease, workerId: 'other-worker' })).toBe(false);
    expect(await repository.acquireLease(TENANT, CAMPAIGN, { ...lease, now: LEASED_UNTIL, lockedUntil: TOMORROW })).toBe(true);
    expect(await repository.acquireLease(TENANT, CAMPAIGN, { ...lease, workerId: 'other-worker', now: TOMORROW, lockedUntil: TOMORROW })).toBe(true);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ status: 'running', lockedBy: 'other-worker', lockedUntil: TOMORROW });
  });

  it.each<[string, string, StaffChange, StaffChange, Partial<typeof campaigns.$inferInsert>, Partial<Campaign>]>([
    ['resumption', 'the next run was paused automatically', resume, inOrder(resume, pauseAutomatically), { status: 'paused', pausedReason: 'Paused by staff' }, { status: 'paused', pausedReason: 'Reputation' }],
    ['pause', 'the next run started', pause, inOrder(pause, resume), { status: 'running' }, { status: 'running', pausedReason: null }],
    ['cancellation', 'the next run started', cancel, inOrder(pause, resume), { status: 'running' }, { status: 'running' }],
    ['schedule', 'an edit changed the product filter', schedule, narrowToProduct, { status: 'draft' }, { status: 'draft', sendAt: null, ...PRODUCT_FILTER, toSend: 0 }],
  ])('refuses a %s when %s after its read', async (_operation, _change, operation, change, before, after) => {
    await seedRecipients();
    const repository = await repositoryWith(before);

    expect(await changedAfterRead(repository, change, operation)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject(after);
  });

  it.each([
    ['status', { status: 'cancelled' as const }],
    ['send time', { status: 'scheduled' as const, sendAt: TOMORROW }],
    ['audience version', { status: 'scheduled' as const, sendAt: DELIVERY_NOW, audienceVersion: 2 as const }],
  ])('refuses a transition when the %s is not the one that was read', async (_field, stored) => {
    const repository = await repositoryWith(stored);
    const read = { ...firstRun, status: 'scheduled' as const, sendAt: DELIVERY_NOW };

    expect(await repository.transition(TENANT, CAMPAIGN, read, { status: 'running', startedAt: DELIVERY_NOW })).toBeNull();
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ ...stored, startedAt: null });
  });

  it.each<[string, string, string, Partial<Campaign>, Partial<CampaignReadState>, CampaignTransitionChanges, boolean]>([
    ['refuses', 'a cancellation', 'of another run', {}, { runNumber: 1 }, { status: 'cancelled' }, false],
    ['refuses', 'a schedule', 'of another run', {}, { runNumber: 1 }, { status: 'scheduled' }, false],
    ['refuses', 'a schedule', 'read before a product filter was set', PRODUCT_FILTER, {}, { status: 'scheduled' }, false],
    ['refuses', 'a schedule', 'read before the product filter was removed', {}, PRODUCT_FILTER, { status: 'scheduled' }, false],
    ['refuses', 'a schedule', 'read with another consent definition', {}, { consentDefinitionId: 'other-consent' }, { status: 'scheduled' }, false],
    ['accepts', 'a schedule', 'read with the stored product filter', PRODUCT_FILTER, PRODUCT_FILTER, { status: 'scheduled' }, true],
    ['accepts', 'a cancellation', 'read before a product filter was set', PRODUCT_FILTER, {}, { status: 'cancelled' }, true],
  ])('%s %s %s', async (_verb, _operation, _read, stored, read, changes, accepted) => {
    const repository = await repositoryWith({ status: 'draft', ...stored });

    expect(await repository.transition(TENANT, CAMPAIGN, { ...firstRun, status: 'draft', ...read }, changes) !== null).toBe(accepted);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ status: accepted ? changes.status : 'draft' });
  });

  it('writes only the named columns of a transition', async () => {
    const progress = { sent: 17, failed: 3, skipped: 5, errorCount: 2, cursorContactId: 'preserved-cursor' };
    const repository = await repositoryWith({ status: 'scheduled', sendAt: DELIVERY_NOW, ...progress });
    const read = { ...firstRun, status: 'scheduled' as const, sendAt: DELIVERY_NOW };

    expect(await repository.transition('delivery-b', CAMPAIGN, read, { status: 'cancelled' })).toBeNull();
    expect(await repository.transition(TENANT, CAMPAIGN, read, { status: 'cancelled' }))
      .toMatchObject({ status: 'cancelled', sendAt: DELIVERY_NOW, ...progress, subject: 'News' });
  });

  it.each([
    ['refuses', 'content', 'a cancelled campaign', { status: 'cancelled' as const }, { subject: 'Edited' }, false],
    ['refuses', 'content', 'a scheduled contact campaign', { status: 'scheduled' as const, audienceVersion: 2 as const }, { subject: 'Edited' }, false],
    ['refuses', 'an audience', 'a scheduled campaign', { status: 'scheduled' as const }, { audience: EMPTY_AUDIENCE }, false],
    ['accepts', 'content', 'a scheduled campaign', { status: 'scheduled' as const }, { subject: 'Edited' }, true],
    ['accepts', 'an audience', 'a draft', { status: 'draft' as const }, { audience: EMPTY_AUDIENCE }, true],
  ])('%s %s for %s', async (_verb, _change, _campaign, stored, changes, accepted) => {
    const repository = await repositoryWith(stored);

    expect(await repository.updateContent('delivery-b', CAMPAIGN, changes)).toBeNull();
    expect(await repository.updateContent(TENANT, CAMPAIGN, changes) !== null).toBe(accepted);
    expect(await repository.findById(TENANT, CAMPAIGN))
      .toMatchObject({ ...stored, ...(accepted ? changes : { subject: 'News', audience: null }) });
  });

  it.each([
    ['a paused campaign', { ...leased, status: 'paused' as const }],
    ['a cancelled campaign', { ...leased, status: 'cancelled' as const }],
    ['a finished campaign', { ...leased, status: 'finished' as const }],
    ['a campaign leased to another worker', { ...leased, lockedBy: 'other-worker' }],
    ['a campaign without a lease', { ...leased, lockedBy: null, lockedUntil: null }],
  ])('neither releases nor finishes %s', async (_campaign, stored) => {
    const repository = await repositoryWith(stored);

    expect(await repository.releaseLease(TENANT, CAMPAIGN, release)).toBe(false);
    expect(await repository.finish(TENANT, CAMPAIGN, finish)).toBe(false);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ ...stored, finishedAt: null });
  });

  it('releases and finishes a running campaign for the worker that holds its lease', async () => {
    const progress = { sent: 17, failed: 3, skipped: 5, errorCount: 2, cursorContactId: 'preserved-cursor' };
    const repository = await repositoryWith({ ...leased, ...progress });

    expect(await repository.finish('delivery-b', CAMPAIGN, finish)).toBe(false);
    expect(await repository.releaseLease('delivery-b', CAMPAIGN, release)).toBe(false);
    expect(await repository.releaseLease(TENANT, CAMPAIGN, release)).toBe(true);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ status: 'running', lockedBy: null, lockedUntil: DELIVERY_NOW });
    expect(await repository.acquireLease(TENANT, CAMPAIGN, { workerId: WORKER, now: DELIVERY_NOW, lockedUntil: LEASED_UNTIL })).toBe(true);
    expect(await repository.finish(TENANT, CAMPAIGN, finish)).toBe(true);
    expect(await repository.findById(TENANT, CAMPAIGN))
      .toMatchObject({ ...progress, status: 'finished', finishedAt: DELIVERY_NOW, lockedBy: null, lockedUntil: null });
  });

  it.each([
    ['pauses', 'a running campaign for the worker that holds its lease', leased, { workerId: WORKER }, { status: 'paused', pausedReason: 'Reputation', lockedBy: null, lockedUntil: null }],
    ['does not pause', 'a running campaign for a worker without its lease', { ...leased, lockedBy: 'other-worker' }, { workerId: WORKER }, {}],
    ['does not pause', 'a cancelled campaign for the worker that holds its lease', { ...leased, status: 'cancelled' as const }, { workerId: WORKER }, {}],
    ['pauses', 'a running campaign for its run and keeps the lease', leased, { runNumber: 0 }, { status: 'paused', pausedReason: 'Reputation' }],
    ['does not pause', 'a running campaign for another run', leased, { runNumber: 1 }, {}],
    ['does not pause', 'a cancelled campaign for its run', { ...leased, status: 'cancelled' as const }, { runNumber: 0 }, {}],
  ])('%s %s', async (_verb, _campaign, stored, decidedFor, expected) => {
    const repository = await repositoryWith(stored);

    await repository.pauseRunning('delivery-b', CAMPAIGN, 'Reputation', decidedFor);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ ...stored, pausedReason: null });
    await repository.pauseRunning(TENANT, CAMPAIGN, 'Reputation', decidedFor);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ ...stored, pausedReason: null, ...expected });
  });

  it.each(['draft', 'scheduled', 'paused'] as const)('raises the run number once when a %s campaign enters running', async (status) => {
    const repository = await repositoryWith({ status });

    expect(await repository.transition('delivery-b', CAMPAIGN, { ...firstRun, status }, { status: 'running' })).toBeNull();
    expect(await repository.transition(TENANT, CAMPAIGN, { ...firstRun, status: 'cancelled' }, { status: 'running' })).toBeNull();
    expect(await repository.findRunNumber(TENANT, CAMPAIGN)).toBe(0);
    expect(await repository.transition(TENANT, CAMPAIGN, { ...firstRun, status }, { status: 'running' })).toMatchObject({ status: 'running' });
    expect(await repository.findRunNumber(TENANT, CAMPAIGN)).toBe(1);
    expect(await repository.transition(TENANT, CAMPAIGN, { ...firstRun, status: 'running', runNumber: 1 }, { status: 'running', startedAt: DELIVERY_NOW }))
      .toMatchObject({ startedAt: DELIVERY_NOW });
    expect(await repository.findRunNumber(TENANT, CAMPAIGN)).toBe(1);
  });

  it('raises the run number of a campaign created as running only when it runs again', async () => {
    const repository = await repositoryWith({});
    const stored = await repository.findById(TENANT, CAMPAIGN);
    if (stored === null) throw new Error('The campaign was not stored');
    const created = { ...stored, id: 'campaign-created-running', status: 'running' as const };

    await repository.create(TENANT, created);
    expect(await repository.findRunNumber(TENANT, created.id)).toBe(0);
    await repository.transition(TENANT, created.id, { ...firstRun, status: 'running' }, { status: 'paused' });
    expect(await repository.findRunNumber(TENANT, created.id)).toBe(0);
    await repository.transition(TENANT, created.id, { ...firstRun, status: 'paused' }, { status: 'running' });
    expect(await repository.findRunNumber(TENANT, created.id)).toBe(1);
  });

  it('deletes only a draft of the same workspace', async () => {
    const repository = await repositoryWith({ status: 'draft' });

    expect(await repository.deleteDraft('delivery-b', CAMPAIGN)).toBe(false);
    expect(await repository.transition(TENANT, CAMPAIGN, { ...firstRun, status: 'draft' }, { status: 'cancelled' })).not.toBeNull();
    expect(await repository.deleteDraft(TENANT, CAMPAIGN)).toBe(false);
    expect(await repository.findById(TENANT, CAMPAIGN)).toMatchObject({ status: 'cancelled' });
  });

  it('deletes a draft', async () => {
    const repository = await repositoryWith({ status: 'draft' });

    expect(await repository.deleteDraft(TENANT, CAMPAIGN)).toBe(true);
    expect(await repository.findById(TENANT, CAMPAIGN)).toBeNull();
  });
});
