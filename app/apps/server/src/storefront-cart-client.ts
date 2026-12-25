import {
  addStorefrontCartLine,
  changeStorefrontCartQuantity,
  readStoredStorefrontCart,
  removeStorefrontCartLine,
  storedStorefrontCart,
  storefrontCartAddress,
  storefrontCartReturn,
  STOREFRONT_CART_HANDOFF_STORAGE_KEY,
  STOREFRONT_CART_PATH,
  STOREFRONT_CART_STORAGE_KEY,
  type StorefrontCartChange,
  type StorefrontCartLine,
  type StorefrontCartRefusal,
  type StorefrontCartReturn,
} from '#core/domain/storefront-cart-lines.js';

export type StorefrontCartMessage = StorefrontCartRefusal | StorefrontCartReturn | 'added' | 'load_failed' | 'storage_refused' | 'other_address';

const MOVED_TO_CART_ORIGIN = '#cart-origin';

const find = (root: ParentNode, selector: string): HTMLElement | null => {
  const element = root.querySelector(selector);
  return element instanceof HTMLElement ? element : null;
};

const cartSection = (root: ParentNode): HTMLElement | null => find(root, '[data-storefront-cart]');

const hideNotice = (): void => {
  const notice = find(document, '[data-cart-notice]');
  if (notice !== null) notice.hidden = true;
};

const tell = (message: StorefrontCartMessage, maxQuantity = ''): void => {
  const notice = find(document, '[data-cart-notice]');
  if (notice === null) return;
  notice.textContent = (notice.getAttribute(`data-${message}`) ?? '').replace('{max}', () => maxQuantity);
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

const markHandoff = (handoffId: string): void => {
  try {
    localStorage.setItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY, handoffId);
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
  const response = await fetch(storefrontCartAddress(lines), { credentials: 'same-origin' });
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
let editingQuantity = false;
let replacementHeld = false;

const refreshCart = async (): Promise<void> => {
  const shown = cartSection(document);
  if (shown === null) return;
  latestRequest += 1;
  replacementHeld = false;
  const request = latestRequest;
  const lines = readCart() ?? [];
  if (lines.length === 0 && shown.dataset.cartLines === '') {
    shown.hidden = false;
    return;
  }
  const controlBefore = focusedControl();
  delete shown.dataset.cartLines;
  find(shown, '[data-cart-checkout]')?.removeAttribute('href');
  const next = await loadCartSection(lines).catch(() => null);
  if (request !== latestRequest) return;
  if (next === null) {
    tell('load_failed');
    return;
  }
  replacementHeld = editingQuantity;
  if (replacementHeld) return;
  const control = focusedControl() ?? (document.activeElement === document.body ? controlBefore : null);
  next.hidden = false;
  shown.replaceWith(document.adoptNode(next));
  if (control !== null) focusControl(control);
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

const finishEdit = (): void => {
  editingQuantity = false;
  if (replacementHeld) void refreshCart();
};

const removeProduct = (productId: string): void => {
  const lines = removeStorefrontCartLine(readCart() ?? [], productId);
  if (applyChange({ kind: 'changed', lines }, '')) void refreshCart();
};

const settleReturn = (): void => {
  const outcome = storefrontCartReturn(location.search, takeHandoffMarker());
  if (outcome === null) return;
  history.replaceState(null, '', STOREFRONT_CART_PATH);
  if (outcome === 'paid_without_handoff' && readCart()?.length === 0) return;
  tell(outcome === 'paid' && !saveCart([]) ? 'storage_refused' : outcome);
};

const followedHandoff = (event: Event): string | null => {
  const link = event.target instanceof Element ? event.target.closest('[data-cart-checkout][href]') : null;
  return link instanceof HTMLElement ? link.dataset.cartHandoff ?? null : null;
};

const quantityField = ({ target }: Event): HTMLInputElement | null =>
  target instanceof HTMLInputElement && target.dataset.cartQuantity !== undefined ? target : null;

const listenToControls = (): void => {
  document.addEventListener('auxclick', (event) => {
    const handoffId = event.button === 1 ? followedHandoff(event) : null;
    if (handoffId !== null) markHandoff(handoffId);
  });
  document.addEventListener('click', (event) => {
    const handoffId = followedHandoff(event);
    if (handoffId !== null) {
      markHandoff(handoffId);
      return;
    }
    const control = event.target instanceof Element ? event.target.closest('[data-cart-add], [data-cart-remove]') : null;
    if (!(control instanceof HTMLElement)) return;
    if (control.dataset.cartRemove === undefined) addProduct(control);
    else removeProduct(control.dataset.cartRemove);
  });
  document.addEventListener('input', (event) => {
    editingQuantity = quantityField(event) !== null;
  });
  document.addEventListener('change', (event) => {
    const field = quantityField(event);
    if (field !== null) changeQuantity(field);
    finishEdit();
  });
  document.addEventListener('focusout', (event) => {
    if (document.activeElement !== event.target) finishEdit();
  });
};

const showStoredCart = (): void => {
  settleReturn();
  void refreshCart();
  addEventListener('storage', (event) => {
    if (event.key === STOREFRONT_CART_STORAGE_KEY || event.key === null) void refreshCart();
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    settleReturn();
    void refreshCart();
  });
};

const start = (): void => {
  document.documentElement.dataset.scripts = '';
  listenToControls();
  if (cartSection(document) !== null) showStoredCart();
};

const refuseCartAtThisAddress = (): void => {
  const refuse = () => tell('other_address');
  refuse();
  const main = find(document, 'main');
  if (main !== null) new MutationObserver(refuse).observe(main, { childList: true });
};

const cartOrigin = find(document, '[data-shop-origin]')?.dataset.shopOrigin;
const address = `${location.pathname}${location.search}`;
const alreadyMoved = location.hash === MOVED_TO_CART_ORIGIN;

const noteFirstMove = (): boolean => {
  const note = `${MOVED_TO_CART_ORIGIN}${address}`;
  try {
    const first = sessionStorage.getItem(note) === null;
    sessionStorage.setItem(note, '1');
    return first;
  } catch {
    return false;
  }
};

if (cartOrigin === location.origin) {
  if (alreadyMoved) history.replaceState(null, '', address);
  start();
} else if (cartOrigin !== undefined) {
  if (!alreadyMoved && noteFirstMove()) location.replace(`${cartOrigin}${address}${MOVED_TO_CART_ORIGIN}`);
  else refuseCartAtThisAddress();
}
