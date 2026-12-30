import { describe, expect, it } from 'vitest';

import type { Course, Product, ProductPrice, ProductType, Tenant } from '#core/domain/index.js';

import type { ConsentDefinitionRepository, ProductRepository, TenantRepository } from '../ports.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { getPublicOffer } from './public-offer.js';

const tenant: Tenant = {
  id: 't-acme',
  slug: 'acme',
  name: 'Acme',
  status: 'active',
  plan: 'hosted',
  contentVersion: 7,
};

const product = (
  id: string,
  tenantId: string,
  published: boolean,
  type: ProductType = 'course',
): Product => ({
  id,
  tenantId,
  type,
  slug: `${type.replaceAll('_', '-')}-${id}`,
  title: `Product ${id}`,
  description: `<p>Description ${id}</p>`,
  coverUrl: `https://cdn.test/${id}.jpg`,
  priceCents: 1000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published,
  accessItems: [],
  legacyId: null,
  createdAt: '2026-07-12T00:00:00.000Z',
});

const noPrices = {
  listByProduct: async () => [],
  listActiveByProducts: async () => [],
  findById: async () => null,
  create: async () => undefined,
  setActive: async () => null,
};

const noLessons = { listPreviews: async () => [] };

const course = (id: string, publiclyVisible: boolean): Course => ({
  id,
  tenantId: 't-acme',
  name: `Course ${id}`,
  description: '',
  imageUrl: null,
  moduleOrder: [],
  publiclyVisible,
  legacyId: null,
  createdAt: '2026-07-12T00:00:00.000Z',
});

const fakeCourses = (initial: Course[]) => ({
  list: async (tenantId: string) => initial.filter((candidate) => candidate.tenantId === tenantId),
});

const noCourses = fakeCourses([]);

const fakeTenants = (branding?: {
  logoUrl: string | null;
  logoDarkUrl: string | null;
  accentColor: string | null;
  accentLight?: string | null;
  faviconUrl: string | null;
  socialLinks?: Array<{ label: string; url: string }>;
}): TenantRepository => ({
  findById: async () => null,
  findBySlug: async () => null,
  findSole: async () => null,
  hasAny: async () => false,
  findSettings: async () =>
    branding === undefined
      ? null
      : {
          name: 'Acme',
          socialLinks: [],
          signInNotice: { enabled: false, text: '' },
          billingPortalUrl: null,
          bunnyStreamLibraryId: null,
          bunnyStreamCdnHostname: null,
          ogTitle: null,
          ogDescription: null,
          ogImageUrl: null,
          supportEmail: null,
          supportUrl: null,
          termsUrl: null,
          privacyUrl: null,
          defaultHomeSpaceId: null,
          accentLight: null,
          ...branding,
        },
  changeSettings: async () => null,
  createTenantWithOwnerGrant: async () => {
    throw new Error('not used');
  },
});

const fakeProducts = (initial: Product[]): ProductRepository => ({
  listByTenant: async (tenantId) => initial.filter((candidate) => candidate.tenantId === tenantId),
  listPublishedByTenant: async (tenantId) =>
    initial.filter((candidate) => candidate.tenantId === tenantId && candidate.published),
  findById: async (tenantId, id) =>
    initial.find((candidate) => candidate.tenantId === tenantId && candidate.id === id) ?? null,
  create: async () => 'created',
  updateAccessItems: async () => null,
  setPublished: async () => undefined,
  bumpContentVersion: async () => undefined,
});

