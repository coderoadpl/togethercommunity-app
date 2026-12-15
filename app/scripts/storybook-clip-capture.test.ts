import { writeFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureScreenshot, clipBounds, stitchClips } from './storybook-clip-capture.js';

vi.mock('node:fs/promises', () => ({ writeFile: vi.fn(async () => undefined) }));

const pixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const widePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAC0lEQVQImWP4DwUAI+UH+ZI/4QQAAAAASUVORK5CYII=', 'base64');
const tallPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACZgbYnAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWP4////fwYQAQAn4gf5IaXdvwAAAABJRU5ErkJggg==', 'base64');
const decoded = (width: number, rows: number[], channels = 4) => ({
  data: Buffer.from(rows.flatMap((row) => Array.from({ length: width * channels }, () => row))),
  info: { width, height: rows.length, channels },
});
const fakePage = (width = 1, height = 3, viewportHeight = 1) => ({
  evaluate: vi.fn(async () => ({ width, height })),
  viewportSize: () => ({ width: 1, height: viewportHeight }),
  screenshot: vi.fn<Parameters<typeof captureScreenshot>[0]['screenshot']>(async () => pixelPng),
});
const options = { path: 'capture.png', fullPage: true, mask: [] };
const screenshotOptions = { animations: 'disabled', caret: 'hide', scale: 'css', mask: [] };

beforeEach(() => vi.clearAllMocks());

describe('clip bounds', () => {
  it.each([
    [6, 3, [3, 3]],
    [7, 3, [3, 3, 1]],
    [3, 3, [3]],
  ])('splits height %i by viewport %i', (height, viewportHeight, heights) => {
    expect(clipBounds(2, height, viewportHeight)).toEqual(heights.map((clipHeight, index) => ({
      x: 0, y: index * viewportHeight, width: 2, height: clipHeight,
    })));
  });

  it.each([0, -1, 1.5, Infinity])('rejects invalid dimensions %i', (value) => {
    expect(() => clipBounds(2, 3, value)).toThrow('Invalid capture dimensions');
  });
});

describe('RGBA stitching', () => {
  it('preserves rows, including a partial last clip, and the complete output size', () => {
    const pixels = stitchClips(2, 5, 2, [decoded(2, [1, 2]), decoded(2, [3, 4]), decoded(2, [5])]);
    expect(pixels).toEqual(decoded(2, [1, 2, 3, 4, 5]).data);
    expect(pixels.length).toBe(2 * 5 * 4);
  });

  it.each([
    decoded(2, [1]),
    decoded(1, [1, 2]),
    decoded(1, [1], 3),
    { data: Buffer.alloc(3), info: { width: 1, height: 1, channels: 4 } },
  ])('rejects a wrong width, height, channel count or buffer length', (clip) => {
    expect(() => stitchClips(1, 1, 1, [clip])).toThrow('Invalid clip at y=0');
  });

  it('rejects missing clips', () => {
    expect(() => stitchClips(1, 2, 1, [decoded(1, [1])])).toThrow('Expected 2 clips');
  });
});

describe('capture screenshot', () => {
  it('requests consecutive clips with the original capture options and writes one PNG', async () => {
    const page = fakePage();
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([0, 1, 2].map((y) => [{
      fullPage: true, clip: { x: 0, y, width: 1, height: 1 }, ...screenshotOptions,
    }]));
    expect(page.evaluate).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenCalledTimes(1);
    const written = vi.mocked(writeFile).mock.calls[0]?.[1];
    expect(Buffer.isBuffer(written)).toBe(true);
    if (!Buffer.isBuffer(written)) throw new Error('Missing PNG');
    expect(written.readUInt32BE(16)).toBe(1);
    expect(written.readUInt32BE(20)).toBe(3);
  });

  it.each([{ width: 2, height: 3 }, { width: 1, height: 4 }])('fails without writing or retry when page size changes to %o', async (after) => {
    const page = fakePage();
    page.evaluate.mockResolvedValueOnce({ width: 1, height: 3 }).mockResolvedValueOnce(after);
    await expect(captureScreenshot(page, options)).rejects.toThrow('Page size changed during clip capture');
    expect(page.screenshot).toHaveBeenCalledTimes(3);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('accepts a full document wider than the viewport', async () => {
    const page = fakePage(2);
    page.screenshot.mockResolvedValue(widePng);
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([0, 1, 2].map((y) => [{
      fullPage: true, clip: { x: 0, y, width: 2, height: 1 }, ...screenshotOptions,
    }]));
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('requests a shorter final clip without overlapping earlier rows', async () => {
    const page = fakePage(1, 3, 2);
    page.screenshot.mockResolvedValueOnce(tallPng).mockResolvedValueOnce(pixelPng);
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([
      [{ fullPage: true, clip: { x: 0, y: 0, width: 1, height: 2 }, ...screenshotOptions }],
      [{ fullPage: true, clip: { x: 0, y: 2, width: 1, height: 1 }, ...screenshotOptions }],
    ]);
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('fails immediately when a decoded clip is narrower than requested', async () => {
    const page = fakePage(2);
    await expect(captureScreenshot(page, options)).rejects.toThrow('expected 2x1 RGBA');
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({
      fullPage: true, clip: { x: 0, y: 0, width: 2, height: 1 }, ...screenshotOptions,
    });
  });

  it('fails immediately on a clip with the wrong height', async () => {
    const page = fakePage(1, 5, 2);
    await expect(captureScreenshot(page, options)).rejects.toThrow('expected 1x2 RGBA');
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([1, 2])('keeps the original single call for full-page height 1 within viewport height %i', async (viewportHeight) => {
    const page = fakePage(1, 1, viewportHeight);
    await captureScreenshot(page, options);
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({ path: options.path, fullPage: true, ...screenshotOptions });
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('keeps viewport-only capture unchanged without measuring the document', async () => {
    const page = fakePage();
    await captureScreenshot(page, { ...options, fullPage: false });
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({ path: options.path, fullPage: false, ...screenshotOptions });
    expect(page.evaluate).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });
});
