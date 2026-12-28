import {
  appError,
  canonicalPublicDnsHost,
  customDomainRecords,
  CUSTOM_DOMAIN_ADDS_PER_HOUR,
  CUSTOM_DOMAIN_CHECKS_PER_HOUR,
  err,
  MAX_CUSTOM_DOMAINS_PER_TENANT,
  mergeDomainRecords,
  pendingCustomDomainExpiresAt,
  normalizeCustomDomain,
  normalizeDnsCustomDomain,
  notFound,
  ok,
  rateLimited,
  tenantDomainStatus,
  validation,
  type AppError,
  type Notification,
  type Result,
  type TenantDomain,
  type TenantDomainEventKind,
  type TenantRouting,
} from '#core/domain/index.js';

import { DNS_DOMAIN_REASONS } from '#core/domain/dns-domain-reasons.js';
import { canonicalTenantDomain } from '#core/domain/surface-domain.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  Clock,
  DomainProvisioner,
  IdGenerator,
  NotificationRepository,
  PublicRateLimitRepository,
  RealtimeBusPort,
  TenantAccessReader,
  TenantDomainEventRepository,
  TenantDomainRepository,
  StorageCorsCache,
  StorageProvider,
  TenantSecretResolver,
} from '../ports.js';
import { invalidateSurfaceOrigins, type SurfaceOriginDeps } from '../surface-origin.js';
import { customDomainOrigin, tenantOriginUrl, tenantUrl, type TenantUrlDeps } from '../tenant-url.js';
import { resolveStorageConfiguration } from './storage-assets.js';

export interface TenantRoutingDeps {
  tenantDomains: TenantDomainRepository;
  clock?: Clock;
  storageCorsCache?: StorageCorsCache | undefined;
  routing: TenantUrlDeps;
  customDomainTarget: string;
  customDomainApexARecord?: string | undefined;
}

export interface TenantDomainDeps extends TenantRoutingDeps {
  domainEvents: TenantDomainEventRepository;
  provisioner: DomainProvisioner;
  rateLimit: PublicRateLimitRepository;
  notifications: NotificationRepository;
  tenantAccess: TenantAccessReader;
  realtimeBus: RealtimeBusPort;
  ids: IdGenerator;
  clock: Clock;
  storage: StorageProvider;
  secretResolver: TenantSecretResolver;
  surfaceOrigins: SurfaceOriginDeps;
  logger?: { warn(message: string): void } | undefined;
  resubscribeSesWebhookAfterDomainRemoval?: ((
    tenantId: string,
    domain: string,
  ) => Promise<Result<{ endpoint: string } | null, AppError>>) | undefined;
}

const HOUR_MS = 60 * 60 * 1000;
/** One message for every rejected attach: a specific one would report what other workspaces hold. */
const DOMAIN_UNAVAILABLE = 'This domain cannot be connected. An unverified reservation may become available later.';
const MISCONFIGURED_ALERT_AFTER_MS = 24 * HOUR_MS;
const TENANT_DOMAIN_CHECK_BATCH = 25;
const TENANT_DOMAIN_EXPIRY_BUDGET_MS = 8_000;
const TENANT_DOMAIN_EXPIRY_REFRESH_BUDGET_MS = 4_000;
/**
 * A refresh spends up to five provider calls, so only one deadline for the whole
 * operation keeps it under the serverless `maxDuration` of 30 s.
 */
export const TENANT_DOMAIN_REFRESH_BUDGET_MS = 12_000;
export const TENANT_DOMAIN_CHECK_TIME_BUDGET_MS = 20_000;

const domainRecords = (domain: TenantDomain, deps: TenantRoutingDeps) =>
  domain.provider === 'dns' ? domain.records : mergeDomainRecords(
    domain.records,
    customDomainRecords({
      domain: domain.domain,
      target: deps.customDomainTarget,
      apexARecord: deps.customDomainApexARecord,
      verification: domain.verification,
    }),
  );

const recordIsVerified = (domain: TenantDomain, record: TenantDomain['records'][number]): boolean => {
  if (domain.provider === 'dns') {
    return record.purpose === 'ownership'
      ? domain.ownershipVerifiedAt !== null && !domain.verification.some((required) =>
        required.type === record.type && required.name === record.name && required.value === record.value)
      : domain.verified && domain.routingVerifiedAt !== null;
  }
  return domain.verified || (record.purpose === 'ownership' &&
    (domain.providerVerified || domain.ownershipVerifiedAt !== null) && !domain.verification.some(
      (required) => required.type === record.type && required.name === record.name && required.value === record.value,
    ));
};

