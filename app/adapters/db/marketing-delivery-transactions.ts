import { eq } from 'drizzle-orm';
import { lockEmailEventErasure } from './email-event-erasure.js';
import type { AppError } from '#core/domain/index.js';
import type { SecretCrypto, MarketingDeliveryRepos, MarketingDeliveryTransaction } from '#core/server/index.js';

import { createEffectiveEmailTransport } from '../crypto/effective-email-transport.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import type { Db } from './client.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createEmailEventRepository } from './email-events.js';
import { createMarketingOutboxRepository } from './marketing-outbox.js';
import { createMarketingSnsInboxRepository } from './marketing-sns-inbox.js';
import { createCampaignRepository, createCampaignSendRepository, createSuppressionRepository, createUnsubscribeTokenRepository, createTenantSesSettingsRepository } from './marketing-repositories.js';
import { tenants } from './schema.js';

export const createMarketingDeliveryRepos = (db: Db, crypto: SecretCrypto): MarketingDeliveryRepos => ({
  emailTransport: createEffectiveEmailTransport(createEffectiveTenantConfigReader(db), crypto),
  marketingOutbox: createMarketingOutboxRepository(db), snsInbox: createMarketingSnsInboxRepository(db),
  sends: createCampaignSendRepository(db), campaigns: createCampaignRepository(db), events: createEmailEventRepository(db),
  suppressions: createSuppressionRepository(db), unsubscribes: createUnsubscribeTokenRepository(db),
  sesSettings: createTenantSesSettingsRepository(db), outbox: createEmailOutboxRepository(db),
});
class DeliveryRollback extends Error {
  constructor(readonly failure: AppError) { super(failure.message); }
}
export const createMarketingDeliveryTransaction = (db: Db, crypto: SecretCrypto): MarketingDeliveryTransaction => ({
  run: async (tenantId, operation) => {
    if (tenantId.length === 0) throw new Error('Tenant context is required');
    try {
      return await db.transaction(async (tx) => {
        await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
        await lockEmailEventErasure(tx, tenantId);
        const result = await operation(createMarketingDeliveryRepos(tx, crypto));
        if (!result.ok) throw new DeliveryRollback(result.error);
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (cause instanceof DeliveryRollback) return { ok: false, error: cause.failure };
      throw cause;
    }
  },
});
