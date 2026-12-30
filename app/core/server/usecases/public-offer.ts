import {
  EMPTY_LEGAL_URLS,
  cartLineMaxQuantity,
  defaultProductVat,
  isCatalogueListed,
  isStandalonePurchasable,
  productVariants,
  publicShippingRates,
  type DeliveryMethod,
  type ProductCompliance,
  type ProductPersonalization,
  type PublicProductCompliance,
  type PublicProductPersonalization,
  type PublicProductVariant,
  type PublicShippingRate,
  type ProductVatRate,
  EMPTY_TENANT_BRANDING,
  ok,
  publicProductStock,
  publicStockLookup,
  purchasableLineQuantity,
  resolveSellableOneTimePrice,
  SUPPORTED_CURRENCIES,
  type PublicProductStock,
  type AppError,
  type LegalUrls,
  type Language,
  type PriceInterval,
  type PriceKind,
  type Product,
  type ProductImage,
  type ProductPrice,
  type ProductType,
  type Result,
  type StockLevel,
  type Tenant,
  type TenantBranding,
  type TenantSocialLink,
  type TenantSupportPublic,
} from '#core/domain/index.js';

import type {
  ConsentDefinitionRepository,
  CourseLessonPreview,
  CourseLessonRepository,
  CourseRepository,
  ProductPriceRepository,
  ProductRepository,
  TenantDocumentRepository,
  TenantRepository,
} from '../ports.js';
import { renderPostContent } from '../post-content.js';
import type { StockRepository } from '../stock-ports.js';

export interface PublicOffer {
  tenant: {
    slug: string;
    name: string;
    signInNotice: { enabled: boolean; text: string };
    branding: TenantBranding;
    socialLinks: TenantSocialLink[];
    legal: LegalUrls;
    support: TenantSupportPublic;
    defaultLanguage: Language;
  };
  contentVersion: number;
  previewLessons: CourseLessonPreview[];
  products: PublicOfferProduct[];
  shippingRates: PublicShippingRate[];
  inpostGeowidgetToken: string | null;
}

interface PublicOfferPrice {
  id: string;
  kind: PriceKind;
  interval: PriceInterval | null;
  amountCents: number;
  currency: string;
}

interface PublicOfferProduct {
  vatRate?: ProductVatRate | null | undefined;
  vatExemptionBasis?: string | null | undefined;
  id: string;
  type: ProductType;
  deliveryMethod: DeliveryMethod;
  compliance: PublicProductCompliance | null;
  personalization: PublicProductPersonalization | null;
  variants: PublicProductVariant[];
  slug: string;
  title: string;
  description: string;
  coverUrl: string | null;
  images: ProductImage[];
  priceCents: number;
  currency: string;
  currencies: string[];
  prices: PublicOfferPrice[];
  stock: PublicProductStock;
  maxQuantity: number;
  marketingConsents: Array<{
    definitionId: string;
    label: string;
    doubleOptIn: boolean;
    documentUrl: string | null;
  }>;
}

export interface PublicOfferDeps {
  courses: Pick<CourseRepository, 'list'>;
  lessons: Pick<CourseLessonRepository, 'listPreviews'>;
  products: Pick<ProductRepository, 'listPublishedByTenant'>;
  prices: Pick<ProductPriceRepository, 'listActiveByProducts'>;
  tenants: Pick<TenantRepository, 'findSettings'>;
  definitions?: ConsentDefinitionRepository | undefined;
  documents?: Pick<TenantDocumentRepository, 'findPublishedVersionById'> | undefined;
  stock?: Pick<StockRepository, 'listByProducts'> | undefined;
}

export interface PublicOfferOptions {
  includePreviewLessons?: boolean;
  prefetched?: {
    tenantId: string;
    publishedProducts?: readonly Product[];
    stockLevels?: readonly StockLevel[];
    stockProductIds?: ReadonlySet<string>;
  };
}

