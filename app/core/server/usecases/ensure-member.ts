import { appError, err, forbidden, normalizeEmail, ok, type AppError, type Member, type Result } from '#core/domain/index.js';

import type { AuthPort, Clock, IdGenerator, MemberRepository } from '../ports.js';
import { requireLiveMember } from './member-status.js';

interface MemberProvisioningDeps {
  authPort: Pick<AuthPort, 'ensureUser'>;
  members: MemberRepository;
  ids: IdGenerator;
  clock: Clock;
}

export interface EnsureMemberDeps extends MemberProvisioningDeps {
  authPort: AuthPort;
}

const duplicateMember = () => err(appError('member_email_exists', 'A member with this email already exists in this tenant'));

export const ensureMember = async (
  tenantId: string,
  email: string,
  deps: MemberProvisioningDeps,
  displayName?: string | null,
  options: { requireNew?: boolean; requireExisting?: boolean } = {},
): Promise<Result<Member, AppError>> => {
  const normalizedEmail = normalizeEmail(email);
  const existing = await deps.members.findByEmail(tenantId, normalizedEmail);
  if (existing) {
    if (!options.requireNew) return ok(existing);
    const live = requireLiveMember(existing, existing.id);
    return live.ok ? duplicateMember() : live;
  }
  if (options.requireExisting) return err(forbidden('This purchase cannot create a member'));

  const { userId } = await deps.authPort.ensureUser(normalizedEmail);
  const member: Member = {
    id: deps.ids.nextId(),
    tenantId,
    userId,
    email: normalizedEmail,
    displayName: displayName ?? null,
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: deps.clock.nowIso(),
    deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
    dmOptOutAt: null,
  };
  await deps.members.create(tenantId, member);
  const stored = await deps.members.findByEmail(tenantId, normalizedEmail);
  if (options.requireNew && stored?.id !== member.id) return duplicateMember();
  return ok(stored ?? member);
};
