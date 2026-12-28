import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { err } from '#core/domain/index.js';
import { addMarketingListContacts, campaignTick, cancelCampaign, createCampaign, createMarketingList, dispatchMarketingOutbox, pauseCampaign, scheduleCampaign, updateMarketingCampaign, setMarketingCampaignAudience } from '#core/server/index.js';
import type { CampaignRepository } from '#core/server/index.js';
import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { InMemoryCampaignRepository } from '#core/server/testing/marketing-fakes.js';
import { campaignBarrier, createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { campaigns, campaignSends, marketingOutbox, tenantSesSettings, members } from './schema.js';

let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
afterEach(async () => { await fixture?.close(); });

const setup = async (mode: 'release' | 'finish' | 'empty finish' = 'release') => {
  fixture = await createContactCampaignFixture();
  const contact = await fixture.directory.contacts.upsertByEmail('delivery-a', { email: 'recipient@example.test', displayName: 'Recipient' });
  if (mode === 'release') await fixture.consent(contact.contact.email);
  const list = directoryValue(await createMarketingList(deliveryCtx(), { key: 'recipients', name: 'Recipients' }, fixture.directory)).list;
  directoryValue(await addMarketingListContacts(deliveryCtx(), { listId: list.id, contactIds: [contact.contact.id] }, fixture.directory));
  const draft = directoryValue(await createCampaign(deliveryCtx(), {
    name: 'Campaign', subject: 'Hello', bodyHtml: '<p>Hello</p>', consentDefinitionId: 'consent',
    ...(mode === 'empty finish' ? {} : { audience: { version: 2 as const, includeLists: [list.id], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: false } }),
  }, fixture.deps));
  return directoryValue(await scheduleCampaign(deliveryCtx(), { campaignId: draft.id, sendAt: DELIVERY_NOW }, fixture.deps));
};

const dispatch = () => dispatchMarketingOutbox(deliveryWorkerCtx(), {
  workerId: 'dispatcher', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10,
}, fixture.deps);

const stop = async (campaignId: string, action: 'paused' | 'cancelled' | 'replaced') => {
  if (action === 'paused') directoryValue(await pauseCampaign(deliveryCtx(), { campaignId }, fixture.deps));
  else if (action === 'cancelled') directoryValue(await cancelCampaign(deliveryCtx(), { campaignId }, fixture.deps));
  else await fixture.db.update(campaigns).set({ lockedBy: 'replacement', lockedUntil: '2026-09-09T10:01:00.000Z' })
    .where(and(eq(campaigns.tenantId, 'delivery-a'), eq(campaigns.id, campaignId)));
  await fixture.db.update(campaigns).set({ sent: 17, failed: 3, skipped: 5, errorCount: 2, cursorContactId: 'preserved-cursor' })
    .where(and(eq(campaigns.tenantId, 'delivery-a'), eq(campaigns.id, campaignId)));
};

const heldRead = (reached: ReturnType<typeof campaignBarrier>, resume: ReturnType<typeof campaignBarrier>, predicate: (row: Awaited<ReturnType<CampaignRepository['findById']>>) => boolean): CampaignRepository['findById'] => async (tenantId, campaignId) => {
  const read = await fixture.deps.campaigns.findById(tenantId, campaignId);
  if (predicate(read)) {
    reached.resolve();
    await resume.promise;
  }
  return read;
};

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
    await fixture.deps.campaigns.update('delivery-a', { ...scheduled, status: 'running', cursorMemberId: null, lockedBy: null, lockedUntil: null });
    directoryValue(await tick());
    directoryValue(await dispatch());
    const sends = await fixture.db.select().from(campaignSends);
    expect(sends).toHaveLength(2);
    expect(sends.every((send) => send.memberId === 'legacy-member')).toBe(true);
    expect(await fixture.db.select().from(marketingOutbox)).toHaveLength(2);
    expect(fixture.sent.map((message) => message.to).sort()).toEqual(['first@example.test', 'second@example.test']);
  });

  it('does not enqueue or deliver a second message when a cursor is rewound', async () => {
    const scheduled = await setup();
    const tickDeps = withWorkspaceEmailTransport({ ...fixture.deps, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null } });
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: scheduled.id, workerId: 'worker', tickSeconds: 50 }, tickDeps));
    directoryValue(await dispatch());
    expect(fixture.sent).toHaveLength(1);
    const progressed = await fixture.deps.campaigns.findById('delivery-a', scheduled.id);
    if (progressed === null) throw new Error('Campaign disappeared');
    await fixture.deps.campaigns.update('delivery-a', { ...progressed, status: 'running', cursorContactId: null, sent: 0, lockedBy: null, lockedUntil: null });
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: scheduled.id, workerId: 'retry', tickSeconds: 50 }, tickDeps));
    directoryValue(await dispatch());
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(1);
    expect(await fixture.db.select().from(marketingOutbox)).toHaveLength(1);
    expect(fixture.sent).toHaveLength(1);
  });

  it.each(['draft', 'scheduled', 'paused', 'cancelled', 'finished'] as const)('does not take a lease on a %s campaign in PostgreSQL or memory', async (status) => {
    const read = await setup();
    const stored = { ...read, status };
    await fixture.deps.campaigns.update('delivery-a', stored);
    for (const repository of [fixture.deps.campaigns, new InMemoryCampaignRepository([stored])]) {
      expect(await repository.acquireLease('delivery-a', read.id, { workerId: 'worker', now: DELIVERY_NOW, lockedUntil: '2026-09-09T10:01:00.000Z' })).toBe(false);
      expect(await repository.findById('delivery-a', read.id)).toEqual(stored);
    }
  });

  it('keeps worker writes column-scoped and workspace-scoped in PostgreSQL and memory', async () => {
    const read = await setup();
    for (const repository of [fixture.deps.campaigns, new InMemoryCampaignRepository([read])]) {
      const progress = { ...read, sent: 17, failed: 3, skipped: 5, cursorContactId: 'preserved-cursor' };
      await repository.update('delivery-a', progress);
      const changes = { status: 'running' as const, startedAt: DELIVERY_NOW };
      expect(await repository.transition('delivery-b', read.id, read, changes)).toBeNull();
      expect(await repository.transition('delivery-a', read.id, { ...read, audienceVersion: 1 }, changes)).toBeNull();
      expect(await repository.transition('delivery-a', read.id, read, changes)).toEqual({ ...progress, ...changes });
      expect(await repository.transition('delivery-a', read.id, read, changes)).toBeNull();
      expect(await repository.acquireLease('delivery-a', read.id, { workerId: 'owner', now: DELIVERY_NOW, lockedUntil: '2026-09-09T10:01:00.000Z' })).toBe(true);
      const leased = await repository.findById('delivery-a', read.id);
      for (const [tenantId, workerId] of [['delivery-b', 'owner'], ['delivery-a', 'stale']] as const) {
        expect(await repository.finish(tenantId, read.id, { workerId, finishedAt: DELIVERY_NOW })).toBe(false);
        expect(await repository.releaseLease(tenantId, read.id, { workerId, lockedUntil: DELIVERY_NOW })).toBe(false);
        await repository.pauseRunning(tenantId, read.id, 'Automatic pause', { workerId });
        expect(await repository.findById('delivery-a', read.id)).toEqual(leased);
      }
      expect(await repository.releaseLease('delivery-a', read.id, { workerId: 'owner', lockedUntil: DELIVERY_NOW })).toBe(true);
      expect(await repository.acquireLease('delivery-a', read.id, { workerId: 'owner', now: DELIVERY_NOW, lockedUntil: '2026-09-09T10:01:00.000Z' })).toBe(true);
      await repository.pauseRunning('delivery-a', read.id, 'Automatic pause', { workerId: 'owner' });
      expect(await repository.findById('delivery-a', read.id)).toMatchObject({ ...progress, ...changes, status: 'paused', pausedReason: 'Automatic pause', lockedBy: null, lockedUntil: null });
      await repository.update('delivery-a', { ...progress, ...changes, lockedBy: 'owner', lockedUntil: DELIVERY_NOW });
      expect(await repository.finish('delivery-a', read.id, { workerId: 'owner', finishedAt: DELIVERY_NOW })).toBe(true);
      expect(await repository.findById('delivery-a', read.id)).toEqual({ ...progress, ...changes, status: 'finished', finishedAt: DELIVERY_NOW, lockedBy: null, lockedUntil: null });
    }
  });

  it('does not start or send after cancellation between the scheduled read and start', async () => {
    const campaign = await setup();
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    const tick = campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns, findById: heldRead(reached, resume, (read) => read?.status === 'scheduled') },
    }));
    await reached.promise;
    await stop(campaign.id, 'cancelled');
    const stored = await fixture.deps.campaigns.findById('delivery-a', campaign.id);
    resume.resolve();
    expect(await tick).toMatchObject({ ok: true, value: { leased: false, sent: 0 } });
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stored);
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(0);
    directoryValue(await dispatch());
    expect(fixture.sent).toHaveLength(0);
  });

  it.each(['send time', 'audience version'] as const)('preserves a changed %s before the campaign starts', async (field) => {
    const campaign = await setup();
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    const tick = campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns, findById: heldRead(reached, resume, (read) => read?.status === 'scheduled') },
    }));
    await reached.promise;
    await fixture.db.update(campaigns).set(field === 'send time' ? { sendAt: '2026-09-10T10:00:00.000Z' } : { audienceVersion: 1 }).where(eq(campaigns.id, campaign.id));
    const stored = await fixture.deps.campaigns.findById('delivery-a', campaign.id);
    resume.resolve();
    expect(await tick).toMatchObject({ ok: true, value: { leased: false } });
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stored);
    expect(fixture.sent).toHaveLength(0);
  });

  it.each([
    ['release', 'paused'], ['release', 'cancelled'], ['release', 'replaced'],
    ['finish', 'paused'], ['finish', 'cancelled'], ['finish', 'replaced'],
    ['empty finish', 'paused'], ['empty finish', 'cancelled'], ['empty finish', 'replaced'],
  ] as const)('refuses %s after the campaign is %s without overwriting progress or scheduling', async (mode, action) => {
    const campaign = await setup(mode);
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    let scheduled = 0;
    const tick = campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns, findById: heldRead(reached, resume, (read) => read?.status === 'running' && read.cursorContactId !== null) },
      outbox: { ...fixture.deps.outbox, hasPendingForTenant: async () => {
        if (mode === 'empty finish') { reached.resolve(); await resume.promise; }
        return false;
      } },
      marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
      scheduler: { ...fixture.deps.scheduler, scheduleCampaignTick: async () => { scheduled += 1; return { ok: true, value: undefined }; } },
    }));
    await reached.promise;
    await stop(campaign.id, action);
    const stored = await fixture.deps.campaigns.findById('delivery-a', campaign.id);
    resume.resolve();
    expect(await tick).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stored);
    expect(scheduled).toBe(0);
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(mode === 'empty finish' ? 0 : 1);
    if (action !== 'replaced') {
      directoryValue(await dispatch());
      expect(fixture.sent).toHaveLength(0);
    }
  });

  it.each(['paused', 'cancelled', 'replaced'] as const)('does not automatically pause a campaign that was %s during the reputation read', async (action) => {
    const campaign = await setup();
    await fixture.db.update(tenantSesSettings).set({ autoPauseOnCritical: true }).where(eq(tenantSesSettings.tenantId, 'delivery-a'));
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    const tick = campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps,
      events: { ...fixture.deps.events, reputationCounts: async () => {
        reached.resolve();
        await resume.promise;
        return { sends: 100, hardBounces: 10, complaints: 0 };
      } },
    }));
    await reached.promise;
    await stop(campaign.id, action);
    const stored = await fixture.deps.campaigns.findById('delivery-a', campaign.id);
    resume.resolve();
    expect(await tick).toMatchObject({ ok: true, value: { sent: 0 } });
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stored);
    expect(fixture.sent).toHaveLength(0);
  });

  it.each(['paused', 'cancelled'] as const)('does not replace a %s campaign with a stale dispatcher automatic pause', async (action) => {
    const campaign = await setup();
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport({ ...fixture.deps,
      marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
    })));
    const delivery = fixture.deps.delivery;
    let stopped: Awaited<ReturnType<CampaignRepository['findById']>> = null;
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), {
      workerId: 'dispatcher', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10, errorThreshold: 1,
    }, withWorkspaceEmailTransport({ ...fixture.deps,
      ses: { send: async () => err({ kind: 'rejected', detail: 'Rejected' }) },
      delivery: { run: (tenantId, operation) => delivery.run(tenantId, (repos) => operation({ ...repos,
        campaigns: { ...repos.campaigns, findById: async (workspaceId, campaignId) => {
          const read = await repos.campaigns.findById(workspaceId, campaignId);
          if (read?.status === 'running' && read.errorCount > 0) {
            stopped = await repos.campaigns.update(workspaceId, { ...read, status: action, pausedReason: 'Staff decision', sent: 17, cursorContactId: 'preserved-cursor' });
          }
          return read;
        } },
      })) },
    }));
    expect(result).toMatchObject({ ok: true });
    expect(stopped).not.toBeNull();
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toEqual(stopped);
    directoryValue(await dispatch());
    expect(fixture.sent).toHaveLength(0);
    expect((await fixture.db.select().from(marketingOutbox))[0]?.status).toBe('failed');
  });
});


