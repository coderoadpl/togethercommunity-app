import { and, eq } from 'drizzle-orm';

import type { Db } from './client.js';
import { tenantDomains, user } from './schema.js';

export const deleteFixtureDomain = async (tx: Db, tenantId: string, domainId: string): Promise<void> => {
  await tx.delete(tenantDomains).where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, domainId)));
};

export const verifyFixtureEmail = async (tx: Db, userId: string): Promise<void> => {
  await tx.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
};
