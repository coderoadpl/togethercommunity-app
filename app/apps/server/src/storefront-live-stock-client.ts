import {
  freshStorefrontOffer,
  isStorefrontLiveOffer,
  storefrontCorrections,
  storefrontHandoffRefusal,
  type StorefrontAvailability,
  type StorefrontLiveOffer,
  type StorefrontLiveVariant,
  type StorefrontOfferAnswer,
  type StorefrontPriceTerms,
} from '#core/domain/storefront-live-offer.js';

import { isStorefrontLiveCopy, type StorefrontLiveCopy } from './storefront-live-copy.js';
import { offerReadLimit, readOffer } from './storefront-offer-read.js';
import { priceLabel, quantityAboveLimitNotice, stockLabel, variantLabel } from './storefront-markup.js';

interface ShownProduct {
  section: HTMLElement;
  offer: StorefrontLiveOffer;
  copy: StorefrontLiveCopy;
  quantityLimit: string;
}

const SECTION = '[data-storefront-product]';

let latestRead = 0;
let latestNavigation = 0;
let handoffRead: number | null = null;
let confirmedForm: HTMLFormElement | null = null;

const find = (root: ParentNode, selector: string): HTMLElement | null => {
  const element = root.querySelector(selector);
  return element instanceof HTMLElement ? element : null;
};

const parsed = (json: string | undefined): unknown => {
  try {
    return JSON.parse(json ?? '');
  } catch {
    return null;
  }
};

const productOf = (page: ParentNode): ShownProduct | null => {
  const section = find(page, SECTION);
  const live = section === null ? null : find(section, '[data-live-offer]');
  const offer = parsed(live?.dataset.liveOffer);
  const copy = parsed(live?.dataset.liveCopy);
  return section !== null && isStorefrontLiveOffer(offer) && isStorefrontLiveCopy(copy)
    ? { section, offer, copy, quantityLimit: live?.dataset.quantityLimit ?? '' }
    : null;
};

const quantityInput = (section: HTMLElement): HTMLInputElement | null => {
  const input = section.querySelector('input[name="quantity"]');
  return input instanceof HTMLInputElement ? input : null;
};

const enteredQuantity = (): number => {
  const section = find(document, SECTION);
  const input = section === null ? null : quantityInput(section);
  return input === null ? 1 : Number(input.value);
};

const paragraph = (text: string): HTMLParagraphElement => {
  const element = document.createElement('p');
  element.textContent = text;
  return element;
};

const correctPrices = ({ section, offer, copy }: ShownProduct, prices: readonly StorefrontPriceTerms[]): void => {
  const lead = find(section, '.offer-terms .price');
  const [leadLabel, ...otherLabels] = prices.map((price) =>
    priceLabel({ ...price, from: false }, copy, document.documentElement.lang === 'pl' ? 'pl' : 'en'));
  if (lead === null || leadLabel === undefined) return;
  lead.textContent = leadLabel;
  offer.prices.slice(1).forEach(() => { lead.nextElementSibling?.remove(); });
  lead.after(...otherLabels.map(paragraph));
};

const correctVariant = ({ section, copy }: ShownProduct, position: number, variant: StorefrontLiveVariant): void => {
  const link = section.querySelectorAll('a[data-variant]')[position];
  if (link === undefined) return;
  link.textContent = variantLabel(variant, copy);
  link.classList.toggle('sold-out', variant.soldOut);
};

const removeNotice = (form: HTMLElement): void => {
  if (form.previousElementSibling?.classList.contains('notice') === true) form.previousElementSibling.remove();
};

const showSoldOut = ({ section, copy }: ShownProduct): void => {
  find(section, '.stock')?.remove();
  const form = find(section, 'form.purchase');
  if (form === null) return;
  const hadFocus = form.contains(document.activeElement);
  removeNotice(form);
  const label = paragraph(copy.stockSoldOut);
  label.className = 'sold-out-label';
  label.dataset.testid = 'storefront-product-sold-out';
  label.setAttribute('role', 'alert');
  label.tabIndex = -1;
  form.replaceWith(label);
  if (hadFocus) label.focus();
};

const showQuantityLimit = ({ section, quantityLimit }: ShownProduct, maxQuantity: number): void => {
  const form = find(section, 'form.purchase');
  if (form === null) return;
  removeNotice(form);
  const notice = paragraph(quantityAboveLimitNotice(maxQuantity, quantityLimit));
  notice.className = 'notice';
  notice.setAttribute('role', 'alert');
  form.before(notice);
};

