import { SUPPORTED_CURRENCIES, err, productVariants, publicStockLookup, purchasableLineQuantity, purchasableSets, SINGLE_CHECKOUT_LINE_QUANTITY, ok, notFound, validation, salesLinkInputSchema, salesLinkPresentationSchema, salesLinkUpdateSchema, salesLinkAvailable, resolveProductVat, splitProductGross, type SalesLink, type Product, type ProductPrice, type Result, type AppError, type SalesLinkVariantSelection, type SupportedCurrency } from '#core/domain/index.js';
import { authorizeRequiredTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { SalesLinkDeps } from '../sales-link-ports.js';
import { renderPostContent } from '../post-content.js';
import { resolveSalesLinkPrices, salesLinkVariantEligible, selectSalesLinkVariants } from './checkout-selection.js';
import { toPublicCompliance, toPublicPersonalization } from './public-offer.js';

const validatedProducts = async (tenantId: string, link: Pick<SalesLink, 'productIds' | 'active'>, deps: SalesLinkDeps, requestedCurrency?: SupportedCurrency): Promise<Result<{ products: Product[]; prices: ProductPrice[] }, AppError>> => {
  const found = await deps.products.findByIds(tenantId, link.productIds);
  const products = link.productIds.flatMap((id) => found.filter((product) => product.id === id));
  if (products.length !== link.productIds.length) return err(validation('Every sales-link product must belong to this workspace'));
  if (products.some((product) => product.type === 'membership')) return err(validation('Subscriptions cannot be included in a sales link'));
  let prices: ProductPrice[] = [];
  if (link.active) {
    if (products.some((product) => !product.published)) return err(validation('Publish every product before activating the sales link'));
    prices = await deps.prices.listActiveByProducts(tenantId, link.productIds);
    const resolved = resolveSalesLinkPrices(products, prices, requestedCurrency);
    if (!resolved.ok) return resolved;
    const settings = await deps.tenants.findSettings(tenantId);
    if (products.some((product) => resolveProductVat(product, settings) === null)) return err(validation('Configure a VAT rate for every sales-link product'));
  }
  return ok({ products, prices });
};

export const listSalesLinks = async (ctx: Ctx, deps: SalesLinkDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'product:read');
  return tenant.ok ? ok({ salesLinks: await deps.salesLinks.list(tenant.value) }) : tenant;
};
export const getSalesLink = async (ctx: Ctx, input: { id: string }, deps: SalesLinkDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'product:read');
  if (!tenant.ok) return tenant;
  const salesLink = await deps.salesLinks.findById(tenant.value, input.id);
  return salesLink === null ? err(notFound('Sales link was not found')) : ok({ salesLink });
};
export const createSalesLink = async (ctx: Ctx, input: unknown, deps: SalesLinkDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'product:write');
  if (!tenant.ok) return tenant;
  const parsed = salesLinkInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid sales link', parsed.error.flatten()));
  const products = await validatedProducts(tenant.value, parsed.data, deps);
  if (!products.ok) return products;
  const now = deps.clock.nowIso();
  const { variantGroup = null, variantLabel = null, coverUrl = null, ...fields } = parsed.data;
  const saved = await deps.salesLinks.save(tenant.value, { ...fields, variantGroup, variantLabel, coverUrl, id: deps.ids.nextId(), tenantId: tenant.value, revision: 1, createdAt: now, updatedAt: now }, null);
  return saved.ok ? ok({ salesLink: saved.value }) : saved;
};
export const updateSalesLink = async (ctx: Ctx, input: unknown, deps: SalesLinkDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'product:write');
  if (!tenant.ok) return tenant;
  const parsed = salesLinkUpdateSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid sales link', parsed.error.flatten()));
  const existing = await deps.salesLinks.findById(tenant.value, parsed.data.id);
  if (existing === null) return err(notFound('Sales link was not found'));
  const { expectedRevision, variantGroup, variantLabel, coverUrl, ...fields } = parsed.data;
  const presentation = salesLinkPresentationSchema.safeParse({
    variantGroup: variantGroup === undefined ? existing.variantGroup : variantGroup,
    variantLabel: variantLabel === undefined ? existing.variantLabel : variantLabel,
    coverUrl: coverUrl === undefined ? existing.coverUrl : coverUrl,
  });
  if (!presentation.success) return err(validation('Invalid sales link', presentation.error.flatten()));
  const products = await validatedProducts(tenant.value, parsed.data, deps);
  if (!products.ok) return products;
  const saved = await deps.salesLinks.save(tenant.value, { ...existing, ...fields, ...presentation.data, revision: expectedRevision + 1, updatedAt: deps.clock.nowIso() }, expectedRevision);
  return saved.ok ? ok({ salesLink: saved.value }) : saved;
};
export const deleteSalesLink = async (ctx: Ctx, input: { id: string; expectedRevision?: number | undefined }, deps: SalesLinkDeps) => {
  const tenant = authorizeRequiredTenant(ctx, 'product:write');
  if (!tenant.ok) return tenant;
  const deleted = await deps.salesLinks.delete(tenant.value, input.id, deps.clock.nowIso(), input.expectedRevision);
  return deleted.ok ? ok({ deleted: true as const }) : deleted;
};
const buildPublicSalesLink = async (tenantId: string, salesLink: SalesLink, deps: SalesLinkDeps, selections: SalesLinkVariantSelection[] | undefined, requestedCurrency?: SupportedCurrency) => {
  if (!salesLinkAvailable(salesLink, deps.clock.nowIso())) return err(notFound('Sales link was not found'));
  const products = await validatedProducts(tenantId, salesLink, deps, requestedCurrency);
  if (!products.ok) return err(notFound('Sales link was not found'));
  const settings = await deps.tenants.findSettings(tenantId);
  const bases = products.value.products;
  const published = selections === undefined || !bases.some((base) => base.variantGroup != null) ? [] : await deps.products.listPublishedByTenant(tenantId);
  const candidates = published.filter((product) => bases.some((base) => base.variantGroup != null && base.variantGroup === product.variantGroup));
  const prices = candidates.length === 0
    ? products.value.prices
    : await deps.prices.listActiveByProducts(tenantId, [...new Set([...salesLink.productIds, ...candidates.map((product) => product.id)])]);
  const basePrices = resolveSalesLinkPrices(bases, prices, requestedCurrency);
  if (!basePrices.ok || basePrices.value[0] === undefined) return err(notFound('Sales link was not found'));
  const selectedCurrency = requestedCurrency ?? basePrices.value[0].currency;
  const siblings = (base: Product) => published.filter((candidate) => candidate.id === base.id || salesLinkVariantEligible(base, candidate, prices, selectedCurrency, settings));
  const selected = selectSalesLinkVariants(bases, selections ?? [], (base, id) => siblings(base).find((product) => product.id === id), false);
  if (!selected.ok) return selected;
  const { products: selectedProducts, appliedSelections } = selected.value;
  const selectedPrices = resolveSalesLinkPrices(selectedProducts, prices, selectedCurrency);
  if (!selectedPrices.ok) return err(notFound('Sales link was not found'));
  const stockIds = [...new Set([...selectedProducts.map((product) => product.id), ...bases.flatMap((base) => siblings(base).map((product) => product.id))])];
  const stock = await deps.stock?.listByProducts(tenantId, stockIds) ?? [];
  const stockOf = publicStockLookup(stock);
  const lines = selectedProducts.flatMap((product, index) => {
    const base = bases[index];
    const price = selectedPrices.value[index];
    const vat = resolveProductVat(product, settings);
    if (vat === null || price === undefined || base === undefined) return [];
    const vatRate = vat.kind === 'rate' ? vat.percent : 'exempt';
    return [{ baseProductId: base.id, variants: productVariants(base, siblings(base), stockOf), productId: product.id, name: product.title, coverUrl: product.coverUrl, images: product.images ?? [], type: product.type, deliveryMethod: product.deliveryMethod, compliance: toPublicCompliance(product.compliance), personalization: toPublicPersonalization(product.personalization), ...splitProductGross(price.amountCents, vatRate), vatRate, vatExemptionBasis: vat.kind === 'exempt' ? vat.basis : null, maxQuantity: purchasableLineQuantity(SINGLE_CHECKOUT_LINE_QUANTITY, stockOf(product.id)) }];
  });
  if (lines.length !== products.value.products.length) return err(notFound('Sales link was not found'));
  const available = purchasableSets(selectedProducts.map((product) => ({ productId: product.id, quantity: SINGLE_CHECKOUT_LINE_QUANTITY })), stock);
  const currencyPrices = SUPPORTED_CURRENCIES.flatMap((currency) => {
    const resolvedBases = resolveSalesLinkPrices(bases, prices, currency);
    const resolved = resolveSalesLinkPrices(selectedProducts, prices, currency);
    return resolvedBases.ok && resolved.ok ? [{ currency, totalCents: resolved.value.reduce((sum, price) => sum + price.amountCents, 0) }] : [];
  });
  const { slug, heading, description, validFrom, validTo, variantGroup, variantLabel, coverUrl } = salesLink;
  const offer = { currencies: currencyPrices.map((price) => price.currency), prices: currencyPrices, salesLink: { slug, heading, description, validFrom, validTo, variantGroup, variantLabel, coverUrl }, descriptionHtml: renderPostContent(description, 'markdown').html, lines, currency: selectedCurrency, totalCents: lines.reduce((sum, line) => sum + line.grossCents, 0), soldOut: available === 0, available };
  return ok({ offer, appliedSelections });
};

