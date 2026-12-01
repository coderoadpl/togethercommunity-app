import { and, eq, exists, or, sql } from 'drizzle-orm';

import type { StripeMode } from '#core/domain/index.js';
import type { OrganizationStripeWebhookReader } from '#core/server/ports.js';

import type { Db } from './client.js';
import { members, memberSubscriptions, orders, providerCustomerOwners, tenantConfigSources, tenants } from './schema.js';

const scope = (organizationId: string, mode: StripeMode) => and(
  eq(tenants.organizationId, organizationId),
  eq(tenantConfigSources.configGroup, mode === 'test' ? 'payments_test' : 'payments_live'),
  eq(tenantConfigSources.source, 'organization'),
);

export const createOrganizationStripeWebhookReader = (db: Db): OrganizationStripeWebhookReader => ({
  isInheriting: async (tenantId, organizationId, mode) => {
    const rows = await db.select({ id: tenants.id }).from(tenants)
      .innerJoin(tenantConfigSources, eq(tenantConfigSources.tenantId, tenants.id))
      .where(and(scope(organizationId, mode), eq(tenants.id, tenantId))).limit(1);
    return rows.length === 1;
  },
  findOwners: async (organizationId, mode, ids) => {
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
        .innerJoin(tenantConfigSources, eq(tenantConfigSources.tenantId, tenants.id))
        .where(and(scope(organizationId, mode), subscription)).limit(2);
      if (rows.length > 0) return rows.map((row) => row.id);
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
      .innerJoin(tenantConfigSources, eq(tenantConfigSources.tenantId, tenants.id))
      .where(and(scope(organizationId, mode), or(order, subscription, customer, member))).limit(2);
    return rows.map((row) => row.id);
  },
});
