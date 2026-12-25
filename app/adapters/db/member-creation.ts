import type { AppError, Result } from '#core/domain/index.js';
import type { AuthPort, MemberCreationTransaction } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createTenantAuditEventRepository } from './impersonation.js';
import { createMemberRepository, createProductGrantRepository, createProductRepository } from './repositories.js';

type TransactionDb = Parameters<Parameters<Db['transaction']>[0]>[0];

export const createMemberCreationTransaction = (
  db: Db,
  bindAuth: (tx: TransactionDb) => Pick<AuthPort, 'ensureUser'>,
): MemberCreationTransaction => ({
  run: async (tenantId, operation) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        await lockEmailEventErasure(tx, tenantId);
        const result = await operation({
          authPort: bindAuth(tx),
          members: createMemberRepository(tx),
          products: createProductRepository(tx),
          grants: createProductGrantRepository(tx),
          auditEvents: createTenantAuditEventRepository(tx),
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null) return rejected;
      throw cause;
    }
  },
});