describe('getPublicOffer', () => {
  it.each([0, 1100, 9900])('shows the configured default instead of base amount %s', async (priceCents) => {
    const item = { ...product('published', 't-acme', true), priceCents };
    const prices: ProductPrice[] = [
      { id: 'eur', tenantId: item.tenantId, productId: item.id, kind: 'one_time', interval: null, active: true, amountCents: 1500, currency: 'EUR', createdAt: item.createdAt },
      { id: 'pln', tenantId: item.tenantId, productId: item.id, kind: 'one_time', interval: null, active: true, amountCents: 4900, currency: 'PLN', createdAt: item.createdAt },
    ];
    expect(await getPublicOffer(tenant, {
      products: fakeProducts([item]), prices: { ...noPrices, listActiveByProducts: async () => prices },
      lessons: noLessons, courses: noCourses, tenants: fakeTenants(),
    })).toMatchObject({ ok: true, value: { products: [{ priceCents: 4900, currency: 'PLN' }] } });
  });

  it('advertises only unambiguous active one-time currencies while preserving all price rows', async () => {
    const item = product('published', 't-acme', true);
    const prices: ProductPrice[] = ['PLN', 'PLN', 'EUR'].map((currency, index) => ({
      id: `price-${String(index)}`, tenantId: item.tenantId, productId: item.id,
      kind: 'one_time', interval: null, active: true, amountCents: 500, currency, createdAt: item.createdAt,
    }));
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([item]), prices: { ...noPrices, listActiveByProducts: async () => prices },
      lessons: noLessons, courses: noCourses, tenants: fakeTenants(),
    });
    expect(result).toMatchObject({ ok: true, value: { products: [{ currencies: ['EUR'], prices: [{ currency: 'PLN' }, { currency: 'PLN' }, { currency: 'EUR' }] }] } });
  });

  it('exposes the flags and the available count of tracked products without the stored levels', async () => {
    const stock = createStockRepositoryFake();
    stock.track('t-acme', 'download', 2, 3);
    stock.track('t-acme', 'club', 0);
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([product('published', 't-acme', true), product('download', 't-acme', true, 'digital_download'), product('club', 't-acme', true, 'physical')]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
      stock: stock.repository,
    });
    if (!result.ok) throw new Error('offer failed');
    expect(Object.fromEntries(result.value.products.map((item) => [item.id, item.stock]))).toEqual({
      published: { tracked: false, soldOut: false, low: false, available: null },
      download: { tracked: true, soldOut: false, low: true, available: 2 },
      club: { tracked: true, soldOut: true, low: false, available: 0 },
    });
    expect(JSON.stringify(result.value)).not.toContain('onHand');
  });

  describe('the largest quantity a buyer can put on one line', () => {
    const quantities = async (products: Product[], setUp: (stock: ReturnType<typeof createStockRepositoryFake>) => void) => {
      const stock = createStockRepositoryFake();
      setUp(stock);
      const result = await getPublicOffer(tenant, {
        products: fakeProducts(products), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants(), stock: stock.repository,
      });
      if (!result.ok) throw new Error('offer failed');
      return Object.fromEntries(result.value.products.map((item) => [item.id, { available: item.stock.available, maxQuantity: item.maxQuantity }]));
    };

    it('is the cart rule bound for untracked products', async () => {
      expect(await quantities([product('poster', 't-acme', true, 'physical'), product('ebook', 't-acme', true, 'digital_download'), product('lessons', 't-acme', true)], () => undefined)).toEqual({
        poster: { available: null, maxQuantity: 10 },
        ebook: { available: null, maxQuantity: 1 },
        lessons: { available: null, maxQuantity: 1 },
      });
    });

    it('is the smaller of the cart rule bound and the available count for tracked products', async () => {
      expect(await quantities([product('few', 't-acme', true, 'physical'), product('many', 't-acme', true, 'physical'), product('ebook', 't-acme', true, 'digital_download')], (stock) => {
        stock.track('t-acme', 'few', 3);
        stock.track('t-acme', 'many', 40);
        stock.track('t-acme', 'ebook', 5);
      })).toEqual({
        few: { available: 3, maxQuantity: 3 },
        many: { available: 40, maxQuantity: 10 },
        ebook: { available: 5, maxQuantity: 1 },
      });
    });

    it('subtracts the pieces held by open checkouts', async () => {
      expect(await quantities([product('poster', 't-acme', true, 'physical')], (stock) => {
        stock.track('t-acme', 'poster', 6);
        const held = stock.levels.get('t-acme', 'poster');
        if (held !== null) held.reserved = 4;
      })).toEqual({ poster: { available: 2, maxQuantity: 2 } });
    });

    it('is zero for a sold-out product', async () => {
      expect(await quantities([product('poster', 't-acme', true, 'physical')], (stock) => {
        stock.track('t-acme', 'poster', 2);
        const held = stock.levels.get('t-acme', 'poster');
        if (held !== null) held.reserved = 2;
      })).toEqual({ poster: { available: 0, maxQuantity: 0 } });
    });
  });

  it('returns only public product fields for published products', async () => {
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([
        product('published', 't-acme', true, 'course'),
        product('download', 't-acme', true, 'digital_download'),
        product('club', 't-acme', true, 'membership'),
        product('draft', 't-acme', false),
        product('other', 't-other', true),
      ]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    });

    expect(result).toEqual({
      ok: true,
      value: {
        tenant: {
          slug: 'acme',
          name: 'Acme',
          signInNotice: { enabled: false, text: '' },
          branding: { logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null },
          socialLinks: [],
          legal: { termsUrl: null, privacyUrl: null },
          support: { url: null },
          defaultLanguage: 'en',
        },
        contentVersion: 7,
        previewLessons: [],
        products: [
          {
            id: 'published',
            type: 'course',
            deliveryMethod: 'pickup',
            slug: 'course-published',
            title: 'Product published',
            description: '<p>Description published</p>',
            coverUrl: 'https://cdn.test/published.jpg',
            images: [],
            priceCents: 1000,
            vatRate: null,
            vatExemptionBasis: null,
            currency: 'PLN',
            currencies: [],
            prices: [],
            stock: { tracked: false, soldOut: false, low: false, available: null },
            maxQuantity: 1,
            marketingConsents: [],
            compliance: null,
            personalization: null,
            variants: [],
          },
          {
            id: 'download',
            type: 'digital_download',
            deliveryMethod: 'pickup',
            slug: 'digital-download-download',
            title: 'Product download',
            description: '<p>Description download</p>',
            coverUrl: 'https://cdn.test/download.jpg',
            images: [],
            priceCents: 1000,
            vatRate: null,
            vatExemptionBasis: null,
            currency: 'PLN',
            currencies: [],
            prices: [],
            stock: { tracked: false, soldOut: false, low: false, available: null },
            maxQuantity: 1,
            marketingConsents: [],
            compliance: null,
            personalization: null,
            variants: [],
          },
          {
            id: 'club',
            type: 'membership',
            deliveryMethod: 'pickup',
            slug: 'membership-club',
            title: 'Product club',
            description: '<p>Description club</p>',
            coverUrl: 'https://cdn.test/club.jpg',
            images: [],
            priceCents: 1000,
            vatRate: null,
            vatExemptionBasis: null,
            currency: 'PLN',
            currencies: [],
            prices: [],
            stock: { tracked: false, soldOut: false, low: false, available: null },
            maxQuantity: 1,
            marketingConsents: [],
            compliance: null,
            personalization: null,
            variants: [],
          },
        ],
        shippingRates: [],
        inpostGeowidgetToken: null,
      },
    });
  });

  it('keeps public-offer bytes unchanged when variant positions are unset', async () => {
    const products = [
      { ...product('first', 't-acme', true, 'physical'), variantGroup: 'group', variantLabel: 'First' },
      { ...product('second', 't-acme', true, 'physical'), variantGroup: 'group', variantLabel: 'Second' },
    ];
    const explicitNulls = products.map((item) => ({ ...item, variantPosition: null }));
    const withoutPositions = await getPublicOffer(tenant, { products: fakeProducts(products), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants() });
    const withExplicitNulls = await getPublicOffer(tenant, { products: fakeProducts(explicitNulls), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants() });
    expect(JSON.stringify(withExplicitNulls)).toBe(JSON.stringify(withoutPositions));
  });

  it('orders only variants while preserving top-level product order', async () => {
    const first = { ...product('first', 't-acme', true, 'physical'), variantGroup: 'group', variantLabel: 'First', variantPosition: 1 };
    const second = { ...product('second', 't-acme', true, 'physical'), variantGroup: 'group', variantLabel: 'Second', variantPosition: 0 };
    const result = await getPublicOffer(tenant, { products: fakeProducts([first, second]), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants() });
    if (!result.ok) throw new Error('offer failed');
    expect(result.value.products.map((item) => item.id)).toEqual(['first', 'second']);
    expect(result.value.products[0]?.variants.map((variant) => variant.productId)).toEqual(['second', 'first']);
  });

  it('exposes the personalisation setting of a product as plain seller text', async () => {
    const personalization = {
      label: 'Add an engraving', description: 'Up to three <b>short</b> lines.', inputLabel: 'Engraving text', maxLength: 40,
      condition: 'I understand a personalised item is made to my order.',
    };
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([{ ...product('book', 't-acme', true, 'physical'), personalization }, product('poster', 't-acme', true, 'physical')]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    });
    if (!result.ok) throw new Error('offer failed');
    expect(result.value.products.map((item) => item.personalization)).toEqual([personalization, null]);
  });

  it('returns the ordered gallery of a product in the same URL form as the cover', async () => {
    const images = [
      { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000003.webp', alt: 'Front view' },
      { url: 'https://cdn.example.test/side.jpg', alt: '' },
    ];
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([{ ...product('book', 't-acme', true, 'physical'), images }, product('poster', 't-acme', true, 'physical')]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    });
    if (!result.ok) throw new Error('offer failed');
    expect(result.value.products.map((item) => item.images)).toEqual([images, []]);
  });

  it('leaves the stored responsible person out of a product whose manufacturer is in the EU and keeps it when outside the EU', async () => {
    const compliance = {
      manufacturerName: 'Example Workshop',
      manufacturerAddress: 'Example Street 1, Warsaw',
      manufacturerEmail: 'safety@example.com',
      manufacturerOutsideEu: false,
      responsiblePersonName: 'Example EU Representative',
      responsiblePersonAddress: 'Example Street 2, Warsaw',
      responsiblePersonEmail: 'eu-rep@example.com',
      modelIdentifier: 'STAND-1',
      safetyWarnings: '',
    };
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([
        { ...product('inside', 't-acme', true, 'physical'), compliance },
        { ...product('outside', 't-acme', true, 'physical'), compliance: { ...compliance, manufacturerOutsideEu: true } },
      ]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    });
    if (!result.ok) throw new Error('offer failed');
    const responsibleKeys = (id: string) => Object.keys(result.value.products.find((item) => item.id === id)?.compliance ?? {}).filter((key) => key.startsWith('responsiblePerson'));
    expect(responsibleKeys('inside')).toEqual([]);
    expect(responsibleKeys('outside')).toEqual(['responsiblePersonName', 'responsiblePersonAddress', 'responsiblePersonEmail']);
  });

  it('exposes the product safety information and the published variants of the group', async () => {
    const compliance = {
      manufacturerName: 'Example Workshop',
      manufacturerAddress: 'Example Street 1, Warsaw',
      manufacturerEmail: 'safety@example.com',
      manufacturerOutsideEu: false,
      modelIdentifier: 'STAND-1',
      safetyWarnings: 'Keep away from **open flame**.<script>alert(1)</script>',
    };
    const variant = (id: string, published: boolean, variantLabel: string): Product => ({
      ...product(id, 't-acme', published, 'physical'), variantGroup: 'stand', variantLabel,
    });
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([
        { ...variant('black', true, 'Black · ASA'), compliance },
        variant('white', true, 'White · PLA'),
        variant('red', false, 'Red · PETG'),
        { ...product('lone', 't-acme', true, 'physical'), variantGroup: 'lone', variantLabel: 'Only one' },
      ]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    }, 'physical-black');
    if (!result.ok) throw new Error('offer failed');
    expect(result.value.products).toHaveLength(1);
    expect(result.value.products[0]?.compliance).toEqual({ ...compliance, safetyWarningsHtml: '<p>Keep away from <strong>open flame</strong>.&lt;script&gt;alert(1)&lt;/script&gt;</p>\n' });
    expect(result.value.products[0]?.variants).toEqual([
      { productId: 'black', slug: 'physical-black', label: 'Black · ASA', soldOut: false, available: null },
      { productId: 'white', slug: 'physical-white', label: 'White · PLA', soldOut: false, available: null },
    ]);
    const lone = await getPublicOffer(tenant, {
      products: fakeProducts([{ ...product('lone', 't-acme', true, 'physical'), variantGroup: 'lone', variantLabel: 'Only one' }]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    }, 'lone');
    expect(lone.ok && lone.value.products[0]?.variants).toEqual([]);
  });

  it('gives each variant its own sold-out flag and available count from one stock read without changing the offered product stock', async () => {
    const stock = createStockRepositoryFake();
    stock.track('t-acme', 'white', 0);
    stock.track('t-acme', 'green', 3);
    const reads: string[][] = [];
    const variant = (id: string, variantLabel: string): Product => ({
      ...product(id, 't-acme', true, 'physical'), variantGroup: 'stand', variantLabel,
    });
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([variant('black', 'Black'), variant('white', 'White'), variant('green', 'Green'), product('other', 't-acme', true, 'physical')]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
      stock: {
        listByProducts: async (tenantId, productIds) => {
          reads.push([...productIds].sort());
          return stock.repository.listByProducts(tenantId, productIds);
        },
      },
    }, 'physical-black');
    if (!result.ok) throw new Error('offer failed');
    expect(reads).toEqual([['black', 'green', 'white']]);
    expect(result.value.products[0]?.stock).toEqual({ tracked: false, soldOut: false, low: false, available: null });
    expect(result.value.products[0]?.variants).toEqual([
      { productId: 'black', slug: 'physical-black', label: 'Black', soldOut: false, available: null },
      { productId: 'white', slug: 'physical-white', label: 'White', soldOut: true, available: 0 },
      { productId: 'green', slug: 'physical-green', label: 'Green', soldOut: false, available: 3 },
    ]);
  });

  it('exposes only lessons marked as free previews', async () => {
    const lessons = [{ id: 'preview', name: 'Try for free', courseId: 'course-1' }];
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: { listPreviews: async () => lessons },
      courses: fakeCourses([course('course-1', true)]),
      tenants: fakeTenants(),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { previewLessons: [{ id: 'preview', name: 'Try for free', courseId: 'course-1' }] },
    });
  });

  it('drops previews of courses that are not publicly visible', async () => {
    const lessons = [
      { id: 'open', name: 'Open preview', courseId: 'course-public' },
      { id: 'hidden', name: 'Hidden preview', courseId: 'course-private' },
    ];
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: { listPreviews: async () => lessons },
      courses: fakeCourses([course('course-public', true), course('course-private', false)]),
      tenants: fakeTenants(),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { previewLessons: [{ id: 'open', courseId: 'course-public' }] },
    });
  });

  it('takes a resolved tenant instead of an identity-scoped context', async () => {
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { tenant: { slug: 'acme' }, products: [] },
    });
  });

  it('exposes the tenant branding pointers to the public surface', async () => {
    const branding = {
      logoUrl: '/assets/akademia-logo.svg',
      logoDarkUrl: null,
      accentColor: '#0E7490',
      accentLight: '#786000',
      faviconUrl: '/assets/akademia-logo.svg',
    };
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(branding),
    });

    expect(result).toMatchObject({ ok: true, value: { tenant: { branding } } });
  });

  it('exposes the dark logo variant so clients can match the active theme', async () => {
    const branding = {
      logoUrl: '/api/public/assets/logo/light.png',
      logoDarkUrl: '/api/public/assets/logo-dark/dark.png',
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
    };
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(branding),
    });

    expect(result).toMatchObject({ ok: true, value: { tenant: { branding } } });
  });

  it('exposes social profiles to public and member clients', async () => {
    const socialLinks = [
      { label: 'Instagram', url: 'https://instagram.com/akademia' },
      { label: 'YouTube', url: 'https://youtube.com/@akademia' },
    ];
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants({ logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null, socialLinks }),
    });

    expect(result).toMatchObject({ ok: true, value: { tenant: { socialLinks } } });
  });

  it('exposes current wording for active checkout consent definitions', async () => {
    const attached = {
      ...product('published', 't-acme', true),
      checkoutConsentDefinitionIds: ['definition-news'],
    };
    const definitions: ConsentDefinitionRepository = {
      create: async () => undefined,
      findById: async () => ({
        id: 'definition-news',
        tenantId: 't-acme',
        key: 'news',
        kind: 'optional_marketing',
        channel: 'email',
        doubleOptIn: true,
        documentRef: { mode: 'url', url: 'https://acme.test/news' },
        status: 'active',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
      }),
      list: async () => [],
      update: async () => { throw new Error('Unexpected consent definition update'); },
      listVersions: async () => [
        {
          id: 'version-1',
          tenantId: 't-acme',
          definitionId: 'definition-news',
          version: 1,
          label: 'Old wording',
          documentVersionRef: { mode: 'url', url: 'https://acme.test/news-v1' },
          createdAt: '2026-07-01T00:00:00.000Z',
          createdBy: null,
        },
        {
          id: 'version-2',
          tenantId: 't-acme',
          definitionId: 'definition-news',
          version: 2,
          label: 'Current wording',
          documentVersionRef: { mode: 'url', url: 'https://acme.test/news-v2' },
          createdAt: '2026-07-02T00:00:00.000Z',
          createdBy: null,
        },
      ],
    };
    const result = await getPublicOffer(tenant, {
      products: fakeProducts([attached]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
      definitions,
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        products: [{
          marketingConsents: [{
            definitionId: 'definition-news',
            label: 'Current wording',
            doubleOptIn: true,
            documentUrl: 'https://acme.test/news-v2',
          }],
        }],
      },
    });
  });

  it('links a hosted consent to its immutable public document version', async () => {
    const attached = {
      ...product('course', 't-acme', true),
      checkoutConsentDefinitionIds: ['definition-hosted'],
    };
    const definitions: ConsentDefinitionRepository = {
      findById: async () => ({
        id: 'definition-hosted',
        tenantId: 't-acme',
        key: 'hosted-news',
        kind: 'optional_marketing',
        channel: 'email',
        doubleOptIn: true,
        documentRef: { mode: 'hosted', documentId: 'document-news' },
        status: 'active',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
      }),
      list: async () => [],
      create: async () => undefined,
      update: async () => { throw new Error('Unexpected consent definition update'); },
      listVersions: async () => [{
        id: 'definition-version-hosted',
        tenantId: 't-acme',
        definitionId: 'definition-hosted',
        version: 1,
        label: 'Hosted checkout wording',
        documentVersionRef: { mode: 'hosted', documentVersionId: 'document-version-3' },
        createdAt: '2026-07-01T00:00:00.000Z',
        createdBy: null,
      }],
    };

    const result = await getPublicOffer(tenant, {
      products: fakeProducts([attached]),
      prices: noPrices,
      lessons: noLessons,
      courses: noCourses,
      tenants: fakeTenants(),
      definitions,
      documents: {
        findPublishedVersionById: async () => ({
          document: {
            id: 'document-news',
            tenantId: 't-acme',
            slug: 'newsletter-rules',
            title: 'Newsletter rules',
            status: 'published',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
          },
          version: {
            id: 'document-version-3',
            tenantId: 't-acme',
            documentId: 'document-news',
            version: 3,
            content: 'Rules',
            publishedAt: '2026-07-01T00:00:00.000Z',
            createdAt: '2026-07-01T00:00:00.000Z',
            createdBy: 'owner',
          },
        }),
      },
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        products: [{
          marketingConsents: [{
            documentUrl: '/legal/newsletter-rules/v/3',
          }],
        }],
      },
    });
  });
});


