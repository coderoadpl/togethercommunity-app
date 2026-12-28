import { InMemoryCampaignRepository } from '#core/server/testing/marketing-fakes.js';
import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CampaignRepository } from '#core/server/index.js';
import { appError, err } from '#core/domain/index.js';
import { addMarketingListContacts, campaignTick, cancelCampaign, createCampaign, createMarketingList, dispatchMarketingOutbox, pauseCampaign, scheduleCampaign } from '#core/server/index.js';
import { createDevMarketingScheduler } from '../scheduler/marketing.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { campaigns, campaignSends, marketingOutbox, tenantSesSettings, members } from './schema.js';

let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
afterEach(async () => { vi.useRealTimers(); await fixture?.close(); });

const setup = async (mode: 'release' | 'finish' | 'empty finish' = 'release') => {
  fixture = await createContactCampaignFixture();
  const contact = await fixture.directory.contacts.upsertByEmail('delivery-a', { email: 'recipient@example.test', displayName: 'Recipient' });
  if (mode === 'release') await fixture.consent(contact.contact.email);
  const list = directoryValue(await createMarketingList(deliveryCtx(), { key: 'recipients', name: 'Recipients' }, fixture.directory)).list;
  directoryValue(await addMarketingListContacts(deliveryCtx(), { listId: list.id, contactIds: [contact.contact.id] }, fixture.directory));
  const draft = directoryValue(await createCampaign(deliveryCtx(), {
    name: 'Campaign', subject: 'Hello', bodyHtml: '<p>Hello</p>', consentDefinitionId: 'consent',
    audience: { version: 2, includeLists: mode === 'empty finish' ? [] : [list.id], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: false },
  }, fixture.deps));
  return directoryValue(await scheduleCampaign(deliveryCtx(), { campaignId: draft.id, sendAt: DELIVERY_NOW }, fixture.deps));
};

const campaignWhere = (campaignId: string) => and(eq(campaigns.tenantId, 'delivery-a'), eq(campaigns.id, campaignId));
const preservedProgress = { sent: 17, failed: 3, skipped: 5, errorCount: 2, cursorContactId: 'preserved-cursor' };

const stop = async (campaignId: string, action: 'paused' | 'cancelled' | 'replaced') => {
  if (action === 'paused') directoryValue(await pauseCampaign(deliveryCtx(), { campaignId }, fixture.deps));
  else if (action === 'cancelled') directoryValue(await cancelCampaign(deliveryCtx(), { campaignId }, fixture.deps));
  else await fixture.db.update(campaigns).set({ lockedBy: 'replacement', lockedUntil: '2026-09-09T10:01:00.000Z' }).where(campaignWhere(campaignId));
  await fixture.db.update(campaigns).set(preservedProgress).where(campaignWhere(campaignId));
  const stored = await fixture.deps.campaigns.findById('delivery-a', campaignId);
  if (stored === null) throw new Error('The campaign was not stored');
  return action === 'replaced' ? stored : { ...stored, lockedBy: null, lockedUntil: null };
};

const dispatch = () => dispatchMarketingOutbox(deliveryWorkerCtx(), {
  workerId: 'dispatcher', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10,
}, fixture.deps);

