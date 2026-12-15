import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clipBounds } from './storybook-clip-capture.js';
import { VIEWPORTS } from './visual-screen-inventory.js';
import { ARMS, creatorReplay, hash, planIterations, SCREENS, uniformContentBackground, withinDeadline } from './visual-raster-experiment.js';

const source = readFileSync(join(import.meta.dirname, 'visual-raster-experiment.ts'), 'utf8');

describe('gate replay capture candidate measurement', () => {
  it('plans every arm, mode, screen and iteration once with no amplified full-page control', () => {
    const plan = planIterations(ARMS, 10, 5);
    expect(plan).toHaveLength(130);
    expect(new Set(plan.map(({ arm, mode, screen, iteration }) => `${arm}/${mode}/${screen}/${iteration}`)).size).toBe(130);
    for (const screen of SCREENS) for (const arm of ARMS) {
      expect(plan.filter((entry) => entry.screen === screen && entry.arm === arm)).toHaveLength(arm === 'K' ? 5 : 20);
    }
    expect(plan.filter((entry) => entry.arm === 'K').every((entry) => entry.mode === 'faithful')).toBe(true);
  });

  it('replays the entire creator group through telemetry, including the three final page predecessors', () => {
    for (const viewport of VIEWPORTS.filter((viewport) => viewport.scope === 'all')) {
      const replay = creatorReplay(viewport);
      expect(replay.length).toBeGreaterThan(30);
      expect(replay.map((spec) => spec.name).slice(-4)).toEqual(['panel-course', 'member-detail', 'member-email-timeline', 'telemetry-overview']);
      expect(replay.every((spec) => spec.auth === 'creator')).toBe(true);
      expect(replay.some((spec) => spec.name === 'panel-sales-grid')).toBe(false);
    }
  });

  it('serializes the geometry callback without host-only transform helpers under the CI loader', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval',
      "import { measureGeometry } from './scripts/visual-raster-experiment.ts'; await measureGeometry({ evaluate: async (callback) => { console.log(callback.toString()); } });"],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('telemetry-overview');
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

  it('uses the shipped capture unchanged, records all results and moves comparison offline', () => {
    expect(source).toContain("import { captureScreenshot, clipBounds, stitchClips } from './storybook-clip-capture.js';");
    expect(source).toContain('await prepareStorybookCapture(capture.page, spec, viewport.name, port, false);');
    expect(source).toContain('assertRasterPinActive(facts);');
    expect(source).toContain('browser = await launchStorybookBrowser();');
    expect(source).toContain('results.push(result);');
    expect(source).toContain('await recordBands(bands, result, result.geometry, output)');
    expect(source).toContain('await createVisualCapture(browser, viewport)');
    expect(source).not.toContain('comparePng');
    expect(source).not.toContain('visual-png-compare');
    expect(source).not.toContain('retry');
    expect(hash(Buffer.from('pixels'))).toHaveLength(64);
  });

  it('bounds a hanging iteration without capturing again', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
