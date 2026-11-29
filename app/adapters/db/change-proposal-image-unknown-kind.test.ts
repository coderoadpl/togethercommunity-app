import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { QUARANTINED_IMAGE_LIMITS, type Identity, type ProposalImageReference, type ShopManagementKey } from '#core/domain/index.js';
import {
  getChangeProposalImage,
  getPublicImageAssetUrl,
  purgeShopManagementKeys,
  rejectChangeProposal,
  revokeShopManagementKey,
  shopManagementKeyCapabilities,
  sweepQuarantinedImages,
  withdrawOwnChangeProposal,
  type Ctx,
} from '#core/server/index.js';
import { createObjectStorageFake } from '#core/server/testing/object-storage-fake.js';

import { createChangeProposalGroupRepository } from './change-proposal-groups.js';
import { createQuarantinedImageLocks, createQuarantinedImageRepository } from './change-proposal-images.js';
import { createChangeProposalPeopleReader } from './change-proposal-people.js';
import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import { createChangeProposalRepository, createChangeProposalTargetLabelReader } from './change-proposals.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import { createTenantSecretRepository } from './repositories.js';
import {
  changeProposalEvents,
  changeProposalImagePublications,
  changeProposalImages,
  changeProposals,
  shopManagementKeyEvents,
  shopManagementKeys,
  tenants,
} from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 't-image-kind-acme';
const STUDIO = 't-image-kind-studio';
const NOW = '2026-03-01T10:00:00.000Z';
const OLD = '2026-02-01T10:00:00.000Z';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const UNKNOWN_KIND = 'lesson-image';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 5).toString('base64'));

