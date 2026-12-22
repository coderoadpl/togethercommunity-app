import { and, desc, eq, notInArray } from 'drizzle-orm';

import { pushDeviceEnvironmentSchema, pushDevicePlatformSchema, type PushDevice } from '#core/domain/index.js';
import type { PushDeviceRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { pushDevices } from './push-device-schema.js';

type PushDeviceRow = typeof pushDevices.$inferSelect;

const deviceOf = (row: PushDeviceRow): PushDevice | null => {
  const platform = pushDevicePlatformSchema.safeParse(row.platform);
  const environment = pushDeviceEnvironmentSchema.safeParse(row.environment);
  if (!platform.success || !environment.success) return null;
  return {
    token: row.token,
    userId: row.userId,
    tenantId: row.tenantId,
    platform: platform.data,
    environment: environment.data,
    bundleId: row.bundleId,
    createdAt: new Date(row.createdAt).toISOString(),
    lastSeenAt: new Date(row.lastSeenAt).toISOString(),
  };
};

export const createPushDeviceRepository = (db: Db): PushDeviceRepository => ({
  register: async (tenantId, device, maxPerUserTenant) => {
    await db.transaction(async (tx) => {
      await tx.insert(pushDevices)
        .values({
          token: device.token,
          userId: device.userId,
          tenantId,
          platform: device.platform,
          environment: device.environment,
          bundleId: device.bundleId,
          createdAt: device.createdAt,
          lastSeenAt: device.lastSeenAt,
        })
        .onConflictDoUpdate({
          target: pushDevices.token,
          set: {
            userId: device.userId,
            tenantId,
            platform: device.platform,
            environment: device.environment,
            bundleId: device.bundleId,
            lastSeenAt: device.lastSeenAt,
          },
        });
      const owned = and(eq(pushDevices.userId, device.userId), eq(pushDevices.tenantId, tenantId));
      const newest = tx.select({ token: pushDevices.token })
        .from(pushDevices)
        .where(owned)
        .orderBy(desc(pushDevices.lastSeenAt), desc(pushDevices.token))
        .limit(maxPerUserTenant);
      await tx.delete(pushDevices).where(and(owned, notInArray(pushDevices.token, newest)));
    });
  },
  removeForUser: async (userId, token) => {
    await db.delete(pushDevices).where(and(eq(pushDevices.token, token), eq(pushDevices.userId, userId)));
  },
  listForTenant: async (tenantId) => {
    const rows = await db.select().from(pushDevices).where(eq(pushDevices.tenantId, tenantId));
    return rows.map(deviceOf).filter((device) => device !== null);
  },
  deleteStale: async (tenantId, token) => {
    await db.delete(pushDevices).where(and(eq(pushDevices.tenantId, tenantId), eq(pushDevices.token, token)));
  },
});
