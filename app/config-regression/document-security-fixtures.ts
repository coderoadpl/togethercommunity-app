import { HOSTED_CART_PATH } from '#core/domain/index.js';

export const geowidget = 'https://geowidget.inpost.pl';
export const stripeOrigins = ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com', 'https://api.stripe.com'];
export const baseline = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https:; font-src 'self' data:; img-src 'self' data: https:; frame-src https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
export const extended = baseline.replace("script-src 'self'", "script-src 'self' https://www.googletagmanager.com/gtag/ https://connect.facebook.net");
export const checkoutForm = baseline
  .replace("script-src 'self'", `script-src 'self' ${geowidget} https://js.stripe.com https://*.js.stripe.com`)
  .replace("style-src 'self' 'unsafe-inline'", `style-src 'self' 'unsafe-inline' ${geowidget}`)
  .replace("connect-src 'self' https:", "connect-src 'self' https: https://api.stripe.com")
  .replace('frame-src https:', 'frame-src https: https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com');
export const securityHeaders = (policy: string) => [
  { key: 'Content-Security-Policy', value: policy },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

const cartLines = 'lines=00000000-0000-4000-8000-0000000000a1.2~00000000-0000-4000-8000-0000000000a2.1';
export const nearSuccessDocument = '/checkout/reference?status=successful';
export const cartPolicyComparisons = [
  { query: '', policy: checkoutForm },
  { query: 'status=cancelled', policy: checkoutForm },
  { query: 'code=SPRING', policy: checkoutForm },
  { query: 'status=successful', policy: checkoutForm },
  { query: 'status=success', policy: extended },
  { query: 'status=success&purchase_kind=one_time&session_id=cs_live_one', policy: extended },
].map(({ query, policy }) => {
  const suffix = query === '' ? '' : `?${query}`;
  return {
    query,
    policy,
    reference: `/checkout/reference${suffix}`,
    carts: [`${HOSTED_CART_PATH}?${cartLines}${query === '' ? '' : `&${query}`}`, `/checkout/cart${suffix}`],
  };
});
export const successDocuments = [
  '/checkout/reference?status=success',
  '/checkout/reference?status=success&session_id=cs_live_one',
  '/checkout/reference?checkout=together&status=success',
  '/offer/workbook?status=success',
  '/offer/workbook?checkout=together&status=success',
  `${HOSTED_CART_PATH}?status=success&purchase_kind=one_time&session_id=cs_live_one`,
  '/checkout/cart?status=success',
];
export const formDocuments = [
  '/checkout/reference',
  '/checkout/reference?status=cancelled',
  '/checkout/reference?code=SPRING',
  '/offer/workbook?checkout=together',
  '/offer/workbook?status=cancelled',
  '/offer/workbook?checkout=together&status=cancelled',
  `${HOSTED_CART_PATH}?${cartLines}`,
  `${HOSTED_CART_PATH}?status=cancelled&${cartLines}`,
  HOSTED_CART_PATH,
  '/checkout/cart',
  `/checkout/cart?${cartLines}`,
];
export const signedInOrSignInDocuments = [
  '/', '/index.html', '/login', '/login?status=cancelled', '/register', '/my', '/my/products', '/my?status=success',
  '/oauth/consent?request=sample', '/oauth/error?code=invalid_request',
  '/my?checkout=together', '/panel', '/panel/settings', '/panel/orders?status=cancelled', '/studio?status=success',
];
export const hostedCartFormDocuments = [
  `${HOSTED_CART_PATH}?${cartLines}`,
  `${HOSTED_CART_PATH}?${cartLines}&status=cancelled`,
  `${HOSTED_CART_PATH}?${cartLines}&status=successful`,
  HOSTED_CART_PATH,
];
export const hostedCartSuccessDocuments = [
  `${HOSTED_CART_PATH}?status=success`,
  `${HOSTED_CART_PATH}?${cartLines}&status=success&session_id=cs_live_one`,
];
