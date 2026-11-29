import { eq } from 'drizzle-orm';

import { storedShipxSender } from '#core/domain/index.js';
import type { ShipxSenderStore } from '#core/server/index.js';

import type { Db } from './client.js';
import { tenants } from './schema.js';

export const createShipxSenderStore = (db: Db): ShipxSenderStore => ({
  read: async (tenantId) => {
    const [row] = await db.select({ sender: tenants.shipxSender }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return storedShipxSender(row?.sender ?? null);
  },
  save: async (tenantId, sender) => {
    await db.update(tenants).set({ shipxSender: sender }).where(eq(tenants.id, tenantId));
  },
});
