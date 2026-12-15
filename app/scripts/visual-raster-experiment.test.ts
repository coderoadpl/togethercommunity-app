import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hash, LOADS_PER_METHOD, METHODS, planLoads, SCREENS, VARIANTS, withinDeadline } from './visual-raster-experiment.js';

const source = readFileSync(join(import.meta.dirname, 'visual-raster-experiment.ts'), 'utf8');

describe('alternating reference and band measurement', () => {
  it('balances 30 loads per primary method before the isolated variants', () => {
    expect(LOADS_PER_METHOD).toBe(30);
    const plan = planLoads();
    expect(plan).toHaveLength(264);
    for (const screen of SCREENS) for (const method of METHODS) {
      expect(plan.filter((entry) => entry.screen === screen && entry.method === method)).toHaveLength(30);
    }
    expect(plan.slice(0, 240).every((entry) => METHODS.some((method) => method === entry.method))).toBe(true);
    expect(plan.slice(240)).toHaveLength(SCREENS.length * VARIANTS.length);
    for (let index = 0; index < 60; index++) {
      expect(planLoads(0)[index * 4]?.method).not.toBe(planLoads(1)[index * 4]?.method);
    }
  });

  it('serializes every band browser callback without host-only transform helpers under the CI loader', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval',
      "import { captureScreenshot } from './scripts/visual-band-capture-under-test.ts'; let calls = 0; const page = { viewportSize: () => ({width: 4, height: 2}), evaluate: async (callback) => { console.log(callback.toString()); calls++; if (calls === 1) return {width: 4, height: 4}; if (calls === 4) return 0; return {}; }, evaluateHandle: async (callback) => { console.log(callback.toString()); return {evaluate: async (run) => { console.log(run.toString()); }, dispose: async () => {}}; }, screenshot: async () => {throw new Error('test boundary');} }; try { await captureScreenshot(page, {path: 'unused.png', fullPage: true, mask: []}); } catch (error) {if (error.message !== 'test boundary') throw error;}"],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('visual:paint-request');
    expect(result.stdout).toContain('documentScroll');
    expect(result.stdout).not.toContain('__name');
  });

  it('preserves gate preparation and records all loads without recapture', () => {
    expect(source).toContain('await prepareStorybookCapture(page, spec, viewport.name, port, false);');
    expect(source).toContain('assertRasterPinActive(rasterizationFacts);');
    expect(source.match(/browser = await launchStorybookBrowser\(\)/gu)).toHaveLength(1);
    expect(source).toContain('results.push(result);');
    expect(source).toContain('await recordBands(shots, result, png);');
    expect(source).not.toContain('retry');
    expect(hash(Buffer.from('pixels'))).toHaveLength(64);
  });

  it('bounds a hanging load', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
