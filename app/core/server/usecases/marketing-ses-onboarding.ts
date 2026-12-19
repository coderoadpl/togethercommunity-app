import {
  appError,
  err,
  forbidden,
  normalizeSesWebhookEndpoint,
  notFound,
  ok,
  sanitizeSesProviderError,
  sesIdentitiesOverlap,
  sesTenantResourceName,
  sesVerificationContextMatches,
  tenantSesBroadcastsReady,
  transactionalSesConfigurationSetName,
  TRANSACTIONAL_SES_CONFIGURATION_FAILURE,
  type AppError,
  type EmailTransportBundle,
  type Result,
  type TenantSesSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeOrganization, authorizeRequiredTenant } from '../authorize.js';
import { resolveInheritedEmailOrganizationContext, type OrganizationEmailAccessDeps } from '../organization-context.js';
import type {
  Clock,
  EffectiveEmailTransport,
  MarketingSesCredentialResolver,
  SesAccountIdentities,
  SesMarketingCredentials,
  SesOnboardingControlPlane,
  TenantSesSettingsRepository,
} from '../ports.js';
import { ensureTransactionalSesConfiguration } from './transactional-ses-configuration.js';
import type { SesWebhookBaseUrlResolver } from './ses-webhook-url.js';

export type { SesOnboardingControlPlane } from '../ports.js';

export interface SesOnboardingChecklist {
  credentials: boolean;
  identity: boolean;
  configurationSet: boolean;
  snsSubscription: boolean;
  webhook: boolean;
  footer: boolean;
  productionAccess: boolean;
}

export interface SesOnboardingStatus {
  identityVerified: boolean;
  dkimVerified: boolean;
  identityRegressed: boolean;
  records: { name: string; type: 'CNAME'; value: string }[];
  configurationSetReady: boolean;
  eventDestinationReady: boolean;
  subscriptionConfirmed: boolean;
  feedbackForwardingDisabled: boolean;
  checklist: SesOnboardingChecklist;
}

export interface SesOnboardingDeps {
  emailTransport: EffectiveEmailTransport;
  settings: TenantSesSettingsRepository;
  credentials: MarketingSesCredentialResolver;
  controlPlane: SesOnboardingControlPlane;
  clock: Clock;
  webhookBaseUrl: SesWebhookBaseUrlResolver;
  logger: { warn(message: string): void };
  organizationSenderAccess?: OrganizationEmailAccessDeps;
}

const INHERITED_SES_CONTROL_PLANE_FORBIDDEN = 'SES control-plane operations while using the organization e-mail source require organization ownership';

const prepareOnboarding = async (tenantId: string, deps: SesOnboardingDeps) => {
  const bundle = await deps.emailTransport.read(tenantId);
  const settings = bundle.settings;
  if (settings === null) return err(notFound('Save sender settings before starting SES onboarding'));
  return ok({ tenantId, bundle, settings });
};

const resolveOnboardingRuntime = async (
  prepared: { tenantId: string; bundle: EmailTransportBundle; settings: TenantSesSettings },
  deps: SesOnboardingDeps,
) => {
  const credentials = await deps.credentials.resolve(prepared.tenantId, prepared.bundle);
  if (!credentials.ok) return credentials;
  return ok({
    ...prepared,
    credentials: credentials.value,
    webhookUrl: `${await deps.webhookBaseUrl(prepared.tenantId)}/${prepared.settings.webhookToken}`,
  });
};

const configurationChangedError = (): AppError =>
  appError('conflict', 'The e-mail configuration changed; retry the operation', { reason: 'configuration_changed' });

const store = async (
  deps: Pick<SesOnboardingDeps, 'settings'>,
  tenantId: string,
  settings: TenantSesSettings,
  patch: Partial<TenantSesSettings>,
  transactionalConfigurationRepaired = false,
): Promise<TenantSesSettings> => {
  const next = { ...settings, ...patch, broadcastsEnabled: false };
  if (!transactionalConfigurationRepaired && settings.identityCheckError?.startsWith(TRANSACTIONAL_SES_CONFIGURATION_FAILURE)) {
    next.identityCheckError = settings.identityCheckError;
  }
  next.broadcastsEnabled = tenantSesBroadcastsReady(next);
  return deps.settings.upsert(tenantId, next);
};

