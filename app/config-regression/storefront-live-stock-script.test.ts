import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { STOREFRONT_LIVE_STOCK_SCRIPT } from '../apps/server/src/storefront-live-stock-script.js';
import { generateStorefrontLiveStockScript } from '../scripts/generate-storefront-live-stock-script.js';

describe('storefront live stock script', () => {
  it('is the build of its client module', () => {
    const committed = readFileSync(join(import.meta.dirname, '../apps/server/src/storefront-live-stock-script.ts'), 'utf8');
    expect(committed, 'Run pnpm run storefront-live-stock-script:generate').toBe(generateStorefrontLiveStockScript());
  });

  it('stays small and safe to place inline', () => {
    expect(Buffer.byteLength(STOREFRONT_LIVE_STOCK_SCRIPT)).toBeLessThan(16 * 1024);
    expect(STOREFRONT_LIVE_STOCK_SCRIPT).not.toMatch(/<\/script|<!--|\bimport\b|\beval\b|new Function|https?:/iu);
  });
});
