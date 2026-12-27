import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import type { CampaignRepository } from '#core/server/index.js';
import { err } from '#core/domain/index.js';
import { addMarketingListContacts, campaignTick, cancelCampaign, createCampaign, createMarketingList, dispatchMarketingOutbox, pauseCampaign, scheduleCampaign } from '#core/server/index.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { campaigns, campaignSends, marketingOutbox, tenantSesSettings } from './schema.js';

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
