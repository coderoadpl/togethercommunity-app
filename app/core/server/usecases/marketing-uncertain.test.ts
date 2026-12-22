import { describe, expect, it } from 'vitest';

import { capabilitiesForPrincipal, ok, type Campaign } from '#core/domain/index.js';
import { marketingOutboxUnresolved, type MarketingOutbox } from '#core/domain/marketing-outbox.js';

import type { Ctx } from '../context.js';
import { createInMemoryMarketingDelivery } from '../testing/marketing-delivery-fakes.js';
import { InMemoryCampaignRepository, InMemoryCampaignSendRepository, InMemoryEmailEventRepository, InMemoryEmailOutboxRepository, InMemorySuppressionRepository, InMemoryTenantSesSettingsRepository, InMemoryUnsubscribeTokenRepository } from '../testing/marketing-fakes.js';
import { getCampaignUncertain, markCampaignUncertainNotSent, retryCampaignUncertain } from './marketing-uncertain.js';

const nowIso = '2026-09-09T10:00:00.000Z';
const minutesAgo = (minutes: number) => new Date(Date.parse(nowIso) - minutes * 60_000).toISOString();
const identity = { userId: 'staff-1', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: 'tenant', tenantSlug: null, tenantName: null, staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false } as const;
const owner: Ctx = { identity, capabilities: capabilitiesForPrincipal('owner') };
const tenantBStaff: Ctx = { ...owner, identity: { ...identity, tenantId: 'tenant-b', tenantSlug: 'tenant-b', tenantName: 'Tenant B' } };
const stranger: Ctx = { identity, capabilities: capabilitiesForPrincipal('public') };

const campaign: Campaign = {
  id: 'campaign', tenantId: 'tenant', name: 'Campaign', subject: 'Updates', bodyHtml: '<p>Updates</p>', bodyText: null, replyTo: null, bodySource: '# Updates',
  layoutId: null, consentDefinitionId: 'definition', audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null,
  candidateCount: 2, skipped: 0, audienceFilter: null, status: 'paused', sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 2, sent: 0, failed: 0,
  lockedUntil: null, lockedBy: null, errorCount: 2, pausedReason: 'ses_acceptance_uncertain', audienceNameSnapshot: null, consentLabelSnapshot: null, startedAt: nowIso, finishedAt: null, createdAt: nowIso,
};

const uncertainRow = (id: string, uncertainAt: string, overrides: Partial<MarketingOutbox> = {}): MarketingOutbox => ({
  id, tenantId: 'tenant', campaignSendId: `send-${id}`,
  payload: { campaignSendId: `send-${id}`, consentDefinitionId: 'definition', to: `${id}@example.test`, subject: 'Updates', html: '<p>Updates</p>', text: 'Updates', headers: {}, from: { address: 'sender@example.test', name: 'Example' }, replyTo: 'reply@example.test', configurationSet: 'marketing' },
  payloadPurgedAt: null, status: 'uncertain', attempts: 1, nextAttemptAt: uncertainAt, lockedBy: null, lockedUntil: null, claimVersion: 1, sesMessageId: null, lastError: 'TimeoutError',
  createdAt: uncertainAt, updatedAt: uncertainAt, ...marketingOutboxUnresolved, uncertainAt, uncertainCause: 'timeout', ...overrides,
});

const setup = async (rows: MarketingOutbox[]) => {
  const events = new InMemoryEmailEventRepository();
  const repos = { campaigns: new InMemoryCampaignRepository(), sends: new InMemoryCampaignSendRepository(events), events,
    suppressions: new InMemorySuppressionRepository(events), unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
    sesSettings: new InMemoryTenantSesSettingsRepository([]), outbox: new InMemoryEmailOutboxRepository(events) };
  await repos.campaigns.create('tenant', campaign);
  const { marketingOutbox } = createInMemoryMarketingDelivery(() => repos);
  for (const row of rows) await marketingOutbox.enqueue('tenant', row);
  const scheduled: string[] = [];
  const feedback: { confirmedAt: string | null } = { confirmedAt: nowIso };
  const deps = {
    campaigns: repos.campaigns, marketingOutbox, clock: { nowIso: () => nowIso },
    sesSettings: { findByTenant: async () => ({ snsSubscriptionConfirmedAt: feedback.confirmedAt }) },
    policy: { expiryMinutes: 60, quarantineMinutes: 30 },
    scheduler: { scheduleCampaignTick: async (_tenantId: string, campaignId: string) => { scheduled.push(campaignId); return ok(undefined); } },
  };
  return { deps, marketingOutbox, scheduled, feedback };
};

