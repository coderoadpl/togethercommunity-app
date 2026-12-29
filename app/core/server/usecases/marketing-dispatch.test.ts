import { describe, expect, it, vi } from 'vitest';

import { capabilitiesForPrincipal, err, ok, type Campaign, type Result, type SesSendFailure, type TenantSesSettings } from '#core/domain/index.js';
import { marketingOutboxUnresolved } from '#core/domain/marketing-outbox.js';

import type { Ctx } from '../context.js';
import { withWorkspaceEmailTransport } from '../testing/email-transport-fake.js';
import { createInMemoryMarketingDelivery } from '../testing/marketing-delivery-fakes.js';
import { FakeEmailHmac, InMemoryCampaignRepository, InMemoryCampaignSendRepository, InMemoryConsentDefinitionRepository, InMemoryEmailEventRepository, InMemoryEmailOutboxRepository, InMemoryMarketingConsentRepository, InMemoryMarketingThrottleRepository, InMemorySuppressionRepository, InMemoryTenantSesSettingsRepository, InMemoryUnsubscribeTokenRepository } from '../testing/marketing-fakes.js';
import { dispatchMarketingOutbox, marketingSendBudget, type MarketingDispatchPolicy } from './marketing-dispatch.js';

const nowIso = '2026-09-09T10:00:00.000Z';
const ctx: Ctx = { identity: { userId: 'worker', email: 'worker@example.test', name: 'Worker', emailVerified: true, image: null, tenantAccess: 'none', tenantId: 'tenant', tenantSlug: null, tenantName: null, staffRole: null, memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false }, capabilities: capabilitiesForPrincipal('operator-secret') };
const settings: TenantSesSettings = {
  tenantId: 'tenant', fromAddress: 'sender@example.test', fromName: 'Example', replyTo: 'reply@example.test', identity: 'example.test', identityVerifiedAt: nowIso, identityCheckedAt: nowIso, identityCheckError: null,
  configurationSet: 'marketing', snsTopicArn: 'topic', snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false,
  webhookToken: 'webhook_token_123456789012345', quotaRatePerSec: 5, quotaDaily: 10000, quotaRefreshedAt: nowIso, quotaSentLast24Hours: 0, inSandbox: false,
  webhookVerifiedAt: nowIso, footerLegalName: 'Example Company', footerAddress: '123 Example Street', broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
};