const correctAvailability = (shown: ShownProduct, { stock, maxQuantity }: StorefrontAvailability): void => {
  const label = find(shown.section, '.stock, .sold-out-label');
  if (label !== null) label.textContent = stockLabel(stock, shown.copy);
  if (stock === 'sold_out') {
    showSoldOut(shown);
    return;
  }
  const addToCart = find(shown.section, '[data-cart-add]');
  if (addToCart !== null) addToCart.dataset.cartMax = String(maxQuantity);
  const input = quantityInput(shown.section);
  if (input === null) return;
  input.max = String(maxQuantity);
  if (Number(input.value) <= maxQuantity) return;
  input.value = String(maxQuantity);
  showQuantityLimit(shown, maxQuantity);
};

const servedAgain = async (): Promise<ShownProduct | null> => {
  const address = new URL(location.href);
  address.searchParams.delete('buy');
  try {
    const response = await fetch(address.pathname + address.search, { credentials: 'same-origin', cache: 'reload' });
    if (!response.ok || response.redirected) return null;
    const page = document.createElement('template');
    page.innerHTML = await response.text();
    return productOf(document.adoptNode(page.content));
  } catch {
    return null;
  }
};

const lacksControls = (section: HTMLElement, { stock, maxQuantity, singlePiece }: StorefrontLiveOffer): boolean =>
  stock !== 'sold_out' && (find(section, 'form.purchase') === null
    || maxQuantity > 1 && quantityInput(section) === null
    || !singlePiece && find(section, '[data-cart-add]') === null);

const purchaseButtons = (section: HTMLElement): HTMLButtonElement[] =>
  [...find(section, 'form.purchase')?.querySelectorAll('button') ?? []];

const correctCartButton = (section: HTMLElement, singlePiece: boolean): void => {
  const button = section.querySelector('[data-cart-add]');
  if (!(button instanceof HTMLButtonElement)) return;
  const hadFocus = button === document.activeElement;
  button.hidden = singlePiece;
  button.disabled = singlePiece;
  if (hadFocus && singlePiece) purchaseButtons(section)[0]?.focus();
};

const correct = (shown: ShownProduct, answer: StorefrontOfferAnswer): StorefrontLiveOffer => {
  const fresh = freshStorefrontOffer(shown.offer, answer);
  const { prices, availability, variants } = storefrontCorrections(shown.offer, fresh);
  if (prices !== null) correctPrices(shown, prices);
  if (availability !== null) correctAvailability(shown, availability);
  variants.forEach(({ position, variant }) => { correctVariant(shown, position, variant); });
  correctCartButton(shown.section, fresh.singlePiece);
  const live = find(shown.section, '[data-live-offer]');
  if (live !== null) live.dataset.liveOffer = JSON.stringify(fresh);
  return fresh;
};

const showServedControls = async (section: HTMLElement, offer: StorefrontLiveOffer, answer: StorefrontOfferAnswer): Promise<void> => {
  const read = latestRead;
  const navigation = latestNavigation;
  const next = await servedAgain();
  if (read !== latestRead || navigation !== latestNavigation || !section.isConnected) return;
  if (next?.offer.productId !== offer.productId || find(next.section, 'form.purchase') === null) return;
  if (find(section, 'form.purchase') !== null && lacksControls(next.section, offer)) return;
  const focused = purchaseButtons(section).findIndex((button) => button === document.activeElement);
  section.replaceWith(next.section);
  correct(next, answer);
  purchaseButtons(next.section)[focused]?.focus();
};

const readAgain = async (): Promise<number | null> => {
  latestRead += 1;
  const read = latestRead;
  const shown = productOf(document);
  if (shown === null) return enteredQuantity();
  const answer = await readOffer(shown.offer.productId, offerReadLimit());
  if (read !== latestRead || !shown.section.isConnected) return null;
  const quantity = enteredQuantity();
  if (answer.kind !== 'unreadable') {
    const fresh = correct(shown, answer);
    if (lacksControls(shown.section, fresh)) void showServedControls(shown.section, fresh, answer);
  }
  return quantity;
};

const handOff = async (form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> => {
  const quantity = enteredQuantity();
  const navigation = latestNavigation;
  const reading = readAgain();
  const read = latestRead;
  handoffRead = read;
  const quantityAfterRead = await reading;
  if (handoffRead === read) handoffRead = null;
  if (quantityAfterRead !== quantity || navigation !== latestNavigation) return;
  const shown = productOf(document);
  if (shown !== null && storefrontHandoffRefusal(shown.offer, quantity) !== null) return;
  confirmedForm = form;
  form.requestSubmit(submitter);
  confirmedForm = null;
};

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches(`${SECTION} form.purchase`) || form === confirmedForm) return;
  event.preventDefault();
  if (handoffRead !== null && handoffRead === latestRead) return;
  void handOff(form, event.submitter);
});

document.addEventListener('storefront-product-loading', () => { latestNavigation += 1; });
document.addEventListener('storefront-product-shown', () => { void readAgain(); });
addEventListener('pageshow', (event) => { if (event.persisted) void readAgain(); });
void readAgain();
