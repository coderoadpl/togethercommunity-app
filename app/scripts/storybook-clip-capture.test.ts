import { writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureScreenshot, clipBounds, stitchClips } from './storybook-clip-capture.js';

vi.mock('node:fs/promises', () => ({ writeFile: vi.fn(async () => undefined) }));

type CapturePage = Parameters<typeof captureScreenshot>[0];

const pixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const decoded = (width: number, rows: number[], channels = 4) => ({
  data: Buffer.from(rows.flatMap((row) => Array.from({ length: width * channels }, () => row))),
  info: { width, height: rows.length, channels },
});
const geometry = (width: number, height: number) => ({
  content: { x: 0, y: 0, width, height }, boxes: [{ x: 0, y: 0, width, height }], background: [255, 255, 255, 255],
});
const fakePage = (width = 1, height = 3, viewportHeight = 1) => {
  const scrollTo = vi.fn<(options: ScrollToOptions) => void>();
  const scroll = { x: 7, y: 0 };
  const restore = vi.fn(() => scrollTo({ left: 7, top: 0, behavior: 'instant' }));
  const handle = { evaluate: vi.fn(async (reset: (callback: () => void) => void) => reset(restore)), dispose: vi.fn(async () => undefined) };
  const measure = vi.fn(async () => ({ width, height }));
  const content = vi.fn(async () => geometry(width, height));
  const paint = vi.fn(async () => undefined);
  const evaluate = vi.fn<CapturePage['evaluate']>().mockImplementation(async (callback, argument) => {
    const source = callback.toString();
    if (source.includes('document.body.scrollWidth')) return measure();
    if (source.includes('querySelector')) return content();
    if (source.includes('visual:paint-ready')) return paint();
    if (source.includes('window.scrollTo')) {
      if (typeof argument !== 'number') throw new Error('Missing scroll target');
      scroll.y = Math.min(argument, height - viewportHeight);
      scroll.x = 0;
      scrollTo({ left: 0, top: argument, behavior: 'instant' });
      return;
    }
    return scroll.y;
  });
  const page = {
    evaluate,
    evaluateHandle: vi.fn<Parameters<typeof captureScreenshot>[0]['evaluateHandle']>(async () => handle),
    viewportSize: () => ({ width, height: viewportHeight }),
    screenshot: vi.fn<CapturePage['screenshot']>(async () => pixelPng),
  };
  return { page, measure, content, paint, scrollTo, restore, handle };
};
const options = { path: 'capture.png', fullPage: true, mask: [] };
const screenshotOptions = { fullPage: false, animations: 'allow', caret: 'initial', scale: 'css', mask: [] };
const pngRows = (rows: number[]) => {
  const fixtures = new Map([
    ['1,2', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACZgbYnAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQI12NgBAIGJiYmJgAAPAANaqw21wAAAABJRU5ErkJggg=='],
    ['3,4', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACZgbYnAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQI12NgBgIGFhYWFgAAjAAdWZt3bAAAAABJRU5ErkJggg=='],
    ['4,5', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACZgbYnAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQI12NgAQIGVlZWVgAAtAAlkyUsqgAAAABJRU5ErkJggg=='],
    ['255', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQI12P4////fwAJ+wP90YOM8AAAAABJRU5ErkJggg=='],
    ['120', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQI12OoqKioAAAEtQHhkxjyLwAAAABJRU5ErkJggg=='],
    ['1,2,3,4,5', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAFCAYAAACEhIafAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAG0lEQVQI12NgBAIGJiBgYAYCBhYgYGBlZWUFAAI/AD3zua/bAAAAAElFTkSuQmCC'],
  ]);
  const fixture = fixtures.get(rows.join(','));
  if (!fixture) throw new Error('Missing PNG fixture');
  return Buffer.from(fixture, 'base64');
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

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
  it('scrolls each band into the real viewport, waits for paint, writes one PNG and restores scroll', async () => {
    const { page, measure, content, paint, scrollTo, restore, handle } = fakePage();
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([0, 1, 2].map(() => [screenshotOptions]));
    expect(scrollTo.mock.calls).toEqual([0, 1, 2, 0].map((top, index) => [{ left: index === 3 ? 7 : 0, top, behavior: 'instant' }]));
    expect(measure).toHaveBeenCalledTimes(2);
    expect(content).toHaveBeenCalledTimes(1);
    expect(paint).toHaveBeenCalledTimes(4);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(handle.dispose).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledTimes(1);
    const written = vi.mocked(writeFile).mock.calls[0]?.[1];
    if (!Buffer.isBuffer(written)) throw new Error('Missing PNG');
    expect(written.readUInt32BE(16)).toBe(1);
    expect(written.readUInt32BE(20)).toBe(3);
  });

  it.each([{ width: 2, height: 3 }, { width: 1, height: 4 }])('fails without writing or another capture when page size changes to %o', async (after) => {
    const { page, measure, restore } = fakePage();
    measure.mockResolvedValueOnce({ width: 1, height: 3 }).mockResolvedValueOnce(after);
    await expect(captureScreenshot(page, options)).rejects.toThrow('Page size changed during clip capture');
    expect(page.screenshot).toHaveBeenCalledTimes(3);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('rejects a document wider than the real viewport without capturing', async () => {
    const { page } = fakePage(2);
    page.viewportSize = () => ({ width: 1, height: 1 });
    await expect(captureScreenshot(page, options)).rejects.toMatchObject({ name: 'UnsupportedCaptureLayoutError' });
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it('trims only the overlap of the final viewport, preserving every row exactly once', async () => {
    const { page } = fakePage(1, 5, 2);
    page.screenshot.mockResolvedValueOnce(pngRows([1, 2])).mockResolvedValueOnce(pngRows([3, 4])).mockResolvedValueOnce(pngRows([4, 5]));
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([0, 1, 2].map(() => [screenshotOptions]));
    const written = vi.mocked(writeFile).mock.calls[0]?.[1];
    if (!Buffer.isBuffer(written)) throw new Error('Missing PNG');
    expect(written).toEqual(pngRows([1, 2, 3, 4, 5]));
  });

  it('fails and restores on a viewport screenshot with an unexpected size', async () => {
    const { page, restore } = fakePage(1, 5, 2);
    await expect(captureScreenshot(page, options)).rejects.toThrow();
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('passes the same masks to every viewport screenshot', async () => {
    const { page } = fakePage();
    const mask: Parameters<typeof captureScreenshot>[1]['mask'] = [];
    await captureScreenshot(page, { ...options, mask });
    for (const [shot] of page.screenshot.mock.calls) expect(shot?.mask).toBe(mask);
  });

  it('throws a named error with the content-less band index and y range after all captures', async () => {
    const { page, restore } = fakePage();
    page.screenshot.mockResolvedValueOnce(pixelPng).mockResolvedValueOnce(pngRows([255])).mockResolvedValueOnce(pixelPng);
    await expect(captureScreenshot(page, options)).rejects.toMatchObject({ name: 'ContentlessCaptureBandError', message: expect.stringContaining('band 1 at y=[1, 2)') });
    expect(page.screenshot).toHaveBeenCalledTimes(3);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('allows background-only bands that have no content geometry', async () => {
    const { page, content } = fakePage();
    content.mockResolvedValue({ ...geometry(1, 3), boxes: [] });
    page.screenshot.mockResolvedValue(pngRows([255]));
    await captureScreenshot(page, options);
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('does not flag a uniform colour different from the page background', async () => {
    const { page } = fakePage();
    page.screenshot.mockResolvedValue(pngRows([120]));
    await captureScreenshot(page, options);
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2])('keeps the original single call for full-page height 1 within viewport height %i', async (viewportHeight) => {
    const { page, measure } = fakePage(1, 1, viewportHeight);
    await captureScreenshot(page, options);
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({ path: options.path, fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css', mask: [] });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('keeps viewport-only capture unchanged without measuring the document', async () => {
    const { page, measure } = fakePage();
    await captureScreenshot(page, { ...options, fullPage: false });
    expect(page.screenshot).toHaveBeenCalledExactlyOnceWith({ path: options.path, fullPage: false, animations: 'disabled', caret: 'hide', scale: 'css', mask: [] });
    expect(measure).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });
});

describe('positioned capture layout', () => {
  const positionedElement = (position: string, initialY: number, naturalY: number, invalidWidth = false, original: string | null = 'color: red') => {
    const properties = new Map<string, string>();
    const setAttribute = vi.fn();
    const removeAttribute = vi.fn();
    const element = {
      tagName: 'NAV',
      style: { setProperty: vi.fn((name: string, value: string) => properties.set(name, value)) },
      getAttribute: () => properties.has('position') ? 'position: relative' : original,
      setAttribute,
      removeAttribute,
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        x: 0, y: properties.has('position') ? naturalY + Number.parseFloat(properties.get('top') ?? '0') || naturalY : initialY,
        width: invalidWidth && properties.has('position') ? 9 : 1, height: 1,
      }),
    };
    return { element, properties, position, setAttribute, removeAttribute, original };
  };

  it.each([
    { position: 'sticky', original: 'color: red' },
    { position: 'fixed', original: 'color: red' },
    { position: 'sticky', original: null },
    { position: 'fixed', original: null },
  ])('pins $position elements to their original document position and restores style=$original', async ({ position, original }) => {
    const target = positionedElement(position, 5, 20, false, original);
    vi.stubGlobal('document', { querySelectorAll: () => [target.element] });
    vi.stubGlobal('getComputedStyle', () => ({ position, zIndex: 'auto' }));
    const scrollTo = vi.fn();
    vi.stubGlobal('window', { scrollX: 2, scrollY: 3, scrollTo });
    const { page } = fakePage();
    page.evaluateHandle.mockImplementation(async (callback) => {
      const reset = callback();
      return { evaluate: async (run) => run(reset), dispose: async () => undefined };
    });
    await captureScreenshot(page, options);
    expect(target.properties.get('position')).toBe(position === 'sticky' ? 'relative' : 'absolute');
    expect(target.properties.get('top')).toBe('-15px');
    expect(target.properties.get('z-index')).toBe('0');
    if (original === null) expect(target.removeAttribute).toHaveBeenCalledExactlyOnceWith('style');
    else expect(target.setAttribute).toHaveBeenCalledExactlyOnceWith('style', original);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 2, top: 3, behavior: 'instant' });
  });

  it('rejects a positioned element whose original box cannot be preserved and restores before throwing', async () => {
    const target = positionedElement('sticky', 5, 20, true);
    vi.stubGlobal('document', { querySelectorAll: () => [target.element] });
    vi.stubGlobal('getComputedStyle', () => ({ position: 'sticky', zIndex: 'auto' }));
    vi.stubGlobal('window', { scrollX: 0, scrollY: 0, scrollTo: vi.fn() });
    const { page } = fakePage();
    page.evaluateHandle.mockImplementation(async (callback) => {
      callback();
      throw new Error('Expected layout guard');
    });
    await expect(captureScreenshot(page, options)).rejects.toMatchObject({ name: 'UnsupportedCaptureLayoutError' });
    expect(target.setAttribute).toHaveBeenCalledExactlyOnceWith('style', target.original);
    expect(page.screenshot).not.toHaveBeenCalled();
  });
});
