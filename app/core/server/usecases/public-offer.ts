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
  products: ProductRepository;
  prices: ProductPriceRepository;
  tenants: TenantRepository;
  definitions?: ConsentDefinitionRepository | undefined;
  documents?: Pick<TenantDocumentRepository, 'findPublishedVersionById'> | undefined;
  stock?: Pick<StockRepository, 'listByProducts'> | undefined;
}

export const getPublicOffer = async (
  tenant: Tenant,
  deps: PublicOfferDeps,
  productRef?: string,
  channel: 'standalone' | 'sales_link' = 'standalone',
): Promise<Result<PublicOffer, AppError>> => {
  const [publishedProducts, lessons, courses] = await Promise.all([
    deps.products.listPublishedByTenant(tenant.id),
    deps.lessons.listPreviews(tenant.id),
    deps.courses.list(tenant.id),
  ]);
  const offerable = channel === 'sales_link'
    ? publishedProducts.filter((product) => product.published)
    : publishedProducts.filter(isStandalonePurchasable);
  const products = offerable.filter((product) => productRef === undefined
    ? isCatalogueListed(product)
    : product.id === productRef || product.slug === productRef);
  const publicCourseIds = new Set(
    courses.filter((course) => course.publiclyVisible && !course.archivedAt).map((course) => course.id),
  );
  const activePrices = await deps.prices.listActiveByProducts(
    tenant.id,
    products.map((product) => product.id),
  );
  const pricesByProduct = new Map<string, PublicOfferPrice[]>();
  for (const price of activePrices) {
    const bucket = pricesByProduct.get(price.productId) ?? [];
    bucket.push(toPublicPrice(price));
    pricesByProduct.set(price.productId, bucket);
  }
  const settings = await deps.tenants.findSettings(tenant.id);
  const variantGroups = new Set(products.flatMap((product) => product.variantGroup == null ? [] : [product.variantGroup]));
  const stockProductIds = new Set([
    ...products.map((product) => product.id),
    ...offerable.filter((product) => product.variantGroup != null && variantGroups.has(product.variantGroup)).map((product) => product.id),
  ]);
  const stock = await deps.stock?.listByProducts(tenant.id, [...stockProductIds]) ?? [];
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
    products: await Promise.all(products.map(async (product) => ({
      ...defaultProductVat(product, settings),
      ...toPublicProduct(product, pricesByProduct.get(product.id) ?? []),
      variants: productVariants(product, offerable, stockOf),
      stock: stockOf(product.id),
      maxQuantity: purchasableLineQuantity(cartLineMaxQuantity(product.type), stockOf(product.id)),
      marketingConsents: await checkoutConsents(tenant.id, product, deps.definitions, deps.documents),
    }))),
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

const checkoutConsents = async (
  tenantId: string,
  product: Product,
  definitions: ConsentDefinitionRepository | undefined,
  documents: Pick<TenantDocumentRepository, 'findPublishedVersionById'> | undefined,
): Promise<PublicOfferProduct['marketingConsents']> => {
  if (definitions === undefined) return [];
  const attached = product.checkoutConsentDefinitionIds ?? [];
  const result: PublicOfferProduct['marketingConsents'] = [];
  for (const definitionId of attached) {
    const definition = await definitions.findById(tenantId, definitionId);
    if (definition === null || definition.status !== 'active' || definition.kind !== 'optional_marketing') continue;
    const version = (await definitions.listVersions(tenantId, definition.id)).at(-1);
    if (version === undefined) continue;
    const hosted = version.documentVersionRef.mode === 'hosted'
      ? await documents?.findPublishedVersionById(tenantId, version.documentVersionRef.documentVersionId)
      : null;
    result.push({
      definitionId: definition.id,
      label: version.label,
      doubleOptIn: definition.doubleOptIn,
      documentUrl: version.documentVersionRef.mode === 'url'
        ? version.documentVersionRef.url
        : hosted === null || hosted === undefined
          ? null
          : `/legal/${encodeURIComponent(hosted.document.slug)}/v/${String(hosted.version.version)}`,
    });
  }
  return result;
};