const routingView = async (
  tenantId: string,
  tenantSlug: string | null,
  domains: TenantDomain[],
  deps: TenantRoutingDeps,
): Promise<TenantRouting> => {
  const custom = domains.filter((domain) => domain.kind === 'custom');
  const tenantOrigin = new URL(tenantUrl(tenantSlug, '/', deps.routing)).origin;
  const verifiedCustomOrigins = custom
    .filter((domain) => domain.verified)
    .map((domain) => customDomainOrigin(domain.domain, deps.routing));
  const storageCorsOrigins = [...new Set([tenantOrigin, ...verifiedCustomOrigins])];
  const cachedCors = await deps.storageCorsCache?.read(tenantId) ?? null;
  const expiredDomains = await deps.tenantDomains.listExpiredDomains(tenantId, MAX_CUSTOM_DOMAINS_PER_TENANT);
  return {
    tenantHost: new URL(tenantOrigin).host,
    storageCorsOrigins,
    canonicalOrigin: tenantOriginUrl({ slug: tenantSlug, customDomain: canonicalTenantDomain(domains)?.domain ?? null }, deps.routing),
    expiredCustomDomains: expiredDomains.filter((domain) => !custom.some((row) => row.domain === domain)),
    customDomains: custom.map((domain) => ({
      domain: domain.domain,
      verified: domain.verified,
      status: domain.provider === 'dns' && !domain.verified ? 'pending-dns' : tenantDomainStatus(domain),
      records: domainRecords(domain, deps).map((record) => ({
        ...record,
        status: recordIsVerified(domain, record) ? 'verified' as const : 'pending' as const,
      })),
      heldUntil: pendingCustomDomainExpiresAt(domain),
      lastCheckedAt: domain.lastCheckedAt,
      lastError: domain.lastError,
      storageCorsStatus: domain.verified
        ? cachedCors?.results.find((result) =>
          result.origin === customDomainOrigin(domain.domain, deps.routing))?.status ?? 'unknown'
        : 'unknown',
    })),
    customDomainTarget: deps.customDomainTarget,
    apexDomainsSupported: deps.customDomainApexARecord !== undefined,
    canAddCustomDomain: custom.length < MAX_CUSTOM_DOMAINS_PER_TENANT || custom.some((domain) => {
      const heldUntil = pendingCustomDomainExpiresAt(domain);
      return heldUntil !== null && deps.clock !== undefined && Date.parse(heldUntil) <= Date.parse(deps.clock.nowIso());
    }),
  };
};

const readRouting = async (
  tenantId: string,
  tenantSlug: string | null,
  deps: TenantRoutingDeps,
): Promise<TenantRouting> =>
  await routingView(tenantId, tenantSlug, await deps.tenantDomains.listByTenant(tenantId), deps);

const probeDomainStorageCors = async (
  row: TenantDomain,
  deps: Pick<TenantDomainDeps, 'clock' | 'routing' | 'secretResolver' | 'storage' | 'storageCorsCache'>,
  options: { requireConfigured: boolean },
): Promise<Result<undefined, AppError>> => {
  if (!row.verified || deps.storageCorsCache === undefined) return ok(undefined);
  const configuration = await resolveStorageConfiguration(row.tenantId, deps.secretResolver);
  if (!configuration.ok) {
    return !options.requireConfigured && configuration.error.code === 'integration_not_configured'
      ? ok(undefined)
      : err(configuration.error);
  }
  const origin = customDomainOrigin(row.domain, deps.routing);
  const probed = await deps.storage.probeCors(configuration.value, [origin]);
  const existing = await deps.storageCorsCache.read(row.tenantId);
  const result = probed[0] ?? { origin, status: 'unknown' as const };
  if (result.status === 'unknown') {
    return err(appError(
      'integration_unavailable',
      'The storage CORS probe could not confirm this origin.',
    ));
  }
  await deps.storageCorsCache.write(row.tenantId, {
    checkedAt: existing?.checkedAt ?? deps.clock.nowIso(),
    results: [
      ...(existing?.results.filter((entry) => entry.origin !== origin) ?? []),
      result,
    ],
  });
  return ok(undefined);
};

const recordVerifiedDomainStorageCors = async (
  row: TenantDomain,
  deps: Pick<TenantDomainDeps, 'clock' | 'logger' | 'routing' | 'secretResolver' | 'storage' | 'storageCorsCache'>,
): Promise<void> => {
  const probed = await probeDomainStorageCors(row, deps, { requireConfigured: false });
  if (!probed.ok) {
    deps.logger?.warn(
      `[tenant-domain] storage CORS probe failed tenant=${row.tenantId} domain=${row.domain} error=${probed.error.message}`,
    );
  }
};

export const getTenantRouting = async (
  ctx: Ctx,
  deps: TenantRoutingDeps,
): Promise<Result<TenantRouting, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:domain:read');
  if (!tenant.ok) return tenant;
  return ok(await readRouting(tenant.value, ctx.identity.tenantSlug, deps));
};