const storeVerified = async (
  deps: Pick<SesOnboardingDeps, 'settings'> & { emailTransport: Pick<EffectiveEmailTransport, 'read'> },
  tenantId: string,
  before: EmailTransportBundle,
  fallbackSettings: TenantSesSettings,
  patch: Partial<TenantSesSettings>,
  transactionalConfigurationRepaired = false,
  actorUserId?: string,
): Promise<{ stored: true; settings: TenantSesSettings } | { stored: false; latest: TenantSesSettings | null }> => {
  const latest = await deps.emailTransport.read(tenantId);
  if (!sesVerificationContextMatches(before, latest) || latest.settings === null) {
    return { stored: false, latest: latest.settings };
  }
  const base = latest.settings;
  const next = { ...base, ...patch, broadcastsEnabled: false };
  if (!transactionalConfigurationRepaired && base.identityCheckError?.startsWith(TRANSACTIONAL_SES_CONFIGURATION_FAILURE)) {
    next.identityCheckError = base.identityCheckError;
  }
  next.broadcastsEnabled = tenantSesBroadcastsReady(next);
  if (deps.settings.upsertIfSesStateMatches !== undefined && before.sesStateFingerprint !== undefined) {
    const saved = await deps.settings.upsertIfSesStateMatches(tenantId, next, {
      source: before.source,
      sesStateFingerprint: before.sesStateFingerprint,
      identity: before.settings?.identity ?? fallbackSettings.identity,
      fromAddress: before.settings?.fromAddress ?? fallbackSettings.fromAddress,
      configurationSet: base.configurationSet,
      snsTopicArn: base.snsTopicArn,
      ...(before.source === 'organization' && actorUserId !== undefined ? { requireOrganizationOwnerUserId: actorUserId } : {}),
    });
    return saved === null
      ? { stored: false, latest: (await deps.emailTransport.read(tenantId)).settings }
      : { stored: true, settings: saved };
  }
  return { stored: true, settings: await deps.settings.upsert(tenantId, next) };
};

export const staleSesWebhookEndpoint = (
  settings: Pick<TenantSesSettings, 'snsSubscriptionEndpoint'>,
  webhookUrl: string,
): string | null => {
  const subscribed = settings.snsSubscriptionEndpoint;
  if (subscribed === null) return null;
  return normalizeSesWebhookEndpoint(subscribed) === normalizeSesWebhookEndpoint(webhookUrl)
    ? null
    : subscribed;
};

const supersededTenantWebhook = (endpoint: string, tenantWebhookUrl: string): boolean => {
  try {
    const candidate = new URL(normalizeSesWebhookEndpoint(endpoint));
    const tenant = new URL(normalizeSesWebhookEndpoint(tenantWebhookUrl));
    return candidate.protocol === 'https:'
      && candidate.host !== tenant.host
      && candidate.pathname === tenant.pathname;
  } catch {
    return false;
  }
};

const removeSupersededSubscriptions = async (
  deps: SesOnboardingDeps,
  credentials: SesMarketingCredentials,
  topicArn: string,
  tenantWebhookUrl: string,
  tenantId: string,
): Promise<void> => {
  const subscriptions = await deps.controlPlane.listSubscriptions(credentials, topicArn);
  if (!subscriptions.ok) {
    deps.logger.warn(`[marketing-ses] subscription cleanup failed tenant=${tenantId} step=list error=${subscriptions.error.code}`);
    return;
  }
  for (const subscription of subscriptions.value) {
    if (
      subscription.arn === null
      || !supersededTenantWebhook(subscription.endpoint, tenantWebhookUrl)
    ) continue;
    const removed = await deps.controlPlane.unsubscribe(credentials, subscription.arn);
    if (!removed.ok) {
      deps.logger.warn(`[marketing-ses] subscription cleanup failed tenant=${tenantId} step=unsubscribe error=${removed.error.code}`);
    }
  }
};

