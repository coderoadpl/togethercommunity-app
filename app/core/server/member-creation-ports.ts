import type { AppError, Result } from '#core/domain/index.js';

import type { AuthPort, MemberRepository, ProductGrantRepository, ProductRepository, TenantAuditEventRepository } from './ports.js';

type MemberCreationRepositories = {
  authPort: Pick<AuthPort, 'ensureUser'>;
  members: MemberRepository;
  products: ProductRepository;
  grants: ProductGrantRepository;
  auditEvents: Pick<TenantAuditEventRepository, 'record'>;
};

export interface MemberCreationTransaction {
  run<T>(tenantId: string, operation: (repos: MemberCreationRepositories) => Promise<Result<T, AppError>>): Promise<Result<T, AppError>>;
}