const appendEvent = async (
  deps: TenantDomainDeps,
  input: {
    tenantId: string;
    domain: string;
    kind: TenantDomainEventKind;
    actorUserId: string | null;
    detail: string | null;
  },
): Promise<void> => {
  await deps.domainEvents.append(input.tenantId, {
    id: deps.ids.nextId(),
    tenantId: input.tenantId,
    domain: input.domain,
    kind: input.kind,
    actorUserId: input.actorUserId,
    detail: input.detail,
    at: deps.clock.nowIso(),
  });
};

const notifyOwners = async (
  deps: TenantDomainDeps,
  input: {
    tenantId: string;
    domainId: string;
    domain: string;
    kind: Extract<Notification['kind'], 'tenant-domain-verified' | 'tenant-domain-error'>;
  },
): Promise<boolean> => {
  const owners = (await deps.tenantAccess.listStaffForTenant(input.tenantId))
    .filter((staff) => staff.staffRole === 'owner');
  if (owners.length === 0) return false;
  const createdAt = deps.clock.nowIso();
  const inserted = await deps.notifications.insertMany(
    input.tenantId,
    owners.map((owner) => ({
      id: deps.ids.nextId(),
      tenantId: input.tenantId,
      recipientUserId: owner.userId,
      kind: input.kind,
      payload: {
        rootPostId: null,
        postId: null,
        contextKind: 'tenant' as const,
        contextId: null,
        courseId: null,
        eventId: null,
        domain: input.domain,
        lessonName: '',
        authorDisplay: null,
        authorAvatarUrl: null,
        snippet: '',
      },
      sourceKey: `${input.kind}:${input.domainId}`,
      readAt: null,
      createdAt,
    })),
  );
  for (const notification of inserted) {
    deps.realtimeBus.publish({
      kind: 'notification',
      tenantId: notification.tenantId,
      recipientUserId: notification.recipientUserId,
      notificationId: notification.id,
      notificationKind: notification.kind,
      createdAt: notification.createdAt,
    });
  }
  return inserted.length > 0;
};

const findCustomDomain = async (
  tenantId: string,
  domain: string,
  deps: TenantRoutingDeps,
): Promise<TenantDomain | null> =>
  (await deps.tenantDomains.listByTenant(tenantId))
    .find((row) => row.kind === 'custom' && row.domain === domain.trim().toLowerCase()) ?? null;

const claimHourlyBudget = async (
  input: { scope: string; tenantId: string; limit: number },
  deps: TenantDomainDeps,
): Promise<boolean> => {
  const now = Date.parse(deps.clock.nowIso());
  const windowStartedAt = now - (now % HOUR_MS);
  return deps.rateLimit.claim({
    scope: input.scope,
    key: input.tenantId,
    windowStartedAt: new Date(windowStartedAt).toISOString(),
    expiresAt: new Date(windowStartedAt + 2 * HOUR_MS).toISOString(),
    limit: input.limit,
  });
};

const preserveOverdueOwnership = async (
  row: TenantDomain, deps: TenantDomainDeps, at: string,
  deadline = AbortSignal.timeout(TENANT_DOMAIN_REFRESH_BUDGET_MS),
): Promise<Result<boolean, AppError>> => {
  const heldUntil = pendingCustomDomainExpiresAt(row);
  if (heldUntil === null) return ok(true);
  if (Date.parse(heldUntil) > Date.parse(at) || row.provider === 'manual' || row.provider !== deps.provisioner.provider) return ok(false);
  const observed = row.provider === 'dns'
    ? await deps.provisioner.verify(row.domain, { ownershipToken: row.ownershipToken ?? '', signal: deadline })
    : await deps.provisioner.status(row.domain, { signal: deadline });
  if (!observed.ok) return observed;
  if (deadline.aborted || (row.provider === 'dns' && (observed.value.dnsProof === undefined ||
    (!observed.value.dnsProof.ownership && observed.value.dnsProof.pendingMessage === DNS_DOMAIN_REASONS.unavailable)))) {
    return err(appError('unavailable', 'The domain ownership check could not be completed.'));
  }
  const proved = row.provider === 'dns' ? observed.value.dnsProof?.ownership === true
    : observed.value.verified && (!observed.value.misconfigured || (row.verification.length > 0 && observed.value.verification.length === 0));
  if (proved) {
    const now = deps.clock.nowIso();
    await deps.tenantDomains.patch(row.tenantId, row.id, { ownershipVerifiedAt: now, lastCheckedAt: now },
      row.provider === 'dns' && row.ownershipToken !== null ? { provider: 'dns', ownershipToken: row.ownershipToken } : undefined);
  }
  return ok(proved);
};