const migrateStaleSubscription = async (
  deps: SesOnboardingDeps,
  input: {
    bundle: EmailTransportBundle;
    credentials: SesMarketingCredentials;
    tenantId: string;
    settings: TenantSesSettings;
    topicArn: string;
    webhookUrl: string;
    actorUserId?: string;
  },
): Promise<Result<TenantSesSettings, AppError>> => {
  const stale = staleSesWebhookEndpoint(input.settings, input.webhookUrl);
  if (stale === null) return ok(input.settings);
  const subscription = await deps.controlPlane.ensureSubscription(input.credentials, {
    topicArn: input.topicArn,
    endpoint: input.webhookUrl,
  });
  if (!subscription.ok) return subscription;
  if (!subscription.value.confirmed) {
    deps.logger.warn(`[marketing-ses] subscription migration pending tenant=${input.tenantId}`);
    return ok(input.settings);
  }
  const saved = await storeVerified(deps, input.tenantId, input.bundle, input.settings, {
    snsSubscriptionEndpoint: subscription.value.endpoint,
    snsSubscriptionConfirmedAt: deps.clock.nowIso(),
  }, false, input.actorUserId);
  if (!saved.stored) return err(configurationChangedError());
  const current = saved.settings;
  await removeSupersededSubscriptions(
    deps,
    input.credentials,
    input.topicArn,
    input.webhookUrl,
    input.tenantId,
  );
  return ok(current);
};

export const resubscribeSesWebhookAfterDomainRemoval = async (
  tenantId: string,
  removedDomain: string,
  deps: SesOnboardingDeps,
): Promise<Result<{ endpoint: string } | null, AppError>> => {
  const bundle = await deps.emailTransport.read(tenantId);
  const settings = bundle.settings;
  if (
    settings?.snsSubscriptionEndpoint === null
    || settings?.snsSubscriptionEndpoint === undefined
    || settings.snsTopicArn === null
    || new URL(settings.snsSubscriptionEndpoint).hostname !== removedDomain
  ) {
    return ok(null);
  }
  const credentials = await deps.credentials.resolve(tenantId, bundle);
  if (!credentials.ok) return credentials;
  const webhookUrl = `${await deps.webhookBaseUrl(tenantId)}/${settings.webhookToken}`;
  const migrated = await migrateStaleSubscription(deps, {
    bundle,
    credentials: credentials.value,
    tenantId,
    settings,
    topicArn: settings.snsTopicArn,
    webhookUrl,
  });
  if (!migrated.ok) return migrated;
  return migrated.value.snsSubscriptionEndpoint === null
    ? ok(null)
    : ok({ endpoint: webhookUrl });
};

export const deriveSesOnboardingChecklist = (input: {
  credentialsConfigured: boolean;
  identityVerified: boolean;
  configurationSetReady: boolean;
  subscriptionConfirmed: boolean;
  webhookVerifiedAt: string | null;
  footerConfigured: boolean;
  quotaRefreshed: boolean;
  inSandbox: boolean;
}): SesOnboardingChecklist => ({
  credentials: input.credentialsConfigured,
  identity: input.identityVerified,
  configurationSet: input.configurationSetReady,
  snsSubscription: input.subscriptionConfirmed,
  webhook: input.webhookVerifiedAt !== null,
  footer: input.footerConfigured,
  productionAccess: input.quotaRefreshed && !input.inSandbox,
});

export const startSesIdentityVerification = async (
  ctx: Ctx,
  input: { kind: 'domain' | 'email' },
  deps: SesOnboardingDeps,
) => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:ses:write');
  if (!tenantId.ok) return tenantId;
  const prepared = await prepareOnboarding(tenantId.value, deps);
  if (!prepared.ok) return prepared;
  if (prepared.value.bundle.source === 'organization') {
    const orgContext = await resolveInheritedEmailOrganizationContext(
      ctx,
      tenantId.value,
      deps.organizationSenderAccess,
      INHERITED_SES_CONTROL_PLANE_FORBIDDEN,
    );
    if (!orgContext.ok) return orgContext;
    const orgAccess = authorizeOrganization(
      orgContext.value.octx,
      orgContext.value.organizationId,
      'organization:config-source:write',
    );
    if (!orgAccess.ok) {
      return orgAccess.error.code === 'not_found'
        ? err(forbidden(INHERITED_SES_CONTROL_PLANE_FORBIDDEN))
        : orgAccess;
    }
  }
  const context = await resolveOnboardingRuntime(prepared.value, deps);
  if (!context.ok) return context;
  const started = input.kind === 'domain'
    ? await deps.controlPlane.startDomainIdentity(context.value.credentials, context.value.settings.identity)
    : await deps.controlPlane.startEmailIdentity(context.value.credentials, context.value.settings.identity);
  return started.ok
    ? ok({
      identity: context.value.settings.identity,
      kind: input.kind,
      records: started.value.records,
    })
    : started;
};

