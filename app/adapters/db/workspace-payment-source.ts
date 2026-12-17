import { and, eq, exists, getTableColumns, gte, isNotNull, isNull, like, not, notLike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { organizationStripeEndpointSchema, paymentGroupOfStripeMode, type StripeMode } from '#core/domain/index.js';
import type {
  StoredSecretEnvelope,
  WorkspacePaymentEvidence,
  WorkspacePaymentModeSnapshot,
  WorkspacePaymentSnapshot,
  WorkspacePaymentSourceRepository,
} from '#core/server/ports.js';

import { boundedAdvisoryLock, lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { lockOrganizationStripeSlot } from './organization-stripe.js';
import { holdsDirectOwnerGrant, holdsOrganizationOwnership } from './organizations.js';
import { paymentCredentialDigest, paymentDatabaseClockIso, paymentDatabaseTime, paymentLinkRevisionRows, paymentSwitchRows } from './payment-source-evidence.js';
import {
  checkoutConsentCaptures,
  checkoutSnapshots,
  couponCheckoutSessions,
  coupons,
  memberEvents,
  members,
  memberSubscriptions,
  orders,
  organizationAuditEvents,
  organizationSecrets,
  organizationStripeEndpoints,
  organizations,
  paymentEventRejections,
  processedPaymentEvents,
  productPrices,
  providerCustomerOwners,
  tenantAuditEvents,
  tenantConfigSources,
  tenantSecrets,
  tenants,
} from './schema.js';

const WORKSPACE_STRIPE_KEYS = {
  live: { key: 'stripe.restrictedKey', webhookSecret: 'stripe.webhookSecret', endpointId: 'stripe.webhookEndpointId' },
  test: { key: 'stripe.testRestrictedKey', webhookSecret: 'stripe.testWebhookSecret', endpointId: 'stripe.testWebhookEndpointId' },
} as const;

const ORGANIZATION_KEY = { live: 'stripe.restrictedKey', test: 'stripe.testRestrictedKey' } as const;

const envelopeOf = (row: StoredSecretEnvelope | null | undefined): StoredSecretEnvelope | null =>
  row == null ? null : { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag };

const sourceRow = (tenantId: string, mode: StripeMode) => and(
  eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, paymentGroupOfStripeMode(mode)),
);

const workspaceKey = alias(tenantSecrets, 'workspace_key');
const workspaceWebhookSecret = alias(tenantSecrets, 'workspace_webhook_secret');
const workspaceEndpointId = alias(tenantSecrets, 'workspace_endpoint_id');

export const readWorkspacePaymentModeRows = async (db: Db, tenantId: string, mode: StripeMode, observeSwitch: boolean, organizationId?: string) => {
  const keys = WORKSPACE_STRIPE_KEYS[mode];
  const latest = paymentSwitchRows(db, tenantId, mode, tenants.organizationId).as('latest_switch');
  const link = paymentLinkRevisionRows(db, tenantId).as('payment_link');
  const [row] = await db.select({
    organizationId: tenants.organizationId,
    source: tenantConfigSources.source,
    organizationKey: getTableColumns(organizationSecrets),
    organizationEndpoint: getTableColumns(organizationStripeEndpoints),
    workspaceKey: getTableColumns(workspaceKey),
    workspaceWebhookSecret: getTableColumns(workspaceWebhookSecret),
    workspaceEndpointId: getTableColumns(workspaceEndpointId),
    latestSwitch: { id: latest.id, organizationId: latest.organizationId, at: latest.at, data: latest.data },
    linkRevision: link.revision,
    observedAt: observeSwitch ? paymentDatabaseClockIso : sql<null>`null`,
  }).from(tenants)
    .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, paymentGroupOfStripeMode(mode))))
    .leftJoin(organizationSecrets, and(eq(organizationSecrets.organizationId, tenants.organizationId), eq(organizationSecrets.key, ORGANIZATION_KEY[mode])))
    .leftJoin(organizationStripeEndpoints, and(eq(organizationStripeEndpoints.organizationId, tenants.organizationId), eq(organizationStripeEndpoints.mode, mode)))
    .leftJoin(workspaceKey, and(eq(workspaceKey.tenantId, tenants.id), eq(workspaceKey.key, keys.key)))
    .leftJoin(workspaceWebhookSecret, and(eq(workspaceWebhookSecret.tenantId, tenants.id), eq(workspaceWebhookSecret.key, keys.webhookSecret)))
    .leftJoin(workspaceEndpointId, and(eq(workspaceEndpointId.tenantId, tenants.id), eq(workspaceEndpointId.key, keys.endpointId)))
    .leftJoinLateral(latest, observeSwitch ? sql`true` : sql`false`)
    .leftJoinLateral(link, observeSwitch ? sql`true` : sql`false`).where(and(eq(tenants.id, tenantId),
      organizationId === undefined ? undefined : eq(tenants.organizationId, organizationId)));
  return row;
};

