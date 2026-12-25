import {
  buildSnapshot,
  deliveryMethodAllowed,
  resolveProductVat,
  PERSONALIZATION_MEMBERSHIP_MESSAGE,
  personalizationAllowed,
  SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE,
  salesChannelAllowed,
  err,
  newProductSchema,
  notFound,
  ok,
  productSlugFromTitle,
  productSlugSchema,
  slugReserved,
  updateProductInputSchema,
  validation,
  type AppError,
  type NewProductInput,
  type Product,
  type ProductUpdate,
  type Result,
  type TenantSettings,
  type UpdateProductInput,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type {
  Clock,
  EntityVersionRecord,
  IdGenerator,
  ProductDownloadAssetRepository,
  ProductMetadataDecision,
  ProductMetadataRepository,
  ProductMetadataUpdate,
  ProductPriceRepository,
  ProductRepository,
  SpaceRepository,
  TenantRepository,
} from '../ports.js';
import { authorizeTenant } from '../authorize.js';
import {
  checkProductAccessItems,
  PRODUCT_ACCESS_COURSE_MESSAGE,
  PRODUCT_ACCESS_KEY_REFUSAL,
  type ProductAccessCatalog,
  type ProductAccessCheck,
} from './product-access-items.js';

export interface ProductDeps {
  tenants?: Pick<TenantRepository, 'findSettings'>;
  products: ProductRepository;
  ids: IdGenerator;
  clock: Clock;
}

type ProductCreationDeps = ProductDeps & ProductAccessCatalog & { accessCheck?: ProductAccessCheck };

const accessRefusal = (ctx: Ctx, refusal: AppError): AppError =>
  ctx.machineActor === undefined ? refusal : validation(PRODUCT_ACCESS_KEY_REFUSAL);

export interface ProductPublicationDeps {
  products: ProductRepository;
  prices: Pick<ProductPriceRepository, 'listActiveByProducts'>;
  downloadAssets: Pick<ProductDownloadAssetRepository, 'listReadyByProduct'>;
  spaces: Pick<SpaceRepository, 'list'>;
}

export interface ProductUpdateDeps extends ProductDeps {
  products: ProductRepository & ProductMetadataRepository;
}

const snapshotOf = (
  ctx: Ctx,
  product: Product,
  deps: Pick<ProductUpdateDeps, 'ids' | 'clock'>,
): Result<EntityVersionRecord, AppError> => {
  const built = buildSnapshot('product', product);
  if (!built.ok) return built;
  return ok({
    id: deps.ids.nextId(),
    entityKind: 'product',
    entityId: product.id,
    schemaVersion: built.value.schemaVersion,
    payload: built.value.payload,
    createdAt: deps.clock.nowIso(),
    createdBy: ctx.identity.userId,
  });
};

export const listProducts = async (
  ctx: Ctx,
  deps: ProductDeps,
): Promise<Result<Product[], AppError>> => {
  const tenant = authorizeTenant(ctx, 'product:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.products.listByTenant(tenant.value));
};

export const createProduct = async (
  ctx: Ctx,
  input: NewProductInput,
  deps: ProductCreationDeps,
): Promise<Result<Product, AppError>> => {
  const tenant = authorizeTenant(ctx, 'product:write');
  if (!tenant.ok) return tenant;

  const parsed = newProductSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid product', parsed.error.flatten()));

  if (parsed.data.type === 'physical' && parsed.data.accessItems.length > 0) {
    return err(validation('Physical products cannot grant access items'));
  }
  const accessCheck = deps.accessCheck ?? 'now';
  if (accessCheck === 'now') {
    const access = await checkProductAccessItems(tenant.value, parsed.data.accessItems, deps);
    if (!access.ok) return err(accessRefusal(ctx, access.error));
  }
  if (!deliveryMethodAllowed(parsed.data.type, parsed.data.deliveryMethod)) {
    return err(validation('Only physical products can be shipped'));
  }
  if (!salesChannelAllowed(parsed.data.type, parsed.data.salesChannel)) {
    return err(validation(SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE));
  }
  if (!personalizationAllowed(parsed.data.type, parsed.data.personalization)) {
    return err(validation(PERSONALIZATION_MEMBERSHIP_MESSAGE));
  }
  const settings = await deps.tenants?.findSettings(tenant.value) ?? null;
  if (parsed.data.vatRate === 'exempt' && resolveProductVat(parsed.data, settings) === null) {
    return err(validation('VAT exemption requires a legal basis'));
  }
  const vat = resolveProductVat(parsed.data, settings);
  const slug = parsed.data.slug ?? productSlugFromTitle(parsed.data.title);
  if (!productSlugSchema.safeParse(slug).success) {
    return err(validation('Product slug must contain lowercase letters, numbers and hyphens only'));
  }
  const product: Product = {
    vatRate: parsed.data.vatRate ?? null,
    vatExemptionBasis: parsed.data.vatRate === 'exempt' && vat?.kind === 'exempt' ? vat.basis : null,
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    type: parsed.data.type,
    slug,
    title: parsed.data.title,
    description: parsed.data.description,
    coverUrl: parsed.data.coverUrl,
    images: parsed.data.images ?? [],
    priceCents: parsed.data.priceCents,
    currency: parsed.data.currency,
    published: false,
    visibility: parsed.data.visibility,
    salesChannel: parsed.data.salesChannel,
    deliveryMethod: parsed.data.deliveryMethod,
    parcelTemplate: parsed.data.parcelTemplate,
    compliance: parsed.data.compliance ?? null,
    personalization: parsed.data.personalization,
    variantGroup: parsed.data.variantGroup ?? null,
    variantLabel: parsed.data.variantLabel ?? null,
    variantPosition: parsed.data.variantPosition ?? null,
    accessItems: parsed.data.accessItems,
    checkoutConsentDefinitionIds: [],
    legacyId: null,
    createdAt: deps.clock.nowIso(),
  };
  const inserted = await deps.products.create(tenant.value, product, { archivedCourses: accessCheck === 'now' ? 'refuse' : 'write' });
  if (inserted === 'course_unavailable') {
    return err(accessRefusal(ctx, validation(PRODUCT_ACCESS_COURSE_MESSAGE)));
  }
  if (inserted === 'slug_taken') {
    return err(slugReserved(`A product with slug "${slug}" already exists`));
  }
  return ok(product);
};

export const updateProduct = async (
  ctx: Ctx,
  input: UpdateProductInput,
  deps: ProductUpdateDeps,
): Promise<Result<Product, AppError>> => {
  const tenant = authorizeTenant(ctx, 'product:write');
  if (!tenant.ok) return tenant;

  const parsed = updateProductInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid product update', parsed.error.flatten()));

  const settings = await deps.tenants?.findSettings(tenant.value) ?? null;
  const saved = await deps.products.update(tenant.value, parsed.data.id, (existing) =>
    decideProductUpdate(ctx, parsed.data, existing, settings, deps));
  if (saved === null) return err(notFound(`No product "${parsed.data.id}" in this tenant`));
  if (saved.ok && saved.value.published) await deps.products.bumpContentVersion(tenant.value);
  return saved;
};

const decideProductUpdate = (
  ctx: Ctx,
  changes: ProductUpdate,
  existing: Product,
  settings: TenantSettings | null,
  deps: Pick<ProductUpdateDeps, 'ids' | 'clock'>,
): Result<ProductMetadataDecision, AppError> => {
  const deliveryMethod = changes.deliveryMethod ?? existing.deliveryMethod;
  if (!deliveryMethodAllowed(existing.type, deliveryMethod)) {
    return err(validation('Only physical products can be shipped'));
  }
  const { salesChannel: existingSalesChannel, ...unchanged } = existing;
  if (!salesChannelAllowed(existing.type, changes.salesChannel ?? existingSalesChannel)) {
    return err(validation(SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE));
  }
  const personalization = changes.personalization === undefined ? existing.personalization ?? null : changes.personalization;
  if (!personalizationAllowed(existing.type, personalization)) {
    return err(validation(PERSONALIZATION_MEMBERSHIP_MESSAGE));
  }

  const vatInput = {
    vatRate: changes.vatRate === undefined ? existing.vatRate : changes.vatRate,
    vatExemptionBasis: changes.vatExemptionBasis === undefined ? existing.vatExemptionBasis : changes.vatExemptionBasis,
  };
  if (vatInput.vatRate === 'exempt' && resolveProductVat(vatInput, settings) === null) {
    return err(validation('VAT exemption requires a legal basis'));
  }
  const vat = resolveProductVat(vatInput, settings);
  const snapshot = snapshotOf(ctx, existing, deps);
  if (!snapshot.ok) return snapshot;
  const updated: ProductMetadataUpdate = {
    ...unchanged,
    ...(changes.salesChannel === undefined ? {} : { salesChannel: changes.salesChannel }),
    vatRate: vatInput.vatRate ?? null,
    vatExemptionBasis: vatInput.vatRate === 'exempt' && vat?.kind === 'exempt' ? vat.basis : null,
    visibility: changes.visibility ?? existing.visibility,
    deliveryMethod,
    parcelTemplate: changes.parcelTemplate ?? existing.parcelTemplate,
    compliance: changes.compliance === undefined ? existing.compliance ?? null : changes.compliance,
    personalization,
    variantGroup: changes.variantGroup === undefined ? existing.variantGroup ?? null : changes.variantGroup,
    variantLabel: changes.variantLabel === undefined ? existing.variantLabel ?? null : changes.variantLabel,
    variantPosition: changes.variantPosition === undefined ? existing.variantPosition ?? null : changes.variantPosition,
    title: changes.title ?? existing.title,
    description: changes.description ?? existing.description,
    coverUrl: changes.coverUrl === undefined ? existing.coverUrl : changes.coverUrl,
    images: changes.images ?? existing.images ?? [],
  };
  return ok({ product: updated, version: snapshot.value });
};

export const publishProduct = async (
  ctx: Ctx,
  input: { id: string },
  deps: ProductPublicationDeps,
): Promise<Result<Product, AppError>> => {
  const tenant = authorizeTenant(ctx, 'product:publish');
  if (!tenant.ok) return tenant;

  const existing = await deps.products.findById(tenant.value, input.id);
  if (!existing) return err(notFound(`No product "${input.id}" in this tenant`));
  if (existing.published) return ok(existing);
  const [activePrices, readyDownloads, spaces] = await Promise.all([
    deps.prices.listActiveByProducts(tenant.value, [existing.id]),
    existing.type === 'digital_download'
      ? deps.downloadAssets.listReadyByProduct(tenant.value, existing.id)
      : Promise.resolve([]),
    deps.spaces.list(tenant.value),
  ]);
  const hasDelivery = existing.accessItems.length > 0
    || readyDownloads.length > 0
    || spaces.some((space) => space.visibility === 'product' && space.productIds.includes(existing.id));
  if (!hasDelivery && existing.type !== 'physical') {
    return err(validation('Product requires at least one delivery mechanism before publishing'));
  }
  if (existing.type === 'physical' && !activePrices.some((price) => price.kind === 'one_time')) return err(validation('Physical products require an active one-time price'));
  if (activePrices.length === 0) {
    return err(validation('Product requires an active price before publishing'));
  }

  await deps.products.setPublished(tenant.value, input.id, true);
  await deps.products.bumpContentVersion(tenant.value);
  return ok({ ...existing, published: true });
};

export const unpublishProduct = async (
  ctx: Ctx,
  input: { id: string },
  deps: Pick<ProductDeps, 'products'>,
): Promise<Result<Product, AppError>> => {
  const tenant = authorizeTenant(ctx, 'product:publish');
  if (!tenant.ok) return tenant;

  const existing = await deps.products.findById(tenant.value, input.id);
  if (!existing) return err(notFound(`No product "${input.id}" in this tenant`));
  if (!existing.published) return ok(existing);

  await deps.products.setPublished(tenant.value, input.id, false);
  await deps.products.bumpContentVersion(tenant.value);
  return ok({ ...existing, published: false });
};