it('excludes unlisted products from discovery and resolves only the requested checkout product', async () => {
  const hidden: Product = { ...product('hidden', tenant.id, true), visibility: 'unlisted' };
  const dependencies = {
    products: fakeProducts([hidden, product('listed', tenant.id, true), product('draft', tenant.id, false)]),
    prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants(),
  };
  const listing = await getPublicOffer(tenant, dependencies);
  expect(listing.ok && listing.value.products.map((entry) => entry.id)).toEqual(['listed']);
  for (const ref of [hidden.id, hidden.slug]) {
    const direct = await getPublicOffer(tenant, dependencies, ref);
    expect(direct.ok && direct.value.products.map((entry) => entry.id)).toEqual(['hidden']);
  }
  for (const ref of ['draft', 'missing']) {
    const direct = await getPublicOffer(tenant, dependencies, ref);
    expect(direct.ok && direct.value.products).toEqual([]);
  }
});


it('hides archived course previews from the offer and restores them', async () => {
  const courses: Course[] = [{ ...course('course-1', true), archivedAt: '2026-10-11T00:00:00.000Z' }];
  const input = {
    products: fakeProducts([]), prices: noPrices, tenants: fakeTenants(),
    courses: fakeCourses(courses),
    lessons: { listPreviews: async () => [{ id: 'preview', name: 'Preview', courseId: 'course-1' }] },
  };
  expect(await getPublicOffer(tenant, input)).toMatchObject({ ok: true, value: { previewLessons: [] } });
  courses[0] = course('course-1', true);
  expect(await getPublicOffer(tenant, input)).toMatchObject({ ok: true, value: { previewLessons: [{ id: 'preview' }] } });
});