describe('unconfirmed campaign sends', () => {
  it('summarises open rows with the auto-close time and the quarantine gate', async () => {
    const { deps } = await setup([uncertainRow('a', minutesAgo(10)), uncertainRow('b', minutesAgo(5), { uncertainCause: 'connection_lost' })]);

    const view = await getCampaignUncertain(owner, { campaignId: 'campaign' }, deps);

    expect(view).toEqual(ok({
      open: 2, closed: 0, byCause: { timeout: 1, connection_lost: 1 },
      oldestUncertainAt: minutesAgo(10), autoCloseAt: new Date(Date.parse(minutesAgo(10)) + 60 * 60_000).toISOString(),
      feedback: { subscriptionConfirmed: true, backlog: 0, deadLetters: 0 },
      retry: { eligible: 0, candidates: 2, availableAt: new Date(Date.parse(minutesAgo(10)) + 30 * 60_000).toISOString(), blockedBy: 'quarantine' },
    }));
  });

  it('requires the campaign read capability and an existing campaign', async () => {
    const { deps } = await setup([]);
    expect(await getCampaignUncertain(stranger, { campaignId: 'campaign' }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getCampaignUncertain(owner, { campaignId: 'missing' }, deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('marks every open row as not sent when the confirmed count matches', async () => {
    const { deps, marketingOutbox } = await setup([uncertainRow('a', minutesAgo(10)), uncertainRow('b', minutesAgo(5))]);

    expect(await markCampaignUncertainNotSent(owner, { campaignId: 'campaign', expectedCount: 1 }, deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'count_mismatch' } } });
    expect(await markCampaignUncertainNotSent(owner, { campaignId: 'campaign', expectedCount: 2 }, deps))
      .toEqual(ok({ affected: 2, remaining: 0 }));
    expect(marketingOutbox.rows.map((row) => [row.status, row.resolution, row.resolvedBy])).toEqual([
      ['failed', 'operator_not_sent', 'staff-1'],
      ['failed', 'operator_not_sent', 'staff-1'],
    ]);
  });

  it('refuses a retry during the quarantine, without feedback or without the acknowledgement', async () => {
    const { deps, marketingOutbox, scheduled, feedback } = await setup([uncertainRow('a', minutesAgo(10))]);

    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: false }, deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'quarantine' } } });

    marketingOutbox.rows[0] = uncertainRow('a', minutesAgo(45));
    feedback.confirmedAt = null;
    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'sns_subscription_unconfirmed' } } });

    feedback.confirmedAt = nowIso;
    marketingOutbox.feedbackBacklog = 1;
    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'feedback_backlog' } } });
    expect(scheduled).toEqual([]);
  });

  it('requeues eligible rows once and schedules the campaign tick', async () => {
    const { deps, marketingOutbox, scheduled } = await setup([uncertainRow('a', minutesAgo(45)), uncertainRow('b', minutesAgo(40), { payload: null })]);

    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toEqual(ok({ affected: 1, remaining: 1 }));
    expect(marketingOutbox.rows[0]).toMatchObject({ status: 'retry', resolution: 'operator_retry', operatorRetries: 1, nextAttemptAt: nowIso });
    expect(scheduled).toEqual(['campaign']);

    marketingOutbox.rows[0] = { ...uncertainRow('a', minutesAgo(45)), operatorRetries: 1 };
    expect(await retryCampaignUncertain(owner, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'none_eligible' } } });
  });

  it('does not expose or change another tenant campaign', async () => {
    const { deps, marketingOutbox, scheduled } = await setup([uncertainRow('a', minutesAgo(45))]);
    const before = structuredClone(marketingOutbox.rows);

    expect(await getCampaignUncertain(tenantBStaff, { campaignId: 'campaign' }, deps))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await markCampaignUncertainNotSent(tenantBStaff, { campaignId: 'campaign', expectedCount: 1 }, deps))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await retryCampaignUncertain(tenantBStaff, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });

    expect(marketingOutbox.rows).toEqual(before);
    expect(scheduled).toEqual([]);
  });

  it('needs the send capability to retry', async () => {
    const { deps } = await setup([uncertainRow('a', minutesAgo(45))]);
    expect(await retryCampaignUncertain(stranger, { campaignId: 'campaign', expectedCount: 1, acknowledgeDuplicateRisk: true }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
