import { describe, expect, it } from 'vitest';

import { ok, tenantSettingsSchema, updateProductInputSchema } from '#core/domain/index.js';
import { diffManifestProduct, productMetadata, productVatConvergenceError, shopManifestProductSchema } from '#core/domain/shop-manifest.js';

import type {
  Course,
  CourseLesson,
  CourseModule,
  Identity,
  Product,
  ProductDownloadAsset,
  ProductPrice,
  Space,
  StaffRole,
} from '#core/domain/index.js';

import type { EntityVersionRecord, ProductMetadataRepository, ProductRepository } from '../ports.js';
import { PRODUCT_ACCESS_KEY_REFUSAL } from './product-access-items.js';
import { createProduct, listProducts, publishProduct, unpublishProduct, updateProduct, type ProductPublicationDeps } from './products.js';

const identity = (tenantId: string | null, staffRole: StaffRole | null): Identity => ({
  userId: 'u1',
  email: 'demo@example.com',
  name: 'Demo',
  emailVerified: true,
  tenantAccess: tenantId === null ? 'none' : staffRole === null ? 'member' : 'staff',
  tenantId,
  tenantSlug: tenantId ? 'acme' : null,
  tenantName: tenantId ? 'Acme Inc' : null,
  staffRole,
  memberId: null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
});

const fakeRepo = (initial: Product[] = []) => {
  const store = [...initial];
  const versions = new Map<string, number>();
  const entityVersions: EntityVersionRecord[] = [];
  const repo: ProductRepository & ProductMetadataRepository = {
    listByTenant: async (tenantId) => store.filter((p) => p.tenantId === tenantId),
    listPublishedByTenant: async (tenantId) =>
      store.filter((p) => p.tenantId === tenantId && p.published),
    findById: async (tenantId, id) =>
      store.find((p) => p.tenantId === tenantId && p.id === id) ?? null,
    create: async (tenantId, product) => {
      if (store.some((candidate) => candidate.tenantId === tenantId && candidate.slug === product.slug)) {
        return 'slug_taken';
      }
      store.push(product);
      return 'created';
    },
    update: async (tenantId, id, decide) => {
      const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === id);
      const current = store[index];
      if (current === undefined) return null;
      const decided = decide(current);
      if (!decided.ok) return decided;
      const saved = { ...current, ...decided.value.product };
      store[index] = saved;
      entityVersions.push(decided.value.version);
      return ok(saved);
    },
    updateAccessItems: async (tenantId, id, accessItems) => {
      const product = store.find((p) => p.tenantId === tenantId && p.id === id);
      if (!product) return null;
      const decided = typeof accessItems === 'function' ? accessItems(product) : accessItems;
      if (decided !== null) product.accessItems = decided;
      return ok(product);
    },
    setPublished: async (tenantId, id, published) => {
      const product = store.find((p) => p.tenantId === tenantId && p.id === id);
      if (product) product.published = published;
    },
    bumpContentVersion: async (tenantId) => {
      versions.set(tenantId, (versions.get(tenantId) ?? 1) + 1);
    },
  };
  return { repo, store, versions, entityVersions };
};

interface AccessCatalogRows {
  courses?: Course[];
  modules?: CourseModule[];
  lessons?: CourseLesson[];
}

const accessCatalog = ({ courses = [], modules = [], lessons = [] }: AccessCatalogRows = {}) => ({
  courses: { findByIds: async (tenantId: string, ids: string[]) => courses.filter((row) => row.tenantId === tenantId && ids.includes(row.id)) },
  modules: {
    findByIds: async (tenantId: string, ids: string[]) => modules.filter((row) => row.tenantId === tenantId && ids.includes(row.id)),
    list: async (tenantId: string) => modules.filter((row) => row.tenantId === tenantId),
  },
  lessons: { existingIds: async (tenantId: string, ids: string[]) => lessons.filter((row) => row.tenantId === tenantId && ids.includes(row.id)).map((row) => row.id) },
});

const deps = <T extends ProductRepository>(repo: T, ids: string[] = ['product-1'], catalog: AccessCatalogRows = {}) => ({
  ...accessCatalog(catalog),
  products: repo,
  ids: {
    nextId: () => {
      const next = ids.shift();
      if (!next) throw new Error('No fake ID available');
      return next;
    },
  },
  clock: { nowIso: () => '2026-07-12T00:00:00.000Z' },
});

const draft = (id: string, tenantId: string, published = false): Product => ({
  id,
  tenantId,
  type: 'course',
  slug: `product-${id}`,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 1000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published,
  accessItems: [],
  legacyId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
});

const price = (productId: string): ProductPrice => ({
  id: `price-${productId}`,
  tenantId: 't-acme',
  productId,
  kind: 'one_time',
  interval: null,
  amountCents: 1000,
  currency: 'PLN',
  active: true,
  createdAt: '2026-07-01T00:00:00.000Z',
});