export const provisionSesInfrastructure = async (
  ctx: Ctx,
  deps: SesOnboardingDeps,
) => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:ses:write');
  if (!tenantId.ok) return tenantId;
  const prepared = await prepareOnboarding(tenantId.value, deps);
  if (!prepared.ok) return prepared;
  if (prepared.value.bundle.source === 'organization') {
    const orgContext = await resolveInheritedEmailOrganizationContext(
      ctx,
      tenantId.value,
      deps.organizationSenderAccess,
      INHERITED_SES_CONTROL_PLANE_FORBIDDEN,
    );
    if (!orgContext.ok) return orgContext;
    const orgAccess = authorizeOrganization(
      orgContext.value.octx,
      orgContext.value.organizationId,
      'organization:config-source:write',
    );
    if (!orgAccess.ok) {
      return orgAccess.error.code === 'not_found'
        ? err(forbidden(INHERITED_SES_CONTROL_PLANE_FORBIDDEN))
        : orgAccess;
    }
  }
  const context = await resolveOnboardingRuntime(prepared.value, deps);
  if (!context.ok) return context;
  const actorUserId = ctx.identity.userId;
  const name = sesTenantResourceName(context.value.tenantId);
  let current = context.value.settings;
  const configurationSet = await deps.controlPlane.ensureConfigurationSet(context.value.credentials, current.configurationSet ?? name);
  if (!configurationSet.ok) return configurationSet;
  if (current.configurationSet !== configurationSet.value.name) {
    const saved = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
      configurationSet: configurationSet.value.name,
    }, false, actorUserId);
    if (!saved.stored) return err(configurationChangedError());
    current = saved.settings;
  }
  const topic = await deps.controlPlane.ensureTopic(context.value.credentials, name);
  if (!topic.ok) return topic;
  if (current.snsTopicArn !== topic.value.arn) {
    const saved = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
      snsTopicArn: topic.value.arn,
    }, false, actorUserId);
    if (!saved.stored) return err(configurationChangedError());
    current = saved.settings;
  }
  const migrated = await migrateStaleSubscription(deps, {
    bundle: context.value.bundle,
    credentials: context.value.credentials,
    tenantId: context.value.tenantId,
    settings: current,
    topicArn: topic.value.arn,
    webhookUrl: context.value.webhookUrl,
    actorUserId,
  });
  if (!migrated.ok) return migrated;
  current = migrated.value;
  const subscription = await deps.controlPlane.ensureSubscription(context.value.credentials, {
    topicArn: topic.value.arn,
    endpoint: context.value.webhookUrl,
  });
  if (!subscription.ok) return subscription;
  if (subscription.value.confirmed || staleSesWebhookEndpoint(current, context.value.webhookUrl) === null) {
    const saved = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
      snsSubscriptionEndpoint: subscription.value.endpoint,
      snsSubscriptionConfirmedAt: subscription.value.confirmed
        ? current.snsSubscriptionConfirmedAt ?? deps.clock.nowIso()
        : null,
    }, false, actorUserId);
    if (!saved.stored) return err(configurationChangedError());
    current = saved.settings;
  }
  const destination = await deps.controlPlane.ensureEventDestination(context.value.credentials, {
    configurationSet: configurationSet.value.name,
    topicArn: topic.value.arn,
    engagementTracking: true,
  });
  if (!destination.ok) return destination;
  const transactionalDestination = await ensureTransactionalSesConfiguration(context.value.credentials, current, deps.controlPlane);
  const savedTransactional = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
    identityCheckError: transactionalDestination.ok ? null : sanitizeSesProviderError(transactionalDestination.error.message),
  }, transactionalDestination.ok, actorUserId);
  if (!savedTransactional.stored) return err(configurationChangedError());
  current = savedTransactional.settings;
  if (!transactionalDestination.ok) return transactionalDestination;
  let feedbackForwardingDisabled = false;
  if (subscription.value.confirmed) {
    const feedback = await deps.controlPlane.disableFeedbackForwarding(
      context.value.credentials,
      current.identity,
    );
    if (!feedback.ok) return feedback;
    feedbackForwardingDisabled = true;
  }
  const quota = await deps.controlPlane.readQuota(context.value.credentials);
  if (!quota.ok) return quota;
  const savedQuota = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
    quotaRatePerSec: quota.value.ratePerSecond,
    quotaDaily: quota.value.daily,
    quotaSentLast24Hours: quota.value.sentLast24Hours,
    quotaRefreshedAt: deps.clock.nowIso(),
    inSandbox: quota.value.inSandbox,
  }, false, actorUserId);
  if (!savedQuota.stored) return err(configurationChangedError());
  current = savedQuota.settings;
  return ok({
    configurationSet: current.configurationSet ?? configurationSet.value.name,
    topicArn: current.snsTopicArn ?? topic.value.arn,
    subscriptionEndpoint: subscription.value.endpoint,
    subscriptionConfirmed: subscription.value.confirmed,
    feedbackForwardingDisabled,
  });
};

