import { sql } from 'drizzle-orm';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';

export const lockEmailSuppression = async (tx: Db, tenantId: string, emailHmac: string): Promise<void> => {
  await lockEmailEventErasure(tx, tenantId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + emailHmac}, 815))`);
};
