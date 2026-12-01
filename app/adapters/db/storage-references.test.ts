import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Db } from './client.js';
import { courseLessons, courses, entityVersions, lessonAttachments, productDownloadAssets, products, salesLinks, tenants } from './schema.js';
import { createStorageReferenceRepository } from './storage-references.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '2026-11-08T12:00:00.000Z';
const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres';

describe('storage reference inventory', () => {
  let db: Db;
  let close: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ db, close } = await createTestDatabase('together_storage_references', databaseUrl));
    for (const tenantId of ['tenant-a', 'tenant-b']) {
      await db.insert(tenants).values({
        id: tenantId, slug: tenantId, name: tenantId, createdAt: NOW, logoUrl: `${tenantId}-logo`,
        checkoutAppearance: { logoUrl: `https://${tenantId}.example.test/checkout-logo.png`, iconUrl: `https://${tenantId}.example.test/checkout-icon.png` },
      });
      await db.insert(courseLessons).values({ id: 'same-lesson', tenantId, name: 'Lesson', contents: [], createdAt: NOW });
      await db.insert(courses).values({ id: 'same-course', tenantId, name: 'Course', description: '', imageUrl: `${tenantId}-cover`, createdAt: NOW });
      await db.insert(products).values({ id: 'same-product', tenantId, slug: 'product', title: 'Product', description: '', priceCents: 100, currency: 'USD', createdAt: NOW });
      await db.insert(lessonAttachments).values({
        id: `${tenantId}-attachment`, tenantId, lessonId: 'same-lesson', storageKey: `lesson-attachments/same-lesson/${tenantId}/file.pdf`,
        fileName: 'file.pdf', contentType: 'application/pdf', sizeBytes: 10, status: 'pending', createdAt: NOW,
      });
      await db.insert(productDownloadAssets).values({
        id: `${tenantId}-download`, tenantId, productId: 'same-product', lineageId: `${tenantId}-lineage`, versionNumber: 1,
        supersededAt: NOW, storageKey: `${tenantId}/product-downloads/same-product/old/file.pdf`,
        fileName: 'file.pdf', contentType: 'application/pdf', sizeBytes: 10, status: 'ready', createdAt: NOW,
      });
      await db.insert(entityVersions).values({
        id: `${tenantId}-snapshot`, tenantId, entityKind: 'course_lesson', entityId: 'deleted-lesson', schemaVersion: 1,
        payload: { imageUrl: `${tenantId}-historical-cover` }, createdAt: NOW,
      });
    }
  });

  afterAll(async () => { await close?.(); });

  it('reads only the selected tenant, including pending uploads, superseded versions and deleted resource history', async () => {
    const repository = createStorageReferenceRepository(db);
    const inventory = await repository.readInventory('tenant-a');
    expect(inventory.lessonIds).toEqual(['same-lesson', 'deleted-lesson']);
    expect(inventory.productIds).toEqual(['same-product']);
    expect(inventory.attachments).toEqual([{ storageKey: 'lesson-attachments/same-lesson/tenant-a/file.pdf', status: 'pending' }]);
    expect(inventory.downloads).toEqual([{
      storageKey: 'tenant-a/product-downloads/same-product/old/file.pdf', status: 'ready', supersededAt: NOW,
    }]);
    expect(inventory.historyDocuments).toEqual([{ imageUrl: 'tenant-a-historical-cover' }]);
    expect(JSON.stringify(inventory.currentDocuments)).toContain('tenant-a-logo');
    expect(JSON.stringify(inventory.currentDocuments)).toContain('tenant-a-cover');
    expect(JSON.stringify(inventory.currentDocuments)).toContain('https://tenant-a.example.test/checkout-logo.png');
    expect(JSON.stringify(inventory.currentDocuments)).toContain('https://tenant-a.example.test/checkout-icon.png');
    expect(JSON.stringify(inventory)).not.toContain('tenant-b');
    expect(await repository.readInventory('tenant-a')).toEqual(inventory);
    expect(await repository.readInventory('missing')).toEqual({
      lessonIds: [], productIds: [], attachments: [], downloads: [], quarantinedImages: [], stagedDownloads: [], currentDocuments: [], historyDocuments: [],
    });
  });

  it('includes covers of non-deleted sales links only in their workspace inventory', async () => {
    const liveCover = '/api/public/assets/product-cover/00000000-0000-4000-8000-000000000005.png';
    const deletedCover = '/api/public/assets/product-cover/00000000-0000-4000-8000-000000000006.png';
    const link = { tenantId: 'tenant-a', title: 'Volume set', heading: 'Volume set', description: '', productIds: ['same-product'], active: false, listed: false, revision: 1, createdAt: NOW, updatedAt: NOW };
    await db.insert(salesLinks).values([
      { ...link, id: 'live-link', slug: 'live-link', coverUrl: liveCover },
      { ...link, id: 'deleted-link', slug: 'deleted-link', coverUrl: deletedCover, deletedAt: NOW },
    ]);

    const repository = createStorageReferenceRepository(db);
    const own = await repository.readInventory('tenant-a');
    const other = await repository.readInventory('tenant-b');
    expect(own.currentDocuments).toContainEqual({ coverUrl: liveCover });
    expect(own.currentDocuments).not.toContainEqual({ coverUrl: deletedCover });
    expect(other.currentDocuments).not.toContainEqual({ coverUrl: liveCover });
  });

  it('reads the gallery of a current product and of a product version', async () => {
    const tenantId = 'tenant-gallery';
    const current = { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000002.webp', alt: 'Front' };
    const historical = { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000003.webp', alt: '' };
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, createdAt: NOW });
    await db.insert(products).values({
      id: 'gallery-product', tenantId, slug: 'lamp', title: 'Lamp', description: '', priceCents: 100, currency: 'USD', createdAt: NOW, images: [current],
    });
    await db.insert(entityVersions).values({
      id: `${tenantId}-product-snapshot`, tenantId, entityKind: 'product', entityId: 'gallery-product', schemaVersion: 12,
      payload: { title: 'Lamp', images: [historical] }, createdAt: NOW,
    });

    const inventory = await createStorageReferenceRepository(db).readInventory(tenantId);

    expect(inventory.productIds).toEqual(['gallery-product']);
    expect(inventory.currentDocuments).toContainEqual(expect.objectContaining({ id: 'gallery-product', images: [current] }));
    expect(inventory.historyDocuments).toContainEqual({ title: 'Lamp', images: [historical] });
  });
});
