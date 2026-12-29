import { sql } from 'drizzle-orm';

import { SMOKE_TENANT_ID } from '#core/domain/index.js';

import type { Db } from './client.js';

// Serverless instances can overlap, so every write to the smoke tenant's keys and fixtures queues behind one lock.
export const lockSmokeFixture = async (db: Db, tenantId: string): Promise<void> => {
  if (tenantId === SMOKE_TENANT_ID) await db.execute(sql`select pg_advisory_xact_lock(4820914)`);
};

export const withSmokeFixtureLock = <T>(db: Db, tenantId: string, work: (db: Db) => Promise<T>): Promise<T> =>
  tenantId === SMOKE_TENANT_ID
    ? db.transaction(async (tx) => {
      await lockSmokeFixture(tx, tenantId);
      return work(tx);
    }, { isolationLevel: 'read committed' })
    : work(db);
