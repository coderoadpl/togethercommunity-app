import {
  err,
  memberCreateInputSchema,
  ok,
  validation,
  type AppError,
  type MemberCreateInput,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { MemberCreationTransaction } from '../member-creation-ports.js';
import type { Clock, IdGenerator } from '../ports.js';
import { ensureMember } from './ensure-member.js';
import { grantProductToMember } from './grants.js';

interface CreateMemberDeps {
  memberCreation: MemberCreationTransaction;
  clock: Clock;
  ids: IdGenerator;
}

export const createMember = async (
  ctx: Ctx,
  input: MemberCreateInput,
  { memberCreation, clock, ids }: CreateMemberDeps,
): Promise<Result<{ memberId: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:create');
  if (!tenant.ok) return tenant;

  const parsed = memberCreateInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid member creation payload', parsed.error.flatten()));
  const { email, displayName, productIds = [] } = parsed.data;
  if (productIds.length > 0) {
    const permission = authorizeTenant(ctx, 'member:grant:write');
    if (!permission.ok) return permission;
  }

  return memberCreation.run(tenant.value, async (repos) => {
    const deps = { ...repos, clock, ids };
    const created = await ensureMember(tenant.value, email, deps, displayName, { requireNew: true });
    if (!created.ok) return created;
    const memberId = created.value.id;

    for (const productId of productIds) {
      const grant = await grantProductToMember(ctx, { memberId, productId }, deps);
      if (!grant.ok) return grant;
    }

    await repos.auditEvents.record(tenant.value, {
      id: ids.nextId(),
      tenantId: tenant.value,
      kind: 'member.created',
      actorUserId: ctx.identity.userId,
      actorEmail: ctx.identity.email,
      subjectMemberId: memberId,
      reason: null,
      at: clock.nowIso(),
    });
    return ok({ memberId });
  });
};
