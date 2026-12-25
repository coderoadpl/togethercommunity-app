import { err, ok, appError, normalizeEmail, type AppError, type Result } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeRequiredTenant } from '../authorize.js';
import type { MarketingContactDeps } from '../marketing-contact-ports.js';

export const syncMarketingMemberContacts = async (ctx: Ctx, input: { deadlineAt: string; maxJobs: number }, deps: MarketingContactDeps): Promise<Result<{ processed: number; pending: boolean }, AppError>> => {
  const tenant = authorizeRequiredTenant(ctx, 'scheduler:dispatch');
  if (!tenant.ok) return tenant;
  return reconcileMarketingMemberContacts(tenant.value, input, deps);
};

export const reconcileMarketingMemberContacts = async (tenantId: string, input: { deadlineAt: string; maxJobs: number }, deps: MarketingContactDeps): Promise<Result<{ processed: number; pending: boolean }, AppError>> => {
  let processed = 0;
  while (processed < input.maxJobs && deps.clock.nowIso() < input.deadlineAt) {
    const job = await deps.memberSync.next(tenantId, deps.clock.nowIso());
    if (job === null) return ok({ processed, pending: false });
    const result = await deps.transaction.run(tenantId, async (repos) => {
      const email = normalizeEmail(job.email);
      await repos.contacts.lockAddress(tenantId, email);
      const existing = await repos.contacts.findByEmail(tenantId, email);
      await repos.contacts.upsertByEmail(tenantId, { email, ...(existing === null ? { displayName: job.displayName, source: 'member' } : {}) });
      return await repos.memberSync.complete(tenantId, job.memberId, job.revision, deps.clock.nowIso()) ? ok(true) : err(appError('conflict', 'Member changed during directory synchronization'));
    });
    if (!result.ok) return result;
    processed += 1;
  }
  return ok({ processed, pending: await deps.memberSync.next(tenantId, deps.clock.nowIso()) !== null });
};
