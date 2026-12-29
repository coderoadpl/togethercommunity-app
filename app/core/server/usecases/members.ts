import { neutralizeFormula, quoteCsv } from '#core/domain/csv.js';
import {
  DELETED_MEMBER_DISPLAY,
  err,
  memberTombstone,
  memberBanEventSchema,
  appError,
  notFound,
  ok,
  setMemberBannedInputSchema,
  validation,
  type AppError,
  type MemberExportFile,
  type MemberExportFormat,
  type MemberWithProductIds,
  type Member,
  type MemberErasureRequest,
  type MemberErasureRequestStatus,
  type MemberErasureRequestWithMember,
  type MemberSubscription,
  type Result,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  Clock,
  IdGenerator,
  MemberErasurePort,
  MemberErasureRequestRepository,
  MemberRepository,
  MemberSubscriptionRepository,
  PaymentProvider,
  StorageProvider,
  TenantSecretResolver,
} from '../ports.js';
import { deleteAvatarImage } from './image-assets.js';
import { deleteBuyerAttachments } from './buyer-attachments-storage.js';

export interface MembersDeps {
  members: MemberRepository;
  memberErasure: MemberErasurePort;
  clock: Clock;
  ids: IdGenerator;
}

export interface MemberRemovalDeps extends MembersDeps {
  subscriptions: MemberSubscriptionRepository;
  payment: PaymentProvider;
  secretResolver: TenantSecretResolver;
  storage: StorageProvider;
  logger: { error(message: string): void };
}

interface MemberSubscriptionCancellation {
  subscriptionId: string;
  providerSubscriptionId: string | null;
  outcome: 'canceled' | 'already_canceled' | 'skipped' | 'failed';
  message: string | null;
}

const serializeRecord = (value: Record<string, boolean> | Record<string, string>): string =>
  JSON.stringify(value);

const CSV_HEADER = [
  'id',
  'email',
  'displayName',
  'tags',
  'marketingConsents',
  'externalCustomerIds',
  'createdAt',
  'deletedAt',
  'productIds',
];

const toCsv = (members: MemberWithProductIds[]): string =>
  [
    CSV_HEADER.map(quoteCsv).join(','),
    ...members.map((member) =>
      [
        member.id,
        neutralizeFormula(member.email),
        neutralizeFormula(member.displayName ?? ''),
        neutralizeFormula(member.tags.join(';')),
        neutralizeFormula(serializeRecord(member.marketingConsents)),
        neutralizeFormula(serializeRecord(member.externalCustomerIds)),
        member.createdAt,
        member.deletedAt ?? '',
        member.productIds.join(';'),
      ]
        .map(quoteCsv)
        .join(','),
    ),
  ].join('\n');

export const listMembers = async (
  ctx: Ctx,
  deps: MembersDeps,
): Promise<Result<MemberWithProductIds[], AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.members.listWithProductIds(tenant.value, deps.clock.nowIso()));
};

export const exportMembers = async (
  ctx: Ctx,
  input: { format: MemberExportFormat },
  deps: MembersDeps,
): Promise<Result<MemberExportFile, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:export');
  if (!tenant.ok) return tenant;

  const members = await deps.members.listWithProductIds(tenant.value, deps.clock.nowIso());
  const filename = `members-${ctx.identity.tenantSlug ?? tenant.value}.${input.format}`;

  return ok(
    input.format === 'csv'
      ? { filename, mimeType: 'text/csv; charset=utf-8', content: toCsv(members) }
      : { filename, mimeType: 'application/json; charset=utf-8', content: JSON.stringify(members) },
  );
};

const cancelAtProvider = async (
  tenantId: string,
  memberId: string,
  subscription: Pick<MemberSubscription, 'id' | 'provider' | 'providerSubscriptionId' | 'mode'>,
  deps: Pick<MemberRemovalDeps, 'payment' | 'logger'>,
): Promise<MemberSubscriptionCancellation> => {
  const { id: subscriptionId, providerSubscriptionId } = subscription;
  if (subscription.provider !== 'stripe' || providerSubscriptionId === null) {
    return { subscriptionId, providerSubscriptionId, outcome: 'skipped', message: null };
  }
  const cancellation = await deps.payment.cancelSubscription({
    tenantId,
    providerSubscriptionId,
    mode: subscription.mode,
    idempotencyKey: `member-removal-${subscriptionId}`,
  });
  if (!cancellation.ok) {
    deps.logger.error(
      `[member-removal] provider cancel failed tenant=${tenantId} member=${memberId} subscription=${subscriptionId} providerSubscriptionId=${providerSubscriptionId} error=${cancellation.error.message}`,
    );
    return { subscriptionId, providerSubscriptionId, outcome: 'failed', message: cancellation.error.message };
  }
  return {
    subscriptionId,
    providerSubscriptionId,
    outcome: cancellation.value.alreadySettled ? 'already_canceled' : 'canceled',
    message: null,
  };
};

