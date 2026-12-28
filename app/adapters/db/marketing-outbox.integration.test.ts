import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DELETED_MEMBER_DISPLAY, err, memberTombstone } from '#core/domain/index.js';
import { applyVerifiedSesEvent, pauseCampaign, sendMarketingMessages } from '#core/server/usecases/marketing-email.js';
import { dispatchMarketingOutbox } from '#core/server/usecases/marketing-dispatch.js';
import { markCampaignUncertainNotSent } from '#core/server/usecases/marketing-uncertain.js';

import { createSesMarketingSender } from '../email/marketing-ses.js';
import { createCronMarketingScheduler } from '../scheduler/marketing.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createMarketingDirectoryEventRepository } from './marketing-contact-repositories.js';
import { createMarketingOutboxRepository } from './marketing-outbox.js';
import { createMarketingAudienceRepository } from './marketing-repositories.js';
import { createMemberErasureRepository } from './repositories.js';
import { createDeliveryFixture, deliveryCtx, deliveryWebhookCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { marketingOutbox, campaignSends, campaigns, unsubscribeTokens, emailEvents, marketingContacts, marketingSnsInbox, members, organizations, tenantAdmins, tenantConfigSources, tenants, tenantSesSettings, user } from './schema.js';
import { createWorkspaceEmailSourceRepository } from './workspace-email-source.js';

let fixture: Awaited<ReturnType<typeof createDeliveryFixture>> | undefined;
afterEach(async () => { await fixture?.close(); });
const message = (to: string) => ({ to, memberId: null, campaignId: null, source: 'api' as const, consentDefinitionId: 'consent', subject: 'News', bodyHtml: '<p><a href="https://courses.example.org/course">Learn</a></p>', data: {} });

describe('durable marketing outbox', () => {
  const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

  it.each(['sole', 'reassigned', 'ambiguous', 'no-contact', 'staff-set-source', 'erasure-contact', 'other-member-contact', 'erased-member'])('records ownership only for a consent member who is the sole holder (%s)', async (scenario) => {
    fixture = await createDeliveryFixture();
    const email = 'member@example.test';
    await fixture.db.insert(members).values({ id: 'member-a', tenantId: 'delivery-a', userId: 'user-a', email, createdAt: DELIVERY_NOW });
    if (scenario !== 'no-contact') await fixture.db.insert(marketingContacts).values({ id: 'contact-a', tenantId: 'delivery-a', memberId: 'member-a', email, emailHmac: fixture.deps.hmac.compute('delivery-a', email), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW, ...(scenario === 'staff-set-source' ? { source: 'erasure' } : {}) });
    if (scenario === 'erasure-contact') await createMarketingDirectoryEventRepository(fixture.db).append('delivery-a', {
      id: 'contact-erased', tenantId: 'delivery-a', subjectKind: 'contact', subjectId: 'contact-a', type: 'contact_erased', actor: 'member_erasure',
      importId: null, payload: {}, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW,
    });
    await fixture.consent(email, 'member-a');
    if (scenario === 'reassigned') await fixture.db.update(members).set({ email: 'new@example.test' }).where(eq(members.id, 'member-a'));
    if (scenario === 'reassigned' || scenario === 'ambiguous' || scenario === 'other-member-contact') {
      await fixture.db.insert(members).values({ id: 'member-b', tenantId: 'delivery-a', userId: 'user-b', email: scenario === 'other-member-contact' ? 'other@example.test' : email, createdAt: DELIVERY_NOW });
    }
    if (scenario === 'other-member-contact') await fixture.db.update(marketingContacts).set({ memberId: 'member-b' }).where(eq(marketingContacts.id, 'contact-a'));
    if (scenario === 'erased-member') await fixture.db.update(members).set({ deletedAt: DELIVERY_NOW }).where(eq(members.id, 'member-a'));
    const confirmed = scenario === 'sole' || scenario === 'staff-set-source';
    const owner = { ownerMemberId: confirmed ? 'member-a' : null, ownerContactId: confirmed ? 'contact-a' : null };
    const result = await sendMarketingMessages(deliveryCtx(), [message(email)], withWorkspaceEmailTransport(fixture.deps));
    expect(result.ok && result.value[0]?.status).toBe('queued');
    expect(await fixture.db.select().from(campaignSends)).toEqual([
      expect.objectContaining({ memberId: null, ...owner, ownerRecordedAt: expect.any(String) }),
    ]);
    await fixture.deps.suppressions.record('delivery-a', { id: 'suppression', tenantId: 'delivery-a', email, emailHmac: fixture.deps.hmac.compute('delivery-a', email), reason: 'manual', sourceRef: null, meta: null, createdAt: DELIVERY_NOW, liftedAt: null, liftedBy: null });
    const skipped = await sendMarketingMessages(deliveryCtx(), [message(email)], withWorkspaceEmailTransport(fixture.deps));
    expect(skipped.ok && skipped.value[0]?.status).toBe('skipped');
    expect(await fixture.db.select().from(campaignSends).where(eq(campaignSends.status, 'skipped'))).toEqual([
      expect.objectContaining({ memberId: null, ...owner, ownerRecordedAt: expect.any(String) }),
    ]);
  }, 60000);

  it('persists both bodies and Reply-To atomically, and suppresses after enqueue', async () => {
    fixture = await createDeliveryFixture();
    await fixture.consent('member@example.test');
    const queued = await sendMarketingMessages(deliveryCtx(), [message('member@example.test')], withWorkspaceEmailTransport(fixture.deps));
    expect(queued.ok && queued.value[0]?.status).toBe('queued');
    expect(fixture.sent).toHaveLength(0);
    const [row] = await fixture.db.select().from(marketingOutbox);
    expect(row?.payload?.text).toContain('Learn (https://courses.example.org/course)');
    expect(row?.payload?.text).toContain('Unsubscribe: https://courses.example.org/u/');
    expect(row?.payload?.replyTo).toBe('reply@example.test');
    await fixture.deps.suppressions.record('delivery-a', { id: 'suppression', tenantId: 'delivery-a', email: 'member@example.test', emailHmac: fixture.deps.hmac.compute('delivery-a', 'member@example.test'), reason: 'manual', sourceRef: null, meta: null, createdAt: DELIVERY_NOW, liftedAt: null, liftedBy: null });
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, fixture.deps);
    expect(result.ok && result.value.skipped).toBe(1);
    expect(fixture.sent).toHaveLength(0);
    expect((await fixture.db.select().from(campaignSends))[0]?.skipReason).toBe('suppressed');
  }, 60000);

  it('retries daily quota refusals hourly without failing or pausing a campaign, then accepts once', async () => {
    const current = await createDeliveryFixture();
    fixture = current;
    await current.db.insert(campaigns).values({ id: 'quota-campaign', tenantId: 'delivery-a', name: 'Updates', subject: 'Updates', bodyHtml: '<p>Updates</p>', bodySource: 'Updates', consentDefinitionId: 'consent', status: 'running', toSend: 1, createdAt: DELIVERY_NOW });
    await current.consent('recipient@example.test');
    await sendMarketingMessages(deliveryCtx(), [message('recipient@example.test')], current.deps);
    await current.db.update(campaignSends).set({ campaignId: 'quota-campaign' });
    const originalCampaign = await current.db.select().from(campaigns);
    const claim = vi.spyOn(current.deps.marketingOutbox, 'claim');
    let calls = 0;
    const sendRaw = vi.fn(async () => {
      calls += 1;
      if (calls <= 9) throw Object.assign(new Error('Daily message quota exceeded.'), { name: 'ThrottlingException', $fault: 'client', $metadata: { httpStatusCode: 400 } });
      return { messageId: 'ses-after-quota' };
    });
    const ses = createSesMarketingSender(() => ({ sendRaw, getQuota: async () => ({ maxSendRate: 5, max24HourSend: 10_000, sentLast24Hours: 0 }) }));
    const dispatch = () => dispatchMarketingOutbox(deliveryWorkerCtx(), {
      workerId: 'quota-worker', deadlineAt: new Date(Date.parse(current.deps.clock.nowIso()) + 50_000).toISOString(), maxSends: 10,
    }, { ...current.deps, ses });
    let now = Date.parse(DELIVERY_NOW);
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      claim.mockClear();
      expect(await dispatch()).toMatchObject({ ok: true, value: { sent: 0, skipped: 0, failed: 0, uncertain: 0 } });
      expect(claim).toHaveBeenCalledTimes(1);
      expect(sendRaw).toHaveBeenCalledTimes(attempt);
      const [row] = await current.db.select().from(marketingOutbox);
      expect(row).toMatchObject({ status: 'retry', attempts: attempt, transientFailures: 0 });
      expect(Date.parse(row?.nextAttemptAt ?? '')).toBe(now + 3_600_000);
      expect(await current.db.select().from(campaignSends)).toEqual([
        expect.objectContaining({ status: 'pending', sesMessageId: null, sentAt: null }),
      ]);
      expect(await current.db.select().from(campaigns)).toEqual(originalCampaign);
      current.setNow(new Date(now + 3_599_999).toISOString());
      expect(await dispatch()).toMatchObject({ ok: true, value: { sent: 0, failed: 0 } });
      expect(sendRaw).toHaveBeenCalledTimes(attempt);
      now += 3_600_000;
      current.setNow(new Date(now).toISOString());
    }
    expect(await dispatch()).toMatchObject({ ok: true, value: { sent: 1, failed: 0 } });
    expect(await current.db.select().from(marketingOutbox)).toEqual([
      expect.objectContaining({ status: 'sent', attempts: 10, transientFailures: 0, sesMessageId: 'ses-after-quota' }),
    ]);
    expect(await current.db.select().from(campaignSends)).toEqual([
      expect.objectContaining({ status: 'sent', sesMessageId: 'ses-after-quota' }),
    ]);
    expect(await current.db.select().from(campaigns)).toEqual([
      expect.objectContaining({ status: 'running', sent: 1, failed: 0, skipped: 0, errorCount: 0 }),
    ]);
    await dispatch();
    expect(sendRaw).toHaveBeenCalledTimes(10);
  }, 60_000);

  it('rolls back sends and tokens when durable enqueue fails', async () => {
    fixture = await createDeliveryFixture();
    await fixture.consent('member@example.test');
    const delivery = fixture.deps.delivery;
    await expect(sendMarketingMessages(deliveryCtx(), [message('member@example.test')], withWorkspaceEmailTransport({ ...fixture.deps,
      delivery: { run: (tenantId, operation) => delivery.run(tenantId, (repos) => operation({ ...repos, marketingOutbox: { ...repos.marketingOutbox, enqueue: async () => { throw new Error('storage failure'); } } })) },
    }))).rejects.toThrow('storage failure');
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(0);
    expect(await fixture.db.select().from(unsubscribeTokens)).toHaveLength(0);
    expect(await fixture.db.select().from(emailEvents)).toHaveLength(0);
  }, 60000);

  it.each(['erased-owner-contact', 'placeholder-owner-contact', 'erased-owner-member', 'erased-legacy-member'] as const)('never dispatches a queued send to a previous address once its recorded owner is erased (%s)', async (scenario) => {
    fixture = await createDeliveryFixture();
    const previous = 'previous@example.test';
    await fixture.db.insert(user).values({ id: 'user-a', email: 'user-a@example.test', name: 'Member' });
    await fixture.db.insert(members).values({ id: 'member-a', tenantId: 'delivery-a', userId: 'user-a', email: previous, createdAt: DELIVERY_NOW });
    await fixture.consent(previous);
    const queued = await sendMarketingMessages(deliveryCtx(), [message(previous)], withWorkspaceEmailTransport(fixture.deps));
    expect(queued.ok && queued.value[0]?.status).toBe('queued');
    if (scenario === 'erased-owner-contact' || scenario === 'placeholder-owner-contact') {
      const email = scenario === 'erased-owner-contact' ? 'contact@example.test' : 'deleted-contact-a@anonymized.invalid';
      await fixture.db.insert(marketingContacts).values({ id: 'contact-a', tenantId: 'delivery-a', email, emailHmac: fixture.deps.hmac.compute('delivery-a', email), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
      if (scenario === 'erased-owner-contact') await createMarketingDirectoryEventRepository(fixture.db).append('delivery-a', {
        id: 'contact-erased', tenantId: 'delivery-a', subjectKind: 'contact', subjectId: 'contact-a', type: 'contact_erased', actor: 'member_erasure',
        importId: null, payload: {}, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW,
      });
      await fixture.db.update(campaignSends).set({ memberId: null, contactId: null, ownerMemberId: null, ownerContactId: 'contact-a', ownerRecordedAt: DELIVERY_NOW });
    } else {
      await fixture.db.update(campaignSends).set(scenario === 'erased-owner-member'
        ? { memberId: null, contactId: null, ownerMemberId: 'member-a', ownerContactId: null, ownerRecordedAt: DELIVERY_NOW }
        : { memberId: 'member-a', contactId: null, ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null });
      await fixture.db.update(members).set({ email: 'current@example.test' }).where(eq(members.id, 'member-a'));
      const tombstone = memberTombstone('member-a');
      if (scenario === 'erased-legacy-member') await fixture.db.update(members).set({ deletedAt: DELIVERY_NOW }).where(eq(members.id, 'member-a'));
      else expect(await createMemberErasureRepository(fixture.db, fixture.deps.hmac).pseudonymize('delivery-a', {
        memberId: 'member-a', deletedAt: DELIVERY_NOW, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
      })).not.toBeNull();
    }
    await fixture.db.update(campaignSends).set({ redactedAt: null });

    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, fixture.deps);

    expect(result.ok && result.value).toMatchObject({ sent: 0, skipped: 1 });
    expect(fixture.sent).toHaveLength(0);
    expect(await fixture.db.select({ status: marketingOutbox.status, lastError: marketingOutbox.lastError }).from(marketingOutbox)).toEqual([{ status: 'skipped', lastError: 'Recipient erased' }]);
    expect(await fixture.db.select({ status: campaignSends.status }).from(campaignSends)).toEqual([{ status: 'skipped' }]);
  }, 60000);

  it('fences stale claims and retains uncertain acceptance without resending', async () => {
    fixture = await createDeliveryFixture();
    await fixture.consent('member@example.test');
    await sendMarketingMessages(deliveryCtx(), [message('member@example.test')], withWorkspaceEmailTransport(fixture.deps));
    const first = await fixture.deps.marketingOutbox.claim('delivery-a', { workerId: 'first', now: DELIVERY_NOW, lockedUntil: '2026-09-09T10:00:01.000Z' });
    const second = await fixture.deps.marketingOutbox.claim('delivery-a', { workerId: 'second', now: '2026-09-09T10:00:02.000Z', lockedUntil: '2026-09-09T10:00:03.000Z' });
    expect(first).not.toBeNull(); expect(second).not.toBeNull();
    if (first === null || second === null) return;
    expect(await fixture.deps.marketingOutbox.save('delivery-a', { ...first, status: 'dispatching' })).toBe(false);
    fixture.setNow('2026-09-09T10:00:04.000Z');
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'third', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, { ...fixture.deps, ses: { send: async () => err({ kind: 'ambiguous', cause: 'timeout', detail: 'Timeout after submission' }) } });
    expect(result.ok && result.value.uncertain).toBe(1);
    await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'fourth', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, fixture.deps);
    expect(fixture.sent).toHaveLength(0);
    expect((await fixture.db.select().from(marketingOutbox).where(eq(marketingOutbox.id, first.id)))[0]?.status).toBe('uncertain');
  }, 60000);

  const ambiguous = { ses: { send: async () => err({ kind: 'ambiguous' as const, cause: 'timeout' as const, detail: 'Timeout after submission' }) } };
  const uncertainCampaign = async (emails: string[]) => {
    const current = await createDeliveryFixture();
    fixture = current;
    await current.db.insert(campaigns).values({ id: 'campaign-a', tenantId: 'delivery-a', name: 'News', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId: 'consent', status: 'running', toSend: emails.length, createdAt: DELIVERY_NOW });
    for (const email of emails) await current.consent(email);
    await sendMarketingMessages(deliveryCtx(), emails.map(message), withWorkspaceEmailTransport(current.deps));
    await current.db.update(campaignSends).set({ campaignId: 'campaign-a' });
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, { ...current.deps, ...ambiguous });
    expect(result.ok && result.value.uncertain).toBe(emails.length);
    return current;
  };
  const failedCount = async () => (await fixture?.db.select({ failed: campaigns.failed }).from(campaigns))?.[0]?.failed;

  it('expires unconfirmed acceptance into a failure once, and a later Send event reopens it as sent', async () => {
    fixture = await uncertainCampaign(['one@example.test']);
    const outbox = fixture.deps.marketingOutbox;
    expect(await outbox.listTenantIds({ uncertainBefore: '2026-09-09T09:00:00.000Z' })).toEqual([]);
    expect(await outbox.listTenantIds({ uncertainBefore: '2026-09-09T11:00:00.000Z' })).toEqual(['delivery-a']);
    expect(await fixture.deps.sends.hasPendingByCampaign('delivery-a', 'campaign-a')).toBe(true);
    expect(await fixture.deps.sends.hasPendingByCampaign('delivery-a', 'campaign-a', { uncertainBefore: '2026-09-09T11:00:00.000Z' })).toBe(false);
    expect(await outbox.expireUncertain('delivery-a', { now: '2026-09-09T11:00:00.000Z', cutoff: '2026-09-09T09:00:00.000Z', limit: 100 })).toBe(0);
    expect(await outbox.expireUncertain('delivery-a', { now: '2026-09-09T11:00:00.000Z', cutoff: '2026-09-09T11:00:00.000Z', limit: 100 })).toBe(1);
    expect(await outbox.expireUncertain('delivery-a', { now: '2026-09-09T11:01:00.000Z', cutoff: '2026-09-09T11:01:00.000Z', limit: 100 })).toBe(0);
    expect(await fixture.db.select({ status: marketingOutbox.status, resolution: marketingOutbox.resolution, resolvedBy: marketingOutbox.resolvedBy, lastError: marketingOutbox.lastError }).from(marketingOutbox))
      .toEqual([{ status: 'failed', resolution: 'expired', resolvedBy: 'system', lastError: 'acceptance_unconfirmed' }]);
    expect(await fixture.db.select({ status: campaignSends.status }).from(campaignSends)).toEqual([{ status: 'failed' }]);
    expect(await failedCount()).toBe(1);
    expect((await fixture.db.select({ type: emailEvents.type }).from(emailEvents).where(eq(emailEvents.type, 'failed')))).toHaveLength(1);
    const [send] = await fixture.deps.sends.listByCampaign('delivery-a', 'campaign-a');
    if (send === undefined) throw new Error('Send is missing');
    await outbox.reconcile('delivery-a', { ...send, sesMessageId: 'ses-late' }, {
      id: 'late-send', tenantId: 'delivery-a', mailKind: 'marketing', refId: send.id, type: 'accepted', meta: { sesMessageId: 'ses-late' }, occurredAt: '2026-09-09T11:02:00.000Z', createdAt: '2026-09-09T11:02:00.000Z',
    });
    expect(await fixture.db.select({ status: marketingOutbox.status, resolution: marketingOutbox.resolution, sesMessageId: marketingOutbox.sesMessageId }).from(marketingOutbox))
      .toEqual([{ status: 'sent', resolution: 'feedback', sesMessageId: 'ses-late' }]);
    expect(await fixture.db.select({ sent: campaigns.sent, failed: campaigns.failed }).from(campaigns)).toEqual([{ sent: 1, failed: 0 }]);
  }, 60000);

  it('marks unconfirmed rows as not sent only for the exact open count', async () => {
    fixture = await uncertainCampaign(['one@example.test', 'two@example.test']);
    const outbox = fixture.deps.marketingOutbox;
    expect(await outbox.uncertainSummary('delivery-a', 'campaign-a', { quarantineBefore: DELIVERY_NOW, subscriptionConfirmed: false })).toMatchObject({
      campaignStatus: expect.any(String), open: 2, closed: 0, byCause: { timeout: 2 }, retryCandidates: 2, subscriptionConfirmed: false, feedbackBacklog: 0, deadLetters: 0,
    });
    const action = { actor: 'owner', now: '2026-09-09T10:10:00.000Z' };
    expect(await outbox.markNotSent('delivery-a', 'campaign-a', { ...action, expectedCount: 1 })).toEqual(err('count_mismatch'));
    expect(await outbox.markNotSent('delivery-a', 'campaign-a', { ...action, expectedCount: 2 })).toEqual({ ok: true, value: { affected: 2, remaining: 0 } });
    expect(await outbox.markNotSent('delivery-a', 'campaign-a', { ...action, expectedCount: 0 })).toEqual(err('none_eligible'));
    expect(await fixture.db.select({ status: marketingOutbox.status, resolution: marketingOutbox.resolution, resolvedBy: marketingOutbox.resolvedBy }).from(marketingOutbox))
      .toEqual([{ status: 'failed', resolution: 'operator_not_sent', resolvedBy: 'owner' }, { status: 'failed', resolution: 'operator_not_sent', resolvedBy: 'owner' }]);
    expect(await failedCount()).toBe(2);
    expect(await outbox.uncertainSummary('delivery-a', 'campaign-a', { quarantineBefore: '2026-09-09T11:00:00.000Z', subscriptionConfirmed: true })).toMatchObject({ open: 0, closed: 2, retryCandidates: 2, retryEligible: 2 });
  }, 60000);

  it('retries closed rows once, only past the quarantine and with confirmed, drained feedback', async () => {
    fixture = await uncertainCampaign(['one@example.test', 'two@example.test']);
    const outbox = fixture.deps.marketingOutbox;
    expect(await outbox.expireUncertain('delivery-a', { now: '2026-09-09T11:00:00.000Z', cutoff: '2026-09-09T11:00:00.000Z', limit: 100 })).toBe(2);
    await fixture.db.update(campaigns).set({ status: 'finished', finishedAt: '2026-09-09T11:00:00.000Z' });
    await fixture.db.update(tenantSesSettings).set({ snsSubscriptionConfirmedAt: DELIVERY_NOW });
    const retry = (quarantineBefore: string, expectedCount = 2, subscriptionConfirmed = true) => outbox.retryUncertain('delivery-a', 'campaign-a', { actor: 'owner', now: '2026-09-09T11:30:00.000Z', quarantineBefore, expectedCount, subscriptionConfirmed });
    expect(await retry('2026-09-09T11:00:00.000Z', 2, false)).toEqual(err('sns_subscription_unconfirmed'));
    await fixture.db.insert(marketingSnsInbox).values({ id: 'inbox-dead', tenantId: 'delivery-a', topicArn: 'topic-a', snsMessageId: 'sns-dead', messageType: 'Notification', bodySha256: 'sha', verifiedAt: '2026-09-09T10:30:00.000Z', receivedAt: '2026-09-09T10:30:00.000Z', status: 'dead_letter', nextAttemptAt: '2026-09-09T10:30:00.000Z' });
    expect(await retry('2026-09-09T11:00:00.000Z')).toEqual(err('feedback_backlog'));
    await fixture.db.update(marketingSnsInbox).set({ status: 'processed' });
    expect(await retry('2026-09-09T09:00:00.000Z')).toEqual(err('quarantine'));
    expect(await retry('2026-09-09T11:00:00.000Z', 1)).toEqual(err('count_mismatch'));
    expect(await retry('2026-09-09T11:00:00.000Z')).toEqual({ ok: true, value: { affected: 2, remaining: 0 } });
    expect(await fixture.db.select({ status: marketingOutbox.status, resolution: marketingOutbox.resolution, operatorRetries: marketingOutbox.operatorRetries }).from(marketingOutbox))
      .toEqual([{ status: 'retry', resolution: 'operator_retry', operatorRetries: 1 }, { status: 'retry', resolution: 'operator_retry', operatorRetries: 1 }]);
    expect(await fixture.db.select({ status: campaigns.status, failed: campaigns.failed, finishedAt: campaigns.finishedAt, runNumber: campaigns.runNumber }).from(campaigns)).toEqual([{ status: 'running', failed: 0, finishedAt: null, runNumber: 1 }]);
    expect((await fixture.db.select({ status: campaignSends.status }).from(campaignSends)).map((row) => row.status)).toEqual(['pending', 'pending']);
    fixture.setNow('2026-09-09T11:31:00.000Z');
    const again = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'retry', deadlineAt: '2026-09-09T11:31:50.000Z', maxSends: 10 }, { ...fixture.deps, ...ambiguous });
    const uncertainAgain = again.ok ? again.value.uncertain : 0;
    expect(uncertainAgain).toBeGreaterThan(0);
    expect(await outbox.expireUncertain('delivery-a', { now: '2026-09-09T13:00:00.000Z', cutoff: '2026-09-09T13:00:00.000Z', limit: 100 })).toBe(uncertainAgain);
    expect(await retry('2026-09-09T13:00:00.000Z')).toEqual(err('none_eligible'));
  }, 60000);

  const RETRY_AT = '2026-09-09T11:30:00.000Z';
  const closedCampaign = async () => {
    const current = await uncertainCampaign(['one@example.test']);
    const { db, deps } = current;
    await deps.marketingOutbox.expireUncertain('delivery-a', { now: '2026-09-09T11:00:00.000Z', cutoff: '2026-09-09T11:00:00.000Z', limit: 100 });
    await db.update(campaigns).set({ status: 'finished', finishedAt: '2026-09-09T11:00:00.000Z' });
    await db.update(tenantSesSettings).set({ snsSubscriptionConfirmedAt: DELIVERY_NOW });
    await db.insert(organizations).values({ id: 'organization-a', slug: 'organization-a', name: 'Organization', status: 'active', maxWorkspaces: 5, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
    await db.update(tenants).set({ organizationId: 'organization-a' }).where(eq(tenants.id, 'delivery-a'));
    await db.insert(tenantAdmins).values({ id: 'owner-grant', tenantId: 'delivery-a', userId: 'owner', role: 'owner' });
    await db.insert(tenantConfigSources).values({ tenantId: 'delivery-a', configGroup: 'email_transport', source: 'organization', updatedAt: DELIVERY_NOW, updatedByUserId: 'owner' });
    const audit = { kind: 'config_source.changed' as const, actorUserId: 'owner', actorEmail: 'owner@example.test', at: RETRY_AT };
    return {
      db, deps, consent: current.consent, url: current.url,
      retry: (session = db) => createMarketingOutboxRepository(session).retryUncertain('delivery-a', 'campaign-a', { actor: 'owner', now: RETRY_AT, quarantineBefore: '2026-09-09T11:00:00.000Z', expectedCount: 1, subscriptionConfirmed: true }),
      switchToWorkspace: () => createWorkspaceEmailSourceRepository(db).change('delivery-a', {
        organizationId: 'organization-a', source: 'workspace', expectedSource: 'organization', actor: { side: 'workspace', userId: 'owner' },
        expectedOrganizationSecrets: {}, expectedSender: null,
        organizationAudit: { ...audit, id: 'organization-audit', actorKeyId: null, subjectTenantId: 'delivery-a', subjectUserId: null },
        tenantAudit: { ...audit, id: 'tenant-audit', subjectMemberId: null },
      }),
      state: async () => ({
        campaign: (await db.select({ status: campaigns.status }).from(campaigns))[0]?.status,
        message: (await db.select({ status: marketingOutbox.status }).from(marketingOutbox))[0]?.status,
        source: (await db.select({ source: tenantConfigSources.source }).from(tenantConfigSources))[0]?.source ?? 'workspace',
      }),
    };
  };

  const holdLock = async (db: Db, acquire: (tx: Db) => Promise<unknown>) => {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let done: Promise<void> = Promise.resolve();
    const pid = await new Promise<number>((resolve, reject) => {
      done = db.transaction(async (tx) => {
        await acquire(tx);
        const [backend] = await tx.select({ pid: sql<number>`pid` }).from(sql`(select pg_backend_pid() as pid) as backend`);
        resolve(backend?.pid ?? 0);
        await released;
      });
      done.catch(reject);
    });
    return { pid, release: async () => { release(); await done; } };
  };
  const releasing = async <T>(lock: { release: () => Promise<void> }, run: (started: <P extends Promise<unknown>>(operation: P) => P) => Promise<T>) => {
    const operations: Promise<unknown>[] = [];
    try {
      return await run((operation) => { operations.push(operation); return operation; });
    } finally {
      await lock.release();
      await Promise.allSettled(operations);
    }
  };
  const waitingOn = async (db: Db, pid: number) => (await db.select({ pid: sql<number>`pid` }).from(sql`pg_stat_activity`)
    .where(sql`datname = current_database() and ${pid}::integer = any(pg_blocking_pids(pid))`)).map((row) => row.pid);
  const untilWaitingOn = async (db: Db, pid: number) => vi.waitFor(async () => {
    const [waiter] = await waitingOn(db, pid);
    if (waiter === undefined) throw new Error('No transaction waits on this backend yet');
    return waiter;
  }, { timeout: 10_000 });
  const untilSettledOrWaitingOn = async (db: Db, operation: Promise<unknown>, pid: number) => {
    let settled = false;
    const observe = () => { settled = true; };
    operation.then(observe, observe);
    await vi.waitFor(async () => {
      if (!settled && (await waitingOn(db, pid)).length === 0) throw new Error('The operation neither settled nor waits on this backend yet');
    }, { timeout: 10_000 });
  };

  it('makes an operator retry wait for an e-mail source switch and act on the settings it left', async () => {
    const h = await closedCampaign();
    const settings = await holdLock(h.db, (tx) => tx.select().from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, 'delivery-a')).for('update'));
    const operations = await releasing(settings, async (started) => {
      const switched = started(h.switchToWorkspace());
      const switchPid = await untilWaitingOn(h.db, settings.pid);
      const retried = started(h.retry());
      await untilSettledOrWaitingOn(h.db, retried, switchPid);
      return [switched, retried];
    });

    expect(await Promise.all(operations)).toEqual([{ status: 'changed' }, err('sns_subscription_unconfirmed')]);
    expect(await h.state()).toEqual({ campaign: 'finished', message: 'failed', source: 'workspace' });
  }, 60000);

  it('refuses an operator retry whose feedback confirmation was cleared during the wait when the session default is repeatable read', async () => {
    const h = await closedCampaign();
    expect(await takeAfterHolderCommits({
      databaseUrl: h.url,
      sessionDefault: 'repeatable read',
      hold: async (tx) => {
        await lockEmailEventErasure(tx, 'delivery-a');
        await tx.update(tenantSesSettings).set({ snsSubscriptionConfirmedAt: null }).where(eq(tenantSesSettings.tenantId, 'delivery-a'));
      },
      take: h.retry,
    })).toEqual(err('sns_subscription_unconfirmed'));
    expect(await h.state()).toMatchObject({ campaign: 'finished', message: 'failed' });
  }, 60000);

  it('refuses an e-mail source switch that waited for an operator retry', async () => {
    const h = await closedCampaign();
    const campaign = await holdLock(h.db, (tx) => tx.select().from(campaigns).where(eq(campaigns.id, 'campaign-a')).for('update'));
    const operations = await releasing(campaign, async (started) => {
      const retried = started(h.retry());
      const retryPid = await untilWaitingOn(h.db, campaign.pid);
      const switched = started(h.switchToWorkspace());
      await untilSettledOrWaitingOn(h.db, switched, retryPid);
      return [switched, retried];
    });

    expect(await Promise.all(operations)).toEqual([{ status: 'email_delivery_in_progress' }, { ok: true, value: { affected: 1, remaining: 0 } }]);
    expect(await h.state()).toEqual({ campaign: 'running', message: 'retry', source: 'organization' });
  }, 60000);

  it.each(['retry', 'delivery'] as const)('finishes an operator retry and a marketing delivery without a deadlock when the %s starts first', async (first) => {
    const h = await closedCampaign();
    await h.consent('two@example.test');
    const erasure = await holdLock(h.db, (tx) => lockEmailEventErasure(tx, 'delivery-a'));
    const deliver = () => sendMarketingMessages(deliveryCtx(), [message('two@example.test')], withWorkspaceEmailTransport(h.deps));
    const { retried, delivered } = await releasing(erasure, async (started) => {
      const start = { retry: () => ({ retried: started(h.retry()) }), delivery: () => ({ delivered: started(deliver()) }) };
      const leading = start[first]();
      const leadingPid = await untilWaitingOn(h.db, erasure.pid);
      const following = first === 'retry' ? start.delivery() : start.retry();
      await vi.waitFor(async () => {
        const waiting = new Set([...await waitingOn(h.db, erasure.pid), ...await waitingOn(h.db, leadingPid)]);
        expect(waiting.size).toBe(2);
      }, { timeout: 10_000 });
      return { retried: undefined, delivered: undefined, ...leading, ...following };
    });

    expect(await retried).toEqual({ ok: true, value: { affected: 1, remaining: 0 } });
    expect(await delivered).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
  }, 60000);

  const LEASE_EXPIRED_AT = '2026-09-09T10:05:00.000Z';
  const abandonedCampaign = async () => {
    const current = await createDeliveryFixture();
    fixture = current;
    const emails = ['one@example.test', 'two@example.test'];
    await current.db.insert(campaigns).values({ id: 'campaign-a', tenantId: 'delivery-a', name: 'News', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId: 'consent', status: 'running', toSend: emails.length, createdAt: DELIVERY_NOW });
    for (const email of emails) await current.consent(email);
    await sendMarketingMessages(deliveryCtx(), emails.map(message), withWorkspaceEmailTransport(current.deps));
    await current.db.update(campaignSends).set({ campaignId: 'campaign-a' });
    let attempts = 0;
    const delivery: typeof current.deps.delivery = { run: async (tenantId, operation) => {
      if (attempts === emails.length) throw new Error('Worker stopped');
      return current.deps.delivery.run(tenantId, operation);
    } };
    const stoppingWorker = { ...current.deps, delivery, ses: { send: async () => { attempts += 1; return ambiguous.ses.send(); } } };
    await expect(dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, stoppingWorker)).rejects.toThrow('Worker stopped');
    expect(await messageStatuses(current.db)).toEqual(['dispatching', 'uncertain']);
    current.setNow(LEASE_EXPIRED_AT);
    return current;
  };
  const setCampaignPaused = (current: Awaited<ReturnType<typeof createDeliveryFixture>>, paused: boolean) =>
    pauseCampaign(deliveryCtx(), { campaignId: 'campaign-a', resume: !paused }, { ...current.deps, audience: createMarketingAudienceRepository(current.db), scheduler: createCronMarketingScheduler() });
  const messageStatuses = async (db: Db) => (await db.select({ status: marketingOutbox.status }).from(marketingOutbox)).map((row) => row.status).sort();
  const markNotSent = (current: Awaited<ReturnType<typeof createDeliveryFixture>>, expectedCount: number, db: Db = current.db) =>
    markCampaignUncertainNotSent(deliveryCtx(), { campaignId: 'campaign-a', expectedCount }, { ...current.deps, marketingOutbox: createMarketingOutboxRepository(db) });

  it('closes nothing when a lease expiry adds an unconfirmed message while the operator confirms the earlier count', async () => {
    const h = await abandonedCampaign();
    const expiry = await holdLock(h.db, async (tx) => {
      await tx.execute(sql`LOCK TABLE ${marketingOutbox} IN EXCLUSIVE MODE`);
      expect(await createMarketingOutboxRepository(tx).recoverExpired('delivery-a', LEASE_EXPIRED_AT)).toBe(1);
    });
    const marked = await releasing(expiry, async (started) => {
      const operation = started(markNotSent(h, 1));
      await untilWaitingOn(h.db, expiry.pid);
      return { operation };
    });

    expect(await marked.operation).toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'count_mismatch' } } });
    expect(await messageStatuses(h.db)).toEqual(['uncertain', 'uncertain']);
    expect(await failedCount()).toBe(0);
  }, 60000);

  it('recovers only the lease still expired after a wait when the session default is repeatable read', async () => {
    const h = await abandonedCampaign();
    await h.db.update(marketingOutbox).set({ status: 'dispatching', lockedUntil: DELIVERY_NOW });
    const [leaving] = await h.db.select({ id: marketingOutbox.id }).from(marketingOutbox).limit(1);
    if (leaving === undefined) throw new Error('Message is missing');
    expect(await takeAfterHolderCommits({
      databaseUrl: h.url,
      sessionDefault: 'repeatable read',
      hold: async (tx) => {
        await tx.execute(sql`LOCK TABLE ${marketingOutbox} IN EXCLUSIVE MODE`);
        await tx.update(marketingOutbox).set({ status: 'sent' }).where(eq(marketingOutbox.id, leaving.id));
      },
      take: (session) => createMarketingOutboxRepository(session).recoverExpired('delivery-a', LEASE_EXPIRED_AT),
    })).toBe(1);
    expect(await messageStatuses(h.db)).toEqual(['sent', 'uncertain']);
  }, 60000);

  it('confirms the full open count above the batch limit, closes the oldest 10,000 and reports the rest', async () => {
    const h = await uncertainCampaign(['newest@example.test']);
    const older = Array.from({ length: 10_000 }, (_, index) => ({ send: `older-send-${String(index)}`, outbox: `older-${String(index)}` }));
    for (let offset = 0; offset < older.length; offset += 2_500) {
      const chunk = older.slice(offset, offset + 2_500);
      await h.db.insert(campaignSends).values(chunk.map((row) => ({
        id: row.send, tenantId: 'delivery-a', campaignId: 'campaign-a', source: 'broadcast' as const, email: `${row.send}@example.test`, subject: 'News', status: 'sending' as const, createdAt: DELIVERY_NOW,
      })));
      await h.db.insert(marketingOutbox).values(chunk.map((row) => ({
        id: row.outbox, tenantId: 'delivery-a', campaignSendId: row.send, payload: null, status: 'uncertain' as const, attempts: 1, nextAttemptAt: DELIVERY_NOW,
        uncertainAt: '2026-09-09T09:00:00.000Z', uncertainCause: 'timeout', createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
      })));
    }

    expect(await markNotSent(h, 10_000)).toMatchObject({ ok: false, error: { details: { gate: 'count_mismatch' } } });
    expect(await markNotSent(h, 10_001)).toEqual({ ok: true, value: { affected: 10_000, remaining: 1 } });
    expect(await h.db.select({ email: campaignSends.email }).from(campaignSends).where(eq(campaignSends.status, 'sending'))).toEqual([{ email: 'newest@example.test' }]);
    expect(await failedCount()).toBe(10_000);
  }, 60000);

  it('leaves a message open when its lease expires after the operator action locked its rows, beside a purge and a pause', async () => {
    const h = await abandonedCampaign();
    const campaign = await holdLock(h.db, (tx) => tx.select().from(campaigns).where(eq(campaigns.id, 'campaign-a')).for('update'));
    const operations = await releasing(campaign, async (started) => {
      const marked = started(markNotSent(h, 1));
      const markPid = await untilWaitingOn(h.db, campaign.pid);
      expect(await h.deps.marketingOutbox.recoverExpired('delivery-a', LEASE_EXPIRED_AT)).toBe(1);
      expect(await h.deps.marketingOutbox.purge('delivery-a', '2026-09-09T12:00:00.000Z', LEASE_EXPIRED_AT)).toBe(0);
      const paused = started(setCampaignPaused(h, true));
      await vi.waitFor(async () => {
        const waiting = new Set([...await waitingOn(h.db, campaign.pid), ...await waitingOn(h.db, markPid)]);
        expect(waiting.size).toBe(2);
      }, { timeout: 10_000 });
      return { marked, paused };
    });

    expect(await operations.marked).toEqual({ ok: true, value: { affected: 1, remaining: 1 } });
    expect(await operations.paused).toMatchObject({ ok: true, value: { status: 'paused' } });
    expect(await messageStatuses(h.db)).toEqual(['failed', 'uncertain']);
    expect(await failedCount()).toBe(1);
    expect(await setCampaignPaused(h, false)).toMatchObject({ ok: true, value: { status: 'running' } });
    expect(await markNotSent(h, 1)).toEqual({ ok: true, value: { affected: 1, remaining: 0 } });
  }, 60000);

  it('refuses the earlier count when a lease expiry commits during the wait and the session default is repeatable read', async () => {
    const h = await abandonedCampaign();
    expect(await takeAfterHolderCommits({
      databaseUrl: h.url,
      sessionDefault: 'repeatable read',
      hold: async (tx) => {
        await lockEmailEventErasure(tx, 'delivery-a');
        await createMarketingOutboxRepository(tx).recoverExpired('delivery-a', LEASE_EXPIRED_AT);
      },
      take: (session) => markNotSent(h, 1, session),
    })).toMatchObject({ ok: false, error: { code: 'conflict', details: { gate: 'count_mismatch' } } });
    expect(await messageStatuses(h.db)).toEqual(['uncertain', 'uncertain']);
    expect(await failedCount()).toBe(0);
  }, 60000);

  it.each(SESSION_DEFAULTS.flatMap((sessionDefault) => [
    { sessionDefault, outcome: 'closes nothing', expectedCount: 2, marked: { ok: false, error: { code: 'conflict', details: { gate: 'count_mismatch' } } }, statuses: ['sent', 'uncertain'], failed: 0 },
    { sessionDefault, outcome: 'closes the remaining message', expectedCount: 1, marked: { ok: true, value: { affected: 1, remaining: 0 } }, statuses: ['failed', 'sent'], failed: 1 },
  ]))('$outcome for a confirmed count of $expectedCount when one of two messages leaves during the wait and the session default is $sessionDefault', async ({ sessionDefault, expectedCount, marked, statuses, failed }) => {
    const h = await uncertainCampaign(['one@example.test', 'two@example.test']);
    const [leaving] = await h.db.select({ id: marketingOutbox.id }).from(marketingOutbox).limit(1);
    if (leaving === undefined) throw new Error('Message is missing');
    expect(await takeAfterHolderCommits({
      databaseUrl: h.url,
      sessionDefault,
      hold: (tx) => tx.update(marketingOutbox).set({ status: 'sent' }).where(eq(marketingOutbox.id, leaving.id)),
      take: (session) => markNotSent(h, expectedCount, session),
    })).toMatchObject(marked);
    expect(await messageStatuses(h.db)).toEqual(statuses);
    expect(await failedCount()).toBe(failed);
  }, 60000);

  it('finishes the operator action and a lease recovery without a deadlock when messages become unconfirmed in the opposite order', async () => {
    const h = await createDeliveryFixture();
    fixture = h;
    const ids = { first: 'message-1', second: 'message-2', third: 'message-3' };
    await h.db.insert(campaigns).values({ id: 'campaign-a', tenantId: 'delivery-a', name: 'News', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId: 'consent', status: 'running', toSend: 3, createdAt: DELIVERY_NOW });
    for (const [index, id] of Object.values(ids).entries()) {
      await h.db.insert(campaignSends).values({ id: `${id}-send`, tenantId: 'delivery-a', campaignId: 'campaign-a', source: 'broadcast', email: `${id}@example.test`, subject: 'News', status: 'sending', createdAt: DELIVERY_NOW });
      await h.db.insert(marketingOutbox).values({
        id, tenantId: 'delivery-a', campaignSendId: `${id}-send`, payload: null, status: 'dispatching', attempts: 1, nextAttemptAt: `2026-09-09T10:00:0${String(index)}.000Z`,
        lockedBy: 'worker', lockedUntil: DELIVERY_NOW, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
      });
    }
    const becomeUncertain = (db: Db, id: string, uncertainAt: string) => db.update(marketingOutbox)
      .set({ status: 'uncertain', uncertainAt, uncertainCause: 'timeout', lockedBy: null, lockedUntil: null }).where(eq(marketingOutbox.id, id));

    const firstHolder = await holdLock(h.db, (tx) => becomeUncertain(tx, ids.first, '2026-09-09T10:04:00.000Z'));
    const secondHolder = await holdLock(h.db, (tx) => tx.select().from(marketingOutbox).where(eq(marketingOutbox.id, ids.second)).for('update'));
    const { recovered, marked } = await releasing(firstHolder, () => releasing(secondHolder, async (started) => {
      const recovery = started(h.deps.marketingOutbox.recoverExpired('delivery-a', LEASE_EXPIRED_AT));
      await untilSettledOrWaitingOn(h.db, recovery, firstHolder.pid);
      const recoveryPid = (await waitingOn(h.db, firstHolder.pid))[0];
      await becomeUncertain(h.db, ids.third, '2026-09-09T10:03:00.000Z');
      await firstHolder.release();
      await untilSettledOrWaitingOn(h.db, recovery, secondHolder.pid);
      const operation = started(markNotSent(h, 2));
      await untilSettledOrWaitingOn(h.db, operation, recoveryPid ?? secondHolder.pid);
      return { recovered: recovery, marked: operation };
    }));

    const [recovery, mark] = await Promise.allSettled([recovered, marked]);
    expect(mark).toEqual({ status: 'fulfilled', value: { ok: true, value: { affected: 2, remaining: 0 } } });
    expect(recovery).toEqual({ status: 'fulfilled', value: 1 });
    expect(await messageStatuses(h.db)).toEqual(['dispatching', 'failed', 'failed']);
    expect(await failedCount()).toBe(2);
    expect(await h.db.select({ refId: emailEvents.refId }).from(emailEvents).where(eq(emailEvents.type, 'failed')).orderBy(emailEvents.refId))
      .toEqual([{ refId: 'message-1-send' }, { refId: 'message-3-send' }]);
    expect(await h.deps.marketingOutbox.recoverExpired('delivery-a', LEASE_EXPIRED_AT)).toBe(1);
    expect(await messageStatuses(h.db)).toEqual(['failed', 'failed', 'uncertain']);
  }, 60000);

  type Fixture = Awaited<ReturnType<typeof createDeliveryFixture>>;
  const neighbours = {
    retry: (h: Fixture) => h.deps.marketingOutbox.retryUncertain('delivery-a', 'campaign-a', { actor: 'owner', now: RETRY_AT, quarantineBefore: '2026-09-09T11:00:00.000Z', expectedCount: 1, subscriptionConfirmed: true }),
    expiry: (h: Fixture) => h.deps.marketingOutbox.expireUncertain('delivery-a', { now: RETRY_AT, cutoff: RETRY_AT, limit: 100 }),
    feedback: async (h: Fixture) => {
      const [send] = await h.deps.sends.listByCampaign('delivery-a', 'campaign-a');
      if (send === undefined) throw new Error('Send is missing');
      return h.deps.delivery.run('delivery-a', (repos) => applyVerifiedSesEvent(deliveryWebhookCtx(), {
        kind: 'send', topicArn: 'topic-a', messageId: 'ses-late', campaignSendId: send.id, occurredAt: RETRY_AT, raw: {}, recipient: send.email,
      }, { ...h.deps, ...repos }));
    },
    delivery: (h: Fixture) => sendMarketingMessages(deliveryCtx(), [message('two@example.test')], withWorkspaceEmailTransport(h.deps)),
  };
  const closedOne = { ok: true, value: { affected: 1, remaining: 0 } };
  const noneOpen = { ok: false, error: { code: 'conflict', details: { gate: 'none_eligible' } } };
  const queued = { ok: true, value: [{ status: 'queued' }] };
  const applied = { ok: true, value: { kind: 'applied' } };

  it.each([
    { neighbour: 'retry', first: 'mark', marked: closedOne, other: closedOne, statuses: ['retry'], failed: 0 },
    { neighbour: 'retry', first: 'neighbour', marked: noneOpen, other: closedOne, statuses: ['retry'], failed: 0 },
    { neighbour: 'expiry', first: 'mark', marked: closedOne, other: 0, statuses: ['failed'], failed: 1 },
    { neighbour: 'expiry', first: 'neighbour', marked: noneOpen, other: 1, statuses: ['failed'], failed: 1 },
    { neighbour: 'feedback', first: 'mark', marked: closedOne, other: applied, statuses: ['sent'], failed: 0 },
    { neighbour: 'feedback', first: 'neighbour', marked: noneOpen, other: applied, statuses: ['sent'], failed: 0 },
    { neighbour: 'delivery', first: 'mark', marked: closedOne, other: queued, statuses: ['failed', 'pending'], failed: 1 },
    { neighbour: 'delivery', first: 'neighbour', marked: closedOne, other: queued, statuses: ['failed', 'pending'], failed: 1 },
  ] as const)('takes turns with $neighbour without a deadlock when the $first starts first', async ({ neighbour, first, marked, other, statuses, failed }) => {
    const h = await uncertainCampaign(['one@example.test']);
    await h.db.update(tenantSesSettings).set({ snsSubscriptionConfirmedAt: DELIVERY_NOW });
    await h.consent('two@example.test');
    const erasure = await holdLock(h.db, (tx) => lockEmailEventErasure(tx, 'delivery-a'));
    const operations = await releasing(erasure, async (started) => {
      const mark = () => started(markNotSent(h, 1));
      const run = () => started<Promise<unknown>>(neighbours[neighbour](h));
      const leading = first === 'mark' ? mark() : run();
      await untilWaitingOn(h.db, erasure.pid);
      const following = first === 'mark' ? run() : mark();
      await vi.waitFor(async () => { expect(await waitingOn(h.db, erasure.pid)).toHaveLength(2); }, { timeout: 10_000 });
      return first === 'mark' ? { marked: leading, other: following } : { marked: following, other: leading };
    });

    const outcomes = { marked: await operations.marked, other: await operations.other };
    expect(outcomes).toMatchObject({ marked, other });
    expect(await messageStatuses(h.db)).toEqual(statuses);
    expect(await failedCount()).toBe(failed);
  }, 60000);

  it('does not expose or mutate another tenant campaign or outbox rows', async () => {
    fixture = await createDeliveryFixture();
    const campaignRows = [
      { id: 'campaign-a', tenantId: 'delivery-a', name: 'News A', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId: 'consent', status: 'running' as const, toSend: 1, createdAt: DELIVERY_NOW },
      { id: 'campaign-b', tenantId: 'delivery-b', name: 'News B', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId: 'consent', status: 'running' as const, toSend: 1, createdAt: DELIVERY_NOW },
    ];
    await fixture.db.insert(campaigns).values(campaignRows);
    await fixture.db.insert(campaignSends).values(campaignRows.map((campaign) => ({
      id: `send-${campaign.id}`, tenantId: campaign.tenantId, campaignId: campaign.id, source: 'broadcast' as const,
      email: `${campaign.tenantId}@example.test`, subject: campaign.subject, status: 'sending' as const, createdAt: DELIVERY_NOW,
    })));
    await fixture.db.insert(marketingOutbox).values(campaignRows.map((campaign) => ({
      id: `outbox-${campaign.id}`, tenantId: campaign.tenantId, campaignSendId: `send-${campaign.id}`,
      payload: { campaignSendId: `send-${campaign.id}`, consentDefinitionId: 'consent', to: `${campaign.tenantId}@example.test`, subject: 'News', html: '<p>News</p>', text: 'News', headers: {}, from: { address: 'sender@example.test', name: 'Example' }, replyTo: 'reply@example.test', configurationSet: 'marketing' },
      status: 'uncertain' as const, attempts: 1, nextAttemptAt: '2026-09-09T10:00:00.000Z', claimVersion: 1,
      sesMessageId: null, lastError: 'TimeoutError', uncertainAt: '2026-09-09T09:00:00.000Z', uncertainCause: 'timeout',
      transientFailures: 0, resolution: null, resolvedAt: null, resolvedBy: null, operatorRetries: 0,
      createdAt: '2026-09-09T09:00:00.000Z', updatedAt: '2026-09-09T09:00:00.000Z',
    })));
    const beforeForeign = {
      campaign: await fixture.db.select().from(campaigns).where(eq(campaigns.id, 'campaign-b')),
      send: await fixture.db.select().from(campaignSends).where(eq(campaignSends.id, 'send-campaign-b')),
      outbox: await fixture.db.select().from(marketingOutbox).where(eq(marketingOutbox.id, 'outbox-campaign-b')),
    };
    const outbox = fixture.deps.marketingOutbox;

    await expect(outbox.uncertainSummary('delivery-a', 'campaign-b', {
      quarantineBefore: '2026-09-09T08:30:00.000Z', subscriptionConfirmed: true,
    })).resolves.toMatchObject({
      campaignStatus: null, open: 0, closed: 0, byCause: {}, oldestUncertainAt: null,
      retryCandidates: 0, retryEligible: 0, oldestCandidateAt: null,
    });
    await expect(outbox.markNotSent('delivery-a', 'campaign-b', {
      actor: 'owner', now: '2026-09-09T10:00:00.000Z', expectedCount: 1,
    })).resolves.toEqual(err('none_eligible'));
    await expect(outbox.retryUncertain('delivery-a', 'campaign-b', {
      actor: 'owner', now: '2026-09-09T10:00:00.000Z', expectedCount: 1,
      quarantineBefore: '2026-09-09T09:30:00.000Z', subscriptionConfirmed: true,
    })).resolves.toEqual(err('campaign_state'));
    expect(await outbox.expireUncertain('delivery-a', {
      now: '2026-09-09T10:00:00.000Z', cutoff: '2026-09-09T10:00:00.000Z', limit: 100,
    })).toBe(1);

    await expect(fixture.db.select().from(campaigns).where(eq(campaigns.id, 'campaign-b'))).resolves.toEqual(beforeForeign.campaign);
    await expect(fixture.db.select().from(campaignSends).where(eq(campaignSends.id, 'send-campaign-b'))).resolves.toEqual(beforeForeign.send);
    await expect(fixture.db.select().from(marketingOutbox).where(eq(marketingOutbox.id, 'outbox-campaign-b'))).resolves.toEqual(beforeForeign.outbox);
  }, 60000);
});
