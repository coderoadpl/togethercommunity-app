import { describe, expect, it } from 'vitest';

import { isRasterPinActive, rasterPinSwitch } from './storybook-raster-pin.js';

describe('Storybook raster pin', () => {
  it('pins the launch switch and recognises the exact reported workaround', () => {
    expect(rasterPinSwitch).toBe('--msaa_is_slow_2');
    expect(isRasterPinActive(['other_workaround', 'msaa_is_slow_2'])).toBe(true);
  });

  it('rejects a list without the exact workaround', () => {
    expect(isRasterPinActive(['other_workaround', 'msaa_is_slow_20'])).toBe(false);
  });

  it('rejects an empty list', () => {
    expect(isRasterPinActive([])).toBe(false);
  });
});
