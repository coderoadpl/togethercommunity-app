import type { GrantSource, ProductGrant } from '#core/domain/index.js';

import type { Clock, IdGenerator, ProductGrantRepository } from '../ports.js';

export interface GrantWindowDeps {
  grants: ProductGrantRepository;
  ids: IdGenerator;
  clock: Clock;
}

export interface GrantWindowResult {
  grantId: string;
  renewed: boolean;
}

const isActive = (grant: ProductGrant, now: string): boolean =>
  grant.startsAt <= now && (grant.expiresAt === null || grant.expiresAt >= now);

export const createOrRenewGrant = async (
  tenantId: string,
  input: { mode?: 'live' | 'test'; memberId: string; productId: string; expiresAt: string | null; source?: GrantSource },
  deps: GrantWindowDeps,
): Promise<GrantWindowResult> => {
  const now = deps.clock.nowIso();
  const existing = await deps.grants.findGrant(tenantId, input.memberId, input.productId, input.mode);

  if (existing) {
    const renewed = isActive(existing, now);
    const written = await deps.grants.setGrantWindow(tenantId, existing.id, {
      startsAt: renewed ? existing.startsAt : now,
      expiresAt: input.expiresAt,
      occurredAt: now,
      expected: existing,
    });
    return written === 'changed' ? createOrRenewGrant(tenantId, input, deps) : { grantId: existing.id, renewed };
  }

  const grant: ProductGrant = {
    mode: input.mode ?? 'live',
    id: deps.ids.nextId(),
    tenantId,
    memberId: input.memberId,
    productId: input.productId,
    source: input.source ?? 'manual',
    startsAt: now,
    expiresAt: input.expiresAt,
    legacyId: null,
    createdAt: now,
  };
  const created = await deps.grants.createGrant(tenantId, grant);
  const grantedMeanwhile = !created
    && await deps.grants.findGrant(tenantId, input.memberId, input.productId, input.mode) !== null;
  if (grantedMeanwhile) return createOrRenewGrant(tenantId, input, deps);
  return { grantId: grant.id, renewed: false };
};