export const pollSesOnboarding = async (
  ctx: Ctx,
  deps: SesOnboardingDeps,
): Promise<Result<SesOnboardingStatus, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:ses:write');
  if (!tenantId.ok) return tenantId;
  const prepared = await prepareOnboarding(tenantId.value, deps);
  if (!prepared.ok) return prepared;
  if (prepared.value.bundle.source === 'organization') {
    const orgContext = await resolveInheritedEmailOrganizationContext(
      ctx,
      tenantId.value,
      deps.organizationSenderAccess,
      INHERITED_SES_CONTROL_PLANE_FORBIDDEN,
    );
    if (!orgContext.ok) return orgContext;
    const orgAccess = authorizeOrganization(
      orgContext.value.octx,
      orgContext.value.organizationId,
      'organization:config-source:write',
    );
    if (!orgAccess.ok) {
      return orgAccess.error.code === 'not_found'
        ? err(forbidden(INHERITED_SES_CONTROL_PLANE_FORBIDDEN))
        : orgAccess;
    }
  }
  const context = await resolveOnboardingRuntime(prepared.value, deps);
  if (!context.ok) return context;
  const actorUserId = ctx.identity.userId;
  const identity = await deps.controlPlane.readIdentity(context.value.credentials, context.value.settings.identity);
  if (!identity.ok) return identity;
  const wasVerified = context.value.settings.identityVerifiedAt !== null;
  const identityReady = identity.value.verified && identity.value.dkimVerified;
  const verified = await storeVerified(deps, context.value.tenantId, context.value.bundle, context.value.settings, {
    identityVerifiedAt: identityReady
      ? context.value.settings.identityVerifiedAt ?? deps.clock.nowIso()
      : null,
  }, false, actorUserId);
  if (!verified.stored) return err(configurationChangedError());
  let current = verified.settings;
  let subscriptionMigrationPending = false;
  let subscriptionWasStale = false;
  if (current.snsTopicArn !== null) {
    subscriptionWasStale = staleSesWebhookEndpoint(current, context.value.webhookUrl) !== null;
    const migrated = await migrateStaleSubscription(deps, {
      bundle: context.value.bundle,
      credentials: context.value.credentials,
      tenantId: context.value.tenantId,
      settings: current,
      topicArn: current.snsTopicArn,
      webhookUrl: context.value.webhookUrl,
      actorUserId,
    });
    if (!migrated.ok) return migrated;
    current = migrated.value;
    subscriptionMigrationPending = staleSesWebhookEndpoint(current, context.value.webhookUrl) !== null;
  }
  let configurationSetReady = false;
  let eventDestinationReady = false;
  let observedSubscription: boolean | null = null;
  const { configurationSet, snsTopicArn } = current;
  if (configurationSet !== null && snsTopicArn !== null) {
    const repaired = await ensureTransactionalSesConfiguration(context.value.credentials, current, deps.controlPlane);
    if (!repaired.ok) {
      deps.logger.warn(`[marketing-ses] transactional repair failed tenant=${context.value.tenantId} error=${repaired.error.code}`);
      await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
        identityCheckError: sanitizeSesProviderError(repaired.error.message),
      }, false, actorUserId);
      return repaired;
    }
    const clearedError = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
      identityCheckError: null,
    }, true, actorUserId);
    if (!clearedError.stored) return err(configurationChangedError());
    current = clearedError.settings;
    const infrastructure = await deps.controlPlane.readInfrastructure(context.value.credentials, {
      configurationSet,
      transactionalConfigurationSet: transactionalSesConfigurationSetName(configurationSet),
      topicArn: snsTopicArn,
      endpoint: context.value.webhookUrl,
      subscribedEndpoint: current.snsSubscriptionEndpoint,
    });
    if (!infrastructure.ok) return infrastructure;
    configurationSetReady = infrastructure.value.configurationSetReady;
    eventDestinationReady = infrastructure.value.eventDestinationReady;
    observedSubscription = infrastructure.value.subscriptionConfirmed;
  }
  const subscriptionConfirmed = subscriptionMigrationPending
    ? current.snsSubscriptionConfirmedAt !== null
    : observedSubscription ?? current.snsSubscriptionConfirmedAt !== null;
  let feedbackForwardingDisabled = false;
  if (observedSubscription === true) {
    const feedback = await deps.controlPlane.disableFeedbackForwarding(context.value.credentials, current.identity);
    if (!feedback.ok) return feedback;
    feedbackForwardingDisabled = true;
  }
  const quota = await deps.controlPlane.readQuota(context.value.credentials);
  if (!quota.ok) return quota;
  const finalized = await storeVerified(deps, context.value.tenantId, context.value.bundle, current, {
    webhookVerifiedAt: subscriptionMigrationPending
      ? current.webhookVerifiedAt
      : configurationSetReady && eventDestinationReady && subscriptionConfirmed
      ? current.webhookVerifiedAt
      : null,
    ...(observedSubscription === null || subscriptionMigrationPending ? {} : {
      snsSubscriptionConfirmedAt: observedSubscription
        ? current.snsSubscriptionConfirmedAt ?? deps.clock.nowIso()
        : null,
    }),
    identityCheckedAt: deps.clock.nowIso(),
    identityCheckError: null,
    quotaRatePerSec: quota.value.ratePerSecond,
    quotaDaily: quota.value.daily,
    quotaSentLast24Hours: quota.value.sentLast24Hours,
    quotaRefreshedAt: deps.clock.nowIso(),
    inSandbox: quota.value.inSandbox,
  }, false, actorUserId);
  if (!finalized.stored) return err(configurationChangedError());
  current = finalized.settings;
  if (
    !subscriptionMigrationPending
    && !subscriptionWasStale
    && observedSubscription === true
    && current.webhookVerifiedAt !== null
    && current.snsTopicArn !== null
    && current.snsSubscriptionEndpoint !== null
    && normalizeSesWebhookEndpoint(current.snsSubscriptionEndpoint)
      === normalizeSesWebhookEndpoint(context.value.webhookUrl)
  ) {
    await removeSupersededSubscriptions(
      deps,
      context.value.credentials,
      current.snsTopicArn,
      context.value.webhookUrl,
      context.value.tenantId,
    );
  }
  return ok({
    identityVerified: identityReady,
    dkimVerified: identity.value.dkimVerified,
    identityRegressed: wasVerified && !identityReady,
    records: identity.value.records,
    configurationSetReady,
    eventDestinationReady,
    subscriptionConfirmed,
    feedbackForwardingDisabled,
    checklist: deriveSesOnboardingChecklist({
      credentialsConfigured: true,
      identityVerified: identityReady,
      configurationSetReady: configurationSetReady && eventDestinationReady,
      subscriptionConfirmed,
      webhookVerifiedAt: current.webhookVerifiedAt,
      footerConfigured: current.footerLegalName.trim() !== '' && current.footerAddress.trim() !== '',
      quotaRefreshed: current.quotaRefreshedAt !== null,
      inSandbox: current.inSandbox,
    }),
  });
};

