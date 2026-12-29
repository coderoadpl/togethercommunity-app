import { normalizeMemberTelemetry } from '#core/domain/telemetry.js';
import { appendTelemetry } from './telemetry-outbox.js';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';

import {
  EMAIL_SEND_SOURCE_KINDS,
  marketingSendSubjectKind,
  memberEventSchema,
  type MemberEvent,
  type MemberTimelineSourceEvent,
} from '#core/domain/index.js';
import type { MemberEventRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { ownedSendRedaction } from './email-send-ownership.js';
import { campaignSends, emailOutbox, marketingContacts, memberEvents, members, memberSignInProofs, user } from './schema.js';

const insertMemberEvent = async (db: Db, event: MemberEvent): Promise<boolean> => {
  const parsed = memberEventSchema.parse(event);
  const inserted = await db.insert(memberEvents).values(parsed).onConflictDoNothing({
    target: [memberEvents.tenantId, memberEvents.id],
  }).returning({ id: memberEvents.id });
  if (inserted.length > 0) {
    const [contact] = await db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(eq(marketingContacts.tenantId, parsed.tenantId), eq(marketingContacts.memberId, parsed.memberId)));
    const telemetry = normalizeMemberTelemetry(parsed, { contactId: contact?.id ?? null, ingestedAt: new Date().toISOString(), trackingPolicyVersion: '1' });
    if (telemetry !== null) await appendTelemetry(db, telemetry);
    return true;
  }

  const duplicates = await db.select({ id: memberEvents.id }).from(memberEvents).where(and(
    eq(memberEvents.tenantId, parsed.tenantId),
    eq(memberEvents.id, parsed.id),
    eq(memberEvents.memberId, parsed.memberId),
    eq(memberEvents.type, parsed.type),
    ...(parsed.type === 'grant' || parsed.type === 'revoke' ? [
      eq(memberEvents.occurredAt, parsed.occurredAt),
      sql`${memberEvents.payload} = ${JSON.stringify(parsed.payload)}::jsonb`,
    ] : []),
  ));
  if (duplicates.length === 0) throw new Error('Member event idempotency key collision');
  return false;
};

export const appendMemberEvent = async (db: Db, event: MemberEvent): Promise<void> => {
  await insertMemberEvent(db, event);
};

const activeSignInMember = (db: Db, tenantId: string, userId: string) => db
  .select({ id: members.id, bannedAt: members.bannedAt, emailVerified: user.emailVerified })
  .from(members)
  .innerJoin(user, eq(user.id, members.userId))
  .where(and(
    eq(members.tenantId, tenantId),
    eq(members.userId, userId),
    isNull(members.deletedAt),
    ne(members.userId, sql`'deleted:' || ${members.id}`),
  ));

const signInIdentity = {
  tenantId: members.tenantId,
  memberId: members.id,
  userId: user.id,
  accountIncarnation: sql<string>`${user}."sign_in_incarnation"`,
  membershipIncarnation: sql<string>`${members}."sign_in_incarnation"`,
};

const eligibleSignInBinding = (db: Db, tenantId: string, userId: string) => db
  .select(signInIdentity)
  .from(members)
  .innerJoin(user, eq(user.id, members.userId))
  .where(and(
    eq(members.tenantId, tenantId),
    eq(user.id, userId),
    eq(user.emailVerified, true),
    isNull(members.bannedAt),
    isNull(members.deletedAt),
    ne(members.userId, sql`'deleted:' || ${members.id}`),
  ));

type SignInIdentity = Awaited<ReturnType<typeof eligibleSignInBinding>>[number];
export type MemberSignInBinding = Readonly<SignInIdentity>;

export const captureMemberSignInBinding = async (db: Db, tenantId: string, userId: string): Promise<MemberSignInBinding | null> => {
  const [binding, other] = await eligibleSignInBinding(db, tenantId, userId).limit(2);
  return binding === undefined || other !== undefined ? null : Object.freeze(binding);
};

export interface MemberSignIn {
  userId: string;
  emailVerified: boolean;
  sessionId: string;
  occurredAt: string;
  proof?: Readonly<{ sessionId: string; binding: MemberSignInBinding }>;
}

export const recordMemberSignIn = async (db: Db, tenantId: string, input: MemberSignIn): Promise<void> => db.transaction(async (tx) => {
  const [member] = await activeSignInMember(tx, tenantId, input.userId).for('share');
  if (member === undefined) return;
  const eventId = `sign-in:${input.sessionId}`;
  const inserted = await insertMemberEvent(tx, {
    id: eventId, tenantId, memberId: member.id, type: 'sign-in', payload: {}, occurredAt: input.occurredAt,
  });
  const proof = input.proof;
  if (!inserted || !input.emailVerified || !member.emailVerified || member.bannedAt !== null || proof === undefined
    || proof.sessionId !== input.sessionId || proof.binding.tenantId !== tenantId || proof.binding.userId !== input.userId
    || proof.binding.memberId !== member.id) return;
  const [current, other] = await eligibleSignInBinding(tx, tenantId, input.userId).limit(2);
  if (current === undefined || other !== undefined || current.memberId !== member.id
    || current.accountIncarnation !== proof.binding.accountIncarnation
    || current.membershipIncarnation !== proof.binding.membershipIncarnation) return;
  await tx.insert(memberSignInProofs).values({ tenantId, eventId, memberId: member.id, userId: input.userId });
}, { isolationLevel: 'read committed' });

