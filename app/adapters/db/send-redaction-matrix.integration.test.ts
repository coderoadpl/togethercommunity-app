import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { capabilitiesForApiKey, DELETED_MEMBER_DISPLAY, memberTombstone, REDACTED_EMAIL_RECIPIENT, REDACTED_MARKETING_SEND_SUBJECT, type EmailEvent, type Result, type AppError, type TenantApiKey } from '#core/domain/index.js';
import { addMarketingListContacts, campaignTick, createCampaign, createMarketingList, exportEmailSends, getEmailSend, getM2mTransactionalMessage, listEmailSends, listMemberEmailSends, scheduleCampaign, sendMarketingMessages } from '#core/server/index.js';

import { createConsentEvidenceRetentionRepository } from './consent-evidence-retention.js';
import { createEmailEventRepository } from './email-events.js';
import { contactForConsentingMember, contactForMember, resolveAddressOwner } from './email-send-ownership.js';
import { createEmailSendRepository } from './email-sends.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createMemberEventRepository } from './member-events.js';
import { createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingConsents, marketingContacts, memberEvents, members, user } from './schema.js';
import { backfillSendOwnership } from './send-ownership-backfill.js';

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
let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
const sendGroups = new Map<string, Send[]>();

const addMember = async (id: string, email: string, createdAt = DELIVERY_NOW) => {
  await fixture.db.insert(user).values({ id, email: `${id}@auth.example.test`, name: 'Member' });
  await fixture.db.insert(members).values({ id, userId: id, tenantId, email, createdAt });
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
    source: 'api', consentDefinitionId: 'consent', subject, bodyHtml: '<p>Message</p>', data: {} }], withWorkspaceEmailTransport(fixture.deps)));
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
  fixture = await createContactCampaignFixture();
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

const snapshotSend = async (contactId: string, memberId: string, subject: string) => {
  const list = directoryValue(await createMarketingList(ctx, { key: 'proof-recipients', name: 'Proof recipients' }, fixture.directory)).list;
  directoryValue(await addMarketingListContacts(ctx, { listId: list.id, contactIds: [contactId] }, fixture.directory));
  const draft = directoryValue(await createCampaign(ctx, { name: 'Recipient proof', subject, bodyHtml: '<p>Message</p>', consentDefinitionId: 'consent',
    audience: { version: 2, includeLists: [list.id], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: false } }, fixture.deps));
  const campaign = directoryValue(await scheduleCampaign(ctx, { campaignId: draft.id, sendAt: DELIVERY_NOW }, fixture.deps));
  directoryValue(await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'proof-worker', tickSeconds: 50 }, withWorkspaceEmailTransport({
    ...fixture.deps, marketingOutbox: { ...fixture.deps.marketingOutbox, claim: async () => null },
  })));
  const [row] = await fixture.deps.sends.listByCampaign(tenantId, campaign.id);
  expect(row).toMatchObject({ memberId, contactId, audienceSnapshotId: campaign.audienceSnapshotId });
  if (row === undefined) throw new Error('Missing snapshot send');
  return row.id;
};

type RecipientProofCase = {
  fixture: string;
  proof: 'consent' | 'member' | 'snapshot' | 'address';
  timing?: 'legacy' | 'after-erasure' | 'new-owner';
  addressChanged?: boolean;
  relink?: boolean;
  liveMemberAtAddress?: boolean;
  expect: { read: boolean; afterBackfill: boolean; afterErasureMarker: boolean | null; afterRetention: boolean | null };
};