describe('marketing throughput', () => {
  it.each([[5, 225, 14], [14, 630, 5]])('budgets %s recipients/second conservatively', (ratePerSecond, budget, ticks) => {
    const value = marketingSendBudget({ ratePerSecond, sendSeconds: 50, dailyRemaining: 10000, batchCap: 1000 });
    expect(value).toBe(budget);
    expect(Math.ceil(3000 / value)).toBe(ticks);
  });
  it('honors exhausted daily quota and configured batch caps', () => {
    expect(marketingSendBudget({ ratePerSecond: 14, sendSeconds: 50, dailyRemaining: 0, batchCap: 1000 })).toBe(0);
    expect(marketingSendBudget({ ratePerSecond: 14, sendSeconds: 50, dailyRemaining: 10000, batchCap: 100 })).toBe(100);
    expect(marketingSendBudget({ ratePerSecond: 1, sendSeconds: 50, dailyRemaining: 10000, batchCap: 1000 })).toBe(45);
  });
  it('dispatches 3000 recipients within an hour including cron delay, overhead and provider latency', async () => {
    let now = Date.parse(nowIso) + 60_000;
    const starts: number[] = [];
    let sequence = 0;
    const events = new InMemoryEmailEventRepository();
    const definitions = new InMemoryConsentDefinitionRepository();
    const consents = new InMemoryMarketingConsentRepository();
    const repos = { campaigns: new InMemoryCampaignRepository(), sends: new InMemoryCampaignSendRepository(events), events,
      suppressions: new InMemorySuppressionRepository(events), unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
      sesSettings: new InMemoryTenantSesSettingsRepository([settings]), outbox: new InMemoryEmailOutboxRepository(events) };
    const delivery = createInMemoryMarketingDelivery(() => repos);
    await definitions.create('tenant', { id: 'definition', tenantId: 'tenant', key: 'updates', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'active', createdAt: nowIso, updatedAt: nowIso }, { id: 'version', tenantId: 'tenant', definitionId: 'definition', version: 1, label: 'Updates', documentVersionRef: { mode: 'url', url: 'https://courses.example.org/legal' }, createdAt: nowIso, createdBy: null });
    for (let index = 0; index < 3000; index += 1) {
      const id = `send-${String(index)}`;
      const to = `recipient-${String(index)}@example.test`;
      await consents.record('tenant', { id: `consent-${String(index)}`, tenantId: 'tenant', memberId: null, email: to, definitionId: 'definition', definitionVersion: 1, wordingSnapshot: 'Updates', documentRefSnapshot: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'granted', previousId: null, source: 'api', evidence: { collectedAt: nowIso }, occurredAt: nowIso });
      await repos.sends.claimRecipient('tenant', { id, tenantId: 'tenant', runId: null, campaignId: null, memberId: null, source: 'api', email: to, subject: 'Updates', consentRowId: `consent-${String(index)}`, unsubscribeTokenId: null, status: 'pending', skipReason: null, sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, createdAt: nowIso, sentAt: null });
      await delivery.marketingOutbox.enqueue('tenant', { id, tenantId: 'tenant', campaignSendId: id,
        payload: { campaignSendId: id, consentDefinitionId: 'definition', to, subject: 'Updates', html: '<p>Updates</p>', text: 'Updates', headers: {}, from: { address: settings.fromAddress, name: settings.fromName }, replyTo: 'reply@example.test', configurationSet: 'marketing' },
        payloadPurgedAt: null, status: 'pending', attempts: 0, nextAttemptAt: nowIso, lockedBy: null, lockedUntil: null, claimVersion: 0, sesMessageId: null, lastError: null, createdAt: nowIso, updatedAt: nowIso, ...marketingOutboxUnresolved });
    }
    const deps = { ...repos, ...delivery, definitions, consents, hmac: new FakeEmailHmac(), throttle: new InMemoryMarketingThrottleRepository(),
      clock: { nowIso: () => new Date(now).toISOString() }, waiter: { wait: async (milliseconds: number) => { now += milliseconds; } },
      ids: { nextId: () => `event-${String(++sequence)}` }, credentials: { resolve: async () => ok({ accessKeyId: 'test', secretAccessKey: 'test', region: 'eu-central-1' }) },
      ses: { send: async () => { starts.push(now); now += 100; return ok({ messageId: `ses-${String(starts.length)}` }); } } };
    let ticks = 0;
    while (starts.length < 3000 && ticks < 60) {
      const tickStart = now;
      now += 5000;
      const dispatched = await dispatchMarketingOutbox(ctx, { workerId: `worker-${String(ticks)}`, deadlineAt: new Date(tickStart + 55_000).toISOString(), maxSends: marketingSendBudget({ ratePerSecond: 5, sendSeconds: 50, dailyRemaining: 10000 - starts.length, batchCap: 1000 }) }, withWorkspaceEmailTransport(deps));
      expect(dispatched.ok).toBe(true);
      ticks += 1;
      if (starts.length < 3000) now = tickStart + 60_000;
    }
    expect(starts).toHaveLength(3000);
    expect(ticks).toBe(18);
    expect(now - Date.parse(nowIso)).toBeLessThan(60 * 60_000);
    expect(starts.every((start, index) => index === 0 || start - (starts[index - 1] ?? 0) >= 222)).toBe(true);
  });

  const runSingleQueuedSenderCheck = async (queuedFromAddress: string) => {
    const now = Date.parse(nowIso) + 60_000;
    const sentPayloads: string[] = [];
    let sequence = 0;
    const events = new InMemoryEmailEventRepository();
    const definitions = new InMemoryConsentDefinitionRepository();
    const consents = new InMemoryMarketingConsentRepository();
    const repos = {
      campaigns: new InMemoryCampaignRepository(),
      sends: new InMemoryCampaignSendRepository(events),
      events,
      suppressions: new InMemorySuppressionRepository(events),
      unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
      sesSettings: new InMemoryTenantSesSettingsRepository([settings]),
      outbox: new InMemoryEmailOutboxRepository(events),
    };
    const delivery = createInMemoryMarketingDelivery(() => repos);
    const to = 'recipient@example.test';
    await definitions.create('tenant', { id: 'definition', tenantId: 'tenant', key: 'updates', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'active', createdAt: nowIso, updatedAt: nowIso }, { id: 'version', tenantId: 'tenant', definitionId: 'definition', version: 1, label: 'Updates', documentVersionRef: { mode: 'url', url: 'https://courses.example.org/legal' }, createdAt: nowIso, createdBy: null });
    await consents.record('tenant', { id: 'consent-1', tenantId: 'tenant', memberId: null, email: to, definitionId: 'definition', definitionVersion: 1, wordingSnapshot: 'Updates', documentRefSnapshot: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'granted', previousId: null, source: 'api', evidence: { collectedAt: nowIso }, occurredAt: nowIso });
    await repos.sends.claimRecipient('tenant', { id: 'send-1', tenantId: 'tenant', runId: null, campaignId: null, memberId: null, source: 'api', email: to, subject: 'Updates', consentRowId: 'consent-1', unsubscribeTokenId: null, status: 'pending', skipReason: null, sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, createdAt: nowIso, sentAt: null });
    await delivery.marketingOutbox.enqueue('tenant', {
      id: 'send-1',
      tenantId: 'tenant',
      campaignSendId: 'send-1',
      payload: { campaignSendId: 'send-1', consentDefinitionId: 'definition', to, subject: 'Updates', html: '<p>Updates</p>', text: 'Updates', headers: {}, from: { address: queuedFromAddress, name: settings.fromName }, replyTo: 'reply@example.test', configurationSet: 'marketing' },
      payloadPurgedAt: null,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: nowIso,
      lockedBy: null,
      lockedUntil: null,
      claimVersion: 0,
      sesMessageId: null,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      ...marketingOutboxUnresolved,
    });
    const deps = {
      ...repos,
      ...delivery,
      definitions,
      consents,
      hmac: new FakeEmailHmac(),
      throttle: new InMemoryMarketingThrottleRepository(),
      clock: { nowIso: () => new Date(now).toISOString() },
      waiter: { wait: async () => undefined },
      ids: { nextId: () => `event-${String(++sequence)}` },
      credentials: { resolve: async () => ok({ accessKeyId: 'test', secretAccessKey: 'test', region: 'eu-central-1' }) },
      ses: { send: async (message: { from: { address: string } }) => { sentPayloads.push(message.from.address); return ok({ messageId: 'ses-1' }); } },
    };
    const dispatched = await dispatchMarketingOutbox(ctx, { workerId: 'worker-1', deadlineAt: new Date(now + 55_000).toISOString(), maxSends: 10 }, withWorkspaceEmailTransport(deps));
    const row = delivery.marketingOutbox.rows.find((item) => item.id === 'send-1');
    const send = await repos.sends.findById('tenant', 'send-1');
    return { dispatched, sentPayloads, row, send };
  };

  it('fails queued marketing outbox rows when the configured sender address changed after enqueue', async () => {
    const result = await runSingleQueuedSenderCheck('old-sender@other.example.test');
    expect(result.dispatched).toEqual(ok({ sent: 0, skipped: 0, failed: 1, uncertain: 0 }));
    expect(result.sentPayloads).toEqual([]);
    expect(result.row?.status).toBe('failed');
    expect(result.row?.lastError).toBe('Sender address changed after enqueue');
    expect(result.send?.status).toBe('failed');
  });

  it('sends queued marketing outbox rows when the enqueued sender matches ignoring case and whitespace', async () => {
    const result = await runSingleQueuedSenderCheck('  SENDER@EXAMPLE.TEST ');
    expect(result.dispatched).toEqual(ok({ sent: 1, skipped: 0, failed: 0, uncertain: 0 }));
    expect(result.sentPayloads).toEqual(['  SENDER@EXAMPLE.TEST ']);
    expect(result.row?.status).toBe('sent');
    expect(result.send?.status).toBe('sent');
  });
});

