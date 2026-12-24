import {
  freshStorefrontOffer,
  isStorefrontLiveOffer,
  readStorefrontOffer,
  storefrontCorrections,
  storefrontHandoffRefusal,
  storefrontOfferAddress,
  type StorefrontAvailability,
  type StorefrontLiveOffer,
  type StorefrontLiveVariant,
  type StorefrontOfferAnswer,
  type StorefrontPriceTerms,
} from '#core/domain/storefront-live-offer.js';

import { isStorefrontLiveCopy, type StorefrontLiveCopy } from './storefront-live-copy.js';
import { priceLabel, quantityAboveLimitNotice, stockLabel, variantLabel } from './storefront-markup.js';

interface ShownProduct {
  section: HTMLElement;
  offer: StorefrontLiveOffer;
  copy: StorefrontLiveCopy;
  quantityLimit: string;
}

const OFFER_TIMEOUT_MS = 4000;
const SECTION = '[data-storefront-product]';

let latestRead = 0;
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

const shownProduct = (): ShownProduct | null => {
  const section = find(document, SECTION);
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
  if (stock === 'sold_out') {
    showSoldOut(shown);
    return;
  }
  const label = find(shown.section, '.stock');
  if (label !== null) label.textContent = stockLabel(stock, shown.copy);
  const input = quantityInput(shown.section);
  if (input === null) return;
  input.max = String(maxQuantity);
  if (Number(input.value) <= maxQuantity) return;
  input.value = String(maxQuantity);
  showQuantityLimit(shown, maxQuantity);
};

const servedAgain = async (): Promise<HTMLElement | null> => {
  const address = new URL(location.href);
  address.searchParams.delete('buy');
  try {
    const response = await fetch(address.pathname + address.search, { credentials: 'same-origin', cache: 'reload' });
    if (!response.ok || response.redirected) return null;
    const page = document.createElement('template');
    page.innerHTML = await response.text();
    return find(document.adoptNode(page.content), SECTION);
  } catch {
    return null;
  }
};

const showPurchaseAgain = async (section: HTMLElement): Promise<void> => {
  const next = await servedAgain();
  if (next !== null && section.isConnected && find(next, 'form.purchase') !== null) section.replaceWith(next);
};

const correct = (shown: ShownProduct, fresh: StorefrontLiveOffer): void => {
  const purchasableAgain = shown.offer.stock === 'sold_out' && fresh.stock !== 'sold_out';
  const { prices, availability, variants } = storefrontCorrections(shown.offer, fresh);
  if (prices !== null) correctPrices(shown, prices);
  if (purchasableAgain) void showPurchaseAgain(shown.section);
  else if (availability !== null) correctAvailability(shown, availability);
  variants.forEach(({ position, variant }) => { correctVariant(shown, position, variant); });
  const live = find(shown.section, '[data-live-offer]');
  if (live === null) return;
  live.dataset.liveOffer = JSON.stringify(purchasableAgain ? { ...fresh, stock: 'sold_out', maxQuantity: 0 } : fresh);
};

const readOffer = async (productId: string): Promise<StorefrontOfferAnswer> => {
  try {
    const response = await fetch(storefrontOfferAddress(productId), {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(OFFER_TIMEOUT_MS),
    });
    return response.ok ? readStorefrontOffer(await response.json(), productId) : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
};

const readAgain = async (): Promise<number | null> => {
  latestRead += 1;
  const read = latestRead;
  const shown = shownProduct();
  if (shown === null) return read;
  const answer = await readOffer(shown.offer.productId);
  if (read !== latestRead || !shown.section.isConnected) return null;
  correct(shown, freshStorefrontOffer(shown.offer, answer));
  return read;
};

const handOff = async (form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> => {
  const section = find(document, SECTION);
  const input = section === null ? null : quantityInput(section);
  const quantity = input === null ? 1 : Number(input.value);
  const reading = readAgain();
  const read = latestRead;
  handoffRead = read;
  const finished = await reading;
  if (handoffRead === read) handoffRead = null;
  if (finished === null) return;
  const shown = shownProduct();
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

document.addEventListener('storefront-product-shown', () => { void readAgain(); });
addEventListener('pageshow', (event) => { if (event.persisted) void readAgain(); });
void readAgain();
