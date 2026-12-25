import { and, eq, inArray, sql } from 'drizzle-orm';
import { FURGONETKA_APP_KEYS, furgonetkaDefaultsSchema, furgonetkaEnvelopeSchema, furgonetkaGrantRedirectSchema, furgonetkaMapSchema, type FurgonetkaSlot } from '#core/domain/furgonetka.js';
import { appError, err, FURGONETKA_CONFIG_GROUP, notFound, ok, organizationSecretSchema, tenantSecretSchema } from '#core/domain/index.js';
import type {
  FurgonetkaConnection,
  FurgonetkaEffectiveSlot,
  FurgonetkaSettingsStore,
  OrganizationFurgonetkaConnection,
  OrganizationFurgonetkaSettingsStore,
} from '#core/server/furgonetka-ports.js';
import type { IdGenerator, SecretCrypto } from '#core/server/ports.js';
import { tenantConfigSources, tenants, tenantSecrets } from './app-schema.js';
import type { Db } from './client.js';
import {
  furgonetkaOAuthStates as states,
  furgonetkaSlots as slots,
  organizationFurgonetkaOAuthStates as orgStates,
  organizationFurgonetkaSlots as orgSlots,
} from './furgonetka-schema.js';
import { organizationAuditEvents, organizations, organizationSecrets } from './organization-schema.js';

const slotWhere = (tenantId: string, slot: FurgonetkaSlot) => and(eq(slots.tenantId, tenantId), eq(slots.slot, slot));
const stateWhere = (tenantId: string, slot: FurgonetkaSlot) => and(eq(states.tenantId, tenantId), eq(states.slot, slot));
const orgSlotWhere = (organizationId: string, slot: FurgonetkaSlot) => and(eq(orgSlots.organizationId, organizationId), eq(orgSlots.slot, slot));
const orgStateWhere = (organizationId: string, slot: FurgonetkaSlot) => and(eq(orgStates.organizationId, organizationId), eq(orgStates.slot, slot));
const furgonetkaSourceWhere = (tenantId: string) =>
  and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP));

const inheritedConflict = () => appError(
  'conflict',
  'This workspace takes its Furgonetka connection from the organization; switch shipping_furgonetka back to the workspace before changing it.',
  { reason: 'config_inherited' },
);

const credentialsFor = async (db: Db, tenantId: string, slot: FurgonetkaSlot) => {
  const { clientId, clientSecret } = FURGONETKA_APP_KEYS[slot];
  return (await db.select().from(tenantSecrets).where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [clientId, clientSecret]))))
    .map((row) => tenantSecretSchema.parse(row));
};

const orgCredentialsFor = async (db: Db, organizationId: string, slot: FurgonetkaSlot) => {
  const { clientId, clientSecret } = FURGONETKA_APP_KEYS[slot];
  return (await db.select().from(organizationSecrets).where(and(eq(organizationSecrets.organizationId, organizationId), inArray(organizationSecrets.key, [clientId, clientSecret]))))
    .map((row) => organizationSecretSchema.parse(row));
};

const project = (row: typeof slots.$inferSelect): FurgonetkaConnection => ({
  generation: row.generation, attempt: row.attempt, companyId: row.companyId, expiresAt: row.expiresAt,
  refreshVersion: row.refreshVersion, refreshClaimUntil: row.refreshClaimUntil, reconnectRequired: row.reconnectRequired,
  defaults: furgonetkaDefaultsSchema.safeParse(row.defaults).data ?? null,
  grant: furgonetkaEnvelopeSchema.safeParse(row.grant).data ?? null,
  redirectUri: furgonetkaGrantRedirectSchema.safeParse(row.grant).data?.redirectUri ?? null,
  map: furgonetkaMapSchema.safeParse(row.map).data ?? null,
});

const persist = ({ redirectUri, ...connection }: FurgonetkaConnection) => ({
  ...connection,
  grant: connection.grant === null || redirectUri === null ? connection.grant : { ...connection.grant, redirectUri },
});

const projectOrg = (row: typeof orgSlots.$inferSelect): OrganizationFurgonetkaConnection => ({
  generation: row.generation, attempt: row.attempt, companyId: row.companyId, expiresAt: row.expiresAt,
  refreshVersion: row.refreshVersion, refreshClaimUntil: row.refreshClaimUntil, reconnectRequired: row.reconnectRequired,
  defaults: furgonetkaDefaultsSchema.safeParse(row.defaults).data ?? null,
  grant: furgonetkaEnvelopeSchema.safeParse(row.grant).data ?? null,
});

