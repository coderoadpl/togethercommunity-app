import type { ErasureBackfillChunk, ErasureBackfillSummary } from '#core/domain/index.js';
import { type ErasureBackfillDeps, runErasureBackfillChunk } from '#core/server/index.js';
import { operatorCtx } from '#core/server/testing/operator-tenant-fakes.js';

import { createBackfillCursorCodec } from '../crypto/backfill-cursor-codec.js';
import { createErasedAddressBackfillRepository } from './backfill-erased-addresses.js';
import type { Db } from './client.js';
import { createPlatformAuditRepository } from './platform-audit.js';

export const backfillDeps = (db: Db, hmac: ErasureBackfillDeps['hmac'], now: string): ErasureBackfillDeps => ({
  repository: createErasedAddressBackfillRepository(db), cursorCodec: createBackfillCursorCodec(Buffer.alloc(32, 4).toString('base64')),
  hmac, clock: { nowIso: () => now }, ids: { nextId: () => crypto.randomUUID() },
  platformAudit: createPlatformAuditRepository(db), environment: 'test',
});

export const backfillChunk = async (deps: ErasureBackfillDeps, apply: boolean, tenantId?: string, cursor?: string): Promise<ErasureBackfillChunk> => {
  const result = await runErasureBackfillChunk(operatorCtx, {
    apply, ...(tenantId === undefined ? {} : { tenantId }), ...(cursor === undefined ? {} : { cursor }),
  }, deps);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

export const backfillAllChunks = async (deps: ErasureBackfillDeps, apply: boolean, tenantId?: string): Promise<ErasureBackfillSummary> => {
  const total: ErasureBackfillSummary = { mode: apply ? 'apply' : 'dry-run', tenants: 0, unverifiedTenantIds: [], addressKeys: 0,
    suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, receiptsDeferred: 0, written: 0 };
  let cursor: string | null = null;
  for (let index = 0; index < 200; index += 1) {
    const data = await backfillChunk(deps, apply, tenantId, cursor ?? undefined);
    for (const key of ['tenants', 'addressKeys', 'suppressionsToScrub', 'receiptsToScrub', 'eventsToScrub', 'receiptsDeferred', 'written'] as const) total[key] += data[key];
    total.unverifiedTenantIds.push(...data.unverifiedTenantIds);
    cursor = data.cursor;
    if (cursor === null) return total;
  }
  throw new Error('Backfill did not finish');
};