const recipientProofCases: RecipientProofCase[] = [
  { fixture: 't5-reimport', proof: 'consent', addressChanged: true, relink: true,
    expect: { read: true, afterBackfill: true, afterErasureMarker: true, afterRetention: true } },
  { fixture: 't5c-member', proof: 'member', addressChanged: true, relink: true,
    expect: { read: false, afterBackfill: false, afterErasureMarker: false, afterRetention: false } },
  { fixture: 't5c-snapshot', proof: 'snapshot', addressChanged: true, relink: true,
    expect: { read: false, afterBackfill: false, afterErasureMarker: false, afterRetention: false } },
  { fixture: 't1-legacy-address', proof: 'address', timing: 'legacy', addressChanged: true, relink: true,
    expect: { read: true, afterBackfill: true, afterErasureMarker: false, afterRetention: null } },
  { fixture: 't3-before-erasure', proof: 'address',
    expect: { read: true, afterBackfill: true, afterErasureMarker: true, afterRetention: null } },
  { fixture: 't4-after-erasure', proof: 'address', timing: 'after-erasure',
    expect: { read: true, afterBackfill: true, afterErasureMarker: null, afterRetention: null } },
  { fixture: 't5c-address-member', proof: 'address', timing: 'legacy', liveMemberAtAddress: true,
    expect: { read: false, afterBackfill: false, afterErasureMarker: false, afterRetention: null } },
  { fixture: 't7-rejoined-owner', proof: 'address', timing: 'new-owner',
    expect: { read: false, afterBackfill: false, afterErasureMarker: null, afterRetention: null } },
  { fixture: 't8-reassigned-owner', proof: 'address', timing: 'new-owner', relink: true,
    expect: { read: false, afterBackfill: false, afterErasureMarker: null, afterRetention: null } },
];

