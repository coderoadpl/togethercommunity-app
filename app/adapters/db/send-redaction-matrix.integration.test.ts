import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { capabilitiesForApiKey, DELETED_MEMBER_DISPLAY, memberTombstone, REDACTED_EMAIL_RECIPIENT, type EmailEvent, type Result, type AppError, type TenantApiKey } from '#core/domain/index.js';
import { exportEmailSends, getEmailSend, getM2mTransactionalMessage, listEmailSends, listMemberEmailSends, sendMarketingMessages } from '#core/server/index.js';

import { createEmailEventRepository } from './email-events.js';
import { createEmailSendRepository } from './email-sends.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { createDeliveryFixture, deliveryCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createMemberEventRepository } from './member-events.js';
import { createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { campaignSends, emailEvents, emailOutbox, marketingContacts, memberEvents, members, user } from './schema.js';

const tenantId = 'delivery-a';
const erasedAt = '2026-09-10T10:00:00.000Z';
const sourceKind = 'm2m-transactional';
const privateError = 'Private diagnostic';
const privateLink = 'https://example.test/private?token=personal';
const sharedEmail = 'shared@example.test';
const ctx = deliveryCtx(tenantId);
const apiKey: TenantApiKey = { id: 'key', tenantId, name: 'orders-app', keyHash: 'hash', scopes: ['transactional'], createdAt: DELIVERY_NOW, expiresAt: null, revokedAt: null };
const apiCtx = { ...ctx, capabilities: capabilitiesForApiKey(apiKey) };

type Kind = 'marketing' | 'transactional';
type State = 'masked' | 'unmasked' | 'absent';
type Send = { id: string; kind: Kind; email: string; subject: string; memberId: string; contactId: string; marker: boolean };
let fixture: Awaited<ReturnType<typeof createDeliveryFixture>>;
const sendGroups = new Map<string, Send[]>();

const addMember = async (id: string, email: string) => {
  await fixture.db.insert(user).values({ id, email: `${id}@auth.example.test`, name: 'Member' });
  await fixture.db.insert(members).values({ id, userId: id, tenantId, email, createdAt: DELIVERY_NOW });
};
const addContact = async (memberId: string, email: string) => {
  await fixture.db.insert(marketingContacts).values({ id: `contact-${memberId}`, memberId, tenantId, email,
    emailHmac: fixture.deps.hmac.compute(tenantId, email), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
};
const erase = async (memberId: string) => {
  const tombstone = memberTombstone(memberId);
  expect(await createMemberErasureRepository(fixture.db, fixture.deps.hmac).pseudonymize(tenantId, {
    memberId, deletedAt: erasedAt, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  })).not.toBeNull();
};

const addConsentSend = async (group: string, changesAddress: boolean) => {
  const email = `${group.toLowerCase()}@example.test`;
  const memberId = `holder-${group.toLowerCase()}`;
  const subject = `Private subject ${group}`;
  await addMember(memberId, email);
  await fixture.consent(email, memberId);
  const [result] = directoryValue(await sendMarketingMessages(ctx, [{ to: email, memberId: null, campaignId: null,
    source: 'api', consentDefinitionId: 'consent', subject, bodyHtml: '<p>Message</p>', data: {} }], fixture.deps));
  if (result?.status !== 'queued') throw new Error(`Expected a queued send for ${group}`);
  expect(await fixture.db.query.campaignSends.findFirst({ where: eq(campaignSends.id, result.sendId) })).toMatchObject({
    ownerRecordedAt: expect.any(String), ownerMemberId: null, ownerContactId: null, consentRowId: expect.any(String),
  });
  if (changesAddress) {
    await fixture.db.update(members).set({ email: 'changed@example.test' }).where(and(eq(members.tenantId, tenantId), eq(members.id, memberId)));
  }
  await erase(memberId);
  const currentHolder = `current-${group.toLowerCase()}`;
  await addMember(currentHolder, email);
  await addContact(currentHolder, email);
  sendGroups.set(group, [{ id: result.sendId, kind: 'marketing', email, subject, memberId: currentHolder, contactId: `contact-${currentHolder}`, marker: true }]);
};

const addPair = async (group: string, email: string, memberId: string, owner: string | null, legacy = false) => {
  const marker = group === 'F3' || group === 'F5';
  const contactId = `contact-${memberId}`;
  const subject = `Private subject ${group}`;
  const ownership = { ownerMemberId: owner, ownerContactId: owner === null ? null : `contact-${owner}`, ownerRecordedAt: legacy ? null : DELIVERY_NOW };
  const transactionalId = `${group}-transactional`;
  const marketingId = group === 'F5' ? '00-legacy-marketing' : `${group}-marketing`;
  await fixture.db.insert(emailOutbox).values({ id: transactionalId, tenantId, to: email, kind: sourceKind, status: 'sent', sentAt: DELIVERY_NOW,
    payload: { kind: sourceKind, subject, text: 'Order details' }, sourceApp: apiKey.name, nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, lastError: privateError, ...ownership });
  await fixture.db.insert(campaignSends).values({ id: marketingId, tenantId, email, source: 'api', status: 'sent', sentAt: DELIVERY_NOW,
    subject, createdAt: DELIVERY_NOW, idempotencySource: `private-${group}`, ...ownership });
  sendGroups.set(group, [
    { id: transactionalId, kind: 'transactional', email, subject, memberId, contactId, marker },
    { id: marketingId, kind: 'marketing', email, subject, memberId, contactId, marker },
  ]);
};

beforeAll(async () => {
  fixture = await createDeliveryFixture();
  await addConsentSend('F1', false);
  await addConsentSend('F2', true);
  const erasedEmail = 'owned@example.test';
  await addMember('erased-owner', erasedEmail);
  await addContact('erased-owner', erasedEmail);
  await addPair('F3', erasedEmail, 'erased-owner', 'erased-owner');
  await erase('erased-owner');
  await addMember('former-owner', sharedEmail);
  await addPair('F5', sharedEmail, 'live-owner', null, true);
  await erase('former-owner');
  await addMember('live-owner', sharedEmail);
  await addContact('live-owner', sharedEmail);
  await addPair('F4', sharedEmail, 'live-owner', 'live-owner');
  const controlEmail = 'control@example.test';
  await addPair('F6', controlEmail, 'control-holder', null);
  await addMember('control-holder', controlEmail);
  await addContact('control-holder', controlEmail);

  for (const [group, sends] of sendGroups) {
    for (const send of sends) {
      await fixture.db.insert(emailEvents).values({ id: `click-${send.id}`, tenantId, mailKind: send.kind, refId: send.id, type: 'clicked',
        meta: { linkUrl: privateLink, recipient: send.email }, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
      if (group === 'F3' || group === 'F4' || group === 'F5') {
        await fixture.db.insert(memberEvents).values({ id: `member-event-${send.id}`, tenantId, memberId: send.memberId,
          type: 'email-sent', occurredAt: DELIVERY_NOW, payload: { sendId: send.id, mailKind: send.kind, source: send.kind === 'marketing' ? 'api' : sourceKind,
            subject: send.subject, transport: send.kind === 'marketing' ? 'tenant-ses' : 'platform' } });
      }
    }
  }
}, 60000);
afterAll(async () => { await fixture?.close(); });

const sends = () => createEmailSendRepository(fixture.db, fixture.deps.hmac);
const detailDeps = () => ({ sends: sends(), events: createEmailEventRepository(fixture.db) });
const label = (send: Send) => send.kind === 'marketing' ? 'api-campaign' : sourceKind;
const found = <T>(result: Result<T, AppError>) => !result.ok && result.error.code === 'not_found' ? null : directoryValue(result);
const stateOf = (row: { subject: string; subjectRedacted?: boolean | undefined } | null | undefined, send: Send): State => {
  if (row == null) return 'absent';
  const masked = row.subjectRedacted === true;
  expect(row.subject).toBe(masked ? label(send) : send.subject);
  return masked ? 'masked' : 'unmasked';
};
const checkEvents = (events: EmailEvent[], send: Send, state: State) => {
  const click = events.find(({ id }) => id === `click-${send.id}`);
  expect(click?.meta).toEqual(state === 'masked' ? { linkUrl: '[erased]' } : { linkUrl: privateLink, recipient: send.email });
};
const studio = (row: { subject: string; subjectRedacted?: boolean | undefined; failureMessage: string | null; recipient: string } | null | undefined, send: Send, blankRecipient = false) => {
  const state = stateOf(row, send);
  if (state === 'masked') {
    expect(row?.failureMessage).toBeNull();
    if (blankRecipient) expect(row?.recipient).toBe(REDACTED_EMAIL_RECIPIENT);
  }
  return state;
};
const machineMarketing = (row: Awaited<ReturnType<typeof fixture.deps.sends.findForApi>> | undefined, send: Send) => {
  const state = stateOf(row, send);
  if (state === 'masked') {
    expect(row).toMatchObject({ email: REDACTED_EMAIL_RECIPIENT, memberId: null, contactId: null, audienceSnapshotId: null,
      consentRowId: null, unsubscribeTokenId: null, idempotencySource: null });
  } else if (state === 'unmasked') {
    expect(row?.email).toBe(send.email);
  }
  return state;
};

const readers: { name: string; kind?: Kind; read: (send: Send) => Promise<State> }[] = [
  { name: 'Studio list', read: async (send) => studio(directoryValue(await listEmailSends(ctx, {}, { sends: sends() })).sends.find(({ id }) => id === send.id), send) },
  { name: 'Studio detail', read: async (send) => {
    const detail = found(await getEmailSend(ctx, send, detailDeps()));
    const state = studio(detail?.send, send);
    if (detail !== null) checkEvents(detail.events, send, state);
    return state;
  } },
  { name: 'Studio CSV', read: async (send) => {
    const csv = directoryValue(await exportEmailSends(ctx, { format: 'csv', recipient: send.email }, { sends: sends() }));
    const prefix = `"${send.kind}","${send.kind === 'marketing' ? 'marketing-campaign' : sourceKind}","${send.email}",`;
    const rows = csv.content.split('\n');
    if (rows.some((row) => row.startsWith(`${prefix}"${send.subject}",`))) return 'unmasked';
    return rows.some((row) => row.startsWith(`${prefix}"${label(send)}",`)) ? 'masked' : 'absent';
  } },
  { name: 'Studio by address', read: async (send) => studio((await sends().listByEmailAcrossKinds(tenantId, send.email)).find(({ id }) => id === send.id), send) },
  { name: 'contact card', read: async (send) => studio(directoryValue(await listEmailSends(ctx, { contactId: send.contactId }, { sends: sends() })).sends.find(({ id }) => id === send.id), send, true) },
  { name: 'contact detail', read: async (send) => studio(found(await getEmailSend(ctx, { ...send, context: { contactId: send.contactId } }, detailDeps()))?.send, send) },
  { name: 'member history', read: async (send) => studio(directoryValue(await listMemberEmailSends(ctx, send, { members: createMemberRepository(fixture.db), sends: sends() })).sends.find(({ id }) => id === send.id), send, true) },
  { name: 'member timeline', read: async (send) => {
    const events = await createMemberEventRepository(fixture.db).listForTimeline?.(tenantId, send.memberId);
    const match = events?.find(({ id }) => id === `member-event-${send.id}`);
    return stateOf(match?.type === 'email-sent' ? match.payload : null, send);
  } },
  { name: 'machine transactional detail', kind: 'transactional', read: async (send) => {
    const detail = found(await getM2mTransactionalMessage(apiCtx, apiKey, send, detailDeps()));
    const state = studio(detail?.send, send);
    if (detail !== null) {
      expect(detail.send.recipient).toBe(state === 'masked' ? REDACTED_EMAIL_RECIPIENT : send.email);
      checkEvents(detail.events, send, state);
    }
    return state;
  } },
  { name: 'machine marketing detail', kind: 'marketing', read: async (send) => machineMarketing(await fixture.deps.sends.findForApi(tenantId, send.id, fixture.deps.hmac), send) },
  { name: 'machine marketing list', kind: 'marketing', read: async (send) => machineMarketing((await fixture.deps.sends.listPage(tenantId, { limit: 50 }, fixture.deps.hmac)).sends.find(({ id }) => id === send.id), send) },
  { name: 'machine marketing by address', kind: 'marketing', read: async (send) => machineMarketing((await fixture.deps.sends.listPage(tenantId, { email: send.email, limit: 1 }, fixture.deps.hmac)).sends.find(({ id }) => id === send.id), send) },
];

const matrix = [
  ['F1', 'masked', 'masked', 'masked', 'masked', 'absent', 'absent', 'absent', 'absent', 'absent', 'masked', 'masked', 'absent'],
  ['F2', 'masked', 'masked', 'masked', 'masked', 'absent', 'absent', 'absent', 'absent', 'absent', 'masked', 'masked', 'absent'],
  ['F3', 'masked', 'masked', 'masked', 'masked', 'masked', 'absent', 'masked', 'masked', 'masked', 'masked', 'masked', 'absent'],
  ['F4', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'unmasked'],
  ['F5', 'masked', 'masked', 'masked', 'masked', 'masked', 'absent', 'masked', 'masked', 'masked', 'masked', 'masked', 'absent'],
  ['F6', 'unmasked', 'unmasked', 'unmasked', 'unmasked', 'absent', 'absent', 'absent', 'absent', 'unmasked', 'unmasked', 'unmasked', 'unmasked'],
] as const;

const checkMatrix = () => {
  for (const [group, ...expected] of matrix) {
    describe(group, () => {
      for (const [index, reader] of readers.entries()) {
        it(reader.name, async () => {
          const fixtures = sendGroups.get(group) ?? [];
          const applicable = fixtures.filter((send) => reader.kind === undefined || send.kind === reader.kind);
          const samples = reader.kind === 'transactional' && applicable.length === 0 ? fixtures : applicable;
          expect(samples.length).toBeGreaterThan(0);
          for (const send of samples) expect(await reader.read(send), send.kind).toBe(expected[index]);
        });
      }
    });
  }
};

describe('after erasure with markers', () => {
  it('writes markers without assigning owner IDs', async () => {
    for (const [group, sends] of sendGroups) {
      for (const send of sends) {
        const table = send.kind === 'marketing' ? campaignSends : emailOutbox;
        const [row] = await fixture.db.select({ redactedAt: table.redactedAt, ownerMemberId: table.ownerMemberId, ownerContactId: table.ownerContactId })
          .from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, send.id)));
        const attributed = group === 'F3' || group === 'F4';
        expect(row, group).toMatchObject({ redactedAt: send.marker ? expect.any(String) : null,
          ownerMemberId: attributed ? send.memberId : null, ownerContactId: attributed ? send.contactId : null });
      }
    }
  });
  checkMatrix();
});

describe('after clearing all markers', () => {
  beforeAll(async () => {
    await fixture.db.update(campaignSends).set({ redactedAt: null }).where(eq(campaignSends.tenantId, tenantId));
    await fixture.db.update(emailOutbox).set({ redactedAt: null }).where(eq(emailOutbox.tenantId, tenantId));
  });
  checkMatrix();
});