export const getPublicSalesLinkWithSelections = async (tenantId: string, slug: string, deps: SalesLinkDeps, selections: SalesLinkVariantSelection[] = [], requestedCurrency?: SupportedCurrency) => {
  const salesLink = await deps.salesLinks.findBySlug(tenantId, slug);
  return salesLink === null ? err(notFound('Sales link was not found')) : buildPublicSalesLink(tenantId, salesLink, deps, selections, requestedCurrency);
};

export const getPublicSalesLink = async (...input: Parameters<typeof getPublicSalesLinkWithSelections>) => {
  const read = await getPublicSalesLinkWithSelections(...input);
  return read.ok ? ok(read.value.offer) : read;
};

export const listPublicSalesLinks = async (tenantId: string, deps: SalesLinkDeps, preloaded?: SalesLink[]) => {
  const links = (preloaded ?? await deps.salesLinks.list(tenantId)).filter((link) => link.listed && salesLinkAvailable(link, deps.clock.nowIso()));
  const reads = await Promise.all(links.map((link) => buildPublicSalesLink(tenantId, link, deps, undefined)));
  return reads.flatMap((read, index) => {
    const link = links[index];
    if (!read.ok || link === undefined) return [];
    const { offer } = read.value;
    const { slug, heading, description, variantGroup, variantLabel, coverUrl } = offer.salesLink;
    return [{ id: link.id, slug, heading, description, variantGroup, variantLabel, coverUrl, totalCents: offer.totalCents, currency: offer.currency, soldOut: offer.soldOut, available: offer.available }];
  });
};
