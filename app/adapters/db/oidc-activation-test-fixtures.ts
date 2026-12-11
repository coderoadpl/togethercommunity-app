import { and, eq } from 'drizzle-orm';

import type { Db } from './client.js';
import { signInClients, tenantAdmins, tenantDomains, user } from './schema.js';

export const deleteFixtureDomain = async (tx: Db, tenantId: string, domainId: string): Promise<void> => {
  await tx.delete(tenantDomains).where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, domainId)));
};

export const verifyFixtureEmail = async (tx: Db, userId: string): Promise<void> => {
  await tx.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
};

export const activateOAuthFixtureClient = async (tx: Db, tenantId: string, id: string, at: string): Promise<void> => {
  await tx.update(signInClients).set({ state: 'active', hostVerifiedAt: at, hostProofMethod: 'dns_txt', activatedAt: at })
    .where(and(eq(signInClients.tenantId, tenantId), eq(signInClients.clientId, id)));
};

export const expireOAuthFixtureClientSecret = async (tx: Db, tenantId: string, id: string, at: string): Promise<void> => {
  await tx.update(signInClients).set({ secretExpiresAt: at })
    .where(and(eq(signInClients.tenantId, tenantId), eq(signInClients.clientId, id)));
};

export const changeOAuthFixtureIdentity = async (tx: Db, userId: string, change: { emailVerified?: boolean; twoFactorEnabled?: boolean }): Promise<void> => {
  await tx.update(user).set(change).where(eq(user.id, userId));
};

export const removeOAuthFixtureMembership = async (tx: Db, tenantId: string, userId: string): Promise<void> => {
  await tx.delete(tenantAdmins).where(and(eq(tenantAdmins.tenantId, tenantId), eq(tenantAdmins.userId, userId)));
};
