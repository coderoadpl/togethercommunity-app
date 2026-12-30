import { recordVerifiedMarketingSnsEnvelope } from '#core/server/index.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { Context, Hono } from 'hono';
import { z } from 'zod';

import {
  API_KEY_HEADER,
  capabilitiesForPrincipal,
  HTTP_STATUS_BY_ERROR_CODE,
  m2mTransactionalMessageRequestSchema,
  TENANT_HEADER,
  toEnvelope,
} from '#core/contract/index.js';
import {
  appError,
  capabilitiesForApiKey,
  DEFAULT_LANGUAGE,
  err,
  marketingAutomationMessagesSchema,
  marketingConsentApiSchema,
  marketingEligibilityQuerySchema,
  marketingMessagesQuerySchema,
  marketingSuppressionApiSchema,
  marketingSuppressionQuerySchema,
  normalizeEmail,
  notFound,
  ok,
  snsWebhookMessageType,
  scrubErasedEmailEvent,
  tenantNotFound,
  unauthorized,
  validation,
  type AppError,
  type ConsentConfirmationToken,
  type Identity,
  type Language,
  type Result,
  type SnsWebhookDeliveryOutcome,
  type SnsWebhookMessageType,
  type Tenant,
  type TenantApiKey,
  type TenantDocumentVersion,
} from '#core/domain/index.js';
import {
  addManualSuppression,
  authenticateApiKey,
  authorizeTenant,
  claimIdempotencyKey,
  completeIdempotentRequest,
  confirmMarketingConsent,
  getMarketingEligibility,
  getUnsubscribePreferences,
  recordMarketingConsent,
  resolveTenant,
  saveMarketingConsentPreferences,
  sendM2mTransactionalMessage,
  enqueueMarketingMessages,
  getM2mTransactionalMessage,
  createSurfaceLinkResolver,
  marketingConfirmationBaseUrl,
  unsubscribeAllMarketing,
  unsubscribeOneClick,
  type Ctx,
} from '#core/server/index.js';

import type { AppDeps, MarketingAppDeps } from './composition.js';
import { signupFormAvailable } from './marketing-signup-routes.js';
import { readJson, requireJsonContentType } from './read-json.js';
import {
  languageFromRequest,
  renderConfirmationPage,
  renderHostedErrorPage,
  renderLegalDocumentPage,
  renderPreferenceResultPage,
  renderPreferencesPage,
  type PublicBrand,
} from './public-marketing-pages.js';
import { secretEquals } from './secret-equals.js';

type Vars = { Variables: { identity: Identity; secureHeadersNonce?: string } };

const response = <T>(result: Result<T, AppError>, successStatus = 200, headers?: HeadersInit): Response => {
  const envelope = toEnvelope(result);
  return new Response(JSON.stringify(envelope), {
    status: envelope.ok ? successStatus : HTTP_STATUS_BY_ERROR_CODE[envelope.error.code],
    headers: { 'content-type': 'application/json', ...headers },
  });
};

const requireMarketing = (deps: AppDeps): Result<MarketingAppDeps, AppError> => deps.marketing === undefined
  ? err(appError('integration_not_configured', 'Marketing e-mail is not configured'))
  : ok(deps.marketing);

