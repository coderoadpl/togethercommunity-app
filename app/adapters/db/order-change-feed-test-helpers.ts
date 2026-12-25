import { eq, sql } from 'drizzle-orm';

import type { Db } from './client.js';
import { orderChanges } from './order-change-schema.js';
import { waitForTestCondition } from './test-condition.js';

// The feed hides changes newer than the oldest open transaction on the whole server, so another test database's open transaction can hold a just-committed change back.
export const waitForSettledOrderChanges = (signal: AbortSignal, db: Db, tenantId: string): Promise<void> =>
  waitForTestCondition(signal, async () => {
    const [row] = await db
      .select({ settled: sql<boolean>`coalesce(bool_and(${orderChanges.xactId} < pg_snapshot_xmin(pg_current_snapshot())), true)` })
      .from(orderChanges)
      .where(eq(orderChanges.tenantId, tenantId));
    return row?.settled === true;
  });
