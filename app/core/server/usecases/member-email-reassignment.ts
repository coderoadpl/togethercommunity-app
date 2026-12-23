import {
  appError,
  err,
  maskEmailAddress,
  memberEmailReassignmentInputSchema,
  memberMovedNotice,
  memberReceivedNotice,
  normalizeEmail,
  ok,
  prerenderedTransactionalPayload,
  resolveEmailLanguage,
  validation,
  type AppError,
  type Member,
  type MemberAccessTransferred,
  type MemberEmailChanged,
  type MemberEmailReassignmentMode,
  type MemberEmailReassignmentRefusal,
  type ProductGrant,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type {
  MemberEmailReassignmentRepositories,
  MemberEmailReassignmentStore,
  MemberEmailReassignmentTransaction,
  TransferableGrant,
} from '../member-email-reassignment-ports.js';
import type {
  AuthPort,
  Clock,
  EmailOutboxEnqueueInput,
  EmailOutboxRepository,
  IdGenerator,
  ProductGrantRepository,
  TenantRepository,
} from '../ports.js';
import { ensureMember } from './ensure-member.js';
import { requireLiveMember } from './member-status.js';

export interface MemberEmailReassignmentDeps {
  memberEmailReassignment: MemberEmailReassignmentTransaction;
  tenants: Pick<TenantRepository, 'findById' | 'findSettings'>;
  emailOutbox: Pick<EmailOutboxRepository, 'enqueue'>;
  dispatchEmail: () => void;
  clock: Clock;
  ids: IdGenerator;
  logger?: { warn(message: string): void };
}

interface Notice {
  mode: MemberEmailReassignmentMode;
  movedFrom: { memberId: string; email: string; language: string | null };
  movedTo: { memberId: string; email: string; language: string | null };
}

const refuse = (reason: MemberEmailReassignmentRefusal, message: string): Result<never, AppError> =>
  err(appError('conflict', message, { reason }));

const memberEmailTaken = (): Result<never, AppError> =>
  err(appError('member_email_exists', 'A member with this email already exists in this tenant'));

const refuseProtectedAccount = async (
  tenantId: string,
  userId: string,
  ctx: Ctx,
  store: MemberEmailReassignmentStore,
): Promise<Result<never, AppError> | null> => {
  if (userId === ctx.identity.userId) return refuse('self', 'Staff cannot move their own membership');
  if (await store.isStaff(tenantId, userId)) return refuse('staff', 'Staff accounts change their address themselves');
  return null;
};

const requireAccountAddress = async (
  userId: string,
  email: string,
  store: MemberEmailReassignmentStore,
): Promise<Result<void, AppError>> => {
  const address = await store.lockAccountEmail(userId);
  if (address === null || normalizeEmail(address) !== email) {
    return err(appError('conflict', 'The receiving account changed its address during the request'));
  }
  return ok(undefined);
};

const ensureAccountOf = async (
  email: string,
  { authPort, store }: { authPort: Pick<AuthPort, 'ensureUser'>; store: MemberEmailReassignmentStore },
): Promise<Result<string, AppError>> => {
  const { userId } = await authPort.ensureUser(email);
  const held = await requireAccountAddress(userId, email, store);
  return held.ok ? ok(userId) : held;
};

const lockLiveMember = async (
  tenantId: string,
  memberId: string,
  store: MemberEmailReassignmentStore,
): Promise<Result<Member, AppError>> => {
  const member = await store.lockMember(tenantId, memberId);
  if (member !== null && member.deletedAt !== null) return refuse('erased', 'Member account was erased');
  return requireLiveMember(member, memberId);
};

const parseInput = (
  tenantId: string,
  input: unknown,
): Result<{ tenantId: string; memberId: string; email: string; reason: string | null }, AppError> => {
  const parsed = memberEmailReassignmentInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid member email payload', parsed.error.flatten()));
  return ok({
    tenantId,
    memberId: parsed.data.memberId,
    email: parsed.data.email,
    reason: parsed.data.reason ?? null,
  });
};

type NoticeTarget = 'old-address' | 'new-address';

interface PendingNotice {
  target: NoticeTarget;
  recipient: Notice['movedFrom'];
  payload: () => EmailOutboxEnqueueInput['payload'];
}

const settledValue = <T>(settled: PromiseSettledResult<T>): T | null => (settled.status === 'fulfilled' ? settled.value : null);

const failureName = (cause: unknown): string => (cause instanceof Error ? cause.name : 'unknown');

const queueNotice = async (
  tenantId: string,
  { target, recipient, payload }: PendingNotice,
  now: string,
  deps: MemberEmailReassignmentDeps,
): Promise<boolean> => {
  try {
    const queued = await deps.emailOutbox.enqueue({
      id: deps.ids.nextId(),
      tenantId,
      owner: { memberId: recipient.memberId, contactId: null },
      to: recipient.email,
      payload: payload(),
      tenantTransportRequired: false,
      now,
    });
    if (!queued.ok) deps.logger?.warn(`[member-email-reassignment] tenant=${tenantId} notice=${target} refused=${queued.error.code}`);
    return queued.ok;
  } catch (cause) {
    deps.logger?.warn(`[member-email-reassignment] tenant=${tenantId} notice=${target} failed=${failureName(cause)}`);
    return false;
  }
};

const sendNotices = async (tenantId: string, notice: Notice, deps: MemberEmailReassignmentDeps): Promise<void> => {
  const [tenant, settings] = await Promise.allSettled([deps.tenants.findById(tenantId), deps.tenants.findSettings(tenantId)]);
  const lookupFailure = [tenant, settings].find((settled) => settled.status === 'rejected');
  if (lookupFailure?.status === 'rejected') {
    deps.logger?.warn(`[member-email-reassignment] tenant=${tenantId} notice=both lookup-failed=${failureName(lookupFailure.reason)}`);
  }
  const tenantName = settledValue(tenant)?.name ?? '';
  const defaultLanguage = settledValue(settings)?.defaultLanguage;
  const now = deps.clock.nowIso();
  const notices: PendingNotice[] = [
    {
      target: 'old-address',
      recipient: notice.movedFrom,
      payload: () => prerenderedTransactionalPayload(memberMovedNotice(resolveEmailLanguage(notice.movedFrom.language, defaultLanguage), {
        mode: notice.mode,
        tenantName,
        maskedEmail: maskEmailAddress(notice.movedTo.email),
      })),
    },
    {
      target: 'new-address',
      recipient: notice.movedTo,
      payload: () => prerenderedTransactionalPayload(memberReceivedNotice(resolveEmailLanguage(notice.movedTo.language, defaultLanguage), {
        mode: notice.mode,
        tenantName,
      })),
    },
  ];
  let queuedAny = false;
  for (const pending of notices) {
    queuedAny = (await queueNotice(tenantId, pending, now, deps)) || queuedAny;
  }
  if (queuedAny) deps.dispatchEmail();
};

export const changeMemberEmail = async (
  ctx: Ctx,
  input: unknown,
  deps: MemberEmailReassignmentDeps,
): Promise<Result<MemberEmailChanged, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:email:reassign');
  if (!tenant.ok) return tenant;
  const parsed = parseInput(tenant.value, input);
  if (!parsed.ok) return parsed;
  const { tenantId, memberId, email, reason } = parsed.value;

  const outcome = await deps.memberEmailReassignment.run(tenantId, async ({ authPort, members, store, auditEvents }) => {
    const member = await lockLiveMember(tenantId, memberId, store);
    if (!member.ok) return member;
    if (member.value.email === email) return refuse('unchanged', 'The member already uses this address');
    const currentHolder = await refuseProtectedAccount(tenantId, member.value.userId, ctx, store);
    if (currentHolder !== null) return currentHolder;
    if (await members.findByEmail(tenantId, email)) return memberEmailTaken();

    const account = await ensureAccountOf(email, { authPort, store });
    if (!account.ok) return account;
    const newHolder = await refuseProtectedAccount(tenantId, account.value, ctx, store);
    if (newHolder !== null) return newHolder;
    if (await store.findMemberByUserId(tenantId, account.value)) return memberEmailTaken();

    const repointed = await store.repointMember(tenantId, memberId, { userId: account.value, email });
    if (repointed === null) return memberEmailTaken();

    await auditEvents.record(tenantId, {
      id: deps.ids.nextId(),
      tenantId,
      kind: 'member.email_changed',
      actorUserId: ctx.identity.userId,
      actorEmail: ctx.identity.email,
      subjectMemberId: memberId,
      reason,
      at: deps.clock.nowIso(),
    });
    const notice: Notice = {
      mode: 'change',
      movedFrom: { memberId, email: member.value.email, language: member.value.language ?? null },
      movedTo: { memberId, email, language: member.value.language ?? null },
    };
    return ok({ changed: { memberId }, notice });
  });
  if (!outcome.ok) return outcome;
  await sendNotices(tenantId, outcome.value.notice, deps);
  return ok(outcome.value.changed);
};