describe('campaign worker state writes on PostgreSQL', () => {
  it('can send a legacy campaign to a changed member address after a cursor rewind and new consent', async () => {
    fixture = await createContactCampaignFixture();
    await fixture.db.insert(members).values({ id: 'legacy-member', tenantId: 'delivery-a', userId: 'legacy-user', email: 'first@example.test', displayName: 'Member', createdAt: DELIVERY_NOW });
    await fixture.consent('first@example.test', 'legacy-member');
    const draft = directoryValue(await createCampaign(deliveryCtx(), { name: 'Legacy', subject: 'Hello', bodyHtml: '<p>Hello</p>', consentDefinitionId: 'consent' }, fixture.deps));
    const scheduled = directoryValue(await scheduleCampaign(deliveryCtx(), { campaignId: draft.id, sendAt: DELIVERY_NOW }, fixture.deps));
    const tick = () => campaignTick(deliveryWorkerCtx(), { campaignId: draft.id, workerId: crypto.randomUUID(), tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null } }));
    directoryValue(await tick());
    directoryValue(await dispatch());
    expect(fixture.sent).toHaveLength(1);
    await fixture.db.update(members).set({ email: 'second@example.test' }).where(eq(members.id, 'legacy-member'));
    await fixture.consent('second@example.test', 'legacy-member');
    await fixture.db.update(campaigns).set({ status: 'running', cursorMemberId: null, lockedBy: null, lockedUntil: null }).where(eq(campaigns.id, scheduled.id));
    directoryValue(await tick());
    directoryValue(await dispatch());
    const sends = await fixture.db.select().from(campaignSends);
    expect(sends).toHaveLength(2);
    expect(sends.every((send) => send.memberId === 'legacy-member')).toBe(true);
    expect(await fixture.db.select().from(marketingOutbox)).toHaveLength(2);
    expect(fixture.sent.map((message) => message.to).sort()).toEqual(['first@example.test', 'second@example.test']);
  });

  it.each(['paused', 'cancelled', 'finished'] as const)('does not enumerate if the campaign becomes %s before lease acquisition', async (status) => {
    const campaign = await setup();
    let acquired: boolean | undefined;
    const acquireLease: CampaignRepository['acquireLease'] = async (tenantId, campaignId, input) => {
      await fixture.db.update(campaigns).set({ status }).where(campaignWhere(campaignId));
      acquired = await fixture.deps.campaigns.acquireLease(tenantId, campaignId, input);
      return acquired;
    };

    const result = await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps, campaigns: { ...fixture.deps.campaigns, acquireLease },
    });

    expect(fixture.sent).toHaveLength(0);
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(0);
    expect(await fixture.db.select().from(marketingOutbox)).toHaveLength(0);
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status, cursorContactId: null, sent: 0, lockedBy: null, lockedUntil: null });
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(1);
    expect(acquired).toBe(false);
    expect(result).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
  });

  it.each([
    ['finish', 'replaced'], ['empty finish', 'paused'], ['empty finish', 'replaced'],
  ] as const)('refuses %s after the campaign is %s without overwriting progress or scheduling', async (mode, action) => {
    const campaign = await setup(mode);
    let stopped: Awaited<ReturnType<typeof stop>> | undefined;
    let scheduled = 0;
    const result = await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns, findById: async (tenantId, campaignId) => {
        const read = await fixture.deps.campaigns.findById(tenantId, campaignId);
        if (mode === 'finish' && read?.status === 'running' && read.cursorContactId !== null) stopped = await stop(campaignId, action);
        return read;
      } },
      outbox: { ...fixture.deps.outbox, hasPendingForTenant: async () => {
        if (mode === 'empty finish') stopped = await stop(campaign.id, action);
        return false;
      } },
      marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
      scheduler: { ...fixture.deps.scheduler, scheduleCampaignTick: async () => { scheduled += 1; return { ok: true, value: undefined }; } },
    });

    expect(result).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(stopped).toBeDefined();
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stopped);
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(1);
    expect(scheduled).toBe(0);
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(mode === 'empty finish' ? 0 : 1);
    expect(fixture.sent).toHaveLength(0);
  });

  it.each(['paused', 'replaced'] as const)('does not automatically pause a campaign that was %s during the reputation read', async (action) => {
    const campaign = await setup();
    await fixture.db.update(tenantSesSettings).set({ autoPauseOnCritical: true }).where(eq(tenantSesSettings.tenantId, 'delivery-a'));
    let stopped: Awaited<ReturnType<typeof stop>> | undefined;
    const result = await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps,
      events: { ...fixture.deps.events, reputationCounts: async () => {
        stopped = await stop(campaign.id, action);
        return { sends: 100, hardBounces: 10, complaints: 0 };
      } },
    });

    expect(result).toMatchObject({ ok: true, value: { sent: 0 } });
    expect(stopped).toBeDefined();
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stopped);
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(1);
    expect(fixture.sent).toHaveLength(0);
  });

  it.each(['paused', 'cancelled', 'resumed'] as const)('does not replace a %s campaign with a stale dispatcher automatic pause', async (action) => {
    const campaign = await setup();
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
    }));
    const delivery = fixture.deps.delivery;
    let stopped: Awaited<ReturnType<CampaignRepository['findById']>> = null;
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), {
      workerId: 'dispatcher', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10, errorThreshold: 1,
    }, {
      ...fixture.deps,
      ses: { send: async () => err({ kind: 'rejected', detail: 'Rejected' }) },
      delivery: { run: (tenantId, operation) => delivery.run(tenantId, (repos) => operation({
        ...repos, campaigns: { ...repos.campaigns, findById: async (workspaceId, campaignId) => {
          const read = await repos.campaigns.findById(workspaceId, campaignId);
          if (read?.status === 'running' && read.errorCount > 0) {
            const runNumber = await repos.campaigns.findRunNumber(workspaceId, campaignId);
            if (runNumber === null) throw new Error('The campaign has no run number');
            const status = action === 'cancelled' ? 'cancelled' : 'paused';
            const changed = await repos.campaigns.transition(workspaceId, campaignId, { ...read, runNumber }, { status, pausedReason: 'Staff decision' });
            if (changed === null) throw new Error('The staff change was refused');
            if (action === 'resumed') {
              expect(await repos.campaigns.transition(workspaceId, campaignId, { ...changed, runNumber }, { status: 'running', pausedReason: null })).not.toBeNull();
            }
            await repos.campaigns.advanceCursor(workspaceId, campaignId, { cursorContactId: 'preserved-cursor', sentDelta: 17, failedDelta: 0 });
            stopped = await repos.campaigns.findById(workspaceId, campaignId);
          }
          return read;
        } },
      })) },
    });

    expect(result).toMatchObject({ ok: true });
    expect(stopped).not.toBeNull();
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stopped);
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(action === 'resumed' ? 2 : 1);
    directoryValue(await dispatch());
    expect(fixture.sent).toHaveLength(0);
    expect((await fixture.db.select().from(marketingOutbox))[0]?.status).toBe('failed');
  });
});

