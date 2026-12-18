import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { appError, DELETED_MEMBER_DISPLAY, err, memberTombstone } from '#core/domain/index.js';
import { sendMarketingMessages } from '#core/server/usecases/marketing-email.js';
import { dispatchMarketingOutbox } from '#core/server/usecases/marketing-dispatch.js';

import { createMarketingDirectoryEventRepository } from './marketing-contact-repositories.js';
import { createMemberErasureRepository } from './repositories.js';
import { createDeliveryFixture, deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { marketingOutbox, campaignSends, unsubscribeTokens, emailEvents, marketingContacts, members, user } from './schema.js';

let fixture: Awaited<ReturnType<typeof createDeliveryFixture>> | undefined;
afterEach(async () => { await fixture?.close(); });
const message = (to: string) => ({ to, memberId: null, campaignId: null, source: 'api' as const, consentDefinitionId: 'consent', subject: 'News', bodyHtml: '<p><a href="https://courses.example.org/course">Learn</a></p>', data: {} });

describe('durable marketing outbox', () => {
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
    const result = await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'third', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, { ...fixture.deps, ses: { send: async () => err(appError('integration_unavailable', 'Timeout after submission')) } });
    expect(result.ok && result.value.uncertain).toBe(1);
    await dispatchMarketingOutbox(deliveryWorkerCtx(), { workerId: 'fourth', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 10 }, fixture.deps);
    expect(fixture.sent).toHaveLength(0);
    expect((await fixture.db.select().from(marketingOutbox).where(eq(marketingOutbox.id, first.id)))[0]?.status).toBe('uncertain');
  }, 60000);
});