const expireRequestedDomain = async (
  row: TenantDomain, deps: TenantDomainDeps, budgetMs = TENANT_DOMAIN_REFRESH_BUDGET_MS,
): Promise<Result<boolean, AppError>> => {
  const result = await deps.tenantDomains.withHostLock(row.domain, async (tenantDomains, domainEvents) => {
    const current = await tenantDomains.findAnyByDomain(row.domain);
    if (current === null || current.id !== row.id || current.tenantId !== row.tenantId) return ok(false);
    const at = deps.clock.nowIso();
    const heldUntil = pendingCustomDomainExpiresAt(current);
    if (heldUntil === null || Date.parse(heldUntil) > Date.parse(at)) return ok(false);
    const locked = { ...deps, tenantDomains, domainEvents };
    const deadline = AbortSignal.timeout(budgetMs);
    const proof = await preserveOverdueOwnership(current, locked, at, deadline);
    if (!proof.ok) return proof;
    if (proof.value) return ok(false);
    const removed = await tenantDomains.expirePending(row.tenantId, row.id, { at, eventId: deps.ids.nextId() });
    if (removed && current.provider === 'vercel' && deps.provisioner.provider === 'vercel') {
      const detached = await deps.provisioner.remove(row.domain, { signal: deadline });
      if (!detached.ok) return detached;
    }
    return ok(removed);
  }, (outcome) => outcome.ok);
  if (!result.ok) {
    await deps.tenantDomains.patch(row.tenantId, row.id, { lastCheckedAt: deps.clock.nowIso() },
      row.provider === 'dns' && row.ownershipToken !== null ? { provider: 'dns', ownershipToken: row.ownershipToken } : undefined);
  }
  return result;
};

const insertOrDetach = async (
  deps: TenantDomainDeps,
  row: TenantDomain,
  attachmentCreated: boolean,
  at: string,
): Promise<TenantDomain | null> => {
  try {
    return await deps.tenantDomains.insert(row.tenantId, row, { at, eventId: `pending-expired:${row.id}` });
  } catch (cause) {
    if (attachmentCreated) await deps.provisioner.remove(row.domain);
    throw cause;
  }
};

const addTenantDomainUnderLock = async (
  ctx: Ctx,
  input: { domain: string },
  deps: TenantDomainDeps,
): Promise<Result<{ previousTenantId: string | null }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  const dns = deps.provisioner.provider === 'dns';
  const normalized = dns
    ? normalizeDnsCustomDomain(input.domain, deps.routing.baseDomain)
    : normalizeCustomDomain(input.domain, deps.routing.baseDomain, deps.customDomainApexARecord);
  if (!normalized.ok) return normalized;
  const domain = normalized.value;
  const appHost = new URL(deps.routing.appBaseUrl).hostname;
  const platformHost = dns ? canonicalPublicDnsHost(appHost) : appHost;
  if (domain === platformHost || (dns && (domain === deps.customDomainTarget ||
    (platformHost !== null && domain.endsWith(`.${platformHost}`))))) {
    return err(validation('That address already belongs to the platform'));
  }
  const owned = await deps.tenantDomains.listByTenant(tenant.value);
  const renewingExpired = owned.some((row) => {
    const heldUntil = pendingCustomDomainExpiresAt(row);
    return row.domain === domain && heldUntil !== null && Date.parse(heldUntil) <= Date.parse(deps.clock.nowIso());
  });
  if (owned.filter((row) => row.kind === 'custom').length - Number(renewingExpired) >= MAX_CUSTOM_DOMAINS_PER_TENANT) {
    return err(appError(
      'conflict',
      `A workspace can hold at most ${String(MAX_CUSTOM_DOMAINS_PER_TENANT)} custom domains`,
    ));
  }
  const previous = await deps.tenantDomains.findAnyByDomain(domain);
  const at = deps.clock.nowIso();
  if (previous !== null) {
    const proof = await preserveOverdueOwnership(previous, deps, at);
    if (!proof.ok) return proof;
  }
  const current = previous === null ? null : await deps.tenantDomains.findAnyByDomain(domain);
  const heldUntil = current === null ? null : pendingCustomDomainExpiresAt(current);
  if (current !== null && (heldUntil === null || Date.parse(heldUntil) > Date.parse(at))) {
    return err(appError('conflict', DOMAIN_UNAVAILABLE));
  }
  const reuseExpiredAttachment = current?.provider === 'vercel' && deps.provisioner.provider === 'vercel' &&
    heldUntil !== null && Date.parse(heldUntil) <= Date.parse(at);
  const added = await deps.provisioner.add(domain, {
    signal: AbortSignal.timeout(TENANT_DOMAIN_REFRESH_BUDGET_MS),
    ...(reuseExpiredAttachment ? { reuseExpiredAttachment: true } : {}),
  });
  if (!added.ok) return added;
  if (dns && added.value.ownershipToken === undefined) {
    return err(appError('internal', 'The domain ownership record could not be created'));
  }
  const now = deps.clock.nowIso();
  // A provider reports `verified` as soon as the platform account owns the name, which
  // says nothing about where its DNS points. Only a check that also sees `misconfigured`
  // false may flip a row, because a verified row is a trusted auth origin.
  const inserted = await insertOrDetach(deps, {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    domain,
    kind: 'custom',
    verified: false,
    provider: deps.provisioner.provider,
    providerVerified: false,
    verification: added.value.verification,
    records: dns ? added.value.records : mergeDomainRecords(customDomainRecords({
      domain,
      target: deps.customDomainTarget,
      apexARecord: deps.customDomainApexARecord,
      verification: added.value.verification,
    }), added.value.records),
    ownershipToken: dns ? added.value.ownershipToken ?? null : null,
    ownershipVerifiedAt: null,
    routingVerifiedAt: null,
    createdAt: now,
    verifiedAt: null,
    lastCheckedAt: null,
    lastError: null,
  }, added.value.attachmentCreated === true, at);
  if (inserted === null) {
    return err(appError('conflict', DOMAIN_UNAVAILABLE));
  }
  await appendEvent(deps, {
    tenantId: tenant.value,
    domain,
    kind: 'domain_added',
    actorUserId: ctx.identity.userId,
    detail: deps.provisioner.provider,
  });
  return ok({ previousTenantId: previous?.tenantId ?? null });
};

