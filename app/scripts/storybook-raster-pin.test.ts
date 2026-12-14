import { describe, expect, it } from 'vitest';

import { assertRasterPinActive, parseRasterizationFacts, rasterPinSwitch } from './storybook-raster-pin.js';

describe('Storybook raster pin', () => {
  it('launches with GPU acceleration disabled', () => {
    expect(rasterPinSwitch).toBe('--disable-gpu');
  });

  it('accepts software rasterization and software compositing independently of driver workarounds', () => {
    const featureStatus = { rasterization: 'disabled_software', gpu_compositing: 'disabled_software', multiple_raster_threads: true, nested: { level: 1 } };
    for (const driverBugWorkarounds of [[], ['other_workaround']]) {
      const facts = parseRasterizationFacts({ devices: [{ vendorId: 1, deviceId: 2 }], driverBugWorkarounds, featureStatus });
      expect(() => { assertRasterPinActive(facts); }).not.toThrow();
      expect(facts.featureStatus).toEqual(featureStatus);
      expect(facts.driverBugWorkarounds).toEqual(driverBugWorkarounds);
    }
  });

  it.each([
    ['GPU rasterization', { rasterization: 'enabled', gpu_compositing: 'disabled_software' }, '"enabled"', '"disabled_software"'],
    ['GPU compositing', { rasterization: 'disabled_software', gpu_compositing: 'enabled' }, '"disabled_software"', '"enabled"'],
    ['a similar rasterization status', { rasterization: 'disabled_software_x', gpu_compositing: 'disabled_software' }, '"disabled_software_x"', '"disabled_software"'],
    ['a similar compositing status', { rasterization: 'disabled_software', gpu_compositing: 'disabled_software_x' }, '"disabled_software"', '"disabled_software_x"'],
    ['no rasterization status', { gpu_compositing: 'disabled_software' }, 'undefined', '"disabled_software"'],
    ['no compositing status', { rasterization: 'disabled_software' }, '"disabled_software"', 'undefined'],
    ['no status keys', {}, 'undefined', 'undefined'],
    ['a null feature status', null, 'undefined', 'undefined'],
  ])('stops when the GPU report has %s', (_case, featureStatus, rasterization, gpuCompositing) => {
    const facts = parseRasterizationFacts({ featureStatus });
    expect(() => { assertRasterPinActive(facts); }).toThrow(`Expected rasterization="disabled_software" and gpu_compositing="disabled_software"; reported rasterization=${rasterization}, gpu_compositing=${gpuCompositing}.`);
  });

  it.each([[undefined], [null], [{ driverBugWorkarounds: 'not-an-array' }]])('rejects a GPU report it cannot read: %j', (gpu) => {
    expect(() => parseRasterizationFacts(gpu)).toThrow();
  });
});