it.each(recipientProofCases)('uses send-time recipient proof in $fixture', async ({
  fixture: key, proof, timing, addressChanged, relink, liveMemberAtAddress, expect: expected,
}) => {
  const { db, deps, directory } = fixture;
  const email = `${key}@example.test`;
  const former = `${key}-former`;
  const current = `${key}-${timing === 'new-owner' && !relink ? 'rejoined' : 'new-holder'}`;
  const subject = `Private subject ${key}`;
  const afterErasure = '2026-09-11T10:00:00.000Z';
  const contact = relink && timing !== 'new-owner' ? (await directory.contacts.upsertByEmail(tenantId, { email })).contact : null;
  if (contact !== null) expect(contact.memberId).toBeNull();
  await addMember(former, email);
  if (proof !== 'address') await fixture.consent(email, former);
  const consent = await db.query.marketingConsents.findFirst({ where: and(eq(marketingConsents.tenantId, tenantId), eq(marketingConsents.memberId, former)) });
  const moveFormerHolder = () => db.update(members).set({ email: `${key}-moved@example.test` }).where(eq(members.id, former));
  if (addressChanged && proof !== 'consent') await moveFormerHolder();
  if (proof === 'member' || proof === 'snapshot' || liveMemberAtAddress) await addMember(current, email);
  if (proof === 'snapshot' && contact !== null) {
    expect((await directory.contacts.upsertByEmail(tenantId, { email })).contact).toMatchObject({ id: contact.id, memberId: current });
  }
  const isNew = timing === 'new-owner' || timing === 'after-erasure';
  const previousId = `${key}-previous`;
  if (timing === 'new-owner') {
    await db.insert(campaignSends).values({ id: previousId, tenantId, email, subject: 'Earlier private subject', source: 'api', status: 'sent', createdAt: DELIVERY_NOW });
  }
  if (isNew) await erase(former);
  if (timing === 'new-owner') await addMember(current, email, afterErasure);
  const newContactId = timing === 'new-owner' && relink ? (await directory.contacts.upsertByEmail(tenantId, { email })).contact.id : null;
  const owner = timing === 'new-owner' ? current : null;
  const memberId = owner ?? (proof === 'member' || proof === 'snapshot' || liveMemberAtAddress ? current : null);
  const ownership = { ownerMemberId: owner, ownerContactId: newContactId, ownerRecordedAt: timing === 'legacy' ? null : isNew ? afterErasure : DELIVERY_NOW };
  let id = key;
  if (proof === 'snapshot' && contact !== null) {
    id = await snapshotSend(contact.id, current, subject);
    await db.update(campaignSends).set({ ...ownership, consentRowId: consent?.id ?? null, status: 'sent', sentAt: DELIVERY_NOW }).where(eq(campaignSends.id, id));
    await db.update(marketingContacts).set({ memberId: null }).where(eq(marketingContacts.id, contact.id));
  } else if (isNew) {
    expect(await deps.sends.claimRecipient(tenantId, { id, tenantId, email, subject, source: 'api', status: 'sent', createdAt: afterErasure,
      memberId, contactId: newContactId, consentRowId: null, campaignId: null, unsubscribeTokenId: null, skipReason: null,
      sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, sentAt: afterErasure,
    }, [], deps.hmac)).toBe(true);
  } else {
    await db.insert(campaignSends).values({ id, tenantId, email, subject, source: 'api', status: 'sent', createdAt: DELIVERY_NOW,
      memberId, contactId: contact?.id ?? null, consentRowId: consent?.id ?? null, ...ownership });
  }
  const reimport = async () => {
    const imported = await directory.contacts.upsertByEmail(tenantId, { email });
    expect(imported.contact).toMatchObject({ id: contact?.id, memberId: current });
  };
  if (proof === 'consent' || proof === 'member') {
    if (proof === 'consent') {
      await moveFormerHolder();
      await addMember(current, email);
    }
    await reimport();
  }
  if (!isNew) await erase(former);
  if (proof === 'address' && contact !== null) {
    await addMember(current, email, afterErasure);
    await reimport();
    await db.insert(erasedMemberImports).values({ tenantId, memberId: `${key}-imported-erasure`, emailHmac: deps.hmac.compute(tenantId, email), erasedAt });
  }
  const neutralLabel = proof === 'snapshot' ? REDACTED_MARKETING_SEND_SUBJECT : 'api-campaign';
  const read = async (masked: boolean, stage: string) => {
    expect.soft(await deps.sends.findForApi(tenantId, id, deps.hmac), stage).toMatchObject({
      subject: masked ? neutralLabel : subject, email: masked ? REDACTED_EMAIL_RECIPIENT : email,
    });
    expect.soft(await sends().findById(tenantId, 'marketing', id), stage).toMatchObject({ subject: masked ? neutralLabel : subject });
    expect.soft((await deps.sends.listPage(tenantId, { email, limit: 30 }, deps.hmac)).sends.some((send) => send.id === id), stage).toBe(!masked);
  };
  const marker = async (masked: boolean, stage: string) => {
    expect.soft(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, id) }), stage).toMatchObject({
      redactedAt: masked ? expect.any(String) : null, subject: masked ? REDACTED_MARKETING_SEND_SUBJECT : subject,
    });
  };
  const reset = (fields = ownership) => db.update(campaignSends).set({ ...fields, redactedAt: null, subject }).where(eq(campaignSends.id, id));
  if (expected.afterErasureMarker !== null) await marker(expected.afterErasureMarker, 'erasure marker');
  if (isNew) await marker(timing === 'after-erasure', 'claim marker');
  if (timing === 'new-owner') {
    expect(await deps.sends.findForApi(tenantId, previousId, deps.hmac)).toMatchObject({ subject: 'api-campaign', email: REDACTED_EMAIL_RECIPIENT });
  }
  await reset();
  await read(expected.read, 'read without marker');
  if (!isNew || timing === 'after-erasure') await reset({ ...ownership, ownerRecordedAt: null });
  await backfillSendOwnership(db, tenantId, deps.hmac, { apply: true, at: afterErasure, batchSize: 50 });
  await marker(expected.afterBackfill, 'backfill marker');
  await read(expected.read, 'read after backfill');
  if (expected.afterRetention !== null) {
    if (consent === undefined) throw new Error('Missing consent fixture');
    await reset();
    await db.update(marketingConsents).set({ retentionStartedAt: erasedAt }).where(eq(marketingConsents.id, consent.id));
    expect(await createConsentEvidenceRetentionRepository(db).purgeExpired(tenantId, afterErasure, { batchSize: 20, deadlineMs: Date.now() + 10000, now: new Date().toISOString() })).toBeGreaterThan(0);
    expect(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, id) })).toMatchObject({ consentRowId: null });
    await marker(expected.afterRetention, 'retention marker');
    await read(expected.afterRetention, 'read after retention');
  }
});