export const addTenantDomain = async (
  ctx: Ctx, input: { domain: string }, deps: TenantDomainDeps,
): Promise<Result<TenantRouting, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  const normalized = deps.provisioner.provider === 'dns'
    ? normalizeDnsCustomDomain(input.domain, deps.routing.baseDomain)
    : normalizeCustomDomain(input.domain, deps.routing.baseDomain, deps.customDomainApexARecord);
  if (!normalized.ok) return normalized;
  const budget = await claimHourlyBudget(
    { scope: 'tenant-domain-add', tenantId: tenant.value, limit: CUSTOM_DOMAIN_ADDS_PER_HOUR }, deps,
  );
  if (!budget) return err(rateLimited('Too many domains added in the last hour. Try again later.'));
  const added = await deps.tenantDomains.withHostLock(normalized.value, (tenantDomains, domainEvents) =>
    addTenantDomainUnderLock(ctx, { domain: normalized.value }, { ...deps, tenantDomains, domainEvents }));
  if (!added.ok) return added;
  if (added.value.previousTenantId !== null) invalidateSurfaceOrigins(added.value.previousTenantId, deps.surfaceOrigins);
  return ok(await readRouting(tenant.value, ctx.identity.tenantSlug, deps));
};

const afterDomainVerified = async (row: TenantDomain, deps: TenantDomainDeps): Promise<void> => {
  invalidateSurfaceOrigins(row.tenantId, deps.surfaceOrigins);
  await notifyOwners(deps, {
    tenantId: row.tenantId,
    domainId: row.id,
    domain: row.domain,
    kind: 'tenant-domain-verified',
  });
  await recordVerifiedDomainStorageCors(row, deps);
};

