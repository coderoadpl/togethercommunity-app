import type { AppError, Member, ProductGrant, Result } from '#core/domain/index.js';

import type { AuthPort, MemberRepository, ProductGrantRepository, TenantAuditEventRepository } from './ports.js';

export interface MemberEmailReassignmentStore {
  lockMember(tenantId: string, memberId: string): Promise<Member | null>;
  findMemberByUserId(tenantId: string, userId: string): Promise<Member | null>;
  isStaff(tenantId: string, userId: string): Promise<boolean>;
  repointMember(tenantId: string, memberId: string, account: { userId: string; email: string }): Promise<Member | null>;
  hasOpenSubscription(tenantId: string, memberId: string, now: string): Promise<boolean>;
  listUnexpiredGrants(tenantId: string, memberId: string, now: string): Promise<ProductGrant[]>;
}

type MemberEmailReassignmentRepositories = {
  authPort: Pick<AuthPort, 'ensureUser'>;
  members: MemberRepository;
  grants: ProductGrantRepository;
  store: MemberEmailReassignmentStore;
  auditEvents: Pick<TenantAuditEventRepository, 'record'>;
};

export interface MemberEmailReassignmentTransaction {
  run<T>(
    tenantId: string,
    operation: (repos: MemberEmailReassignmentRepositories) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>>;
}