const readIdentityStatus = async (
  tenantId: string,
  settings: TenantSesSettings,
  deps: Pick<SesOnboardingDeps, 'clock' | 'credentials'> & { controlPlane: Pick<SesOnboardingControlPlane, 'readIdentity'> },
  bundle?: EmailTransportBundle,
): Promise<{ patch: Partial<TenantSesSettings>; checkedWith: SesMarketingCredentials | null }> => {
  const identityCheckedAt = deps.clock.nowIso();
  const credentials = await deps.credentials.resolve(tenantId, bundle);
  if (!credentials.ok) {
    return { patch: { identityCheckedAt, identityCheckError: sanitizeSesProviderError(credentials.error.message) }, checkedWith: null };
  }
  const identity = await deps.controlPlane.readIdentity(credentials.value, settings.identity);
  if (!identity.ok) {
    return { patch: { identityCheckedAt, identityCheckError: sanitizeSesProviderError(identity.error.message) }, checkedWith: null };
  }
  return {
    patch: {
      identityVerifiedAt: identity.value.verified && identity.value.dkimVerified
        ? settings.identityVerifiedAt ?? identityCheckedAt
        : null,
      identityCheckedAt,
      identityCheckError: null,
    },
    checkedWith: credentials.value,
  };
};

export const refreshTenantSesIdentityStatus = async (
  tenantId: string,
  settings: TenantSesSettings,
  deps: Pick<SesOnboardingDeps, 'clock' | 'credentials' | 'settings'> & {
    emailTransport?: Pick<EffectiveEmailTransport, 'read'>;
    controlPlane: Pick<SesOnboardingControlPlane, 'readIdentity'>;
  },
  bundle?: EmailTransportBundle,
): Promise<TenantSesSettings> => {
  const { patch } = await readIdentityStatus(tenantId, settings, deps, bundle);
  if (deps.emailTransport !== undefined && bundle !== undefined) {
    const saved = await storeVerified(
      { settings: deps.settings, emailTransport: deps.emailTransport },
      tenantId,
      bundle,
      settings,
      patch,
    );
    return saved.stored ? saved.settings : saved.latest ?? settings;
  }
  return store(deps, tenantId, settings, patch);
};

