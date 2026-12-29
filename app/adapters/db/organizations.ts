import { and, asc, count, desc, eq, inArray, isNull, isNotNull, sql } from 'drizzle-orm';

import {
  claimedSenderIdentitiesSchema,
  isSesCredentialKey,
  ORGANIZATION_SECRET_GROUP,
  EMAIL_TRANSPORT_KEYS,
  INVOICING_SECRET_KEYS,
  DEFAULT_SHIPX_COURIER_SENDING_METHOD,
  DEFAULT_SHIPX_LOCKER_SENDING_METHOD,
  organizationAuditEventSchema,
  organizationMemberAccountSchema,
  organizationMemberSchema,
  organizationSchema,
  organizationSecretSchema,
  organizationSettingsSchema,
  organizationWorkspaceSchema,
  SHIPPING_CONFIG_GROUP,
  SHIPX_SLOT_KEYS,
  SHIPX_ORGANIZATION_KEYS,
  SHIPX_WORKSPACE_CREDENTIAL_KEYS,
  shipxCourierSendingMethodSchema,
  shipxEnvironmentSchema,
  shipxLockerSendingMethodSchema,
  shipxSenderSchema,
  tenantConfigSourceSchema,
  verifiedWorkspaceDomainsSchema,
  type ConfigGroup,
  type InvoicingSecretKey,
  type OrganizationWorkspace,
} from '#core/domain/index.js';
import type {
  EffectiveTenantConfigReader,
  InheritedStorage,
  OrganizationAuditRepository,
  OrganizationMemberRepository,
  OrganizationRepository,
  OrganizationSecretRepository,
  OrganizationWorkspaceRepository,
  StoredSecretEnvelope,
  TenantConfigSourceRepository,
} from '#core/server/index.js';

import { user } from './auth-schema.js';
import type { Db } from './client.js';
import { parseSesSettings, sesStateFingerprintOf } from './marketing-repositories.js';
import { passStorageFence } from './storage-source-fence.js';
import { tenantAdmins, tenantAuditEvents, tenantConfigSources, tenants, tenantSecrets, tenantSesSettings } from './app-schema.js';
import { organizationAuditEvents, organizationMembers, organizationSecrets, organizationStripeEndpoints, organizations } from './organization-schema.js';

type OrganizationRow = typeof organizations.$inferSelect;

const settingsOf = (row: OrganizationRow) => organizationSettingsSchema.parse({
  legalName: row.legalName,
  legalAddress: row.legalAddress,
  invoicingProvider: row.invoicingProvider,
  ksefSubmissionMode: row.ksefSubmissionMode,
  shipxEnvironment: row.shipxEnvironment,
  shipxSender: row.shipxSender,
});

// jsonb does not keep key order, so stored and submitted objects are compared with sorted keys.
const canonical = (value: unknown): string => JSON.stringify(value, (_key, nested: unknown) =>
  typeof nested === 'object' && nested !== null && !Array.isArray(nested)
    ? Object.fromEntries(Object.entries(nested).toSorted(([left], [right]) => left.localeCompare(right)))
    : nested);

const differs = <T>(next: T | undefined, stored: unknown): next is T =>
  next !== undefined && canonical(next) !== canonical(stored);

// Every organization write locks this row before any tenant, member or secret row, so concurrent writes queue here
// instead of deadlocking; NO KEY UPDATE still lets foreign-key checks against the row through.
export const lockOrganization = async (tx: Db, organizationId: string) => {
  const [row] = await tx.select({ status: organizations.status, maxWorkspaces: organizations.maxWorkspaces })
    .from(organizations).where(eq(organizations.id, organizationId)).for('no key update');
  return row ?? null;
};

const organizationSuspended = { status: 'organization_suspended' } as const;

const inheritsGroup = async (tx: Db, organizationId: string, group: ConfigGroup) => (await tx.select({ tenantId: tenantConfigSources.tenantId })
  .from(tenantConfigSources).innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
  .where(and(eq(tenants.organizationId, organizationId), eq(tenantConfigSources.configGroup, group)))
  .limit(1)).length > 0;