const apiIdentity = (tenant: Tenant): Identity => ({
  userId: 'api-key', email: 'api-key@together.invalid', name: 'Automation API', emailVerified: true,
  image: null,
  tenantAccess: 'none',
  tenantId: tenant.id, tenantSlug: tenant.slug, tenantName: tenant.name,
  staffRole: null, memberId: null, memberDisplayName: null, memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

const tokenCtx = (tenant: Tenant): Ctx => ({
  identity: apiIdentity(tenant),
  capabilities: capabilitiesForPrincipal('token'),
});

export const authenticateMarketingApiKey = async (
  headers: Headers,
  deps: Pick<AppDeps, 'tenantDomains' | 'tenants' | 'baseDomain' | 'platformHost' | 'singleTenantMode' | 'tenantApiKeys' | 'apiKeyCrypto' | 'clock'>,
): Promise<Result<{ tenant: Tenant; apiKey: TenantApiKey; ctx: Ctx }, AppError>> => {
  const resolved = await resolveTenant(headers.get('host') ?? '', headers.get(TENANT_HEADER), deps);
  if (!resolved.ok) return resolved;
  if (resolved.value === null) return err(tenantNotFound());
  const key = headers.get(API_KEY_HEADER);
  if (key === null) return err(unauthorized('Missing API key'));
  const authenticated = await authenticateApiKey(resolved.value.tenant.id, key, deps);
  return authenticated.ok
    ? ok({
        tenant: resolved.value.tenant,
        apiKey: authenticated.value,
        ctx: {
          identity: apiIdentity(resolved.value.tenant),
          capabilities: capabilitiesForApiKey(authenticated.value),
        },
      })
    : authenticated;
};

const sendDeps = (deps: AppDeps, marketing: MarketingAppDeps) => {
  const surfaceLink = createSurfaceLinkResolver(deps.tenants, deps.surfaceOrigins);
  return {
    htmlToText: marketing.htmlToText,
    delivery: marketing.delivery,
    marketingOutbox: marketing.marketingOutbox,
    waiter: marketing.waiter,
    definitions: marketing.definitions,
    consents: marketing.marketingConsents,
    suppressions: marketing.suppressions,
    hmac: marketing.hmac,
    tenants: deps.tenants,
    sends: marketing.campaignSends,
    events: marketing.events,
    layouts: marketing.layouts,
    unsubscribes: marketing.unsubscribes,
    sesSettings: marketing.sesSettings,
    emailTransport: marketing.emailTransport,
    ses: marketing.marketingSes,
    credentials: marketing.marketingCredentials,
    quotaReader: marketing.quotaReader,
    throttle: marketing.throttle,
    ids: deps.ids,
    tokens: { nextToken: () => randomBytes(24).toString('base64url') },
    clock: deps.clock,
    unsubscribeBaseUrl: async (tenantId: string) => `${await surfaceLink(tenantId, 'member')}/u`,
  };
};

const queryObject = (url: string): Record<string, string> => Object.fromEntries(new URL(url).searchParams.entries());


const publicPageContext = async (deps: AppDeps, tenant: Tenant, request: Request) => {
  const brand: PublicBrand = { tenant, settings: await deps.tenants.findSettings(tenant.id) };
  return { brand, language: languageFromRequest(request, brand.settings?.defaultLanguage) };
};

const html = (body: string, status = 200): Response => new Response(body, {
  status,
  headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store' },
});

const legalPageContext = async (deps: AppDeps, tenant: Tenant) => {
  const brand: PublicBrand = { tenant, settings: await deps.tenants.findSettings(tenant.id) };
  return { brand, language: brand.settings?.defaultLanguage ?? DEFAULT_LANGUAGE };
};

const confirmationPageState = (
  confirmation: Pick<ConsentConfirmationToken, 'expiresAt' | 'usedAt'> | null,
  now: string,
): 'prompt' | 'success' | 'expired' => {
  if (confirmation === null) return 'expired';
  if (confirmation.usedAt !== null) return 'success';
  return Date.parse(confirmation.expiresAt) <= Date.parse(now) ? 'expired' : 'prompt';
};

const pageNonce = (context: Context<Vars>): string => {
  const nonce = context.get('secureHeadersNonce');
  if (nonce === undefined) throw new Error('Secure headers nonce is unavailable');
  return nonce;
};

const unsubscribeDeps = (deps: AppDeps, marketing: MarketingAppDeps) => ({
  definitions: marketing.definitions,
  consents: marketing.marketingConsents,
  suppressions: marketing.suppressions,
  hmac: marketing.hmac,
  unsubscribes: marketing.unsubscribes,
  events: marketing.events,
  ids: deps.ids,
  clock: deps.clock,
});

export const registerAuthenticatedMarketingRoutes = (app: Hono<Vars>, deps: AppDeps): void => {
  app.post('/api/m2m/transactional/messages', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const parsed = m2mTransactionalMessageRequestSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return response(err(validation('Invalid transactional e-mail payload', parsed.error.flatten())));
    const sent = await sendM2mTransactionalMessage(
      authenticated.value.ctx,
      authenticated.value.apiKey,
      parsed.data,
      {
        idempotency: marketing.value.idempotency,
        rateLimits: deps.apiKeyRateLimits,
        limits: deps.m2mTransactionalRateLimits,
        transports: deps.emailTransports,
        suppressions: marketing.value.suppressions,
        hmac: marketing.value.hmac,
        outbox: deps.emailOutbox,
        events: marketing.value.events,
        ids: deps.ids,
        clock: deps.clock,
        hash: { compute: (value) => createHash('sha256').update(value).digest('hex') },
      },
    );
    if (!sent.ok) {
      const retryAfterSeconds = sent.error.code === 'rate_limited'
        && typeof sent.error.details === 'object'
        && sent.error.details !== null
        && typeof Reflect.get(sent.error.details, 'retryAfterSeconds') === 'number'
        ? String(Reflect.get(sent.error.details, 'retryAfterSeconds'))
        : null;
      return response(sent, undefined, retryAfterSeconds === null ? undefined : { 'retry-after': retryAfterSeconds });
    }
    if (!sent.value.replayed) deps.dispatchEmail();
    const statusUrl = `/api/m2m/transactional/messages/${encodeURIComponent(sent.value.messageId)}`;
    return response(ok({ messageId: sent.value.messageId, statusUrl }), sent.value.replayed ? 200 : 202);
  });

  app.get('/api/m2m/transactional/messages/:id', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    return response(await getM2mTransactionalMessage(
      authenticated.value.ctx,
      authenticated.value.apiKey,
      { id: c.req.param('id') },
      { sends: marketing.value.emailSends, events: marketing.value.events },
    ));
  });

  app.post('/api/m2m/marketing/messages', async (c) => {
    const marketingResult = requireMarketing(deps);
    if (!marketingResult.ok) return response(marketingResult);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:message:send');
    if (!authz.ok) return response(authz);
    requireJsonContentType(c.req.raw);
    const rawBody = await c.req.text();
    const idempotencyKey = c.req.header('Idempotency-Key');
    if (idempotencyKey !== undefined) {
      const claimed = await claimIdempotencyKey(authenticated.value.ctx, {
        key: idempotencyKey,
        method: 'POST',
        path: '/api/m2m/marketing/messages',
        requestHash: createHash('sha256').update(rawBody).digest('hex'),
        ttlSeconds: 86_400,
      }, { repository: marketingResult.value.idempotency, ids: deps.ids, clock: deps.clock });
      if (!claimed.ok) return response(claimed);
    }
    const json: unknown = (() => { try { return JSON.parse(rawBody); } catch { return null; } })();
    const parsed = marketingAutomationMessagesSchema.safeParse(json);
    if (!parsed.success) {
      if (idempotencyKey !== undefined) await completeIdempotentRequest(authenticated.value.ctx, { key: idempotencyKey, status: 400 }, { repository: marketingResult.value.idempotency });
      return response(err(validation('Invalid marketing messages payload', parsed.error.flatten())));
    }
    const templates = new Map<string, Awaited<ReturnType<MarketingAppDeps['campaigns']['findById']>>>();
    for (const message of parsed.data.messages) {
      if (message.templateId === undefined || templates.has(message.templateId)) continue;
      const template = await marketingResult.value.campaigns.findById(authenticated.value.tenant.id, message.templateId);
      if (template === null) {
        if (idempotencyKey !== undefined) await completeIdempotentRequest(authenticated.value.ctx, { key: idempotencyKey, status: 400 }, { repository: marketingResult.value.idempotency });
        return response(err(validation('The requested marketing template was not found')));
      }
      templates.set(message.templateId, template);
    }
    for (const definitionId of new Set(parsed.data.messages.map((message) => message.consentDefinitionId))) {
      const definition = await marketingResult.value.definitions.findById(authenticated.value.tenant.id, definitionId);
      if (definition === null) {
        if (idempotencyKey !== undefined) await completeIdempotentRequest(authenticated.value.ctx, { key: idempotencyKey, status: 404 }, { repository: marketingResult.value.idempotency });
        return response(err(notFound('Consent definition was not found')));
      }
    }
    const campaignIds = new Map<string, string>();
    const existingCampaigns = await marketingResult.value.campaigns.list(authenticated.value.tenant.id);
    for (const message of parsed.data.messages) {
      if (message.campaignKey === undefined || campaignIds.has(message.campaignKey)) continue;
      const name = `API: ${message.campaignKey}`;
      const existing = existingCampaigns.find((campaign) => campaign.name === name);
      const campaignId = existing?.id ?? randomUUID();
      if (existing === undefined) {
        const now = deps.clock.nowIso();
        await marketingResult.value.campaigns.create(authenticated.value.tenant.id, {
          id: campaignId, tenantId: authenticated.value.tenant.id, name,
          subject: message.subject ?? 'Automation message', bodyHtml: message.bodyHtml ?? '<p></p>',
          bodySource: message.bodyHtml ?? '<p></p>', bodyText: message.bodyText ?? null, replyTo: message.replyTo ?? null, layoutId: null,
          consentDefinitionId: message.consentDefinitionId, audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, skipped: 0,
  audienceFilter: null, status: 'running',
          sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 0, sent: 0,
          failed: 0, lockedUntil: null, lockedBy: null, errorCount: 0, pausedReason: null,
          audienceNameSnapshot: name, consentLabelSnapshot: null, startedAt: now, finishedAt: null, createdAt: now,
        });
      }
      campaignIds.set(message.campaignKey, campaignId);
    }
    const sent = await enqueueMarketingMessages(authenticated.value.ctx, parsed.data.messages.map((message) => {
      const template = message.templateId === undefined ? null : templates.get(message.templateId) ?? null;
      return {
        to: message.to,
        memberId: null,
        campaignId: message.campaignKey === undefined ? null : campaignIds.get(message.campaignKey) ?? null,
        source: 'api',
        consentDefinitionId: message.consentDefinitionId,
        subject: message.subject ?? template?.subject ?? '',
        bodyHtml: message.bodyHtml ?? template?.bodyHtml ?? '',
        bodyText: message.bodyText === undefined ? template?.bodyText : message.bodyText,
        replyTo: message.replyTo === undefined ? template?.replyTo : message.replyTo,
        layoutId: template?.layoutId ?? null,
        data: message.data,
        ...(idempotencyKey === undefined ? {} : { idempotencySource: idempotencyKey }),
      };
    }), sendDeps(deps, marketingResult.value));
    const status = sent.ok ? 202 : HTTP_STATUS_BY_ERROR_CODE[sent.error.code];
    if (idempotencyKey !== undefined) await completeIdempotentRequest(authenticated.value.ctx, { key: idempotencyKey, status }, { repository: marketingResult.value.idempotency });
    if (!sent.ok) return sent.error.code === 'rate_limited'
      ? response(sent, undefined, { 'retry-after': '1' })
      : response(sent);
    return response(ok({ results: sent.value.map((item) => item.status === 'sent'
      ? { to: item.to, sendId: item.sendId, status: 'queued' as const }
      : item) }), 202);
  });

  app.get('/api/m2m/marketing/eligibility', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const parsed = marketingEligibilityQuerySchema.safeParse(queryObject(c.req.url));
    if (!parsed.success) return response(err(validation('Invalid eligibility query', parsed.error.flatten())));
    let definitionId = parsed.data.definitionId;
    if (definitionId === undefined) {
      const definitions = await marketing.value.definitions.list(authenticated.value.tenant.id, 'active');
      definitionId = definitions.find((definition) => definition.kind === 'optional_marketing')?.id;
    }
    if (definitionId === undefined) return response(err(validation('No active marketing consent definition exists')));
    return response(await getMarketingEligibility(authenticated.value.ctx, {
      email: parsed.data.email, definitionId,
    }, { definitions: marketing.value.definitions, consents: marketing.value.marketingConsents, suppressions: marketing.value.suppressions, hmac: marketing.value.hmac }));
  });

  app.post('/api/m2m/marketing/consents', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const parsed = marketingConsentApiSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return response(err(validation('Invalid marketing consent payload', parsed.error.flatten())));
    const { email, memberId, definitionId, collectedAt, source, proofRef, ip, userAgent } = parsed.data;
    return response(await recordMarketingConsent(authenticated.value.ctx, {
      email, memberId, definitionId, source,
      evidence: { collectedAt, proofRef, ...(ip === undefined ? {} : { ip }), ...(userAgent === undefined ? {} : { userAgent }) },
      confirmationBaseUrl: await marketingConfirmationBaseUrl(authenticated.value.tenant, deps.surfaceOrigins),
    }, {
      definitions: marketing.value.definitions, consents: marketing.value.marketingConsents,
      confirmations: marketing.value.confirmations, members: deps.members, tenants: deps.tenants,
      outbox: deps.emailOutbox, ids: deps.ids,
      tokens: { nextToken: () => randomBytes(24).toString('base64url') },
      clock: deps.clock,
    }), 201);
  });

  app.get('/api/m2m/marketing/suppressions', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:suppression:read');
    if (!authz.ok) return response(authz);
    const parsed = marketingSuppressionQuerySchema.safeParse(queryObject(c.req.url));
    if (!parsed.success) return response(err(validation('Invalid suppression query', parsed.error.flatten())));
    const emailHmac = parsed.data.email === undefined ? undefined : marketing.value.hmac.compute(authenticated.value.tenant.id, normalizeEmail(parsed.data.email));
    return response(ok(await marketing.value.suppressions.list(authenticated.value.tenant.id, {
      ...(emailHmac === undefined ? {} : { emailHmac }),
      ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      limit: parsed.data.limit,
    })));
  });

  app.post('/api/m2m/marketing/suppressions', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const parsed = marketingSuppressionApiSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return response(err(validation('Invalid suppression payload', parsed.error.flatten())));
    return response(await addManualSuppression(authenticated.value.ctx, parsed.data, {
      suppressions: marketing.value.suppressions, hmac: marketing.value.hmac, ids: deps.ids, clock: deps.clock,
    }), 201);
  });

  app.get('/api/m2m/marketing/messages', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:message:read');
    if (!authz.ok) return response(authz);
    const parsed = marketingMessagesQuerySchema.safeParse(queryObject(c.req.url));
    if (!parsed.success) return response(err(validation('Invalid message query', parsed.error.flatten())));
    let campaignId: string | undefined;
    if (parsed.data.campaignKey !== undefined) {
      campaignId = (await marketing.value.campaigns.list(authenticated.value.tenant.id))
        .find((campaign) => campaign.name === `API: ${parsed.data.campaignKey}`)?.id;
      if (campaignId === undefined) return response(ok({ sends: [], nextCursor: null }));
    }
    return response(ok(await marketing.value.campaignSends.listPage(authenticated.value.tenant.id, {
      ...(campaignId === undefined ? {} : { campaignId }),
      ...(parsed.data.email === undefined ? {} : { email: parsed.data.email }),
      ...(parsed.data.status === undefined ? {} : { status: parsed.data.status }),
      ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      limit: parsed.data.limit,
    }, marketing.value.hmac)));
  });

  app.get('/api/m2m/marketing/messages/:id', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:message:read');
    if (!authz.ok) return response(authz);
    const send = await marketing.value.campaignSends.findForApi(authenticated.value.tenant.id, c.req.param('id'), marketing.value.hmac);
    if (send === null) return response(err(appError('not_found', 'Marketing message was not found')));
    const events = await marketing.value.events.listByRef(
      authenticated.value.tenant.id,
      'marketing',
      send.id,
    );
    return response(ok({ ...send, events: send.subjectRedacted ? events.map((event) => scrubErasedEmailEvent(event, { redactLink: true })) : events }));
  });

  app.get('/api/m2m/marketing/consent-definitions', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:consent:read');
    if (!authz.ok) return response(authz);
    const definitions = await marketing.value.definitions.list(authenticated.value.tenant.id, 'active');
    const discovered = await Promise.all(definitions.map(async (definition) => {
      const versions = await marketing.value.definitions.listVersions(
        authenticated.value.tenant.id,
        definition.id,
      );
      const current = versions.at(-1);
      return {
        id: definition.id,
        key: definition.key,
        kind: definition.kind,
        label: current?.label ?? definition.key,
        doubleOptIn: definition.doubleOptIn,
        documentRef: definition.documentRef,
      };
    }));
    return response(ok({ definitions: discovered }));
  });

  app.get('/api/m2m/marketing/templates', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const authenticated = await authenticateMarketingApiKey(c.req.raw.headers, deps);
    if (!authenticated.ok) return response(authenticated);
    const authz = authorizeTenant(authenticated.value.ctx, 'marketing:layout:read');
    if (!authz.ok) return response(authz);
    const campaigns = await marketing.value.campaigns.list(authenticated.value.tenant.id);
    return response(ok({
      templates: campaigns
        .filter((campaign) => campaign.status === 'draft' || campaign.status === 'scheduled')
        .map((campaign) => ({ id: campaign.id, name: campaign.name, subject: campaign.subject })),
      layouts: (await marketing.value.layouts.list(authenticated.value.tenant.id))
        .map((layout) => ({ id: layout.id, name: layout.name })),
    }));
  });

  app.post('/api/internal/marketing/tick', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    if (!secretEquals(c.req.header('x-marketing-tick-secret'), marketing.value.tickSecret)) return response(err(unauthorized('Invalid marketing tick secret')));
    const parsed = z.object({ tenantId: z.string().min(1), campaignId: z.string().min(1) }).safeParse(await readJson(c.req.raw));
    return parsed.success
      ? response(await marketing.value.dispatchCampaign(parsed.data.tenantId, parsed.data.campaignId, 'manual'))
      : response(err(validation('Invalid marketing tick payload', parsed.error.flatten())));
  });

  app.get('/api/internal/marketing/tick', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const cronAuthenticated = secretEquals(
      c.req.header('authorization'),
      `Bearer ${marketing.value.cronSecret}`,
    );
    const authenticated = cronAuthenticated
      || secretEquals(c.req.header('x-marketing-tick-secret'), marketing.value.tickSecret);
    const trigger = cronAuthenticated ? 'cron' : 'manual';
    return authenticated
      ? response(await marketing.value.dispatchScheduledMarketing(trigger))
      : response(err(unauthorized('Invalid marketing tick secret')));
  });

};