const organizationInheritsFurgonetka = async (tx: Db, organizationId: string): Promise<boolean> => (
  await tx.select({ tenantId: tenantConfigSources.tenantId })
    .from(tenantConfigSources)
    .innerJoin(tenants, eq(tenants.id, tenantConfigSources.tenantId))
    .where(and(eq(tenants.organizationId, organizationId), eq(tenantConfigSources.configGroup, FURGONETKA_CONFIG_GROUP)))
    .limit(1)
).length > 0;

export const createFurgonetkaSettingsStore = (db: Db, ids: IdGenerator): FurgonetkaSettingsStore => ({
  read: async (tenantId, slot) => db.transaction(async (tx) => {
    const [row] = await tx.select().from(slots).where(slotWhere(tenantId, slot)).for('share');
    return row === undefined ? null : { connection: project(row), credentials: await credentialsFor(tx, tenantId, slot) };
  }, { isolationLevel: 'read committed' }),
  findStateSlot: async (tenantId, hash) => {
    const [row] = await db.select({ slot: states.slot }).from(states).where(and(eq(states.tenantId, tenantId), eq(states.hash, hash)));
    return row?.slot ?? null;
  },
  source: async (tenantId) => {
    const [row] = await db.select({
      source: tenantConfigSources.source,
      organizationId: tenants.organizationId,
      organizationStatus: organizations.status,
    }).from(tenants)
      .leftJoin(tenantConfigSources, furgonetkaSourceWhere(tenantId))
      .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (row?.source !== 'organization' || row.organizationId === null) return { source: 'workspace' };
    return {
      source: 'organization',
      organizationId: row.organizationId,
      organizationStatus: row.organizationStatus === 'active' ? 'active' : 'suspended',
    };
  },
  readEffective: async (tenantId, slot): Promise<FurgonetkaEffectiveSlot> => db.transaction(async (tx) => {
    const [meta] = await tx.select({
      source: tenantConfigSources.source,
      organizationId: tenants.organizationId,
      organizationStatus: organizations.status,
    }).from(tenants)
      .leftJoin(tenantConfigSources, furgonetkaSourceWhere(tenantId))
      .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (meta?.source === 'organization' && meta.organizationId !== null) {
      if (meta.organizationStatus !== 'active') {
        return {
          source: 'organization',
          organizationId: meta.organizationId,
          organizationStatus: 'suspended',
          connection: null,
          credentials: [],
          workspaceMap: null,
        };
      }
      const [orgRow] = await tx.select().from(orgSlots).where(orgSlotWhere(meta.organizationId, slot)).for('share');
      const [wsRow] = await tx.select({ map: slots.map }).from(slots).where(slotWhere(tenantId, slot)).for('share');
      return {
        source: 'organization',
        organizationId: meta.organizationId,
        organizationStatus: 'active',
        connection: orgRow === undefined ? null : projectOrg(orgRow),
        credentials: await orgCredentialsFor(tx, meta.organizationId, slot),
        workspaceMap: wsRow === undefined ? null : furgonetkaMapSchema.safeParse(wsRow.map).data ?? null,
      };
    }
    const [row] = await tx.select().from(slots).where(slotWhere(tenantId, slot)).for('share');
    return {
      source: 'workspace',
      connection: row === undefined ? null : project(row),
      credentials: row === undefined ? [] : await credentialsFor(tx, tenantId, slot),
    };
  }, { isolationLevel: 'read committed' }),
  change: async (tenantId, slot, fn) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    const [inherited] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(furgonetkaSourceWhere(tenantId)).limit(1);
    if (inherited !== undefined) return err(inheritedConflict());
    await tx.insert(slots).values({ tenantId, slot, generation: ids.nextId() }).onConflictDoNothing();
    const [row] = await tx.select().from(slots).where(slotWhere(tenantId, slot)).for('update');
    if (row === undefined) throw new Error('Furgonetka slot lock returned no row');
    const [state] = await tx.select().from(states).where(stateWhere(tenantId, slot));
    const connection = project(row);
    const result = fn(connection, await credentialsFor(tx, tenantId, slot), state ?? null);
    if (!result.ok) return result;
    const change = result.value;
    if (change.credentials !== undefined && change.credentials.length > 0) {
      await tx.insert(tenantSecrets).values(change.credentials.map((credential) => ({ ...credential, tenantId }))).onConflictDoUpdate({
        target: [tenantSecrets.tenantId, tenantSecrets.key],
        set: { ciphertext: sql`excluded.ciphertext`, iv: sql`excluded.iv`, authTag: sql`excluded.auth_tag`, maskedPreview: sql`excluded.masked_preview`, updatedAt: sql`excluded.updated_at` },
      });
    }
    if (change.state === null) await tx.delete(states).where(stateWhere(tenantId, slot));
    else if (change.state !== undefined) {
      await tx.insert(states).values({ ...change.state, tenantId, slot }).onConflictDoUpdate({ target: [states.tenantId, states.slot], set: change.state });
    }
    await tx.update(slots).set(persist(connection)).where(slotWhere(tenantId, slot));
    return ok(change.value);
  }, { isolationLevel: 'read committed' }),
  changeMap: async (tenantId, slot, fn) => db.transaction(async (tx) => {
    const [peek] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    const linked = peek?.organizationId ?? null;
    const org = linked === null
      ? null
      : (await tx.select({ status: organizations.status }).from(organizations).where(eq(organizations.id, linked)).for('no key update'))[0] ?? null;
    const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    if (workspace === undefined) return err(notFound('Workspace not found'));
    if (workspace.organizationId !== linked) {
      return err(appError('conflict', 'The workspace changed its organization meanwhile; retry the operation', { reason: 'configuration_changed' }));
    }
    const [inherited] = await tx.select({ source: tenantConfigSources.source }).from(tenantConfigSources).where(furgonetkaSourceWhere(tenantId)).limit(1);
    await tx.insert(slots).values({ tenantId, slot, generation: ids.nextId() }).onConflictDoNothing();
    const [row] = await tx.select().from(slots).where(slotWhere(tenantId, slot)).for('update');
    if (row === undefined) throw new Error('Furgonetka slot lock returned no row');
    const connection = project(row);
    const effective = inherited !== undefined && linked !== null
      ? await (async () => {
        const [orgRow] = await tx.select().from(orgSlots).where(orgSlotWhere(linked, slot)).for('share');
        return {
          source: 'organization' as const,
          organizationId: linked,
          organizationStatus: org?.status === 'active' ? 'active' as const : 'suspended' as const,
          companyId: orgRow?.companyId ?? null,
          generation: orgRow?.generation ?? null,
          refreshVersion: orgRow?.refreshVersion ?? 0,
          refreshClaimUntil: orgRow?.refreshClaimUntil ?? null,
        };
      })()
      : {
        source: 'workspace' as const,
        companyId: connection.companyId,
        generation: connection.generation,
        refreshVersion: connection.refreshVersion,
        refreshClaimUntil: connection.refreshClaimUntil,
      };
    const result = fn(connection, effective);
    if (!result.ok) return result;
    await tx.update(slots).set({ map: connection.map }).where(slotWhere(tenantId, slot));
    return ok(result.value.value);
  }, { isolationLevel: 'read committed' }),
});