const download = (productId: string): ProductDownloadAsset => ({
  id: `download-${productId}`,
  lineageId: `download-${productId}`,
  versionNumber: 1,
  versionNote: null,
  supersededAt: null,
  replacesAssetId: null,
  tenantId: 't-acme',
  productId,
  fileName: 'workbook.pdf',
  contentType: 'application/pdf',
  sizeBytes: 1024,
  storageKey: `product-downloads/${productId}/workbook.pdf`,
  status: 'ready',
  createdAt: '2026-07-01T00:00:00.000Z',
});

const gatedSpace = (productId: string): Space => ({
  id: `space-${productId}`,
  tenantId: 't-acme',
  slug: `space-${productId}`,
  name: `Space ${productId}`,
  description: null,
  visibility: 'product',
  productIds: [productId],
  publicReadOnly: false,
  position: 0,
  archivedAt: null,
  createdAt: '2026-07-01T00:00:00.000Z',
});

const publicationDeps = (
  { repo, store }: Pick<ReturnType<typeof fakeRepo>, 'repo' | 'store'>,
  prices: ProductPrice[] = [price('p1')],
  downloads: ProductDownloadAsset[] = [],
  spaces: Space[] = [],
): ProductPublicationDeps => ({
  products: {
    bumpContentVersion: repo.bumpContentVersion,
    publish: async (tenantId, id, decide) => {
      const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === id);
      const current = store[index];
      if (current === undefined) return null;
      const decided = decide({
        product: current,
        activePrices: prices.filter((candidate) => candidate.tenantId === tenantId && candidate.productId === id && candidate.active && candidate.imported !== true),
        readyDownloads: downloads.filter((candidate) => candidate.tenantId === tenantId && candidate.productId === id && candidate.status === 'ready'),
        spaces: spaces.filter((candidate) => candidate.tenantId === tenantId && candidate.archivedAt === null),
      });
      if (!decided.ok) return decided;
      if (decided.value === 'keep') return ok({ product: current, changed: false });
      const saved = { ...current, published: true };
      store[index] = saved;
      return ok({ product: saved, changed: true });
    },
  },
});

