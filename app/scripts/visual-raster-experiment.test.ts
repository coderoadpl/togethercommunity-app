import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { summarizeCell, validateGpuState, withinDeadline } from './visual-raster-experiment.js';

const gpu = {
  driverBugWorkarounds: ['msaa_is_slow_2'],
  featureStatus: { rasterization: 'enabled' },
  devices: [{ vendorId: 1, deviceId: 1, vendorString: 'Apple', deviceString: 'Apple GPU', driverVendor: 'Apple', driverVersion: 'test' }],
  auxAttributes: { skiaBackendType: 'GraphiteDawnMetal' },
};

const golden = 'b0cc1c13446560fe086f7f4262dfe76fc64fa13dda8ea769a276aee5ac8047fb';
const alternative = '19520d63d3df70ee94fd3dfe805c9aea138e1d5967da10c77501441a751aca74';

describe('visual raster experiment', () => {
  it('rejects ignored switches, missing pins, and software control devices', () => {
    expect(validateGpuState('control', gpu).valid).toBe(true);
    expect(validateGpuState('software', gpu).valid).toBe(false);
    const software = { ...gpu, featureStatus: { rasterization: 'disabled_software' } };
    expect(validateGpuState('software', software).valid).toBe(true);
    expect(validateGpuState('control', software).valid).toBe(false);
    expect(validateGpuState('control', { ...gpu, driverBugWorkarounds: [] }).valid).toBe(false);
    expect(validateGpuState('control', { ...gpu, auxAttributes: { ...gpu.auxAttributes, glRenderer: 'SwiftShader' } }).valid).toBe(false);
    expect(validateGpuState('no-gpu', gpu).valid).toBe(false);
    expect(validateGpuState('no-gpu', { ...software, driverBugWorkarounds: [], auxAttributes: { glRenderer: 'SwiftShader' } }).valid).toBe(true);
    expect(validateGpuState('control', { ...gpu, auxAttributes: {} }).valid).toBe(false);
    expect(validateGpuState('software', { ...gpu, featureStatus: null }).valid).toBe(false);
  });

  it('counts triples, mixed launches, known hashes, and every minority coordinate', () => {
    const result = summarizeCell({
      cell: { name: 'control', flags: [], budgetMs: 100 },
      launches: [{ launch: 1, browserVersion: 'test', gpu, valid: true, reasons: [], error: null }],
      entries: [
        { launch: 1, entry: 1, milliseconds: 10, error: null },
        { launch: 1, entry: 2, milliseconds: 10, error: null },
        { launch: 1, entry: 3, milliseconds: 10, error: 'deadline' },
      ],
      samples: [golden, golden, alternative, golden, golden, golden, null].map((sha256, index) => ({
        cell: 'control', launch: 1, entry: Math.floor(index / 3) + 1, shot: index % 3 + 1,
        sha256, bytes: sha256 === null ? 0 : 100, milliseconds: index, steps: {}, error: sha256 === null ? 'deadline' : null,
      })),
    });
    expect(result).toMatchObject({ valid: true, launches: 1, entries: 3, completedEntries: 2, shots: 6, disagreeingEntries: 1, mixedLaunches: 1, majoritySha256: golden });
    expect(result.hashes).toEqual([
      { sha256: golden, count: 5, golden: true, alternative: false },
      { sha256: alternative, count: 1, golden: false, alternative: true },
    ]);
    expect(result.nonMajoritySamples).toEqual([{ launch: 1, entry: 1, shot: 3, sha256: alternative }]);
    expect(result.failedEntries).toHaveLength(1);
  });

  it('does not validate an unmeasured cell', () => {
    expect(summarizeCell({ cell: { name: 'control', flags: [], budgetMs: 1 }, launches: [], entries: [], samples: [] }).valid).toBe(false);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