const campaignFixture: Campaign = {
  id: 'campaign', tenantId: 'tenant', name: 'Campaign', subject: 'Updates', bodyHtml: '<p>Updates</p>', bodyText: null, replyTo: null, bodySource: '# Updates',
  layoutId: null, consentDefinitionId: 'definition', audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null,
  candidateCount: 1, skipped: 0, audienceFilter: null, status: 'running', sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 1, sent: 0, failed: 0,
  lockedUntil: null, lockedBy: null, errorCount: 0, pausedReason: null, audienceNameSnapshot: null, consentLabelSnapshot: null, startedAt: nowIso, finishedAt: null, createdAt: nowIso,
};

const policy: MarketingDispatchPolicy = { sesTimeoutMs: 1000, uncertainExpiryMinutes: 60, maxTransientFailures: 3 };

const singleSend = async (input: { result: () => Promise<Result<{ messageId: string }, SesSendFailure>>; campaign?: Partial<Campaign>; transientFailures?: number }) => {
  let now = Date.parse(nowIso);
  let calls = 0;
  const events = new InMemoryEmailEventRepository();
  const definitions = new InMemoryConsentDefinitionRepository();
  const consents = new InMemoryMarketingConsentRepository();
  const repos = { campaigns: new InMemoryCampaignRepository(), sends: new InMemoryCampaignSendRepository(events), events,
    suppressions: new InMemorySuppressionRepository(events), unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
    sesSettings: new InMemoryTenantSesSettingsRepository([settings]), outbox: new InMemoryEmailOutboxRepository(events) };
  const delivery = createInMemoryMarketingDelivery(() => repos);
  await repos.campaigns.create('tenant', { ...campaignFixture, ...input.campaign });
  await definitions.create('tenant', { id: 'definition', tenantId: 'tenant', key: 'updates', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'active', createdAt: nowIso, updatedAt: nowIso }, { id: 'version', tenantId: 'tenant', definitionId: 'definition', version: 1, label: 'Updates', documentVersionRef: { mode: 'url', url: 'https://courses.example.org/legal' }, createdAt: nowIso, createdBy: null });
  const to = 'recipient@example.test';
  await consents.record('tenant', { id: 'consent', tenantId: 'tenant', memberId: null, email: to, definitionId: 'definition', definitionVersion: 1, wordingSnapshot: 'Updates', documentRefSnapshot: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'granted', previousId: null, source: 'api', evidence: { collectedAt: nowIso }, occurredAt: nowIso });
  await repos.sends.claimRecipient('tenant', { id: 'send', tenantId: 'tenant', runId: null, campaignId: 'campaign', memberId: null, source: 'broadcast', email: to, subject: 'Updates', consentRowId: 'consent', unsubscribeTokenId: null, status: 'pending', skipReason: null, sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, createdAt: nowIso, sentAt: null });
  await delivery.marketingOutbox.enqueue('tenant', { id: 'outbox', tenantId: 'tenant', campaignSendId: 'send',
    payload: { campaignSendId: 'send', consentDefinitionId: 'definition', to, subject: 'Updates', html: '<p>Updates</p>', text: 'Updates', headers: {}, from: { address: settings.fromAddress, name: settings.fromName }, replyTo: 'reply@example.test', configurationSet: 'marketing' },
    payloadPurgedAt: null, status: 'pending', attempts: 0, nextAttemptAt: nowIso, lockedBy: null, lockedUntil: null, claimVersion: 0, sesMessageId: null, lastError: null, createdAt: nowIso, updatedAt: nowIso,
    ...marketingOutboxUnresolved, transientFailures: input.transientFailures ?? 0 });
  let sequence = 0;
  const deps = withWorkspaceEmailTransport({ ...repos, ...delivery, definitions, consents, hmac: new FakeEmailHmac(), throttle: new InMemoryMarketingThrottleRepository(),
    clock: { nowIso: () => new Date(now).toISOString() }, waiter: { wait: async (milliseconds: number) => { now += milliseconds; } },
    ids: { nextId: () => `event-${String(++sequence)}` }, credentials: { resolve: async () => ok({ accessKeyId: 'test', secretAccessKey: 'test', region: 'eu-central-1' }) },
    ses: { send: async () => { calls += 1; return input.result(); } } });
  const dispatch = (deadlineInMs = 30_000, errorThreshold = 3) => dispatchMarketingOutbox(ctx, { workerId: 'worker', deadlineAt: new Date(now + deadlineInMs).toISOString(), maxSends: 10, errorThreshold, policy }, deps);
  return {
    dispatch,
    claim: vi.spyOn(delivery.marketingOutbox, 'claim'),
    now: () => now,
    calls: () => calls,
    advance: (milliseconds: number) => { now += milliseconds; },
    row: () => delivery.marketingOutbox.rows[0],
    send: () => repos.sends.findById('tenant', 'send'),
    campaign: () => repos.campaigns.findById('tenant', 'campaign'),
  };
};

