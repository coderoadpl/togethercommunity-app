import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { organizationStripeEndpoints, organizations } from './organization-schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 17).toString('base64'));
const stored = (organizationId: string, mode: 'live' | 'test', plaintext = `whsec_${organizationId}_${mode}`) => ({
  organizationId, mode, endpointId: `we_${organizationId}_${mode}`,
  ...crypto.encrypt(plaintext),
  apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner',
});

describe('organization Stripe endpoint storage', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase('together_organization_stripe_endpoints_test', databaseUrl);
    await database.db.insert(organizations).values(['organization-a', 'organization-b'].map((id) => ({
      id, slug: id, name: id, createdAt: at, updatedAt: at,
    })));
  });
  afterAll(async () => { await database?.close(); });

  it('keeps one endpoint row per organization and mode and round-trips an envelope written into it', async () => {
    const plaintext = 'whsec_current_endpoint_storage_fixture';
    const values = [stored('organization-a', 'live'), stored('organization-a', 'test', plaintext), stored('organization-b', 'live')];
    await database.db.insert(organizationStripeEndpoints).values(values);
    const [row] = await database.db.select().from(organizationStripeEndpoints).where(and(
      eq(organizationStripeEndpoints.organizationId, 'organization-a'), eq(organizationStripeEndpoints.mode, 'test'),
    ));
    expect(row).toMatchObject({ organizationId: 'organization-a', mode: 'test', endpointId: 'we_organization-a_test' });
    if (row === undefined) throw new Error('Endpoint missing');
    expect(crypto.decrypt(row)).toEqual({ ok: true, value: plaintext });
    expect(JSON.stringify(row)).not.toContain(plaintext);
    await expect(database.db.insert(organizationStripeEndpoints).values(stored('organization-a', 'test'))).rejects.toThrow();
  });

  it('accepts the previous envelope columns only together and round-trips an envelope written into them', async () => {
    const plaintext = 'whsec_previous_endpoint_storage_fixture';
    const previous = crypto.encrypt(plaintext);
    const scope = and(eq(organizationStripeEndpoints.organizationId, 'organization-a'), eq(organizationStripeEndpoints.mode, 'live'));
    await expect(database.db.update(organizationStripeEndpoints).set({ previousCiphertext: previous.ciphertext }).where(scope)).rejects.toThrow();
    await database.db.update(organizationStripeEndpoints).set({
      previousCiphertext: previous.ciphertext, previousIv: previous.iv, previousAuthTag: previous.authTag,
      previousExpiresAt: '2026-11-26T12:00:00.000Z',
    }).where(scope);
    const [row] = await database.db.select().from(organizationStripeEndpoints).where(scope);
    if (row?.previousCiphertext == null || row.previousIv === null || row.previousAuthTag === null) throw new Error('Previous envelope missing');
    expect(crypto.decrypt({ ciphertext: row.previousCiphertext, iv: row.previousIv, authTag: row.previousAuthTag }))
      .toEqual({ ok: true, value: plaintext });
    expect(row.previousExpiresAt).toBe('2026-11-26T12:00:00.000Z');
    expect(JSON.stringify(row)).not.toContain(plaintext);
  });

  it('rejects invalid modes and an organization that does not exist', async () => {
    await expect(database.db.execute(sql`INSERT INTO organization_stripe_endpoints
      (organization_id, mode, endpoint_id, ciphertext, iv, auth_tag, api_version, updated_at, updated_by_user_id)
      VALUES ('organization-a', 'other', 'we_invalid', 'cipher', 'iv', 'tag', 'version', ${at}, 'owner')`)).rejects.toThrow();
    await expect(database.db.insert(organizationStripeEndpoints).values(stored('organization-missing', 'live'))).rejects.toThrow();
  });

  it('cascades only the deleted organization endpoints', async () => {
    await database.db.delete(organizations).where(eq(organizations.id, 'organization-a'));
    const remaining = await database.db.select().from(organizationStripeEndpoints);
    expect(remaining.map((row) => [row.organizationId, row.mode])).toEqual([['organization-b', 'live']]);
  });
});