export const getPublicOffer = async (
  tenant: Tenant,
  deps: PublicOfferDeps,
  productRef?: string | readonly string[],
  channel: 'standalone' | 'sales_link' = 'standalone',
  options?: PublicOfferOptions,
): Promise<Result<PublicOffer, AppError>> => {
  const includePreviewLessons = options?.includePreviewLessons ?? true;
  const prefetched = options?.prefetched?.tenantId === tenant.id ? options.prefetched : undefined;
  const [publishedProducts, lessons, courses, settings] = await Promise.all([
    prefetched?.publishedProducts === undefined
      ? deps.products.listPublishedByTenant(tenant.id)
      : Promise.resolve([...prefetched.publishedProducts]),
    includePreviewLessons ? deps.lessons.listPreviews(tenant.id) : Promise.resolve([]),
    includePreviewLessons ? deps.courses.list(tenant.id) : Promise.resolve([]),
    deps.tenants.findSettings(tenant.id),
  ]);
  const offerable = channel === 'sales_link'
    ? publishedProducts.filter((product) => product.published)
    : publishedProducts.filter(isStandalonePurchasable);
  const requestedRefs = productRef === undefined ? null : new Set([productRef].flat());
  const products = offerable.filter((product) => requestedRefs === null
    ? isCatalogueListed(product)
    : requestedRefs.has(product.id) || requestedRefs.has(product.slug));
  const publicCourseIds = new Set(
    courses.filter((course) => course.publiclyVisible && !course.archivedAt).map((course) => course.id),
  );
  const variantGroups = new Set(products.flatMap((product) => product.variantGroup == null ? [] : [product.variantGroup]));
  const stockProductIds = new Set([
    ...products.map((product) => product.id),
    ...offerable.filter((product) => product.variantGroup != null && variantGroups.has(product.variantGroup)).map((product) => product.id),
  ]);
  const hasPrefetchedStock = prefetched?.stockLevels !== undefined
    && prefetched.stockProductIds !== undefined
    && [...stockProductIds].every((id) => prefetched.stockProductIds?.has(id));
  const uniqueConsentIds = deps.definitions === undefined
    ? []
    : [...new Set(products.flatMap((product) => product.checkoutConsentDefinitionIds ?? []))];

  const [activePrices, stock, consentsByDefinition] = await Promise.all([
    deps.prices.listActiveByProducts(tenant.id, products.map((product) => product.id)),
    hasPrefetchedStock
      ? Promise.resolve([...(prefetched.stockLevels ?? [])])
      : deps.stock?.listByProducts(tenant.id, [...stockProductIds]) ?? Promise.resolve([]),
    resolveCheckoutConsents(tenant.id, uniqueConsentIds, deps.definitions, deps.documents),
  ]);
  const pricesByProduct = new Map<string, PublicOfferPrice[]>();
  for (const price of activePrices) {
    const bucket = pricesByProduct.get(price.productId) ?? [];
    bucket.push(toPublicPrice(price));
    pricesByProduct.set(price.productId, bucket);
  }
  const stockOf = publicStockLookup(stock);
  return ok({
    tenant: {
      slug: tenant.slug,
      name: tenant.name,
      signInNotice: settings?.signInNotice ?? { enabled: false, text: '' },
      branding:
        settings === null
          ? EMPTY_TENANT_BRANDING
          : {
            logoUrl: settings.logoUrl,
            logoDarkUrl: settings.logoDarkUrl,
            accentColor: settings.accentColor,
            accentLight: settings.accentLight,
            faviconUrl: settings.faviconUrl,
          },
      socialLinks: settings?.socialLinks ?? [],
      legal:
        settings === null
          ? EMPTY_LEGAL_URLS
          : { termsUrl: settings.termsUrl, privacyUrl: settings.privacyUrl },
      support: { url: settings?.supportUrl ?? null },
      defaultLanguage: settings?.defaultLanguage ?? 'en',
    },
    contentVersion: tenant.contentVersion,
    previewLessons: lessons.filter((lesson) => publicCourseIds.has(lesson.courseId)),
    products: products.map((product) => ({
      ...defaultProductVat(product, settings),
      ...toPublicProduct(product, pricesByProduct.get(product.id) ?? []),
      variants: productVariants(product, offerable, stockOf),
      stock: stockOf(product.id),
      maxQuantity: purchasableLineQuantity(cartLineMaxQuantity(product.type), stockOf(product.id)),
      marketingConsents: (product.checkoutConsentDefinitionIds ?? []).flatMap((definitionId) => {
        const resolved = consentsByDefinition.get(definitionId);
        return resolved === undefined ? [] : [resolved];
      }),
    })),
    shippingRates: publicShippingRates(settings?.shippingRates),
    inpostGeowidgetToken: settings?.inpostGeowidgetToken ?? null,
  });
};

export const toPublicCompliance = (compliance: ProductCompliance | null | undefined): PublicProductCompliance | null => {
  if (compliance == null) return null;
  const { responsiblePersonName, responsiblePersonAddress, responsiblePersonEmail, ...manufacturer } = compliance;
  const shown = compliance.manufacturerOutsideEu ? { ...manufacturer, responsiblePersonName, responsiblePersonAddress, responsiblePersonEmail } : manufacturer;
  return { ...shown, safetyWarningsHtml: renderPostContent(compliance.safetyWarnings, 'markdown').html };
};

export const toPublicPersonalization = (personalization: ProductPersonalization | null | undefined): PublicProductPersonalization | null =>
  personalization == null ? null : {
    label: personalization.label,
    description: personalization.description,
    inputLabel: personalization.inputLabel,
    maxLength: personalization.maxLength,
    condition: personalization.condition,
  };

