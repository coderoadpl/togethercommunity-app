import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import type { CampaignRepository } from '#core/server/index.js';
import { addMarketingListContacts, campaignTick, createCampaign, createMarketingList, scheduleCampaign } from '#core/server/index.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { campaigns, campaignSends, marketingOutbox } from './schema.js';

let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
afterEach(async () => { await fixture?.close(); });

const setup = async () => {
  fixture = await createContactCampaignFixture();
  const contact = await fixture.directory.contacts.upsertByEmail('delivery-a', { email: 'recipient@example.test', displayName: 'Recipient' });
  await fixture.consent(contact.contact.email);
  const list = directoryValue(await createMarketingList(deliveryCtx(), { key: 'recipients', name: 'Recipients' }, fixture.directory)).list;
  directoryValue(await addMarketingListContacts(deliveryCtx(), { listId: list.id, contactIds: [contact.contact.id] }, fixture.directory));
  const draft = directoryValue(await createCampaign(deliveryCtx(), {
    name: 'Campaign', subject: 'Hello', bodyHtml: '<p>Hello</p>', consentDefinitionId: 'consent',
    audience: { version: 2, includeLists: [list.id], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: false },
  }, fixture.deps));
  return directoryValue(await scheduleCampaign(deliveryCtx(), { campaignId: draft.id, sendAt: DELIVERY_NOW }, fixture.deps));
};

const campaignWhere = (campaignId: string) => and(eq(campaigns.tenantId, 'delivery-a'), eq(campaigns.id, campaignId));

describe('campaign worker state writes on PostgreSQL', () => {
  it.each(['paused', 'cancelled', 'finished'] as const)('rolls back enumeration if the campaign becomes %s before lease acquisition', async (status) => {
    const campaign = await setup();
    let acquired: boolean | undefined;
    const acquireLease: CampaignRepository['acquireLease'] = async (tenantId, campaignId, input) => {
      await fixture.db.update(campaigns).set({ status }).where(campaignWhere(campaignId));
      acquired = await fixture.deps.campaigns.acquireLease(tenantId, campaignId, input);
      return acquired;
    };

    const result = await campaignTick(deliveryWorkerCtx(), { campaignId: campaign.id, workerId: 'worker', tickSeconds: 50 }, {
      ...fixture.deps, campaigns: { ...fixture.deps.campaigns, acquireLease },
    });

    expect(fixture.sent).toHaveLength(0);
    expect(await fixture.db.select().from(campaignSends)).toHaveLength(0);
    expect(await fixture.db.select().from(marketingOutbox)).toHaveLength(0);
    expect(await fixture.deps.campaigns.findById('delivery-a', campaign.id)).toMatchObject({ status, cursorContactId: null, sent: 0, lockedBy: null, lockedUntil: null });
    expect(await fixture.deps.campaigns.findRunNumber('delivery-a', campaign.id)).toBe(1);
    expect(acquired).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
