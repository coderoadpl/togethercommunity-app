import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { API_PATHS, API_ROUTES } from '#core/contract/index.js';
import { ok, type Campaign, type Identity } from '#core/domain/index.js';
import { createInMemoryMarketingDelivery } from '#core/server/testing/marketing-delivery-fakes.js';
import { InMemoryCampaignRepository, InMemoryCampaignSendRepository, InMemoryEmailEventRepository, InMemoryEmailOutboxRepository, InMemorySuppressionRepository, InMemoryTenantSesSettingsRepository, InMemoryUnsubscribeTokenRepository } from '#core/server/testing/marketing-fakes.js';

import type { AppVars } from './app-vars.js';
import { registerMarketingUncertainRoutes } from './internal-app.js';

const nowIso = '2026-09-09T10:00:00.000Z';
const campaign: Campaign = {
  id: 'campaign', tenantId: 'tenant', name: 'Campaign', subject: 'Updates', bodyHtml: '<p>Updates</p>', bodyText: null, replyTo: null, bodySource: '# Updates',
  layoutId: null, consentDefinitionId: 'definition', audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null,
  candidateCount: 0, skipped: 0, audienceFilter: null, status: 'paused', sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 0, sent: 0, failed: 0,
  lockedUntil: null, lockedBy: null, errorCount: 0, pausedReason: null, audienceNameSnapshot: null, consentLabelSnapshot: null, startedAt: null, finishedAt: null, createdAt: nowIso,
};

const owner: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: 'tenant', tenantSlug: 'tenant', tenantName: 'Tenant',
  staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const member: Identity = {
  ...owner, userId: 'member', email: 'member@example.test', name: 'Member', tenantAccess: 'member', staffRole: null, memberId: 'member-1', memberDisplayName: 'Member',
};

const createApp = async (identity: Identity) => {
  const events = new InMemoryEmailEventRepository();
  const repos = {
    campaigns: new InMemoryCampaignRepository(),
    sends: new InMemoryCampaignSendRepository(events),
    events,
    suppressions: new InMemorySuppressionRepository(events),
    unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
    sesSettings: new InMemoryTenantSesSettingsRepository([]),
    outbox: new InMemoryEmailOutboxRepository(events),
  };
  await repos.campaigns.create('tenant', campaign);
  const { marketingOutbox } = createInMemoryMarketingDelivery(() => repos);
  const scheduleCampaignTick = vi.fn(async () => ok(undefined));
  const app = new Hono<AppVars>();
  app.use('*', async (c, next) => {
    c.set('identity', identity);
    await next();
  });
  registerMarketingUncertainRoutes(app, {
    clock: { nowIso: () => nowIso },
    marketing: {
      campaigns: repos.campaigns,
      marketingOutbox,
      sesSettings: repos.sesSettings,
      scheduler: { scheduleCampaignTick },
    },
  });
  return { app, marketingOutbox, scheduleCampaignTick };
};

const pathFor = (path: string, id = 'campaign') => path.replace(':id', id);

const get = (app: Hono<AppVars>) => app.request(`http://localhost${pathFor(API_PATHS.marketingCampaignUncertain)}`);
const post = (app: Hono<AppVars>, path: string, body: unknown) => app.request(`http://localhost${pathFor(path)}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const expectError = async (response: Response, status: number, code: string): Promise<void> => {
  expect(response.status).toBe(status);
  await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code } });
};

describe('marketing uncertain routes', () => {
  it('denies a member on the summary and both resolution actions', async () => {
    const { app, marketingOutbox, scheduleCampaignTick } = await createApp(member);
    const markNotSent = vi.spyOn(marketingOutbox, 'markNotSent');
    const retryUncertain = vi.spyOn(marketingOutbox, 'retryUncertain');

    await expectError(await get(app), 403, 'forbidden');
    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainResolve.path, {
      campaignId: 'campaign', action: 'mark_not_sent', expectedCount: 1,
    }), 403, 'forbidden');
    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainRetry.path, {
      campaignId: 'campaign', action: 'retry', expectedCount: 1, acknowledgeDuplicateRisk: true,
    }), 403, 'forbidden');

    expect(markNotSent).not.toHaveBeenCalled();
    expect(retryUncertain).not.toHaveBeenCalled();
    expect(scheduleCampaignTick).not.toHaveBeenCalled();
  });

  it('rejects a campaign id that differs from the path on both POST routes', async () => {
    const { app, marketingOutbox, scheduleCampaignTick } = await createApp(owner);
    const markNotSent = vi.spyOn(marketingOutbox, 'markNotSent');
    const retryUncertain = vi.spyOn(marketingOutbox, 'retryUncertain');

    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainResolve.path, {
      campaignId: 'other-campaign', action: 'mark_not_sent', expectedCount: 1,
    }), 400, 'validation');
    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainRetry.path, {
      campaignId: 'other-campaign', action: 'retry', expectedCount: 1, acknowledgeDuplicateRisk: true,
    }), 400, 'validation');

    expect(markNotSent).not.toHaveBeenCalled();
    expect(retryUncertain).not.toHaveBeenCalled();
    expect(scheduleCampaignTick).not.toHaveBeenCalled();
  });

  it('accepts each action only on its dedicated route', async () => {
    const { app, marketingOutbox, scheduleCampaignTick } = await createApp(owner);
    const markNotSent = vi.spyOn(marketingOutbox, 'markNotSent');
    const retryUncertain = vi.spyOn(marketingOutbox, 'retryUncertain');

    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainResolve.path, {
      campaignId: 'campaign', action: 'retry', expectedCount: 1, acknowledgeDuplicateRisk: true,
    }), 400, 'validation');
    await expectError(await post(app, API_ROUTES.marketingCampaignUncertainRetry.path, {
      campaignId: 'campaign', action: 'mark_not_sent', expectedCount: 1,
    }), 400, 'validation');

    expect(markNotSent).not.toHaveBeenCalled();
    expect(retryUncertain).not.toHaveBeenCalled();
    expect(scheduleCampaignTick).not.toHaveBeenCalled();
  });
});