describe('products use-cases', () => {
  it('creates physical products with VAT and rejects course access', async () => {
    const { repo } = fakeRepo();
    const ctx = { identity: identity('t-acme', 'owner') };
    expect(await createProduct(ctx, { title: 'Printed material', type: 'physical', priceCents: 10500, vatRate: 5 }, deps(repo))).toMatchObject({ ok: true, value: { type: 'physical', vatRate: 5, accessItems: [] } });
    expect(await createProduct(ctx, { title: 'Invalid material', type: 'physical', priceCents: 10500, accessItems: [{ level: 'course', courseId: 'c1' }] }, deps(repo))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await createProduct(ctx, { title: 'Exempt material', priceCents: 10500, vatRate: 'exempt' }, deps(repo))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('ships only physical products and keeps collection in person as the default', async () => {
    const { repo } = fakeRepo();
    const ctx = { identity: identity('t-acme', 'owner') };
    expect(await createProduct(ctx, { title: 'Printed accessory', type: 'physical', priceCents: 4900, deliveryMethod: 'shipping' }, deps(repo))).toMatchObject({ ok: true, value: { deliveryMethod: 'shipping' } });
    expect(await createProduct(ctx, { title: 'Printed handout', type: 'physical', priceCents: 4900 }, deps(repo, ['product-2']))).toMatchObject({ ok: true, value: { deliveryMethod: 'pickup' } });
    expect(await createProduct(ctx, { title: 'Course', type: 'course', priceCents: 4900, deliveryMethod: 'shipping' }, deps(repo, ['product-3']))).toMatchObject({ ok: false, error: { code: 'validation', message: 'Only physical products can be shipped' } });
  });

  it('sells through any channel by default, keeps the channel across unrelated edits and refuses limiting a membership to sales links', async () => {
    const { repo } = fakeRepo([draft('p1', 't-acme'), { ...draft('club', 't-acme'), type: 'membership' }]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const membershipRefusal = { ok: false, error: { code: 'validation', message: 'Sales links cannot sell memberships, so a membership cannot be limited to sales links' } };
    expect(await createProduct(ctx, { title: 'Workshop', priceCents: 4900 }, deps(repo, ['product-2']))).toMatchObject({ ok: true, value: { salesChannel: 'any' } });
    expect(await createProduct(ctx, { title: 'Private workshop', priceCents: 4900, salesChannel: 'sales_links_only' }, deps(repo, ['product-3']))).toMatchObject({ ok: true, value: { salesChannel: 'sales_links_only', visibility: 'listed' } });
    expect(await createProduct(ctx, { title: 'Club', type: 'membership', priceCents: 4900, salesChannel: 'sales_links_only' }, deps(repo, ['product-4']))).toEqual(membershipRefusal);
    expect(await updateProduct(ctx, { id: 'p1', salesChannel: 'sales_links_only' }, deps(repo, ['version-1']))).toMatchObject({ ok: true, value: { salesChannel: 'sales_links_only' } });
    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed workshop' }, deps(repo, ['version-2']))).toMatchObject({ ok: true, value: { salesChannel: 'sales_links_only', title: 'Renamed workshop' } });
    expect(await updateProduct(ctx, { id: 'p1', salesChannel: 'any' }, deps(repo, ['version-3']))).toMatchObject({ ok: true, value: { salesChannel: 'any' } });
    expect(await updateProduct(ctx, { id: 'club', salesChannel: 'sales_links_only' }, deps(repo, ['version-4']))).toEqual(membershipRefusal);
    expect(updateProductInputSchema.safeParse({ id: 'p1', salesChannel: 'catalogue' }).success).toBe(false);
  });

  it('keeps a sales channel committed after its read when an update leaves the channel out', async () => {
    const stale = draft('p1', 't-acme');
    const { repo, store } = fakeRepo([{ ...stale, salesChannel: 'sales_links_only' }]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const staleRead = { ...repo, findById: async () => stale };

    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed workshop' }, deps(staleRead, ['version-1']))).toMatchObject({ ok: true });
    expect(store[0]).toMatchObject({ title: 'Renamed workshop', salesChannel: 'sales_links_only' });
  });

  it('stores a personalisation setting, keeps it across unrelated edits, clears it with null and refuses it on a membership', async () => {
    const { repo, entityVersions } = fakeRepo([draft('p1', 't-acme'), { ...draft('club', 't-acme'), type: 'membership' }]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const setting = { label: 'Add an engraving', inputLabel: 'Engraving text', condition: 'I understand a personalised item is made to my order.' };
    const stored = { ...setting, description: '', maxLength: 200 };
    const membershipRefusal = { ok: false, error: { code: 'validation', message: 'A membership cannot offer a personalisation' } };
    expect(await createProduct(ctx, { title: 'Workshop', priceCents: 4900 }, deps(repo, ['product-2']))).toMatchObject({ ok: true, value: { personalization: null } });
    expect(await createProduct(ctx, { title: 'Printed book', type: 'physical', priceCents: 4900, personalization: setting }, deps(repo, ['product-3']))).toMatchObject({ ok: true, value: { personalization: stored } });
    expect(await createProduct(ctx, { title: 'Club', type: 'membership', priceCents: 4900, personalization: setting }, deps(repo, ['product-4']))).toEqual(membershipRefusal);
    expect(await updateProduct(ctx, { id: 'p1', personalization: setting }, deps(repo, ['version-1']))).toMatchObject({ ok: true, value: { personalization: stored } });
    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed workshop' }, deps(repo, ['version-2']))).toMatchObject({ ok: true, value: { personalization: stored, title: 'Renamed workshop' } });
    for (const version of entityVersions) expect(version.payload).not.toHaveProperty('personalization');
    expect(await updateProduct(ctx, { id: 'p1', personalization: null }, deps(repo, ['version-3']))).toMatchObject({ ok: true, value: { personalization: null } });
    expect(await updateProduct(ctx, { id: 'club', personalization: setting }, deps(repo, ['version-4']))).toEqual(membershipRefusal);
    expect(await updateProduct(ctx, { id: 'club', title: 'Club renamed' }, deps(repo, ['version-5']))).toMatchObject({ ok: true });
    expect(await updateProduct(ctx, { id: 'p1', personalization: { ...setting, maxLength: 501 } }, deps(repo, ['version-6']))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('stores an ordered gallery, keeps it across unrelated edits, snapshots it and clears it with an empty list', async () => {
    const { repo, entityVersions } = fakeRepo([draft('p1', 't-acme')]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const back = { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000002.webp', alt: 'Back view' };
    const front = { url: 'https://cdn.example.test/front.jpg', alt: '' };
    const gallery = [back, front];
    expect(await createProduct(ctx, { title: 'Workshop', priceCents: 4900 }, deps(repo, ['product-2']))).toMatchObject({ ok: true, value: { images: [] } });
    expect(await createProduct(ctx, { title: 'Printed book', priceCents: 4900, images: [{ url: front.url }] }, deps(repo, ['product-3'])))
      .toMatchObject({ ok: true, value: { images: [front] } });
    expect(await updateProduct(ctx, { id: 'p1', images: gallery }, deps(repo, ['version-1']))).toMatchObject({ ok: true, value: { images: gallery } });
    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed workshop' }, deps(repo, ['version-2']))).toMatchObject({ ok: true, value: { images: gallery } });
    expect(entityVersions.at(-1)?.payload).toMatchObject({ images: gallery });
    expect(await updateProduct(ctx, { id: 'p1', images: [back, back] }, deps(repo, ['version-3']))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await updateProduct(ctx, { id: 'p1', images: [] }, deps(repo, ['version-4']))).toMatchObject({ ok: true, value: { images: [] } });
  });

  it('switches a physical product to shipping and refuses shipping for other product types', async () => {
    const { repo } = fakeRepo([{ ...draft('p1', 't-acme'), type: 'physical' }, draft('p2', 't-acme')]);
    const ctx = { identity: identity('t-acme', 'owner') };
    expect(await updateProduct(ctx, { id: 'p1', deliveryMethod: 'shipping' }, deps(repo, ['version-1']))).toMatchObject({ ok: true, value: { deliveryMethod: 'shipping' } });
    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed accessory' }, deps(repo, ['version-2']))).toMatchObject({ ok: true, value: { deliveryMethod: 'shipping', title: 'Renamed accessory' } });
    expect(await updateProduct(ctx, { id: 'p2', deliveryMethod: 'shipping' }, deps(repo, ['version-3']))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('stores product safety information and variant fields, keeps them across unrelated edits and clears them with null', async () => {
    const { repo } = fakeRepo([{ ...draft('p1', 't-acme'), type: 'physical' }]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const compliance = {
      manufacturerName: 'Example Workshop',
      manufacturerAddress: 'Example Street 1, Warsaw',
      manufacturerEmail: 'safety@example.com',
      modelIdentifier: 'STAND-1',
    };
    expect(await createProduct(ctx, { title: 'Stand', type: 'physical', priceCents: 4900, compliance, variantGroup: 'stand', variantLabel: 'Black', variantPosition: 3 }, deps(repo)))
      .toMatchObject({ ok: true, value: { compliance: { ...compliance, safetyWarnings: '' }, variantGroup: 'stand', variantLabel: 'Black', variantPosition: 3 } });
    expect(await updateProduct(ctx, { id: 'p1', compliance, variantGroup: 'stand', variantLabel: 'White', variantPosition: 3 }, deps(repo, ['version-1'])))
      .toMatchObject({ ok: true, value: { compliance: { ...compliance, safetyWarnings: '' }, variantGroup: 'stand', variantLabel: 'White', variantPosition: 3 } });
    expect(await updateProduct(ctx, { id: 'p1', title: 'Renamed stand' }, deps(repo, ['version-2'])))
      .toMatchObject({ ok: true, value: { compliance: { manufacturerName: 'Example Workshop' }, variantGroup: 'stand', variantPosition: 3 } });
    expect(await updateProduct(ctx, { id: 'p1', compliance: null, variantGroup: null, variantLabel: null, variantPosition: null }, deps(repo, ['version-3'])))
      .toMatchObject({ ok: true, value: { compliance: null, variantGroup: null, variantLabel: null, variantPosition: null } });
  });

  it('stores the responsible person of a manufacturer outside the EU and names the missing field', async () => {
    const { repo } = fakeRepo([{ ...draft('p1', 't-acme'), type: 'physical' }]);
    const ctx = { identity: identity('t-acme', 'owner') };
    const compliance = {
      manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road, Example City', manufacturerEmail: 'safety@example.com',
      manufacturerOutsideEu: true, modelIdentifier: 'LAMP-2',
    };
    const responsiblePerson = { responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Example Street 1, Warsaw', responsiblePersonEmail: 'eu-rep@example.com' };
    const missing = await createProduct(ctx, { title: 'Lamp', type: 'physical', priceCents: 4900, compliance }, deps(repo));
    expect(missing).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid product' } });
    expect(missing.ok ? null : missing.error.details).toMatchObject({
      fieldErrors: { compliance: expect.arrayContaining(['Responsible person name is required when the manufacturer is outside the EU']) },
    });
    expect(await createProduct(ctx, { title: 'Lamp', type: 'physical', priceCents: 4900, compliance: { ...compliance, ...responsiblePerson } }, deps(repo)))
      .toMatchObject({ ok: true, value: { compliance: { ...compliance, ...responsiblePerson } } });
    expect(await updateProduct(ctx, { id: 'p1', compliance: { ...compliance, ...responsiblePerson } }, deps(repo, ['version-1'])))
      .toMatchObject({ ok: true, value: { compliance: { ...compliance, ...responsiblePerson } } });
    expect(await updateProduct(ctx, { id: 'p1', compliance: { ...compliance, responsiblePersonName: 'Example EU Representative' } }, deps(repo, ['version-2'])))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects invalid product safety information and variant groups', async () => {
    const { repo } = fakeRepo();
    const ctx = { identity: identity('t-acme', 'owner') };
    expect(await createProduct(ctx, { title: 'Stand', type: 'physical', priceCents: 4900, compliance: { manufacturerName: 'Example Workshop', manufacturerAddress: 'Street 1', manufacturerEmail: 'not-an-email', modelIdentifier: 'S-1' } }, deps(repo)))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await createProduct(ctx, { title: 'Stand', type: 'physical', priceCents: 4900, variantGroup: 'Not A Slug' }, deps(repo)))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await createProduct(ctx, { title: 'Stand', type: 'physical', priceCents: 4900, variantPosition: 10_000 }, deps(repo)))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('keeps implicit VAT linked to Settings through creation and unrelated edits', async () => {
    const { repo, store } = fakeRepo();
    const ctx = { identity: identity('t-acme', 'owner') };
    const settings = tenantSettingsSchema.parse({
      name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null,
      invoiceVatMode: 'exempt', invoiceExemptionBasisKind: 'art_113_1',
      invoiceExemptionBasis: 'art. 113 ust. 1',
    });
    const productDeps = {
      ...deps(repo, ['product-1', 'version-1']),
      tenants: { findSettings: async () => settings },
    };
    expect(await createProduct(ctx, { title: 'Material', priceCents: 10500 }, productDeps)).toMatchObject({
      ok: true, value: { vatRate: null, vatExemptionBasis: null },
    });
    settings.invoiceVatMode = 'rate';
    settings.invoiceVatRatePercent = 23;
    expect(await updateProduct(ctx, { id: 'product-1', title: 'Updated material' }, productDeps)).toMatchObject({
      ok: true, value: { vatRate: null, vatExemptionBasis: null },
    });
    expect(store[0]).toMatchObject({ vatRate: null, vatExemptionBasis: null });
    expect(await listProducts(ctx, productDeps)).toMatchObject({ ok: true, value: [{ vatRate: null }] });
  });

  it('publishes a physical product with an active price and no access delivery', async () => {
    const { repo, store } = fakeRepo([{ ...draft('p1', 't-acme'), type: 'physical', vatRate: 5 }]);
    expect(await publishProduct({ identity: identity('t-acme', 'owner') }, { id: 'p1' }, publicationDeps({ repo, store }))).toMatchObject({ ok: true, value: { published: true } });
  });

  it('lists only the tenant in ctx for staff', async () => {
    const { repo } = fakeRepo([draft('1', 't-acme'), draft('2', 't-globex')]);
    const result = await listProducts({ identity: identity('t-acme', 'owner') }, deps(repo));
    expect(result.ok && result.value.map((p) => p.id)).toEqual(['1']);
  });

  it('refuses to operate without a tenant', async () => {
    const { repo } = fakeRepo();
    const listed = await listProducts({ identity: identity(null, null) }, deps(repo));
    expect(listed).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('forbids non-staff members from listing or creating', async () => {
    const { repo } = fakeRepo([draft('1', 't-acme')]);
    const listed = await listProducts({ identity: identity('t-acme', null) }, deps(repo));
    expect(listed).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const created = await createProduct(
      { identity: identity('t-acme', null) },
      { title: 'Course', priceCents: 100 },
      deps(repo),
    );
    expect(created).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('enforces the declared product capability independently for reads and writes', async () => {
    const { repo } = fakeRepo([draft('1', 't-acme')]);
    const ctx = {
      identity: identity('t-acme', 'owner'),
      capabilities: ['product:read'] as const,
    };
    expect(await listProducts(ctx, deps(repo))).toMatchObject({ ok: true });
    expect(await createProduct(ctx, { title: 'Course', priceCents: 100 }, deps(repo))).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('validates input and stamps tenant + defaults on draft create', async () => {
    const { repo, store, versions } = fakeRepo();

    const invalid = await createProduct(
      { identity: identity('t-acme', 'admin') },
      { title: '  ', priceCents: 100 },
      deps(repo),
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'validation' } });

    const created = await createProduct(
      { identity: identity('t-acme', 'owner') },
      { title: 'Course', priceCents: 4900 },
      deps(repo),
    );
    expect(created).toMatchObject({
      ok: true,
      value: {
        tenantId: 't-acme',
        type: 'course',
        slug: 'course',
        title: 'Course',
        description: '',
        coverUrl: null,
        priceCents: 4900,
        currency: 'PLN',
        published: false,
      },
    });
    expect(store).toHaveLength(1);
    expect(versions.has('t-acme')).toBe(false);
  });

  it('creates every product type and rejects a tenant-local duplicate slug', async () => {
    const { repo, store } = fakeRepo();
    const createDeps = deps(repo, ['course-id', 'download-id', 'membership-id', 'duplicate-id']);

    for (const [type, slug] of [
      ['course', 'video-course'],
      ['digital_download', 'workbook'],
      ['membership', 'creator-club'],
    ] as const) {
      expect(await createProduct(
        { identity: identity('t-acme', 'owner') },
        { type, slug, visibility: 'unlisted', title: slug, description: '<p>Rich description</p>', coverUrl: 'https://cdn.test/cover.jpg', priceCents: 0 },
        createDeps,
      )).toMatchObject({ ok: true, value: { type, slug, visibility: 'unlisted' } });
    }

    expect(store.map(({ type, slug }) => ({ type, slug }))).toEqual([
      { type: 'course', slug: 'video-course' },
      { type: 'digital_download', slug: 'workbook' },
      { type: 'membership', slug: 'creator-club' },
    ]);
    expect(await createProduct(
      { identity: identity('t-acme', 'owner') },
      { type: 'course', slug: 'workbook', title: 'Duplicate', priceCents: 0 },
      createDeps,
    )).toMatchObject({ ok: false, error: { code: 'slug_reserved' } });
  });

  it('maps an atomic duplicate insert to the slug-specific error', async () => {
    const { repo } = fakeRepo();
    repo.create = async () => 'slug_taken';

    expect(await createProduct(
      { identity: identity('t-acme', 'owner') },
      { title: 'Same title', priceCents: 0 },
      deps(repo),
    )).toMatchObject({ ok: false, error: { code: 'slug_reserved' } });
  });

  it('publishes a draft product and bumps the version', async () => {
    const publishable: Product = {
      ...draft('p1', 't-acme'),
      accessItems: [{ level: 'course', courseId: 'c1' }],
    };
    const { repo, store, versions } = fakeRepo([publishable]);
    const result = await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps({ repo, store }),
    );
    expect(result).toMatchObject({ ok: true, value: { id: 'p1', published: true } });
    expect(store[0]?.published).toBe(true);
    expect(versions.get('t-acme')).toBe(2);
  });

  it('treats publishing an already-published product as a no-op success', async () => {
    const { repo, store, versions } = fakeRepo([draft('p1', 't-acme', true)]);
    const result = await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps({ repo, store }, []),
    );
    expect(result).toMatchObject({ ok: true, value: { id: 'p1', published: true } });
    expect(versions.has('t-acme')).toBe(false);
  });

  it('returns not_found when publishing an unknown product', async () => {
    const { repo, store } = fakeRepo();
    const result = await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'ghost' },
      publicationDeps({ repo, store }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('blocks publishing without a delivery mechanism or active price', async () => {
    const noDelivery = fakeRepo([draft('p1', 't-acme')]);
    expect(await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps(noDelivery),
    )).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('delivery mechanism') } });

    const withAccess: Product = {
      ...draft('p1', 't-acme'),
      accessItems: [{ level: 'course', courseId: 'c1' }],
    };
    const noPrice = fakeRepo([withAccess]);
    expect(await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps(noPrice, []),
    )).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('active price') } });
  });

  it('publishes a digital product with a ready download and no course access items', async () => {
    const product: Product = { ...draft('p1', 't-acme'), type: 'digital_download' };
    const { repo, store } = fakeRepo([product]);

    expect(await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps({ repo, store }, [price('p1')], [download('p1')]),
    )).toMatchObject({ ok: true, value: { id: 'p1', published: true } });
  });

  it('publishes a membership delivered through a product-gated space', async () => {
    const product: Product = { ...draft('p1', 't-acme'), type: 'membership' };
    const recurringPrice: ProductPrice = {
      ...price('p1'),
      kind: 'recurring',
      interval: 'month',
    };
    const { repo, store } = fakeRepo([product]);

    expect(await publishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      publicationDeps({ repo, store }, [recurringPrice], [], [gatedSpace('p1')]),
    )).toMatchObject({ ok: true, value: { id: 'p1', published: true } });
  });

  it('returns a published product to draft and bumps the version', async () => {
    const { repo, store, versions } = fakeRepo([draft('p1', 't-acme', true)]);
    const result = await unpublishProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1' },
      { products: repo },
    );
    expect(result).toMatchObject({ ok: true, value: { id: 'p1', published: false } });
    expect(store[0]?.published).toBe(false);
    expect(versions.get('t-acme')).toBe(2);
  });

  it('updates editable metadata, preserves the slug and snapshots the previous draft product', async () => {
    const { repo, store, versions, entityVersions } = fakeRepo([draft('p1', 't-acme')]);
    const result = await updateProduct(
      { identity: identity('t-acme', 'owner') },
      {
        id: 'p1',
        title: 'Updated product',
        description: 'Updated description',
        coverUrl: 'https://cdn.test/updated.jpg',
      },
      deps(repo, ['version-1']),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        title: 'Updated product',
        description: 'Updated description',
        coverUrl: 'https://cdn.test/updated.jpg',
        slug: 'product-p1',
      },
    });
    expect(store[0]?.slug).toBe('product-p1');
    expect(entityVersions).toHaveLength(1);
    expect(entityVersions[0]).toMatchObject({ id: 'version-1', entityKind: 'product', entityId: 'p1' });
    expect(versions.has('t-acme')).toBe(false);
  });

  it('invalidates public caches after updating a published product', async () => {
    const { repo, versions } = fakeRepo([draft('p1', 't-acme', true)]);

    const result = await updateProduct(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1', title: 'Updated published product', visibility: 'unlisted' },
      deps(repo, ['version-1']),
    );

    expect(result).toMatchObject({ ok: true, value: { title: 'Updated published product', visibility: 'unlisted', published: true } });
    expect(versions.get('t-acme')).toBe(2);
  });
});


const accessCourse = (id: string, tenantId = 't1', archivedAt: string | null = null): Course => ({
  id, tenantId, name: `Course ${id}`, description: '', imageUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt, legacyId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
});

const accessModule = (id: string, courseId: string, lessonIds: string[], tenantId = 't1'): CourseModule => ({
  id, tenantId, courseIds: [courseId], title: `Module ${id}`, prefix: null, name: `Module ${id}`, legacyId: null, createdAt: '2026-07-01T00:00:00.000Z',
  chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId) => ({ id: `${id}-${lessonId}`, lessonId, name: lessonId })) }],
});

const accessLesson = (id: string, tenantId = 't1'): CourseLesson => ({
  id, tenantId, name: `Lesson ${id}`, isPreview: false, contents: [], legacyId: null, createdAt: '2026-07-01T00:00:00.000Z',
});

it('rejects creating a product when persistence finds unavailable courses', async () => {
  const { repo, store } = fakeRepo();
  repo.create = async () => 'course_unavailable';
  const result = await createProduct(
    { identity: identity('t1', 'owner') },
    { type: 'course', title: 'Archived access', description: '', coverUrl: null, priceCents: 100, currency: 'PLN', visibility: 'listed', accessItems: [{ level: 'course', courseId: 'archived' }], vatRate: null },
    deps(repo, ['product-1'], { courses: [accessCourse('archived')] }),
  );
  expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: 'Product access items may only reference existing, active courses' } });
  expect(store).toEqual([]);
});