export const createOrganizationFurgonetkaSettingsStore = (db: Db, ids: IdGenerator): OrganizationFurgonetkaSettingsStore => ({
  read: async (organizationId, slot) => db.transaction(async (tx) => {
    const [org] = await tx.select({ status: organizations.status }).from(organizations).where(eq(organizations.id, organizationId)).for('share');
    if (org === undefined) return null;
    const [row] = await tx.select().from(orgSlots).where(orgSlotWhere(organizationId, slot)).for('share');
    return {
      status: org.status,
      connection: row === undefined ? null : projectOrg(row),
      credentials: await orgCredentialsFor(tx, organizationId, slot),
    };
  }, { isolationLevel: 'read committed' }),
  findStateSlot: async (organizationId, hash) => {
    const [row] = await db.select({ slot: orgStates.slot }).from(orgStates)
      .where(and(eq(orgStates.organizationId, organizationId), eq(orgStates.hash, hash)));
    return row?.slot ?? null;
  },
  change: async (organizationId, slot, fn) => db.transaction(async (tx) => {
    const [org] = await tx.select({ status: organizations.status }).from(organizations)
      .where(eq(organizations.id, organizationId)).for('no key update');
    if (org === undefined) return err(notFound('Organization not found'));
    const inherited = await organizationInheritsFurgonetka(tx, organizationId);
    await tx.insert(orgSlots).values({ organizationId, slot, generation: ids.nextId() }).onConflictDoNothing();
    const [row] = await tx.select().from(orgSlots).where(orgSlotWhere(organizationId, slot)).for('update');
    if (row === undefined) throw new Error('Organization Furgonetka slot lock returned no row');
    const [state] = await tx.select().from(orgStates).where(orgStateWhere(organizationId, slot));
    const connection = projectOrg(row);
    const result = fn(connection, await orgCredentialsFor(tx, organizationId, slot), state ?? null, { status: org.status, inherited });
    if (!result.ok) return result;
    const change = result.value;
    if (change.credentials !== undefined && change.credentials.length > 0) {
      await tx.insert(organizationSecrets).values(change.credentials.map((credential) => ({ ...credential, organizationId }))).onConflictDoUpdate({
        target: [organizationSecrets.organizationId, organizationSecrets.key],
        set: { ciphertext: sql`excluded.ciphertext`, iv: sql`excluded.iv`, authTag: sql`excluded.auth_tag`, maskedPreview: sql`excluded.masked_preview`, updatedAt: sql`excluded.updated_at` },
      });
    }
    if (change.state === null) await tx.delete(orgStates).where(orgStateWhere(organizationId, slot));
    else if (change.state !== undefined) {
      await tx.insert(orgStates).values({ ...change.state, organizationId, slot }).onConflictDoUpdate({
        target: [orgStates.organizationId, orgStates.slot],
        set: change.state,
      });
    }
    await tx.update(orgSlots).set(connection).where(orgSlotWhere(organizationId, slot));
    if (change.audit !== undefined) {
      await tx.insert(organizationAuditEvents).values({ ...change.audit, organizationId });
    }
    return ok(change.value);
  }, { isolationLevel: 'read committed' }),
});

