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
  const update = (reset = true) => { if (reset) restore(); };
  const handle = { evaluate: vi.fn(async (run: (callback: (reset?: boolean) => void) => void) => run(update)), dispose: vi.fn(async () => undefined) };
  const measure = vi.fn(async () => ({ width, height }));
  const content = vi.fn(async () => geometry(width, height));
  const paint = vi.fn(async () => undefined);
  const evaluate = vi.fn<CapturePage['evaluate']>().mockImplementation(async (callback, argument) => {
    const source = callback.toString();
    if (source.includes('document.body.scrollWidth')) return measure();
    if (source.includes('querySelector')) return content();
    if (source.includes('visual:paint-ready')) return paint();
    if (source.includes('window.scrollTo')) {
      const top = typeof argument === 'number' ? argument : 0;
      scroll.y = Math.min(top, height - viewportHeight);
      scroll.x = 0;
      scrollTo({ left: 0, top, behavior: 'instant' });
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
const settlingScreenshotOptions = (width: number, height: number) => ({
  ...screenshotOptions, fullPage: true, clip: { x: 0, y: 0, width, height },
});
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
  it('settles layout through the document path before freezing and captures every band through the viewport', async () => {
    const { page, measure, content, paint, scrollTo, restore, handle } = fakePage();
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([[settlingScreenshotOptions(1, 1)], [screenshotOptions], [screenshotOptions], [screenshotOptions]]);
    expect(page.screenshot.mock.invocationCallOrder[0]).toBeLessThan(page.evaluateHandle.mock.invocationCallOrder[0] ?? 0);
    expect(page.screenshot.mock.invocationCallOrder[0]).toBeLessThan(handle.evaluate.mock.invocationCallOrder[0] ?? 0);
    expect(handle.evaluate.mock.invocationCallOrder[0]).toBeLessThan(page.screenshot.mock.invocationCallOrder[1] ?? 0);
    expect(scrollTo.mock.calls).toEqual([0, 0, 1, 2, 0].map((top, index) => [{ left: index === 4 ? 7 : 0, top, behavior: 'instant' }]));
    expect(measure).toHaveBeenCalledTimes(3);
    expect(content).toHaveBeenCalledTimes(1);
    expect(paint).toHaveBeenCalledTimes(5);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(handle.dispose).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledTimes(1);
    const written = vi.mocked(writeFile).mock.calls[0]?.[1];
    if (!Buffer.isBuffer(written)) throw new Error('Missing PNG');
    expect(written.readUInt32BE(16)).toBe(1);
    expect(written.readUInt32BE(20)).toBe(3);
  });

  it('runs the beforeShot step once, after the document screenshot and before freezing and band 0', async () => {
    const { page } = fakePage();
    const beforeShot = vi.fn(async () => undefined);
    await captureScreenshot(page, { ...options, beforeShot });
    expect(beforeShot).toHaveBeenCalledTimes(1);
    const step = beforeShot.mock.invocationCallOrder[0] ?? 0;
    expect(step).toBeGreaterThan(page.screenshot.mock.invocationCallOrder[0] ?? Infinity);
    expect(step).toBeLessThan(page.evaluateHandle.mock.invocationCallOrder[0] ?? 0);
    expect(step).toBeLessThan(page.screenshot.mock.invocationCallOrder[1] ?? 0);
  });

  it.each([{ fullPage: false, height: 3 }, { fullPage: true, height: 1 }])('runs the beforeShot step before a single-call capture of %o', async ({ fullPage, height }) => {
    const { page } = fakePage(1, height);
    const beforeShot = vi.fn(async () => undefined);
    await captureScreenshot(page, { ...options, fullPage, beforeShot });
    expect(beforeShot).toHaveBeenCalledTimes(1);
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(beforeShot.mock.invocationCallOrder[0]).toBeLessThan(page.screenshot.mock.invocationCallOrder[0] ?? 0);
  });

  it('writes nothing when the beforeShot step fails', async () => {
    const { page } = fakePage();
    const beforeShot = vi.fn(async () => { throw new Error('Timeout'); });
    await expect(captureScreenshot(page, { ...options, beforeShot })).rejects.toThrow('Timeout');
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([{ width: 2, height: 3 }, { width: 1, height: 4 }])('fails after the settling screenshot without freezing or capturing a band when page size changes to %o', async (after) => {
    const { page, measure, restore } = fakePage();
    measure.mockResolvedValueOnce({ width: 1, height: 3 }).mockResolvedValueOnce(after);
    await expect(captureScreenshot(page, options)).rejects.toThrow('Page size changed during clip capture');
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(page.evaluateHandle).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('still rejects a page-size change after the bands and restores positioned elements', async () => {
    const { page, measure, restore } = fakePage();
    measure.mockResolvedValueOnce({ width: 1, height: 3 }).mockResolvedValueOnce({ width: 1, height: 3 })
      .mockResolvedValueOnce({ width: 1, height: 4 });
    await expect(captureScreenshot(page, options)).rejects.toThrow('Page size changed during clip capture');
    expect(page.screenshot).toHaveBeenCalledTimes(4);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([[2, 1], [1, 2]])('rejects a document of width %i in a viewport of width %i without capturing', async (width, viewportWidth) => {
    const { page } = fakePage(width);
    page.viewportSize = () => ({ width: viewportWidth, height: 1 });
    await expect(captureScreenshot(page, options)).rejects.toMatchObject({ name: 'UnsupportedCaptureLayoutError' });
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it('trims only the overlap of the final viewport, preserving every row exactly once', async () => {
    const { page } = fakePage(1, 5, 2);
    page.screenshot.mockResolvedValueOnce(pixelPng).mockResolvedValueOnce(pngRows([1, 2])).mockResolvedValueOnce(pngRows([3, 4])).mockResolvedValueOnce(pngRows([4, 5]));
    await captureScreenshot(page, options);
    expect(page.screenshot.mock.calls).toEqual([[settlingScreenshotOptions(1, 2)], [screenshotOptions], [screenshotOptions], [screenshotOptions]]);
    const written = vi.mocked(writeFile).mock.calls[0]?.[1];
    if (!Buffer.isBuffer(written)) throw new Error('Missing PNG');
    expect(written).toEqual(pngRows([1, 2, 3, 4, 5]));
  });

  it('writes the first band from the viewport when the document screenshot lost the embedded frame', async () => {
    const { page } = fakePage(1, 5, 2);
    const [withoutFrame, withFrame] = [pngRows([4, 5]), pngRows([1, 2])];
    page.screenshot.mockResolvedValueOnce(withoutFrame).mockResolvedValueOnce(withFrame)
      .mockResolvedValueOnce(pngRows([3, 4])).mockResolvedValueOnce(pngRows([4, 5]));
    await captureScreenshot(page, options);
    expect(vi.mocked(writeFile).mock.calls[0]?.[1]).toEqual(pngRows([1, 2, 3, 4, 5]));
  });

  it.each([0, 1])('fails and restores when the viewport screenshot of band %i has an unexpected size', async (band) => {
    const { page, restore } = fakePage(1, 5, 2);
    page.screenshot.mockResolvedValueOnce(pixelPng);
    for (let index = 0; index < band; index++) page.screenshot.mockResolvedValueOnce(pngRows([1, 2]));
    await expect(captureScreenshot(page, options)).rejects.toThrow();
    expect(page.screenshot).toHaveBeenCalledTimes(band + 2);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('passes the same masks to every band screenshot', async () => {
    const { page } = fakePage();
    const mask: Parameters<typeof captureScreenshot>[1]['mask'] = [];
    await captureScreenshot(page, { ...options, mask });
    for (const [shot] of page.screenshot.mock.calls) expect(shot?.mask).toBe(mask);
  });

  it.each([0, 1, 2])('checks content-less band %i, including the first band, after all captures', async (band) => {
    const { page, restore } = fakePage();
    page.screenshot.mockResolvedValueOnce(pixelPng);
    for (let index = 0; index < 3; index++) page.screenshot.mockResolvedValueOnce(index === band ? pngRows([255]) : pixelPng);
    await expect(captureScreenshot(page, options)).rejects.toMatchObject({ name: 'ContentlessCaptureBandError', message: expect.stringContaining(`band ${band} at y=[${band}, ${band + 1})`) });
    expect(page.screenshot).toHaveBeenCalledTimes(4);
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
  const positionedPage = (position: string, edge: 'top' | 'bottom', original: string | null, nested = false, invalidWidth = false, initialScroll = 0) => {
    const properties = new Map<string, string>();
    const setAttribute = vi.fn();
    const removeAttribute = vi.fn();
    const scroll = { scrollX: 0, scrollY: initialScroll, scrollTo: vi.fn() };
    const parent = { parentElement: null };
    const element = {
      tagName: 'NAV', parentElement: nested ? parent : null,
      style: { setProperty: vi.fn((name: string, value: string) => properties.set(name, value)) },
      getAttribute: () => properties.size ? 'top: 1px' : original,
      setAttribute, removeAttribute, checkVisibility: () => true,
      getBoundingClientRect: () => {
        const offset = Number.parseFloat(properties.get(edge) ?? (edge === 'top' ? '5' : '4'));
        const pinned = edge === 'top' ? offset : 9 - offset;
        const natural = (edge === 'top' ? 5 : 20) - scroll.scrollY;
        return { x: 0, y: nested ? 5 - scroll.scrollY : position === 'fixed' ? pinned : edge === 'top' ? Math.max(natural, pinned) : Math.min(natural, pinned),
          width: invalidWidth && properties.size ? 9 : 1, height: 1 };
      },
    };
    vi.stubGlobal('document', { querySelectorAll: () => [element] });
    vi.stubGlobal('getComputedStyle', (target: unknown) => target === parent ? { overflowX: 'auto', overflowY: 'auto' } : {
      position, top: edge === 'top' ? '5px' : 'auto', bottom: edge === 'bottom' ? '4px' : 'auto', left: 'auto', right: 'auto',
    });
    vi.stubGlobal('window', scroll);
    const { page, scrollTo } = fakePage();
    scrollTo.mockImplementation((options) => { scroll.scrollY = options.top ?? 0; scroll.scrollX = options.left ?? 0; });
    page.evaluateHandle.mockImplementation(async (callback) => {
      const update = callback();
      return { evaluate: async (run) => run(update), dispose: async () => undefined };
    });
    return { page, element, properties, setAttribute, removeAttribute, scroll };
  };

  it.each([
    { position: 'sticky', edge: 'top', original: 'color: red' },
    { position: 'fixed', edge: 'top', original: 'color: red' },
    { position: 'sticky', edge: 'bottom', original: null },
    { position: 'fixed', edge: 'bottom', original: null },
  ] as const)('offsets $position $edge insets without changing its positioning or stacking context', async ({ position, edge, original }) => {
    const target = positionedPage(position, edge, original);
    target.page.screenshot.mockImplementation(async () => {
      expect(target.properties.has('position')).toBe(false);
      expect(target.properties.has('z-index')).toBe(false);
      expect(target.element.getBoundingClientRect().y + target.scroll.scrollY).toBe(5);
      if (target.scroll.scrollY === 0) expect(target.properties.size).toBe(0);
      return pixelPng;
    });
    await captureScreenshot(target.page, options);
    expect(target.properties.get(edge)).toBe(edge === 'top' ? '3px' : '6px');
    if (original === null) expect(target.removeAttribute).toHaveBeenCalledExactlyOnceWith('style');
    else expect(target.setAttribute).toHaveBeenCalledExactlyOnceWith('style', original);
    expect(target.scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 0, behavior: 'instant' });
  });

  it('starts band zero at the document origin before freezing a page with nonzero initial scroll', async () => {
    const target = positionedPage('fixed', 'top', null, false, false, 1);
    target.page.screenshot.mockImplementation(async () => {
      expect(target.element.getBoundingClientRect().y + target.scroll.scrollY).toBe(5);
      return pixelPng;
    });
    await captureScreenshot(target.page, options);
    expect(target.scroll.scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 0, behavior: 'instant' });
  });

  it('leaves sticky elements inside a nested scrollport unchanged', async () => {
    const target = positionedPage('sticky', 'top', null, true);
    await captureScreenshot(target.page, options);
    expect(target.element.style.setProperty).not.toHaveBeenCalled();
    expect(target.removeAttribute).not.toHaveBeenCalled();
    expect(target.setAttribute).not.toHaveBeenCalled();
  });

  it('rejects a positioned box that changes while scrolling and restores before throwing', async () => {
    const target = positionedPage('sticky', 'top', 'color: red', false, true);
    await expect(captureScreenshot(target.page, options)).rejects.toMatchObject({ name: 'UnsupportedCaptureLayoutError' });
    expect(target.setAttribute).toHaveBeenCalledExactlyOnceWith('style', 'color: red');
    expect(target.page.screenshot).toHaveBeenCalledTimes(2);
    expect(writeFile).not.toHaveBeenCalled();
  });
});