export const createOrganizationRepository = (db: Db): OrganizationRepository => ({
  createWithOwner: async ({ organization, owner, audit }) => db.transaction(async (tx) => {
    const verifiedOwner = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, owner.userId), eq(user.emailVerified, true))).for('share');
    if (verifiedOwner.length !== 1) return { status: 'owner_unverified' } as const;
    const inserted = await tx.insert(organizations).values(organization)
      .onConflictDoNothing({ target: organizations.slug }).returning();
    if (inserted[0] !== undefined) {
      await tx.insert(organizationMembers).values({ ...owner, organizationId: organization.id });
      if (audit.length > 0) {
        await tx.insert(organizationAuditEvents).values(audit.map((event) => ({ ...event, organizationId: organization.id })));
      }
      return { status: 'created', organization: organizationSchema.parse(inserted[0]) } as const;
    }
    const existing = await tx.select().from(organizations).where(eq(organizations.slug, organization.slug)).limit(1);
    if (existing[0] === undefined) return { status: 'conflict' } as const;
    const ownerRows = await tx.select({ id: organizationMembers.id }).from(organizationMembers).where(and(
      eq(organizationMembers.organizationId, existing[0].id),
      eq(organizationMembers.userId, owner.userId),
      eq(organizationMembers.role, 'owner'),
    )).limit(1);
    return ownerRows.length === 1
      ? { status: 'existing', organization: organizationSchema.parse(existing[0]) } as const
      : { status: 'conflict' } as const;
  }, { isolationLevel: 'read committed' }),
  findById: async (organizationId) => {
    const rows = await db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    return rows[0] === undefined ? null : organizationSchema.parse(rows[0]);
  },
  setMaxWorkspaces: async (organizationId, { maxWorkspaces, updatedAt, audit }) => db.transaction(async (tx) => {
    const rows = await tx.update(organizations).set({ maxWorkspaces, updatedAt })
      .where(eq(organizations.id, organizationId)).returning();
    if (rows[0] === undefined) return null;
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId });
    return organizationSchema.parse(rows[0]);
  }),
  findSettings: async (organizationId) => {
    const rows = await db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    return rows[0] === undefined ? null : settingsOf(rows[0]);
  },
  updateSettings: async (organizationId, { update, updatedAt, audit }) => db.transaction(async (tx) => {
    const rows = await tx.select().from(organizations).where(eq(organizations.id, organizationId)).for('no key update');
    const current = rows[0];
    if (current === undefined) return null;
    if (current.status === 'suspended') return organizationSuspended;
    const changes = {
      ...(differs(update.name, current.name) ? { name: update.name } : {}),
      ...(differs(update.legalName, current.legalName) ? { legalName: update.legalName } : {}),
      ...(differs(update.legalAddress, current.legalAddress) ? { legalAddress: update.legalAddress } : {}),
      ...(differs(update.invoicingProvider, current.invoicingProvider) ? { invoicingProvider: update.invoicingProvider } : {}),
      ...(differs(update.ksefSubmissionMode, current.ksefSubmissionMode) ? { ksefSubmissionMode: update.ksefSubmissionMode } : {}),
      ...(differs(update.shipxEnvironment, current.shipxEnvironment) ? { shipxEnvironment: update.shipxEnvironment } : {}),
      ...(differs(update.shipxSender, current.shipxSender) ? { shipxSender: update.shipxSender } : {}),
    };
    if (changes.shipxSender === null && await inheritsGroup(tx, organizationId, SHIPPING_CONFIG_GROUP)) return { status: 'config_inherited' } as const;
    const fields = Object.keys(changes);
    if (fields.length === 0) {
      return { status: 'updated', organization: organizationSchema.parse(current), settings: settingsOf(current), changed: false } as const;
    }
    const updated = await tx.update(organizations).set({ ...changes, updatedAt })
      .where(eq(organizations.id, organizationId)).returning();
    if (updated[0] === undefined) return null;
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId, data: { fields } });
    return { status: 'updated', organization: organizationSchema.parse(updated[0]), settings: settingsOf(updated[0]), changed: true } as const;
  }, { isolationLevel: 'read committed' }),
});

const secretRow = (organizationId: string, key: string) =>
  and(eq(organizationSecrets.organizationId, organizationId), eq(organizationSecrets.key, key));

const clearInheritedSesVerification = async (tx: Db, organizationId: string): Promise<void> => {
  const inheriting = tx.select({ tenantId: tenantConfigSources.tenantId })
    .from(tenantConfigSources)
    .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
    .where(and(
      eq(tenants.organizationId, organizationId),
      eq(tenantConfigSources.configGroup, 'email_transport'),
    ));
  await tx.update(tenantSesSettings)
    .set({ identityVerifiedAt: null, broadcastsEnabled: false })
    .where(inArray(tenantSesSettings.tenantId, inheriting));
};

