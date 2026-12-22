import { and, asc, eq, getTableName, gt, inArray, notExists, notInArray, or, sql } from 'drizzle-orm';
import type { AnyPgColumn, AnyPgTable } from 'drizzle-orm/pg-core';

import {
  SMOKE_TENANT_ID, SmokeTenantReseedRefused, err, ok, smokeTenantReseedRefusal,
  type DeploymentResetMarkers, type Result, type SmokeTenantPasswords,
} from '#core/domain/index.js';
import {
  isSignInClientPlatformHost, signInClientEventSchema, signInClientPublicSchema,
  type SignInClientEvent, type SignInClientPublic,
} from '#core/domain/sign-in-client-rollback-4850db01.fixture.js';

import type { Db } from './client.js';
import { assertReseedAllowed } from './reseed-guard.js';
import * as schema from './schema.js';
import { applySeed, type SeedSummary } from './seed-data.js';
import { createSeedUsers } from './seed-users.js';
import { applySmokeTenantSeed, type SmokeTenantSeedSummary } from './smoke-tenant-seed.js';

const {
  marketingConsents, members, purchaseSmokeCheckouts, purchaseSmokeReceipts, schedulerRuns, schedulerRunTenants,
  shopManagementKeyEvents, shopManagementKeyRateLimitBuckets, shopManagementKeys,
  signInClientEvents, signInClientHostReservations, signInClients, tenantDomains, tenants,
} = schema;
type DemoTenantWipeTable = AnyPgTable & { tenantId: AnyPgColumn };

const DEMO_TENANT_WIPE_TABLES: readonly DemoTenantWipeTable[] = [
  schema.metaCapiOutbox, schema.metaCapiEvents, schema.metaCapiConsentEvidence,
  schema.buyerConversationAttachments, schema.buyerConversationEntries, schema.buyerConversations,
  schema.telemetryOutbox, schema.telemetryConnections, schema.telemetryAccounting, schema.marketingOutbox,
  schema.marketingSignupSubmissions, schema.marketingSnsInboxEvents, schema.marketingSnsInbox,
  schema.marketingContactImportRows, schema.marketingListMemberships, schema.marketingDirectoryEvents,
  schema.marketingMemberSyncJobs, schema.surveyResponses, schema.surveyEvents, schema.surveys,
  schema.marketingSignupForms, schema.marketingLists, schema.marketingContactImports, schema.autoInvoiceJobs,
  schema.orderRefundJobs, schema.orderStaffRefunds, schema.checkoutConsentCaptures, schema.checkoutConsentJobs,
  schema.checkoutSnapshots, schema.orderIssueEvents, schema.stockEvents, schema.stockReservations,
  schema.productStock, schema.orderChanges, schema.orderFulfilmentEvents, schema.orderShipmentEvents,
  schema.orderShipments, schema.productDownloadAssets, schema.downloadCopies, schema.consentConfirmationTokens,
  schema.consentDefinitionVersions, schema.consents, schema.couponCheckoutSessions, schema.couponEvents,
  schema.couponRedemptionEvents, schema.lessonAttachments, schema.courseLessons, schema.courseModules,
  schema.emailEvents, schema.emailOutbox, schema.entityVersions, schema.erasedMemberImports,
  schema.fiscalArtifacts, schema.impersonationSessions, schema.tenantAuditEvents, schema.invoiceEvents,
  schema.ksefNumberAllocations, schema.ksefNumberSequences, schema.ksefSubmissionJobs,
  schema.marketingIdempotencyKeys, schema.marketingThrottleBuckets, schema.memberBlocks,
  schema.memberCourseProgress, schema.memberErasureRequestEvents, schema.memberSignInProofs, schema.memberEvents,
  schema.memberSubscriptions, schema.providerCustomerOwners, schema.notificationFanoutJobs, schema.notifications,
  schema.dmReports, schema.dmConversationStates, schema.dmMessages, schema.dmConversations, schema.postReactions,
  schema.postReportEvents, schema.paymentEventRejections, schema.processedPaymentEvents, schema.staffListLayouts,
  schema.productGrants, schema.productPriceHistory, schema.salesLinkEvents, schema.salesLinks,
  schema.schedulerRunTenants, schema.snsWebhookDeliveries, schema.spaceEventRsvps, schema.spaceEvents,
  schema.spaceSeenMarks, schema.spaceSubscriptions, schema.storageCorsChecks, schema.suppressions,
  schema.tenantAdmins, schema.tenantAdminInvitations, schema.importAuditEvents, schema.purchaseSmokeReceipts,
  schema.purchaseSmokeCheckouts, schema.shopManagementKeyEvents, schema.shopManagementKeys,
  schema.signInClientEvents, schema.signInClients, schema.applicationKeys, schema.changeProposalImagePublications,
  schema.changeProposalImageUploads, schema.changeProposalImages, schema.changeProposalDownloadUploadEvents,
  schema.changeProposalDownloadDeletions, schema.changeProposalDownloadUploads,
  schema.changeProposalDownloadFiles, schema.changeProposalEvents, schema.changeProposals,
  schema.changeProposalGroups, schema.tenantApiKeys, schema.tenantDocumentVersions, schema.tenantDomainEvents,
  schema.tenantDomains, schema.tenantRedirects, schema.tenantConfigSources, schema.furgonetkaOAuthStates,
  schema.furgonetkaSlots, schema.tenantSecrets, schema.tenantSesSettings, schema.tenantTransactionalEmailPools,
  schema.threadSubscriptions, schema.unsubscribeTokens, schema.campaignSends,
  schema.marketingCampaignAudienceContacts, schema.marketingCampaignAudienceSnapshots, schema.marketingContacts,
  schema.couponRedemptions, schema.courses, schema.invoices, schema.memberErasureRequests, schema.postReports,
  schema.spaces, schema.tenantDocuments, schema.campaigns, schema.marketingConsents, schema.orders, schema.posts,
  schema.consentDefinitions, schema.coupons, schema.emailLayouts, schema.members, schema.productPrices,
  schema.products,
];

