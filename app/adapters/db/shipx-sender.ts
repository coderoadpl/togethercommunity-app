import { and, eq, sql } from 'drizzle-orm';

import { SHIPPING_CONFIG_GROUP, storedShipxSender } from '#core/domain/index.js';
import type { ShipxSenderStore } from '#core/server/index.js';

import type { Db } from './client.js';
import { tenantConfigSources, tenants } from './schema.js';

export const createShipxSenderStore = (db: Db): ShipxSenderStore => ({
  read: async (tenantId) => {
    const [row] = await db.select({ text: sql<string | null>`${tenants.shipxSender}::text` }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return storedShipxSender(row?.text ?? null);
  },
  save: async (tenantId, sender) => {
    await db.update(tenants).set({ shipxSender: sender }).where(eq(tenants.id, tenantId));
  },
  saveIfNotInherited: (tenantId, sender) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    const [inherited] = await tx.select({ source: tenantConfigSources.source })
      .from(tenantConfigSources)
      .where(and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, SHIPPING_CONFIG_GROUP)))
      .limit(1);
    if (inherited?.source === 'organization') return { status: 'config_inherited' } as const;
    await tx.update(tenants).set({ shipxSender: sender }).where(eq(tenants.id, tenantId));
    return { status: 'saved' } as const;
  }, { isolationLevel: 'read committed' }),
});