export const createOrganizationSecretRepository = (db: Db): OrganizationSecretRepository => ({
  listByOrganization: async (organizationId) => (await db.select().from(organizationSecrets)
    .where(eq(organizationSecrets.organizationId, organizationId))
    .orderBy(asc(organizationSecrets.key)))
    .map((row) => organizationSecretSchema.parse(row)),
  set: async (organizationId, { secret, group, audit }) => db.transaction(async (tx) => {
    if ((await lockOrganization(tx, organizationId))?.status === 'suspended') return organizationSuspended;
    const rows = await tx.insert(organizationSecrets).values({ ...secret, organizationId })
      .onConflictDoUpdate({
        target: [organizationSecrets.organizationId, organizationSecrets.key],
        set: {
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.authTag,
          maskedPreview: secret.maskedPreview,
          updatedAt: secret.updatedAt,
        },
      })
      .returning();
    if (rows[0] === undefined) throw new Error('organization_secrets upsert returned no row');
    if (isSesCredentialKey(secret.key)) {
      await clearInheritedSesVerification(tx, organizationId);
    }
    await tx.insert(organizationAuditEvents).values({
      ...audit, organizationId, data: { key: secret.key, group },
    });
    return { status: 'set', secret: organizationSecretSchema.parse(rows[0]) } as const;
  }, { isolationLevel: 'read committed' }),
  delete: async (organizationId, { key, group, audit }) => db.transaction(async (tx) => {
    if ((await lockOrganization(tx, organizationId))?.status === 'suspended') return organizationSuspended;
    if (key === 'stripe.restrictedKey' || key === 'stripe.testRestrictedKey') {
      const [endpoint] = await tx.select({ mode: organizationStripeEndpoints.mode }).from(organizationStripeEndpoints).where(and(
        eq(organizationStripeEndpoints.organizationId, organizationId),
        eq(organizationStripeEndpoints.mode, key === 'stripe.restrictedKey' ? 'live' : 'test'),
      ));
      if (endpoint !== undefined) return { status: 'stripe_endpoint_configured' } as const;
    }
    const rows = await tx.select().from(organizationSecrets).where(secretRow(organizationId, key)).for('update');
    const current = rows[0];
    if (current === undefined) return { status: 'not_found' } as const;
    if (await inheritsGroup(tx, organizationId, group)) return { status: 'config_inherited' } as const;
    await tx.delete(organizationSecrets).where(secretRow(organizationId, key));
    if (isSesCredentialKey(key)) {
      await clearInheritedSesVerification(tx, organizationId);
    }
    await tx.insert(organizationAuditEvents).values({
      ...audit, organizationId, data: { key, group },
    });
    return { status: 'deleted', secret: organizationSecretSchema.parse(current) } as const;
  }, { isolationLevel: 'read committed' }),
});

export const createTenantConfigSourceRepository = (db: Db): TenantConfigSourceRepository => ({
  listByTenant: async (tenantId) => (await db.select().from(tenantConfigSources)
    .where(eq(tenantConfigSources.tenantId, tenantId))
    .orderBy(asc(tenantConfigSources.configGroup)))
    .map((row) => tenantConfigSourceSchema.parse({
      tenantId: row.tenantId,
      group: row.configGroup,
      source: row.source,
      subfolder: row.subfolder,
      updatedAt: row.updatedAt,
      updatedByUserId: row.updatedByUserId,
    })),
});

const sourceRow = (tenantId: string, group: ConfigGroup) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, group));

export const claimedSenderIdentitiesOf = (value: unknown): string[] => claimedSenderIdentitiesSchema.parse(value ?? []);

export const verifiedWorkspaceDomainsOf = (value: unknown): string[] => verifiedWorkspaceDomainsSchema.parse(value ?? []);

export const siblingSenderIdentities = sql<unknown>`coalesce((
  select array_agg(distinct claimed order by claimed)
  from (
    select lower(trim(sibling_settings.identity)) as claimed
    from tenant_ses_settings sibling_settings
    join tenants sibling on sibling.id = sibling_settings.tenant_id
    join tenant_config_sources sibling_source on sibling_source.tenant_id = sibling.id and sibling_source.config_group = 'email_transport'
    where sibling.organization_id = "tenants"."organization_id" and sibling.id <> "tenants"."id"
      and trim(sibling_settings.identity) <> ''
    union
    select split_part(lower(trim(sibling_settings.from_address)), '@', 2) as claimed
    from tenant_ses_settings sibling_settings
    join tenants sibling on sibling.id = sibling_settings.tenant_id
    join tenant_config_sources sibling_source on sibling_source.tenant_id = sibling.id and sibling_source.config_group = 'email_transport'
    where sibling.organization_id = "tenants"."organization_id" and sibling.id <> "tenants"."id"
      and position('@' in sibling_settings.from_address) > 0
  ) claims
  where claimed <> ''
), '{}'::text[])`.as('claimed_sender_identities');

export const workspaceVerifiedDomains = sql<unknown>`coalesce((
  select array_agg(distinct lower(trim(td.domain)) order by lower(trim(td.domain)))
  from tenant_domains td
  where td.tenant_id = "tenants"."id"
    and td.kind = 'custom'
    and td.verified = true
), '{}'::text[])`.as('verified_workspace_domains');

const readInheritedStorage = async (db: Db, tenantId: string): Promise<InheritedStorage> => {
  const rows = await db.select({
    subfolder: tenantConfigSources.subfolder,
    switchedAt: tenantConfigSources.updatedAt,
    secret: organizationSecrets,
  }).from(tenantConfigSources)
    .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
    .leftJoin(organizationSecrets, and(
      eq(organizationSecrets.organizationId, tenants.organizationId),
      eq(organizationSecrets.key, 's3.configuration'),
    ))
    .where(sourceRow(tenantId, 'storage'))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return { source: 'workspace' };
  return {
    source: 'organization',
    subfolder: row.subfolder,
    switchedAt: row.switchedAt,
    secret: row.secret === null ? null : organizationSecretSchema.parse(row.secret),
  };
};