export const sanitizeFurgonetkaConnections = async (db: Db, crypto: SecretCrypto, ids: IdGenerator): Promise<void> => {
  const rows = await db.select({ tenantId: slots.tenantId, slot: slots.slot }).from(slots);
  for (const row of rows) {
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(slots).where(slotWhere(row.tenantId, row.slot)).for('update');
      if (current === undefined) return;
      const connection = project(current);
      const credentials = await credentialsFor(tx, row.tenantId, row.slot);
      const usableApp = credentials.length === 2 && credentials.every((secret) => crypto.decrypt(secret).ok);
      if (!usableApp || (connection.grant !== null && !crypto.decrypt(connection.grant).ok)) {
        connection.grant = null;
        connection.attempt = null;
        connection.companyId = null;
        connection.generation = ids.nextId();
        connection.expiresAt = null;
        connection.refreshClaimUntil = null;
        connection.reconnectRequired = false;
      }
      if (connection.map?.envelope != null && !crypto.decrypt(connection.map.envelope).ok) connection.map = null;
      if (!usableApp || connection.attempt === null) await tx.delete(states).where(stateWhere(row.tenantId, row.slot));
      await tx.update(slots).set(persist(connection)).where(slotWhere(row.tenantId, row.slot));
    }, { isolationLevel: 'read committed' });
  }
  const orgRows = await db.select({ organizationId: orgSlots.organizationId, slot: orgSlots.slot }).from(orgSlots);
  for (const row of orgRows) {
    await db.transaction(async (tx) => {
      await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, row.organizationId)).for('no key update');
      const [current] = await tx.select().from(orgSlots).where(orgSlotWhere(row.organizationId, row.slot)).for('update');
      if (current === undefined) return;
      const connection = projectOrg(current);
      const credentials = await orgCredentialsFor(tx, row.organizationId, row.slot);
      const usableApp = credentials.length === 2 && credentials.every((secret) => crypto.decrypt(secret).ok);
      if (!usableApp || (connection.grant !== null && !crypto.decrypt(connection.grant).ok)) {
        connection.grant = null;
        connection.attempt = null;
        connection.companyId = null;
        connection.generation = ids.nextId();
        connection.expiresAt = null;
        connection.refreshClaimUntil = null;
        connection.reconnectRequired = false;
      }
      if (!usableApp || connection.attempt === null) await tx.delete(orgStates).where(orgStateWhere(row.organizationId, row.slot));
      await tx.update(orgSlots).set(connection).where(orgSlotWhere(row.organizationId, row.slot));
    }, { isolationLevel: 'read committed' });
  }
};
