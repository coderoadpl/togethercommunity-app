import type { Language, ResponsiblePerson } from '#core/domain/index.js';
import { STOREFRONT_CART_PATH } from '#core/domain/storefront-cart-lines.js';
import { storefrontImageSource } from '#core/domain/storefront-image.js';
import {
  storefrontShownOffer,
  type StorefrontDelivery,
  type StorefrontDeliveryRate,
  type StorefrontProduct,
  type StorefrontProductSafety,
  type StorefrontQuantityRefusal,
} from '#core/domain/storefront-product.js';
import { sameHostAssetPath } from '#core/domain/storefront-shell.js';
import { storefrontProductPath } from '#core/domain/surface-path.js';
import { webAddress } from '#core/domain/web-address.js';

import type { StorefrontMessages } from './storefront-copy.en.js';
import { cartNotice } from './storefront-cart-page.js';
import { storefrontLiveCopy } from './storefront-live-copy.js';
import { escapeHtml, priceLabel, quantityAboveLimitNotice, stockLabel, variantLabel } from './storefront-markup.js';

export interface StorefrontProductPage {
  kind: 'product';
  product: StorefrontProduct;
  host: string;
  cartOrigin: string;
  quantity: number;
  quantityRefusal: StorefrontQuantityRefusal | null;
}

export const PRODUCT_PAGE_STYLES = `
.product-page { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px 48px; align-items: start; }
.product-page.without-gallery { grid-template-columns: minmax(0, 1fr); }
.gallery { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
.gallery li { aspect-ratio: 1; overflow: hidden; background: var(--border); border-radius: 8px; }
.gallery li:first-child { grid-column: 1 / -1; aspect-ratio: 4 / 3; border-radius: 12px; }
.gallery img { display: block; width: 100%; height: 100%; object-fit: cover; }
.product-details { display: grid; gap: 20px; }
.product-details h1, .product-details p, .product-details h2 { margin: 0; overflow-wrap: anywhere; }
.product-details h2 { margin-bottom: 8px; font-size: 18px; line-height: 1.3; }
.offer-terms { display: grid; gap: 4px; }
.offer-terms .price { font-size: 24px; line-height: 1.3; }
.note { color: var(--muted); font-size: 14px; }
.variants { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
.variants a { display: block; padding: 8px 14px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; text-decoration: none; overflow-wrap: anywhere; }
.variants a:hover { border-color: var(--text); }
.variants a[aria-current] { border-color: var(--text); box-shadow: inset 0 0 0 1px var(--text); font-weight: 700; }
.variants a.sold-out { color: var(--muted); }
.purchase { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
.purchase label { display: grid; gap: 4px; font-size: 14px; }
.purchase input { width: 96px; height: 48px; padding: 0 12px; color: var(--text); background: var(--surface); border: 1px solid var(--muted); border-radius: 8px; font: inherit; font-size: 16px; }
.purchase button { min-width: 180px; height: 48px; padding: 0 24px; color: var(--surface); background: var(--text); border: 0; border-radius: 8px; font: inherit; font-weight: 700; cursor: pointer; }
.purchase button.secondary { color: var(--text); background: var(--surface); border: 1px solid var(--text); }
html:not([data-scripts]) .needs-scripts { display: none; }
.sold-out-label { justify-self: start; padding: 8px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); font-weight: 700; }
.notice { padding: 12px 16px; border: 1px solid var(--text); border-radius: 8px; background: var(--surface); }
.rich-text { overflow-wrap: anywhere; }
.rich-text > :first-child { margin-top: 0; }
.rich-text > :last-child { margin-bottom: 0; }
.rich-text pre { overflow-x: auto; }
.product-details .rich-text p { margin: 0 0 12px; }
.facts { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; overflow-wrap: anywhere; }
@media (max-width: 760px) {
  .product-page { grid-template-columns: minmax(0, 1fr); }
  .purchase button { flex: 1; }
}
`;

const servedImages = ({ product, host }: StorefrontProductPage) => product.images.flatMap((image, position) => {
  const source = storefrontImageSource({ kind: 'product_page', productId: product.id, position }, sameHostAssetPath(image.url, host));
  return source === null ? [] : [{ source, alt: image.alt, position }];
});

export const productPreviewImage = (page: StorefrontProductPage): string | null => servedImages(page)[0]?.source ?? null;

const gallery = (page: StorefrontProductPage, copy: StorefrontMessages): string => {
  const items = servedImages(page).map(({ position, source, ...image }) => {
    const alt = image.alt === ''
      ? copy.productImage.replace('{title}', () => page.product.title).replace(/\{number\}$/u, () => String(position + 1))
      : image.alt;
    return `<li><img src="${escapeHtml(source)}" alt="${escapeHtml(alt)}"></li>`;
  });
  return items.length === 0 ? '' : `<ul class="gallery" data-testid="storefront-product-gallery">${items.join('')}</ul>`;
};

