import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { STOREFRONT_CART_SCRIPT } from '../apps/server/src/storefront-cart-script.js';
import { generateStorefrontCartScript } from '../scripts/generate-storefront-cart-script.js';

describe('storefront cart script', () => {
  it('matches the client module it is generated from', () => {
    const committed = readFileSync(join(import.meta.dirname, '../apps/server/src/storefront-cart-script.ts'), 'utf8');
    expect(committed, 'Run pnpm run storefront-cart-script:generate').toBe(generateStorefrontCartScript());
  });

  it('stays small and free of anything that could end its inline element or load other code', () => {
    expect(Buffer.byteLength(STOREFRONT_CART_SCRIPT)).toBeLessThan(12 * 1024);
    expect(STOREFRONT_CART_SCRIPT).not.toMatch(/<\/script|<!--|\bimport\b|\beval\b|new Function|https?:/iu);
  });
});