it.each(['claim', 'backfill', 'address'] as const)('uses erasure proof for a contact-only owner (%s)', async (path) => {
  const { db, deps, directory } = fixture;
  const id = `contact-owner-${path}`;
  const email = `${id}@example.test`;
  const former = `${id}-former`;
  const current = `${id}-current`;
  const subject = 'Private contact campaign';
  const { contact } = await directory.contacts.upsertByEmail(tenantId, { email });
  await addMember(former, email);
  if (path !== 'address') await fixture.consent(email, former);
  const consent = await db.query.marketingConsents.findFirst({ where: eq(marketingConsents.memberId, former) });
  const send = { id, tenantId, email, subject, source: 'broadcast', status: 'sent', createdAt: DELIVERY_NOW,
    memberId: null, contactId: contact.id, consentRowId: consent?.id ?? null,
  } as const;
  const backfill = () => backfillSendOwnership(db, tenantId, deps.hmac, { apply: true, at: erasedAt, batchSize: 50 });
  if (path === 'backfill') {
    await db.insert(campaignSends).values(send);
    await backfill();
  } else {
    expect(await deps.sends.claimRecipient(tenantId, { ...send, campaignId: null, unsubscribeTokenId: null, skipReason: null,
      sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, sentAt: DELIVERY_NOW,
    }, [], deps.hmac)).toBe(true);
  }
  const persisted = () => db.query.campaignSends.findFirst({ where: eq(campaignSends.id, id) });
  const owner = { ownerMemberId: null, ownerContactId: contact.id, ownerRecordedAt: expect.any(String) };
  expect(await persisted()).toMatchObject({ ...owner, subject, redactedAt: null });
  await db.update(members).set({ email: `${id}-moved@example.test` }).where(eq(members.id, former));
  await addMember(current, email);
  expect((await directory.contacts.upsertByEmail(tenantId, { email })).contact).toMatchObject({ id: contact.id, memberId: current });
  await erase(former);
  expect(await db.query.marketingContacts.findFirst({ where: eq(marketingContacts.id, contact.id) })).toMatchObject({ email, memberId: current });
  const expectMarker = async (stage: string) => expect.soft(await persisted(), stage).toMatchObject({
    ...owner, redactedAt: expect.any(String), subject: REDACTED_MARKETING_SEND_SUBJECT,
  });
  const resetMarker = () => db.update(campaignSends).set({ subject, redactedAt: null }).where(eq(campaignSends.id, id));
  if (path === 'address') {
    await db.insert(erasedMemberImports).values({ tenantId, memberId: `${id}-imported`, emailHmac: deps.hmac.compute(tenantId, email), erasedAt });
  } else {
    await expectMarker('member erasure');
    await resetMarker();
  }
  const expectMasked = async (stage: string) => {
    expect.soft(await deps.sends.findForApi(tenantId, id, deps.hmac), stage).toMatchObject({
      subjectRedacted: true, email: REDACTED_EMAIL_RECIPIENT,
    });
    expect.soft(await sends().findById(tenantId, 'marketing', id), stage).toMatchObject({ subjectRedacted: true });
    expect.soft((await sends().listPage(tenantId, { contactId: contact.id, limit: 10 })).sends, stage).toMatchObject([
      { id, subjectRedacted: true, recipient: REDACTED_EMAIL_RECIPIENT },
    ]);
  };
  await expectMasked('read without marker');
  await backfill();
  await expectMarker('backfill');
  if (path !== 'address') {
    if (consent === undefined) throw new Error('Missing consent fixture');
    await resetMarker();
    await db.update(marketingConsents).set({ retentionStartedAt: '2000-01-01T00:00:00.000Z' }).where(eq(marketingConsents.id, consent.id));
    expect(await createConsentEvidenceRetentionRepository(db).purgeExpired(tenantId, erasedAt, { batchSize: 20, deadlineMs: Date.now() + 10000, now: new Date().toISOString() })).toBeGreaterThan(0);
    expect(await persisted()).toMatchObject({ consentRowId: null });
    await expectMarker('consent retention');
    await expectMasked('read after retention');
  }
});