const isUnexpired = (grant: Pick<ProductGrant, 'expiresAt'>, now: string): boolean =>
  grant.expiresAt === null || Date.parse(grant.expiresAt) > Date.parse(now);

const receivingGrantChanged = (): Result<never, AppError> =>
  err(appError('conflict', 'The receiving grant changed during the transfer'));

const placeMovedGrant = async (
  tenantId: string,
  grant: TransferableGrant,
  targetMemberId: string,
  previous: ProductGrant | null,
  { grants, store, now, nextId }: { grants: ProductGrantRepository; store: MemberEmailReassignmentStore; now: string; nextId: () => string },
): Promise<Result<void, AppError>> => {
  const firstHolder = grant.transferredFromMemberId ?? grant.memberId;
  const originMemberId = firstHolder === targetMemberId ? null : firstHolder;
  if (previous !== null && previous.mode === grant.mode) {
    const placement = { startsAt: grant.startsAt, expiresAt: grant.expiresAt, occurredAt: now, originMemberId };
    return await store.placeTransferredWindow(tenantId, previous.id, placement) ? ok(undefined) : receivingGrantChanged();
  }
  if (previous !== null && grant.mode === 'test') {
    return refuse('recipient_live_record', 'The receiving member has a live access record for a product moved in test mode');
  }
  const id = nextId();
  const created = await grants.createGrant(tenantId, {
    id,
    tenantId,
    memberId: targetMemberId,
    productId: grant.productId,
    mode: grant.mode,
    source: 'manual',
    startsAt: grant.startsAt,
    expiresAt: grant.expiresAt,
    legacyId: null,
    createdAt: now,
  });
  if (!created || !await store.markTransferred(tenantId, id, originMemberId)) return receivingGrantChanged();
  return ok(undefined);
};