export const createEffectiveTenantConfigReader = (db: Db): EffectiveTenantConfigReader => ({
  readEmailTransport: async (tenantId) => {
    const rows = await db.select({
      source: tenantConfigSources.source,
      sourceUpdatedAt: tenantConfigSources.updatedAt,
      settings: tenantSesSettings,
      workspace: tenantSecrets,
      organization: organizationSecrets,
      claimedSenderIdentities: siblingSenderIdentities,
      verifiedWorkspaceDomains: workspaceVerifiedDomains,
    }).from(tenants)
      .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'email_transport')))
      .leftJoin(tenantSesSettings, eq(tenantSesSettings.tenantId, tenants.id))
      .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
      .leftJoin(tenantSecrets, and(isNull(tenantConfigSources.source), eq(tenantSecrets.tenantId, tenants.id), inArray(tenantSecrets.key, EMAIL_TRANSPORT_KEYS)))
      .leftJoin(organizationSecrets, and(isNotNull(tenantConfigSources.source), eq(organizations.status, 'active'),
        eq(organizationSecrets.organizationId, tenants.organizationId), inArray(organizationSecrets.key, EMAIL_TRANSPORT_KEYS)))
      .where(eq(tenants.id, tenantId));
    const source = rows[0]?.source ?? 'workspace';
    const sourceUpdatedAt = rows[0]?.sourceUpdatedAt ?? null;
    const secrets: Awaited<ReturnType<EffectiveTenantConfigReader['readEmailTransport']>>['secrets'] = {};
    const secretRows: Array<typeof organizationSecrets.$inferSelect | typeof tenantSecrets.$inferSelect | null> = [];
    for (const row of rows) {
      const secret = source === 'organization' ? row.organization : row.workspace;
      secretRows.push(secret);
      if (secret === null) continue;
      const key = EMAIL_TRANSPORT_KEYS.find((key) => key === secret.key);
      if (key === undefined) continue;
      secrets[key] = { ciphertext: secret.ciphertext, iv: secret.iv, authTag: secret.authTag };
    }
    const settings = rows[0]?.settings;
    return {
      source,
      secrets,
      settings: settings == null ? null : parseSesSettings(settings),
      claimedSenderIdentities: source === 'organization' ? claimedSenderIdentitiesOf(rows[0]?.claimedSenderIdentities) : [],
      verifiedWorkspaceDomains: source === 'organization' ? verifiedWorkspaceDomainsOf(rows[0]?.verifiedWorkspaceDomains) : [],
      sesStateFingerprint: sesStateFingerprintOf(source, sourceUpdatedAt, secretRows),
    };
  },
  readInvoicing: async (tenantId) => {
    const rows = await db.select({
      source: tenantConfigSources.source,
      organizationStatus: organizations.status,
      organizationLegalName: organizations.legalName,
      organizationLegalAddress: organizations.legalAddress,
      organizationInvoicingProvider: organizations.invoicingProvider,
      organizationKsefSubmissionMode: organizations.ksefSubmissionMode,
      autoIssueInvoices: tenants.autoIssueInvoices,
      autoIssueInvoiceScope: tenants.autoIssueInvoiceScope,
      invoiceVatMode: tenants.invoiceVatMode,
      invoiceVatRatePercent: tenants.invoiceVatRatePercent,
      invoiceExemptionBasisKind: tenants.invoiceExemptionBasisKind,
      invoiceExemptionBasis: tenants.invoiceExemptionBasis,
      invoicingProvider: tenants.invoicingProvider,
      ksefSubmissionMode: tenants.ksefSubmissionMode,
      invoiceSellerName: tenants.invoiceSellerName,
      invoiceSellerAddress: tenants.invoiceSellerAddress,
      workspace: tenantSecrets,
      organization: organizationSecrets,
    }).from(tenants)
      .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'invoicing')))
      .leftJoin(organizations, and(isNotNull(tenantConfigSources.source), eq(organizations.id, tenants.organizationId)))
      .leftJoin(tenantSecrets, and(isNull(tenantConfigSources.source), eq(tenantSecrets.tenantId, tenants.id), inArray(tenantSecrets.key, [...INVOICING_SECRET_KEYS])))
      .leftJoin(organizationSecrets, and(
        isNotNull(tenantConfigSources.source),
        eq(organizations.status, 'active'),
        eq(organizationSecrets.organizationId, organizations.id),
        inArray(organizationSecrets.key, [...INVOICING_SECRET_KEYS]),
      ))
      .where(eq(tenants.id, tenantId));
    const first = rows[0];
    if (first === undefined) {
      return { source: 'workspace', organizationStatus: null, workspaceSettings: null, organizationSettings: null, secrets: {} };
    }
    const source = first.source === 'organization' ? 'organization' : 'workspace';
    const organizationStatus = source === 'organization' ? first.organizationStatus : null;
    const activeOrganization = source === 'organization' && organizationStatus === 'active';
    const secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>> = {};
    for (const row of rows) {
      const secret = source === 'organization' ? (activeOrganization ? row.organization : null) : row.workspace;
      if (secret === null) continue;
      const key = INVOICING_SECRET_KEYS.find((candidate) => candidate === secret.key);
      if (key === undefined) continue;
      secrets[key] = { ciphertext: secret.ciphertext, iv: secret.iv, authTag: secret.authTag };
    }
    const invoiceVatRatePercent: 5 | 8 | 23 | null =
      first.invoiceVatRatePercent === 5 || first.invoiceVatRatePercent === 8 || first.invoiceVatRatePercent === 23
        ? first.invoiceVatRatePercent
        : null;
    const workspaceSettings = {
      autoIssueInvoices: first.autoIssueInvoices,
      autoIssueInvoiceScope: first.autoIssueInvoiceScope,
      invoiceVatMode: first.invoiceVatMode === 'rate' || first.invoiceVatMode === 'exempt' ? first.invoiceVatMode : null,
      invoiceVatRatePercent,
      invoiceExemptionBasisKind:
        first.invoiceExemptionBasisKind === 'art_113_1'
        || first.invoiceExemptionBasisKind === 'art_113_9'
        || first.invoiceExemptionBasisKind === 'art_43_1'
        || first.invoiceExemptionBasisKind === 'other_statute'
        || first.invoiceExemptionBasisKind === 'other'
          ? first.invoiceExemptionBasisKind
          : null,
      invoiceExemptionBasis: first.invoiceExemptionBasis,
      invoicingProvider: first.invoicingProvider,
      ksefSubmissionMode: first.ksefSubmissionMode,
      invoiceSellerName: first.invoiceSellerName,
      invoiceSellerAddress: first.invoiceSellerAddress,
    };
    const organizationSettings = activeOrganization
      ? {
          legalName: first.organizationLegalName,
          legalAddress: first.organizationLegalAddress,
          invoicingProvider: first.organizationInvoicingProvider,
          ksefSubmissionMode: first.organizationKsefSubmissionMode ?? 'automatic',
        }
      : null;
    return { source, organizationStatus, workspaceSettings, organizationSettings, secrets };
  },
  readShipx: async (tenantId) => {
    const rows = await db.select({
      source: tenantConfigSources.source,
      workspace: {
        environment: tenants.shipxEnvironment,
        sender: tenants.shipxSender,
        lockerSendingMethod: tenants.shipxLockerSendingMethod,
        courierSendingMethod: tenants.shipxCourierSendingMethod,
      },
      organization: { status: organizations.status, sender: organizations.shipxSender },
      workspaceSecret: tenantSecrets,
      organizationSecret: organizationSecrets,
    }).from(tenants)
      .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, SHIPPING_CONFIG_GROUP)))
      .leftJoin(organizations, and(isNotNull(tenantConfigSources.source), eq(organizations.id, tenants.organizationId)))
      .leftJoin(tenantSecrets, and(isNull(tenantConfigSources.source), eq(tenantSecrets.tenantId, tenants.id), inArray(tenantSecrets.key, SHIPX_WORKSPACE_CREDENTIAL_KEYS)))
      .leftJoin(organizationSecrets, and(isNotNull(tenantConfigSources.source), eq(organizationSecrets.organizationId, tenants.organizationId), inArray(organizationSecrets.key, SHIPX_ORGANIZATION_KEYS)))
      .where(eq(tenants.id, tenantId));
    const first = rows[0];
    const source = first?.source ?? 'workspace';
    const secrets: Awaited<ReturnType<EffectiveTenantConfigReader['readShipx']>>['secrets'] = {};
    for (const row of rows) {
      const secret = source === 'organization' ? row.organizationSecret : row.workspaceSecret;
      const key = (source === 'organization' ? SHIPX_ORGANIZATION_KEYS : SHIPX_WORKSPACE_CREDENTIAL_KEYS).find((candidate) => candidate === secret?.key);
      if (secret === null || key === undefined) continue;
      secrets[key] = { ciphertext: secret.ciphertext, iv: secret.iv, authTag: secret.authTag, maskedPreview: secret.maskedPreview, updatedAt: secret.updatedAt };
    }
    const sender = shipxSenderSchema.safeParse(source === 'organization' ? first?.organization?.sender : first?.workspace.sender);
    return {
      source,
      organizationStatus: source === 'organization' ? first?.organization?.status ?? null : null,
      legacyEnvironment: source === 'organization' || first === undefined ? null : shipxEnvironmentSchema.parse(first.workspace.environment),
      sender: sender.success ? sender.data : null,
      lockerSendingMethod: first === undefined ? DEFAULT_SHIPX_LOCKER_SENDING_METHOD : shipxLockerSendingMethodSchema.parse(first.workspace.lockerSendingMethod),
      courierSendingMethod: first === undefined ? DEFAULT_SHIPX_COURIER_SENDING_METHOD : shipxCourierSendingMethodSchema.parse(first.workspace.courierSendingMethod),
      secrets,
    };
  },
  findInheritedSecret: async (tenantId, key) => {
    const group = ORGANIZATION_SECRET_GROUP[key];
    const rows = await db.select({ secret: organizationSecrets, organizationStatus: organizations.status }).from(tenantConfigSources)
      .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
      .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
      .leftJoin(organizationSecrets, and(eq(organizationSecrets.organizationId, tenants.organizationId), eq(organizationSecrets.key, key)))
      .where(sourceRow(tenantId, group))
      .limit(1);
    const row = rows[0];
    if (row === undefined) return { source: 'workspace' };
    if ((group === 'invoicing' || group === 'shipping_furgonetka') && row.organizationStatus !== 'active') return { source: 'organization', value: null };
    return { source: 'organization', value: row.secret === null ? null : organizationSecretSchema.parse(row.secret) };
  },
  findInheritedSettings: async (tenantId, group) => {
    const rows = await db.select({ organization: organizations }).from(tenantConfigSources)
      .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
      .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
      .where(sourceRow(tenantId, group))
      .limit(1);
    const row = rows[0];
    if (row === undefined) return { source: 'workspace' };
    if (row.organization === null || (group === 'invoicing' && row.organization.status !== 'active')) {
      return { source: 'organization', value: null };
    }
    return { source: 'organization', value: settingsOf(row.organization) };
  },
  findInheritedStorage: (tenantId) => readInheritedStorage(db, tenantId),
  findStorageInEffect: (tenantId) => db.transaction(async (tx) => {
    // Keep the lock and the read in separate statements: one combined statement would read a snapshot taken before a switch that held the fence committed.
    if (!await passStorageFence(tx, tenantId)) return { source: 'switching' } as const;
    return readInheritedStorage(tx, tenantId);
  }, { isolationLevel: 'read committed' }),
});

