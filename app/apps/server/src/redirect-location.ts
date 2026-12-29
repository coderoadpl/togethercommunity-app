import { encodedForLocation, locationSafeAddress } from '#adapters/auth/callback-address.js';

const BEYOND_LATIN_1 = /[^\0-\xff]/u;
const ESCAPE_ENCODED_AGAIN = /%25(?=[\da-f]{2})/giu;
const SENDABLE_UNCHANGED = /^[\t -~]*$/u;

// Hono's c.redirect applies encodeURI to an address with a character beyond Latin-1, so applying it here keeps those answers identical.
const encodedLikeHono = (address: string): string =>
  BEYOND_LATIN_1.test(address) ? encodeURI(address).replace(ESCAPE_ENCODED_AGAIN, '%') : address;

const isAddress = (location: string): boolean => location.startsWith('/') || URL.canParse(location);

export const redirectLocation = (address: string): string => {
  const location = encodedLikeHono(address);
  return SENDABLE_UNCHANGED.test(location) && isAddress(location)
    ? location
    : encodedForLocation(locationSafeAddress(address));
};