const checkTenantSesIdentity = async (
  tenantId: string,
  settings: TenantSesSettings,
  deps: SesOnboardingDeps,
  bundle: EmailTransportBundle,
): Promise<TenantSesSettings> => {
  const { patch, checkedWith } = await readIdentityStatus(tenantId, settings, deps, bundle);
  if (checkedWith === null || settings.configurationSet === null || settings.snsTopicArn === null) {
    const saved = await storeVerified(deps, tenantId, bundle, settings, patch);
    return saved.stored ? saved.settings : saved.latest ?? settings;
  }
  const webhookUrl = `${await deps.webhookBaseUrl(tenantId)}/${settings.webhookToken}`;
  const migrated = await migrateStaleSubscription(deps, {
    bundle,
    credentials: checkedWith,
    tenantId,
    settings,
    topicArn: settings.snsTopicArn,
    webhookUrl,
  });
  if (!migrated.ok) {
    if (migrated.error.code === 'conflict') {
      return (await deps.emailTransport.read(tenantId)).settings ?? settings;
    }
    const saved = await storeVerified(deps, tenantId, bundle, settings, {
      ...patch,
      identityCheckError: sanitizeSesProviderError(migrated.error.message),
    });
    return saved.stored ? saved.settings : saved.latest ?? settings;
  }
  let current = migrated.value;
  const repaired = await ensureTransactionalSesConfiguration(checkedWith, current, deps.controlPlane);
  if (!repaired.ok) {
    deps.logger.warn(`[marketing-ses] transactional repair failed tenant=${tenantId} error=${repaired.error.code}`);
    const saved = await storeVerified(deps, tenantId, bundle, current, {
      ...patch,
      identityCheckError: sanitizeSesProviderError(repaired.error.message),
    });
    return saved.stored ? saved.settings : saved.latest ?? current;
  }
  const cleared = await storeVerified(deps, tenantId, bundle, current, { identityCheckError: null }, true);
  if (!cleared.stored) return cleared.latest ?? current;
  current = cleared.settings;
  const subscriptionMigrationPending = staleSesWebhookEndpoint(current, webhookUrl) !== null;
  const infrastructure = await deps.controlPlane.readInfrastructure(
    checkedWith,
    {
      configurationSet: current.configurationSet ?? settings.configurationSet,
      transactionalConfigurationSet: transactionalSesConfigurationSetName(
        current.configurationSet ?? settings.configurationSet,
      ),
      topicArn: current.snsTopicArn ?? settings.snsTopicArn,
      endpoint: webhookUrl,
      subscribedEndpoint: current.snsSubscriptionEndpoint,
    },
  );
  if (!infrastructure.ok) {
    const saved = await storeVerified(deps, tenantId, bundle, current, {
      ...patch,
      identityCheckError: sanitizeSesProviderError(infrastructure.error.message),
    });
    return saved.stored ? saved.settings : saved.latest ?? current;
  }
  const confirmed = {
    ...patch,
    snsSubscriptionConfirmedAt: subscriptionMigrationPending
      ? current.snsSubscriptionConfirmedAt
      : infrastructure.value.subscriptionConfirmed
        ? current.snsSubscriptionConfirmedAt ?? deps.clock.nowIso()
        : null,
  };
  const saved = await storeVerified(deps, tenantId, bundle, current, infrastructure.value.configurationSetReady
    ? confirmed
    : {
      ...confirmed,
      configurationSet: null,
      webhookVerifiedAt: subscriptionMigrationPending ? current.webhookVerifiedAt : null,
    });
  return saved.stored ? saved.settings : saved.latest ?? current;
};