const moveGrants = async (
  tenantId: string,
  moving: readonly TransferableGrant[],
  targetMemberId: string,
  deps: { grants: ProductGrantRepository; store: MemberEmailReassignmentStore; now: string; nextId: () => string },
): Promise<Result<void, AppError>> => {
  const productIds = [...new Set(moving.map((grant) => grant.productId))];
  if (await deps.store.hasOpenSubscription(tenantId, targetMemberId, deps.now, productIds)) {
    return refuse('recipient_subscription', 'The receiving member has a subscription for a moved product');
  }
  const receiving = await deps.store.lockGrantsForProducts(tenantId, targetMemberId, productIds);
  if (receiving.some((grant) => isUnexpired(grant, deps.now))) {
    return refuse('recipient_access', 'The receiving member already holds access to a moved product');
  }
  for (const grant of moving) {
    const previous = receiving.find((candidate) => candidate.productId === grant.productId) ?? null;
    const placed = await placeMovedGrant(tenantId, grant, targetMemberId, previous, deps);
    if (!placed.ok) return placed;
    const revoked = await deps.grants.revokeGrant(tenantId, grant.id, deps.now);
    if (revoked === null) return err(appError('conflict', 'The moved grant changed during the transfer'));
  }
  return ok(undefined);
};

const lockReceivingMember = async (
  tenantId: string,
  email: string,
  ctx: Ctx,
  { authPort, members, store }: MemberEmailReassignmentRepositories,
  deps: Pick<MemberEmailReassignmentDeps, 'ids' | 'clock'>,
): Promise<Result<{ member: Member; created: boolean }, AppError>> => {
  const listed = await members.findByEmail(tenantId, email);
  const userId = listed?.userId ?? (await authPort.ensureUser(email)).userId;
  const holder = await refuseProtectedAccount(tenantId, userId, ctx, store);
  if (holder !== null) return holder;
  const existing = listed ?? await store.findMemberByUserId(tenantId, userId);
  const member = existing === null
    ? await ensureMember(tenantId, email, { authPort, members, ids: deps.ids, clock: deps.clock })
    : ok(existing);
  if (!member.ok) return member;
  const locked = await lockLiveMember(tenantId, member.value.id, store);
  if (!locked.ok) return locked;
  if (listed === null) {
    const held = await requireAccountAddress(locked.value.userId, email, store);
    if (!held.ok) return held;
  }
  return ok({ member: locked.value, created: existing === null });
};