describe.each(['PostgreSQL', 'memory'] as const)('staff campaign races on %s', (backend) => {
  const staffRace = async (initialStatus: 'running' | 'paused', resumeAction = false) => {
    const scheduled = await setup();
    const initial = { ...scheduled, status: initialStatus, lockedBy: initialStatus === 'running' ? 'worker' : null, lockedUntil: initialStatus === 'running' ? '2026-09-09T10:01:00.000Z' : null };
    await fixture.deps.campaigns.update('delivery-a', initial);
    const repository = backend === 'PostgreSQL' ? fixture.deps.campaigns : new InMemoryCampaignRepository([initial]);
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    const action = pauseCampaign(deliveryCtx(), { campaignId: initial.id, resume: resumeAction }, { ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns,
        update: repository.update.bind(repository), transition: repository.transition.bind(repository),
        findById: async (tenantId, campaignId) => {
          const read = await repository.findById(tenantId, campaignId);
          reached.resolve();
          await resume.promise;
          return read;
        },
      },
    });
    await reached.promise;
    return { repository, initial, action, resume };
  };

  it('refuses resume of a campaign scheduled for tomorrow without starting delivery', async () => {
    const scheduled = await setup();
    const initial = { ...scheduled, sendAt: '2026-09-10T10:00:00.000Z' };
    await fixture.deps.campaigns.update('delivery-a', initial);
    const repository = backend === 'PostgreSQL' ? fixture.deps.campaigns : new InMemoryCampaignRepository([initial]);
    const deps = { ...fixture.deps, campaigns: { ...fixture.deps.campaigns, findById: repository.findById.bind(repository), update: repository.update.bind(repository), transition: repository.transition.bind(repository) } };
    expect(await pauseCampaign(deliveryCtx(), { campaignId: initial.id, resume: true }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await repository.findById('delivery-a', initial.id)).toEqual(initial);
    directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: initial.id, workerId: 'early', tickSeconds: 50 }, withWorkspaceEmailTransport(deps)));
    expect(fixture.sent).toHaveLength(0);
  });

  it.each(['content edit', 'audience change'] as const)('rejects a stale %s after the worker starts without losing progress', async (actionKind) => {
    const scheduled = await setup();
    const initial = actionKind === 'content edit' ? { ...scheduled, audienceVersion: 1 as const, audience: null }
      : { ...scheduled, status: 'draft' as const, sendAt: null };
    await fixture.deps.campaigns.update('delivery-a', initial);
    const repository = backend === 'PostgreSQL' ? fixture.deps.campaigns : new InMemoryCampaignRepository([initial]);
    const reached = campaignBarrier();
    const resume = campaignBarrier();
    const deps = { ...fixture.deps, campaigns: { ...fixture.deps.campaigns,
      update: repository.update.bind(repository), transition: repository.transition.bind(repository),
      findById: async (tenantId: string, campaignId: string) => {
        const read = await repository.findById(tenantId, campaignId);
        reached.resolve();
        await resume.promise;
        return read;
      },
    } };
    const action = actionKind === 'content edit'
      ? updateMarketingCampaign(deliveryCtx(), { campaignId: initial.id, name: 'Edited', subject: 'Edited', bodyHtml: '<p>Edited</p>', consentDefinitionId: 'consent', productIds: [], layoutId: null }, deps)
      : setMarketingCampaignAudience(deliveryCtx(), { campaignId: initial.id, audience: { version: 2, includeLists: [], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: false } }, { ...fixture.deps.contactAudienceDeps, campaigns: deps.campaigns });
    await reached.promise;
    await repository.update('delivery-a', { ...initial, status: 'running', cursorContactId: 'advanced', sent: 7, skipped: 3 });
    const stored = await repository.findById('delivery-a', initial.id);
    resume.resolve();
    expect(await action).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await repository.findById('delivery-a', initial.id)).toEqual(stored);
  });

  it('preserves cursor and counters when staff pause crosses worker progress', async () => {
    const { repository, initial, action, resume } = await staffRace('running');
    await repository.advanceCursor('delivery-a', initial.id, { cursorContactId: 'advanced-contact', skippedDelta: 5, sentDelta: 3, failedDelta: 2, lease: { workerId: 'worker', now: DELIVERY_NOW } });
    resume.resolve();
    expect(await action).toMatchObject({ ok: true, value: { status: 'paused', cursorContactId: 'advanced-contact', skipped: 5, sent: 3, failed: 2 } });
    expect(await repository.findById('delivery-a', initial.id)).toMatchObject({ status: 'paused', cursorContactId: 'advanced-contact', skipped: 5, sent: 3, failed: 2 });
  });

  it('conflicts without changing a campaign finished after the staff pause read', async () => {
    const { repository, initial, action, resume } = await staffRace('running');
    expect(await repository.finish('delivery-a', initial.id, { workerId: 'worker', finishedAt: DELIVERY_NOW })).toBe(true);
    const finished = await repository.findById('delivery-a', initial.id);
    resume.resolve();
    expect(await action).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await repository.findById('delivery-a', initial.id)).toEqual(finished);
  });

  it('conflicts without restarting a campaign cancelled after the staff resume read', async () => {
    const { repository, initial, action, resume } = await staffRace('paused', true);
    directoryValue(await cancelCampaign(deliveryCtx(), { campaignId: initial.id }, { ...fixture.deps,
      campaigns: { ...fixture.deps.campaigns, findById: repository.findById.bind(repository), update: repository.update.bind(repository), transition: repository.transition.bind(repository) },
    }));
    const cancelled = await repository.findById('delivery-a', initial.id);
    resume.resolve();
    expect(await action).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await repository.findById('delivery-a', initial.id)).toEqual(cancelled);
  });
});