describe('a product sold only through sales links', () => {
  const linkOnly = (id: string, visibility: Product['visibility'] = 'listed'): Product => ({
    ...product(id, tenant.id, true), visibility, salesChannel: 'sales_links_only',
  });
  const consentDefinitions: ConsentDefinitionRepository = {
    create: async () => undefined,
    findById: async () => ({
      id: 'definition-news', tenantId: tenant.id, key: 'news', kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
      documentRef: { mode: 'url', url: 'https://acme.test/news' }, status: 'active',
      createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z',
    }),
    list: async () => [],
    update: async () => { throw new Error('Unexpected consent definition update'); },
    listVersions: async () => [{
      id: 'version-1', tenantId: tenant.id, definitionId: 'definition-news', version: 1, label: 'News from the workshop',
      documentVersionRef: { mode: 'url', url: 'https://acme.test/news-v1' }, createdAt: '2026-07-01T00:00:00.000Z', createdBy: null,
    }],
  };
  const offerDeps = (products: Product[]) => ({
    products: fakeProducts(products), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants(), definitions: consentDefinitions,
  });

  it.each(['listed', 'unlisted'] as const)('answers a standalone %s product reference exactly like an unknown product', async (visibility) => {
    const hidden = { ...linkOnly('private', visibility), checkoutConsentDefinitionIds: ['definition-news'] };
    for (const ref of [hidden.id, hidden.slug]) {
      const refused = await getPublicOffer(tenant, offerDeps([hidden, product('listed', tenant.id, true)]), ref);
      expect(refused).toEqual(await getPublicOffer(tenant, offerDeps([product('listed', tenant.id, true)]), ref));
      expect(refused.ok && refused.value.products).toEqual([]);
    }
  });

  it('never lists it in the catalogue, whatever its visibility or stock', async () => {
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, 'private', 5);
    stock.track(tenant.id, 'listed', 4);
    const listing = await getPublicOffer(tenant, { ...offerDeps([linkOnly('private'), linkOnly('hidden', 'unlisted'), product('listed', tenant.id, true, 'physical')]), stock: stock.repository });
    expect(listing.ok && listing.value.products.map((entry) => [entry.id, entry.maxQuantity])).toEqual([['listed', 4]]);
  });

  it('drops it from the variant choice of a standalone offer', async () => {
    const variant = (item: Product, label: string): Product => ({ ...item, type: 'physical', variantGroup: 'stand', variantLabel: label });
    const products = [variant(product('black', tenant.id, true), 'Black'), variant(product('green', tenant.id, true), 'Green'), variant(linkOnly('white'), 'White')];
    const result = await getPublicOffer(tenant, offerDeps(products), 'black');
    expect(result.ok && result.value.products[0]?.variants.map((entry) => entry.productId)).toEqual(['black', 'green']);
    const pair = await getPublicOffer(tenant, offerDeps(products.filter((item) => item.id !== 'green')), 'black');
    expect(pair.ok && pair.value.products[0]?.variants).toEqual([]);
  });

  it('still resolves it with its checkout consents for a sales-link read', async () => {
    const hidden = { ...linkOnly('private'), checkoutConsentDefinitionIds: ['definition-news'] };
    const result = await getPublicOffer(tenant, offerDeps([hidden]), hidden.id, 'sales_link');
    expect(result).toMatchObject({ ok: true, value: { products: [{ id: hidden.id, marketingConsents: [{ definitionId: 'definition-news', label: 'News from the workshop' }] }] } });
  });

  it('deduplicates checkout consent and hosted document lookups across products', async () => {
    let definitionReads = 0;
    let versionReads = 0;
    let documentReads = 0;
    const hostedDefinitions: ConsentDefinitionRepository = {
      ...consentDefinitions,
      findById: async (_tenantId, id) => {
        definitionReads += 1;
        return {
          id, tenantId: tenant.id, key: id, kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
          documentRef: { mode: 'hosted', documentId: 'doc-1' }, status: 'active',
          createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z',
        };
      },
      listVersions: async (_tenantId, definitionId) => {
        versionReads += 1;
        return [{
          id: `v-${definitionId}`, tenantId: tenant.id, definitionId, version: 1, label: `Label ${definitionId}`,
          documentVersionRef: { mode: 'hosted', documentVersionId: 'doc-v1' }, createdAt: '2026-07-01T00:00:00.000Z', createdBy: null,
        }];
      },
    };
    const products = ['p1', 'p2', 'p3', 'p4'].map((id) => ({
      ...product(id, tenant.id, true),
      checkoutConsentDefinitionIds: ['def-a', 'def-b'],
    }));
    const result = await getPublicOffer(tenant, {
      ...offerDeps(products),
      definitions: hostedDefinitions,
      documents: {
        findPublishedVersionById: async () => {
          documentReads += 1;
          return {
            document: { id: 'doc-1', tenantId: tenant.id, slug: 'privacy', title: 'Privacy', status: 'published', createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z' },
            version: { id: 'doc-v1', tenantId: tenant.id, documentId: 'doc-1', version: 2, content: 'text', publishedAt: '2026-07-01T00:00:00.000Z', createdAt: '2026-07-01T00:00:00.000Z', createdBy: null },
          };
        },
      },
    });
    expect(result.ok).toBe(true);
    expect(definitionReads).toBe(2);
    expect(versionReads).toBe(2);
    expect(documentReads).toBe(1);
    if (result.ok) {
      expect(result.value.products).toHaveLength(4);
      for (const entry of result.value.products) {
        expect(entry.marketingConsents).toEqual([
          { definitionId: 'def-a', label: 'Label def-a', doubleOptIn: false, documentUrl: '/legal/privacy/v/2' },
          { definitionId: 'def-b', label: 'Label def-b', doubleOptIn: false, documentUrl: '/legal/privacy/v/2' },
        ]);
      }
    }
  });

  it('skips preview lesson and course queries when includePreviewLessons is false', async () => {
    let previewReads = 0;
    let courseReads = 0;
    const result = await getPublicOffer(
      tenant,
      {
        ...offerDeps([product('p1', tenant.id, true)]),
        courses: { list: async () => { courseReads += 1; return []; } },
        lessons: { listPreviews: async () => { previewReads += 1; return []; } },
      },
      undefined,
      'standalone',
      { includePreviewLessons: false },
    );
    expect(result.ok).toBe(true);
    expect(previewReads).toBe(0);
    expect(courseReads).toBe(0);
  });
});