const DEMO_TENANT_IDS = ['tenant-studio', 'tenant-acme', 'tenant-akademia'];

const RESEED_LOCK_KEY = 4_820_913;

interface ReseedSummary {
  demoTenantIds: string[];
  wiped: Array<{ table: string; rows: number }>;
  seed: SeedSummary;
}

export const runDemoReseed4850db01 = async (
  db: Db,
  markers: DeploymentResetMarkers,
): Promise<ReseedSummary> => {
  assertReseedAllowed(markers);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${RESEED_LOCK_KEY})`);

    const wiped: Array<{ table: string; rows: number }> = [];
    const record = (table: string, rows: unknown[]): void => {
      wiped.push({ table, rows: rows.length });
    };

    const nonDemoRunTenant = tx
      .select({ id: schedulerRunTenants.id })
      .from(schedulerRunTenants)
      .where(and(
        eq(schedulerRunTenants.runId, schedulerRuns.id),
        notInArray(schedulerRunTenants.tenantId, DEMO_TENANT_IDS),
      ));

    const wipeTenantTable = async (table: DemoTenantWipeTable): Promise<void> => {
      const rows = await tx
        .delete(table)
        .where(inArray(table.tenantId, DEMO_TENANT_IDS))
        .returning({ tenantId: table.tenantId });
      record(getTableName(table), rows);
    };

    for (const table of DEMO_TENANT_WIPE_TABLES) {
      await wipeTenantTable(table);
    }

    record(
      'scheduler_runs',
      await tx
        .delete(schedulerRuns)
        .where(notExists(nonDemoRunTenant))
        .returning({ id: schedulerRuns.id }),
    );

    record(
      'tenants',
      await tx
        .delete(tenants)
        .where(inArray(tenants.id, DEMO_TENANT_IDS))
        .returning({ id: tenants.id }),
    );

    return { demoTenantIds: DEMO_TENANT_IDS, wiped, seed: await applySeed(tx) };
  });
};

const lockSmokeFixture = async (db: Db, tenantId: string): Promise<void> => {
  if (tenantId === SMOKE_TENANT_ID) await db.execute(sql`select pg_advisory_xact_lock(4820914)`);
};

const DAY_MS = 24 * 60 * 60 * 1000;
const RESTORE_BATCH_SIZE = 500;

interface SmokeTenantReseedSummary {
  tenantId: string;
  wiped: Array<{ table: string; rows: number }>;
  seed: SmokeTenantSeedSummary;
}

export const runSmokeReseed4850db01 = async (
  db: Db,
  options: { passwords: SmokeTenantPasswords; purchaseFixtures?: boolean; nowIso: () => string },
): Promise<SmokeTenantReseedSummary> =>
  db.transaction(async (tx) => {
    await lockSmokeFixture(tx, SMOKE_TENANT_ID);

    const [tenant] = await tx
      .select({ id: tenants.id, slug: tenants.slug })
      .from(tenants)
      .where(eq(tenants.id, SMOKE_TENANT_ID))
      .limit(1);
    const memberRows = await tx
      .select({ email: members.email })
      .from(members)
      .where(eq(members.tenantId, SMOKE_TENANT_ID));
    const consentRows = await tx
      .selectDistinct({ email: marketingConsents.email })
      .from(marketingConsents)
      .where(eq(marketingConsents.tenantId, SMOKE_TENANT_ID));

    const refusal = smokeTenantReseedRefusal({
      tenant: tenant ?? null,
      memberEmails: memberRows.map((row) => row.email),
      consentEmails: consentRows.map((row) => row.email),
    });
    if (refusal !== null) {
      throw new SmokeTenantReseedRefused(`Smoke tenant reseed refused because ${refusal}`);
    }

    const keptKeyFilter = and(eq(shopManagementKeys.tenantId, SMOKE_TENANT_ID), eq(shopManagementKeys.purpose, 'purchase-smoke'));
    const keptKeys = await tx.select().from(shopManagementKeys).where(keptKeyFilter);
    const keyIds = tx.select({ id: shopManagementKeys.id }).from(shopManagementKeys).where(keptKeyFilter);
    const keptEvents = await tx.select().from(shopManagementKeyEvents).where(and(
      eq(shopManagementKeyEvents.tenantId, SMOKE_TENANT_ID), inArray(shopManagementKeyEvents.apiKeyId, keyIds),
    ));
    const keptLimits = await tx.select().from(shopManagementKeyRateLimitBuckets)
      .where(inArray(shopManagementKeyRateLimitBuckets.apiKeyId, keyIds));
    const keptCheckoutFilter = and(eq(purchaseSmokeCheckouts.tenantId, SMOKE_TENANT_ID), inArray(purchaseSmokeCheckouts.apiKeyId, keyIds));
    const keptCheckouts = await tx.select().from(purchaseSmokeCheckouts).where(keptCheckoutFilter);
    const references = tx.select({ reference: purchaseSmokeCheckouts.reference }).from(purchaseSmokeCheckouts).where(keptCheckoutFilter);
    const keptReceipts = await tx.select().from(purchaseSmokeReceipts).where(and(
      eq(purchaseSmokeReceipts.tenantId, SMOKE_TENANT_ID), inArray(purchaseSmokeReceipts.reference, references),
    ));

    const wiped: Array<{ table: string; rows: number }> = [];
    const wipeTenantTable = async (table: DemoTenantWipeTable): Promise<void> => {
      const rows = await tx
        .delete(table)
        .where(eq(table.tenantId, SMOKE_TENANT_ID))
        .returning({ tenantId: table.tenantId });
      wiped.push({ table: getTableName(table), rows: rows.length });
    };

    for (const table of DEMO_TENANT_WIPE_TABLES) {
      await wipeTenantTable(table);
    }

    const removedTenants = await tx
      .delete(tenants)
      .where(eq(tenants.id, SMOKE_TENANT_ID))
      .returning({ id: tenants.id });
    wiped.push({ table: getTableName(tenants), rows: removedTenants.length });

    const seedClock = { nowIso: options.nowIso };
    let sequence = 0;
    const seed = await applySmokeTenantSeed(tx, {
      users: createSeedUsers(tx, seedClock),
      passwords: options.passwords,
      purchaseFixtures: options.purchaseFixtures ?? false,
      nextIso: () => new Date(Date.parse(options.nowIso()) + sequence++ * 1000).toISOString(),
      relativeIso: (days) => new Date(Date.parse(options.nowIso()) + days * DAY_MS).toISOString(),
    });

    for (let offset = 0; offset < keptKeys.length; offset += RESTORE_BATCH_SIZE) {
      await tx.insert(shopManagementKeys).values(keptKeys.slice(offset, offset + RESTORE_BATCH_SIZE));
    }
    for (let offset = 0; offset < keptEvents.length; offset += RESTORE_BATCH_SIZE) {
      await tx.insert(shopManagementKeyEvents).values(keptEvents.slice(offset, offset + RESTORE_BATCH_SIZE));
    }
    for (let offset = 0; offset < keptLimits.length; offset += RESTORE_BATCH_SIZE) {
      await tx.insert(shopManagementKeyRateLimitBuckets).values(keptLimits.slice(offset, offset + RESTORE_BATCH_SIZE));
    }
    for (let offset = 0; offset < keptCheckouts.length; offset += RESTORE_BATCH_SIZE) {
      await tx.insert(purchaseSmokeCheckouts).values(keptCheckouts.slice(offset, offset + RESTORE_BATCH_SIZE));
    }
    for (let offset = 0; offset < keptReceipts.length; offset += RESTORE_BATCH_SIZE) {
      await tx.insert(purchaseSmokeReceipts).values(keptReceipts.slice(offset, offset + RESTORE_BATCH_SIZE));
    }
    return { tenantId: SMOKE_TENANT_ID, wiped, seed };
  });

type SignInClientPage = { clients: SignInClientPublic[]; nextCursor: string | null };

type SignInClientWriteRefusal =
  | 'host_unavailable'
  | 'workspace_unavailable'
  | 'client_not_found'
  | 'credential_version_changed'
  | 'client_retired';

interface SignInClientMutation {
  at: string;
  eventId: string;
}

interface SignInClientSecretState {
  secretHash: string;
  secretExpiresAt: string;
}

interface NewSignInClient extends SignInClientMutation, SignInClientSecretState {
  id: string;
  name: string;
  redirectHost: string;
  redirectUris: string[];
}

interface SignInClientRepository {
  create(tenantId: string, input: NewSignInClient): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
  findById(tenantId: string, id: string): Promise<SignInClientPublic | null>;
  list(tenantId: string, query: { cursor?: string; limit: number }): Promise<SignInClientPage>;
  rotate(tenantId: string, id: string, input: SignInClientMutation & SignInClientSecretState & {
    expectedCredentialVersion: number;
  }): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
  disable(tenantId: string, id: string, input: SignInClientMutation): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
}

const publicColumns = {
  id: signInClients.clientId,
  redirectHost: signInClients.redirectHost,
  name: signInClients.name,
  redirectUris: signInClients.redirectUris,
  state: signInClients.state,
  credentialVersion: signInClients.credentialVersion,
  secretExpiresAt: signInClients.secretExpiresAt,
  createdAt: signInClients.createdAt,
  updatedAt: signInClients.updatedAt,
  secretRotatedAt: signInClients.secretRotatedAt,
  hostVerifiedAt: signInClients.hostVerifiedAt,
  activatedAt: signInClients.activatedAt,
  retiredAt: signInClients.retiredAt,
};

type PublicRow = Pick<typeof signInClients.$inferSelect, Exclude<keyof typeof publicColumns, 'id'>> & { id: string };

const iso = (value: string): string => new Date(value).toISOString();
const nullableIso = (value: string | null): string | null => value === null ? null : iso(value);
const transitionTime = (requestedAt: number, updatedAt: string): number => Math.max(requestedAt, Date.parse(updatedAt));
const parsePublic = (row: PublicRow) => signInClientPublicSchema.parse({
  ...row,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  secretExpiresAt: nullableIso(row.secretExpiresAt),
  secretRotatedAt: nullableIso(row.secretRotatedAt),
  hostVerifiedAt: nullableIso(row.hostVerifiedAt),
  activatedAt: nullableIso(row.activatedAt),
  retiredAt: nullableIso(row.retiredAt),
});

const scopedClient = (tenantId: string, id: string) => and(eq(signInClients.tenantId, tenantId), eq(signInClients.clientId, id));

const appendEvent = async (
  db: Db,
  tenantId: string,
  clientId: string,
  kind: SignInClientEvent['kind'],
  credentialVersion: number,
  stamp: SignInClientMutation,
): Promise<void> => {
  await db.insert(signInClientEvents).values(signInClientEventSchema.parse({
    id: stamp.eventId, tenantId, clientId, kind, actorKind: 'direct_owner', credentialVersion, occurredAt: stamp.at,
  }));
};

const withoutBoundValues = async <T>(query: () => Promise<T>): Promise<T> => {
  try {
    return await query();
  } catch {
    throw new Error('Sign-in client registry database operation failed');
  }
};

export const createSignInClientRepository4850db01 = (
  db: Db,
  baseDomain: string,
  additionalPlatformHosts: readonly (string | undefined)[] = [],
): SignInClientRepository => ({
  create: async (tenantId, input) => {
    if (isSignInClientPlatformHost(input.redirectHost, baseDomain)
      || additionalPlatformHosts.some((host) => host?.toLowerCase().replace(/\.$/u, '') === input.redirectHost)) {
      return err('host_unavailable');
    }
    return withoutBoundValues(() => db.transaction(async (tx) => {
      const [workspace] = await tx.select({ id: tenants.id, status: tenants.status })
        .from(tenants).where(eq(tenants.id, tenantId)).for('share');
      if (workspace?.status !== 'active') return err('workspace_unavailable');

      const verifiedDomain = tx.select({ hostname: tenantDomains.domain }).from(tenantDomains).where(and(
        eq(tenantDomains.domain, input.redirectHost), eq(tenantDomains.kind, 'custom'), eq(tenantDomains.verified, true),
      ));
      const reservation = tx.select({
        hostname: sql<string>`${input.redirectHost}`.as('hostname'),
        clientId: sql<string>`${input.id}`.as('client_id'),
        reservedAt: sql<string>`${input.at}::timestamptz`.as('reserved_at'),
      }).from(tenants).where(and(eq(tenants.id, tenantId), notExists(verifiedDomain)));
      const [reserved] = await tx.insert(signInClientHostReservations).select(reservation)
        .onConflictDoNothing({ target: signInClientHostReservations.hostname })
        .returning({ hostname: signInClientHostReservations.hostname });
      if (reserved === undefined) return err('host_unavailable');

      const [row] = await tx.insert(signInClients).values({
        clientId: input.id, tenantId, name: input.name, redirectUris: input.redirectUris, redirectHost: input.redirectHost,
        state: 'pending_activation', credentialVersion: 1, secretHash: input.secretHash, secretExpiresAt: input.secretExpiresAt,
        createdAt: input.at, updatedAt: input.at,
      }).returning(publicColumns);
      if (row === undefined) throw new Error('Sign-in client insert returned no row');
      await appendEvent(tx, tenantId, row.id, 'created', row.credentialVersion, input);
      return ok(parsePublic(row));
    }, { isolationLevel: 'read committed' }));
  },
  findById: async (tenantId, id) => withoutBoundValues(async () => {
    const [row] = await db.select(publicColumns).from(signInClients).where(scopedClient(tenantId, id));
    return row === undefined ? null : parsePublic(row);
  }),
  list: async (tenantId, { cursor, limit }) => withoutBoundValues(async () => {
    const [boundary] = cursor === undefined ? [] : await db.select({ createdAt: signInClients.createdAt, id: signInClients.clientId })
      .from(signInClients).where(scopedClient(tenantId, cursor));
    if (cursor !== undefined && boundary === undefined) return { clients: [], nextCursor: null };
    const after = boundary === undefined ? undefined : or(
      gt(signInClients.createdAt, boundary.createdAt),
      and(eq(signInClients.createdAt, boundary.createdAt), gt(signInClients.clientId, boundary.id)),
    );
    const rows = await db.select(publicColumns).from(signInClients)
      .where(and(eq(signInClients.tenantId, tenantId), after))
      .orderBy(asc(signInClients.createdAt), asc(signInClients.clientId)).limit(limit + 1);
    const clients = rows.slice(0, limit).map(parsePublic);
    return { clients, nextCursor: rows.length > limit ? clients.at(-1)?.id ?? null : null };
  }),
  rotate: async (tenantId, id, input) => withoutBoundValues(() => db.transaction(async (tx) => {
    const scope = scopedClient(tenantId, id);
    const [locked] = await tx.select({ state: signInClients.state, version: signInClients.credentialVersion, updatedAt: signInClients.updatedAt })
      .from(signInClients).where(scope).for('update');
    if (locked === undefined) return err('client_not_found');
    if (locked.state === 'retired') return err('client_retired');
    if (locked.version !== input.expectedCredentialVersion) return err('credential_version_changed');

    const requestedAt = Date.parse(input.at);
    const effectiveAt = transitionTime(requestedAt, locked.updatedAt);
    const at = new Date(effectiveAt).toISOString();
    const secretExpiresAt = effectiveAt === requestedAt ? input.secretExpiresAt
      : new Date(Date.parse(input.secretExpiresAt) + (effectiveAt - requestedAt)).toISOString();
    const [row] = await tx.update(signInClients).set({
      secretHash: input.secretHash, secretExpiresAt, credentialVersion: locked.version + 1,
      secretRotatedAt: at, updatedAt: at,
    }).where(scope).returning(publicColumns);
    if (row === undefined) throw new Error('Locked sign-in client could not be rotated');
    await appendEvent(tx, tenantId, id, 'secret_rotated', row.credentialVersion, { at, eventId: input.eventId });
    return ok(parsePublic(row));
  }, { isolationLevel: 'read committed' })),
  disable: async (tenantId, id, input) => withoutBoundValues(() => db.transaction(async (tx) => {
    const scope = scopedClient(tenantId, id);
    const [locked] = await tx.select(publicColumns).from(signInClients).where(scope).for('update');
    if (locked === undefined) return err('client_not_found');
    if (locked.state === 'retired') return ok(parsePublic(locked));

    const at = new Date(transitionTime(Date.parse(input.at), locked.updatedAt)).toISOString();
    const [row] = await tx.update(signInClients).set({
      state: 'retired', name: null, redirectUris: [], secretHash: null, secretExpiresAt: null,
      credentialVersion: locked.credentialVersion + 1, retiredAt: at, updatedAt: at,
    }).where(scope).returning(publicColumns);
    if (row === undefined) throw new Error('Locked sign-in client could not be retired');
    await appendEvent(tx, tenantId, id, 'retired', row.credentialVersion, { at, eventId: input.eventId });
    return ok(parsePublic(row));
  }, { isolationLevel: 'read committed' })),
});