const refreshLegacyDomain = async (
  row: TenantDomain,
  deps: TenantDomainDeps,
  actorUserId: string | null,
  deadline: AbortSignal,
): Promise<Result<TenantDomain, AppError>> => {
  const observed = await deps.provisioner.status(row.domain, { signal: deadline });
  const state = observed.ok && !observed.value.verified
    ? await deps.provisioner.verify(row.domain, { signal: deadline })
    : observed;
  const records = mergeDomainRecords(
    domainRecords(row, deps),
    observed.ok ? observed.value.records : [],
    state.ok ? state.value.records : [],
  );
  const now = deps.clock.nowIso();
  if (!state.ok) {
    // Our own deadline fired: recording a failure would blame the provider for a
    // budget the caller ran out of. The stamp still moves, or the row this deadline
    // keeps cutting short would be picked first by every following tick and starve
    // every other tenant.
    if (deadline.aborted) {
      await deps.tenantDomains.patch(row.tenantId, row.id, {
        lastCheckedAt: now, records,
        ...(observed.ok ? { providerVerified: observed.value.verified && (!observed.value.misconfigured || (row.verification.length > 0 && observed.value.verification.length === 0)), verification: observed.value.verification } : {}),
      });
      return state;
    }
    const patched = await deps.tenantDomains.patch(row.tenantId, row.id, {
      lastCheckedAt: now,
      lastError: state.error.message,
      records,
      ...(observed.ok ? { providerVerified: observed.value.verified && (!observed.value.misconfigured || (row.verification.length > 0 && observed.value.verification.length === 0)), verification: observed.value.verification } : {}),
    });
    if (patched === null) return err(notFound('This domain is no longer connected'));
    // The trail is evidence, and a domain that keeps failing the same way would add
    // one row per tick to it, so only a change is worth recording.
    if (row.lastError !== state.error.message) {
      await appendEvent(deps, {
        tenantId: row.tenantId,
        domain: row.domain,
        kind: 'domain_check_failed',
        actorUserId,
        detail: state.error.message,
      });
    }
    return state;
  }
  // A provisioner is never allowed to demote: manual mode has no opinion at all,
  // and an operator-verified row stays verified until an operator says otherwise.
  const ownershipProved = state.value.verified && (!state.value.misconfigured || (row.verification.length > 0 && state.value.verification.length === 0));
  const progress = {
    providerVerified: ownershipProved,
    ...(ownershipProved ? { ownershipVerifiedAt: row.ownershipVerifiedAt ?? now } : {}),
    verification: state.value.verification,
    records,
    lastCheckedAt: now,
    lastError: null,
  } as const;
  if (!row.verified && state.value.verified && !state.value.misconfigured) {
    const flipped = await deps.tenantDomains.markVerified(row.tenantId, row.id, {
      ...progress,
      verifiedAt: now,
    }, { id: deps.ids.nextId(), actorUserId });
    if (flipped !== null) {
      await afterDomainVerified(flipped, deps);
      return ok(flipped);
    }
  }
  const patched = await deps.tenantDomains.patch(row.tenantId, row.id, progress);
  if (patched === null) return err(notFound('This domain is no longer connected'));
  return ok(patched);
};

const dnsWriteResult = async (row: TenantDomain, deps: TenantDomainDeps, updated: TenantDomain | null): Promise<Result<TenantDomain, AppError>> => {
  const persisted = updated ?? (await deps.tenantDomains.listByTenant(row.tenantId)).find((candidate) =>
    candidate.id === row.id && candidate.provider === 'dns' && candidate.ownershipToken === row.ownershipToken,
  );
  return persisted === undefined ? err(notFound('This domain is no longer connected')) : ok(persisted);
};

const refreshDnsDomain = async (
  row: TenantDomain,
  deps: TenantDomainDeps,
  actorUserId: string | null,
  deadline: AbortSignal,
): Promise<Result<TenantDomain, AppError>> => {
  if (row.ownershipToken === null) return err(validation(DNS_DOMAIN_REASONS.missingOwnershipRecord));
  const expected = { provider: 'dns' as const, ownershipToken: row.ownershipToken };
  const observed = await deps.provisioner.verify(row.domain, { ownershipToken: row.ownershipToken, signal: deadline });
  const now = deps.clock.nowIso();
  if (deadline.aborted) {
    const stamped = await deps.tenantDomains.patch(row.tenantId, row.id, { lastCheckedAt: now }, expected);
    if (stamped === null) {
      const persisted = await dnsWriteResult(row, deps, null);
      if (!persisted.ok || persisted.value.verified) return persisted;
    }
    return err(appError('unavailable', DNS_DOMAIN_REASONS.unavailable));
  }
  const proof = observed.ok ? observed.value.dnsProof : undefined;
  const ownership = proof?.ownership === true;
  if (ownership && proof?.routing === true && proof.pendingMessage === null) {
    const flipped = await deps.tenantDomains.markVerified(row.tenantId, row.id, {
      records: row.records,
      verification: [],
      providerVerified: true,
      ownershipVerifiedAt: now,
      routingVerifiedAt: now,
      verifiedAt: now,
      lastCheckedAt: now,
      lastError: null,
    }, { id: deps.ids.nextId(), actorUserId }, expected);
    if (flipped !== null) await afterDomainVerified(flipped, deps);
    return dnsWriteResult(row, deps, flipped);
  }
  const patched = await deps.tenantDomains.patch(row.tenantId, row.id, {
    verification: ownership ? [] : row.records.filter((record) => record.purpose === 'ownership')
      .map(({ type, name, value }) => ({ type, name, value })),
    providerVerified: false,
    ownershipVerifiedAt: row.ownershipVerifiedAt ?? (ownership ? now : null),
    routingVerifiedAt: null,
    lastCheckedAt: now,
    lastError: proof?.pendingMessage ?? DNS_DOMAIN_REASONS.unavailable,
  }, expected);
  return dnsWriteResult(row, deps, patched);
};

