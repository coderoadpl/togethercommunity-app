import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ok, QUARANTINED_IMAGE_LIMITS, type QuarantinedImageAsset, type ShopManagementKey } from '#core/domain/index.js';

import { createQuarantinedImageLocks, createQuarantinedImageRepository } from './change-proposal-images.js';
import type { Db } from './client.js';
import { PATIENT_BOUNDS } from './lock-wait-test-helpers.js';
import {
  changeProposalImagePublications,
  changeProposalImages,
  changeProposalImageUploads,
  changeProposals,
  shopManagementKeyEvents,
  shopManagementKeys,
  tenants,
} from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const own = 'workspace';
const other = 'other';
const both = [other, own];
const createdAt = '2026-03-01T10:00:00.000Z';
const later = '2026-03-01T11:00:00.000Z';
const now = '2026-03-02T10:00:00.000Z';
const keyId = 'shared-key';
const attemptId = 'shared-attempt';
const objectKey = 'image-asset-candidates/shared';
const digest = '1'.padStart(64, '0');
const reference = { kind: 'product-cover', digest, extension: 'png' } as const;
const path = `/api/public/assets/product-cover/${digest}.png`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const repository = (db: Db = database.db) => createQuarantinedImageRepository(db, PATIENT_BOUNDS);
const locks = () => createQuarantinedImageLocks(database.db);

const asset = (tenantId: string): QuarantinedImageAsset => ({ tenantId, apiKeyId: keyId, ...reference, sizeBytes: 10, createdAt });

const stored = { present: async () => ok(true), store: async () => ok(undefined) };

const storeImage = async (tenantId: string, overrides: Partial<typeof changeProposalImages.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(changeProposalImages).values({ ...asset(tenantId), ...overrides });
};

const imagesOf = (tenantId: string) => database.db.select().from(changeProposalImages).where(eq(changeProposalImages.tenantId, tenantId));

const uploadsOf = (tenantId: string) => database.db.select().from(changeProposalImageUploads).where(eq(changeProposalImageUploads.tenantId, tenantId));

const publicationsOf = (tenantId: string) =>
  database.db.select().from(changeProposalImagePublications).where(eq(changeProposalImagePublications.tenantId, tenantId));

const storeUploads = async (): Promise<void> => {
  await database.db.insert(changeProposalImageUploads).values(both.map((tenantId) => ({ tenantId, apiKeyId: keyId, objectKey, createdAt })));
};

const storePublications = async (tenantIds: readonly string[] = both): Promise<void> => {
  for (const tenantId of tenantIds) await repository().recordPublications(tenantId, attemptId, [reference], createdAt);
};

const releaseOldImagesOf = (tenantId: string) => repository().release(tenantId, { kind: 'sweep', createdBefore: later, limit: 10 }, now);

const storeKey = async (tenantId: string): Promise<void> => {
  const key: ShopManagementKey = {
    id: keyId, tenantId, name: 'Catalogue agent', keyHash: 'hash-shared-key', scopes: ['shop:catalog:read', 'shop:catalog:write'], mode: 'propose',
    issuedByUserId: 'user-issuer', createdAt, expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
  };
  await createShopManagementKeyRepository(database.db).create(tenantId, key, {
    id: 'key-event', tenantId, apiKeyId: keyId, kind: 'created', actorUserId: 'user-issuer', method: null, route: null, resourceId: null, at: createdAt,
  });
};

beforeAll(async () => {
  database = await createTestDatabase(
    'together_change_proposal_images_scope',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  await database.db.insert(tenants).values(both.map((id) => ({ id, slug: id, name: id, createdAt })));
}, 60_000);

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [
    changeProposalImages, changeProposalImageUploads, changeProposalImagePublications, changeProposals, shopManagementKeyEvents, shopManagementKeys,
  ]) await database.db.delete(table);
  await database.db.update(tenants).set({ logoUrl: null });
});

