import { and, eq, exists, inArray, or, sql } from 'drizzle-orm';

import {
  EMAIL_TRANSPORT_KEYS,
  isValidSenderFromName,
  SES_ACCOUNT_STATE_RESET,
  sesSenderClaimedBySibling,
  sesSenderCoveredByIdentity,
  sesSenderOwnedByWorkspace,
  type EmailTransportKey,
} from '#core/domain/index.js';
import type {
  StoredSecretEnvelope,
  WorkspaceEmailSourceRepository,
  WorkspaceEmailSourceSnapshot,
} from '#core/server/ports.js';

import { boundedAdvisoryLock, lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { parseSesSettings } from './marketing-repositories.js';
import {
  claimedSenderIdentitiesOf,
  holdsDirectOwnerGrant,
  holdsOrganizationOwnership,
  siblingSenderIdentities,
  verifiedWorkspaceDomainsOf,
  workspaceVerifiedDomains,
} from './organizations.js';
import {
  campaigns,
  marketingOutbox,
  organizationAuditEvents,
  organizationSecrets,
  organizations,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
  tenantSesSettings,
} from './schema.js';

type OrganizationEmailSecrets = Partial<Record<EmailTransportKey, StoredSecretEnvelope>>;

const emailSourceRow = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, 'email_transport'));

const emailSecretsOf = (rows: ReadonlyArray<{ key: string; ciphertext: string; iv: string; authTag: string } | null>): OrganizationEmailSecrets => {
  const secrets: OrganizationEmailSecrets = {};
  for (const row of rows) {
    const key = EMAIL_TRANSPORT_KEYS.find((candidate) => candidate === row?.key);
    if (row === null || key === undefined) continue;
    secrets[key] = { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag };
  }
  return secrets;
};

const sameSecrets = (left: OrganizationEmailSecrets, right: OrganizationEmailSecrets): boolean =>
  EMAIL_TRANSPORT_KEYS.every((key) => {
    const a = left[key];
    const b = right[key];
    return a === undefined || b === undefined
      ? a === b
      : a.ciphertext === b.ciphertext && a.iv === b.iv && a.authTag === b.authTag;
  });

const readSnapshot = async (db: Db, tenantId: string): Promise<{ linked: string | null; snapshot: WorkspaceEmailSourceSnapshot }> => {
  const rows = await db.select({
    organizationId: tenants.organizationId,
    organization: { id: organizations.id, slug: organizations.slug, name: organizations.name, status: organizations.status },
    source: tenantConfigSources.source,
    settings: tenantSesSettings,
    secret: organizationSecrets,
    claimedSenderIdentities: siblingSenderIdentities,
    verifiedWorkspaceDomains: workspaceVerifiedDomains,
  }).from(tenants)
    .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
    .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'email_transport')))
    .leftJoin(tenantSesSettings, eq(tenantSesSettings.tenantId, tenants.id))
    .leftJoin(organizationSecrets, and(eq(organizationSecrets.organizationId, tenants.organizationId), inArray(organizationSecrets.key, EMAIL_TRANSPORT_KEYS)))
    .where(eq(tenants.id, tenantId));
  const first = rows[0];
  const organization = first?.organization ?? null;
  return {
    linked: first?.organizationId ?? null,
    snapshot: {
      organization: organization === null ? null
        : { id: organization.id, slug: organization.slug, name: organization.name, suspended: organization.status === 'suspended' },
      source: first?.source ?? 'workspace',
      settings: first?.settings == null ? null : parseSesSettings(first.settings),
      organizationSecrets: emailSecretsOf(rows.map((row) => row.secret)),
      claimedSenderIdentities: claimedSenderIdentitiesOf(first?.claimedSenderIdentities),
      verifiedWorkspaceDomains: verifiedWorkspaceDomainsOf(first?.verifiedWorkspaceDomains),
    },
  };
};

const emailDeliveryInProgress = async (tx: Db, tenantId: string): Promise<boolean> => {
  const one = { one: sql`1` };
  const [row] = await tx.select({
    active: sql<boolean>`${or(
      exists(tx.select(one).from(campaigns).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.status, 'running')))),
      exists(tx.select(one).from(marketingOutbox).where(and(
        eq(marketingOutbox.tenantId, tenantId),
        inArray(marketingOutbox.status, ['pending', 'dispatching', 'retry']),
      ))),
    )}`,
  }).from(tenants).where(eq(tenants.id, tenantId));
  return row?.active ?? true;
};