describe('campaign resumption with the development scheduler', () => {
  it('restores a lost tick after a pause before lease acquisition and waits for daily quota to return', async () => {
    const campaign = await setup();
    const scheduler = createDevMarketingScheduler();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(DELIVERY_NOW);
    await fixture.db.update(tenantSesSettings).set({ quotaSentLast24Hours: 10000 }).where(eq(tenantSesSettings.tenantId, 'delivery-a'));
    const ticks: Array<ReturnType<typeof campaignTick>> = [];
    let pauseBeforeLease = true;
    const acquireLease: CampaignRepository['acquireLease'] = async (tenantId, campaignId, input) => {
      if (pauseBeforeLease) {
        pauseBeforeLease = false;
        directoryValue(await pauseCampaign(deliveryCtx(), { campaignId }, { ...fixture.deps, scheduler }));
      }
      return fixture.deps.campaigns.acquireLease(tenantId, campaignId, input);
    };
    scheduler.setCampaignHandler(async (tenantId, campaignId) => {
      const tick = campaignTick(deliveryWorkerCtx(tenantId), { campaignId, workerId: 'development-worker', tickSeconds: 50 }, {
        ...fixture.deps, scheduler, campaigns: { ...fixture.deps.campaigns, acquireLease },
      });
      ticks.push(tick);
      await tick;
    });

    directoryValue(await scheduler.scheduleCampaignTick('delivery-a', campaign.id, DELIVERY_NOW));
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.all(ticks)).toMatchObject([{ ok: true, value: { leased: false, sent: 0 } }]);
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status: 'paused', sent: 0 });
    directoryValue(await pauseCampaign(deliveryCtx(), { campaignId: campaign.id, resume: true }, { ...fixture.deps, scheduler }));
    await Promise.resolve();
    await Promise.all(ticks);
    expect(fixture.sent).toHaveLength(0);
    await fixture.db.update(tenantSesSettings).set({ quotaSentLast24Hours: 0 }).where(eq(tenantSesSettings.tenantId, 'delivery-a'));
    fixture.setNow('2026-09-09T10:00:50.000Z');
    await vi.advanceTimersByTimeAsync(50_000);
    await Promise.all(ticks);

    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status: 'finished', sent: 1 });
    expect(fixture.sent.map((message) => message.to)).toEqual(['recipient@example.test']);
    expect(await fixture.deps.sends.listByCampaign('delivery-a', campaign.id)).toMatchObject([{ status: 'sent' }]);
  });

  it('does not duplicate a recipient when the earlier tick leases the resumed run before its queued tick', async () => {
    const campaign = await setup();
    const scheduler = createDevMarketingScheduler();
    let markLeased = (): void => undefined;
    const leased = new Promise<void>((resolve) => { markLeased = resolve; });
    let finishResumedTick = (): void => undefined;
    const resumedTickFinished = new Promise<void>((resolve) => { finishResumedTick = resolve; });
    let resumed: Awaited<ReturnType<typeof campaignTick>> | undefined;
    scheduler.setCampaignHandler(async (tenantId, campaignId) => {
      await leased;
      expect(await fixture.deps.campaigns.findById(tenantId, campaignId)).toMatchObject({
        status: 'running', lockedBy: 'earlier-worker', lockedUntil: '2026-09-09T10:00:50.000Z',
      });
      resumed = await campaignTick(deliveryWorkerCtx(tenantId), { campaignId, workerId: 'resumed-worker', tickSeconds: 50 }, { ...fixture.deps, scheduler });
      finishResumedTick();
    });
    const acquireLease: CampaignRepository['acquireLease'] = async (tenantId, campaignId, input) => {
      directoryValue(await pauseCampaign(deliveryCtx(), { campaignId }, { ...fixture.deps, scheduler }));
      directoryValue(await pauseCampaign(deliveryCtx(), { campaignId, resume: true }, { ...fixture.deps, scheduler }));
      const acquired = await fixture.deps.campaigns.acquireLease(tenantId, campaignId, input);
      expect(acquired).toBe(true);
      markLeased();
      return acquired;
    };
    const earlier = await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'earlier-worker', tickSeconds: 50 }, {
      ...fixture.deps, scheduler, campaigns: { ...fixture.deps.campaigns, acquireLease },
      emailTransport: { ...fixture.deps.emailTransport, read: async (tenantId) => {
        await resumedTickFinished;
        return fixture.deps.emailTransport.read(tenantId);
      } },
    });

    expect(resumed).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
    expect(earlier).toMatchObject({ ok: true, value: { leased: true, sent: 1 } });
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(2);
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status: 'finished', sent: 1 });
    expect(fixture.sent.map((message) => message.to)).toEqual(['recipient@example.test']);
    expect(await fixture.deps.sends.listByCampaign('delivery-a', campaign.id)).toMatchObject([{ status: 'sent' }]);
  });

  it('returns a resume scheduling failure without rolling back the successful transition', async () => {
    const campaign = await setup();
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
    }));
    directoryValue(await pauseCampaign(deliveryCtx(), { campaignId: campaign.id }, fixture.deps));
    const failure = err(appError('internal', 'Scheduling failed'));

    expect(await pauseCampaign(deliveryCtx(), { campaignId: campaign.id, resume: true }, {
      ...fixture.deps, scheduler: { ...fixture.deps.scheduler, enqueueCampaignTick: async () => failure },
    })).toEqual(failure);
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status: 'running' });
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(2);
  });
});

describe.each(['PostgreSQL', 'memory'] as const)('campaign resume eligibility on %s', (backend) => {
  it('refuses resume of a campaign scheduled for tomorrow without starting delivery', async () => {
    const scheduled = await setup();
    await fixture.db.update(campaigns).set({ sendAt: '2026-09-10T10:00:00.000Z' }).where(eq(campaigns.id, scheduled.id));
    const initial = await fixture.deps.campaigns.findById('delivery-a', scheduled.id);
    if (initial === null) throw new Error('The campaign was not stored');
    const repository = backend === 'PostgreSQL' ? fixture.deps.campaigns : new InMemoryCampaignRepository([initial]);
    const deps = { ...fixture.deps, campaigns: { ...fixture.deps.campaigns,
      findById: repository.findById.bind(repository), findRunNumber: repository.findRunNumber.bind(repository),
      transition: repository.transition.bind(repository),
    } };
    expect(await pauseCampaign(deliveryCtx(), { campaignId: initial.id, resume: true }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await repository.findById('delivery-a', initial.id)).toEqual(initial);
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: initial.id, workerId: 'early', tickSeconds: 50 }, withWorkspaceEmailTransport(deps)));
    expect(fixture.sent).toHaveLength(0);
  });
});
