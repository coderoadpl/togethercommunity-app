import {
  addStorefrontCartLine,
  changeStorefrontCartQuantity,
  readStoredStorefrontCart,
  removeStorefrontCartLine,
  storedStorefrontCart,
  storefrontCartAddress,
  storefrontCartReturn,
  storefrontCartSoldOutProduct,
  STOREFRONT_CART_HANDOFF_MARKER,
  STOREFRONT_CART_HANDOFF_STORAGE_KEY,
  STOREFRONT_CART_PATH,
  STOREFRONT_CART_STORAGE_KEY,
  type StorefrontCartChange,
  type StorefrontCartLine,
  type StorefrontCartRefusal,
  type StorefrontCartReturn,
} from '#core/domain/storefront-cart-lines.js';
import { storefrontOfferTerms } from '#core/domain/storefront-live-offer.js';

import { offerReadLimit, readOffer } from './storefront-offer-read.js';

export type StorefrontCartMessage = StorefrontCartRefusal | StorefrontCartReturn | 'sold_out_untitled' | 'added' | 'load_failed' | 'storage_refused';

const OFFER_READS_AT_ONCE = 4;
const SECTION_TIMEOUT_MS = 10_000;

const find = (root: ParentNode, selector: string): HTMLElement | null => {
  const element = root.querySelector(selector);
  return element instanceof HTMLElement ? element : null;
};

const cartSection = (root: ParentNode): HTMLElement | null => find(root, '[data-storefront-cart]');

const hideNotice = (): void => {
  const notice = find(document, '[data-cart-notice]');
  if (notice !== null) notice.hidden = true;
};

const tell = (message: StorefrontCartMessage, detail = ''): void => {
  const notice = find(document, '[data-cart-notice]');
  if (notice === null) return;
  notice.textContent = (notice.getAttribute(`data-${message}`) ?? '').replace(/\{(?:max|title)\}/u, () => detail);
  notice.hidden = false;
};

const readCart = (): StorefrontCartLine[] | null => {
  try {
    return readStoredStorefrontCart(localStorage.getItem(STOREFRONT_CART_STORAGE_KEY));
  } catch {
    return null;
  }
};

const saveCart = (lines: readonly StorefrontCartLine[]): boolean => {
  try {
    if (lines.length === 0) localStorage.removeItem(STOREFRONT_CART_STORAGE_KEY);
    else localStorage.setItem(STOREFRONT_CART_STORAGE_KEY, storedStorefrontCart(lines));
    return true;
  } catch {
    return false;
  }
};

const markHandoff = (): void => {
  try {
    localStorage.setItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY, STOREFRONT_CART_HANDOFF_MARKER);
  } catch {
    return;
  }
};

const takeHandoffMarker = (): string | null => {
  try {
    const marker = localStorage.getItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY);
    localStorage.removeItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY);
    return marker;
  } catch {
    return null;
  }
};

const loadCartSection = async (lines: readonly StorefrontCartLine[]): Promise<HTMLElement | null> => {
  const response = await fetch(storefrontCartAddress(lines), { credentials: 'same-origin', signal: AbortSignal.timeout(SECTION_TIMEOUT_MS) });
  if (!response.ok || response.redirected) return null;
  const page = document.createElement('template');
  page.innerHTML = await response.text();
  return cartSection(page.content);
};

const focusedControl = (): string | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement.dataset.cartControl ?? null : null;

const focusControl = (control: string): void => {
  const same = [...document.querySelectorAll('[data-cart-control]')]
    .find((element) => element.getAttribute('data-cart-control') === control);
  const target = same instanceof HTMLElement ? same : find(document, '[data-cart-heading]');
  target?.focus();
};

let latestRequest = 0;

const refreshCart = async (): Promise<'shown' | 'failed' | 'outdated'> => {
  const shown = cartSection(document);
  if (shown === null) return 'failed';
  latestRequest += 1;
  const request = latestRequest;
  const lines = readCart() ?? [];
  if (lines.length === 0 && shown.dataset.cartLines === '') {
    shown.hidden = false;
    return 'shown';
  }
  const controlBefore = focusedControl();
  delete shown.dataset.cartLines;
  find(shown, '[data-cart-checkout]')?.removeAttribute('href');
  const next = await loadCartSection(lines).catch(() => null);
  if (request !== latestRequest) return 'outdated';
  if (next === null) {
    tell('load_failed');
    return 'failed';
  }
  const control = focusedControl() ?? (document.activeElement === document.body ? controlBefore : null);
  next.hidden = false;
  shown.replaceWith(document.adoptNode(next));
  if (control !== null) focusControl(control);
  return 'shown';
};

const cartLines = (): HTMLElement[] =>
  [...document.querySelectorAll('[data-cart-product]')].filter((line) => line instanceof HTMLElement);

const offersChanged = async (lines: readonly HTMLElement[], isCurrent: () => boolean): Promise<boolean> => {
  const limit = offerReadLimit();
  const waiting = [...lines];
  let changed = false;
  const readWaiting = async (): Promise<void> => {
    while (isCurrent() && !changed) {
      const line = waiting.shift();
      if (line === undefined) return;
      const answer = await readOffer(line.dataset.cartProduct ?? '', limit);
      if (answer.kind === 'unreadable') continue;
      changed ||= line.dataset.cartOffer !== (answer.kind === 'offered' ? storefrontOfferTerms(answer.product) : '');
    }
  };
  await Promise.all(Array.from({ length: OFFER_READS_AT_ONCE }, readWaiting));
  return changed;
};