const memberAccountColumns = {
  userId: organizationMembers.userId,
  email: user.email,
  role: organizationMembers.role,
  createdAt: organizationMembers.createdAt,
};

const lockedMemberWrite = async (tx: Db, organizationId: string, actorUserId: string) => {
  const organization = await lockOrganization(tx, organizationId);
  if (organization === null) return { status: 'organization_owner_required' } as const;
  if (organization.status === 'suspended') return organizationSuspended;
  const owners = await tx.select({ userId: organizationMembers.userId }).from(organizationMembers)
    .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.role, 'owner')));
  if (!owners.some((owner) => owner.userId === actorUserId)) return { status: 'organization_owner_required' } as const;
  return { status: 'allowed', owners: owners.length } as const;
};

const memberRow = (organizationId: string, userId: string) =>
  and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId));

const findMemberAccount = async (tx: Db, organizationId: string, userId: string) => {
  const rows = await tx.select(memberAccountColumns).from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(memberRow(organizationId, userId))
    .limit(1);
  return rows[0] === undefined ? null : organizationMemberAccountSchema.parse(rows[0]);
};

export const createOrganizationMemberRepository = (db: Db): OrganizationMemberRepository => ({
  find: async (organizationId, userId) => {
    const rows = await db.select().from(organizationMembers)
      .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId)))
      .limit(1);
    return rows[0] === undefined ? null : organizationMemberSchema.parse(rows[0]);
  },
  listAccounts: async (organizationId) => (await db.select(memberAccountColumns).from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(eq(organizationMembers.organizationId, organizationId))
    .orderBy(asc(organizationMembers.createdAt), asc(organizationMembers.id)))
    .map((row) => organizationMemberAccountSchema.parse(row)),
  listForUser: async (userId) => (await db.select().from(organizationMembers)
    .where(eq(organizationMembers.userId, userId))
    .orderBy(asc(organizationMembers.organizationId)))
    .map((row) => organizationMemberSchema.parse(row)),
  addAccount: async (organizationId, { actorUserId, member, audit }) => db.transaction(async (tx) => {
    const lock = await lockedMemberWrite(tx, organizationId, actorUserId);
    if (lock.status !== 'allowed') return lock;
    const verified = await tx.select({ email: user.email }).from(user)
      .where(and(eq(user.id, member.userId), eq(user.emailVerified, true))).for('share');
    if (verified[0] === undefined) return { status: 'account_unverified' } as const;
    const existing = await findMemberAccount(tx, organizationId, member.userId);
    if (existing !== null) return { status: 'already_member', member: existing } as const;
    await tx.insert(organizationMembers).values({ ...member, organizationId });
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId, data: { role: member.role } });
    const added = organizationMemberAccountSchema.parse({
      userId: member.userId, email: verified[0].email, role: member.role, createdAt: member.createdAt,
    });
    return { status: 'added', member: added } as const;
  }, { isolationLevel: 'read committed' }),
  changeRole: async (organizationId, { actorUserId, userId, role, audit }) => db.transaction(async (tx) => {
    const lock = await lockedMemberWrite(tx, organizationId, actorUserId);
    if (lock.status !== 'allowed') return lock;
    const current = await findMemberAccount(tx, organizationId, userId);
    if (current === null) return { status: 'not_member' } as const;
    if (current.role === role) return { status: 'unchanged', member: current } as const;
    if (current.role === 'owner' && lock.owners <= 1) return { status: 'last_owner' } as const;
    await tx.update(organizationMembers).set({ role }).where(memberRow(organizationId, userId));
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId, data: { from: current.role, to: role } });
    return { status: 'changed', member: { ...current, role } } as const;
  }, { isolationLevel: 'read committed' }),
  remove: async (organizationId, { actorUserId, userId, audit }) => db.transaction(async (tx) => {
    const lock = await lockedMemberWrite(tx, organizationId, actorUserId);
    if (lock.status !== 'allowed') return lock;
    const current = await findMemberAccount(tx, organizationId, userId);
    if (current === null) return { status: 'not_member' } as const;
    if (current.role === 'owner' && lock.owners <= 1) return { status: 'last_owner' } as const;
    await tx.delete(organizationMembers).where(memberRow(organizationId, userId));
    await tx.insert(organizationAuditEvents).values({ ...audit, organizationId, data: { role: current.role } });
    return { status: 'removed', member: current } as const;
  }, { isolationLevel: 'read committed' }),
});

