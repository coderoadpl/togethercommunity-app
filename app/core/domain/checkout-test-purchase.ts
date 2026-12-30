import { z } from 'zod';

export const CHECKOUT_TEST_TOKEN_TTL_MS = 10 * 60 * 1000;
export const CHECKOUT_TEST_MARKER_TTL_MS = 60 * 60 * 1000;
export const CHECKOUT_TEST_TOKEN_RETENTION_MS = 24 * 60 * 60 * 1000;
export const CHECKOUT_TEST_TOKEN_PREFIX = 'ctt_';
export const CHECKOUT_TEST_TOKEN_FRAGMENT = 'test_purchase_token';

export const checkoutTestTokenSchema = z.string().regex(/^ctt_[A-Za-z0-9_-]{43}$/);

export const checkoutTestMarkerPayloadSchema = z.object({
  purpose: z.literal('checkout-test-marker'),
  tenantId: z.string().min(1),
  host: z.string().min(1),
  userId: z.string().min(1),
  email: z.string().email(),
  expiresAt: z.number(),
}).strict();

export type CheckoutTestMarkerPayload = z.infer<typeof checkoutTestMarkerPayloadSchema>;

/**
 * Over HTTPS the marker carries the `__Host-` prefix, so the browser keeps it
 * host-only: no `Domain` attribute can widen it to the account hosts.
 */
export const checkoutTestMarkerCookieName = (secure: boolean): string =>
  secure ? '__Host-together_checkout_test' : 'together_checkout_test';

export const CHECKOUT_TEST_MARKER_COOKIE_NAMES: readonly string[] = [
  checkoutTestMarkerCookieName(true),
  checkoutTestMarkerCookieName(false),
];