const snsDeliveryFailures: readonly SnsWebhookDeliveryOutcome[] = [
  'signature_failed',
  'unknown_token',
  'confirm_failed',
  'apply_failed',
];

const logSnsDelivery = (deps: AppDeps, input: {
  tenantId: string | null;
  outcome: SnsWebhookDeliveryOutcome | 'topic_mismatch';
  messageType: SnsWebhookMessageType;
  topicArn?: string;
  errorMessage?: string;
}): void => {
  deps.logger.error([
    '[ses-webhook]',
    `outcome=${input.outcome}`,
    `tenant=${input.tenantId ?? 'unresolved'}`,
    `type=${input.messageType}`,
    `topic=${input.topicArn ?? 'unknown'}`,
    `error=${input.errorMessage ?? 'none'}`,
  ].join(' '));
};

const snsDeliveryRecorder = (deps: AppDeps, marketing: MarketingAppDeps, c: Context) =>
  async (input: {
    tenantId: string | null;
    outcome: SnsWebhookDeliveryOutcome;
    messageType?: SnsWebhookMessageType;
    topicArn?: string;
    errorMessage?: string;
  }): Promise<void> => {
    const messageType = input.messageType
      ?? snsWebhookMessageType(c.req.header('x-amz-sns-message-type'));
    if (snsDeliveryFailures.includes(input.outcome)) {
      logSnsDelivery(deps, { ...input, messageType });
    }
    if (input.tenantId === null) return;
    await marketing.snsDeliveries.record(input.tenantId, {
      tenantId: input.tenantId,
      receivedAt: deps.clock.nowIso(),
      messageType,
      outcome: input.outcome,
      errorMessage: input.errorMessage ?? null,
      sourceIp: c.req.header('x-forwarded-for') ?? null,
      userAgent: c.req.header('user-agent') ?? null,
    });
  };

