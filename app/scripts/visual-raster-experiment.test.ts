import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { clipBounds } from './storybook-clip-capture.js';
import { ARMS, compareCapturedPng, hash, LOADS_PER_CELL, METHODS, planLoads, SCREENS, uniformContentBackground, withinDeadline } from './visual-raster-experiment.js';

const source = readFileSync(join(import.meta.dirname, 'visual-raster-experiment.ts'), 'utf8');

describe('five-cell rotating capture measurement', () => {
  it('retains the reference cell order and gives each method every load position across three offsets', () => {
    expect(LOADS_PER_CELL).toBe(30);
    expect(ARMS).toEqual(['gate', 'gapped', 'control']);
    const plan = planLoads();
    expect(plan).toHaveLength(150);
    expect(new Set(plan.map(({ screen, arm, load }) => `${screen}/${arm}/${load}`)).size).toBe(150);
    expect(plan.slice(0, 5).map(({ arm }) => arm)).toEqual(['gate', 'gapped', 'control', 'gate', 'gapped']);
    expect(plan.slice(5, 10).map(({ arm }) => arm)).toEqual(['gapped', 'control', 'gate', 'gapped', 'gate']);
    for (const screen of SCREENS) for (const arm of ARMS) {
      const cell = plan.filter((entry) => entry.screen === screen && entry.arm === arm);
      expect(cell).toHaveLength(screen.endsWith('--mobile') && arm === 'control' ? 0 : 30);
      if (arm !== 'control') for (const method of METHODS) expect(cell.filter((entry) => entry.method === method)).toHaveLength(10);
    }
    for (let load = 1; load <= LOADS_PER_CELL; load++) {
      expect(new Set(plan.filter((entry) => entry.load === load && entry.arm !== 'control').map((entry) => entry.method)).size).toBe(1);
      expect([0, 1, 2].map((offset) => planLoads(offset).find((entry) => entry.load === load && entry.arm === 'gate')?.method).sort()).toEqual([...METHODS].sort());
    }
    expect(plan.filter((entry) => entry.arm === 'control').every((entry) => entry.method === 'K')).toBe(true);
  });

  it('serializes the geometry and amplifier callbacks without host-only transform helpers under the CI loader', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval',
      "import { measureGeometry, readPageSignals } from './scripts/visual-raster-experiment.ts'; const page = { evaluate: async (callback) => { console.log(callback.toString()); } }; await measureGeometry(page); await readPageSignals(page);"],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('telemetry-overview');
    expect(result.stdout).toContain('clusterElements');
    expect(result.stdout).not.toContain('__name');
  });

  it('flags only an opaque page-background content column with measured content in the band', () => {
    const geometry = { width: 4, height: 6, content: { index: 0, x: 1, y: 0, width: 2, height: 6 },
      boxes: [{ index: 1, x: 1, y: 1, width: 2, height: 1 }], background: [247, 244, 239, 255], positioned: [] };
    const pixels = Buffer.from(Array.from({ length: 8 }, () => geometry.background).flat());
    pixels[0] = 0;
    expect(uniformContentBackground(pixels, 4, 2, 0, geometry)).toEqual({ contentExpected: true, uniformBackground: true });
    const content = Buffer.from(pixels);
    content[4] = 0;
    expect(uniformContentBackground(content, 4, 2, 0, geometry)).toEqual({ contentExpected: true, uniformBackground: false });
    expect(uniformContentBackground(pixels, 4, 2, 3, geometry)).toEqual({ contentExpected: false, uniformBackground: false });
  });

  it('partitions both full documents without losing the last overlapping viewport rows', () => {
    expect(clipBounds(1440, 9854, 900)).toHaveLength(11);
    expect(clipBounds(390, 14165, 844)).toHaveLength(17);
    expect(clipBounds(390, 14165, 844).at(-1)).toEqual({ x: 0, y: 13504, width: 390, height: 661 });
    expect(source).toContain('top: clip.y - visible.y');
    expect(source).toContain("fullPage: false, animations: 'allow', caret: 'initial'");
    expect(source).toContain('await waitForPaint(page);');
  });

  it('keeps one browser and reusable cell contexts, observes after capture, and preserves the full-page control', () => {
    expect(source).toContain('const key = `${planned.arm}/${planned.screen}`;');
    expect(source).toContain('captures.set(key, capture);');
    expect(source).toContain('await prepareStorybookCapture(page, spec, viewport.name, port, false);');
    expect(source).toContain('assertRasterPinActive(rasterizationFacts);');
    expect(source.match(/browser = await launchStorybookBrowser\(\)/gu)).toHaveLength(1);
    expect(source).toContain("if (planned.arm !== 'gate') gap = await amplifyGap(page, output);");
    expect(source).toContain("if (planned.arm === 'control') {\n            await page.screenshot({ ...options, animations: 'disabled', caret: 'hide', scale: 'css' });");
    expect(source).toContain('await captureScreenshot({');
    expect(source).toContain('const png = await page.screenshot(screenshotOptions);');
    expect(source.indexOf('() => measureGeometry(observedPage)')).toBeGreaterThan(source.indexOf('await captureCandidate(page, planned.method'));
    expect(source).toContain('results.push(result);');
    expect(source).toContain('await recordBands(bands, result, result.geometry, output)');
    expect(source).not.toContain('retry');
    expect(hash(Buffer.from('pixels'))).toHaveLength(64);
  });

  it('memoizes the unchanged comparator by the screen and both image hashes', () => {
    const cache = new Map();
    const options = { file: 'screen', baselinePath: 'golden.png', currentPath: 'current.png', diffPath: 'diff.png', missingBaselineReason: 'Missing golden' };
    const compare = vi.fn((options: { onCompared?: (pixels: number) => void }) => {
      options.onCompared?.(11);
      return { file: 'screen', reason: '11 px differ' };
    });
    expect(compareCapturedPng(cache, 'screen/current/golden', options, compare)).toEqual({ countedPixels: 11, reason: '11 px differ', reused: false });
    expect(compareCapturedPng(cache, 'screen/current/golden', options, compare)).toEqual({ countedPixels: 11, reason: '11 px differ', reused: true });
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compareCapturedPng(cache, 'screen/current/changed-golden', options, compare).reused).toBe(false);
    expect(compare).toHaveBeenCalledTimes(2);
    expect(source).toContain('const comparisonKey = `${planned.screen}/${result.sha256}/${hash(golden)}`;');
  });

  it('bounds a hanging load without capturing again', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