describe('checkout consents resolved once per offer', () => {
  const other: Tenant = { ...tenant, id: 't-globex', slug: 'globex', name: 'Globex' };
  const at = '2026-07-01T00:00:00.000Z';
  const stored = [
    { tenantId: tenant.id, id: 'def-url', status: 'active' as const, kind: 'optional_marketing' as const, doubleOptIn: false },
    { tenantId: tenant.id, id: 'def-hosted', status: 'active' as const, kind: 'optional_marketing' as const, doubleOptIn: true },
    { tenantId: tenant.id, id: 'def-unpublished', status: 'active' as const, kind: 'optional_marketing' as const, doubleOptIn: false },
    { tenantId: tenant.id, id: 'def-archived', status: 'archived' as const, kind: 'optional_marketing' as const, doubleOptIn: false },
    { tenantId: tenant.id, id: 'def-terms', status: 'active' as const, kind: 'required_terms' as const, doubleOptIn: false },
    { tenantId: other.id, id: 'def-foreign', status: 'active' as const, kind: 'optional_marketing' as const, doubleOptIn: false },
  ];
  const tenantsRead = new Set<string>();
  const definitions: ConsentDefinitionRepository = {
    create: async () => undefined,
    list: async () => [],
    update: async () => { throw new Error('Unexpected consent definition update'); },
    findById: async (tenantId, id) => {
      tenantsRead.add(tenantId);
      const found = stored.find((entry) => entry.tenantId === tenantId && entry.id === id);
      return found === undefined ? null : {
        ...found, key: found.id, channel: 'email', documentRef: { mode: 'url', url: `https://acme.test/${found.id}` }, createdAt: at, updatedAt: at,
      };
    },
    listVersions: async (tenantId, definitionId) => {
      tenantsRead.add(tenantId);
      return [1, 2].map((version) => ({
        id: `${definitionId}-v${String(version)}`, tenantId, definitionId, version, label: `${definitionId} wording ${String(version)}`,
        documentVersionRef: definitionId === 'def-hosted'
          ? { mode: 'hosted' as const, documentVersionId: 'doc-v1' }
          : definitionId === 'def-unpublished'
            ? { mode: 'hosted' as const, documentVersionId: 'doc-draft' }
            : { mode: 'url' as const, url: `https://acme.test/${definitionId}/v${String(version)}` },
        createdAt: at, createdBy: null,
      }));
    },
  };
  const documents = {
    findPublishedVersionById: async (tenantId: string, versionId: string) => {
      tenantsRead.add(tenantId);
      return tenantId === tenant.id && versionId === 'doc-v1' ? {
        document: { id: 'doc-1', tenantId, slug: 'privacy policy', title: 'Privacy', status: 'published' as const, createdAt: at, updatedAt: at },
        version: { id: 'doc-v1', tenantId, documentId: 'doc-1', version: 4, content: 'text', publishedAt: at, createdAt: at, createdBy: null },
      } : null;
    },
  };
  const catalogue: Product[] = [
    { ...product('first', tenant.id, true), checkoutConsentDefinitionIds: ['def-url', 'def-hosted', 'def-url'] },
    { ...product('second', tenant.id, true), checkoutConsentDefinitionIds: ['def-unpublished', 'def-archived', 'def-terms', 'def-missing', 'def-foreign', 'def-hosted'] },
    { ...product('third', tenant.id, true) },
    { ...product('theirs', other.id, true), checkoutConsentDefinitionIds: ['def-foreign', 'def-url'] },
  ];
  const offerDeps = () => ({
    products: fakeProducts(catalogue), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants(), definitions, documents,
  });

  it('keeps each product own order, repeats, latest wording and document address', async () => {
    const result = await getPublicOffer(tenant, offerDeps());
    if (!result.ok) throw new Error('offer failed');
    expect(result.value.products.map((entry) => [entry.id, entry.marketingConsents])).toEqual([
      ['first', [
        { definitionId: 'def-url', label: 'def-url wording 2', doubleOptIn: false, documentUrl: 'https://acme.test/def-url/v2' },
        { definitionId: 'def-hosted', label: 'def-hosted wording 2', doubleOptIn: true, documentUrl: '/legal/privacy%20policy/v/4' },
        { definitionId: 'def-url', label: 'def-url wording 2', doubleOptIn: false, documentUrl: 'https://acme.test/def-url/v2' },
      ]],
      ['second', [
        { definitionId: 'def-unpublished', label: 'def-unpublished wording 2', doubleOptIn: false, documentUrl: null },
        { definitionId: 'def-hosted', label: 'def-hosted wording 2', doubleOptIn: true, documentUrl: '/legal/privacy%20policy/v/4' },
      ]],
      ['third', []],
    ]);
  });

  it('reads only the requested workspace and never resolves another workspace definition', async () => {
    tenantsRead.clear();
    const own = await getPublicOffer(tenant, offerDeps(), ['first', 'second', 'theirs'], 'sales_link');
    expect([...tenantsRead]).toEqual([tenant.id]);
    expect(own.ok && own.value.products.map((entry) => entry.id)).toEqual(['first', 'second']);
    expect(JSON.stringify(own)).not.toContain('def-foreign');
    tenantsRead.clear();
    const theirs = await getPublicOffer(other, offerDeps());
    expect([...tenantsRead]).toEqual([other.id]);
    expect(theirs.ok && theirs.value.products.map((entry) => [entry.id, entry.marketingConsents.map((consent) => consent.definitionId)])).toEqual([['theirs', ['def-foreign']]]);
  });

  it('resolves many consents a few at a time, in product order and only in the requested workspace', async () => {
    const count = 12;
    const ids = Array.from({ length: count }, (_value, index) => `def-${String(index)}`);
    const readsByKind = { definition: 0, version: 0, document: 0 };
    const workspaces = new Set<string>();
    let inFlight = 0;
    let peak = 0;
    const delayed = async <T>(kind: keyof typeof readsByKind, tenantId: string, id: string, value: T): Promise<T> => {
      readsByKind[kind] += 1;
      workspaces.add(tenantId);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, count - Number(id.split('-').at(-1))));
      inFlight -= 1;
      return value;
    };
    const slowDefinitions: ConsentDefinitionRepository = {
      ...definitions,
      findById: (tenantId, id) => delayed('definition', tenantId, id, {
        id, tenantId, key: id, kind: 'optional_marketing', channel: 'email', doubleOptIn: false, status: 'active',
        documentRef: { mode: 'hosted', documentId: `doc-${id}` }, createdAt: at, updatedAt: at,
      }),
      listVersions: (tenantId, definitionId) => delayed('version', tenantId, definitionId, [{
        id: `${definitionId}-v1`, tenantId, definitionId, version: 1, label: `Wording ${definitionId}`,
        documentVersionRef: { mode: 'hosted', documentVersionId: `version-${definitionId}` }, createdAt: at, createdBy: null,
      }]),
    };
    const slowDocuments = {
      findPublishedVersionById: (tenantId: string, versionId: string) => delayed('document', tenantId, versionId, {
        document: { id: `doc-${versionId}`, tenantId, slug: versionId, title: 'Privacy', status: 'published' as const, createdAt: at, updatedAt: at },
        version: { id: versionId, tenantId, documentId: `doc-${versionId}`, version: 1, content: 'text', publishedAt: at, createdAt: at, createdBy: null },
      }),
    };
    const result = await getPublicOffer(tenant, {
      ...offerDeps(), definitions: slowDefinitions, documents: slowDocuments,
      products: fakeProducts([{ ...product('many', tenant.id, true), checkoutConsentDefinitionIds: ids }]),
    });
    expect(result.ok && result.value.products[0]?.marketingConsents.map((consent) => [consent.definitionId, consent.documentUrl])).toEqual(
      ids.map((id) => [id, `/legal/version-${id}/v/1`]),
    );
    expect(readsByKind).toEqual({ definition: count, version: count, document: count });
    expect([...workspaces]).toEqual([tenant.id]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('returns no consents without the marketing module', async () => {
    const { products, prices, lessons, courses, tenants } = offerDeps();
    const result = await getPublicOffer(tenant, { products, prices, lessons, courses, tenants });
    expect(result.ok && result.value.products.map((entry) => entry.marketingConsents)).toEqual([[], [], []]);
  });
});

describe('offer read with products and stock handed over by the route', () => {
  const variant = (id: string, label: string, over: Partial<Product> = {}): Product => ({
    ...product(id, tenant.id, true, 'physical'), variantGroup: 'stand', variantLabel: label, ...over,
  });
  const catalogue = [
    variant('black', 'Black'), variant('green', 'Green'), variant('white', 'White', { salesChannel: 'sales_links_only' }),
    product('plain', tenant.id, true, 'physical'), { ...product('unlisted', tenant.id, true, 'physical'), visibility: 'unlisted' as const },
  ];
  const world = () => {
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, 'black', 0);
    stock.track(tenant.id, 'green', 2);
    stock.track(tenant.id, 'white', 7);
    stock.track(tenant.id, 'plain', 3);
    return { stock, deps: { products: fakeProducts(catalogue), prices: noPrices, lessons: noLessons, courses: noCourses, tenants: fakeTenants(), stock: stock.repository } };
  };

  it.each([undefined, 'black', 'physical-green', 'plain', 'unlisted', 'white', 'unknown'])('answers reference %s exactly like its own read', async (ref) => {
    const expected = await getPublicOffer(tenant, world().deps, ref);
    const { stock, deps } = world();
    const publishedProducts = await deps.products.listPublishedByTenant(tenant.id);
    for (const stockIds of [['black', 'green', 'plain', 'unlisted'], ['black', 'green', 'plain', 'unlisted', 'white']]) {
      const handed = await getPublicOffer(tenant, deps, ref, 'standalone', {
        prefetched: { tenantId: tenant.id, publishedProducts, stockLevels: await stock.repository.listByProducts(tenant.id, stockIds), stockProductIds: new Set(stockIds) },
      });
      expect(handed).toEqual(expected);
    }
    const notCovering = await getPublicOffer(tenant, deps, ref, 'standalone', {
      prefetched: { tenantId: tenant.id, publishedProducts, stockLevels: [], stockProductIds: new Set(['white']) },
    });
    expect(notCovering).toEqual(expected);
  });

  it('ignores products and stock handed over for another workspace', async () => {
    const { deps } = world();
    const expected = await getPublicOffer(tenant, deps);
    const handed = await getPublicOffer(tenant, deps, undefined, 'standalone', {
      prefetched: {
        tenantId: 't-other',
        publishedProducts: [product('theirs', 't-other', true, 'physical')],
        stockLevels: [],
        stockProductIds: new Set(['theirs', 'black', 'green', 'plain']),
      },
    });
    expect(handed).toEqual(expected);
  });

  it('without preview lessons changes only the preview list', async () => {
    const withPreviews = {
      ...world().deps,
      courses: fakeCourses([course('c-open', true)]),
      lessons: { listPreviews: async () => [{ id: 'l1', name: 'Free lesson', courseId: 'c-open' }] },
    };
    const full = await getPublicOffer(tenant, withPreviews);
    const trimmed = await getPublicOffer(tenant, withPreviews, undefined, 'standalone', { includePreviewLessons: false });
    if (!full.ok || !trimmed.ok) throw new Error('offer failed');
    expect(full.value.previewLessons).toEqual([{ id: 'l1', name: 'Free lesson', courseId: 'c-open' }]);
    expect(trimmed.value).toEqual({ ...full.value, previewLessons: [] });
  });
});