export const workspacePaymentModeSnapshot = (
  row: Awaited<ReturnType<typeof readWorkspacePaymentModeRows>>,
): WorkspacePaymentModeSnapshot => {
  const endpoint = row?.organizationEndpoint;
  return {
    source: row?.source ?? 'workspace',
    organizationEndpointReadable: organizationStripeEndpointSchema.safeParse(endpoint).success,
    evidence: {
      organizationKey: envelopeOf(row?.organizationKey),
      organizationEndpoint: endpoint == null ? null
        : { endpointId: endpoint.endpointId, ciphertext: endpoint.ciphertext, iv: endpoint.iv, authTag: endpoint.authTag },
      workspaceKey: envelopeOf(row?.workspaceKey),
      workspaceWebhookSecret: envelopeOf(row?.workspaceWebhookSecret),
      workspaceEndpointId: envelopeOf(row?.workspaceEndpointId),
    },
  };
};

const readWorkspacePaymentMode = async (db: Db, tenantId: string, mode: StripeMode) =>
  workspacePaymentModeSnapshot(await readWorkspacePaymentModeRows(db, tenantId, mode, false));

const holdsOwnCredential = (evidence: WorkspacePaymentEvidence): boolean =>
  evidence.workspaceKey !== null || evidence.workspaceWebhookSecret !== null || evidence.workspaceEndpointId !== null;

const sameEnvelope = (left: StoredSecretEnvelope | null, right: StoredSecretEnvelope | null): boolean =>
  left === null || right === null
    ? left === right
    : left.ciphertext === right.ciphertext && left.iv === right.iv && left.authTag === right.authTag;

const sameEvidence = (left: WorkspacePaymentEvidence, right: WorkspacePaymentEvidence): boolean =>
  sameEnvelope(left.organizationKey, right.organizationKey)
  && sameEnvelope(left.organizationEndpoint, right.organizationEndpoint)
  && left.organizationEndpoint?.endpointId === right.organizationEndpoint?.endpointId
  && sameEnvelope(left.workspaceKey, right.workspaceKey)
  && sameEnvelope(left.workspaceWebhookSecret, right.workspaceWebhookSecret)
  && sameEnvelope(left.workspaceEndpointId, right.workspaceEndpointId);

const SIMULATED_EVENT = 'sim\\_evt\\_%';
const SIMULATED_COUPON_SESSION = 'simulated\\_%';
const FREE_CHECKOUT_SESSION = 'free\\_%';

