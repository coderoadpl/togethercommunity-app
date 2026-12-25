import { CART_MAX_LINES, CART_MAX_UNITS, formatCartLinesParam, type Language } from '#core/domain/index.js';
import type { StorefrontCart, StorefrontCartItem } from '#core/domain/storefront-cart.js';
import { storefrontProductPath } from '#core/domain/surface-path.js';

import type { StorefrontCartMessage } from './storefront-cart-client.js';
import type { StorefrontMessages } from './storefront-copy.en.js';
import { escapeHtml, priceLabel } from './storefront-markup.js';

export interface StorefrontCartPage {
  kind: 'cart';
  cart: StorefrontCart;
  cartOrigin: string;
}

export const CART_PAGE_STYLES = `
.cart { display: grid; gap: 24px; }
.cart[hidden], .notice[hidden] { display: none; }
.cart-lines { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }
.cart-line { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px 24px; align-items: center; padding: 16px 20px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
.cart-line.blocked { border-color: var(--text); }
.cart-line p { margin: 0; overflow-wrap: anywhere; }
.cart-line .name { font-weight: 700; }
.cart-line .name a { color: inherit; }
.cart-line .problem { font-weight: 700; }
.cart-line label { display: grid; gap: 4px; font-size: 14px; }
.cart-line input { width: 88px; height: 44px; padding: 0 12px; color: var(--text); background: var(--surface); border: 1px solid var(--muted); border-radius: 8px; font: inherit; font-size: 16px; }
.cart-line button { height: 44px; padding: 0 16px; color: var(--text); background: var(--surface); border: 1px solid var(--muted); border-radius: 8px; font: inherit; cursor: pointer; }
.note { color: var(--muted); font-size: 14px; }
.notice { margin: 0 0 24px; padding: 12px 16px; border: 1px solid var(--text); border-radius: 8px; background: var(--surface); }
.cart .notice { margin: 0; }
.cart-summary { display: grid; justify-items: end; gap: 12px; }
.cart-summary p { margin: 0; }
.cart-summary .price { font-size: 24px; line-height: 1.3; }
.checkout { display: inline-flex; align-items: center; justify-content: center; min-width: 220px; height: 48px; padding: 0 24px; color: var(--surface); background: var(--text); border-radius: 8px; font-weight: 700; text-decoration: none; }
.checkout:not([href]) { opacity: 0.5; }
.checkout[aria-busy="true"] { opacity: 0.7; cursor: progress; }
@media (max-width: 600px) {
  .cart-line { grid-template-columns: minmax(0, 1fr) auto; }
  .cart-line .about { grid-column: 1 / -1; }
  .cart-summary { justify-items: stretch; }
}
`;

const cartMessages = (copy: StorefrontMessages): Record<StorefrontCartMessage, string> => ({
  added: copy.cartAdded,
  paid: copy.cartPaid,
  paid_without_handoff: copy.cartPaidWithoutHandoff,
  pending: copy.cartPending,
  sold_out: copy.cartStockRefusal,
  sold_out_untitled: copy.cartStockRefusalUntitled,
  load_failed: copy.cartLoadFailed,
  storage_refused: copy.cartStorageRefused,
  other_address: copy.cartOtherAddress,
  invalid_quantity: copy.cartQuantityInvalid,
  line_maximum: copy.cartLineMaximum,
  line_limit: copy.cartLineLimit.replace('{max}', () => String(CART_MAX_LINES)),
  unit_limit: copy.cartUnitLimit.replace('{max}', () => String(CART_MAX_UNITS)),
});

export const cartNotice = (copy: StorefrontMessages): string => {
  const messages = Object.entries(cartMessages(copy)).map(([message, text]) => ` data-${message}="${escapeHtml(text)}"`).join('');
  return `<p class="notice" role="status" data-cart-notice${messages} data-testid="storefront-cart-notice" hidden></p>`;
};

const money = (price: { amountCents: number; currency: string }, copy: StorefrontMessages, language: Language): string =>
  priceLabel({ kind: 'one_time', interval: null, from: false, ...price }, copy, language);

const problem = (item: StorefrontCartItem, copy: StorefrontMessages): string | null => {
  switch (item.state) {
    case 'ready': return null;
    case 'missing': return copy.cartProductMissing;
    case 'unavailable': return copy.cartProductUnavailable;
    case 'sold_out': return copy.stockSoldOut;
    case 'above_maximum': return copy.cartAboveMaximum.replace('{max}', () => String(item.maxQuantity));
  }
};