export const removeMember = async (
  ctx: Ctx,
  input: { memberId: string },
  deps: MemberRemovalDeps,
): Promise<Result<{
  memberId: string;
  subscriptionCancellations: MemberSubscriptionCancellation[];
  deletedTeamInvitations: number;
  erasureRequestId: string | null;
}, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:remove');
  if (!tenant.ok) return tenant;

  const subscriptions = await deps.subscriptions.listForMember(tenant.value, input.memberId);
  const subscriptionCancellations: MemberSubscriptionCancellation[] = [];
  for (const subscription of subscriptions) {
    subscriptionCancellations.push(await cancelAtProvider(tenant.value, input.memberId, subscription, deps));
  }

  const tombstone = memberTombstone(input.memberId);
  const result = await deps.memberErasure.pseudonymize(tenant.value, {
    memberId: input.memberId,
    deletedAt: deps.clock.nowIso(),
    tombstoneEmail: tombstone.email,
    severedUserId: tombstone.userId,
    postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  });
  if (result === null) return err(notFound(`No member "${input.memberId}" in this tenant`));

  const listed = new Set(subscriptions.map((subscription) => subscription.id));
  for (const subscription of result.closedSubscriptions.filter(({ id }) => !listed.has(id))) {
    subscriptionCancellations.push(await cancelAtProvider(tenant.value, input.memberId, subscription, deps));
  }

  await deleteBuyerAttachments(tenant.value, result.buyerAttachmentKeys ?? [], deps);

  if (result.avatarUrl !== null) {
    const avatarRemoved = await deleteAvatarImage(tenant.value, result.avatarUrl, deps);
    if (!avatarRemoved.ok) {
      deps.logger.error(
        `[member-removal] avatar object delete failed tenant=${tenant.value} member=${input.memberId} avatar=${result.avatarUrl} error=${avatarRemoved.error.message}`,
      );
    }
  }

  return ok({
    memberId: input.memberId,
    subscriptionCancellations,
    deletedTeamInvitations: result.deletedTeamInvitations,
    erasureRequestId: result.erasureRequestId,
  });
};

export const listErasureRequests = async (
  ctx: Ctx,
  input: { status?: MemberErasureRequestStatus },
  deps: { erasureRequests: MemberErasureRequestRepository },
): Promise<Result<MemberErasureRequestWithMember[], AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:erasure:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.erasureRequests.list(tenant.value, input));
};

export const rejectErasureRequest = async (
  ctx: Ctx,
  input: { requestId: string; note: string },
  deps: {
    erasureRequests: MemberErasureRequestRepository;
    ids: IdGenerator;
    clock: Clock;
  },
): Promise<Result<MemberErasureRequest, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:remove');
  if (!tenant.ok) return tenant;
  const resolvedAt = deps.clock.nowIso();
  const resolved = await deps.erasureRequests.resolve(
    tenant.value,
    {
      id: input.requestId,
      status: 'rejected',
      resolvedAt,
      resolvedByUserId: ctx.identity.userId,
      resolutionNote: input.note,
    },
    {
      id: deps.ids.nextId(),
      tenantId: tenant.value,
      requestId: input.requestId,
      type: 'rejected',
      actorUserId: ctx.identity.userId,
      meta: { note: input.note },
      occurredAt: resolvedAt,
      createdAt: resolvedAt,
    },
  );
  return resolved === null
    ? err(appError('conflict', 'The erasure request is no longer open'))
    : ok(resolved);
};

export const setMemberBanned = async (
  ctx: Ctx,
  input: unknown,
  deps: MembersDeps,
): Promise<Result<Member, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:ban');
  if (!tenant.ok) return tenant;
  const parsed = setMemberBannedInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid member ban payload', parsed.error.flatten()));
  const member = await deps.members.findById(tenant.value, parsed.data.memberId);
  if (member === null || member.deletedAt !== null) {
    return err(notFound(`No member "${parsed.data.memberId}" in this tenant`));
  }
  if ((member.bannedAt !== null) === parsed.data.banned) return ok(member);
  const now = deps.clock.nowIso();
  const reason = parsed.data.banned ? parsed.data.reason?.trim() || null : null;
  const event = memberBanEventSchema.parse({
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    memberId: member.id,
    type: parsed.data.banned ? 'banned' : 'unbanned',
    payload: parsed.data.banned
      ? { reason, actorUserId: ctx.identity.userId }
      : { actorUserId: ctx.identity.userId },
    occurredAt: now,
  });
  const updated = await deps.members.setBanned(tenant.value, {
    memberId: member.id,
    bannedAt: parsed.data.banned ? now : null,
    reason,
    actorUserId: ctx.identity.userId,
  }, event);
  return updated === null
    ? err(notFound(`No member "${parsed.data.memberId}" in this tenant`))
    : ok(updated);
};