describe('marketing dispatch outcomes', () => {
  it('keeps daily quota refusals pending beyond eight attempts and sends once when capacity returns', async () => {
    let refusals = 0;
    const run = await singleSend({ result: async () => ++refusals <= 9
      ? err({ kind: 'throttled', scope: 'daily_quota', detail: 'Daily message quota exceeded.' })
      : ok({ messageId: 'ses-after-quota' }) });
    const campaign = await run.campaign();
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      const retryAt = run.now() + 3_600_000;
      run.claim.mockClear();
      expect(await run.dispatch()).toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 0 }));
      expect(run.claim).toHaveBeenCalledTimes(1);
      expect(run.calls()).toBe(attempt);
      expect(run.row()).toMatchObject({ status: 'retry', attempts: attempt, transientFailures: 0, nextAttemptAt: new Date(retryAt).toISOString() });
      expect(await run.send()).toMatchObject({ status: 'pending', sesMessageId: null, sentAt: null });
      expect(await run.campaign()).toEqual(campaign);
      run.advance(3_599_999);
      expect(await run.dispatch()).toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 0 }));
      expect(run.calls()).toBe(attempt);
      run.advance(1);
    }
    expect(await run.dispatch()).toEqual(ok({ sent: 1, skipped: 0, failed: 0, uncertain: 0 }));
    expect(run.calls()).toBe(10);
    expect(run.row()).toMatchObject({ status: 'sent', attempts: 10, transientFailures: 0, sesMessageId: 'ses-after-quota' });
    expect(await run.send()).toMatchObject({ status: 'sent', sesMessageId: 'ses-after-quota' });
    expect(await run.campaign()).toMatchObject({ status: 'running', sent: 1, failed: 0, skipped: 0, errorCount: 0 });
    await run.dispatch();
    expect(run.calls()).toBe(10);
  });

  it('keeps the send pending and pauses the campaign with a typed reason when SES access is blocked', async () => {
    const run = await singleSend({ result: async () => err({ kind: 'blocked', cause: 'account_paused', detail: 'AccountSendingPausedException' }) });

    await expect(run.dispatch()).resolves.toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 0 }));

    expect(run.row()).toMatchObject({ status: 'retry', nextAttemptAt: new Date(Date.parse(nowIso) + 300_000).toISOString() });
    expect(await run.send()).toMatchObject({ status: 'pending' });
    expect(await run.campaign()).toMatchObject({ status: 'paused', pausedReason: 'ses_blocked:account_paused', failed: 0 });
  });

  it('retries a transient failure after at least a minute and counts it', async () => {
    const run = await singleSend({ result: async () => err({ kind: 'transient', detail: 'ServiceUnavailable' }) });

    await run.dispatch();

    expect(run.row()).toMatchObject({ status: 'retry', transientFailures: 1, nextAttemptAt: new Date(Date.parse(nowIso) + 60_000).toISOString() });
    expect(await run.campaign()).toMatchObject({ status: 'running', failed: 0 });
  });

  it('fails a send once its transient failures reach the limit', async () => {
    const run = await singleSend({ result: async () => err({ kind: 'transient', detail: 'ServiceUnavailable' }), transientFailures: 2 });

    await expect(run.dispatch()).resolves.toEqual(ok({ sent: 0, skipped: 0, failed: 1, uncertain: 0 }));

    expect(run.row()).toMatchObject({ status: 'failed', transientFailures: 3, lastError: 'retry_exhausted' });
    expect(await run.campaign()).toMatchObject({ failed: 1 });
  });

  it('records an ambiguous result as unconfirmed, never as failed, and pauses at the error threshold', async () => {
    const run = await singleSend({ result: async () => err({ kind: 'ambiguous', cause: 'connection_lost', detail: 'ECONNRESET' }) });

    await expect(run.dispatch(30_000, 1)).resolves.toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 1 }));

    expect(run.row()).toMatchObject({ status: 'uncertain', uncertainAt: nowIso, uncertainCause: 'connection_lost' });
    expect(await run.campaign()).toMatchObject({ status: 'paused', pausedReason: 'ses_acceptance_uncertain', failed: 0, errorCount: 1 });
  });

  it('treats a thrown SES call as unconfirmed', async () => {
    const run = await singleSend({ result: async () => { throw new Error('socket closed'); } });

    await expect(run.dispatch()).resolves.toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 1 }));
    expect(run.row()).toMatchObject({ status: 'uncertain', uncertainCause: 'unknown' });
  });

  it('closes unconfirmed rows as not sent once they pass the expiry', async () => {
    const run = await singleSend({ result: async () => err({ kind: 'ambiguous', cause: 'timeout', detail: 'TimeoutError' }) });
    await run.dispatch();
    expect(run.row()).toMatchObject({ status: 'uncertain' });

    run.advance(61 * 60_000);
    await run.dispatch();

    expect(run.row()).toMatchObject({ status: 'failed', resolution: 'expired', lastError: 'acceptance_unconfirmed' });
  });

  it('skips a claimable row whose campaign already finished', async () => {
    const run = await singleSend({ result: async () => ok({ messageId: 'ses-1' }), campaign: { status: 'finished' } });

    await expect(run.dispatch()).resolves.toEqual(ok({ sent: 0, skipped: 1, failed: 0, uncertain: 0 }));
    expect(run.calls()).toBe(0);
    expect(run.row()).toMatchObject({ status: 'skipped', lastError: 'campaign_finished' });
  });

  it('does not start a send when the tick cannot wait for a full SES timeout', async () => {
    const run = await singleSend({ result: async () => ok({ messageId: 'ses-1' }) });

    await expect(run.dispatch(policy.sesTimeoutMs + 999)).resolves.toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 0 }));
    expect(run.calls()).toBe(0);
    expect(run.row()).toMatchObject({ status: 'pending' });

    await expect(run.dispatch(policy.sesTimeoutMs + 1000)).resolves.toEqual(ok({ sent: 1, skipped: 0, failed: 0, uncertain: 0 }));
  });
});
