import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { marketingContactDeps } from '../testing/marketing-contact-fakes.js';
import { InMemoryMarketingSignupFormRepository } from '../testing/marketing-signup-fakes.js';
import { dispatchMarketingOutbox } from './marketing-dispatch.js';
import { createMarketingTickFailures } from './marketing-tick-failures.js';
import { createInMemoryMarketingDelivery } from '../testing/marketing-delivery-fakes.js';
import { describe, expect, it, vi } from 'vitest';

import {
  appError,
  emailEventSchema,
  err,
  integrationAuth,
  internal,
  notFound,
  ok,
  SMOKE_TENANT_ID,
  tenantSettingsSchema,
  type Campaign,
  type ConsentDefinition,
  type ConsentDefinitionVersion,
  type Language,
  type MarketingConsent,
  type TenantSesSettings,
} from '#core/domain/index.js';

import { createSurfaceLinkResolver, surfaceUrl } from '../surface-links.js';
import { SURFACE_SCENARIOS } from '../testing/surface-origin-fakes.js';
import {
  FakeEmailHmac,
  FakeSesMarketingSender,
  InMemoryAutomationIdempotencyRepository,
  InMemoryCampaignRepository,
  InMemoryCampaignSendRepository,
  InMemoryConsentConfirmationTokenRepository,
  changeConsentDefinition,
  InMemoryConsentDefinitionRepository,
  InMemoryEmailLayoutRepository,
  InMemoryEmailEventRepository,
  InMemoryEmailOutboxRepository,
  InMemoryMarketingAudienceRepository,
  InMemoryMarketingConsentRepository,
  InMemoryMarketingThrottleRepository,
  InMemorySchedulerRunRepository,
  InMemorySesMaintenanceBackoffRepository,
  InMemorySuppressionRepository,
  InMemoryTenantSesSettingsRepository,
  InMemoryUnsubscribeTokenRepository,
  FakeScheduler,
} from '../testing/marketing-fakes.js';
import type { Ctx } from '../context.js';
import type { MemberRepository, SesMarketingQuotaReader, TenantRepository } from '../ports.js';
import { removeMember } from './members.js';
import { dispatchEmailBatch } from './dispatch-email-batch.js';
import {
  addManualSuppression,
  applyVerifiedSesEvent,
  cancelCampaign,
  campaignTick,
  claimIdempotencyKey,
  completeIdempotentRequest,
  confirmMarketingConsent,
  createCampaign,
  createScheduledMaintenanceBackoff,
  createSmokeTenantSilencedCredentials,
  deleteCampaign,
  getMarketingEligibility,
  getCampaign,
  getCampaignWithEngagement,
  getUnsubscribePreferences,
  listCampaigns,
  listCampaignsWithEngagement,
  liftMarketingSuppression,
  pauseCampaign,
  recordCheckoutMarketingConsents,
  recordMarketingConsent,
  runMarketingRetentionJobs,
  runScheduledMarketingJobs,
  saveMarketingConsentPreferences,
  scheduleCampaign,
  scheduleMarketingRetentionJobs,
  sendMarketingMessages as enqueueMessages,
  type MarketingMessageInput,
  testSendCampaignToSelf,
  unsubscribeAllMarketing,
  unsubscribeOneClick,
  withdrawMarketingConsent,
} from './marketing-email.js';

const NOW = '1998-07-22T10:00:00.000Z';
const ctx: Ctx = { identity: {
  userId: 'staff-1', email: 'staff@example.test', name: 'Staff', emailVerified: true, tenantAccess: 'staff', tenantId: 'tenant-1',
  tenantSlug: 'tenant', tenantName: 'Tenant', staffRole: 'owner', memberId: null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
} };
const anonymousCtx: Ctx = { identity: {
  userId: 'anonymous', email: 'anonymous@invalid.test', name: 'Anonymous', emailVerified: true, tenantAccess: 'none', tenantId: 'tenant-1',
  tenantSlug: 'tenant', tenantName: 'Tenant', staffRole: null, memberId: null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
} };
const clock = { nowIso: () => NOW };
const ids = (() => { let value = 0; return { nextId: () => `generated-${String(++value)}` }; })();
const tokens = (() => { let value = 0; return { nextToken: () => `token_${String(++value).padStart(26, '0')}` }; })();

const definition: ConsentDefinition = {
  id: 'definition-1', tenantId: 'tenant-1', key: 'newsletter', kind: 'optional_marketing',
  channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://tenant.test/privacy' },
  status: 'active', createdAt: NOW, updatedAt: NOW,
};
const version: ConsentDefinitionVersion = {
  id: 'version-1', tenantId: 'tenant-1', definitionId: definition.id, version: 1,
  label: 'I want the newsletter', documentVersionRef: { mode: 'url', url: 'https://tenant.test/privacy?v=1' },
  createdAt: NOW, createdBy: 'staff-1',
};
const consent = (email: string, status: MarketingConsent['status'] = 'confirmed', id = `consent-${email}`): MarketingConsent => ({
  id, tenantId: 'tenant-1', memberId: `member-${email}`, email, definitionId: definition.id,
  definitionVersion: 1, wordingSnapshot: version.label, documentRefSnapshot: version.documentVersionRef,
  status, previousId: null, source: 'api', evidence: { collectedAt: NOW, proofRef: 'form-1' }, occurredAt: NOW,
});
const settings: TenantSesSettings = {
  tenantId: 'tenant-1', fromAddress: 'news@tenant.test', fromName: 'Tenant', identity: 'tenant.test',
  replyTo: null, identityVerifiedAt: NOW, identityCheckedAt: NOW, identityCheckError: null,
  configurationSet: 'marketing', snsTopicArn: 'arn:topic:tenant-1',
  snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
  trackingEnabled: true,
  autoPauseOnCritical: false,
  webhookToken: 'webhook_token_123456789012345', quotaRatePerSec: 10, quotaDaily: 1000,
  quotaRefreshedAt: NOW, inSandbox: false, webhookVerifiedAt: NOW, footerLegalName: 'Tenant Legal Ltd',
  quotaSentLast24Hours: 0,
  footerAddress: 'Street 1, Warsaw; contact@tenant.test', broadcastsEnabled: true,
  reputationAlertStatus: null, reputationAlertedAt: null,
};
const campaign = (overrides: Partial<Campaign> = {}): Campaign => ({
  id: 'campaign-1', tenantId: 'tenant-1', name: 'Weekly', subject: 'Hello {{member.email}}',
  bodyHtml: '<p>Welcome {{member.email}}</p>', bodyText: null, replyTo: null, bodySource: '<p>Welcome {{member.email}}</p>', layoutId: null,
  consentDefinitionId: definition.id, audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, skipped: 0,
  audienceFilter: null, status: 'running', sendAt: null,
  snapshotMaxMemberId: 'member-z', cursorMemberId: null, toSend: 1, sent: 0, failed: 0,
  lockedUntil: null, lockedBy: null, errorCount: 0, pausedReason: null, audienceNameSnapshot: 'All',
  consentLabelSnapshot: version.label, startedAt: NOW, finishedAt: null, createdAt: NOW, ...overrides,
});

const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };

const memberLanguages = new Map<string, Language>();

const languagePreferences = (tenantDefault?: Language): {
  members: MemberRepository;
  tenants: TenantRepository;
} => ({
  members: {
    findById: async () => null,
    findByEmail: async (_tenantId, email) => {
      const language = memberLanguages.get(email);
      return language === undefined ? null : {
        id: `member-${email}`, tenantId: 'tenant-1', userId: `user-${email}`, email,
        displayName: null, language, tags: [], marketingConsents: {}, externalCustomerIds: {},
        createdAt: NOW, deletedAt: null, bannedAt: null, bannedReason: null, bannedByUserId: null,
        dmOptOutAt: null,
      };
    },
    listWithProductIds: async () => [],
    create: async () => undefined,
    updateEmail: async () => null,
    updateDisplayName: async () => null,
    updateLanguage: async () => null,
    updateVideoAutoplay: async () => null,
    updateDmOptOut: async () => null,
    setBanned: async () => null,
  },
  tenants: {
    findById: async () => null,
    findBySlug: async () => null,
    findSole: async () => null,
    findSettings: async () => tenantSettingsSchema.parse({
      name: 'Tenant',
      ...(tenantDefault === undefined ? {} : { defaultLanguage: tenantDefault }),
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
    }),
    changeSettings: async () => null,
    createTenantWithOwnerGrant: async () => null,
    hasAny: async () => false,
  },
});

const setup = async (emails = ['member@example.test'], tenantDefault?: Language) => {
  const definitions = new InMemoryConsentDefinitionRepository();
  await definitions.create('tenant-1', definition, version);
  const confirmations = new InMemoryConsentConfirmationTokenRepository();
  const consents = new InMemoryMarketingConsentRepository(confirmations);
  let quotaReader: SesMarketingQuotaReader | undefined;
  for (const email of emails) await consents.record('tenant-1', consent(email));
  const events = new InMemoryEmailEventRepository();
  const directory = marketingContactDeps();
  const deps = withWorkspaceEmailTransport({
    contacts: directory.contacts, lists: directory.lists, forms: new InMemoryMarketingSignupFormRepository(),
    htmlToText: { convert: (html: string) => html },
    batchCap: 10,
    waiter: { wait: async () => undefined },
    definitions, consents, confirmations,
    suppressions: new InMemorySuppressionRepository(events), unsubscribes: new InMemoryUnsubscribeTokenRepository(events),
    sends: new InMemoryCampaignSendRepository(events), campaigns: new InMemoryCampaignRepository([campaign()]),
    layouts: new InMemoryEmailLayoutRepository(),
    audience: new InMemoryMarketingAudienceRepository(emails.map((email, index) => ({
      memberId: `member-${String(index + 1)}`, email, displayName: null, productIds: [],
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    }))),
    sesSettings: new InMemoryTenantSesSettingsRepository([settings]), ses: new FakeSesMarketingSender(),
    hmac: new FakeEmailHmac(), events, outbox: new InMemoryEmailOutboxRepository(events), clock, ids, tokens,
    throttle: new InMemoryMarketingThrottleRepository(),
    scheduler: new FakeScheduler(),
    runs: new InMemorySchedulerRunRepository(),
    marketingDispatch: { sesTimeoutMs: 500, uncertainExpiryMinutes: 60, maxTransientFailures: 8 },
    credentials: { resolve: async () => ok({ accessKeyId: 'AKIA', secretAccessKey: 'secret', region: 'eu-central-1' }) },
    quotaReader,
    unsubscribeBaseUrl: async (tenantId: string) => {
      expect(tenantId).toBe('tenant-1');
      return 'https://tenant.test/u';
    },
    ...languagePreferences(tenantDefault),
  });
  return Object.assign(deps, createInMemoryMarketingDelivery(() => deps));
};

const enqueueAndDispatchMessages = async (context: Ctx, inputs: MarketingMessageInput[], deps: Awaited<ReturnType<typeof setup>>) => {
  const queued = await enqueueMessages(context, inputs, deps);
  if (!queued.ok) return queued;
  const dispatched = await dispatchMarketingOutbox(context, { workerId: 'message-worker', deadlineAt: new Date(Date.parse(deps.clock.nowIso()) + 50_000).toISOString(), maxSends: 100 }, deps);
  if (!dispatched.ok) return dispatched;
  return ok(await Promise.all(queued.value.map(async (item) => {
    if (item.status !== 'queued') return item;
    const send = await deps.sends.findById('tenant-1', item.sendId);
    return send?.status === 'sent' ? { ...item, status: 'sent' as const } : item;
  })));
};