describe('what a new product grants', () => {
  const owner = { identity: identity('t1', 'owner') };
  const catalog = {
    courses: [accessCourse('c1'), accessCourse('c2'), accessCourse('c-archived', 't1', '2026-07-02T00:00:00.000Z'), accessCourse('c-other', 't2')],
    modules: [accessModule('m1', 'c1', ['l1']), accessModule('m2', 'c2', ['l2']), accessModule('m-other', 'c-other', ['l-other'], 't2')],
    lessons: [accessLesson('l1'), accessLesson('l2'), accessLesson('l-other', 't2')],
  };
  const create = async (accessItems: NonNullable<Parameters<typeof createProduct>[1]['accessItems']>) => {
    const { repo, store } = fakeRepo();
    const result = await createProduct(owner, { title: 'Bundle', priceCents: 100, accessItems }, deps(repo, ['product-1'], catalog));
    return { result, store };
  };

  it('runs the shared access check before anything is stored', async () => {
    const refused: Array<[NonNullable<Parameters<typeof createProduct>[1]['accessItems']>, string]> = [
      [[{ level: 'lessons', courseId: 'c1', lessonIds: ['l2'] }], 'Product access lessonIds must belong to the item courseId through its modules and chapters'],
      [[{ level: 'modules', courseId: 'c1', moduleIds: ['m2'] }], 'Product access moduleIds must belong to the item courseId'],
      [[{ level: 'course', courseId: 'c1', excludedModuleIds: ['m2'] }], 'Product access excludedModuleIds must belong to the item courseId'],
      [[{ level: 'modules', courseId: 'c1', moduleIds: ['missing'] }], 'Product access items may only reference existing modules'],
      [[{ level: 'lessons', courseId: 'c1', lessonIds: ['missing'] }], 'Product access items may only reference existing lessons'],
      [[{ level: 'course', courseId: 'missing' }], 'Product access items may only reference existing, active courses'],
      [[{ level: 'course', courseId: 'c-archived' }], 'Product access items may only reference existing, active courses'],
      [[{ level: 'course', courseId: 'c-other' }], 'Product access items may only reference existing, active courses'],
      [[{ level: 'modules', courseId: 'c1', moduleIds: ['m-other'] }], 'Product access items may only reference existing modules'],
      [[{ level: 'lessons', courseId: 'c1', lessonIds: ['l-other'] }], 'Product access items may only reference existing lessons'],
    ];
    for (const [accessItems, message] of refused) {
      const { result, store } = await create(accessItems);
      expect(result, JSON.stringify(accessItems)).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message }) });
      expect(store).toEqual([]);
    }
  });

  it('answers a shop management key one refusal for every reason the access check or the write refuses a list', async () => {
    const key = {
      ...owner,
      capabilities: ['product:write' as const],
      machineActor: { kind: 'shop_management_key' as const, apiKeyId: 'key-direct', mode: 'direct' as const },
    };
    const lists: Array<NonNullable<Parameters<typeof createProduct>[1]['accessItems']>> = [
      [{ level: 'lessons', courseId: 'c1', lessonIds: ['l2'] }],
      [{ level: 'lessons', courseId: 'c1', lessonIds: ['missing'] }],
      [{ level: 'modules', courseId: 'c1', moduleIds: ['m2'] }],
      [{ level: 'modules', courseId: 'c1', moduleIds: ['missing'] }],
      [{ level: 'course', courseId: 'c1', excludedModuleIds: ['m2'] }],
      [{ level: 'course', courseId: 'missing' }],
      [{ level: 'course', courseId: 'c-archived' }],
    ];
    const messages = new Set<string>();
    for (const accessItems of lists) {
      const { repo, store } = fakeRepo();
      const result = await createProduct(key, { title: 'Bundle', priceCents: 100, accessItems }, deps(repo, ['product-1'], catalog));
      if (result.ok) throw new Error(`Accepted ${JSON.stringify(accessItems)}`);
      expect(result.error.code).toBe('validation');
      messages.add(result.error.message);
      expect(store).toEqual([]);
    }
    const { repo } = fakeRepo();
    repo.create = async () => 'course_unavailable';
    const raced = await createProduct(key, { title: 'Bundle', priceCents: 100, accessItems: [{ level: 'course', courseId: 'c1' }] }, deps(repo, ['product-1'], catalog));
    if (raced.ok) throw new Error('Accepted a list the write refused');
    messages.add(raced.error.message);
    expect([...messages]).toEqual([PRODUCT_ACCESS_KEY_REFUSAL]);
  });

  it('stores access items whose lessons and modules belong to their course', async () => {
    const accessItems = [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }, { level: 'modules' as const, courseId: 'c2', moduleIds: ['m2'] }];
    const { result, store } = await create(accessItems);
    expect(result).toMatchObject({ ok: true, value: { accessItems } });
    expect(store).toHaveLength(1);
  });
});

