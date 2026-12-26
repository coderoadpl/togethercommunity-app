import { isEarlierMoment, type GrantSource, type ProductGrant } from '#core/domain/index.js';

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
  !isEarlierMoment(now, grant.startsAt) && (grant.expiresAt === null || !isEarlierMoment(grant.expiresAt, now));

const lastsAtLeastUntil = (grant: ProductGrant, expiresAt: string | null): boolean =>
  grant.expiresAt === null || (expiresAt !== null && !isEarlierMoment(grant.expiresAt, expiresAt));

interface GrantWindowInput {
  mode?: 'live' | 'test';
  memberId: string;
  productId: string;
  expiresAt: string | null;
  neverShortens?: boolean;
  source?: GrantSource;
}

const writeGrantWindow = async (
  tenantId: string,
  input: GrantWindowInput,
  deps: GrantWindowDeps,
  lostFirstGrant: boolean,
): Promise<GrantWindowResult> => {
  const now = deps.clock.nowIso();
  const existing = await deps.grants.findGrant(tenantId, input.memberId, input.productId, input.mode);

  if (existing) {
    const renewed = isActive(existing, now);
    const lastsLongEnough = lastsAtLeastUntil(existing, input.expiresAt);
    if (lostFirstGrant && lastsLongEnough) return { grantId: existing.id, renewed };
    const written = await deps.grants.setGrantWindow(tenantId, existing.id, {
      startsAt: renewed ? existing.startsAt : now,
      expiresAt: input.neverShortens === true && lastsLongEnough ? existing.expiresAt : input.expiresAt,
      occurredAt: now,
      expected: existing,
    });
    return written === 'changed' ? writeGrantWindow(tenantId, input, deps, lostFirstGrant) : { grantId: existing.id, renewed };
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
  if (await deps.grants.createGrant(tenantId, grant)) return { grantId: grant.id, renewed: false };
  const grantedMeanwhile = await deps.grants.findGrant(tenantId, input.memberId, input.productId, input.mode);
  return grantedMeanwhile === null
    ? { grantId: grant.id, renewed: false }
    : writeGrantWindow(tenantId, input, deps, true);
};

export const createOrRenewGrant = (
  tenantId: string,
  input: GrantWindowInput,
  deps: GrantWindowDeps,
): Promise<GrantWindowResult> => writeGrantWindow(tenantId, input, deps, false);