export const transferMemberAccess = async (
  ctx: Ctx,
  input: unknown,
  deps: MemberEmailReassignmentDeps,
): Promise<Result<MemberAccessTransferred, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:email:reassign');
  if (!tenant.ok) return tenant;
  const parsed = parseInput(tenant.value, input);
  if (!parsed.ok) return parsed;
  const { tenantId, memberId, email, reason } = parsed.value;

  const outcome = await deps.memberEmailReassignment.run(tenantId, async (repos) => {
    const { grants, store, auditEvents } = repos;
    const source = await lockLiveMember(tenantId, memberId, store);
    if (!source.ok) return source;
    if (source.value.email === email) return refuse('unchanged', 'The member already uses this address');
    const sourceHolder = await refuseProtectedAccount(tenantId, source.value.userId, ctx, store);
    if (sourceHolder !== null) return sourceHolder;

    const now = deps.clock.nowIso();
    if (await store.hasOpenSubscription(tenantId, memberId, now)) {
      return refuse('subscription', 'Access backed by a subscription cannot be moved');
    }
    const moving = await store.listUnexpiredGrants(tenantId, memberId, now);
    if (moving.length === 0) return refuse('nothing_to_transfer', 'The member has no current access to move');

    const receiving = await lockReceivingMember(tenantId, email, ctx, repos, deps);
    if (!receiving.ok) return receiving;
    const target = receiving.value.member;
    if (target.id === memberId) return refuse('unchanged', 'The member already uses this address');

    const moved = await moveGrants(tenantId, moving, target.id, { grants, store, now, nextId: () => deps.ids.nextId() });
    if (!moved.ok) return moved;

    await auditEvents.record(tenantId, {
      id: deps.ids.nextId(),
      tenantId,
      kind: 'member.access_transferred',
      actorUserId: ctx.identity.userId,
      actorEmail: ctx.identity.email,
      subjectMemberId: memberId,
      relatedMemberId: target.id,
      reason,
      at: now,
    });
    const notice: Notice = {
      mode: 'transfer',
      movedFrom: { memberId, email: source.value.email, language: source.value.language ?? null },
      movedTo: { memberId: target.id, email: target.email, language: target.language ?? null },
    };
    return ok({
      transferred: {
        fromMemberId: memberId,
        toMemberId: target.id,
        createdMember: receiving.value.created,
        movedGrants: moving.length,
      },
      notice,
    });
  });
  if (!outcome.ok) return outcome;
  await sendNotices(tenantId, outcome.value.notice, deps);
  return ok(outcome.value.transferred);
};
