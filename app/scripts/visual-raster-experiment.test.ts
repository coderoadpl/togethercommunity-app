import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { componentScreens } from './storybook-component-screens.js';
import { ARMS, compareCapturedPng, CONTROL_PIXEL_HASHES, controlShowedSecondRendering, GATE_SEQUENCE, LOADS_PER_ARM, planLoads, SCREENS, summarizeArm, withinDeadline, type LoadResult } from './visual-raster-experiment.js';

const result = (overrides: Partial<LoadResult> = {}): LoadResult => ({
  screen: SCREENS[0], arm: 'gate', load: 1, sha256: 'aaa', pixelSha256: 'pixels',
  byteIdenticalToGolden: true, countedPixelsVsGolden: 0, comparisonReason: null, comparisonReused: false,
  failure: null, gapMilliseconds: 0, milliseconds: 10, ...overrides,
});
const source = readFileSync(join(import.meta.dirname, 'visual-raster-experiment.ts'), 'utf8');
const runtime = readFileSync(join(import.meta.dirname, 'storybook-capture-runtime.ts'), 'utf8');
const gate = readFileSync(join(import.meta.dirname, 'storybook-capture.ts'), 'utf8');

describe('shipped clip capture measurement probe', () => {
  it('plans exactly 150 distinct fresh loads across five cells without retries', () => {
    const plan = planLoads();
    expect(LOADS_PER_ARM).toBe(30);
    expect(ARMS).toEqual(['gate', 'gapped', 'control']);
    expect(SCREENS).toEqual(['telemetry-overview--shadcn--desktop', 'telemetry-overview--shadcn--mobile']);
    expect(plan).toHaveLength(150);
    expect(new Set(plan.map(({ screen, arm, load }) => `${screen}/${arm}/${String(load)}`)).size).toBe(150);
    for (const screen of SCREENS) for (const arm of ARMS) {
      expect(plan.filter((entry) => entry.screen === screen && entry.arm === arm)).toHaveLength(screen.endsWith('--mobile') && arm === 'control' ? 0 : 30);
    }
    expect(plan.slice(0, 5).map(({ arm }) => arm)).toEqual(['gate', 'gapped', 'control', 'gate', 'gapped']);
    expect(plan.slice(5, 10).map(({ arm }) => arm)).toEqual(['gapped', 'control', 'gate', 'gapped', 'gate']);
  });

  it('accounts for thrown loads and every hash without selecting a preferred image', () => {
    expect(summarizeArm(SCREENS[0], 'gate', [
      result(), result({ load: 2, sha256: 'bbb', byteIdenticalToGolden: false, countedPixelsVsGolden: 11 }),
      result({ load: 3 }), result({ load: 4, sha256: null, pixelSha256: null, byteIdenticalToGolden: false, countedPixelsVsGolden: null, failure: 'screenshot failed' }),
      result({ arm: 'gapped' }), result({ screen: SCREENS[1] }),
    ])).toEqual({ screen: SCREENS[0], arm: 'gate', loads: 4, distinctHashes: [{ sha256: 'aaa', count: 2 }, { sha256: 'bbb', count: 1 }], byteIdenticalToGolden: 2, maxCountedPixelsVsGolden: 11, failures: 1 });
    expect(summarizeArm(SCREENS[0], 'control', []).maxCountedPixelsVsGolden).toBeNull();
  });

  it('identifies the observed second rendering by decoded pixels, not PNG encoding', () => {
    expect(controlShowedSecondRendering([result({ arm: 'control', pixelSha256: CONTROL_PIXEL_HASHES.first })])).toBe(false);
    expect(controlShowedSecondRendering([result({ pixelSha256: CONTROL_PIXEL_HASHES.second })])).toBe(false);
    expect(controlShowedSecondRendering([result({ arm: 'control', pixelSha256: CONTROL_PIXEL_HASHES.second, failure: 'failed' })])).toBe(false);
    expect(controlShowedSecondRendering([result({ arm: 'control', pixelSha256: CONTROL_PIXEL_HASHES.second, sha256: 'different-encoder' })])).toBe(true);
  });

  it('imports the shipped capture and mirrors gate preparation without the diagnostic final repaint', () => {
    expect(source).toContain("import { captureScreenshot } from './storybook-clip-capture.js';");
    expect(source).not.toMatch(/captureClips|stitchClips|export const clipBounds/u);
    expect(source).toContain('await prepareStorybookCapture(page, spec, viewport.name, port, false);');
    const start = runtime.indexOf('  const id = componentStoryId(spec.name)');
    const end = runtime.indexOf('  if (!finalRepaint) return;');
    const preparation = runtime.slice(start, end).replaceAll('spec.name', 'screen').replaceAll('${port}', '${address.port}');
    let position = gate.indexOf('        try {\n          const host = spec.host');
    for (const line of preparation.split('\n').slice(1).filter((line) => line.trim().length > 0)) {
      const next = gate.indexOf(line.trim(), position);
      expect(next, line).toBeGreaterThanOrEqual(position);
      position = next + line.trim().length;
    }
    expect(gate.slice(position)).toMatch(/^\n\s+\} catch \(error\) \{ failure = String\(error\); \}\n\s+await captureScreenshot\(page,/u);
    expect(GATE_SEQUENCE.at(-1)).toContain('captureScreenshot');
    const spec = componentScreens.find((entry) => entry.name === 'telemetry-overview');
    expect(spec?.fullPage).toBe(true);
    expect(spec?.mask).toBeUndefined();
    expect(source).toContain("if (planned.arm !== 'gate') gap = await amplifyGap(page, output);");
    expect(source).toContain("if (planned.arm === 'control') {\n            await page.screenshot({ ...options, animations: 'disabled', caret: 'hide', scale: 'css' });\n          } else {\n            await captureScreenshot(page, options);");
    expect(source).toContain('const options = { path: currentPath, fullPage: true, mask: spec.mask?.(page) ?? [] };');
  });

  it('compares each written file and retains only the first PNG per distinct hash', () => {
    expect(source).toContain('result.sha256 = hash(png);');
    expect(source).toContain('result.byteIdenticalToGolden = png.equals(golden);');
    expect(source).toContain('const failure = compare({ ...options, onCompared:');
    expect(source).toContain('const comparisonKey = `${planned.screen}/${result.sha256}/${hash(golden)}`;');
    expect(source).toContain("if (existsSync(savedPath) && !png.equals(readFileSync(savedPath))) throw new Error('Different PNG bytes share a hash');");
    expect(source).toContain('if (!existsSync(savedPath)) renameSync(currentPath, savedPath);');
    expect(source).toContain('results.push(result);');
    expect(source).toContain('if (crashes.length > 0) process.exitCode = 1;');
    expect(source).not.toContain('if (!summary().targetMet)');
  });

  it('reuses only the unchanged comparator result for an identical current/golden pair', () => {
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
    expect(compareCapturedPng(cache, 'screen/changed-current/golden', options, compare).reused).toBe(false);
    expect(compare).toHaveBeenCalledTimes(3);
  });

  it('bounds a hanging load without retrying it', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
