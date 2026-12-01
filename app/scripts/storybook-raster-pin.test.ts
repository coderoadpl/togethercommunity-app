import { describe, expect, it } from 'vitest';

import { assertRasterPinActive, parseRasterizationFacts, rasterPinSwitch } from './storybook-raster-pin.js';

const reportedGpu = (driverBugWorkarounds: readonly string[]) => ({
  devices: [{ vendorId: 1, deviceId: 2 }],
  driverBugWorkarounds,
  featureStatus: { rasterization: 'enabled', multiple_raster_threads: true, nested: { level: 1 } },
});

describe('Storybook raster pin', () => {
  it('launches with the switch of the workaround it checks', () => {
    expect(rasterPinSwitch).toBe('--msaa_is_slow_2');
  });

  it('accepts a GPU report that lists the exact workaround', () => {
    const facts = parseRasterizationFacts(reportedGpu(['other_workaround', 'msaa_is_slow_2']));
    expect(() => { assertRasterPinActive(facts); }).not.toThrow();
    expect(facts.featureStatus).toEqual({ rasterization: 'enabled', multiple_raster_threads: true, nested: { level: 1 } });
  });

  it.each([
    ['a similar name', { driverBugWorkarounds: ['other_workaround', 'msaa_is_slow_20'] }],
    ['an empty list', { driverBugWorkarounds: [] }],
    ['no list', { featureStatus: { rasterization: 'enabled' } }],
  ])('stops when the GPU report has %s', (_case, gpu) => {
    const facts = parseRasterizationFacts(gpu);
    expect(() => { assertRasterPinActive(facts); }).toThrow('Missing GPU workaround msaa_is_slow_2');
  });

  it.each([[undefined], [null], [{ driverBugWorkarounds: 'msaa_is_slow_2' }]])('rejects a GPU report it cannot read: %j', (gpu) => {
    expect(() => parseRasterizationFacts(gpu)).toThrow();
  });
});
