import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { captureScreenshot } from './visual-band-capture-candidate.js';
import { deriveTallScreens, hash, METHODS, planLoads, SCREENS, withinDeadline } from './visual-raster-experiment.js';

vi.mock('node:fs/promises', () => ({ writeFile: vi.fn(async () => undefined) }));
const source = readFileSync(join(import.meta.dirname, 'visual-raster-experiment.ts'), 'utf8');
const candidate = readFileSync(join(import.meta.dirname, 'visual-band-capture-candidate.ts'), 'utf8');
const pixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const fakePage = () => {
  const size = { width: 1, height: 2 };
  const evaluate = vi.fn<Parameters<typeof captureScreenshot>[0]['evaluate']>().mockResolvedValue(undefined)
    .mockResolvedValueOnce(size).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(size)
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(1).mockResolvedValueOnce(size)
    .mockResolvedValueOnce({ content: { x: 0, y: 0, width: 1, height: 2 }, boxes: [], background: [255, 255, 255, 255] });
  const restore = { evaluate: vi.fn(async () => undefined), dispose: vi.fn(async () => undefined) };
  return { evaluate, viewportSize: () => ({ width: 1, height: 1 }),
    evaluateHandle: vi.fn(async () => restore), screenshot: vi.fn<Parameters<typeof captureScreenshot>[0]['screenshot']>(async () => pixelPng) };
};

describe('first-band document layout measurement', () => {
  it('interleaves the four arms by load number within the first push budget', () => {
    const plan = planLoads(1);
    expect(plan).toHaveLength(224);
    for (const screen of SCREENS) for (const method of METHODS) {
      expect(plan.filter((entry) => entry.screen === screen && entry.method === method)).toHaveLength(method === 'a' ? 36 : method === 'B' ? 8 : 6);
    }
    expect(plan.slice(0, 16).every((entry) => entry.load === 1)).toBe(true);
    expect(plan.slice(16, 32).every((entry) => entry.load === 2)).toBe(true);
  });

  it('derives every tall screen from full-page routing and golden dimensions', () => {
    const tall = deriveTallScreens(join(import.meta.dirname, '../tasks/visual-goldens'));
    expect(tall).toHaveLength(33);
    expect(tall).toContain('telemetry-overview--shadcn--desktop');
    expect(planLoads(1, tall)).toHaveLength(240);
    const plan = planLoads(2, tall);
    expect(plan).toHaveLength(225);
    for (const screen of tall) expect(plan.filter((entry) => entry.screen === screen)).toHaveLength(SCREENS.some((affected) => affected === screen) ? 20 : 5);
  });

  it.each(['visual-band-capture-under-test', 'visual-band-capture-candidate'])('serializes every %s browser callback under the CI loader', (module) => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval',
      `import { captureScreenshot } from './scripts/${module}.ts'; import { readGeometry } from './scripts/visual-raster-experiment.ts'; import sharp from 'sharp'; const png = await sharp({create:{width:1,height:1,channels:4,background:'#ff0000'}}).png().toBuffer(); let shots = 0; const page = { viewportSize: () => ({width:1,height:1}), evaluate: async (callback) => {const text=callback.toString(); console.log(text); if(text.includes('Math.max')) return {width:1,height:2}; if(text.includes('window.scrollY')) return shots; return {};}, evaluateHandle: async (callback) => {console.log(callback.toString()); return {evaluate:async (run)=>{console.log(run.toString());},dispose:async()=>{}};}, screenshot:async()=>{if(shots++ === 1) throw new Error('test boundary'); return png;} }; try {await captureScreenshot(page,{path:'unused.png',fullPage:true,mask:[]});} catch(error) {if(error.message!=='test boundary') throw error;} await readGeometry(page,'lesson--shadcn--desktop');`],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('visual:paint-request');
    expect(result.stdout).toContain('documentScroll');
    expect(result.stdout).toContain('range.selectNodeContents');
    expect(result.stdout).not.toContain('__name');
  });

  it('captures band zero before freezing and leaves later screenshot options unchanged', async () => {
    vi.mocked(writeFile).mockClear();
    const page = fakePage();
    await captureScreenshot(page, { path: 'capture.png', fullPage: true, mask: [] });
    expect(page.screenshot.mock.calls).toEqual([
      [{ fullPage: true, clip: { x: 0, y: 0, width: 1, height: 1 }, animations: 'allow', caret: 'initial', scale: 'css', mask: [] }],
      [{ fullPage: false, animations: 'allow', caret: 'initial', scale: 'css', mask: [] }],
    ]);
    expect(page.screenshot.mock.invocationCallOrder[0]).toBeLessThan(page.evaluateHandle.mock.invocationCallOrder[0] ?? 0);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(candidate).toContain('assertContentBands(bounds, clips, await measureContent(page))');
    expect(candidate).not.toContain('readGeometry');
  });

  it('throws on a page-size change after band zero without freezing or another capture', async () => {
    vi.mocked(writeFile).mockClear();
    const page = fakePage();
    page.evaluate.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce({ width: 1, height: 2 })
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ width: 1, height: 3 });
    await expect(captureScreenshot(page, { path: 'capture.png', fullPage: true, mask: [] })).rejects.toThrow('Page size changed during clip capture');
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(page.evaluateHandle).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('rejects a wrong first-band height without trimming', async () => {
    const page = fakePage();
    page.viewportSize = () => ({ width: 1, height: 2 });
    page.evaluate.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce({ width: 1, height: 3 });
    await expect(captureScreenshot(page, { path: 'capture.png', fullPage: true, mask: [] })).rejects.toThrow('expected 1x2 RGBA');
    expect(page.screenshot).toHaveBeenCalledTimes(1);
  });

  it('keeps the single-viewport path untouched', async () => {
    const page = fakePage();
    page.evaluate.mockReset().mockResolvedValueOnce({ width: 1, height: 1 });
    await captureScreenshot(page, { path: 'capture.png', fullPage: true, mask: [] });
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({ path: 'capture.png', fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css', mask: [] });
    expect(page.evaluateHandle).not.toHaveBeenCalled();
  });

  it('preserves gate preparation and records every load without recapture', () => {
    expect(source).toContain('await prepareStorybookCapture(page, spec, viewport.name, port, false);');
    expect(source).toContain('assertRasterPinActive(rasterizationFacts);');
    expect(source.match(/browser = await launchStorybookBrowser\(\)/gu)).toHaveLength(1);
    expect(source).toContain('results.push(result);');
    expect(source).toContain('await recordBands(shots, result, png);');
    expect(source).toContain('midReading: planned.load % 2 === 0');
    expect(source).not.toContain('retry');
    expect(hash(Buffer.from('pixels'))).toHaveLength(64);
  });

  it('bounds a hanging load', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