// A provider reference of unknown mode may still need the account being replaced in either mode.
const providerObjectsPresent = (db: Db, tenantId: string, mode: StripeMode) => {
  const one = { one: sql`1` };
  const live = mode === 'live';
  const simulatedCheckout = (reference: typeof processedPaymentEvents.objectId | typeof couponCheckoutSessions.providerSessionId | typeof checkoutSnapshots.providerSessionId) =>
    exists(db.select(one).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.provider, 'simulated'),
      sql`${orders.providerObjectIds}->>'checkoutSession' = ${reference}`)));
  return sql<boolean>`${or(
      exists(db.select(one).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.provider, 'stripe'), eq(orders.mode, mode)))),
      exists(db.select(one).from(memberSubscriptions).where(and(eq(memberSubscriptions.tenantId, tenantId),
        eq(memberSubscriptions.provider, 'stripe'), eq(memberSubscriptions.mode, mode)))),
      exists(db.select(one).from(productPrices).where(and(eq(productPrices.tenantId, tenantId), isNotNull(productPrices.providerPriceId)))),
      exists(db.select(one).from(coupons).where(and(eq(coupons.tenantId, tenantId),
        or(isNotNull(coupons.stripeCouponId), isNotNull(coupons.stripePromotionCodeId))))),
      exists(db.select(one).from(couponCheckoutSessions).where(and(eq(couponCheckoutSessions.tenantId, tenantId),
        isNotNull(couponCheckoutSessions.providerSessionId), notLike(couponCheckoutSessions.providerSessionId, SIMULATED_COUPON_SESSION),
        not(simulatedCheckout(couponCheckoutSessions.providerSessionId))))),
      exists(db.select(one).from(providerCustomerOwners).where(and(eq(providerCustomerOwners.tenantId, tenantId),
        eq(providerCustomerOwners.provider, 'stripe')))),
      exists(db.select(one).from(members).where(and(eq(members.tenantId, tenantId),
        sql`coalesce(${members.externalCustomerIds}->>'stripe', '') <> ''`))),
      exists(db.select(one).from(checkoutSnapshots).where(and(eq(checkoutSnapshots.tenantId, tenantId),
        or(eq(checkoutSnapshots.mode, mode), isNull(checkoutSnapshots.mode)), isNotNull(checkoutSnapshots.providerSessionId),
        notLike(checkoutSnapshots.providerSessionId, SIMULATED_COUPON_SESSION), notLike(checkoutSnapshots.providerSessionId, FREE_CHECKOUT_SESSION),
        not(simulatedCheckout(checkoutSnapshots.providerSessionId))))),
      exists(db.select(one).from(processedPaymentEvents).where(and(eq(processedPaymentEvents.tenantId, tenantId),
        live ? notLike(processedPaymentEvents.id, 'test:%') : like(processedPaymentEvents.id, 'test:%'),
        notLike(processedPaymentEvents.id, SIMULATED_EVENT), not(simulatedCheckout(processedPaymentEvents.objectId))))),
      exists(db.select(one).from(checkoutConsentCaptures).where(and(eq(checkoutConsentCaptures.tenantId, tenantId),
        like(checkoutConsentCaptures.id, 'stripe:%')))),
      live ? exists(db.select(one).from(paymentEventRejections).where(eq(paymentEventRejections.tenantId, tenantId))) : sql`false`,
      live ? exists(db.select(one).from(memberEvents).where(and(eq(memberEvents.tenantId, tenantId),
        eq(memberEvents.type, 'subscription-adopted')))) : sql`false`,
    )}`;
};

const checkoutInFlight = (db: Db, tenantId: string, mode: StripeMode, since: string) =>
  exists(db.select({ one: sql`1` }).from(checkoutSnapshots).where(and(
    eq(checkoutSnapshots.tenantId, tenantId), isNull(checkoutSnapshots.providerSessionId),
    eq(checkoutSnapshots.mode, mode), gte(checkoutSnapshots.createdAt, since),
  )));

const freshSwitchRefusal = async (db: Db, tenantId: string, mode: StripeMode, since: string) => {
  const [row] = await db.select({
    reason: sql<'provider_objects_present' | 'checkout_in_progress' | null>`case
      when ${providerObjectsPresent(db, tenantId, mode)} is not false then 'provider_objects_present'
      when ${checkoutInFlight(db, tenantId, mode, since)} then 'checkout_in_progress'
      else null
    end`,
  }).from(tenants).where(eq(tenants.id, tenantId));
  return row === undefined ? 'provider_objects_present' : row.reason;
};

const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const workspaceOf = async (db: Db, tenantId: string) => (await db.select({ slug: tenants.slug, organizationId: tenants.organizationId })
  .from(tenants).where(eq(tenants.id, tenantId)))[0];

const snapshotOf = async (
  db: Db,
  tenantId: string,
  workspace: { slug: string; organizationId: string | null } | undefined,
): Promise<WorkspacePaymentSnapshot> => {
  const organizationId = workspace?.organizationId ?? null;
  const [organization] = organizationId === null ? [] : await db.select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
    .from(organizations).where(eq(organizations.id, organizationId));
  return {
    workspaceSlug: workspace?.slug ?? null,
    organization: organization ?? null,
    modes: { live: await readWorkspacePaymentMode(db, tenantId, 'live'), test: await readWorkspacePaymentMode(db, tenantId, 'test') },
  };
};

export const lockWorkspacePaymentMode = (
  tx: Db, tenantId: string, mode: StripeMode, waitMs: number, lock: 'exclusive' | 'shared',
): Promise<boolean> => boundedAdvisoryLock(tx, `workspace-payment-mode:${mode}:${tenantId}`, {
  lockWaitMs: waitMs, lockWaitAfterMs: null,
}, lock);