const vatNote = (vat: StorefrontProduct['vat'], copy: StorefrontMessages): string => {
  if (vat === null) return '';
  const rate = copy.vatRate.replace('{rate}', () => vat.rate === 'exempt' ? copy.vatExempt : `${String(vat.rate)}%`);
  return `<p class="note" data-testid="storefront-product-vat">${escapeHtml(vat.exemptionBasis === null ? rate : `${rate} · ${vat.exemptionBasis}`)}</p>`;
};

const offerTerms = (product: StorefrontProduct, copy: StorefrontMessages, language: Language): string => {
  const otherPrices = product.otherPrices.map((price) => `<p>${escapeHtml(priceLabel(price, copy, language))}</p>`).join('');
  const stock = product.stock === 'sold_out' ? '' : `<p class="stock">${escapeHtml(stockLabel(product.stock, copy))}</p>`;
  return `<div class="offer-terms"><p class="price" data-testid="storefront-product-price">${
    escapeHtml(priceLabel(product.price, copy, language))
  }</p>${otherPrices}${vatNote(product.vat, copy)}${stock}</div>`;
};

const variantLinks = (page: StorefrontProductPage, copy: StorefrontMessages): string => {
  const { product, quantity } = page;
  if (product.variants.length === 0) return '';
  const query = quantity > 1 ? `?quantity=${String(quantity)}` : '';
  const links = product.variants.map((variant) => {
    return `<li><a href="${escapeHtml(`${storefrontProductPath(variant.slug)}${query}`)}" data-variant${variant.current ? ' aria-current="page"' : ''}${
      variant.soldOut ? ' class="sold-out"' : ''
    }>${escapeHtml(variantLabel(variant, copy))}</a></li>`;
  }).join('');
  return `<nav aria-label="${escapeHtml(copy.variants)}"><h2>${escapeHtml(copy.variants)}</h2><ul class="variants" data-testid="storefront-product-variants">${links}</ul></nav>`;
};

const addToCart = (product: StorefrontProduct, copy: StorefrontMessages): string => product.cartable
  ? `<button type="button" class="secondary needs-scripts" data-cart-add="${escapeHtml(product.id)}" data-cart-max="${String(product.maxQuantity)}" data-testid="storefront-add-to-cart">${escapeHtml(copy.addToCart)}</button>`
  : '';

const cartFeedback = (product: StorefrontProduct, copy: StorefrontMessages): string => product.cartable
  ? `${cartNotice(copy)}<p class="needs-scripts"><a href="${STOREFRONT_CART_PATH}">${escapeHtml(copy.viewCart)}</a></p>`
  : '';

const purchase = (page: StorefrontProductPage, copy: StorefrontMessages): string => {
  const { product, quantity, quantityRefusal } = page;
  if (product.maxQuantity < 1) return `<p class="sold-out-label" data-testid="storefront-product-sold-out">${escapeHtml(copy.stockSoldOut)}</p>`;
  const refusals: Record<StorefrontQuantityRefusal, string> = {
    above_limit: quantityAboveLimitNotice(product.maxQuantity, copy.quantityAboveLimit),
    invalid: copy.quantityInvalid,
  };
  const notice = quantityRefusal === null ? '' : `<p class="notice" role="alert">${escapeHtml(refusals[quantityRefusal])}</p>`;
  const quantityControl = product.maxQuantity === 1 ? ''
    : `<label>${escapeHtml(copy.quantity)}<input type="number" name="quantity" min="1" max="${String(product.maxQuantity)}" step="1" value="${String(quantity)}" required inputmode="numeric" autocomplete="off"></label>`;
  return `${notice}<form class="purchase" method="get" action="${escapeHtml(storefrontProductPath(product.slug))}" data-testid="storefront-product-purchase">${
    quantityControl
  }<button type="submit" name="buy" value="1">${escapeHtml(copy.buyNow)}</button>${addToCart(product, copy)}</form>${cartFeedback(product, copy)}`;
};

const deliveryDays = (estimate: { min: number; max: number }, copy: StorefrontMessages, language: Language): string => {
  if (estimate.min !== estimate.max) return copy.deliveryDaysMany.replace('{days}', () => `${String(estimate.min)}–${String(estimate.max)}`);
  const category = new Intl.PluralRules(language).select(estimate.min);
  const template = category === 'one' ? copy.deliveryDaysOne : category === 'few' ? copy.deliveryDaysFew : copy.deliveryDaysMany;
  return template.replace('{days}', () => String(estimate.min));
};

