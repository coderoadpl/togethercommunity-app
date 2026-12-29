import { readStorefrontOffer, storefrontOfferAddress, type StorefrontOfferAnswer } from '#core/domain/storefront-live-offer.js';

const OFFER_TIMEOUT_MS = 4000;

export const offerReadLimit = (): AbortSignal => AbortSignal.timeout(OFFER_TIMEOUT_MS);

export const readOffer = async (productId: string, signal: AbortSignal): Promise<StorefrontOfferAnswer> => {
  try {
    const response = await fetch(storefrontOfferAddress(productId), { credentials: 'same-origin', signal });
    return response.ok ? readStorefrontOffer(await response.json(), productId) : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
};