export const createWorkspacePaymentSourceRepository = (db: Db, options: { lockWaitMs?: number } = {}): WorkspacePaymentSourceRepository => {
  const waitMs = lockWaitMs(options.lockWaitMs);
  return {
    freshSwitchRefusal: (tenantId, mode, since) => freshSwitchRefusal(db, tenantId, mode, since),
    read: (tenantId) => db.transaction(async (tx) => snapshotOf(tx, tenantId, await workspaceOf(tx, tenantId)), SNAPSHOT),
    readInOrganization: (tenantId, organizationId) => db.transaction(async (tx) => {
      const workspace = await workspaceOf(tx, tenantId);
      return workspace?.organizationId === organizationId ? snapshotOf(tx, tenantId, workspace) : null;
    }, SNAPSHOT),
    change: (tenantId, input) => db.transaction(async (tx) => {
      if (!await lockWorkspacePaymentMode(tx, tenantId, input.mode, waitMs, 'exclusive')) return { status: 'configuration_changed' } as const;
      const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
      const linked = read?.organizationId ?? null;
      if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
      if (linked !== input.organizationId) return { status: 'configuration_changed' } as const;
      if (linked !== null) {
        if (!await lockOrganizationStripeSlot(tx, linked, input.mode, waitMs)) return { status: 'configuration_changed' } as const;
        const [organization] = await tx.select({ status: organizations.status }).from(organizations)
          .where(eq(organizations.id, linked)).for('no key update');
        if (input.actor.side === 'organization') {
          if (organization?.status === 'suspended') return { status: 'organization_suspended' } as const;
          if (!await holdsOrganizationOwnership(tx, linked, input.actor.userId)) return { status: 'organization_owner_required' } as const;
        }
      }
      const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
        .where(eq(tenants.id, tenantId)).for('no key update');
      if (workspace === undefined || workspace.organizationId !== linked) return { status: 'configuration_changed' } as const;
      if (input.actor.side === 'workspace' && !await holdsDirectOwnerGrant(tx, tenantId, input.actor.userId)) {
        return { status: 'workspace_owner_required' } as const;
      }
      const current = await readWorkspacePaymentMode(tx, tenantId, input.mode);
      if (current.source === input.source) return { status: 'unchanged' } as const;
      if (linked === null || current.source !== input.expectedSource || !sameEvidence(current.evidence, input.expected)) {
        return { status: 'configuration_changed' } as const;
      }
      const observedAt = await paymentDatabaseTime(tx);
      const [previous] = await paymentSwitchRows(tx, tenantId, input.mode);
      const at = previous !== undefined && previous.at >= observedAt
        ? new Date(Date.parse(previous.at) + 1).toISOString() : observedAt;
      if (input.source === 'organization') {
        if (!input.sameAccountProven) {
          if (holdsOwnCredential(current.evidence)) return { status: 'configuration_changed' } as const;
          const refusal = await freshSwitchRefusal(tx, tenantId, input.mode, input.checkoutInFlightSince);
          if (refusal !== null) return { status: refusal } as const;
        }
        await tx.insert(tenantConfigSources).values({
          tenantId, configGroup: paymentGroupOfStripeMode(input.mode), source: 'organization',
          updatedAt: at, updatedByUserId: input.actor.userId,
        });
      } else {
        if (!input.sameAccountProven) {
          const refusal = await freshSwitchRefusal(tx, tenantId, input.mode, input.checkoutInFlightSince);
          if (refusal !== null) return { status: refusal } as const;
        }
        await tx.delete(tenantConfigSources).where(sourceRow(tenantId, input.mode));
      }
      const group = paymentGroupOfStripeMode(input.mode);
      const [link] = await paymentLinkRevisionRows(tx, tenantId);
      await tx.insert(organizationAuditEvents).values({
        ...input.organizationAudit, organizationId: linked, at,
        data: {
          group, from: current.source, to: input.source, sameAccountProof: input.sameAccountProven,
          credentialDigest: paymentCredentialDigest(current.evidence, link?.revision ?? null),
        },
      });
      await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, at, reason: `${group}:${current.source}->${input.source}` });
      return { status: 'changed' } as const;
    }, { isolationLevel: 'read committed' }),
  };
};
