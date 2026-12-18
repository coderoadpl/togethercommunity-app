import { and, eq, exists, or, sql } from 'drizzle-orm';

import type { OrganizationStripeWebhookReader } from '#core/server/ports.js';

import type { Db } from './client.js';
import { members, memberSubscriptions, orders, providerCustomerOwners, tenants } from './schema.js';

export const createOrganizationStripeWebhookReader = (db: Db): OrganizationStripeWebhookReader => ({
  isLinked: async (tenantId, organizationId) => (await db.select({ id: tenants.id }).from(tenants)
    .where(and(eq(tenants.id, tenantId), eq(tenants.organizationId, organizationId)))).length === 1,
  findOwners: async (organizationId, mode, ids) => {
    const inScope = eq(tenants.organizationId, organizationId);
    const identifiers = Object.entries(ids).filter(([, value]) => value !== undefined);
    if (identifiers.length === 0) return [];
    const order = exists(db.select({ id: orders.id }).from(orders).where(and(
      eq(orders.tenantId, tenants.id), eq(orders.provider, 'stripe'), eq(orders.mode, mode),
      or(...identifiers.map(([key, value]) => sql`${orders.providerObjectIds} ->> ${key} = ${value}`)),
    )));
    const subscription = ids.subscription === undefined ? undefined : exists(
      db.select({ id: memberSubscriptions.id }).from(memberSubscriptions).where(and(
        eq(memberSubscriptions.tenantId, tenants.id), eq(memberSubscriptions.provider, 'stripe'),
        eq(memberSubscriptions.mode, mode), eq(memberSubscriptions.providerSubscriptionId, ids.subscription),
      )),
    );
    if (subscription !== undefined) {
      const rows = await db.select({ id: tenants.id }).from(tenants)
        .where(and(inScope, subscription)).orderBy(tenants.id).limit(2);
      const owners = rows.map(({ id }) => id);
      if (owners.length > 0) return owners;
    }
    const customer = ids.customer === undefined ? undefined : exists(
      db.select({ id: providerCustomerOwners.customerId }).from(providerCustomerOwners).where(and(
        eq(providerCustomerOwners.tenantId, tenants.id), eq(providerCustomerOwners.provider, 'stripe'),
        eq(providerCustomerOwners.customerId, ids.customer),
      )),
    );
    const member = ids.customer === undefined ? undefined : exists(
      db.select({ id: members.id }).from(members).where(and(
        eq(members.tenantId, tenants.id), sql`${members.externalCustomerIds} ->> 'stripe' = ${ids.customer}`,
      )),
    );
    const rows = await db.select({ id: tenants.id }).from(tenants)
      .where(and(inScope, or(order, subscription, customer, member))).orderBy(tenants.id).limit(2);
    return rows.map(({ id }) => id);
  },
});
