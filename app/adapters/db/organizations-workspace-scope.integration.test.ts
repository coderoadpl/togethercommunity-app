import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TenantSecretKey } from '#core/domain/index.js';

import { createEffectiveTenantConfigReader, createOrganizationSecretRepository, readWorkspaceInvoicingSecretKeys } from './organizations.js';
import { organizations, tenantConfigSources, tenantSecrets, tenantSesSettings, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-22T10:00:00.000Z';
const own = 'workspace';
const other = 'other';
const inheriting = 'inheriting';
const workspaces = [other, own, inheriting];
const organizationOf = (tenantId: string) => `organization-of-${tenantId}`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const reader = () => createEffectiveTenantConfigReader(database.db);

const envelope = (tenantId: string, key: TenantSecretKey) => ({ ciphertext: `${tenantId}:${key}`, iv: `iv-${tenantId}`, authTag: `tag-${tenantId}` });

const inherit = (tenantId: string, configGroup: 'email_transport' | 'shipping_carrier') => database.db.insert(tenantConfigSources)
  .values({ tenantId, configGroup, source: 'organization', updatedAt: now, updatedByUserId: 'staff' });

const storeSecrets = (tenantId: string, keys: readonly TenantSecretKey[]) => database.db.insert(tenantSecrets).values(keys.map((key) => ({
  id: `${tenantId}-${key}`, tenantId, key, ...envelope(tenantId, key), maskedPreview: '***', updatedAt: now,
})));

const verifiedSenders = async () => new Map((await database.db.select().from(tenantSesSettings))
  .map(({ tenantId, identityVerifiedAt, broadcastsEnabled }) => [tenantId, { verified: identityVerifiedAt !== null, broadcastsEnabled }]));

beforeAll(async () => {
  database = await createTestDatabase('together_organizations_scope', baseDatabaseUrl);
  await database.db.insert(organizations).values(workspaces.map((tenantId) => ({
    id: organizationOf(tenantId), slug: organizationOf(tenantId), name: organizationOf(tenantId), createdAt: now, updatedAt: now,
  })));
  await database.db.insert(tenants).values(workspaces.map((id) => ({
    id, slug: id, name: id, createdAt: now, organizationId: organizationOf(id),
  })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(tenantSecrets);
  await database.db.delete(tenantConfigSources);
  await database.db.delete(tenantSesSettings);
});

describe('organization secret writes with workspaces of two organizations', () => {
  it('clears the sender verification only of inheriting workspaces of the written organization', async () => {
    for (const tenantId of [own, other]) await inherit(tenantId, 'email_transport');
    await database.db.insert(tenantSesSettings).values([own, other].map((tenantId) => ({
      tenantId, fromAddress: `sender@${tenantId}.example.com`, fromName: tenantId, identity: `${tenantId}.example.com`,
      webhookToken: `example-webhook-token-${tenantId}`, identityVerifiedAt: now, broadcastsEnabled: true,
    })));

    await createOrganizationSecretRepository(database.db).set(organizationOf(own), {
      secret: { id: 'shared-secret', key: 'ses.secretAccessKey', ciphertext: 'ciphertext', iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: now },
      group: 'email_transport',
      audit: { id: 'audit', kind: 'secret.set', actorUserId: 'staff', actorEmail: 'staff@example.com', actorKeyId: null, subjectTenantId: null, subjectUserId: null, at: now },
    });

    expect(await verifiedSenders()).toEqual(new Map([
      [other, { verified: true, broadcastsEnabled: true }],
      [own, { verified: false, broadcastsEnabled: false }],
    ]));
  });
});

describe('invoicing configuration reads of two workspaces', () => {
  it('reads only the invoicing secrets of the calling workspace', async () => {
    await storeSecrets(own, ['ksef.token']);
    await storeSecrets(other, ['ksef.token', 'ksef.contextNip']);

    expect((await reader().readInvoicing(own)).secrets).toEqual({ 'ksef.token': envelope(own, 'ksef.token') });
  });

  it('names only the invoicing secrets stored by the calling workspace', async () => {
    await storeSecrets(own, ['ksef.token']);
    await storeSecrets(other, ['ksef.token', 'ksef.contextNip']);

    expect(await readWorkspaceInvoicingSecretKeys(database.db, own)).toEqual(['ksef.token']);
  });
});

describe('carrier configuration reads of two workspaces', () => {
  it('keeps the workspace carrier source while another workspace inherits', async () => {
    await inherit(inheriting, 'shipping_carrier');

    expect(await reader().readShipx(own)).toMatchObject({ source: 'workspace', organizationStatus: null });
    expect(await reader().readShipx(inheriting)).toMatchObject({ source: 'organization', organizationStatus: 'active' });
  });

  it('reads only the carrier secrets of the calling workspace', async () => {
    await storeSecrets(own, ['shipx.sandbox.token']);
    await storeSecrets(other, ['shipx.sandbox.token', 'shipx.sandbox.organizationId']);

    expect((await reader().readShipx(own)).secrets).toEqual({
      'shipx.sandbox.token': { ...envelope(own, 'shipx.sandbox.token'), maskedPreview: '***', updatedAt: now },
    });
  });
});
