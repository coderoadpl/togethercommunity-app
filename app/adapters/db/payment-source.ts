import { and, eq } from 'drizzle-orm';

import { organizationStripeEndpointSchema, stripeModeFromKey, type StripeMode } from '#core/domain/index.js';
import type { PaymentSourceReader, SecretCrypto } from '#core/server/index.js';

import type { Db } from './client.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { organizationStripeEndpoints, tenantConfigSources, tenants } from './schema.js';

const STRIPE_KEY_SLOT = { live: 'stripe.restrictedKey', test: 'stripe.testRestrictedKey' } as const;

export const createPaymentSourceReader = (db: Db, crypto: Pick<SecretCrypto, 'decrypt'>): PaymentSourceReader => {
  const inherited = createEffectiveTenantConfigReader(db);
  const keyModeOf = (stored: Parameters<SecretCrypto['decrypt']>[0]): StripeMode | null => {
    const decrypted = crypto.decrypt(stored);
    return decrypted.ok ? stripeModeFromKey(decrypted.value) : null;
  };
  return {
    read: async (tenantId, mode) => {
      const key = await inherited.findInheritedSecret(tenantId, STRIPE_KEY_SLOT[mode]);
      if (key.source === 'workspace') return { source: 'workspace' };
      const [row] = await db.select({ endpoint: organizationStripeEndpoints }).from(tenantConfigSources)
        .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
        .innerJoin(organizationStripeEndpoints, and(
          eq(organizationStripeEndpoints.organizationId, tenants.organizationId), eq(organizationStripeEndpoints.mode, mode),
        ))
        .where(and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, `payments_${mode}`), eq(tenantConfigSources.source, 'organization')))
        .limit(1);
      const endpoint = organizationStripeEndpointSchema.safeParse(row?.endpoint);
      const keyMode = key.value === null ? null : keyModeOf(key.value);
      return {
        source: 'organization',
        keyPresent: key.value !== null,
        webhookReady: keyMode === mode && endpoint.success && crypto.decrypt(endpoint.data).ok,
        keyMode,
      };
    },
  };
};