const key = (id: string, tenantId: string): ShopManagementKey => ({
  id, tenantId, name: `Agent ${id}`, keyHash: `hash-${id}`, scopes: ['shop:catalog:read', 'shop:catalog:write'], mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-01-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const ownerOf = (tenantId: string): Ctx => {
  const identity: Identity = {
    userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId, tenantSlug: tenantId, tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  };
  return { identity };
};

const keyCtxOf = (created: ShopManagementKey): Ctx => ({
  identity: { ...ownerOf(created.tenantId).identity, userId: ISSUER, email: 'issuer@example.test' },
  capabilities: shopManagementKeyCapabilities(created),
  machineActor: { kind: 'shop_management_key', apiKeyId: created.id, mode: 'propose' },
});

const digestOf = (index: number): string => index.toString(16).padStart(64, '0');

const quarantineKey = (tenantId: string, apiKeyId: string, kind: string, index: number): string =>
  `image-asset-quarantine/${tenantId}/${apiKeyId}/${kind}/${digestOf(index)}.png`;

const publicKey = (tenantId: string, kind: string, index: number): string => `image-assets/${tenantId}/${kind}/${digestOf(index)}.png`;

const harness = () => {
  const objects = createObjectStorageFake();
  const logger = { error: vi.fn<(message: string) => void>() };
  const clock = { now: NOW };
  const deps = {
    changeProposalTransaction: createChangeProposalTransaction(database.db, logger, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto)),
    changeProposals: createChangeProposalRepository(database.db),
    changeProposalGroups: createChangeProposalGroupRepository(database.db),
    shopManagementKeys: createShopManagementKeyRepository(database.db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(database.db),
    changeProposalPeople: createChangeProposalPeopleReader(database.db),
    quarantinedImages: createQuarantinedImageRepository(database.db),
    keyDownloadFiles: createKeyDownloadFileRepository(database.db),
    storage: objects.storage,
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(database.db), secretCrypto),
    contentHash: createContentHash(),
    logger,
    ids: { nextId: () => `image-kind-${String(++sequence)}` },
    clock: { nowIso: () => clock.now },
  };
  const seedImage = async (tenantId: string, apiKeyId: string, kind: string, index: number, createdAt = OLD): Promise<void> => {
    await database.db.insert(changeProposalImages).values({
      tenantId, apiKeyId, kind: 'product-cover', digest: digestOf(index), extension: 'png', sizeBytes: 10, createdAt,
    });
    await database.db.execute(sql`update ${changeProposalImages} set kind = ${kind}
      where ${changeProposalImages.tenantId} = ${tenantId} and ${changeProposalImages.apiKeyId} = ${apiKeyId}
      and ${changeProposalImages.kind} = 'product-cover' and ${changeProposalImages.digest} = ${digestOf(index)}`);
    objects.objects.set(quarantineKey(tenantId, apiKeyId, kind, index), { bytes: new Uint8Array([index]), contentType: 'image/png' });
  };
  const seedPublication = async (tenantId: string, kind: string, index: number, startedAt = OLD, attemptId = `attempt-${String(index)}`): Promise<void> => {
    await database.db.insert(changeProposalImagePublications).values({
      tenantId, attemptId, kind: 'product-cover', digest: digestOf(index), extension: 'png', startedAt,
    });
    await database.db.execute(sql`update ${changeProposalImagePublications} set kind = ${kind}
      where ${changeProposalImagePublications.tenantId} = ${tenantId} and ${changeProposalImagePublications.kind} = 'product-cover'
      and ${changeProposalImagePublications.digest} = ${digestOf(index)}`);
    objects.objects.set(publicKey(tenantId, kind, index), { bytes: new Uint8Array([index]), contentType: 'image/png' });
  };
  return { objects, clock, deps, seedImage, seedPublication };
};

const unknownRows = async () => ({
  images: await database.db.select().from(changeProposalImages).where(sql`${changeProposalImages.kind} = ${UNKNOWN_KIND}`)
    .orderBy(asc(changeProposalImages.tenantId), asc(changeProposalImages.digest)),
  publications: await database.db.select().from(changeProposalImagePublications).where(sql`${changeProposalImagePublications.kind} = ${UNKNOWN_KIND}`)
    .orderBy(asc(changeProposalImagePublications.tenantId), asc(changeProposalImagePublications.digest)),
});

const knownImages = async (tenantId: string) =>
  (await database.db.select({ digest: changeProposalImages.digest, releasedAt: changeProposalImages.releasedAt }).from(changeProposalImages)
    .where(and(eq(changeProposalImages.tenantId, tenantId), eq(changeProposalImages.kind, 'product-cover'))))
    .map((row) => `${row.digest.replace(/^0+/u, '')}:${row.releasedAt === null ? 'held' : 'released'}`).sort();

const configureStorage = async (tenantId: string): Promise<void> => {
  await createTenantSecretRepository(database.db).upsert(tenantId, {
    id: `storage-${tenantId}`, tenantId, key: 's3.configuration', maskedPreview: 'configured', updatedAt: NOW,
    ...secretCrypto.encrypt(JSON.stringify({
      provider: 'aws_s3', endpoint: 'https://storage.example.test', region: 'auto', bucket: 'assets', accessKeyId: 'a', secretAccessKey: 's',
    })),
  });
};

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposal_image_kind', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  for (const table of ['change_proposal_images', 'change_proposal_image_publications']) {
    await database.db.execute(sql.raw(`alter table ${table} drop constraint ${table}_kind_check`));
    await database.db.execute(sql.raw(`alter table ${table} add constraint ${table}_kind_check check (char_length(kind) between 1 and 64)`));
  }
  await database.db.insert(tenants).values([
    { id: ACME, slug: 'acme', name: 'Acme', createdAt: NOW },
    { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: NOW },
  ]);
  await configureStorage(ACME);
  await configureStorage(STUDIO);
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [changeProposalImages, changeProposalImagePublications, changeProposalEvents, changeProposals, shopManagementKeyEvents, shopManagementKeys]) {
    await database.db.delete(table);
  }
  for (const created of [key('key-acme', ACME), key('key-acme-second', ACME), key('key-studio', STUDIO)]) {
    await createShopManagementKeyRepository(database.db).create(created.tenantId, created, {
      id: `key-event-${String(++sequence)}`, tenantId: created.tenantId, apiKeyId: created.id, kind: 'created', actorUserId: ISSUER,
      method: null, route: null, resourceId: null, at: created.createdAt,
    });
  }
});