const contactProofCases = [
  { fixture: 'staff-set-source', source: 'erasure', erased: false, legacyOnly: false },
  { fixture: 'source-changed-after-erasure', source: 'staff', erased: true, legacyOnly: false },
  { fixture: 'legacy-tombstone-without-event', source: 'staff', erased: false, legacyOnly: true },
];

it.each(contactProofCases)('uses durable contact proof in $fixture', async ({ fixture: key, source, erased, legacyOnly }) => {
  const { db, deps, directory } = fixture;
  const recipient = `${key}@example.test`;
  const contactId = `contact-${key}`;
  const holder = `${key}-holder`;
  const contactEmail = legacyOnly ? memberTombstone(key).email : `${key}-contact@example.test`;
  const subject = 'Contact private subject';
  await addMember(key, contactEmail);
  await addContact(key, contactEmail);
  const legacyId = `${key}-legacy`;
  const recordedId = `${key}-recorded`;
  const send = { tenantId, email: recipient, subject, source: 'api', status: 'sent', createdAt: DELIVERY_NOW } as const;
  await db.insert(campaignSends).values([
    { ...send, id: recordedId, ownerContactId: contactId, ownerRecordedAt: DELIVERY_NOW },
    { ...send, id: legacyId, contactId },
  ]);
  if (erased) {
    await erase(key);
    await db.update(campaignSends).set({ redactedAt: null, subject }).where(eq(campaignSends.id, recordedId));
    await db.update(campaignSends).set({ redactedAt: null, subject }).where(eq(campaignSends.id, legacyId));
    await addMember(holder, contactEmail);
    await db.update(marketingContacts).set({ email: contactEmail, memberId: holder }).where(eq(marketingContacts.id, contactId));
  }
  expect(await directory.contacts.update(tenantId, contactId, { source })).toMatchObject({ source });
  const memberId = erased ? holder : key;
  const expectedContact = erased || legacyOnly ? null : contactId;
  expect.soft(await resolveAddressOwner(db, tenantId, contactEmail)).toEqual({ memberId, contactId: expectedContact });
  expect.soft(await contactForMember(db, tenantId, memberId)).toBe(expectedContact);
  expect.soft(await contactForConsentingMember(db, tenantId, contactEmail, memberId)).toBe(expectedContact);
  const checkRead = async (id: string, masked: boolean) => {
    expect.soft(await deps.sends.findForApi(tenantId, id, deps.hmac)).toMatchObject({
      subject: masked ? 'api-campaign' : subject, email: masked ? REDACTED_EMAIL_RECIPIENT : recipient,
    });
    expect.soft(await sends().findById(tenantId, 'marketing', id)).toMatchObject({ subject: masked ? 'api-campaign' : subject });
  };
  await checkRead(recordedId, erased);
  await checkRead(legacyId, erased || legacyOnly);
  await backfillSendOwnership(db, tenantId, deps.hmac, { apply: true, at: erasedAt, batchSize: 50 });
  expect.soft(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, legacyId) })).toMatchObject({
    ownerContactId: contactId, redactedAt: erased || legacyOnly ? expect.any(String) : null,
  });
  await checkRead(legacyId, erased || legacyOnly);
});