const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export const createWorkspaceEmailSourceRepository = (db: Db, options: { lockWaitMs?: number } = {}): WorkspaceEmailSourceRepository => {
  const waitMs = lockWaitMs(options.lockWaitMs);
  return {
    read: (tenantId) => db.transaction(async (tx) => (await readSnapshot(tx, tenantId)).snapshot, SNAPSHOT),
    readInOrganization: (tenantId, organizationId) => db.transaction(async (tx) => {
      const { linked, snapshot } = await readSnapshot(tx, tenantId);
      return linked === organizationId ? snapshot : null;
    }, SNAPSHOT),
    change: (tenantId, input) => db.transaction(async (tx) => {
      const locked = await boundedAdvisoryLock(tx, `workspace-email-source:${tenantId}`, { lockWaitMs: waitMs, lockWaitAfterMs: null });
      if (!locked) return { status: 'configuration_changed' } as const;
      const [read] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
      const linked = read?.organizationId ?? null;
      if (input.actor.side === 'organization' && (linked === null || linked !== input.organizationId)) return { status: 'not_in_organization' } as const;
      if (linked !== input.organizationId) return { status: 'configuration_changed' } as const;
      let organizationStatus: 'active' | 'suspended' | undefined;
      if (linked !== null) {
        const [organization] = await tx.select({ status: organizations.status }).from(organizations)
          .where(eq(organizations.id, linked)).for('no key update');
        organizationStatus = organization?.status;
        if (input.actor.side === 'organization') {
          if (organizationStatus === 'suspended') return { status: 'organization_suspended' } as const;
          if (!await holdsOrganizationOwnership(tx, linked, input.actor.userId)) return { status: 'organization_owner_required' } as const;
        }
      }
      const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
        .where(eq(tenants.id, tenantId)).for('no key update');
      if (workspace === undefined || workspace.organizationId !== linked) return { status: 'configuration_changed' } as const;
      if (input.actor.side === 'workspace' && !await holdsDirectOwnerGrant(tx, tenantId, input.actor.userId)) {
        return { status: 'workspace_owner_required' } as const;
      }
      const [current] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(emailSourceRow(tenantId));
      const currentSource = current?.source ?? 'workspace';
      if (currentSource === input.source) return { status: 'unchanged' } as const;
      if (linked === null || currentSource !== input.expectedSource) return { status: 'configuration_changed' } as const;
      if (input.source === 'organization') {
        if (organizationStatus !== 'active') return { status: 'organization_suspended' } as const;
        const secrets = emailSecretsOf(await tx.select().from(organizationSecrets)
          .where(and(eq(organizationSecrets.organizationId, linked), inArray(organizationSecrets.key, EMAIL_TRANSPORT_KEYS))));
        if (!sameSecrets(secrets, input.expectedOrganizationSecrets)) return { status: 'configuration_changed' } as const;
        const [sender] = await tx.select({ fromName: tenantSesSettings.fromName, fromAddress: tenantSesSettings.fromAddress, identity: tenantSesSettings.identity })
          .from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, tenantId)).for('update');
        const expected = input.expectedSender;
        if (sender === undefined || expected === null || sender.fromName !== expected.fromName
          || sender.fromAddress !== expected.fromAddress || sender.identity !== expected.identity) {
          return { status: 'configuration_changed' } as const;
        }
        const [domainState] = await tx.select({
          claimedSenderIdentities: siblingSenderIdentities,
          verifiedWorkspaceDomains: workspaceVerifiedDomains,
        }).from(tenants).where(eq(tenants.id, tenantId));
        const verifiedDomains = verifiedWorkspaceDomainsOf(domainState?.verifiedWorkspaceDomains);
        const siblingClaims = claimedSenderIdentitiesOf(domainState?.claimedSenderIdentities);
        if (
          !isValidSenderFromName(sender.fromName)
          || !sesSenderCoveredByIdentity(sender)
          || !sesSenderOwnedByWorkspace(sender, verifiedDomains)
          || sesSenderClaimedBySibling(sender, siblingClaims)
        ) {
          return { status: 'configuration_changed' } as const;
        }
        if (await emailDeliveryInProgress(tx, tenantId)) return { status: 'email_delivery_in_progress' } as const;
        await tx.insert(tenantConfigSources).values({
          tenantId, configGroup: 'email_transport', source: 'organization',
          updatedAt: input.organizationAudit.at, updatedByUserId: input.actor.userId,
        });
      } else {
        if (await emailDeliveryInProgress(tx, tenantId)) return { status: 'email_delivery_in_progress' } as const;
        await tx.delete(tenantConfigSources).where(emailSourceRow(tenantId));
      }
      await tx.update(tenantSesSettings).set(SES_ACCOUNT_STATE_RESET).where(eq(tenantSesSettings.tenantId, tenantId));
      await tx.insert(organizationAuditEvents).values({
        ...input.organizationAudit, organizationId: linked,
        data: { group: 'email_transport', from: currentSource, to: input.source },
      });
      await tx.insert(tenantAuditEvents).values({ ...input.tenantAudit, tenantId, reason: `email_transport:${currentSource}->${input.source}` });
      return { status: 'changed' } as const;
    }, { isolationLevel: 'read committed' }),
  };
};