describe('quarantined images of a kind this release does not know', () => {
  it('are left exactly as they are by the sweep in every workspace, and never fill its batch', async () => {
    const h = harness();
    for (let index = 1; index <= QUARANTINED_IMAGE_LIMITS.sweepAssetsPerTenant + 5; index += 1) {
      await h.seedImage(ACME, 'key-acme', UNKNOWN_KIND, 1000 + index, '2026-01-01T00:00:00.000Z');
    }
    await h.seedImage(ACME, 'key-acme', 'product-cover', 1);
    await h.seedImage(STUDIO, 'key-studio', UNKNOWN_KIND, 2);
    await h.seedImage(STUDIO, 'key-studio', 'product-cover', 3);
    await h.seedPublication(ACME, UNKNOWN_KIND, 4);
    await h.seedPublication(ACME, 'product-cover', 5);
    await h.seedPublication(STUDIO, UNKNOWN_KIND, 6);
    const before = await unknownRows();

    expect(await sweepQuarantinedImages({ ...h.deps, budgetMs: 60_000 })).toMatchObject({ ok: true, value: { failed: 0 } });

    expect(await unknownRows()).toEqual(before);
    expect(await knownImages(ACME)).toEqual([]);
    expect(await knownImages(STUDIO)).toEqual([]);
    expect(h.objects.objects.has(quarantineKey(ACME, 'key-acme', 'product-cover', 1))).toBe(false);
    expect(h.objects.objects.has(quarantineKey(STUDIO, 'key-studio', 'product-cover', 3))).toBe(false);
    expect(h.objects.objects.has(quarantineKey(STUDIO, 'key-studio', UNKNOWN_KIND, 2))).toBe(true);
    expect(h.objects.keysUnder(`image-asset-quarantine/${ACME}/key-acme/${UNKNOWN_KIND}/`)).toHaveLength(QUARANTINED_IMAGE_LIMITS.sweepAssetsPerTenant + 5);
    expect(h.objects.objects.has(publicKey(ACME, 'product-cover', 5))).toBe(false);
    expect(h.objects.objects.has(publicKey(ACME, UNKNOWN_KIND, 4))).toBe(true);
    expect(h.objects.objects.has(publicKey(STUDIO, UNKNOWN_KIND, 6))).toBe(true);

    const images = createQuarantinedImageRepository(database.db);
    expect(await images.listTenantIdsToSweep('2026-02-22T10:00:00.000Z', NOW, 10)).toEqual([]);
    expect(await images.listTenantIdsWithPublicationsBefore(NOW, 10)).toEqual([]);
    expect(await images.listPublicationsBefore(ACME, NOW, 10)).toEqual([]);
  });

  it('are left alone by the release after a decision, which releases the known image the proposal attached', async () => {
    const h = harness();
    await h.seedImage(ACME, 'key-acme', 'product-cover', 1, NOW);
    await h.seedImage(ACME, 'key-acme', UNKNOWN_KIND, 2, NOW);
    await h.seedImage(STUDIO, 'key-studio', UNKNOWN_KIND, 1, NOW);
    await database.db.insert(changeProposals).values({
      id: 'p-cover', tenantId: ACME, operation: 'product.update',
      input: { id: 'mug', coverUrl: `/api/public/assets/product-cover/${digestOf(1)}.png` }, effect: {}, targetKind: 'product', targetId: 'mug',
      status: 'pending', proposedByKeyId: 'key-acme', proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt: NOW,
      expiresAt: '2026-03-31T10:00:00.000Z',
    });
    const before = await unknownRows();

    expect(await rejectChangeProposal(ownerOf(ACME), { id: 'p-cover' }, h.deps)).toMatchObject({ ok: true, value: { status: 'rejected' } });

    expect(await knownImages(ACME)).toEqual([]);
    expect(await unknownRows()).toEqual(before);
    expect(h.objects.objects.has(quarantineKey(ACME, 'key-acme', UNKNOWN_KIND, 2))).toBe(true);
  });

  it('are left alone when their key is revoked, and when the workspace keys are purged', async () => {
    const h = harness();
    await h.seedImage(ACME, 'key-acme-second', 'product-cover', 1, NOW);
    await h.seedImage(ACME, 'key-acme-second', UNKNOWN_KIND, 2, NOW);
    await h.seedImage(STUDIO, 'key-studio', 'product-cover', 3, NOW);
    await h.seedImage(STUDIO, 'key-studio', UNKNOWN_KIND, 4, NOW);
    const before = await unknownRows();

    expect(await revokeShopManagementKey(ownerOf(ACME), { id: 'key-acme-second' }, h.deps)).toMatchObject({ ok: true });
    expect(await knownImages(ACME)).toEqual([]);
    expect(await knownImages(STUDIO)).toEqual(['3:held']);

    h.clock.now = '2026-03-09T10:00:00.000Z';
    expect(await purgeShopManagementKeys(ownerOf(STUDIO), h.deps)).toMatchObject({ ok: true, value: { purged: 1 } });
    expect(await knownImages(STUDIO)).toEqual([]);

    expect(await unknownRows()).toEqual(before);
    expect(h.objects.objects.has(quarantineKey(ACME, 'key-acme-second', UNKNOWN_KIND, 2))).toBe(true);
    expect(h.objects.objects.has(quarantineKey(STUDIO, 'key-studio', UNKNOWN_KIND, 4))).toBe(true);
  });

  it('still count toward the image limits of their key', async () => {
    const h = harness();
    await database.db.insert(changeProposalImages).values(Array.from({ length: QUARANTINED_IMAGE_LIMITS.assetsPerKey - 1 }, (_unused, index) => ({
      tenantId: ACME, apiKeyId: 'key-acme', kind: 'product-cover' as const, digest: digestOf(5000 + index), extension: 'png' as const, sizeBytes: 10, createdAt: NOW,
    })));
    await database.db.execute(sql`update ${changeProposalImages} set kind = ${UNKNOWN_KIND} where ${changeProposalImages.tenantId} = ${ACME}`);
    const stored = { present: async () => ({ ok: true as const, value: true }), store: async () => ({ ok: true as const, value: undefined }) };
    const repository = h.deps.quarantinedImages;
    const reference = (index: number): ProposalImageReference => ({ kind: 'product-cover', digest: digestOf(index), extension: 'png' });

    expect(await repository.insert(ACME, { tenantId: ACME, apiKeyId: 'key-acme', ...reference(1), sizeBytes: 10, createdAt: NOW }, stored))
      .toMatchObject({ kind: 'stored' });
    expect(await repository.insert(ACME, { tenantId: ACME, apiKeyId: 'key-acme', ...reference(2), sizeBytes: 10, createdAt: NOW }, stored))
      .toEqual({ kind: 'cap_exceeded', cap: 'key_quarantined_images' });
    expect(await repository.insert(STUDIO, { tenantId: STUDIO, apiKeyId: 'key-studio', ...reference(2), sizeBytes: 10, createdAt: NOW }, stored))
      .toMatchObject({ kind: 'stored' });
  });

  it('never take a slot of a bounded selection: an older unknown publication or an unknown-only workspace leaves it to known work', async () => {
    const h = harness();
    await h.seedImage(STUDIO, 'key-studio', UNKNOWN_KIND, 1, '2026-01-01T00:00:00.000Z');
    await h.seedImage(ACME, 'key-acme', 'product-cover', 2);
    await h.seedPublication(STUDIO, UNKNOWN_KIND, 3, '2026-01-01T00:00:00.000Z');
    await h.seedPublication(ACME, UNKNOWN_KIND, 4, '2026-01-02T00:00:00.000Z');
    await h.seedPublication(ACME, 'product-cover', 5);
    const images = createQuarantinedImageRepository(database.db);

    expect(await images.listTenantIdsToSweep('2026-02-22T10:00:00.000Z', NOW, 1)).toEqual([ACME]);
    expect(await images.listTenantIdsWithPublicationsBefore(NOW, 1)).toEqual([ACME]);
    expect(await images.listPublicationsBefore(ACME, NOW, 1)).toEqual([
      { attemptId: 'attempt-5', image: { kind: 'product-cover', digest: digestOf(5), extension: 'png' }, startedAt: OLD },
    ]);
    expect(await images.listPublicationsBefore(STUDIO, NOW, 1)).toEqual([]);
  });

  it('are left in place when the publications of an attempt that shares their workspace and attempt id settle', async () => {
    const h = harness();
    await h.seedPublication(ACME, 'product-cover', 1, NOW, 'attempt-shared');
    await h.seedPublication(ACME, UNKNOWN_KIND, 2, NOW, 'attempt-shared');
    const before = await unknownRows();
    expect(before.publications).toHaveLength(1);

    await createQuarantinedImageLocks(database.db).settlePublications(ACME, 'attempt-shared');

    expect(await unknownRows()).toEqual(before);
    expect(await database.db.select().from(changeProposalImagePublications).where(eq(changeProposalImagePublications.kind, 'product-cover'))).toEqual([]);
  });

  it('still count toward the byte limit of their key', async () => {
    const h = harness();
    const rows = Math.ceil(QUARANTINED_IMAGE_LIMITS.bytesPerKey / QUARANTINED_IMAGE_LIMITS.imageMaxBytes);
    const sizeBytes = Math.ceil(QUARANTINED_IMAGE_LIMITS.bytesPerKey / rows);
    expect(rows).toBeLessThan(QUARANTINED_IMAGE_LIMITS.assetsPerKey);
    await database.db.insert(changeProposalImages).values(Array.from({ length: rows }, (_unused, index) => ({
      tenantId: ACME, apiKeyId: 'key-acme', kind: 'product-cover' as const, digest: digestOf(6000 + index), extension: 'png' as const, sizeBytes, createdAt: NOW,
    })));
    await database.db.execute(sql`update ${changeProposalImages} set kind = ${UNKNOWN_KIND} where ${changeProposalImages.tenantId} = ${ACME}`);
    const store = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const object = { present: async () => ({ ok: true as const, value: true }), store };

    expect(await h.deps.quarantinedImages.insert(ACME, { tenantId: ACME, apiKeyId: 'key-acme', kind: 'product-cover', digest: digestOf(1), extension: 'png', sizeBytes: 10, createdAt: NOW }, object))
      .toEqual({ kind: 'cap_exceeded', cap: 'key_quarantined_bytes' });
    expect(store).not.toHaveBeenCalled();
    expect(await knownImages(ACME)).toEqual([]);
  });

  it('referenced by a pending proposal: the owner preview answers not found and reads nothing; rejection and withdrawal leave them untouched', async () => {
    const h = harness();
    await h.seedImage(ACME, 'key-acme', UNKNOWN_KIND, 1, NOW);
    await h.seedImage(ACME, 'key-acme', UNKNOWN_KIND, 2, NOW);
    const address = (index: number) => `/api/public/assets/${UNKNOWN_KIND}/${digestOf(index)}.png`;
    for (const [id, index] of [['p-rejected', 1], ['p-withdrawn', 2]] as const) {
      await database.db.insert(changeProposals).values({
        id, tenantId: ACME, operation: 'product.update', input: { id: 'mug', coverUrl: address(index) },
        effect: { coverUrl: { before: null, after: address(index) } }, targetKind: 'product', targetId: 'mug', status: 'pending',
        proposedByKeyId: 'key-acme', proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: '2026-03-31T10:00:00.000Z',
      });
    }
    const before = await unknownRows();
    const callsBefore = h.objects.calls.length;

    expect(await getChangeProposalImage(ownerOf(ACME), { id: 'p-rejected', digest: digestOf(1) }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.objects.calls.slice(callsBefore)).toEqual([]);

    expect(await rejectChangeProposal(ownerOf(ACME), { id: 'p-rejected' }, h.deps)).toMatchObject({ ok: true, value: { status: 'rejected' } });
    expect(await withdrawOwnChangeProposal(keyCtxOf(key('key-acme', ACME)), { id: 'p-withdrawn' }, h.deps)).toMatchObject({ ok: true, value: { status: 'withdrawn' } });

    expect(await unknownRows()).toEqual(before);
    expect(h.objects.objects.has(quarantineKey(ACME, 'key-acme', UNKNOWN_KIND, 1))).toBe(true);
    expect(h.objects.objects.has(quarantineKey(ACME, 'key-acme', UNKNOWN_KIND, 2))).toBe(true);
  });

  it('are never signed by the public asset route, also under a kind the live image routes know', async () => {
    const h = harness();
    await h.seedImage(ACME, 'key-acme', UNKNOWN_KIND, 1, NOW);
    await h.seedImage(ACME, 'key-acme', 'course-cover', 2, NOW);
    await h.seedPublication(ACME, 'course-cover', 2);
    for (const [kind, index] of [[UNKNOWN_KIND, 1], ['course-cover', 2]] as const) {
      expect(await getPublicImageAssetUrl(ACME, { kind, file: `${digestOf(index)}.png` }, h.deps))
        .toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
  });
});