export const createOrganizationAuditRepository = (db: Db): OrganizationAuditRepository => ({
  list: async (organizationId, query) => (await db.select().from(organizationAuditEvents)
    .where(eq(organizationAuditEvents.organizationId, organizationId))
    .orderBy(desc(organizationAuditEvents.at), desc(organizationAuditEvents.id))
    .limit(query.limit))
    .map((row) => organizationAuditEventSchema.parse(row)),
});

const workspaceColumns = { id: tenants.id, slug: tenants.slug, name: tenants.name, status: tenants.status };

type WorkspaceChangeCheck =
  | { status: 'workspace_owner_required' }
  | { status: 'organization_owner_required' }
  | { status: 'allowed'; organizationId: string | null; workspace: OrganizationWorkspace };

const lockWorkspace = async (tx: Db, tenantId: string) => {
  const [row] = await tx.select({ ...workspaceColumns, organizationId: tenants.organizationId })
    .from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (row === undefined) return null;
  const { organizationId, ...workspace } = row;
  return { organizationId, workspace: organizationWorkspaceSchema.parse(workspace) };
};

export const holdsDirectOwnerGrant = async (tx: Db, tenantId: string, userId: string) => (await tx.select({ id: tenantAdmins.id })
  .from(tenantAdmins).where(and(
    eq(tenantAdmins.tenantId, tenantId),
    eq(tenantAdmins.userId, userId),
    eq(tenantAdmins.role, 'owner'),
  )).for('share')).length === 1;

