import { sql } from 'drizzle-orm';

import { boundedAdvisoryLock, lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';

const fenceName = (tenantId: string): string => `storage-source-switch:${tenantId}`;

export const closeStorageFence = (tx: Db, tenantId: string, waitMs: number | undefined): Promise<boolean> =>
  boundedAdvisoryLock(tx, fenceName(tenantId), { lockWaitMs: lockWaitMs(waitMs), lockWaitAfterMs: null });

export const passStorageFence = async (tx: Db, tenantId: string): Promise<boolean> => {
  const result: unknown = await tx.execute(
    sql`select pg_try_advisory_xact_lock_shared(hashtextextended(${fenceName(tenantId)}, 0)) as passed`,
  );
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing storage fence result');
  const [row]: unknown[] = result.rows;
  if (typeof row !== 'object' || row === null || !('passed' in row) || typeof row.passed !== 'boolean') throw new Error('Invalid storage fence result');
  return row.passed;
};