// The persisted revision distinguishes transitions even when their timestamps and windows match.
type GrantMemberEvent = Extract<MemberEvent, { type: 'grant' | 'revoke' }>;

export const appendGrantMemberEvent = async (
  db: Db,
  event: Omit<Extract<GrantMemberEvent, { type: 'grant' }>, 'id'>
    | Omit<Extract<GrantMemberEvent, { type: 'revoke' }>, 'id'>,
  revision: number,
): Promise<void> => appendMemberEvent(db, {
  ...event,
  id: `grant-transition:${JSON.stringify([event.tenantId, event.payload.grantId, revision])}`,
});

export const appendEmailSentMemberEvents = async (
  db: Db,
  input: {
    tenantId: string;
    ownerMemberId: string | null;
    sendId: string;
    mailKind: 'transactional' | 'marketing';
    subject: string;
    source: string;
    transport: 'tenant-ses' | 'smtp' | 'resend' | 'platform';
    occurredAt: string;
  },
): Promise<void> => {
  if (input.ownerMemberId === null) return;
  await appendMemberEvent(db, memberEventSchema.parse({
    id: `email-sent:${input.mailKind}:${input.sendId}:${input.ownerMemberId}`,
    tenantId: input.tenantId,
    memberId: input.ownerMemberId,
    type: 'email-sent',
    payload: {
      sendId: input.sendId,
      mailKind: input.mailKind,
      subject: input.subject,
      source: input.source,
      transport: input.transport,
    },
    occurredAt: input.occurredAt,
  }));
};

const timelineSend = (db: Db, send: typeof emailOutbox | typeof campaignSends) => ({
  id: send.id,
  ownerMemberId: send.ownerMemberId,
  ownerRecordedAt: send.ownerRecordedAt,
  redacted: ownedSendRedaction(db, send),
});

const memberTimeline = async (db: Db, tenantId: string, memberId: string): Promise<MemberTimelineSourceEvent[]> => {
  const sendId = sql<string>`${memberEvents.payload}->>'sendId'`;
  const mailKind = sql<string>`${memberEvents.payload}->>'mailKind'`;
  const rows = await db.select({
    event: memberEvents,
    transactional: timelineSend(db, emailOutbox),
    marketing: timelineSend(db, campaignSends),
  }).from(memberEvents)
    .leftJoin(emailOutbox, and(eq(emailOutbox.tenantId, tenantId), eq(memberEvents.type, 'email-sent'), eq(mailKind, 'transactional'), eq(emailOutbox.id, sendId)))
    .leftJoin(campaignSends, and(eq(campaignSends.tenantId, tenantId), eq(memberEvents.type, 'email-sent'), eq(mailKind, 'marketing'), eq(campaignSends.id, sendId)))
    .where(and(eq(memberEvents.tenantId, tenantId), eq(memberEvents.memberId, memberId)))
    .orderBy(desc(memberEvents.occurredAt), desc(memberEvents.sequence));
  return rows.flatMap(({ event: row, transactional, marketing }): MemberTimelineSourceEvent[] => {
    const parsed = memberEventSchema.safeParse(row);
    if (!parsed.success) return [];
    const event = parsed.data;
    if (event.type === 'subscription-cancellation-requested' || event.type === 'subscription-cancellation-result') return [];
    if (event.type !== 'email-sent') return [event];
    const send = event.payload.mailKind === 'transactional' ? transactional : marketing;
    if (send !== null && send.ownerRecordedAt !== null) {
      if (send.ownerMemberId !== memberId) return [];
      if (!send.redacted) return [event];
    }
    const subject = event.payload.mailKind === 'marketing' ? marketingSendSubjectKind(event.payload.source)
      : EMAIL_SEND_SOURCE_KINDS.find((kind) => kind === event.payload.source) ?? 'transactional';
    return [{ ...event, payload: { ...event.payload, subject, subjectRedacted: true } }];
  });
};

export const createMemberEventRepository = (db: Db): MemberEventRepository => ({
  append: async (tenantId, event) => db.transaction((tx) => appendMemberEvent(
    tx, memberEventSchema.parse({ ...event, tenantId }),
  )),
  listForTimeline: (tenantId, memberId) => memberTimeline(db, tenantId, memberId),
  listForMember: async (tenantId, memberId) => (
    await db.select().from(memberEvents).where(and(
      eq(memberEvents.tenantId, tenantId),
      eq(memberEvents.memberId, memberId),
    )).orderBy(desc(memberEvents.occurredAt), desc(memberEvents.sequence))
  ).flatMap((event) => {
    const parsed = memberEventSchema.safeParse(event);
    return parsed.success ? [parsed.data] : [];
  }),
});
