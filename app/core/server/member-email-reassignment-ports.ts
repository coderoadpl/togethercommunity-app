import type { AppError, Member, ProductGrant, Result } from '#core/domain/index.js';

import type { AuthPort, EmailOutboxRepository, MemberRepository, ProductGrantRepository, TenantAuditEventRepository } from './ports.js';

export type TransferableGrant = ProductGrant & { transferredFromMemberId: string | null };

interface TransferredWindow {
  startsAt: string;
  expiresAt: string | null;
  occurredAt: string;
  originMemberId: string | null;
}

export interface MemberEmailReassignmentStore {
  lockMember(tenantId: string, memberId: string): Promise<Member | null>;
  findMemberByUserId(tenantId: string, userId: string): Promise<Member | null>;
  isStaff(tenantId: string, userId: string): Promise<boolean>;
  lockAccountEmail(userId: string): Promise<string | null>;
  repointMember(tenantId: string, memberId: string, account: { userId: string; email: string }): Promise<Member | null>;
  hasOpenSubscription(tenantId: string, memberId: string, now: string, productIds?: readonly string[]): Promise<boolean>;
  listUnexpiredGrants(tenantId: string, memberId: string, now: string): Promise<TransferableGrant[]>;
  lockGrantsForProducts(tenantId: string, memberId: string, productIds: readonly string[]): Promise<ProductGrant[]>;
  markTransferred(tenantId: string, grantId: string, originMemberId: string | null): Promise<boolean>;
  placeTransferredWindow(tenantId: string, grantId: string, placement: TransferredWindow): Promise<boolean>;
}

export type MemberEmailReassignmentRepositories = {
  authPort: Pick<AuthPort, 'ensureUser'>;
  members: MemberRepository;
  grants: ProductGrantRepository;
  store: MemberEmailReassignmentStore;
  auditEvents: Pick<TenantAuditEventRepository, 'record'>;
  emailOutbox: Pick<EmailOutboxRepository, 'enqueue'>;
};

export interface MemberEmailReassignmentTransaction {
  run<T>(
    tenantId: string,
    operation: (repos: MemberEmailReassignmentRepositories) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>>;
}