describe('shop manifest product VAT convergence with the persisted product', () => {
  const ctx = { identity: identity('t-acme', 'owner') };
  const settings = tenantSettingsSchema.parse({
    name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null,
    invoiceVatMode: 'exempt', invoiceExemptionBasisKind: 'art_113_1', invoiceExemptionBasis: 'art. 113 ust. 1',
  });
  const manifestProduct = (vat: Record<string, unknown>) => shopManifestProductSchema.parse({
    slug: 'printed-guide', title: 'Printed guide', price: { amountCents: 4900, currency: 'PLN' }, published: false, ...vat,
  });
  const stored = (vat: Pick<Product, 'vatRate' | 'vatExemptionBasis'>): Product => ({
    ...draft('product-1', 't-acme'), type: 'physical', slug: 'printed-guide', title: 'Printed guide', parcelTemplate: 'medium', ...vat,
  });
  const pendingFields = (desired: ReturnType<typeof manifestProduct>, product: Product | undefined) =>
    diffManifestProduct(desired, product === undefined ? null : { product, prices: [], stock: null }).fields;
  const applyOnce = async (desired: ReturnType<typeof manifestProduct>, existing?: Product) => {
    const { repo, store } = fakeRepo(existing === undefined ? [] : [existing]);
    const productDeps = { ...deps(repo, ['product-1', 'version-1']), tenants: { findSettings: async () => settings } };
    const fields = pendingFields(desired, store[0]);
    const result = existing === undefined
      ? await createProduct(ctx, { ...productMetadata(desired), slug: desired.slug, type: desired.type, priceCents: 4900 }, productDeps)
      : await updateProduct(ctx, updateProductInputSchema.parse({
        id: existing.id, ...Object.fromEntries(Object.entries(productMetadata(desired)).filter(([key]) => fields.includes(key))),
      }), productDeps);
    expect(result).toMatchObject({ ok: true });
    return { persisted: store[0], pending: pendingFields(desired, store[0]) };
  };

  it.each([
    [{ vatRate: 'exempt', vatExemptionBasis: null }, undefined],
    [{ vatRate: 'exempt', vatExemptionBasis: null }, stored({ vatRate: 'exempt', vatExemptionBasis: 'art. 43 ust. 1 pkt 29' })],
    [{ vatRate: 5, vatExemptionBasis: 'art. 43 ust. 1 pkt 29' }, undefined],
    [{ vatRate: null, vatExemptionBasis: 'art. 43 ust. 1 pkt 29' }, undefined],
    [{ vatExemptionBasis: 'art. 43 ust. 1 pkt 29' }, undefined],
    [{ vatExemptionBasis: null }, stored({ vatRate: 'exempt', vatExemptionBasis: 'art. 43 ust. 1 pkt 29' })],
  ])('rejects %j in preflight because the use-cases persist a different basis', async (vat, existing) => {
    const desired = manifestProduct(vat);
    expect(productVatConvergenceError(desired)).not.toBeNull();
    expect((await applyOnce(desired, existing)).pending).toEqual(['vatExemptionBasis']);
  });

  it('shows the seller basis that an exempt product with a null basis receives', async () => {
    expect((await applyOnce(manifestProduct({ vatRate: 'exempt', vatExemptionBasis: null }))).persisted)
      .toMatchObject({ vatRate: 'exempt', vatExemptionBasis: 'art. 113 ust. 1' });
  });

  it.each([
    {},
    { vatRate: null },
    { vatRate: null, vatExemptionBasis: null },
    { vatRate: 5 },
    { vatRate: 23, vatExemptionBasis: null },
    { vatRate: 'exempt' },
    { vatRate: 'exempt', vatExemptionBasis: '  Art. 43 ust. 1 pkt 29  ' },
  ])('converges after one create or update for accepted VAT fields %j', async (vat) => {
    const desired = manifestProduct(vat);
    expect(productVatConvergenceError(desired)).toBeNull();
    for (const existing of [undefined, stored({ vatRate: 8, vatExemptionBasis: null }), stored({ vatRate: 'exempt', vatExemptionBasis: 'art. 43 ust. 1 pkt 29' })]) {
      expect((await applyOnce(desired, existing)).pending).toEqual([]);
    }
  });
});