const refreshTenantDomain = async (
  row: TenantDomain,
  deps: TenantDomainDeps,
  actorUserId: string | null,
  deadline: AbortSignal,
): Promise<Result<TenantDomain, AppError>> => {
  const dnsSelected = deps.provisioner.provider === 'dns';
  const dnsRow = row.provider === 'dns';
  if (row.verified && (dnsRow || dnsSelected)) return ok(row);
  if (dnsRow !== dnsSelected) {
    return err(validation(dnsSelected
      ? DNS_DOMAIN_REASONS.readdForDns
      : DNS_DOMAIN_REASONS.dnsDisabled));
  }
  return dnsRow ? refreshDnsDomain(row, deps, actorUserId, deadline)
    : refreshLegacyDomain(row, deps, actorUserId, deadline);
};

export const checkTenantDomain = async (
  ctx: Ctx,
  input: { domain: string },
  deps: TenantDomainDeps,
): Promise<Result<TenantRouting, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  const row = await findCustomDomain(tenant.value, input.domain, deps);
  if (row === null) return err(notFound('This domain is not connected to your workspace'));
  const budget = await claimHourlyBudget(
    { scope: 'tenant-domain-check', tenantId: tenant.value, limit: CUSTOM_DOMAIN_CHECKS_PER_HOUR },
    deps,
  );
  if (!budget) {
    return err(rateLimited('Too many domain checks in the last hour. Try again later.'));
  }
  const expiry = await expireRequestedDomain(row, deps);
  if (!expiry.ok) return expiry;
  if (expiry.value) {
    invalidateSurfaceOrigins(row.tenantId, deps.surfaceOrigins);
    return err(notFound('This pending domain expired. Add it again to start a new ownership check.'));
  }
  const refreshed = await refreshTenantDomain(
    row,
    deps,
    ctx.identity.userId,
    AbortSignal.timeout(TENANT_DOMAIN_REFRESH_BUDGET_MS),
  );
  if (!refreshed.ok) return refreshed;
  return ok(await readRouting(tenant.value, ctx.identity.tenantSlug, deps));
};

export const checkTenantDomainStorageCors = async (
  ctx: Ctx,
  input: { domain: string },
  deps: TenantDomainDeps,
): Promise<Result<TenantRouting, AppError>> => {
  const tenant = authorizeTenant(ctx, 'integration:test');
  if (!tenant.ok) return tenant;
  const row = await findCustomDomain(tenant.value, input.domain, deps);
  if (row === null || !row.verified) return err(notFound('This verified domain is not connected to your workspace'));
  const budget = await claimHourlyBudget(
    { scope: 'tenant-domain-storage-cors-check', tenantId: tenant.value, limit: CUSTOM_DOMAIN_CHECKS_PER_HOUR },
    deps,
  );
  if (!budget) {
    return err(rateLimited('Too many domain checks in the last hour. Try again later.'));
  }
  const probed = await probeDomainStorageCors(row, deps, { requireConfigured: true });
  if (!probed.ok) return probed;
  return ok(await readRouting(tenant.value, ctx.identity.tenantSlug, deps));
};

export interface TenantDomainRemoval {
  routing: TenantRouting;
  /** Set when the request itself arrived on the domain that just disappeared. */
  redirectTo: string | null;
}

const removeConnectedDomain = async (
  ctx: Ctx, tenantId: string, row: TenantDomain, deps: TenantDomainDeps,
): Promise<Result<void, AppError>> => {
  if (row.provider !== 'dns' && deps.provisioner.provider !== 'dns') {
    const removed = await deps.provisioner.remove(row.domain);
    if (!removed.ok) return removed;
  }
  const rowRemoved = await deps.tenantDomains.remove(tenantId, row.id, {
    id: deps.ids.nextId(), actorUserId: ctx.identity.userId, at: deps.clock.nowIso(),
  });
  if (!rowRemoved) return err(notFound('This domain is not connected to your workspace'));
  await appendEvent(deps, {
    tenantId,
    domain: row.domain,
    kind: 'domain_removed',
    actorUserId: ctx.identity.userId,
    detail: null,
  });
  return ok(undefined);
};