describe('quarantined images of two workspaces that share a key id and an image', () => {
  it('stores an image that only another workspace holds already', async () => {
    await storeImage(other);

    expect(await repository().insert(own, asset(own), stored)).toEqual({ kind: 'stored', asset: asset(own) });
  });

  it('revives only the released image of the calling workspace', async () => {
    await storeImage(other, { releasedAt: createdAt });
    await storeImage(own, { releasedAt: createdAt });
    const before = await imagesOf(other);

    expect(await repository().insert(own, asset(own), stored)).toMatchObject({ kind: 'stored' });
    expect(await imagesOf(own)).toMatchObject([{ releasedAt: null, pendingSince: null }]);
    expect(await imagesOf(other)).toEqual(before);
  });

  it('finishes only the pending image of the calling workspace', async () => {
    await storeImage(other, { pendingSince: createdAt });

    expect(await repository().insert(own, asset(own), stored)).toMatchObject({ kind: 'stored' });
    expect(await imagesOf(other)).toMatchObject([{ pendingSince: createdAt }]);
  });

  it('counts only the images of the calling workspace against the cap of the key', async () => {
    await database.db.insert(changeProposalImages).values(Array.from({ length: QUARANTINED_IMAGE_LIMITS.assetsPerKey }, (_unused, index) => ({
      ...asset(other), digest: String(index + 100).padStart(64, '0'),
    })));

    expect(await repository().insert(own, asset(own), stored)).toMatchObject({ kind: 'stored' });
    expect(await repository().insert(other, asset(other), stored)).toEqual({ kind: 'cap_exceeded', cap: 'key_quarantined_images' });
  });

  it('finds no released image to finish when only another workspace holds one', async () => {
    await storeImage(other, { releasedAt: createdAt });

    expect(await repository().finishRelease(own, asset(own), async () => 'deleted', now)).toBe('gone');
  });

  it('claims only the released image of the calling workspace', async () => {
    await storeImage(other, { releasedAt: createdAt });
    await storeImage(own, { releasedAt: createdAt });
    const before = await imagesOf(other);
    const seen: unknown[] = [];

    expect(await repository().finishRelease(own, asset(own), async () => {
      seen.push(await imagesOf(other));
      return 'deleted';
    }, now)).toBe('removed');
    expect(seen).toEqual([before]);
  });

  it('removes only the claimed image of the calling workspace', async () => {
    await storeImage(other, { releasedAt: createdAt, deleteUnresolvedAt: now });
    await storeImage(own, { releasedAt: createdAt });
    const before = await imagesOf(other);

    expect(await repository().finishRelease(own, asset(own), async () => 'deleted', now)).toBe('removed');
    expect(await imagesOf(own)).toEqual([]);
    expect(await imagesOf(other)).toEqual(before);
  });

  it('marks a release attempt only on the image of the calling workspace', async () => {
    await storeImage(other, { releasedAt: createdAt });
    await storeImage(own, { releasedAt: createdAt });

    await repository().markReleaseAttempted(own, [asset(own)], now);

    expect(await imagesOf(own)).toMatchObject([{ sweepAttemptedAt: now }]);
    expect(await imagesOf(other)).toMatchObject([{ sweepAttemptedAt: null }]);
  });

  it('releases an old image that only a proposal of another workspace attaches', async () => {
    await storeImage(own);
    await database.db.insert(changeProposals).values({
      id: 'foreign-proposal', tenantId: other, operation: 'product.update', input: { id: 'mug', coverUrl: path }, effect: {}, targetKind: 'product', targetId: 'mug',
      status: 'pending', proposedByKeyId: keyId, proposedByKeyName: 'Agent', proposedByIssuerUserId: 'user-issuer', createdAt, expiresAt: '2026-03-31T10:00:00.000Z',
    });

    expect(await releaseOldImagesOf(own)).toEqual({ kind: 'written', value: [asset(own)] });
  });

  it('releases a fresh image whose key is active in another workspace only', async () => {
    await storeKey(other);
    await storeImage(own);

    expect(await repository().release(own, { kind: 'sweep', createdBefore: createdAt, limit: 10 }, now)).toEqual({ kind: 'written', value: [asset(own)] });
  });

  it.each([
    ['by the sweep', { kind: 'sweep', createdBefore: later, limit: 10 }],
    ['by key', { kind: 'key', apiKeyId: keyId }],
  ] as const)('selects %s only the images of the calling workspace', async (_selected, selection) => {
    await storeImage(other, { releasedAt: createdAt });
    await storeImage(own, { releasedAt: createdAt });

    expect(await repository().release(own, selection, now)).toEqual({ kind: 'written', value: [asset(own)] });
  });

  it('releases only the image of the calling workspace', async () => {
    await storeImage(other);
    await storeImage(own);

    expect(await releaseOldImagesOf(own)).toEqual({ kind: 'written', value: [asset(own)] });
    expect(await imagesOf(own)).toMatchObject([{ releasedAt: now }]);
    expect(await imagesOf(other)).toMatchObject([{ releasedAt: null }]);
  });

  it('sees no live use in the branding of another workspace', async () => {
    await database.db.update(tenants).set({ logoUrl: path }).where(eq(tenants.id, other));

    expect(await locks().inLiveUse(own, path)).toBe(false);
    expect(await locks().inLiveUse(other, path)).toBe(true);
  });
});