const FORM_MEDIA_TYPES = new Set(['application/x-www-form-urlencoded', 'multipart/form-data']);

export const isFormContentType = (contentType: string | undefined): boolean =>
  FORM_MEDIA_TYPES.has((contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '');

export const registerPublicMarketingRoutes = (app: Hono<Vars>, deps: AppDeps): void => {
  app.post('/api/webhooks/ses/:webhookToken', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const recordDelivery = snsDeliveryRecorder(deps, marketing.value, c);
    const settings = await marketing.value.sesSettings.findByWebhookToken(c.req.param('webhookToken'));
    if (settings === null) {
      await recordDelivery({
        tenantId: null,
        outcome: 'unknown_token',
        errorMessage: 'No tenant owns this SES webhook token',
      });
      return response(err(appError('not_found', 'Unknown SES webhook')));
    }
    const credentials = await marketing.value.marketingCredentials.resolve(settings.tenantId);
    if (!credentials.ok) return response(credentials);
    const rawBody = await c.req.text();
    const verified = await marketing.value.sns.verify({
      rawBody, headers: Object.fromEntries(c.req.raw.headers.entries()), region: credentials.value.region,
    });
    if (!verified.ok) {
      await recordDelivery({
        tenantId: settings.tenantId, outcome: 'signature_failed', errorMessage: verified.error.message,
      });
      return response(err(appError(verified.error.code, 'SNS message refused')));
    }
    if (verified.value.topicArn !== settings.snsTopicArn) {
      logSnsDelivery(deps, {
        tenantId: settings.tenantId,
        outcome: 'topic_mismatch',
        messageType: verified.value.type,
        topicArn: verified.value.topicArn,
        errorMessage: `Tenant is subscribed to ${settings.snsTopicArn ?? 'no topic'}`,
      });
      return response(ok({ received: true }));
    }
    const recorded = await recordVerifiedMarketingSnsEnvelope({
      identity: apiIdentity({ id: settings.tenantId, slug: '', name: '', status: 'active', plan: 'self_hosted', contentVersion: 1 }),
      capabilities: capabilitiesForPrincipal('webhook'),
    }, { envelope: verified.value }, {
      delivery: marketing.value.delivery, hmac: marketing.value.hmac, clock: deps.clock, ids: deps.ids,
      hash: deps.contentHash,
    });
    if (!recorded.ok) return response(recorded);
    await recordDelivery({ tenantId: settings.tenantId, outcome: 'recorded', messageType: verified.value.type, topicArn: verified.value.topicArn });
    return response(ok({ received: true }));
  });

  app.post('/u/:token', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const result = await unsubscribeOneClick(
      tokenCtx(resolved.value.tenant),
      { token: c.req.param('token') },
      unsubscribeDeps(deps, marketing.value),
    );
    return result.ok ? new Response(null, { status: 200 }) : response(result);
  });

  const tokenFailurePage = async (c: Context<Vars>, tenant: Tenant, token: string, error: AppError): Promise<Response> => html(
    renderHostedErrorPage({
      nonce: pageNonce(c),
      ...await publicPageContext(deps, tenant, c.req.raw),
      path: `/u/${encodeURIComponent(token)}`,
      kind: error.code === 'not_found' ? 'link_invalid' : 'request_failed',
    }),
    HTTP_STATUS_BY_ERROR_CODE[error.code],
  );

  app.post('/u/:token/confirm', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const token = c.req.param('token');
    const ctx = tokenCtx(resolved.value.tenant);
    const result = await unsubscribeOneClick(ctx, { token }, unsubscribeDeps(deps, marketing.value));
    if (!result.ok) return tokenFailurePage(c, resolved.value.tenant, token, result.error);
    const preferences = await getUnsubscribePreferences(
      ctx, { token }, unsubscribeDeps(deps, marketing.value),
    );
    if (!preferences.ok) return tokenFailurePage(c, resolved.value.tenant, token, preferences.error);
    return html(renderPreferenceResultPage({
      nonce: pageNonce(c),
      ...await publicPageContext(deps, resolved.value.tenant, c.req.raw),
      token,
      result: preferences.value.scope === 'all_marketing' ? 'all_unsubscribed' : 'scope_unsubscribed',
      scopeLabel: preferences.value.scopeLabel,
    }));
  });

  app.post('/u/:token/all', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const token = c.req.param('token');
    const result = await unsubscribeAllMarketing(
      tokenCtx(resolved.value.tenant),
      { token },
      unsubscribeDeps(deps, marketing.value),
    );
    if (!result.ok) return tokenFailurePage(c, resolved.value.tenant, token, result.error);
    return html(renderPreferenceResultPage({
      nonce: pageNonce(c),
      ...await publicPageContext(deps, resolved.value.tenant, c.req.raw),
      token,
      result: 'all_unsubscribed',
      scopeLabel: null,
    }));
  });

  app.post('/u/:token/preferences', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const token = c.req.param('token');
    if (!isFormContentType(c.req.header('content-type'))) return c.body(null, 415);
    const form = await c.req.formData().catch(() => null);
    if (form === null) return tokenFailurePage(c, resolved.value.tenant, token, validation('Malformed preferences form'));
    const selectedDefinitionIds = form.getAll('consent').filter((value): value is string => typeof value === 'string');
    const presentDefinitionIds = form.getAll('present-consent').filter((value): value is string => typeof value === 'string');
    const result = await saveMarketingConsentPreferences(tokenCtx(resolved.value.tenant), {
      token,
      selectedDefinitionIds,
      presentDefinitionIds,
      evidence: {
        collectedAt: deps.clock.nowIso(),
        proofRef: `preference:${token}`,
        ...(c.req.header('user-agent') === undefined ? {} : { userAgent: c.req.header('user-agent') }),
      },
      confirmationBaseUrl: await marketingConfirmationBaseUrl(resolved.value.tenant, deps.surfaceOrigins),
    }, {
      ...unsubscribeDeps(deps, marketing.value),
      confirmations: marketing.value.confirmations,
      members: deps.members,
      tenants: deps.tenants,
      outbox: deps.emailOutbox,
      tokens: { nextToken: () => randomBytes(24).toString('base64url') },
    });
    if (!result.ok) {
      const current = result.error.code === 'validation'
        ? await getUnsubscribePreferences(tokenCtx(resolved.value.tenant), { token }, unsubscribeDeps(deps, marketing.value))
        : null;
      if (current?.ok === true && current.value.globallySuppressed) {
        const { language } = await publicPageContext(deps, resolved.value.tenant, c.req.raw);
        return c.redirect(`/u/${encodeURIComponent(token)}?lang=${language}`, 303);
      }
      return tokenFailurePage(c, resolved.value.tenant, token, result.error);
    }
    if (result.value.subscriptionsRefused) {
      const { language } = await publicPageContext(deps, resolved.value.tenant, c.req.raw);
      return c.redirect(`/u/${encodeURIComponent(token)}?lang=${language}&notice=subscriptions-refused`, 303);
    }
    return html(renderPreferenceResultPage({
      nonce: pageNonce(c),
      ...await publicPageContext(deps, resolved.value.tenant, c.req.raw),
      token,
      result: 'saved',
      scopeLabel: null,
      pendingConfirmations: result.value.pendingConfirmations,
    }));
  });

  app.get('/u/:token', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const preferences = await getUnsubscribePreferences(
      tokenCtx(resolved.value.tenant),
      { token: c.req.param('token') },
      unsubscribeDeps(deps, marketing.value),
    );
    if (!preferences.ok) return tokenFailurePage(c, resolved.value.tenant, c.req.param('token'), preferences.error);
    return html(renderPreferencesPage({
      nonce: pageNonce(c),
      ...await publicPageContext(deps, resolved.value.tenant, c.req.raw),
      token: c.req.param('token'),
      ...preferences.value,
      subscriptionsRefused: c.req.query('notice') === 'subscriptions-refused',
    }));
  });

  const signupAgainHref = async (
    marketing: MarketingAppDeps, tenantId: string, token: string, language: Language,
  ): Promise<string | null> => {
    const confirmation = await marketing.confirmations.findByToken(tenantId, token);
    if (confirmation === null) return null;
    const consent = await marketing.marketingConsents.findById(tenantId, confirmation.marketingConsentRowId);
    const formId = consent?.source === 'signup_form' ? consent.evidence['formId'] : undefined;
    if (typeof formId !== 'string') return null;
    const form = await deps.marketingSignup?.forms.findById(tenantId, formId) ?? null;
    return form !== null && await signupFormAvailable(deps, form) ? `/marketing/forms/${encodeURIComponent(form.slug)}?lang=${language}` : null;
  };

  app.get('/marketing/confirm/:token', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const token = c.req.param('token');
    const state = confirmationPageState(
      await marketing.value.confirmations.findByToken(resolved.value.tenant.id, token),
      deps.clock.nowIso(),
    );
    const path = `/marketing/confirm/${encodeURIComponent(token)}`;
    const page = await publicPageContext(deps, resolved.value.tenant, c.req.raw);
    return html(renderConfirmationPage({
      nonce: pageNonce(c),
      ...page,
      path,
      state,
      signupHref: state === 'expired' ? await signupAgainHref(marketing.value, resolved.value.tenant.id, token, page.language) : null,
    }));
  });

  app.post('/marketing/confirm/:token', async (c) => {
    const marketing = requireMarketing(deps);
    if (!marketing.ok) return response(marketing);
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const token = c.req.param('token');
    const tenant = resolved.value.tenant;
    const result = await marketing.value.confirmationTransaction.run(tenant.id, (repos) => confirmMarketingConsent(tokenCtx(tenant), {
      token,
      evidence: {
        collectedAt: deps.clock.nowIso(),
        ...(c.req.header('user-agent') === undefined ? {} : { userAgent: c.req.header('user-agent') }),
      },
    }, {
      ...repos,
      ids: deps.ids,
      clock: deps.clock,
    }));
    // An overlapping post can lose the race for the token after the winner committed; the visitor is then subscribed and must see success.
    const settled = result.ok
      ? 'success'
      : confirmationPageState(await marketing.value.confirmations.findByToken(tenant.id, token), deps.clock.nowIso());
    const state = settled === 'success' ? 'success' : 'expired';
    const path = `/marketing/confirm/${encodeURIComponent(token)}`;
    const page = await publicPageContext(deps, resolved.value.tenant, c.req.raw);
    return html(renderConfirmationPage({
      nonce: pageNonce(c),
      ...page,
      path,
      state,
      signupHref: state === 'expired' ? await signupAgainHref(marketing.value, tenant.id, token, page.language) : null,
    }));
  });

  const legal = async (tenantId: string, slug: string, version?: number) => version === undefined
    ? deps.marketing?.documents.findLatestPublished(tenantId, slug) ?? null
    : deps.marketing?.documents.findPublishedVersion(tenantId, slug, version) ?? null;

  const publishedVersion = (version: TenantDocumentVersion) => ({
    version: version.version,
    publishedAt: version.publishedAt ?? version.createdAt,
  });

  const legalNotFoundPage = async (c: Context<Vars>, tenant: Tenant, status: number): Promise<Response> => html(
    renderHostedErrorPage({ nonce: pageNonce(c), ...await legalPageContext(deps, tenant), path: null, kind: 'document_not_found' }),
    status,
  );

  app.get('/legal/:slug', async (c) => {
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const document = await legal(resolved.value.tenant.id, c.req.param('slug'));
    return document === null
      ? legalNotFoundPage(c, resolved.value.tenant, HTTP_STATUS_BY_ERROR_CODE.not_found)
      : html(renderLegalDocumentPage({
          nonce: pageNonce(c),
          ...await legalPageContext(deps, resolved.value.tenant),
          slug: c.req.param('slug'),
          title: document.document.title,
          content: document.version.content,
          version: publishedVersion(document.version),
          address: 'current',
          latestVersion: document.version.version,
        }));
  });

  app.get('/legal/:slug/v/:version', async (c) => {
    const resolved = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!resolved.ok || resolved.value === null) return response(resolved.ok ? err(tenantNotFound()) : resolved);
    const parsed = z.coerce.number().int().positive().safeParse(c.req.param('version'));
    if (!parsed.success) return legalNotFoundPage(c, resolved.value.tenant, HTTP_STATUS_BY_ERROR_CODE.validation);
    const document = await legal(resolved.value.tenant.id, c.req.param('slug'), parsed.data);
    if (document === null) return legalNotFoundPage(c, resolved.value.tenant, HTTP_STATUS_BY_ERROR_CODE.not_found);
    const latest = await legal(resolved.value.tenant.id, c.req.param('slug'));
    return html(renderLegalDocumentPage({
      nonce: pageNonce(c),
      ...await legalPageContext(deps, resolved.value.tenant),
      slug: c.req.param('slug'),
      title: document.document.title,
      content: document.version.content,
      version: publishedVersion(document.version),
      address: 'permanent',
      latestVersion: latest?.version.version ?? document.version.version,
    }));
  });
};
