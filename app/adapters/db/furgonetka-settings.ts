import { and, eq, inArray, sql } from 'drizzle-orm';
import { FURGONETKA_APP_KEYS, furgonetkaDefaultsSchema, furgonetkaEnvelopeSchema, furgonetkaMapSchema, type FurgonetkaSlot } from '#core/domain/furgonetka.js';
import { ok, tenantSecretSchema } from '#core/domain/index.js';
import type { FurgonetkaConnection, FurgonetkaSettingsStore } from '#core/server/furgonetka-ports.js';
import type { IdGenerator, SecretCrypto } from '#core/server/ports.js';
import { tenantSecrets } from './app-schema.js';
import type { Db } from './client.js';
import { furgonetkaOAuthStates as states, furgonetkaSlots as slots } from './furgonetka-schema.js';

const slotWhere = (tenantId: string, slot: FurgonetkaSlot) => and(eq(slots.tenantId, tenantId), eq(slots.slot, slot));
const stateWhere = (tenantId: string, slot: FurgonetkaSlot) => and(eq(states.tenantId, tenantId), eq(states.slot, slot));
const credentialsFor = async (db: Db, tenantId: string, slot: FurgonetkaSlot) => {
  const { clientId, clientSecret } = FURGONETKA_APP_KEYS[slot];
  return (await db.select().from(tenantSecrets).where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [clientId, clientSecret]))))
    .map((row) => tenantSecretSchema.parse(row));
};
const project = (row: typeof slots.$inferSelect): FurgonetkaConnection => ({
  generation: row.generation, attempt: row.attempt, companyId: row.companyId, expiresAt: row.expiresAt,
  refreshVersion: row.refreshVersion, refreshClaimUntil: row.refreshClaimUntil, reconnectRequired: row.reconnectRequired,
  defaults: furgonetkaDefaultsSchema.safeParse(row.defaults).data ?? null,
  grant: furgonetkaEnvelopeSchema.safeParse(row.grant).data ?? null,
  map: furgonetkaMapSchema.safeParse(row.map).data ?? null,
});

export const createFurgonetkaSettingsStore = (db: Db, ids: IdGenerator): FurgonetkaSettingsStore => ({
  read: async (tenantId, slot) => db.transaction(async (tx) => {
    const [row] = await tx.select().from(slots).where(slotWhere(tenantId, slot)).for('share');
    return row === undefined ? null : { connection: project(row), credentials: await credentialsFor(tx, tenantId, slot) };
  }),
  findStateSlot: async (tenantId, hash) => {
    const [row] = await db.select({ slot: states.slot }).from(states).where(and(eq(states.tenantId, tenantId), eq(states.hash, hash)));
    return row?.slot ?? null;
  },
  change: async (tenantId, slot, fn) => db.transaction(async (tx) => {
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
    await tx.update(slots).set(connection).where(slotWhere(tenantId, slot));
    return ok(change.value);
  }),
});

export const sanitizeFurgonetkaConnections = async (db: Db, crypto: SecretCrypto, ids: IdGenerator): Promise<void> => {
  const store = createFurgonetkaSettingsStore(db, ids);
  const rows = await db.select({ tenantId: slots.tenantId, slot: slots.slot }).from(slots);
  for (const row of rows) {
    await store.change(row.tenantId, row.slot, (connection, credentials) => {
      const usableApp = credentials.length === 2 && credentials.every((row) => crypto.decrypt(row).ok);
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
      return ok({ value: null, ...(!usableApp || connection.attempt === null ? { state: null } : {}) });
    });
  }
};