const toPublicPrice = (price: ProductPrice): PublicOfferPrice => ({
  id: price.id,
  kind: price.kind,
  interval: price.interval,
  amountCents: price.amountCents,
  currency: price.currency,
});

const toPublicProduct = (product: Product, prices: PublicOfferPrice[]): PublicOfferProduct => {
  const resolved = resolveSellableOneTimePrice(prices, undefined, product.currency);
  const defaultPrice = resolved.kind === 'selected' ? resolved.price : null;
  return {
    id: product.id,
    type: product.type,
    deliveryMethod: product.deliveryMethod,
    compliance: toPublicCompliance(product.compliance),
    personalization: toPublicPersonalization(product.personalization),
    variants: [],
    slug: product.slug,
    title: product.title,
    description: product.description,
    coverUrl: product.coverUrl,
    images: product.images ?? [],
    priceCents: defaultPrice?.amountCents ?? product.priceCents,
    currency: defaultPrice?.currency ?? product.currency,
    currencies: SUPPORTED_CURRENCIES.filter((currency) => resolveSellableOneTimePrice(prices, currency).kind === 'selected'),
    prices,
    stock: publicProductStock(null),
    maxQuantity: cartLineMaxQuantity(product.type),
    marketingConsents: [],
  };
};

const CONSENT_LOOKUP_CONCURRENCY = 2;

const mapInBatches = async <Item, Mapped>(
  items: readonly Item[],
  batchSize: number,
  map: (item: Item) => Promise<Mapped>,
): Promise<Mapped[]> => {
  const mapped: Mapped[] = [];
  for (let offset = 0; offset < items.length; offset += batchSize) {
    mapped.push(...await Promise.all(items.slice(offset, offset + batchSize).map(map)));
  }
  return mapped;
};

type PublicOfferConsent = PublicOfferProduct['marketingConsents'][number];

const resolveCheckoutConsents = async (
  tenantId: string,
  definitionIds: readonly string[],
  definitions: ConsentDefinitionRepository | undefined,
  documents: Pick<TenantDocumentRepository, 'findPublishedVersionById'> | undefined,
): Promise<Map<string, PublicOfferConsent>> => {
  const resolved = new Map<string, PublicOfferConsent>();
  if (definitions === undefined || definitionIds.length === 0) return resolved;

  const foundDefinitions = await mapInBatches(definitionIds, CONSENT_LOOKUP_CONCURRENCY,
    (definitionId) => definitions.findById(tenantId, definitionId));
  const activeDefinitions = foundDefinitions.filter(
    (definition): definition is NonNullable<typeof definition> =>
      definition !== null && definition.status === 'active' && definition.kind === 'optional_marketing',
  );
  if (activeDefinitions.length === 0) return resolved;

  const versionLists = await mapInBatches(activeDefinitions, CONSENT_LOOKUP_CONCURRENCY,
    (definition) => definitions.listVersions(tenantId, definition.id));
  const withLatestVersion = activeDefinitions.flatMap((definition, index) => {
    const version = versionLists[index]?.at(-1);
    return version === undefined ? [] : [{ definition, version }];
  });

  const hostedDocumentVersionIds = [
    ...new Set(
      withLatestVersion.flatMap(({ version }) =>
        version.documentVersionRef.mode === 'hosted' ? [version.documentVersionRef.documentVersionId] : [],
      ),
    ),
  ];
  const hostedDocuments = new Map<string, Awaited<ReturnType<NonNullable<typeof documents>['findPublishedVersionById']>>>();
  if (documents !== undefined && hostedDocumentVersionIds.length > 0) {
    const loaded = await mapInBatches(hostedDocumentVersionIds, CONSENT_LOOKUP_CONCURRENCY,
      (versionId) => documents.findPublishedVersionById(tenantId, versionId));
    for (const [index, versionId] of hostedDocumentVersionIds.entries()) {
      hostedDocuments.set(versionId, loaded[index] ?? null);
    }
  }

  for (const { definition, version } of withLatestVersion) {
    const hosted = version.documentVersionRef.mode === 'hosted'
      ? hostedDocuments.get(version.documentVersionRef.documentVersionId) ?? null
      : null;
    resolved.set(definition.id, {
      definitionId: definition.id,
      label: version.label,
      doubleOptIn: definition.doubleOptIn,
      documentUrl: version.documentVersionRef.mode === 'url'
        ? version.documentVersionRef.url
        : hosted === null
          ? null
          : `/legal/${encodeURIComponent(hosted.document.slug)}/v/${String(hosted.version.version)}`,
    });
  }
  return resolved;
};