const correctCart = async (): Promise<boolean> => {
  latestRequest += 1;
  const request = latestRequest;
  const isCurrent = (): boolean => request === latestRequest;
  const changed = await offersChanged(cartLines(), isCurrent);
  if (!isCurrent()) return false;
  return !changed || await refreshCart() === 'shown';
};

let handoffRequest: number | null = null;
let handoffConfirmed = false;

const handOff = async (): Promise<void> => {
  const link = find(document, '[data-cart-checkout]');
  link?.setAttribute('aria-busy', 'true');
  const correcting = correctCart();
  const request = latestRequest;
  handoffRequest = request;
  const isCurrent = await correcting;
  if (handoffRequest === request) {
    handoffRequest = null;
    link?.removeAttribute('aria-busy');
  }
  if (!isCurrent) return;
  handoffConfirmed = true;
  find(document, '[data-cart-checkout][href]')?.click();
  handoffConfirmed = false;
};

const applyChange = (change: StorefrontCartChange, maxQuantity: string): boolean => {
  if (change.kind === 'refused') {
    tell(change.refusal, maxQuantity);
    return false;
  }
  if (!saveCart(change.lines)) {
    tell('storage_refused');
    return false;
  }
  hideNotice();
  return true;
};

const addProduct = (button: HTMLElement): void => {
  const lines = readCart();
  if (lines === null) {
    tell('storage_refused');
    return;
  }
  const field = document.querySelector('[data-storefront-product] input[name="quantity"]');
  const quantity = field instanceof HTMLInputElement ? field.valueAsNumber : 1;
  const maxQuantity = button.dataset.cartMax ?? '';
  const change = addStorefrontCartLine(lines, { productId: button.dataset.cartAdd ?? '', quantity }, Number(maxQuantity));
  if (applyChange(change, maxQuantity)) tell('added');
};

const changeQuantity = (field: HTMLInputElement): void => {
  const lines = readCart() ?? [];
  const productId = field.dataset.cartQuantity ?? '';
  const change = changeStorefrontCartQuantity(lines, { productId, quantity: field.valueAsNumber }, Number(field.max));
  if (applyChange(change, field.max)) {
    void refreshCart();
    return;
  }
  const stored = lines.find((line) => line.productId === productId);
  if (stored !== undefined) field.value = String(stored.quantity);
};

const removeProduct = (productId: string): void => {
  const lines = removeStorefrontCartLine(readCart() ?? [], productId);
  if (applyChange({ kind: 'changed', lines }, '')) void refreshCart();
};

const tellStockRefusal = (productId: string): void => {
  const line = cartLines().find((candidate) => candidate.dataset.cartProduct === productId);
  if (line === undefined) return;
  const title = find(line, '.name')?.textContent ?? '';
  tell(title === '' ? 'sold_out_untitled' : 'sold_out', title);
};

const settleReturn = (): void => {
  const outcome = storefrontCartReturn(location.search, takeHandoffMarker());
  if (outcome === null) return;
  history.replaceState(null, '', STOREFRONT_CART_PATH);
  if (outcome === 'sold_out' || outcome === 'paid_without_handoff' && readCart()?.length === 0) return;
  tell(outcome === 'paid' && !saveCart([]) ? 'storage_refused' : outcome);
};

const openCart = async (): Promise<void> => {
  const soldOutProduct = storefrontCartSoldOutProduct(location.search);
  settleReturn();
  if (await refreshCart() !== 'shown') return;
  if (soldOutProduct !== null) tellStockRefusal(soldOutProduct);
  await correctCart();
};

document.documentElement.dataset.scripts = '';

const followsCheckout = (event: Event): boolean =>
  event.target instanceof Element && event.target.closest('[data-cart-checkout][href]') !== null;

const opensElsewhere = (event: MouseEvent): boolean => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

document.addEventListener('auxclick', (event) => {
  if (event.button === 1 && followsCheckout(event)) markHandoff();
});

document.addEventListener('click', (event) => {
  if (followsCheckout(event)) {
    if (handoffConfirmed || opensElsewhere(event)) {
      markHandoff();
      return;
    }
    event.preventDefault();
    if (handoffRequest !== latestRequest) void handOff();
    return;
  }
  const control = event.target instanceof Element ? event.target.closest('[data-cart-add], [data-cart-remove]') : null;
  if (!(control instanceof HTMLElement)) return;
  if (control.dataset.cartRemove === undefined) addProduct(control);
  else removeProduct(control.dataset.cartRemove);
});

document.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.dataset.cartQuantity !== undefined) changeQuantity(event.target);
});

if (cartSection(document) !== null) {
  void openCart();
  addEventListener('storage', (event) => {
    if (event.key === STOREFRONT_CART_STORAGE_KEY || event.key === null) void refreshCart();
  });
  addEventListener('pageshow', (event) => {
    if (event.persisted) void openCart();
  });
}