describe('marketing e-mail use-case integration', () => {
  it('records a completed tick with tenant budgets and links sends and events to the run', async () => {
    const deps = await setup();
    const result = await campaignTick(ctx, {
      campaignId: 'campaign-1',
      workerId: 'worker-1',
      tickSeconds: 2,
      trigger: 'cron',
    }, withWorkspaceEmailTransport(deps));
    expect(result).toMatchObject({ ok: true, value: { sent: 1, failed: 0, skipped: 0 } });
    const page = await deps.runs.listForTenant('tenant-1', { limit: 10 });
    const runs = page.items.map((item) => item.run);
    expect(runs).toHaveLength(1);
    const runId = runs[0]?.id ?? '';
    expect(await deps.runs.getWithTenants(runId)).toMatchObject({
      run: {
        kind: 'marketing_tick',
        trigger: 'cron',
        status: 'completed',
        totals: {
          campaignsTouched: 1,
          sendsAttempted: 1,
          sent: 1,
          failed: 0,
          skipped: 0,
          reEnqueued: false,
        },
      },
      tenants: [{
        tenantId: 'tenant-1',
        campaignsTouched: 1,
        batchSize: 1,
        sent: 1,
        failed: 0,
        skipped: 0,
        budgetComputed: 10,
        budgetUsed: 1,
      }],
    });
    const [send] = await deps.sends.listByCampaign('tenant-1', 'campaign-1');
    expect(send?.runId).toBe(runId);
    expect(await deps.events.listByRef('tenant-1', 'marketing', send?.id ?? '')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'accepted', meta: expect.objectContaining({ runId }) }),
      ]),
    );
  });

  it('finalizes a tick as failed when execution throws', async () => {
    const deps = await setup();
    deps.audience.afterFetch = () => {
      throw new Error('Audience unavailable');
    };
    await expect(campaignTick(ctx, {
      campaignId: 'campaign-1',
      workerId: 'worker-1',
      tickSeconds: 2,
      trigger: 'dev',
    }, withWorkspaceEmailTransport(deps))).rejects.toThrow('Audience unavailable');
    const page = await deps.runs.listForTenant('tenant-1', { limit: 10 });
    const runs = page.items.map((item) => item.run);
    expect(runs).toHaveLength(1);
    expect(await deps.runs.getWithTenants(runs[0]?.id ?? '')).toMatchObject({
      run: {
        trigger: 'dev',
        status: 'failed',
        error: 'Audience unavailable',
        totals: { campaignsTouched: 1, sendsAttempted: 0 },
      },
      tenants: [{ tenantId: 'tenant-1', budgetComputed: 10, budgetUsed: 0 }],
    });
  });

  it('records the exact happy broadcast lifecycle sequence', async () => {
    const deps = await setup();
    const result = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test',
      memberId: 'member-1',
      campaignId: 'campaign-1',
      source: 'broadcast',
      consentDefinitionId: definition.id,
      subject: 'Hello',
      bodyHtml: '<p>Content</p>',
      data: {},
    }], deps);
    if (!result.ok || result.value[0]?.status !== 'sent') throw new Error('Expected a sent marketing message');
    expect((await deps.events.listByRef('tenant-1', 'marketing', result.value[0].sendId)).map((event) => event.type))
      .toEqual(['queued', 'claimed', 'rendered', 'claimed', 'accepted']);
  });

  it('records an exact skip event for a suppressed broadcast recipient', async () => {
    const deps = await setup();
    await addManualSuppression(ctx, { email: 'member@example.test', sourceRef: 'staff-1' }, deps);
    const result = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test',
      memberId: 'member-1',
      campaignId: 'campaign-1',
      source: 'broadcast',
      consentDefinitionId: definition.id,
      subject: 'Hello',
      bodyHtml: '<p>Content</p>',
      data: {},
    }], deps);
    if (!result.ok || result.value[0]?.status !== 'skipped' || result.value[0].sendId === null) {
      throw new Error('Expected a skipped marketing message');
    }
    expect((await deps.events.listByRef('tenant-1', 'marketing', result.value[0].sendId)).map((event) => event.type))
      .toEqual(['skipped']);
  });

  it('derives send readiness instead of trusting a stale persisted flag', async () => {
    const deps = await setup();
    deps.sesSettings = new InMemoryTenantSesSettingsRepository([{ ...settings, broadcastsEnabled: false }]);
    const result = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'broadcast',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Content</p>', data: {},
    }], deps);
    expect(result.ok).toBe(true);
    expect(deps.ses.sent).toHaveLength(1);
  });

  it('M28 enforces one shared rate bucket and the cached SES daily remainder across API requests', async () => {
    const deps = await setup(['one@example.test', 'two@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    const first = await enqueueAndDispatchMessages(ctx, [{
      to: 'one@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'One', bodyHtml: '<p>One</p>', data: {},
    }], deps);
    const second = await enqueueAndDispatchMessages(ctx, [{
      to: 'two@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'Two', bodyHtml: '<p>Two</p>', data: {},
    }], deps);
    expect(first).toMatchObject({ ok: true, value: [{ status: 'sent' }] });
    expect(second).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    expect(deps.ses.sent).toHaveLength(1);

    const dailyDeps = await setup();
    await dailyDeps.sesSettings.upsert('tenant-1', { ...settings, quotaSentLast24Hours: settings.quotaDaily });
    expect(await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'Daily', bodyHtml: '<p>Daily</p>', data: {},
    }], dailyDeps)).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    expect(dailyDeps.ses.sent).toHaveLength(0);
  });

  it('schedules a later campaign tick after a stale quota claim and reads settings again before retry', async () => {
    const deps = await setup();
    let now = NOW;
    deps.clock = { nowIso: () => now };
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRefreshedAt: '1998-07-22T09:59:00.000Z' });
    expect(await deps.throttle.claim('tenant-1', {
      requested: 1, now, ratePerSecond: settings.quotaRatePerSec, dailyQuota: settings.quotaDaily,
      sentLast24Hours: settings.quotaSentLast24Hours, quotaSnapshotAt: NOW,
    })).toBe(true);

    const first = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-1', tickSeconds: 2 }, deps);
    expect(first).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(deps.ses.sent).toHaveLength(0);
    expect(deps.marketingOutbox.rows).toHaveLength(1);
    expect(deps.marketingOutbox.rows[0]).toMatchObject({
      status: 'retry', attempts: 0, lockedBy: null, nextAttemptAt: '1998-07-22T10:00:01.000Z',
    });
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'running' });
    expect(deps.scheduler.scheduled).toEqual([
      { tenantId: 'tenant-1', campaignId: 'campaign-1', runAt: '1998-07-22T10:00:02.000Z' },
    ]);

    await deps.sesSettings.upsert('tenant-1', settings);
    now = '1998-07-22T10:00:02.000Z';
    const second = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-2', tickSeconds: 2 }, deps);
    expect(second).toMatchObject({ ok: true, value: { leased: true, sent: 1 } });
    expect(deps.ses.sent).toHaveLength(1);
    expect(deps.marketingOutbox.rows[0]).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'finished' });
    expect(deps.scheduler.scheduled).toHaveLength(1);
  });

  it.each(['cancelled', 'paused'] as const)('observes a campaign becoming %s after enqueue', async (status) => {
    const deps = await setup();
    const queued = await enqueueMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: 'campaign-1', source: 'broadcast',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    }], deps);
    expect(queued.ok).toBe(true);
    deps.campaigns.replaceStored(campaign({ status }));
    const result = await dispatchMarketingOutbox(ctx, { workerId: 'worker', deadlineAt: '1998-07-22T10:00:50.000Z', maxSends: 10 }, deps);
    expect(result).toMatchObject({ ok: true, value: { sent: 0, skipped: status === 'cancelled' ? 1 : 0 } });
    expect(deps.ses.sent).toHaveLength(0);
    expect(deps.marketingOutbox.rows[0]).toMatchObject(status === 'cancelled'
      ? { status: 'skipped', lastError: 'Campaign cancelled', lockedBy: null }
      : { status: 'pending', nextAttemptAt: '1998-07-22T10:01:00.000Z', lockedBy: null });
    expect((await deps.sends.listAll('tenant-1'))[0]?.status).toBe(status === 'cancelled' ? 'skipped' : 'pending');
  });

  it('defers one send and stops the batch when tenant SES becomes unavailable', async () => {
    const deps = await setup(['first@example.test', 'second@example.test']);
    await enqueueMessages(ctx, ['first@example.test', 'second@example.test'].map((to) => ({
      to, memberId: null, campaignId: null, source: 'api' as const,
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    })), deps);
    await deps.sesSettings.upsert('tenant-1', { ...settings, identityVerifiedAt: null });
    expect(await dispatchMarketingOutbox(ctx, { workerId: 'worker', deadlineAt: '1998-07-22T10:00:50.000Z', maxSends: 10 }, deps))
      .toMatchObject({ ok: true, value: { sent: 0 } });
    expect(deps.ses.sent).toHaveLength(0);
    expect(deps.marketingOutbox.rows).toMatchObject([
      { status: 'retry', lastError: 'Tenant SES is not ready', nextAttemptAt: '1998-07-22T10:00:01.000Z' },
      { status: 'pending', claimVersion: 0 },
    ]);
  });

  it.each([
    { failure: appError('ses_not_configured', 'Tenant SES secret key is not configured'), tenantErrors: 1, platform: false },
    { failure: internal('Stored secret could not be decrypted'), tenantErrors: 0, platform: true },
  ])('defers the send durably and reports a $failure.code credential failure to the marketing tick', async ({ failure, tenantErrors, platform }) => {
    const deps = await setup();
    await enqueueMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    }], deps);
    const dispatched = await dispatchMarketingOutbox(ctx, { workerId: 'worker', deadlineAt: '1998-07-22T10:00:50.000Z', maxSends: 10 },
      { ...deps, credentials: { resolve: async () => err(failure) } });

    expect(dispatched).toEqual(ok({ sent: 0, skipped: 0, failed: 0, uncertain: 0, credentialsError: failure }));
    expect(deps.ses.sent).toHaveLength(0);
    expect(deps.marketingOutbox.rows).toMatchObject([{ status: 'retry', lastError: 'Tenant SES is not ready', lockedBy: null }]);
    const logged = { warn: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() };
    const failures = createMarketingTickFailures(logged);
    failures.outbox('tenant-1', dispatched);
    expect(failures.tenantErrors()).toHaveLength(tenantErrors);
    expect(failures.firstPlatformFailure()).toEqual(platform ? failure : null);
    expect((platform ? logged.error : logged.warn).mock.calls).toEqual([[
      `[marketing] tick ${platform ? 'failed' : 'skipped'} tenant=tenant-1 step=outbox error=${failure.code}`,
    ]]);
    expect((platform ? logged.warn : logged.error)).not.toHaveBeenCalled();
  });

  it.each([
    { failure: appError('ses_not_configured', 'Tenant SES secret key is not configured'), platform: false },
    { failure: internal('Stored secret could not be decrypted'), platform: true },
  ])('reports a $failure.code credential failure from the campaign tick to the scheduled marketing run', async ({ failure, platform }) => {
    const deps = await setup();
    const tickDeps = { ...deps, credentials: { resolve: async () => err(failure) } };
    const logged = { warn: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() };
    const result = await runScheduledMarketingJobs({
      now: NOW,
      pendingOlderThan: '1998-06-22T10:00:00.000Z',
      renderedBodiesOlderThan: '1998-06-22T10:00:00.000Z',
      rawSnsInboxOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerRunsOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerIdleRunsOlderThan: '1998-06-22T10:00:00.000Z',
      sesIdentityRefreshIntervalMs: 6 * 60 * 60 * 1000,
    }, {
      jobs: {
        listRunnableCampaigns: async () => [{ tenantId: 'tenant-1', campaignId: 'campaign-1' }],
        listRetentionTenantIds: async () => [],
        listSesIdentityRefreshTenantIds: async () => [],
        listSesTenantIds: async () => [],
      },
      runs: new InMemorySchedulerRunRepository(), ids, clock, logger: logged,
      maintenanceBackoff: createScheduledMaintenanceBackoff(new InMemorySesMaintenanceBackoffRepository()),
      dispatchCampaign: (_tenantId, campaignId) => campaignTick(ctx, { campaignId, workerId: 'worker', tickSeconds: 2, trigger: 'cron' }, withWorkspaceEmailTransport(tickDeps)),
      runRetention: async () => ok(undefined),
      refreshIdentity: async () => ok(undefined),
      runReputationAlerts: async () => ok({ sent: 0 }),
    });

    expect(result).toEqual(platform ? err(failure) : ok({
      campaignsDispatched: 0, retentionTenantsProcessed: 0, identityChecksPerformed: 0, reputationAlertsSent: 0,
      tenantErrors: [{ tenantId: 'tenant-1', step: 'campaign', code: failure.code, message: failure.message }],
    }));
    expect((platform ? logged.error : logged.warn).mock.calls).toEqual([[
      `[marketing] tick ${platform ? 'failed' : 'skipped'} tenant=tenant-1 step=campaign error=${failure.code}`,
    ]]);
    expect(deps.ses.sent).toHaveLength(0);
    expect(deps.marketingOutbox.rows).toMatchObject([{ status: 'retry', lastError: 'Tenant SES is not ready', lockedBy: null }]);
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'running', lockedBy: null });
    expect(deps.scheduler.scheduled).toEqual([{ tenantId: 'tenant-1', campaignId: 'campaign-1', runAt: '1998-07-22T10:00:02.000Z' }]);
    const runs = (await deps.runs.listForTenant('tenant-1', { limit: 10 })).items.map((item) => item.run);
    expect(runs).toMatchObject([{ kind: 'marketing_tick', status: 'failed', error: failure.message }]);
  });

  it('retains uncertain acceptance when the SES transport throws and never automatically resends it', async () => {
    const deps = await setup();
    await enqueueMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    }], deps);
    const send = vi.spyOn(deps.ses, 'send').mockRejectedValue(new Error('Connection reset'));
    const worker = { workerId: 'worker', deadlineAt: '1998-07-22T10:00:50.000Z', maxSends: 10 };
    expect(await dispatchMarketingOutbox(ctx, worker, deps)).toMatchObject({ ok: true, value: { uncertain: 1, sent: 0 } });
    expect(deps.marketingOutbox.rows[0]).toMatchObject({ status: 'uncertain', uncertainCause: 'unknown', lastError: 'Error: Connection reset' });
    expect((await deps.sends.listAll('tenant-1'))[0]?.status).toBe('sending');
    await dispatchMarketingOutbox(ctx, worker, deps);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refreshes stale quota outside the enqueue transaction and reuses the fresh snapshot', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRefreshedAt: null });
    let inTransaction = false;
    const delivery = deps.delivery;
    deps.delivery = { run: (tenantId, operation) => delivery.run(tenantId, async (repos) => {
      inTransaction = true;
      try { return await operation(repos); } finally { inTransaction = false; }
    }) };
    const read = vi.fn(async () => {
      expect(inTransaction).toBe(false);
      return ok({ ratePerSecond: 20, daily: 1972, sentLast24Hours: 25, inSandbox: false });
    });
    deps.quotaReader = { read };
    const message: MarketingMessageInput = { to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {} };
    expect((await enqueueMessages(ctx, [message], deps)).ok).toBe(true);
    expect((await enqueueMessages(ctx, [message], deps)).ok).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await deps.sesSettings.findByTenant('tenant-1')).toMatchObject({ quotaDaily: 1972, quotaSentLast24Hours: 25, quotaRefreshedAt: NOW });
  });

  it('preserves sender edits made after the API quota refresh snapshot', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRefreshedAt: null });
    const transport = deps.emailTransport;
    let reads = 0;
    deps.emailTransport = { ...transport, read: async (tenantId) => {
      const snapshot = await transport.read(tenantId);
      reads += 1;
      if (reads === 2 && snapshot.settings !== null) {
        await deps.sesSettings.upsert(tenantId, {
          ...snapshot.settings, fromName: 'Updated sender', replyTo: 'reply@example.test', footerLegalName: 'Updated legal name',
        });
      }
      return snapshot;
    } };
    deps.quotaReader = { read: async () => ok({ ratePerSecond: 20, daily: 1972, sentLast24Hours: 25, inSandbox: false }) };
    expect((await enqueueMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    }], deps)).ok).toBe(true);
    expect(await deps.sesSettings.findByTenant('tenant-1')).toMatchObject({
      fromName: 'Updated sender', replyTo: 'reply@example.test', footerLegalName: 'Updated legal name',
      quotaRatePerSec: 20, quotaDaily: 1972, quotaSentLast24Hours: 25, quotaRefreshedAt: NOW,
    });
  });

  it('returns a conflict when the quota-only save refuses the API snapshot', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRefreshedAt: null });
    Object.assign(deps.sesSettings, { updateQuotaIfSesStateMatches: async () => false });
    deps.quotaReader = { read: async () => ok({ ratePerSecond: 20, daily: 1972, sentLast24Hours: 25, inSandbox: false }) };
    expect(await enqueueMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'News', bodyHtml: '<p>News</p>', data: {},
    }], deps)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(await deps.sesSettings.findByTenant('tenant-1')).toMatchObject({ quotaRefreshedAt: null });
    expect(await deps.sends.listAll('tenant-1')).toEqual([]);
  });

  it('refreshes SES quota before the first API send and refuses a sandbox account', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', {
      ...settings, quotaRefreshedAt: null, inSandbox: true,
    });
    deps.quotaReader = {
      read: async () => ok({ ratePerSecond: 20, daily: 1972, sentLast24Hours: 25, inSandbox: true }),
    };
    const result = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: null, campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'Sandbox', bodyHtml: '<p>Sandbox</p>', data: {},
    }], deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'broadcasts_disabled' } });
    expect(await deps.sesSettings.findByTenant('tenant-1')).toMatchObject({
      quotaRatePerSec: 20, quotaDaily: 1972, quotaSentLast24Hours: 25,
      quotaRefreshedAt: NOW, inSandbox: true,
    });
    expect(deps.ses.sent).toHaveLength(0);
  });

  it('I1 uses one parity path for broadcast and API sends, including identical refusals', async () => {
    const deps = await setup(['broadcast@example.test', 'api@example.test']);
    const broadcast = await enqueueAndDispatchMessages(ctx, [{
      to: 'broadcast@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'broadcast',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Content</p>', data: {},
    }], deps);
    const api = await enqueueAndDispatchMessages(ctx, [{
      to: 'api@example.test', memberId: 'member-2', campaignId: null, source: 'api',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Content</p>', data: {},
    }], deps);
    expect(broadcast.ok && api.ok).toBe(true);
    expect(deps.ses.sent).toHaveLength(2);
    expect({ ...deps.ses.sent[0]?.headers, 'List-Unsubscribe': '<TOKEN>' }).toEqual({ ...deps.ses.sent[1]?.headers, 'List-Unsubscribe': '<TOKEN>' });
    expect(deps.ses.sent[0]?.html.replace(/token_[0-9]+/g, 'TOKEN')).toBe(deps.ses.sent[1]?.html.replace(/token_[0-9]+/g, 'TOKEN'));
    const rows = await deps.sends.listAll('tenant-1');
    const comparable = rows.map((row) => ({
      consentRowId: row.consentRowId === '' ? '' : '<CONSENT>', status: row.status, skipReason: row.skipReason,
      deliveryStatus: row.deliveryStatus, deliveryOccurredAt: row.deliveryOccurredAt,
      idempotencySource: row.idempotencySource, renderedBodyPurgedAt: row.renderedBodyPurgedAt,
      createdAt: row.createdAt, sentAt: row.sentAt,
    }));
    expect(rows.map((row) => row.source)).toEqual(['broadcast', 'api']);
    expect(comparable[0]).toEqual(comparable[1]);

    await withdrawMarketingConsent(ctx, { email: 'api@example.test', definitionId: definition.id, evidence: { collectedAt: NOW } }, deps);
    const refused = await enqueueAndDispatchMessages(ctx, [{
      to: 'api@example.test', memberId: 'member-2', campaignId: null, source: 'api', consentDefinitionId: definition.id,
      subject: 'No', bodyHtml: '<p>No</p>', data: {},
    }], deps);
    expect(refused).toMatchObject({ ok: true, value: [{ status: 'skipped', reason: 'unsubscribed' }] });
  });

  it('attaches the tenant configuration set independently of engagement tracking', async () => {
    const enabled = await setup();
    await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1',
      source: 'broadcast', consentDefinitionId: definition.id, subject: 'Tracked',
      bodyHtml: '<p>Tracked</p>', data: {},
    }], enabled);
    expect(enabled.ses.sent[0]?.configurationSet).toBe('marketing');

    const disabled = await setup();
    await disabled.sesSettings.upsert('tenant-1', { ...settings, trackingEnabled: false });
    await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1',
      source: 'broadcast', consentDefinitionId: definition.id, subject: 'Private',
      bodyHtml: '<p>Private</p>', data: {},
    }], disabled);
    expect(disabled.ses.sent[0]?.configurationSet).toBe('marketing');
  });

  it('I1 refuses broadcast and API messages with the same machine-readable reason matrix', async () => {
    const cases: Array<{ reason: 'suppressed' | 'unsubscribed' | 'pending_confirmation' | 'not_consented'; prepare(deps: Awaited<ReturnType<typeof setup>>, emails: string[]): Promise<void> }> = [
      { reason: 'suppressed', prepare: async (deps, emails) => { for (const email of emails) await addManualSuppression(ctx, { email, sourceRef: 'staff-1' }, deps); } },
      { reason: 'unsubscribed', prepare: async (deps, emails) => { for (const email of emails) await withdrawMarketingConsent(ctx, { email, definitionId: definition.id, evidence: { collectedAt: NOW } }, deps); } },
      { reason: 'pending_confirmation', prepare: async (deps, emails) => { for (const email of emails) await deps.consents.record('tenant-1', consent(email, 'granted', `pending-${email}`)); } },
      { reason: 'not_consented', prepare: async () => undefined },
    ];
    for (const item of cases) {
      const emails = [`broadcast-${item.reason}@example.test`, `api-${item.reason}@example.test`];
      const deps = await setup(item.reason === 'not_consented' ? [] : emails);
      await item.prepare(deps, emails);
      const result = await enqueueAndDispatchMessages(ctx, [
        { to: emails[0] ?? '', memberId: 'member-broadcast', campaignId: 'campaign-1', source: 'broadcast', consentDefinitionId: definition.id, subject: 'No', bodyHtml: '<p>No</p>', data: {} },
        { to: emails[1] ?? '', memberId: 'member-api', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'No', bodyHtml: '<p>No</p>', data: {} },
      ], deps);
      expect(result).toMatchObject({ ok: true, value: [{ status: 'skipped', reason: item.reason }, { status: 'skipped', reason: item.reason }] });
      expect(deps.ses.sent).toHaveLength(0);
    }
  });

  it('M28 sends every API drip step sharing a campaign when idempotency keys differ', async () => {
    const deps = await setup();
    const results = [];
    for (const idempotencySource of ['drip0-order-1', 'drip3-order-1', 'drip7-order-1']) {
      results.push(await enqueueAndDispatchMessages(ctx, [{
        to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'api',
        consentDefinitionId: definition.id, subject: idempotencySource, bodyHtml: '<p>Drip step</p>',
        data: {}, idempotencySource,
      }], deps));
    }
    expect(results).toMatchObject([
      { ok: true, value: [{ status: 'sent' }] },
      { ok: true, value: [{ status: 'sent' }] },
      { ok: true, value: [{ status: 'sent' }] },
    ]);
    expect(deps.ses.sent).toHaveLength(3);
    expect(await deps.sends.listByCampaign('tenant-1', 'campaign-1')).toHaveLength(3);
  });

  it('M32 composes campaign content through the tenant layout content slot', async () => {
    const deps = await setup();
    await deps.layouts.create('tenant-1', {
      id: 'layout-1', tenantId: 'tenant-1', name: 'Branded',
      bodyHtml: '<html><body><header>{{tenant.name}}</header><main>{{{content}}}</main></body></html>',
      createdAt: NOW, updatedAt: NOW,
    });
    const result = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'broadcast',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Campaign content</p>',
      layoutId: 'layout-1', data: {},
    }], deps);
    expect(result).toMatchObject({ ok: true, value: [{ status: 'sent' }] });
    expect(deps.ses.sent[0]?.html).toContain('<header>Tenant</header><main><p>Campaign content</p>');
    expect(deps.ses.sent[0]?.html).toContain('</footer></body></html>');
  });

  it('uses the consent footer label when present and falls back to consent wording otherwise', async () => {
    const labelled = await setup();
    await changeConsentDefinition(labelled.definitions, 'tenant-1', definition.id, { footerLabel: 'Newsletter updates' });
    const labelledResult = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'api',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Hello</p>', data: {},
    }], labelled);
    expect(labelledResult).toMatchObject({ ok: true, value: [{ status: 'sent' }] });
    expect((await testSendCampaignToSelf(ctx, { campaignId: 'campaign-1' }, withWorkspaceEmailTransport(labelled))).ok).toBe(true);
    for (const sent of labelled.ses.sent) {
      expect(sent.html).toContain('You receive this message based on your consent: “Newsletter updates”.');
      expect(sent.text).toContain('You receive this message based on your consent: “Newsletter updates”.');
      expect(sent.html).not.toContain(version.label);
      expect(sent.text).not.toContain(version.label);
    }

    const fallback = await setup();
    const fallbackResult = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'api',
      consentDefinitionId: definition.id, subject: 'Hello', bodyHtml: '<p>Hello</p>', data: {},
    }], fallback);
    expect(fallbackResult).toMatchObject({ ok: true, value: [{ status: 'sent' }] });
    expect(fallback.ses.sent[0]?.html).toContain(`You receive this message based on your consent: “${version.label}”.`);
    expect(fallback.ses.sent[0]?.text).toContain(`You receive this message based on your consent: “${version.label}”.`);
  });

  it('I2 and I3 re-check eligibility after fetch and again after claim', async () => {
    const deps = await setup(['first@example.test', 'later@example.test']);
    deps.audience.afterFetch = async (rows) => {
      const later = rows.find((row) => row.email === 'later@example.test');
      if (later) await addManualSuppression(ctx, { email: later.email, sourceRef: 'staff-1' }, deps);
    };
    deps.sends.afterClaim = async (send) => {
      if (send.email === 'first@example.test') {
        await withdrawMarketingConsent(ctx, { email: send.email, definitionId: definition.id, evidence: { collectedAt: NOW } }, deps);
      }
    };
    const result = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-1', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    expect(result).toMatchObject({ ok: true, value: { sent: 0, skipped: 2 } });
    expect((await deps.sends.listByCampaign('tenant-1', 'campaign-1')).map((row) => row.skipReason).sort())
      .toEqual(['suppressed', 'unsubscribed']);
    const withdrawn = (await deps.sends.listByCampaign('tenant-1', 'campaign-1'))
      .find((send) => send.email === 'first@example.test');
    expect(withdrawn).toBeDefined();
    expect((await deps.events.listByRef('tenant-1', 'marketing', withdrawn?.id ?? '')).map((event) => event.type))
      .toEqual(['queued', 'claimed', 'skipped']);
  });

  it('I2 skips a recipient changed between keyset batches and records the reason', async () => {
    const deps = await setup(['first@example.test', 'later@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 2 });
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'first', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    await addManualSuppression(ctx, { email: 'later@example.test', sourceRef: 'staff-1' }, deps);
    const current = await deps.campaigns.findById('tenant-1', 'campaign-1');
    if (current === null) throw new Error('Campaign fixture is missing');
    deps.campaigns.replaceStored({ ...current, lockedUntil: null });
    deps.throttle = new InMemoryMarketingThrottleRepository();
    const second = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'second', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    expect(second).toMatchObject({ ok: true, value: { skipped: 1 } });
    expect(await deps.sends.listByCampaign('tenant-1', 'campaign-1')).toMatchObject([
      { email: 'first@example.test', status: 'sent' },
      { email: 'later@example.test', status: 'skipped', skipReason: 'suppressed' },
    ]);
  });

  it('I4 deduplicates replayed ticks including a stale cursor after a successful send', async () => {
    const deps = await setup();
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-1', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    deps.campaigns.replaceStored(campaign({ lockedUntil: null, cursorMemberId: null }));
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-2', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    expect(deps.ses.sent).toHaveLength(1);
  });

  it('I5 permits one concurrent lease holder and allows stealing an expired lease', async () => {
    const deps = await setup();
    const [first, second] = await Promise.all([
      campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'one', tickSeconds: 2 }, withWorkspaceEmailTransport(deps)),
      campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'two', tickSeconds: 2 }, withWorkspaceEmailTransport(deps)),
    ]);
    expect([first, second].filter((result) => result.ok && result.value.leased)).toHaveLength(1);
    deps.campaigns.replaceStored(campaign({ lockedUntil: '1998-07-22T09:59:59.000Z' }));
    await expect(campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'three', tickSeconds: 2 }, withWorkspaceEmailTransport(deps)))
      .resolves.toMatchObject({ ok: true, value: { leased: true } });
  });

  it('I6 claims idempotency before execution, releases 4xx, retains 5xx, and sweeps TTL', async () => {
    const repository = new InMemoryAutomationIdempotencyRepository();
    const input = { key: 'same-key', method: 'POST', path: '/api/m2m/marketing/messages', requestHash: 'hash', ttlSeconds: 60 };
    const [first, duplicate] = await Promise.all([
      claimIdempotencyKey(ctx, input, { repository, ids, clock }),
      claimIdempotencyKey(ctx, input, { repository, ids, clock }),
    ]);
    expect([first, duplicate].filter((result) => result.ok)).toHaveLength(1);
    expect([first, duplicate].find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: 'conflict', details: { requestMethod: 'POST' } } });
    await completeIdempotentRequest(ctx, { key: input.key, status: 400 }, { repository });
    expect((await claimIdempotencyKey(ctx, input, { repository, ids, clock })).ok).toBe(true);
    await completeIdempotentRequest(ctx, { key: input.key, status: 500 }, { repository });
    expect((await claimIdempotencyKey(ctx, input, { repository, ids, clock })).ok).toBe(false);
    expect(await repository.sweepExpired('1998-07-22T10:01:01.000Z')).toBe(1);
  });

  it('I7 auto-pauses after consecutive rejected sends and can resume from its cursor', async () => {
    const deps = await setup(['one@example.test', 'two@example.test', 'three@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 3 });
    deps.ses.result = err({ kind: 'rejected', detail: 'bad SES key' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      deps.throttle = new InMemoryMarketingThrottleRepository();
      const current = await deps.campaigns.findById('tenant-1', 'campaign-1');
      if (current === null) throw new Error('Campaign fixture is missing');
      deps.campaigns.replaceStored({ ...current, lockedUntil: null });
      await campaignTick(ctx, { campaignId: 'campaign-1', workerId: `worker-${String(attempt)}`, tickSeconds: 2, errorThreshold: 3 }, withWorkspaceEmailTransport(deps));
    }
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'paused', pausedReason: 'bad SES key' });
    expect((await pauseCampaign(ctx, { campaignId: 'campaign-1', resume: true }, deps)).ok).toBe(true);
  });

  it('pauses at once with a typed reason when SES rejects the credentials and keeps the send pending', async () => {
    const deps = await setup(['one@example.test', 'two@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 2 });
    deps.ses.result = err({ kind: 'blocked', cause: 'auth', detail: 'The security token included in the request is invalid' });
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2, errorThreshold: 99 }, withWorkspaceEmailTransport(deps));
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'paused', pausedReason: 'ses_blocked:auth', failed: 0 });
    expect(deps.ses.sent).toHaveLength(1);
    expect((await deps.sends.listByCampaign('tenant-1', 'campaign-1')).map((send) => send.status)).toEqual(['pending']);
  });

  it('counts an unconfirmed acceptance as an error and pauses with the acceptance reason at the threshold', async () => {
    const deps = await setup(['one@example.test', 'two@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 2 });
    deps.ses.result = err({ kind: 'ambiguous', cause: 'timeout', detail: 'Request timed out' });
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2, errorThreshold: 1 }, withWorkspaceEmailTransport(deps));
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'paused', pausedReason: 'ses_acceptance_uncertain', failed: 0, errorCount: 1 });
  });

  it('pauses a running campaign before sending when critical reputation auto-pause is enabled', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, autoPauseOnCritical: true });
    for (let index = 0; index < 100; index += 1) {
      const sentAt = '1998-07-21T10:00:00.000Z';
      await deps.sends.claimRecipient('tenant-1', {
        id: `reputation-send-${String(index)}`, runId: null, tenantId: 'tenant-1',
        campaignId: null, source: 'api', memberId: null,
        email: `reputation-${String(index)}@example.test`, subject: 'Reputation',
        consentRowId: 'consent-reputation', unsubscribeTokenId: null, status: 'sent',
        skipReason: null, sesMessageId: `ses-reputation-${String(index)}`,
        deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null,
        renderedBodyPurgedAt: null, createdAt: sentAt, sentAt,
      });
    }
    for (let index = 0; index < 10; index += 1) {
      const occurredAt = '1998-07-21T11:00:00.000Z';
      await deps.events.append('tenant-1', emailEventSchema.parse({
        id: `bounce-reputation-${String(index)}`,
        tenantId: 'tenant-1',
        mailKind: 'marketing',
        refId: `reputation-send-${String(index)}`,
        type: 'bounced',
        occurredAt,
        createdAt: occurredAt,
        meta: { classification: 'hard', rawProviderPayload: {} },
      }));
    }

    const result = await campaignTick(ctx, {
      campaignId: 'campaign-1',
      workerId: 'reputation-worker',
      tickSeconds: 2,
    }, withWorkspaceEmailTransport(deps));

    expect(result).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(deps.ses.sent).toHaveLength(0);
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({
      status: 'paused',
      pausedReason: 'Broadcasts paused automatically: critical email reputation threshold exceeded',
      lockedUntil: null,
      lockedBy: null,
    });
  });

  it('keeps a campaign cancelled during the reputation check and releases the tick lease', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, autoPauseOnCritical: true });
    vi.spyOn(deps.events, 'reputationCounts').mockImplementation(async () => {
      const leased = await deps.campaigns.findById('tenant-1', 'campaign-1');
      if (leased === null) throw new Error('The leased campaign is missing');
      deps.campaigns.replaceStored({ ...leased, status: 'cancelled' });
      return { sends: 1_000, hardBounces: 500, complaints: 0 };
    });

    const result = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'reputation-worker', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));

    expect(result).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'cancelled', pausedReason: null, lockedUntil: null, lockedBy: null });
  });

  it('I7 resets the consecutive error count after a successful send', async () => {
    const deps = await setup(['one@example.test', 'two@example.test', 'three@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 3 });
    deps.ses.result = err({ kind: 'rejected', detail: 'bad SES key' });
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'one', tickSeconds: 2, errorThreshold: 2 }, withWorkspaceEmailTransport(deps));
    let current = await deps.campaigns.findById('tenant-1', 'campaign-1');
    if (current === null) throw new Error('Campaign fixture is missing');
    deps.ses.result = ok({ messageId: 'recovered' });
    deps.campaigns.replaceStored({ ...current, lockedUntil: null });
    deps.throttle = new InMemoryMarketingThrottleRepository();
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'two', tickSeconds: 2, errorThreshold: 2 }, withWorkspaceEmailTransport(deps));
    current = await deps.campaigns.findById('tenant-1', 'campaign-1');
    expect(current).toMatchObject({ status: 'running', errorCount: 0, pausedReason: null });
    if (current === null) throw new Error('Campaign fixture is missing');
    deps.ses.result = err({ kind: 'rejected', detail: 'bad SES key' });
    deps.campaigns.replaceStored({ ...current, lockedUntil: null });
    deps.throttle = new InMemoryMarketingThrottleRepository();
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'three', tickSeconds: 2, errorThreshold: 2 }, withWorkspaceEmailTransport(deps));
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'running', errorCount: 1 });
  });

  it('I8 finalizes when all claimed rows are terminal, including failures', async () => {
    const deps = await setup();
    deps.ses.result = err({ kind: 'rejected', detail: 'bad SES key' });
    await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2, errorThreshold: 99 }, withWorkspaceEmailTransport(deps));
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'finished', sent: 0, failed: 1, finishedAt: NOW });
  });

  it('I8 finishes a due campaign with an empty audience', async () => {
    const deps = await setup([]);
    deps.campaigns.replaceStored(campaign({ status: 'scheduled', sendAt: NOW, snapshotMaxMemberId: null, toSend: 0, startedAt: null }));
    expect(await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2 }, withWorkspaceEmailTransport(deps))).toMatchObject({ ok: true, value: { leased: true } });
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toMatchObject({ status: 'finished', startedAt: NOW, finishedAt: NOW });
  });

  it('I9 correlates verified SES events and reports missing correlation', async () => {
    const deps = await setup();
    await enqueueAndDispatchMessages(ctx, [{ to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'broadcast', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    const topicArn = 'arn:topic:tenant-1';
    const emailHmac = deps.hmac.compute('tenant-1', 'member@example.test');
    await deps.suppressions.record('tenant-1', {
      id: 'unsubscribe-before-bounce',
      tenantId: 'tenant-1',
      email: 'member@example.test',
      emailHmac,
      reason: 'unsubscribe_global',
      sourceRef: null,
      meta: null,
      createdAt: NOW,
      liftedAt: null,
      liftedBy: null,
    });
    const hard = await applyVerifiedSesEvent(ctx, {
      topicArn,
      messageId: 'fake-ses-message',
      kind: 'bounce',
      bounceType: 'Permanent',
      bounceSubType: 'General',
      status: null,
      diagnosticCode: null,
      action: null,
      occurredAt: NOW,
      raw: { event: 1 },
      recipient: 'member@example.test',
    }, deps);
    expect(hard).toEqual(ok({ kind: 'applied' }));
    const send = await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message');
    expect((await deps.events.listByRef('tenant-1', 'marketing', send?.id ?? '')).map((item) => item.type))
      .toEqual(['queued', 'claimed', 'rendered', 'claimed', 'accepted', 'bounced', 'suppressed_written']);
    expect(await deps.suppressions.findActive('tenant-1', emailHmac)).toMatchObject({ reason: 'hard_bounce' });
    const missing = await applyVerifiedSesEvent(ctx, { topicArn, messageId: 'unknown', kind: 'complaint', occurredAt: NOW, raw: {} }, deps);
    expect(missing).toEqual(ok({ kind: 'awaiting_correlation' }));
    const mismatch = await applyVerifiedSesEvent(ctx, { topicArn: 'wrong', messageId: 'unknown', kind: 'complaint', occurredAt: NOW, raw: {} }, deps);
    expect(mismatch).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('I9 records soft and unresolved bounces without suppression and complaints permanently suppress', async () => {
    const deps = await setup(['soft@example.test', 'unresolved@example.test', 'complaint@example.test']);
    await enqueueAndDispatchMessages(ctx, [{ to: 'soft@example.test', memberId: 'member-1', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    await enqueueAndDispatchMessages(ctx, [{ to: 'unresolved@example.test', memberId: 'member-2', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    await enqueueAndDispatchMessages(ctx, [{ to: 'complaint@example.test', memberId: 'member-2', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn: settings.snsTopicArn ?? '',
      messageId: 'fake-ses-message',
      kind: 'bounce',
      bounceType: 'Transient',
      bounceSubType: 'MailboxFull',
      status: '4.2.2',
      diagnosticCode: null,
      action: 'failed',
      occurredAt: NOW,
      raw: {},
    }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await deps.suppressions.isSuppressed('tenant-1', deps.hmac.compute('tenant-1', 'soft@example.test'))).toBe(false);
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn: settings.snsTopicArn ?? '',
      messageId: 'fake-ses-message-2',
      kind: 'bounce',
      bounceType: 'Undetermined',
      bounceSubType: 'Undetermined',
      status: '5.0.0',
      diagnosticCode: 'smtp; 250 automated response',
      action: 'failed',
      occurredAt: NOW,
      raw: {},
    }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await deps.suppressions.isSuppressed('tenant-1', deps.hmac.compute('tenant-1', 'unresolved@example.test'))).toBe(false);
    expect(await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message-2'))
      .toMatchObject({ deliveryStatus: null, deliveryOccurredAt: null });
    const unresolvedSend = await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message-2');
    expect((await deps.events.listByRef('tenant-1', 'marketing', unresolvedSend?.id ?? '')).at(-1))
      .toMatchObject({ type: 'bounced', meta: { classification: 'unresolved' } });
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn: settings.snsTopicArn ?? '',
      messageId: 'fake-ses-message-2',
      kind: 'delivery',
      occurredAt: NOW,
      raw: {},
    }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message-2'))
      .toMatchObject({ deliveryStatus: 'delivered', deliveryOccurredAt: NOW });
    expect(await applyVerifiedSesEvent(ctx, { topicArn: settings.snsTopicArn ?? '', messageId: 'fake-ses-message-3', kind: 'complaint', occurredAt: NOW, raw: { mail: { destination: ['complaint@example.test'] } } }, deps)).toEqual(ok({ kind: 'applied' }));
    const complaint = await deps.suppressions.findActive('tenant-1', deps.hmac.compute('tenant-1', 'complaint@example.test'));
    expect(complaint).toMatchObject({ reason: 'complaint' });
    expect(await liftMarketingSuppression(ctx, { suppressionId: complaint?.id ?? '', actorId: 'staff-1' }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('records a complaint with multiple destinations without suppressing the live recipient', async () => {
    const deps = await setup();
    const tenantId = 'tenant-1';
    const email = 'member@example.test';
    const messageId = 'fake-ses-message';
    await enqueueAndDispatchMessages(ctx, [{ to: email, memberId: 'member-1', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn: settings.snsTopicArn ?? '', messageId, kind: 'complaint', occurredAt: NOW,
      raw: { mail: { destination: [email, 'other@example.test'] } },
    }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await deps.sends.correlateBySesMessageId(tenantId, messageId)).toMatchObject({ email, deliveryStatus: 'complained' });
    expect(await deps.suppressions.findActive(tenantId, deps.hmac.compute(tenantId, email))).toBeNull();
  });

  it('I9 records successful SES delivery by MessageId without suppression', async () => {
    const deps = await setup();
    await enqueueAndDispatchMessages(ctx, [{ to: 'member@example.test', memberId: 'member-1', campaignId: null, source: 'api', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    expect(await applyVerifiedSesEvent(ctx, { topicArn: settings.snsTopicArn ?? '', messageId: 'fake-ses-message', kind: 'delivery', occurredAt: NOW, raw: {} }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message')).toMatchObject({ deliveryStatus: 'delivered', deliveryOccurredAt: NOW });
    expect(await deps.suppressions.isSuppressed('tenant-1', deps.hmac.compute('tenant-1', 'member@example.test'))).toBe(false);
  });

  it('records SES opens and clicks on the correlated marketing send', async () => {
    const deps = await setup();
    await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1',
      source: 'broadcast', consentDefinitionId: definition.id, subject: 'Hi',
      bodyHtml: '<p>Hi</p>', data: {},
    }], deps);
    const topicArn = settings.snsTopicArn ?? '';
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn, messageId: 'fake-ses-message', kind: 'open',
      occurredAt: NOW, raw: { open: { ipAddress: '192.0.2.1', userAgent: 'Engagement test agent' } },
    }, deps)).toEqual(ok({ kind: 'applied' }));
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn, messageId: 'fake-ses-message', kind: 'click',
      linkUrl: 'https://tenant.test/offer', occurredAt: NOW,
      raw: { click: { link: 'https://tenant.test/offer', ipAddress: '192.0.2.1', userAgent: 'Engagement test agent' } },
    }, deps)).toEqual(ok({ kind: 'applied' }));
    const send = await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message');
    const engagement = (await deps.events.listByRef('tenant-1', 'marketing', send?.id ?? '')).slice(-2);
    expect(engagement.map(({ type, meta }) => ({ type, meta }))).toEqual([
      { type: 'opened', meta: {} },
      { type: 'clicked', meta: { linkUrl: 'https://tenant.test/offer' } },
    ]);
    expect(engagement[0]?.meta).not.toHaveProperty('rawProviderPayload');
    expect(JSON.stringify(engagement)).not.toContain('192.0.2.1');
    expect(JSON.stringify(engagement)).not.toContain('Engagement test agent');
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn, messageId: 'unknown', kind: 'open', occurredAt: NOW, raw: {},
    }, deps)).toEqual(ok({ kind: 'awaiting_correlation' }));
  });

  it('ignores SES opens and clicks when tenant engagement tracking is disabled', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, trackingEnabled: false });
    await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1',
      source: 'broadcast', consentDefinitionId: definition.id, subject: 'Hi',
      bodyHtml: '<p>Hi</p>', data: {},
    }], deps);
    const topicArn = settings.snsTopicArn ?? '';
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn, messageId: 'fake-ses-message', kind: 'open',
      occurredAt: NOW, raw: { open: { ipAddress: '192.0.2.1' } },
    }, deps)).toEqual(ok({ kind: 'ignored', reason: 'Engagement tracking is disabled' }));
    expect(await applyVerifiedSesEvent(ctx, {
      topicArn, messageId: 'fake-ses-message', kind: 'click',
      linkUrl: 'https://tenant.test/offer', occurredAt: NOW,
      raw: { click: { link: 'https://tenant.test/offer' } },
    }, deps)).toEqual(ok({ kind: 'ignored', reason: 'Engagement tracking is disabled' }));
    const send = await deps.sends.correlateBySesMessageId('tenant-1', 'fake-ses-message');
    expect((await deps.events.listByRef('tenant-1', 'marketing', send?.id ?? ''))
      .filter((event) => event.type === 'opened' || event.type === 'clicked')).toEqual([]);
  });

  it.each([
    {
      name: 'hard bounce',
      kind: 'bounce',
      bounceType: 'Permanent',
      status: '5.1.1',
      eventType: 'bounced',
      deliveryStatus: 'bounced',
      suppressionReason: 'hard_bounce',
    },
    {
      name: 'soft bounce',
      kind: 'bounce',
      bounceType: 'Transient',
      status: '4.2.2',
      eventType: 'bounced',
      deliveryStatus: 'bounced',
      suppressionReason: null,
    },
    {
      name: 'unresolved bounce',
      kind: 'bounce',
      bounceType: 'Undetermined',
      status: '5.0.0',
      eventType: 'bounced',
      deliveryStatus: null,
      suppressionReason: null,
    },
    {
      name: 'complaint',
      kind: 'complaint',
      eventType: 'complained',
      deliveryStatus: 'complained',
      suppressionReason: 'complaint',
    },
  ] as const)(
    'correlates a transactional SNS $name',
    async (input) => {
    const deps = await setup();
    await deps.outbox.enqueue({ owner: { memberId: null, contactId: null },
      id: 'outbox-transactional',
      tenantId: 'tenant-1',
      to: 'transactional@example.test',
      payload: {
        kind: 'magic-link',
        language: 'en',
        tenantName: 'Tenant',
        url: 'https://tenant.test/sign-in',
      },
      now: NOW,
    });
    await dispatchEmailBatch({
      emailOutbox: deps.outbox,
      events: deps.events,
      email: { send: async () => ok({ messageId: 'transactional-ses-id', transport: 'platform' as const }) },
      clock,
      logger: { error: () => undefined },
      batchSize: 1,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ids: deps.ids,
      runs: deps.runs,
      trigger: 'manual',
    });

      const common = {
        topicArn: settings.snsTopicArn ?? '',
        messageId: 'transactional-ses-id',
        occurredAt: NOW,
        raw: { event: input.name, mail: { destination: ['transactional@example.test'] } },
      };
      const applied =
        input.kind === 'bounce'
          ? await applyVerifiedSesEvent(
              ctx,
              {
                ...common,
                kind: 'bounce',
                bounceType: input.bounceType,
                bounceSubType: null,
                status: input.status,
                diagnosticCode: null,
                action: null,
              },
              deps,
            )
          : await applyVerifiedSesEvent(
              ctx,
              { ...common, kind: 'complaint' },
              deps,
            );
      expect(applied).toEqual(ok({ kind: 'applied' }));
    expect(await deps.suppressions.isSuppressed(
      'tenant-1',
      deps.hmac.compute('tenant-1', 'transactional@example.test'),
      )).toBe(input.suppressionReason !== null);
      const events = await deps.events.listByRef(
      'tenant-1',
      'transactional',
      'outbox-transactional',
      );
      expect(events.map((event) => event.type)).toEqual([
      'queued',
      'claimed',
      'rendered',
      'accepted',
        input.eventType,
        ...(input.suppressionReason === null ? [] : ['suppressed_written']),
      ]);
      if (input.suppressionReason !== null) {
        expect(events.at(-1)).toMatchObject({
          mailKind: 'transactional',
          type: 'suppressed_written',
          meta: { reason: input.suppressionReason },
        });
      }
    expect(await deps.outbox.correlateBySesMessageId?.('tenant-1', 'transactional-ses-id'))
        .toMatchObject({
          deliveryStatus: input.deliveryStatus,
          deliveryOccurredAt: input.deliveryStatus === null ? null : NOW,
        });
      if (input.deliveryStatus === null) {
        expect(await applyVerifiedSesEvent(ctx, {
          ...common,
          kind: 'delivery',
        }, deps)).toEqual(ok({ kind: 'applied' }));
        expect(await deps.outbox.correlateBySesMessageId?.('tenant-1', 'transactional-ses-id'))
          .toMatchObject({ deliveryStatus: 'delivered', deliveryOccurredAt: NOW });
      }
    },
  );

  it('I10 erasure atomically keeps an HMAC tombstone, pseudonymizes sends, and preserves counters', async () => {
    const deps = await setup();
    await enqueueAndDispatchMessages(ctx, [{ to: 'member@example.test', memberId: 'member-1', campaignId: 'campaign-1', source: 'broadcast', consentDefinitionId: definition.id, subject: 'Hi', bodyHtml: '<p>Hi</p>', data: {} }], deps);
    const before = await deps.campaigns.findById('tenant-1', 'campaign-1');
    const memberErasure = {
      pseudonymize: async (tenantId: string, input: { memberId: string; tombstoneEmail: string }) => {
        await deps.sends.pseudonymizeMember(tenantId, { memberId: input.memberId, email: member.email, tombstoneEmail: input.tombstoneEmail });
        await deps.suppressions.record(tenantId, { id: ids.nextId(), tenantId, email: null, emailHmac: deps.hmac.compute(tenantId, member.email), reason: 'erasure', sourceRef: input.memberId, meta: null, createdAt: NOW, liftedAt: null, liftedBy: null });
        return {
          alreadyDeleted: false,
          authUserErased: true,
          deletedTeamInvitations: 0,
          erasureRequestId: null,
          avatarUrl: null,
          closedSubscriptions: [],
        };
      },
    };
    const member = { id: 'member-1', tenantId: 'tenant-1', userId: 'user-1', email: 'member@example.test', displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: NOW, deletedAt: null, bannedAt: null, bannedReason: null, bannedByUserId: null, dmOptOutAt: null };
    const members = {
      findById: async () => member, findByEmail: async () => member, listWithProductIds: async () => [],
      create: async () => undefined, updateEmail: async () => member, updateDisplayName: async () => member, updateLanguage: async () => member, updateVideoAutoplay: async () => member, updateDmOptOut: async () => member, setBanned: async () => null,
    };
    const erased = await removeMember(ctx, { memberId: 'member-1' }, {
      members,
      memberErasure,
      clock,
      ids,
      subscriptions: {
        findById: async () => null,
        findByProviderSubscriptionId: async () => null,
        listKnownProviderSubscriptionIds: async () => [],
        listForMember: async () => [],
        create: async () => undefined,
        update: async () => null,
        countActive: async () => 0,
      },
      payment: {
        test: async () => ok({ code: 'payment.available', message: 'Payment is available.' }),
        createCheckoutSession: async () => ok({ url: 'https://checkout.test', sessionId: 'cs_1' }),
        expireCheckoutSession: async () => ok({ expired: true }),
        cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
        verifyWebhookEvent: async () =>
          ok({ id: 'evt_1', type: 'ignored', objectId: null, checkoutSession: null }),
      },
      secretResolver: { resolve: async () => err(notFound('Storage is not configured')) },
      storage: {
        putObject: async () => ok(undefined),
        list: async () => ok({ objects: [], continuationToken: null }),
        getObject: async () => ok(new Uint8Array()),
        objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
        probe: async () => ok({ code: 'storage.available', message: 'ok' }),
        copyObject: () => Promise.reject(new Error('copyObject is not used here')),
        digestObject: () => Promise.reject(new Error('digestObject is not used here')),
        probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' as const })),
        presignPut: (input) => ok(input.url),
        presignGet: (input) => ok(input.url),
        delete: async () => ok({ deleted: true }),
        head: async () => ok({ sizeBytes: 0 }),
        healthcheck: async () => ok({ healthy: true }),
        test: async () => ok({ code: 'storage.available', message: 'ok' }),
      },
      logger: { error: () => undefined },
    });
    expect(erased.ok).toBe(true);
    expect(await deps.campaigns.findById('tenant-1', 'campaign-1')).toEqual(before);
    expect(await deps.consents.listByEmail('tenant-1', 'member@example.test')).toHaveLength(1);
    expect(await deps.sends.listByCampaign('tenant-1', 'campaign-1')).toMatchObject([{ memberId: null, email: 'deleted-member-1@anonymized.invalid' }]);
  });

  it('I11 records explicit DOI evidence, queues transactional confirmation, confirms, and purges stale pending', async () => {
    const deps = await setup([]);
    expect(await recordMarketingConsent(ctx, { email: 'implicit@example.test', memberId: null, definitionId: definition.id, evidence: { collectedAt: NOW }, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    const recorded = await recordMarketingConsent(ctx, { email: 'new@example.test', memberId: null, definitionId: definition.id, evidence: { collectedAt: NOW, proofRef: 'form-1' }, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, deps);
    expect(recorded).toMatchObject({ ok: true, value: { state: 'pending_confirmation' } });
    expect(deps.outbox.items).toMatchObject([{ payload: { kind: 'marketing-consent-confirmation' } }]);
    expect(JSON.stringify(deps.outbox.items[0])).not.toContain('List-Unsubscribe');
    const confirmationToken = deps.confirmations.rows[0]?.token ?? '';
    expect((await confirmMarketingConsent(ctx, { token: confirmationToken, evidence: { collectedAt: NOW, ip: '127.0.0.1' } }, deps)).ok).toBe(true);
    expect((await confirmMarketingConsent(ctx, { token: confirmationToken, evidence: { collectedAt: NOW } }, deps)).ok).toBe(true);
    expect(await getMarketingEligibility(ctx, { email: 'new@example.test', definitionId: definition.id }, deps)).toMatchObject({ ok: true, value: { eligible: true } });
    const oldEvidence = { collectedAt: '1998-06-01T00:00:00.000Z', proofRef: 'form-stale' };
    for (const [email, storedAt] of [['stale@example.test', '1998-06-30T23:59:59.999Z'], ['imported@example.test', NOW]] as const) {
      expect(await recordMarketingConsent(ctx, { email, memberId: null, definitionId: definition.id, evidence: oldEvidence, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, { ...deps, clock: { nowIso: () => storedAt } })).toMatchObject({ ok: true });
    }
    const directDefinition = { ...definition, id: 'definition-direct', key: 'direct', doubleOptIn: false };
    await deps.definitions.create('tenant-1', directDefinition, { ...version, id: 'version-direct', definitionId: directDefinition.id });
    await deps.consents.record('tenant-1', { ...consent('direct@example.test', 'granted', 'direct-grant'), definitionId: directDefinition.id, occurredAt: '1998-06-01T00:00:00.000Z' });
    await deps.confirmations.create('tenant-1', { id: 'expired-token', tenantId: 'tenant-1', token: 'expired_token_1234567890123456', marketingConsentRowId: recorded.ok ? recorded.value.consent.id : '', createdAt: '1998-07-20T00:00:00.000Z', expiresAt: '1998-07-21T00:00:00.000Z', usedAt: null });
    expect(await confirmMarketingConsent(ctx, { token: 'expired_token_1234567890123456', evidence: { collectedAt: NOW } }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await runMarketingRetentionJobs(ctx, {
      pendingOlderThan: '1998-07-01T00:00:00.000Z',
      renderedBodiesOlderThan: NOW,
      rawSnsInboxOlderThan: NOW,
      idempotencyNow: NOW,
    }, { ...deps, idempotency: new InMemoryAutomationIdempotencyRepository() })).toMatchObject({
      ok: true,
      value: { pendingConsentsPurged: 1 },
    });
    expect(await deps.consents.listByEmail('tenant-1', 'direct@example.test')).toHaveLength(1);
    expect(await deps.consents.listByEmail('tenant-1', 'stale@example.test')).toEqual([]);
    expect(await deps.consents.listByEmail('tenant-1', 'imported@example.test')).toMatchObject([{ evidence: oldEvidence, occurredAt: oldEvidence.collectedAt }]);
  });

  it.each([undefined, '1998-07-01T00:00:00.000Z'])('purges engagement only with an explicit cutoff (%s) and always scrubs payloads', async (engagementOlderThan) => {
    const deps = await setup([]);
    for (const [id, type, occurredAt] of [
      ['old-open', 'opened', '1998-06-01T00:00:00.000Z'],
      ['old-click', 'clicked', '1998-06-01T00:00:00.000Z'],
      ['old-delivery', 'delivered', '1998-06-01T00:00:00.000Z'],
      ['boundary-open', 'opened', '1998-07-01T00:00:00.000Z'],
    ]) {
      await deps.events.append('tenant-1', emailEventSchema.parse({
        id, tenantId: 'tenant-1', mailKind: 'marketing', refId: 'retention-send',
        type, occurredAt, createdAt: occurredAt, meta: {
          rawProviderPayload: { retained: true },
          ...(type === 'clicked' ? { linkUrl: 'https://example.test/offer' } : {}),
        },
      }));
    }
    const purge = vi.spyOn(deps.events, 'purgeEngagement');
    const result = await runMarketingRetentionJobs(ctx, {
      pendingOlderThan: NOW, renderedBodiesOlderThan: NOW, rawSnsInboxOlderThan: NOW, idempotencyNow: NOW,
      ...(engagementOlderThan === undefined ? {} : { engagementOlderThan }),
    }, { ...deps, idempotency: new InMemoryAutomationIdempotencyRepository() });
    expect(result).toMatchObject({ ok: true, value: {
      engagementEventsPurged: engagementOlderThan === undefined ? 0 : 2,
      engagementPayloadsScrubbed: 3,
    } });
    if (engagementOlderThan === undefined) expect(purge).not.toHaveBeenCalled();
    else expect(purge).toHaveBeenCalledWith('tenant-1', engagementOlderThan);
    const retained = await deps.events.listByRef('tenant-1', 'marketing', 'retention-send');
    expect(retained.map((row) => row.id)).toEqual(engagementOlderThan === undefined
      ? ['old-open', 'old-click', 'old-delivery', 'boundary-open'] : ['old-delivery', 'boundary-open']);
    expect(retained.filter((row) => row.type === 'opened' || row.type === 'clicked')
      .every((row) => !Object.hasOwn(row.meta ?? {}, 'rawProviderPayload'))).toBe(true);
  });

  it('applies each marketing retention boundary to its own data class', async () => {
    const deps = await setup([]);
    const pending = vi.spyOn(deps.consents, 'purgeStalePending').mockResolvedValue(0);
    const rendered = vi.spyOn(deps.sends, 'ageOutRenderedBodies').mockResolvedValue(0);
    const outbox = vi.spyOn(deps.marketingOutbox, 'purge').mockResolvedValue(0);
    const inbox = vi.spyOn(deps.snsInbox, 'purge').mockResolvedValue(0);
    const idempotency = new InMemoryAutomationIdempotencyRepository();
    const idempotencySweep = vi.spyOn(idempotency, 'sweepExpired').mockResolvedValue(0);
    const boundaries = {
      pendingOlderThan: '1998-06-22T10:00:00.000Z',
      renderedBodiesOlderThan: '1998-07-08T10:00:00.000Z',
      rawSnsInboxOlderThan: '1998-07-15T10:00:00.000Z',
      idempotencyNow: NOW,
    };

    await runMarketingRetentionJobs(ctx, boundaries, { ...deps, idempotency });

    expect(pending).toHaveBeenCalledWith('tenant-1', boundaries.pendingOlderThan, [definition.id], NOW);
    expect(rendered).toHaveBeenCalledWith('tenant-1', boundaries.renderedBodiesOlderThan, NOW);
    expect(outbox).toHaveBeenCalledWith('tenant-1', boundaries.renderedBodiesOlderThan, NOW);
    expect(inbox).toHaveBeenCalledWith('tenant-1', boundaries.rawSnsInboxOlderThan);
    expect(idempotencySweep).toHaveBeenCalledWith(NOW);
  });

  it('sends the double opt-in confirmation in the recipient language, then the tenant default, then English', async () => {
    const fallback = await setup([]);
    await recordMarketingConsent(ctx, { email: 'fallback@example.test', memberId: null, definitionId: definition.id, evidence: { collectedAt: NOW, proofRef: 'form-1' }, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, fallback);
    expect(fallback.outbox.items).toMatchObject([{ payload: { kind: 'marketing-consent-confirmation', language: 'en' } }]);

    const tenantEnglish = await setup([], 'en');
    await recordMarketingConsent(ctx, { email: 'tenant-default@example.test', memberId: null, definitionId: definition.id, evidence: { collectedAt: NOW, proofRef: 'form-1' }, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, tenantEnglish);
    expect(tenantEnglish.outbox.items).toMatchObject([{ payload: { kind: 'marketing-consent-confirmation', language: 'en' } }]);

    memberLanguages.set('member-pref@example.test', 'en');
    const memberPreference = await setup([]);
    await recordMarketingConsent(ctx, { email: 'member-pref@example.test', memberId: null, definitionId: definition.id, evidence: { collectedAt: NOW, proofRef: 'form-1' }, source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm' }, memberPreference);
    expect(memberPreference.outbox.items).toMatchObject([{ payload: { kind: 'marketing-consent-confirmation', language: 'en' } }]);
    memberLanguages.clear();
  });

  it.each(['missing', 'archived', 'required_terms'] as const)('records valid checkout consents after a %s stored definition', async (unavailable) => {
    const deps = await setup([]);
    if (unavailable !== 'missing') {
      await deps.definitions.create('tenant-1', {
        ...definition, id: 'unavailable', key: 'unavailable',
        kind: unavailable === 'required_terms' ? 'required_terms' : 'optional_marketing',
        status: unavailable === 'archived' ? 'archived' : 'active',
      }, { ...version, id: 'unavailable-version', definitionId: 'unavailable' });
    }
    expect(await recordCheckoutMarketingConsents(anonymousCtx, {
      email: 'buyer@example.test', selectedDefinitionIds: ['unavailable', definition.id],
      attachedDefinitionIds: ['unavailable', definition.id], evidence: { collectedAt: NOW, proofRef: 'checkout:example' },
      confirmationBaseUrl: 'https://example.test/marketing/confirm',
    }, deps)).toEqual({ ok: true, value: { recorded: 1, pendingConfirmations: 1 } });
    expect(await deps.consents.listByEmail('tenant-1', 'buyer@example.test')).toMatchObject([{ definitionId: definition.id, source: 'checkout' }]);
  });

  it('records only selected checkout consents with the current wording snapshot and DOI mail', async () => {
    const deps = await setup([]);
    await deps.definitions.update('tenant-1', definition.id, { ...definition, footerLabel: null }, {
      ...version, id: 'version-2', label: 'Current checkout wording',
    });

    const refused = await recordCheckoutMarketingConsents(anonymousCtx, {
      email: 'buyer@example.test',
      selectedDefinitionIds: [],
      attachedDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'product:course-1;order:order-1' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps);
    expect(refused).toEqual({ ok: true, value: { recorded: 0, pendingConfirmations: 0 } });
    expect(await deps.consents.listByEmail('tenant-1', 'buyer@example.test')).toEqual([]);

    const accepted = await recordCheckoutMarketingConsents(anonymousCtx, {
      email: 'buyer@example.test',
      selectedDefinitionIds: [definition.id],
      attachedDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'product:course-1;order:order-1' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps);
    expect(accepted).toEqual({ ok: true, value: { recorded: 1, pendingConfirmations: 1 } });
    expect(await deps.consents.listByEmail('tenant-1', 'buyer@example.test')).toMatchObject([{
      definitionVersion: 2,
      wordingSnapshot: 'Current checkout wording',
      source: 'checkout',
      evidence: { collectedAt: NOW, proofRef: 'product:course-1;order:order-1' },
    }]);
    expect(deps.outbox.items).toMatchObject([{ payload: { kind: 'marketing-consent-confirmation' } }]);

    const repeated = await recordCheckoutMarketingConsents(anonymousCtx, {
      email: 'buyer@example.test',
      selectedDefinitionIds: [definition.id],
      attachedDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'product:course-1;order:order-2' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps);
    expect(repeated).toEqual({ ok: true, value: { recorded: 0, pendingConfirmations: 0 } });
    expect(await deps.consents.listByEmail('tenant-1', 'buyer@example.test')).toHaveLength(1);
    expect(deps.outbox.items).toHaveLength(1);

    const afterTokenExpiry = '1998-07-23T10:00:01.000Z';
    deps.clock = { nowIso: () => afterTokenExpiry };
    const retried = await recordCheckoutMarketingConsents(anonymousCtx, {
      email: 'buyer@example.test',
      selectedDefinitionIds: [definition.id],
      attachedDefinitionIds: [definition.id],
      evidence: { collectedAt: afterTokenExpiry, proofRef: 'product:course-1;order:order-3' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps);
    expect(retried).toEqual({ ok: true, value: { recorded: 1, pendingConfirmations: 1 } });
    expect(deps.outbox.items).toHaveLength(2);
  });

  it('rejects future-dated consent evidence so a later withdrawal cannot be resurrected', async () => {
    const deps = await setup([]);
    const future = await recordMarketingConsent(ctx, {
      email: 'future@example.test', memberId: null, definitionId: definition.id,
      evidence: { collectedAt: '1999-01-01T00:00:00.000Z', proofRef: 'bad-clock' },
      source: 'api', confirmationBaseUrl: 'https://tenant.test/confirm',
    }, deps);
    expect(future).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await deps.consents.listByEmail('tenant-1', 'future@example.test')).toEqual([]);
  });

  it.each([undefined, '1998-06-22T10:00:00.000Z'])('scans all due campaign work and forwards the optional engagement cutoff (%s)', async (engagementOlderThan) => {
    const dispatched: string[] = [];
    const retained: string[] = [];
    const refreshed: string[] = [];
    let checkedBefore = '';
    const runs = new InMemorySchedulerRunRepository();
    const result = await runScheduledMarketingJobs({
      now: NOW,
      ...(engagementOlderThan === undefined ? {} : { engagementOlderThan }),
      pendingOlderThan: '1998-06-22T10:00:00.000Z',
      renderedBodiesOlderThan: '1998-06-22T10:00:00.000Z',
      rawSnsInboxOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerRunsOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerIdleRunsOlderThan: '1998-06-22T10:00:00.000Z',
      sesIdentityRefreshIntervalMs: 6 * 60 * 60 * 1000,
    }, {
      jobs: {
        listRunnableCampaigns: async () => [
          { tenantId: 'tenant-1', campaignId: 'campaign-1' },
          { tenantId: 'tenant-2', campaignId: 'campaign-2' },
        ],
        listRetentionTenantIds: async () => ['tenant-1', 'tenant-3'],
        listSesIdentityRefreshTenantIds: async (value) => {
          checkedBefore = value;
          return ['tenant-2'];
        },
        listSesTenantIds: async () => ['tenant-1', 'tenant-2'],
      },
      runs, ids, clock, logger: { warn: () => {}, error: () => {} },
      maintenanceBackoff: createScheduledMaintenanceBackoff(new InMemorySesMaintenanceBackoffRepository()),
      dispatchCampaign: async (tenantId, campaignId) => {
        dispatched.push(`${tenantId}:${campaignId}`);
        return ok(undefined);
      },
      runRetention: async (tenantId, input) => {
        expect(input.engagementOlderThan).toBe(engagementOlderThan);
        retained.push(tenantId);
        return ok(undefined);
      },
      refreshIdentity: async (tenantId) => {
        refreshed.push(tenantId);
        return ok(undefined);
      },
      runReputationAlerts: async (tenantId) =>
        ok({ sent: tenantId === 'tenant-1' ? 2 : 0 }),
    });
    expect(result).toEqual(ok({
      campaignsDispatched: 2,
      retentionTenantsProcessed: 2,
      identityChecksPerformed: 1,
      reputationAlertsSent: 2,
    }));
    expect(dispatched).toEqual(['tenant-1:campaign-1', 'tenant-2:campaign-2']);
    expect(retained).toEqual(['tenant-1', 'tenant-3']);
    expect(refreshed).toEqual(['tenant-2']);
    expect(checkedBefore).toBe('1998-07-22T04:00:00.000Z');
  });

  it('fails stale scheduler runs when there are no marketing retention tenants', async () => {
    const runs = new InMemorySchedulerRunRepository();
    await runs.start({
      id: 'stuck-outbox-run',
      kind: 'outbox_dispatch',
      trigger: 'cron',
      startedAt: '1998-07-22T08:00:00.000Z',
      finishedAt: null,
      durationMs: null,
      status: 'running',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 0,
        sendsAttempted: 0,
        sent: 0,
        failed: 0,
        skipped: 0,
        reEnqueued: false,
      },
      createdAt: '1998-07-22T08:00:00.000Z',
    });

    const result = await runScheduledMarketingJobs({
      now: NOW,
      pendingOlderThan: '1998-06-22T10:00:00.000Z',
      renderedBodiesOlderThan: '1998-06-22T10:00:00.000Z',
      rawSnsInboxOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerRunsOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerIdleRunsOlderThan: '1998-06-22T10:00:00.000Z',
      sesIdentityRefreshIntervalMs: 6 * 60 * 60 * 1000,
    }, {
      jobs: {
        listRunnableCampaigns: async () => [],
        listRetentionTenantIds: async () => [],
        listSesIdentityRefreshTenantIds: async () => [],
        listSesTenantIds: async () => [],
      },
      runs, ids, clock, logger: { warn: () => {}, error: () => {} },
      maintenanceBackoff: createScheduledMaintenanceBackoff(new InMemorySesMaintenanceBackoffRepository()),
      dispatchCampaign: async () => ok(undefined),
      runRetention: async () => ok(undefined),
      refreshIdentity: async () => ok(undefined),
      runReputationAlerts: async () => ok({ sent: 0 }),
    });

    expect(result).toEqual(ok({
      campaignsDispatched: 0,
      retentionTenantsProcessed: 0,
      identityChecksPerformed: 0,
      reputationAlertsSent: 0,
    }));
    expect(await runs.getWithTenants('stuck-outbox-run')).toMatchObject({
      run: {
        status: 'failed',
        finishedAt: NOW,
        error: 'Scheduler run exceeded its timeout',
      },
    });
  });

  it('continues scheduled campaigns and retention after one tenant job fails', async () => {
    const processed: string[] = [];
    const runs = new InMemorySchedulerRunRepository();
    const result = await runScheduledMarketingJobs({
      now: NOW,
      pendingOlderThan: '1998-06-22T10:00:00.000Z',
      renderedBodiesOlderThan: '1998-06-22T10:00:00.000Z',
      rawSnsInboxOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerRunsOlderThan: '1998-06-22T10:00:00.000Z',
      schedulerIdleRunsOlderThan: '1998-06-22T10:00:00.000Z',
      sesIdentityRefreshIntervalMs: 6 * 60 * 60 * 1000,
    }, {
      jobs: {
        listRunnableCampaigns: async () => [
          { tenantId: 'tenant-1', campaignId: 'campaign-1' },
          { tenantId: 'tenant-2', campaignId: 'campaign-2' },
        ],
        listRetentionTenantIds: async () => ['tenant-1'],
        listSesIdentityRefreshTenantIds: async () => ['tenant-2'],
        listSesTenantIds: async () => ['tenant-1'],
      },
      runs, ids, clock, logger: { warn: () => {}, error: () => {} },
      maintenanceBackoff: createScheduledMaintenanceBackoff(new InMemorySesMaintenanceBackoffRepository()),
      dispatchCampaign: async (tenantId) => {
        processed.push(`campaign:${tenantId}`);
        return tenantId === 'tenant-1' ? err(integrationAuth('bad SES key')) : ok(undefined);
      },
      runRetention: async (tenantId) => {
        processed.push(`retention:${tenantId}`);
        return ok(undefined);
      },
      refreshIdentity: async (tenantId) => {
        processed.push(`identity:${tenantId}`);
        return ok(undefined);
      },
      runReputationAlerts: async (tenantId) => {
        processed.push(`reputation:${tenantId}`);
        return ok({ sent: 0 });
      },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'integration_auth' } });
    expect(processed).toEqual([
      'retention:tenant-1',
      'identity:tenant-2',
      'reputation:tenant-1',
      'campaign:tenant-1',
      'campaign:tenant-2',
    ]);
  });

  it('schedules another tick when a campaign still has recipients after its budgeted batch', async () => {
    const deps = await setup(['first@example.test', 'second@example.test']);
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRatePerSec: 1 });
    deps.campaigns.replaceStored({ ...campaign(), toSend: 2 });
    const result = await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 50 }, withWorkspaceEmailTransport(deps));
    expect(result).toMatchObject({ ok: true, value: { sent: 1 } });
    expect(deps.scheduler.scheduled).toEqual([{
      tenantId: 'tenant-1', campaignId: 'campaign-1', runAt: '1998-07-22T10:00:50.000Z',
    }]);
  });

  it('I11 does not consume a confirmation token when its pending consent row is temporarily unavailable', async () => {
    const deps = await setup([]);
    const token = 'retryable_token_123456789012345';
    await deps.confirmations.create('tenant-1', { id: 'retry-token', tenantId: 'tenant-1', token, marketingConsentRowId: 'late-consent', createdAt: NOW, expiresAt: '1998-07-23T10:00:00.000Z', usedAt: null });
    expect(await confirmMarketingConsent(ctx, { token, evidence: { collectedAt: NOW } }, deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    await deps.consents.record('tenant-1', consent('late@example.test', 'granted', 'late-consent'));
    expect(await confirmMarketingConsent(ctx, { token, evidence: { collectedAt: NOW } }, deps)).toMatchObject({ ok: true, value: { consent: { status: 'confirmed' } } });
  });

  it('I12 allocates reduced capacity without starving marketing for transactional work', async () => {
    const deps = await setup();
    deps.outbox.items.push({
      id: 'transactional-1',
      nextAttemptAt: NOW,
      tenantId: 'tenant-1',
      to: 'x@example.test',
      payload: { kind: 'reset-password', language: 'en', actionUrl: 'https://tenant.test/reset' },
      attempts: 0,
      status: 'queued',
      sesMessageId: null,
      transport: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      sourceApp: null,
      tenantTransportRequired: false,
    });
    expect(await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2 }, withWorkspaceEmailTransport(deps))).toMatchObject({ ok: true, value: { yieldedToTransactional: true } });
    expect(deps.ses.sent).toHaveLength(1);
  });

  it('does not yield marketing for a transactional failure at the attempts cap', async () => {
    const deps = await setup();
    deps.outbox.items.push({
      id: 'transactional-exhausted',
      nextAttemptAt: NOW,
      tenantId: 'tenant-1',
      to: 'x@example.test',
      payload: {
        kind: 'reset-password',
        language: 'en',
        actionUrl: 'https://tenant.test/reset',
      },
      attempts: 3,
      status: 'failed',
      sesMessageId: null,
      transport: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      sourceApp: null,
      tenantTransportRequired: false,
    });
    expect(
      await campaignTick(
        ctx,
        { campaignId: 'campaign-1', workerId: 'worker', tickSeconds: 2 },
        withWorkspaceEmailTransport(deps),
      ),
    ).toMatchObject({ ok: true, value: { yieldedToTransactional: false } });
    expect(deps.ses.sent).toHaveLength(1);
  });

  it('I13 keeps GET read-only and makes one-click POST idempotent with global suppression', async () => {
    const deps = await setup();
    await deps.unsubscribes.create('tenant-1', { id: 'unsubscribe-1', tenantId: 'tenant-1', token: '0123456789abcdef0123456789abcdef', email: 'member@example.test', memberId: 'member-1', campaignSendId: null, scope: 'all_marketing', createdAt: NOW, usedAt: null });
    const before = await deps.consents.listByEmail('tenant-1', 'member@example.test');
    expect((await getUnsubscribePreferences(anonymousCtx, { token: '0123456789abcdef0123456789abcdef' }, deps)).ok).toBe(true);
    expect(await deps.consents.listByEmail('tenant-1', 'member@example.test')).toEqual(before);
    expect((await unsubscribeOneClick(anonymousCtx, { token: '0123456789abcdef0123456789abcdef' }, deps)).ok).toBe(true);
    expect((await unsubscribeOneClick(anonymousCtx, { token: '0123456789abcdef0123456789abcdef' }, deps)).ok).toBe(true);
    expect((await deps.consents.listByEmail('tenant-1', 'member@example.test')).filter((row) => row.status === 'withdrawn')).toHaveLength(1);
    expect(await deps.suppressions.isSuppressed('tenant-1', deps.hmac.compute('tenant-1', 'member@example.test'))).toBe(true);
  });

  it('records unsubscribe and suppression writes against the originating message', async () => {
    const deps = await setup();
    const sent = await enqueueAndDispatchMessages(ctx, [{
      to: 'member@example.test',
      memberId: 'member-1',
      campaignId: 'campaign-1',
      source: 'broadcast',
      consentDefinitionId: definition.id,
      subject: 'Hello',
      bodyHtml: '<p>Content</p>',
      data: {},
    }], deps);
    if (!sent.ok || sent.value[0]?.status !== 'sent') throw new Error('Expected a sent marketing message');
    const token = 'global_unsubscribe_token_123456789';
    await deps.unsubscribes.create('tenant-1', {
      id: 'global-unsubscribe',
      tenantId: 'tenant-1',
      token,
      email: 'member@example.test',
      memberId: 'member-1',
      campaignSendId: sent.value[0].sendId,
      scope: 'all_marketing',
      createdAt: NOW,
      usedAt: null,
    });

    expect(await unsubscribeAllMarketing(anonymousCtx, { token }, deps)).toEqual(ok({ unsubscribed: true }));
    expect((await deps.events.listByRef(
      'tenant-1',
      'marketing',
      sent.value[0].sendId,
    )).map((event) => event.type)).toEqual([
      'queued',
      'claimed',
      'rendered',
      'claimed',
      'accepted',
      'unsubscribed',
      'suppressed_written',
    ]);
  });

  it('distinguishes absent preferences and withdraws explicitly unchecked active or pending consent', async () => {
    const deps = await setup();
    const token = 'preferences_token_123456789012345';
    await deps.unsubscribes.create('tenant-1', {
      id: 'unsubscribe-preferences', tenantId: 'tenant-1', token,
      email: 'member@example.test', memberId: 'member-1', campaignSendId: null,
      scope: `consent:${definition.id}`, createdAt: NOW, usedAt: null,
    });
    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds: [], presentDefinitionIds: [],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 0 } });
    expect(await getUnsubscribePreferences(anonymousCtx, { token }, deps)).toMatchObject({
      ok: true, value: { definitions: [{ active: true, pendingConfirmation: false }] },
    });
    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds: [], presentDefinitionIds: ['retired-definition'],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 0 } });
    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds: [], presentDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 0 } });
    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds: [definition.id], presentDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 1 } });
    expect(deps.outbox.items).toHaveLength(1);
    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds: [], presentDefinitionIds: [definition.id],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 0 } });
    expect(await getUnsubscribePreferences(anonymousCtx, { token }, deps)).toMatchObject({
      ok: true, value: { definitions: [{ active: false, pendingConfirmation: false }] },
    });
    expect((await deps.consents.listByEmail('tenant-1', 'member@example.test', definition.id))
      .map((row) => row.status)).toEqual(['confirmed', 'withdrawn', 'granted', 'withdrawn']);
    expect(await unsubscribeAllMarketing(anonymousCtx, { token }, deps)).toMatchObject({ ok: true });
    expect(await unsubscribeAllMarketing(anonymousCtx, { token }, deps)).toMatchObject({ ok: true });
    expect(await deps.suppressions.isSuppressed('tenant-1', deps.hmac.compute('tenant-1', 'member@example.test'))).toBe(true);
  });

  it('withdraws only the unchecked active scope from a mixed preference form', async () => {
    const deps = await setup();
    const uncheckedDefinition = { ...definition, id: 'definition-2', key: 'events' };
    const pendingDefinition = { ...definition, id: 'definition-3', key: 'updates' };
    await deps.definitions.create('tenant-1', uncheckedDefinition, {
      ...version, id: 'version-2', definitionId: uncheckedDefinition.id, label: 'I want event announcements',
    });
    await deps.definitions.create('tenant-1', pendingDefinition, {
      ...version, id: 'version-3', definitionId: pendingDefinition.id, label: 'I want product updates',
    });
    await deps.consents.record('tenant-1', {
      ...consent('member@example.test'), id: 'consent-active-unchecked', definitionId: uncheckedDefinition.id,
      wordingSnapshot: 'I want event announcements',
    });
    await deps.consents.record('tenant-1', {
      ...consent('member@example.test', 'granted'), id: 'consent-pending-kept', definitionId: pendingDefinition.id,
      wordingSnapshot: 'I want product updates',
    });
    const token = 'mixed_preferences_token_123456789';
    await deps.unsubscribes.create('tenant-1', {
      id: 'unsubscribe-mixed-preferences', tenantId: 'tenant-1', token,
      email: 'member@example.test', memberId: 'member-1', campaignSendId: null,
      scope: 'all_marketing', createdAt: NOW, usedAt: null,
    });

    expect(await saveMarketingConsentPreferences(anonymousCtx, {
      token,
      selectedDefinitionIds: [definition.id, pendingDefinition.id],
      presentDefinitionIds: [definition.id, uncheckedDefinition.id, pendingDefinition.id],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps)).toMatchObject({ ok: true, value: { pendingConfirmations: 1 } });
    expect((await deps.consents.listByEmail('tenant-1', 'member@example.test')).map((row) => ({
      definitionId: row.definitionId,
      status: row.status,
    }))).toEqual([
      { definitionId: definition.id, status: 'confirmed' },
      { definitionId: uncheckedDefinition.id, status: 'confirmed' },
      { definitionId: pendingDefinition.id, status: 'granted' },
      { definitionId: uncheckedDefinition.id, status: 'withdrawn' },
    ]);
    expect(deps.outbox.items).toHaveLength(0);
  });

  it('applies the withdrawals of a suppressed address and records none of its new consents', async () => {
    const deps = await setup();
    const keptDefinition = { ...definition, id: 'definition-2', key: 'events' };
    const newDefinition = { ...definition, id: 'definition-3', key: 'updates' };
    await deps.definitions.create('tenant-1', keptDefinition, {
      ...version, id: 'version-2', definitionId: keptDefinition.id, label: 'I want event announcements',
    });
    await deps.definitions.create('tenant-1', newDefinition, {
      ...version, id: 'version-3', definitionId: newDefinition.id, label: 'I want product updates',
    });
    await deps.consents.record('tenant-1', {
      ...consent('member@example.test'), id: 'consent-kept', definitionId: keptDefinition.id,
      wordingSnapshot: 'I want event announcements',
    });
    expect((await addManualSuppression(ctx, { email: 'member@example.test', sourceRef: 'staff-1' }, deps)).ok).toBe(true);
    const token = 'suppressed_preferences_token_12345';
    await deps.unsubscribes.create('tenant-1', {
      id: 'unsubscribe-suppressed-preferences', tenantId: 'tenant-1', token,
      email: 'member@example.test', memberId: 'member-1', campaignSendId: null,
      scope: 'all_marketing', createdAt: NOW, usedAt: null,
    });
    const save = (selectedDefinitionIds: string[]) => saveMarketingConsentPreferences(anonymousCtx, {
      token, selectedDefinitionIds,
      presentDefinitionIds: [definition.id, keptDefinition.id, newDefinition.id],
      evidence: { collectedAt: NOW, proofRef: 'preference-page' },
      confirmationBaseUrl: 'https://tenant.test/marketing/confirm',
    }, deps);

    const rows = async () => (await deps.consents.listByEmail('tenant-1', 'member@example.test')).map((row) => ({
      definitionId: row.definitionId,
      status: row.status,
    }));

    expect(await save([definition.id, keptDefinition.id, newDefinition.id]))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await rows()).toEqual([
      { definitionId: definition.id, status: 'confirmed' },
      { definitionId: keptDefinition.id, status: 'confirmed' },
    ]);
    expect(await save([definition.id, newDefinition.id]))
      .toEqual({ ok: true, value: { pendingConfirmations: 0, subscriptionsRefused: true } });
    expect(await rows()).toEqual([
      { definitionId: definition.id, status: 'confirmed' },
      { definitionId: keptDefinition.id, status: 'confirmed' },
      { definitionId: keptDefinition.id, status: 'withdrawn' },
    ]);
    expect(await save([])).toEqual({ ok: true, value: { pendingConfirmations: 0, subscriptionsRefused: false } });
    expect(await rows()).toEqual([
      { definitionId: definition.id, status: 'confirmed' },
      { definitionId: keptDefinition.id, status: 'confirmed' },
      { definitionId: keptDefinition.id, status: 'withdrawn' },
      { definitionId: definition.id, status: 'withdrawn' },
    ]);
    expect(await getUnsubscribePreferences(anonymousCtx, { token }, deps)).toMatchObject({
      ok: true, value: { globallySuppressed: true },
    });
    expect(deps.outbox.items).toHaveLength(0);
  });

  it.each(['complaint', 'hard_bounce'] as const)('replaces an active in-memory erasure block with %s feedback', async (reason) => {
    const deps = await setup();
    const tenantId = 'tenant-1';
    const emailHmac = deps.hmac.compute(tenantId, 'member@example.test');
    const erasure = { id: 'erasure', tenantId, emailHmac, email: null, meta: null, sourceRef: null,
      reason: 'erasure' as const, createdAt: '1998-07-21T00:00:00.000Z', liftedAt: null, liftedBy: null };
    expect(await deps.suppressions.record(tenantId, erasure)).toBe(true);
    const block = { ...erasure, id: 'feedback', reason, createdAt: NOW, email: 'member@example.test', meta: { recipient: 'member@example.test' } };
    expect(await deps.suppressions.record(tenantId, block)).toBe(true);
    expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual({ ...block, email: null, meta: null });
    expect(await deps.suppressions.findById(tenantId, erasure.id)).toEqual({ ...erasure, liftedAt: NOW, liftedBy: 'system:erasure' });
  });

  it('stores an already lifted suppression without changing an active block', async () => {
    const deps = await setup();
    const tenantId = 'tenant-1';
    const email = 'member@example.test';
    const emailHmac = deps.hmac.compute(tenantId, email);
    const active = { id: 'manual', tenantId, emailHmac, email, meta: null, sourceRef: null,
      reason: 'manual' as const, createdAt: NOW, liftedAt: null, liftedBy: null };
    const lifted = { ...active, id: 'historical', reason: 'hard_bounce' as const,
      createdAt: '1998-07-21T00:00:00.000Z', liftedAt: NOW, liftedBy: 'staff-1' };
    expect(await deps.suppressions.record(tenantId, active)).toBe(true);
    expect(await deps.suppressions.record(tenantId, lifted)).toBe(true);
    expect(await deps.suppressions.findById(tenantId, lifted.id)).toEqual(lifted);
    expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual(active);
  });

  it('scrubs historical rows for erased addresses and refuses a taken in-memory id', async () => {
    const deps = await setup();
    const tenantId = 'tenant-1';
    const email = 'member@example.test';
    const emailHmac = deps.hmac.compute(tenantId, email);
    const erasure = { id: 'erasure', tenantId, emailHmac, email: null, meta: null, sourceRef: null,
      reason: 'erasure' as const, createdAt: '1998-07-21T00:00:00.000Z', liftedAt: null, liftedBy: null };
    expect(await deps.suppressions.record(tenantId, erasure)).toBe(true);
    const complaint = { ...erasure, id: 'complaint', reason: 'complaint' as const, createdAt: NOW, email, meta: { recipient: email } };
    expect(await deps.suppressions.record(tenantId, complaint)).toBe(true);
    const lifted = { ...complaint, id: 'historical', reason: 'hard_bounce' as const, liftedAt: NOW, liftedBy: 'staff-1' };
    expect(await deps.suppressions.record(tenantId, lifted)).toBe(true);
    expect(await deps.suppressions.findById(tenantId, lifted.id)).toEqual({ ...lifted, email: null, meta: null });
    expect(await deps.suppressions.record(tenantId, { ...complaint, liftedAt: NOW, liftedBy: 'staff-1' })).toBe(false);
    expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual({ ...complaint, email: null, meta: null });
    expect(await deps.suppressions.findById(tenantId, erasure.id)).toEqual({ ...erasure, liftedAt: NOW, liftedBy: 'system:erasure' });
  });

  it('upgrades an active in-memory hard bounce to a permanent complaint', async () => {
    const deps = await setup();
    const tenantId = 'tenant-1';
    const email = 'member@example.test';
    const emailHmac = deps.hmac.compute(tenantId, email);
    const bounce = { id: 'bounce', tenantId, emailHmac, email, meta: null, sourceRef: 'bounce-send',
      reason: 'hard_bounce' as const, createdAt: '1998-07-21T00:00:00.000Z', liftedAt: null, liftedBy: null };
    expect(await deps.suppressions.record(tenantId, bounce)).toBe(true);
    const complaint = { ...bounce, id: 'complaint', reason: 'complaint' as const, sourceRef: 'complaint-send', createdAt: NOW };
    expect(await deps.suppressions.record(tenantId, complaint)).toBe(true);
    expect(await deps.suppressions.lift(tenantId, { ...bounce, liftedAt: NOW, liftedBy: 'staff-1' })).toBeNull();
    expect(await deps.suppressions.record(tenantId, { ...bounce, id: 'later-bounce' })).toBe(false);
    expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual({ ...complaint, id: bounce.id });
  });

  it('supports suppression lifting, campaign CRUD gates, and retention orchestration', async () => {
    const deps = await setup();
    const added = await addManualSuppression(ctx, { email: 'member@example.test', sourceRef: 'staff-1' }, deps);
    expect(added.ok && (await liftMarketingSuppression(ctx, { suppressionId: added.value.id, actorId: 'staff-1' }, deps)).ok).toBe(true);
    const disposable = await createCampaign(ctx, { name: 'Disposable', subject: 'S', bodyHtml: '<p>B</p>', consentDefinitionId: definition.id }, deps);
    expect(disposable.ok && (await deleteCampaign(ctx, { campaignId: disposable.value.id }, deps)).ok).toBe(true);
    const invalidSchedule = await createCampaign(ctx, { name: 'Invalid schedule', subject: 'S', bodyHtml: '<p>B</p>', consentDefinitionId: definition.id }, deps);
    expect(invalidSchedule.ok && (await scheduleCampaign(ctx, { campaignId: invalidSchedule.value.id, sendAt: 'tomorrow' }, deps)).ok).toBe(false);
    const created = await createCampaign(ctx, { name: 'Draft', subject: 'S', bodyHtml: '<p>B</p>', consentDefinitionId: definition.id }, deps);
    const scheduled = created.ok ? await scheduleCampaign(ctx, { campaignId: created.value.id, sendAt: '1998-07-23T10:00:00.000Z' }, deps) : created;
    expect(scheduled).toMatchObject({ ok: true, value: { snapshotMaxMemberId: 'member-1', toSend: 1, consentLabelSnapshot: version.label } });
    expect((await listCampaigns(ctx, deps)).ok).toBe(true);
    expect(created.ok && (await getCampaign(ctx, { campaignId: created.value.id }, deps)).ok).toBe(true);
    expect(created.ok && (await cancelCampaign(ctx, { campaignId: created.value.id }, deps)).ok).toBe(true);
    expect(created.ok && (await scheduleCampaign(ctx, { campaignId: created.value.id, sendAt: '1998-07-24T10:00:00.000Z' }, deps)).ok).toBe(false);
    expect((await scheduleMarketingRetentionJobs(ctx, deps)).ok).toBe(true);
    expect(deps.scheduler.retentionTenants).toEqual(['tenant-1']);
    deps.sends.renderedBodiesAgedOut = 0;
    await deps.events.append('tenant-1', emailEventSchema.parse({
      id: 'old-open', tenantId: 'tenant-1', mailKind: 'marketing', refId: 'send-old',
      type: 'opened', occurredAt: '1998-06-01T00:00:00.000Z',
      meta: { rawProviderPayload: { ipAddress: '192.0.2.1' } },
      createdAt: '1998-06-01T00:00:00.000Z',
    }));
    await deps.events.append('tenant-1', emailEventSchema.parse({
      id: 'old-delivery', tenantId: 'tenant-1', mailKind: 'marketing', refId: 'send-old',
      type: 'delivered', occurredAt: '1998-06-01T00:00:00.000Z',
      meta: { rawProviderPayload: {} }, createdAt: '1998-06-01T00:00:00.000Z',
    }));
    const retention = await runMarketingRetentionJobs(ctx, {
      pendingOlderThan: NOW,
      renderedBodiesOlderThan: NOW,
      rawSnsInboxOlderThan: NOW,
      idempotencyNow: NOW,
    }, { ...deps, idempotency: new InMemoryAutomationIdempotencyRepository() });
    expect(retention).toMatchObject({
      ok: true,
      value: { renderedBodiesPurged: 0, engagementPayloadsScrubbed: 1 },
    });
    const retained = await deps.events.listByRef('tenant-1', 'marketing', 'send-old');
    expect(retained.map((event) => event.id)).toEqual(['old-open', 'old-delivery']);
    expect(retained[0]?.meta).not.toHaveProperty('rawProviderPayload');
    expect(retained[1]?.meta).toEqual({ rawProviderPayload: {} });
    expect(await runMarketingRetentionJobs(ctx, {
      pendingOlderThan: NOW,
      renderedBodiesOlderThan: NOW,
      rawSnsInboxOlderThan: NOW,
      idempotencyNow: NOW,
    }, { ...deps, idempotency: new InMemoryAutomationIdempotencyRepository() })).toMatchObject({
      ok: true, value: { engagementPayloadsScrubbed: 0 },
    });
  });

  it('requires campaign write capability to delete a campaign', async () => {
    const deps = await setup();
    const campaign = await createCampaign(
      ctx,
      {
        name: 'Disposable',
        subject: 'S',
        bodyHtml: '<p>B</p>',
        consentDefinitionId: definition.id,
      },
      deps,
    );
    expect(campaign.ok).toBe(true);
    if (!campaign.ok) return;
    expect(
      await deleteCampaign(
        { ...ctx, capabilities: ['marketing:campaign:read'] },
        { campaignId: campaign.value.id },
        deps,
      ),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(
      await deleteCampaign(
        { ...ctx, capabilities: ['marketing:campaign:write'] },
        { campaignId: campaign.value.id },
        deps,
      ),
    ).toMatchObject({ ok: true });
  });

  it('derives unique and total campaign engagement from events', async () => {
    const deps = await setup(['one@example.test', 'two@example.test']);
    await enqueueAndDispatchMessages(ctx, [
      {
        to: 'one@example.test', memberId: 'member-1', campaignId: 'campaign-1',
        source: 'broadcast', consentDefinitionId: definition.id, subject: 'One',
        bodyHtml: '<p>One</p>', data: {},
      },
      {
        to: 'two@example.test', memberId: 'member-2', campaignId: 'campaign-1',
        source: 'broadcast', consentDefinitionId: definition.id, subject: 'Two',
        bodyHtml: '<p>Two</p>', data: {},
      },
    ], deps);
    const sends = await deps.sends.listByCampaign('tenant-1', 'campaign-1');
    const first = sends[0];
    const second = sends[1];
    if (first === undefined || second === undefined) throw new Error('Expected two campaign sends');
    for (const [refId, type] of [
      [first.id, 'opened'],
      [first.id, 'opened'],
      [second.id, 'opened'],
      [first.id, 'clicked'],
      [first.id, 'clicked'],
    ] as const) {
      await deps.events.append('tenant-1', emailEventSchema.parse({
        id: deps.ids.nextId(), tenantId: 'tenant-1', mailKind: 'marketing',
        refId, type, occurredAt: NOW,
        meta: type === 'clicked'
          ? { linkUrl: 'https://tenant.test/offer', rawProviderPayload: {} }
          : { rawProviderPayload: {} },
        createdAt: NOW,
      }));
    }
    expect(await listCampaignsWithEngagement(ctx, deps)).toMatchObject({
      ok: true,
      value: [{
        id: 'campaign-1',
        engagement: { uniqueOpens: 2, totalOpens: 3, uniqueClicks: 1, totalClicks: 2 },
      }],
    });
    expect(await getCampaignWithEngagement(ctx, { campaignId: 'campaign-1' }, deps)).toMatchObject({
      ok: true,
      value: {
        engagement: { uniqueOpens: 2, totalOpens: 3, uniqueClicks: 1, totalClicks: 2 },
      },
    });
  });

  it.each((['campaign', 'batch', 'self-test'] as const).flatMap((kind) => SURFACE_SCENARIOS.map((scenario) => ({ kind, scenario }))))(
    'resolves the member unsubscribe origin once for the sending tenant ($kind, $scenario.name)', async ({ kind, scenario }) => {
    const emails = ['one@example.test', 'two@example.test'];
    const deps = await setup(emails);
    const acme = { id: 'tenant-1', slug: 'acme', name: 'Acme', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 };
    const link = createSurfaceLinkResolver({ findById: async () => acme }, scenario.origins('tenant-1', routing));
    const unsubscribeBaseUrl = vi.fn(async (tenantId: string) => `${await link(tenantId, 'member')}/u`);
    deps.unsubscribeBaseUrl = unsubscribeBaseUrl;
    const result = kind === 'self-test'
      ? await testSendCampaignToSelf(ctx, { campaignId: 'campaign-1' }, withWorkspaceEmailTransport(deps))
      : kind === 'batch'
        ? await enqueueAndDispatchMessages(ctx, emails.map((email, index) => ({
          to: email, memberId: `member-${String(index + 1)}`, campaignId: null,
          source: 'api', consentDefinitionId: definition.id, subject: 'Hello',
          bodyHtml: '<p>Hello</p>', data: {},
        })), deps)
        : await campaignTick(ctx, { campaignId: 'campaign-1', workerId: 'worker-1', tickSeconds: 2 }, withWorkspaceEmailTransport(deps));
    expect(result.ok).toBe(true);
    expect(unsubscribeBaseUrl).toHaveBeenCalledExactlyOnceWith('tenant-1');
    expect(deps.ses.sent).toHaveLength(kind === 'self-test' ? 1 : 2);
    const unsubscribe = `https://${scenario.host('member', 'acme.example.org')}/u/`;
    for (const sent of deps.ses.sent) {
      expect(sent.headers['List-Unsubscribe']).toContain(unsubscribe);
      expect(sent.html).toContain(unsubscribe);
    }
  });

  it.each(SURFACE_SCENARIOS)('builds double opt-in confirmation links on the member surface with $name', async (scenario) => {
    const deps = await setup([]);
    const confirmationBaseUrl = await surfaceUrl({ id: 'tenant-1', slug: 'acme' }, 'member', '/marketing/confirm', scenario.origins('tenant-1', routing));
    const result = await recordMarketingConsent(ctx, {
      email: 'new@example.test', memberId: null, definitionId: definition.id,
      evidence: { collectedAt: NOW, proofRef: 'form-1' }, source: 'api',
      confirmationBaseUrl,
    }, deps);
    expect(result.ok).toBe(true);
    expect(deps.outbox.items[0]?.payload).toMatchObject({
      confirmationUrl: `https://${scenario.host('member', 'acme.example.org')}/marketing/confirm/${deps.confirmations.rows[0]?.token}`,
    });
  });

  it('M27 sends a tagged, untracked self-test through the rendered-output and header gates', async () => {
    const deps = await setup();
    const before = await deps.sends.listAll('tenant-1');
    expect((await testSendCampaignToSelf(ctx, { campaignId: 'campaign-1' }, withWorkspaceEmailTransport(deps))).ok).toBe(true);
    expect(deps.ses.sent.at(-1)?.configurationSet).toBeNull();
    expect(await deps.sends.listAll('tenant-1')).toEqual(before);
    expect(deps.ses.sent).toMatchObject([{
      to: ctx.identity.email,
      subject: '[TEST] Hello staff@example.test',
      headers: {
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        Precedence: 'bulk',
      },
    }]);
    expect(deps.ses.sent[0]?.html).toContain(settings.footerLegalName);
    expect(deps.ses.sent[0]?.html).toContain(settings.footerAddress);
  });

  it('refuses stale quota refresh writes in sendMarketingMessages when SES state shifts mid-call', async () => {
    const deps = await setup();
    await deps.sesSettings.upsert('tenant-1', { ...settings, quotaRefreshedAt: null });
    let fingerprint = 'fp-before';
    let source: 'organization' | 'workspace' = 'organization';
    const currentBundle = async () => ({
      source,
      settings: await deps.sesSettings.findByTenant('tenant-1'),
      secrets: {
        'ses.accessKeyId': ok('AKIAORG'),
        'ses.secretAccessKey': ok('org-secret'),
        'ses.region': ok('eu-central-1'),
      },
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['example.test'],
      sesStateFingerprint: fingerprint,
    });
    const result = await enqueueMessages(ctx, [{
      to: 'member@example.test',
      memberId: 'member-1',
      campaignId: 'campaign-1',
      source: 'broadcast',
      consentDefinitionId: definition.id,
      subject: 'Hello',
      bodyHtml: '<p>Content</p>',
      data: {},
    }], {
      ...deps,
      emailTransport: {
        read: currentBundle,
        status: async () => ({
          source,
          inheritedSesAvailable: source === 'organization',
          credentialsConfigured: true,
          smtpConfigured: false,
          resendConfigured: false,
          emailSendingConfigured: true,
        }),
      },
      quotaReader: {
        read: async () => {
          fingerprint = 'fp-after';
          source = 'workspace';
          await deps.sesSettings.upsert('tenant-1', { ...settings, identityVerifiedAt: null, broadcastsEnabled: false, quotaRefreshedAt: null });
          return ok({ ratePerSecond: 14, daily: 50_000, sentLast24Hours: 0, inSandbox: false });
        },
      },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(await deps.sesSettings.findByTenant('tenant-1')).toMatchObject({
      identityVerifiedAt: null,
      broadcastsEnabled: false,
      quotaRefreshedAt: null,
    });
  });
});

describe('smoke-tenant silenced marketing credentials', () => {
  const credentials = { accessKeyId: 'key', secretAccessKey: 'secret', region: 'eu-central-1' };
  const resolver = createSmokeTenantSilencedCredentials({ resolve: async () => ok(credentials) });

  it('refuses the smoke tenant before any send can reach SES', async () => {
    expect(await resolver.resolve(SMOKE_TENANT_ID)).toMatchObject({
      ok: false,
      error: { code: 'broadcasts_disabled' },
    });
  });

  it('resolves every other tenant through the wrapped resolver', async () => {
    expect(await resolver.resolve('tenant-1')).toEqual(ok(credentials));
  });
});