export const holdsOrganizationOwnership = async (tx: Db, organizationId: string, userId: string) => (await tx
  .select({ id: organizationMembers.id }).from(organizationMembers).where(and(
    eq(organizationMembers.organizationId, organizationId),
    eq(organizationMembers.userId, userId),
    eq(organizationMembers.role, 'owner'),
  )).for('share')).length === 1;

const hasConfigSources = async (tx: Db, tenantId: string) => (await tx.select({ tenantId: tenantConfigSources.tenantId })
  .from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, tenantId)).limit(1)).length > 0;

const checkWorkspaceChange = async (
  tx: Db,
  tenantId: string,
  input: { organizationId: string; actorUserId: string },
): Promise<WorkspaceChangeCheck> => {
  const locked = await lockWorkspace(tx, tenantId);
  const directOwner = await holdsDirectOwnerGrant(tx, tenantId, input.actorUserId);
  if (locked === null || !directOwner) return { status: 'workspace_owner_required' };
  if (!await holdsOrganizationOwnership(tx, input.organizationId, input.actorUserId)) return { status: 'organization_owner_required' };
  return { status: 'allowed', ...locked };
};

export const createOrganizationWorkspaceRepository = (db: Db): OrganizationWorkspaceRepository => ({
  link: async (tenantId, input) => db.transaction(async (tx) => {
    const organization = await lockOrganization(tx, input.organizationId);
    if (organization?.status === 'suspended') return organizationSuspended;
    const checked = await checkWorkspaceChange(tx, tenantId, input);
    if (checked.status !== 'allowed') return checked;
    if (checked.organizationId === input.organizationId) return { status: 'already_linked', workspace: checked.workspace } as const;
    if (checked.organizationId !== null) return { status: 'linked_elsewhere' } as const;
    if (organization === null) return { status: 'organization_owner_required' } as const;
    const [linked] = await tx.select({ total: count() }).from(tenants).where(eq(tenants.organizationId, input.organizationId));
    if ((linked?.total ?? 0) >= organization.maxWorkspaces) return { status: 'workspace_quota_exceeded' } as const;
    await tx.update(tenants).set({ organizationId: input.organizationId }).where(eq(tenants.id, tenantId));
    await tx.insert(organizationAuditEvents).values({ ...input.organizationAudit, organizationId: input.organizationId });
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId });
    return { status: 'linked', workspace: checked.workspace } as const;
  }, { isolationLevel: 'read committed' }),
  unlink: async (tenantId, input) => db.transaction(async (tx) => {
    if ((await lockOrganization(tx, input.organizationId))?.status === 'suspended') return organizationSuspended;
    const locked = await lockWorkspace(tx, tenantId);
    if (!await holdsOrganizationOwnership(tx, input.organizationId, input.actorUserId)) {
      return { status: 'organization_owner_required' } as const;
    }
    if (locked === null) return { status: 'not_in_organization' } as const;
    if (locked.organizationId !== input.organizationId) {
      // Without a direct grant the caller must not learn whether a workspace outside the organization exists or where it is linked.
      if (!await holdsDirectOwnerGrant(tx, tenantId, input.actorUserId)) return { status: 'not_in_organization' } as const;
      return locked.organizationId === null
        ? { status: 'not_linked', workspace: locked.workspace } as const
        : { status: 'linked_elsewhere' } as const;
    }
    if (await hasConfigSources(tx, tenantId)) return { status: 'config_sources_present' } as const;
    await tx.update(tenants).set({ organizationId: null }).where(eq(tenants.id, tenantId));
    await tx.insert(organizationAuditEvents).values({ ...input.organizationAudit, organizationId: input.organizationId });
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId });
    return { status: 'unlinked', workspace: locked.workspace } as const;
  }, { isolationLevel: 'read committed' }),
  unlinkAsWorkspaceOwner: async (tenantId, input) => db.transaction(async (tx) => {
    const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
    const lockedOrganizationId = read?.organizationId ?? null;
    if (lockedOrganizationId !== null) await lockOrganization(tx, lockedOrganizationId);
    const locked = await lockWorkspace(tx, tenantId);
    if (locked === null || !await holdsDirectOwnerGrant(tx, tenantId, input.actorUserId)) {
      return { status: 'workspace_owner_required' } as const;
    }
    const { organizationId, workspace } = locked;
    if (organizationId === null) return { status: 'not_linked', workspace } as const;
    // Locking the new organization now would take it after the tenant row, so a move between the read and the lock is refused.
    if (organizationId !== lockedOrganizationId) return { status: 'linked_elsewhere' } as const;
    if (await hasConfigSources(tx, tenantId)) return { status: 'config_sources_present' } as const;
    await tx.update(tenants).set({ organizationId: null }).where(eq(tenants.id, tenantId));
    await tx.insert(organizationAuditEvents).values({ ...input.organizationAudit, organizationId });
    await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, reason: organizationId });
    return { status: 'unlinked', workspace, organizationId } as const;
  }, { isolationLevel: 'read committed' }),
  list: async (organizationId) => (await db.select(workspaceColumns).from(tenants)
    .where(eq(tenants.organizationId, organizationId))
    .orderBy(asc(tenants.slug)))
    .map((row) => organizationWorkspaceSchema.parse(row)),
});