const deliveryRate = (rate: StorefrontDeliveryRate, copy: StorefrontMessages, language: Language): string => {
  const money = (amountCents: number) => priceLabel({ kind: 'one_time', interval: null, amountCents, currency: rate.currency, from: false }, copy, language);
  const terms = [
    money(rate.amountCents),
    ...(rate.freeFromCents === null || rate.amountCents === 0 ? [] : [copy.deliveryFreeFrom.replace('{price}', () => money(rate.freeFromCents ?? 0))]),
    ...(rate.estimateDays === null ? [] : [deliveryDays(rate.estimateDays, copy, language)]),
  ];
  return `<li>${escapeHtml(`${rate.label}: ${terms.join(', ')}`)}</li>`;
};

const deliverySummary = (delivery: StorefrontDelivery, copy: StorefrontMessages): string => {
  switch (delivery.kind) {
    case 'online': return copy.deliveryOnline;
    case 'pickup': return copy.deliveryPickup;
    case 'shipping': return copy.deliveryShipping;
  }
};

const deliverySection = (delivery: StorefrontDelivery, copy: StorefrontMessages, language: Language): string => {
  const rates = delivery.kind === 'shipping' ? delivery.rates.map((rate) => deliveryRate(rate, copy, language)).join('') : '';
  return `<section data-testid="storefront-product-delivery"><h2>${escapeHtml(copy.delivery)}</h2><p>${escapeHtml(deliverySummary(delivery, copy))}</p>${
    rates === '' ? '' : `<ul class="facts">${rates}</ul>`
  }</section>`;
};

const fact = (label: string, value: string): string => `<li>${escapeHtml(`${label}: ${value}`)}</li>`;

const partyFacts = (label: string, party: ResponsiblePerson, copy: StorefrontMessages): string =>
  `${fact(label, `${party.name}, ${party.address}`)}<li>${escapeHtml(copy.safetyContact)}: <a href="${escapeHtml(`mailto:${party.email}`)}">${escapeHtml(party.email)}</a></li>`;

const safetySection = (safety: StorefrontProductSafety | null, copy: StorefrontMessages): string => {
  if (safety === null) return '';
  const instructionsUrl = webAddress(safety.instructionsUrl);
  const facts = [
    partyFacts(copy.safetyManufacturer, safety.manufacturer, copy),
    safety.responsiblePerson === null ? '' : partyFacts(copy.safetyResponsiblePerson, safety.responsiblePerson, copy),
    fact(copy.safetyModel, safety.model),
    safety.batch === null ? '' : fact(copy.safetyBatch, safety.batch),
    instructionsUrl === null ? '' : `<li><a href="${escapeHtml(instructionsUrl)}" rel="noopener noreferrer">${escapeHtml(copy.safetyInstructions)}</a></li>`,
  ].join('');
  const warnings = safety.warningsHtml.trim() === '' ? '' : `<div class="rich-text">${safety.warningsHtml}</div>`;
  return `<section data-testid="storefront-product-safety"><h2>${escapeHtml(copy.safety)}</h2>${warnings}<ul class="facts">${facts}</ul></section>`;
};

const liveState = (product: StorefrontProduct, copy: StorefrontMessages): string =>
  ` data-live-offer="${escapeHtml(JSON.stringify(storefrontShownOffer(product)))}" data-live-copy="${escapeHtml(JSON.stringify(storefrontLiveCopy(copy)))}"${
    product.maxQuantity > 1 ? ` data-quantity-limit="${escapeHtml(copy.quantityAboveLimit)}"` : ''
  }`;

export const productPageMarkup = (page: StorefrontProductPage, copy: StorefrontMessages, language: Language): string => {
  const { product } = page;
  const images = gallery(page, copy);
  const description = product.descriptionHtml.trim() === '' ? ''
    : `<section data-testid="storefront-product-description"><h2>${escapeHtml(copy.description)}</h2><div class="rich-text">${product.descriptionHtml}</div></section>`;
  return `<article class="product-page${images === '' ? ' without-gallery' : ''}" data-storefront-product data-shop-origin="${escapeHtml(page.cartOrigin)}" data-testid="storefront-product">${images}<div class="product-details"${liveState(product, copy)}><h1>${
    escapeHtml(product.title)
  }</h1>${offerTerms(product, copy, language)}${variantLinks(page, copy)}${purchase(page, copy)}${description}${deliverySection(product.delivery, copy, language)}${
    safetySection(product.safety, copy)
  }</div></article>`;
};