export const removeTenantDomain = async (
  ctx: Ctx,
  input: { domain: string; requestHost?: string },
  deps: TenantDomainDeps,
): Promise<Result<TenantDomainRemoval, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  const row = await findCustomDomain(tenant.value, input.domain, deps);
  if (row === null) return err(notFound('This domain is not connected to your workspace'));
  const removed = await deps.tenantDomains.withHostLock(row.domain, async (tenantDomains, domainEvents) => {
    const current = await tenantDomains.findAnyByDomain(row.domain);
    if (current === null || current.id !== row.id || current.tenantId !== tenant.value) {
      return err(notFound('This domain is not connected to your workspace'));
    }
    return removeConnectedDomain(ctx, tenant.value, row, { ...deps, tenantDomains, domainEvents });
  });
  invalidateSurfaceOrigins(tenant.value, deps.surfaceOrigins);
  if (!removed.ok) return removed;
  const resubscribed = await deps.resubscribeSesWebhookAfterDomainRemoval?.(
    tenant.value,
    row.domain,
  );
  if (resubscribed !== undefined && !resubscribed.ok) {
    deps.logger?.warn(
      `[tenant-domain] SES webhook resubscribe failed tenant=${tenant.value} domain=${row.domain} error=${resubscribed.error.message}`,
    );
    await appendEvent(deps, {
      tenantId: tenant.value,
      domain: row.domain,
      kind: 'ses_webhook_resubscribe_failed',
      actorUserId: ctx.identity.userId,
      detail: resubscribed.error.message,
    });
  }
  if (resubscribed !== undefined && resubscribed.ok && resubscribed.value !== null) {
    await appendEvent(deps, {
      tenantId: tenant.value,
      domain: row.domain,
      kind: 'ses_webhook_resubscribed',
      actorUserId: ctx.identity.userId,
      detail: resubscribed.value.endpoint,
    });
  }
  const requestHost = input.requestHost?.toLowerCase().replace(/:\d+$/, '') ?? null;
  return ok({
    routing: await readRouting(tenant.value, ctx.identity.tenantSlug, deps),
    redirectTo: requestHost === row.domain
      ? tenantUrl(ctx.identity.tenantSlug, '/panel/settings#addresses', deps.routing)
      : null,
  });
};

export interface TenantDomainCheckResult {
  checked: number;
  verified: number;
  failed: number;
  alerted: number;
}

export const runTenantDomainChecks = async (
  deps: TenantDomainDeps,
): Promise<Result<TenantDomainCheckResult, AppError>> => {
  const result: TenantDomainCheckResult = { checked: 0, verified: 0, failed: 0, alerted: 0 };
  const expiryStartedAt = Date.parse(deps.clock.nowIso());
  const expired = await deps.tenantDomains.listExpiredPending(deps.clock.nowIso(), TENANT_DOMAIN_CHECK_BATCH);
  for (const row of expired) {
    if (Date.parse(deps.clock.nowIso()) - expiryStartedAt + TENANT_DOMAIN_EXPIRY_REFRESH_BUDGET_MS > TENANT_DOMAIN_EXPIRY_BUDGET_MS) break;
    try {
      const removed = await expireRequestedDomain(row, deps, TENANT_DOMAIN_EXPIRY_REFRESH_BUDGET_MS);
      if (!removed.ok) {
        result.failed += 1;
        continue;
      }
      if (removed.value) invalidateSurfaceOrigins(row.tenantId, deps.surfaceOrigins);
    } catch {
      result.failed += 1;
      deps.logger?.warn('[tenant-domain] An expired reservation could not be cleaned up.');
    }
  }
  // Manual mode reports no verification at all, so a tick could only learn nothing and
  // then blame correct DNS for the operator flip that is actually missing.
  if (deps.provisioner.provider === 'manual') return ok(result);
  const startedAt = Date.parse(deps.clock.nowIso());
  const pending = await deps.tenantDomains.listOldestPendingPerTenant(
    TENANT_DOMAIN_CHECK_BATCH, deps.provisioner.provider === 'dns' ? ['dns'] : ['manual', 'vercel'], deps.clock.nowIso(),
  );
  for (const row of pending) {
    const heldUntil = pendingCustomDomainExpiresAt(row);
    if (heldUntil !== null && Date.parse(heldUntil) <= Date.parse(deps.clock.nowIso())) continue;
    // A row only starts when its own refresh deadline still fits the tick, and a row that
    // deadline did cut short is left for the next tick rather than counted as a provider
    // failure it never had. Progress is per row, so deferring costs nothing.
    const elapsed = Date.parse(deps.clock.nowIso()) - startedAt;
    if (elapsed + TENANT_DOMAIN_REFRESH_BUDGET_MS > TENANT_DOMAIN_CHECK_TIME_BUDGET_MS) break;
    const deadline = AbortSignal.timeout(TENANT_DOMAIN_REFRESH_BUDGET_MS);
    const refreshed = await refreshTenantDomain(row, deps, null, deadline).catch(() => {
      deps.logger?.warn('[tenant-domain] A scheduled domain check could not be completed.');
      return err(appError('unavailable', 'The domain check could not be completed.'));
    });
    if (!refreshed.ok && deadline.aborted) break;
    result.checked += 1;
    if (!refreshed.ok) {
      result.failed += 1;
      continue;
    }
    if (refreshed.value.verified) {
      result.verified += 1;
      continue;
    }
    if (startedAt - Date.parse(row.createdAt) < MISCONFIGURED_ALERT_AFTER_MS) continue;
    const alerted = await notifyOwners(deps, {
      tenantId: row.tenantId,
      domainId: row.id,
      domain: row.domain,
      kind: 'tenant-domain-error',
    });
    if (alerted) result.alerted += 1;
  }
  return ok(result);
};