const invoicingKeyOf = (key: string): InvoicingSecretKey | undefined =>
  INVOICING_SECRET_KEYS.find((candidate) => candidate === key);

export const readOrganizationInvoicingSecrets = async (
  db: Db,
  organizationId: string,
): Promise<Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>>> => {
  const rows = await db.select({
    key: organizationSecrets.key,
    ciphertext: organizationSecrets.ciphertext,
    iv: organizationSecrets.iv,
    authTag: organizationSecrets.authTag,
  }).from(organizationSecrets)
    .where(and(eq(organizationSecrets.organizationId, organizationId), inArray(organizationSecrets.key, [...INVOICING_SECRET_KEYS])));
  const secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>> = {};
  for (const { key, ...envelope } of rows) {
    const invoicingKey = invoicingKeyOf(key);
    if (invoicingKey !== undefined) secrets[invoicingKey] = envelope;
  }
  return secrets;
};

export const readWorkspaceInvoicingSecretKeys = async (
  db: Db,
  tenantId: string,
): Promise<InvoicingSecretKey[]> => {
  const rows = await db.select({ key: tenantSecrets.key }).from(tenantSecrets)
    .where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [...INVOICING_SECRET_KEYS])));
  return rows.flatMap(({ key }) => invoicingKeyOf(key) ?? []);
};

export const readOrganizationShippingSecretRows = async (
  db: Db,
  organizationId: string,
) => db.select({
  key: organizationSecrets.key,
  ciphertext: organizationSecrets.ciphertext,
  iv: organizationSecrets.iv,
  authTag: organizationSecrets.authTag,
}).from(organizationSecrets)
  .where(and(eq(organizationSecrets.organizationId, organizationId), inArray(organizationSecrets.key, SHIPX_SLOT_KEYS)));