describe('candidate uploads of two workspaces that share a key id and an object key', () => {
  it('counts only the uploads of the calling workspace against the cap of the key', async () => {
    await database.db.insert(changeProposalImageUploads).values(Array.from({ length: QUARANTINED_IMAGE_LIMITS.uploadsPerKey }, (_unused, index) => ({
      tenantId: other, apiKeyId: keyId, objectKey: `${objectKey}-${String(index)}`, createdAt: later,
    })));
    const upload = { apiKeyId: keyId, objectKey, createdAt: later };

    expect(await repository().recordUpload(own, upload, createdAt)).toEqual({ kind: 'recorded' });
    expect(await repository().recordUpload(other, upload, createdAt)).toEqual({ kind: 'cap_exceeded', cap: 'key_image_uploads' });
  });

  it('records an upload while another workspace records one for the same key id', async () => {
    const upload = { apiKeyId: keyId, objectKey, createdAt };

    expect(await database.db.transaction(async (holder) => {
      await repository(holder).recordUpload(other, upload, createdAt);
      return database.db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '2s'`);
        return repository(tx).recordUpload(own, upload, createdAt);
      });
    })).toEqual({ kind: 'recorded' });
  });

  it('completes only the upload of the calling workspace', async () => {
    await storeUploads();

    expect(await repository().markUploadCompleted(own, objectKey, { digest, extension: 'png' })).toEqual({ digest, extension: 'png' });
    expect(await uploadsOf(own)).toMatchObject([{ completedDigest: digest }]);
    expect(await uploadsOf(other)).toMatchObject([{ completedDigest: null }]);
  });

  it('answers no earlier completion of another workspace', async () => {
    await repository().recordUpload(other, { apiKeyId: keyId, objectKey, createdAt }, createdAt);
    await repository().markUploadCompleted(other, objectKey, { digest, extension: 'png' });

    expect(await repository().markUploadCompleted(own, objectKey, { digest, extension: 'png' })).toBeNull();
  });

  it('lists only the due uploads of the calling workspace', async () => {
    await storeUploads();

    expect(await repository().listUploadsBefore(own, now, now, 10)).toHaveLength(1);
  });

  it('marks and deletes only the uploads of the calling workspace', async () => {
    await storeUploads();
    const before = await uploadsOf(other);

    await repository().markUploadsAttempted(own, [objectKey], later);
    expect(await uploadsOf(own)).toMatchObject([{ sweepAttemptedAt: later }]);
    expect(await uploadsOf(other)).toEqual(before);

    await repository().markUploadDeleted(own, objectKey, now);
    expect(await uploadsOf(own)).toMatchObject([{ firstDeletedAt: now }]);
    expect(await uploadsOf(other)).toEqual(before);

    await repository().deleteUpload(own, objectKey);
    expect(await uploadsOf(own)).toEqual([]);
    expect(await uploadsOf(other)).toEqual(before);
  });
});

describe('image publications of two workspaces that share an attempt id and an image', () => {
  it('claims and locks no publication of another workspace', async () => {
    await storePublications([other]);

    expect(await locks().claimPublications(own, attemptId, [reference])).toBe(false);
    expect(await locks().claimPublications(other, attemptId, [reference])).toBe(true);
    expect(await locks().lockPublication(own, attemptId, reference)).toBeNull();
    expect(await locks().lockPublication(other, attemptId, reference)).toEqual({ deleteUnresolvedAt: null });
  });

  it('restarts and marks only the publication of the calling workspace', async () => {
    await storePublications();
    const before = await publicationsOf(other);

    await locks().restartPublication(own, attemptId, reference, later);
    expect(await publicationsOf(own)).toMatchObject([{ startedAt: later }]);
    expect(await publicationsOf(other)).toEqual(before);

    await repository().markPublicationAttempted(own, attemptId, reference, now);
    expect(await publicationsOf(own)).toMatchObject([{ sweepAttemptedAt: now }]);
    expect(await publicationsOf(other)).toEqual(before);

    await locks().markDeleteUnresolved(own, attemptId, reference, now);
    expect(await publicationsOf(own)).toMatchObject([{ deleteUnresolvedAt: now }]);
    expect(await publicationsOf(other)).toEqual(before);
  });

  it.each([
    ['deletes', () => locks().deletePublication(own, attemptId, reference)],
    ['settles', () => locks().settlePublications(own, attemptId)],
  ] as const)('%s only the publication of the calling workspace', async (_ending, end) => {
    await storePublications();
    const before = await publicationsOf(other);

    await end();

    expect(await publicationsOf(own)).toEqual([]);
    expect(await publicationsOf(other)).toEqual(before);
  });
});