export const listSesIdentities = async (
  ctx: Ctx,
  deps: SesOnboardingDeps,
): Promise<Result<SesAccountIdentities, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:ses:write');
  if (!tenantId.ok) return tenantId;
  const bundle = await deps.emailTransport.read(tenantId.value);
  const credentials = await deps.credentials.resolve(tenantId.value, bundle);
  if (!credentials.ok) return credentials;
  const listed = await deps.controlPlane.listIdentities(credentials.value);
  if (!listed.ok || bundle.source === 'workspace') return listed;
  const own = bundle.settings?.identity ?? '';
  return ok({ ...listed.value, identities: listed.value.identities.filter((entry) => sesIdentitiesOverlap(entry.identity, own)) });
};

export const refreshSesIdentity = async (
  ctx: Ctx,
  deps: SesOnboardingDeps,
): Promise<Result<TenantSesSettings, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'scheduler:dispatch');
  if (!tenantId.ok) return tenantId;
  const bundle = await deps.emailTransport.read(tenantId.value);
  const settings = bundle.settings;
  if (settings === null) return err(notFound('SES sender settings do not exist'));
  return ok(await checkTenantSesIdentity(tenantId.value, settings, deps, bundle));
};

export const sendSesSimulatorTest = async (
  ctx: Ctx,
  deps: SesOnboardingDeps,
) => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:ses:write');
  if (!tenantId.ok) return tenantId;
  const prepared = await prepareOnboarding(tenantId.value, deps);
  if (!prepared.ok) return prepared;
  if (prepared.value.bundle.source === 'organization') {
    const orgContext = await resolveInheritedEmailOrganizationContext(
      ctx,
      tenantId.value,
      deps.organizationSenderAccess,
      INHERITED_SES_CONTROL_PLANE_FORBIDDEN,
    );
    if (!orgContext.ok) return orgContext;
    const orgAccess = authorizeOrganization(
      orgContext.value.octx,
      orgContext.value.organizationId,
      'organization:config-source:write',
    );
    if (!orgAccess.ok) {
      return orgAccess.error.code === 'not_found'
        ? err(forbidden(INHERITED_SES_CONTROL_PLANE_FORBIDDEN))
        : orgAccess;
    }
  }
  const context = await resolveOnboardingRuntime(prepared.value, deps);
  if (!context.ok) return context;
  if (context.value.settings.configurationSet === null) {
    return err(notFound('Create the SES configuration set before sending a simulator test'));
  }
  const sent = await deps.controlPlane.sendSimulator(context.value.credentials, {
    from: {
      address: context.value.settings.fromAddress,
      name: context.value.settings.fromName,
    },
    to: 'bounce@simulator.amazonses.com',
    configurationSet: context.value.settings.configurationSet,
  });
  return sent.ok
    ? ok({
      messageId: sent.value.messageId,
      webhookVerifiedAt: context.value.settings.webhookVerifiedAt,
      waitingForWebhook: context.value.settings.webhookVerifiedAt === null,
    })
    : sent;
};