const itemTerms = (item: StorefrontCartItem, copy: StorefrontMessages, language: Language): string => {
  if (item.state !== 'ready' && item.state !== 'above_maximum') return '';
  const { quantity, unitPrice } = item;
  const each = quantity === 1 ? '' : `<p class="note">${escapeHtml(copy.cartEach.replace('{price}', () => money(unitPrice, copy, language)))}</p>`;
  return `<p class="price">${escapeHtml(money({ ...unitPrice, amountCents: unitPrice.amountCents * quantity }, copy, language))}</p>${each}`;
};

const quantityControl = (item: StorefrontCartItem, copy: StorefrontMessages): string => {
  if (item.state !== 'ready' && item.state !== 'above_maximum') return '<span></span>';
  if (item.state === 'ready' && item.maxQuantity === 1) return `<p class="note">${escapeHtml(`${copy.quantity}: ${String(item.quantity)}`)}</p>`;
  const id = escapeHtml(item.productId);
  return `<label>${escapeHtml(copy.quantity)}<input type="number" min="1" max="${String(item.maxQuantity)}" step="1" value="${String(item.quantity)}" required inputmode="numeric" autocomplete="off" aria-label="${
    escapeHtml(`${copy.quantity}: ${item.title}`)
  }" data-cart-quantity="${id}" data-cart-control="quantity:${id}"></label>`;
};

const cartLine = (item: StorefrontCartItem, index: number, copy: StorefrontMessages, language: Language): string => {
  const id = escapeHtml(item.productId);
  const name = item.state === 'missing' ? '' : `<p class="name"><a href="${escapeHtml(storefrontProductPath(item.slug))}">${escapeHtml(item.title)}</a></p>`;
  const blocked = problem(item, copy);
  const removeLabel = item.state === 'missing' ? copy.cartRemoveMissing.replace('{line}', () => String(index + 1)) : `${copy.cartRemove}: ${item.title}`;
  return `<li class="cart-line${blocked === null ? '' : ' blocked'}" data-cart-state="${item.state}" data-cart-product="${id}" data-cart-offer="${escapeHtml(item.offerTerms)}" data-testid="storefront-cart-line"><div class="about">${name}${itemTerms(item, copy, language)}${
    blocked === null ? '' : `<p class="problem">${escapeHtml(blocked)}</p>`
  }</div>${quantityControl(item, copy)}<button type="button" aria-label="${escapeHtml(removeLabel)}" data-cart-remove="${id}" data-cart-control="remove:${id}">${escapeHtml(copy.cartRemove)}</button></li>`;
};

const cartSummary = (handoff: NonNullable<StorefrontCart['handoff']>, copy: StorefrontMessages, language: Language): string => {
  if (handoff.kind === 'blocked') {
    return `<p class="notice" data-testid="storefront-cart-blocked">${escapeHtml(handoff.reason === 'lines' ? copy.cartBlockedLines : copy.cartBlockedCurrencies)}</p>`;
  }
  return `<div class="cart-summary"><p class="price" data-testid="storefront-cart-total">${
    escapeHtml(copy.cartTotal.replace('{price}', () => money(handoff.total, copy, language)))
  }</p><p class="note">${escapeHtml(copy.cartDeliveryNote)}</p><a class="checkout" href="${escapeHtml(handoff.address)}" data-cart-checkout data-cart-handoff="${escapeHtml(handoff.id)}" data-cart-control="checkout" data-testid="storefront-cart-checkout">${escapeHtml(copy.cartCheckout)}</a></div>`;
};

export const cartPageMarkup = (page: StorefrontCartPage, copy: StorefrontMessages, language: Language, cataloguePath: string): string => {
  const { items, handoff } = page.cart;
  const continueShopping = `<a href="${escapeHtml(cataloguePath)}">${escapeHtml(copy.continueShopping)}</a>`;
  const content = handoff === null
    ? `<div class="panel" data-testid="storefront-cart-empty"><p class="lead">${escapeHtml(copy.cartEmpty)}</p>${continueShopping}</div>`
    : `<ul class="cart-lines" data-testid="storefront-cart-lines">${items.map((item, index) => cartLine(item, index, copy, language)).join('')}</ul>${cartSummary(handoff, copy, language)}<p class="note">${continueShopping}</p>`;
  return `<h1 tabindex="-1" data-cart-heading>${escapeHtml(copy.cartTitle)}</h1><noscript><div class="panel" data-testid="storefront-cart-needs-scripts"><p class="lead">${
    escapeHtml(copy.cartNeedsScripts)
  }</p>${continueShopping}</div></noscript>${cartNotice(copy)}<section class="cart" aria-label="${escapeHtml(copy.cartTitle)}" data-storefront-cart data-shop-origin="${escapeHtml(page.cartOrigin)}" data-cart-lines="${
    escapeHtml(formatCartLinesParam(items))
  }" data-testid="storefront-cart" hidden>${content}</section>`;
};
