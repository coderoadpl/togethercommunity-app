import { writeFile } from 'node:fs/promises';
import type { Locator, Page } from 'playwright-core';
import sharp from 'sharp';
import { waitForPaint } from './visual-band-capture-under-test.js';

interface PageSize { width: number; height: number }
interface Clip extends PageSize { x: number; y: number }
interface DecodedClip {
  data: Buffer;
  info: PageSize & { channels: number };
}
interface CapturePage extends Pick<Page, 'screenshot' | 'viewportSize' | 'evaluate'> {
  evaluateHandle: (prepare: () => (restore?: boolean) => void) => Promise<{
    evaluate: (run: (update: (restore?: boolean) => void) => void) => Promise<void>;
    dispose: () => Promise<void>;
  }>;
}
interface ContentBox { x: number; y: number; width: number; height: number }
interface ContentGeometry {
  content: ContentBox;
  boxes: ContentBox[];
  background: number[];
}
interface CaptureOptions {
  path: string;
  fullPage: boolean;
  mask: Locator[];
}

export const clipBounds = (width: number, height: number, viewportHeight: number): Clip[] => {
  if (![width, height, viewportHeight].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid capture dimensions');
  return Array.from({ length: Math.ceil(height / viewportHeight) }, (_, index) => ({
    x: 0, y: index * viewportHeight, width, height: Math.min(viewportHeight, height - index * viewportHeight),
  }));
};

const validateClip = (clip: DecodedClip, expected: Clip): void => {
  if (clip.info.width !== expected.width || clip.info.height !== expected.height || clip.info.channels !== 4
    || clip.data.length !== expected.width * expected.height * 4) {
    throw new Error(`Invalid clip at y=${expected.y}: expected ${expected.width}x${expected.height} RGBA, received ${clip.info.width}x${clip.info.height} with ${clip.info.channels} channels and ${clip.data.length} bytes`);
  }
};

export const stitchClips = (width: number, height: number, viewportHeight: number, clips: readonly DecodedClip[]): Buffer => {
  const bounds = clipBounds(width, height, viewportHeight);
  if (clips.length !== bounds.length) throw new Error(`Expected ${bounds.length} clips, received ${clips.length}`);
  const pixels = Buffer.alloc(width * height * 4);
  for (const [index, expected] of bounds.entries()) {
    const clip = clips[index];
    if (clip === undefined) throw new Error(`Missing clip at y=${expected.y}`);
    validateClip(clip, expected);
    const rowBytes = width * 4;
    for (let row = 0; row < expected.height; row++) {
      clip.data.copy(pixels, (expected.y + row) * rowBytes, row * rowBytes, (row + 1) * rowBytes);
    }
  }
  return pixels;
};

const measurePage = (page: CapturePage): Promise<PageSize> => page.evaluate(() => ({
  width: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, document.body.offsetWidth,
    document.documentElement.offsetWidth, document.body.clientWidth, document.documentElement.clientWidth),
  height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight,
    document.documentElement.offsetHeight, document.body.clientHeight, document.documentElement.clientHeight),
}));

const freezePositionedElements = (page: CapturePage) => page.evaluateHandle(() => {
  const scroll = { x: window.scrollX, y: window.scrollY };
  const positioned = [...document.querySelectorAll<HTMLElement | SVGElement>('*')].flatMap((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if ((style.position !== 'sticky' && style.position !== 'fixed') || rect.width <= 0 || rect.height <= 0
      || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return [];
    let documentScroll = true;
    if (style.position === 'sticky') for (let parent = element.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
      const ancestor = getComputedStyle(parent);
      if ([ancestor.overflowX, ancestor.overflowY].some((overflow) => overflow !== 'visible' && overflow !== 'clip')) {
        documentScroll = false;
        break;
      }
    }
    return [{ element, position: style.position, documentScroll, rect, original: element.getAttribute('style'),
      edges: { top: style.top, bottom: style.bottom, left: style.left, right: style.right } }];
  });
  const state = {
    shifted: { x: false, y: false },
    restore() {
      window.scrollTo({ left: scroll.x, top: scroll.y, behavior: 'instant' });
      for (const { element, original } of positioned) {
        if (element.getAttribute('style') === original) continue;
        if (original === null) element.removeAttribute('style');
        else element.setAttribute('style', original);
      }
    },
    pin() {
      const dx = window.scrollX - scroll.x;
      const dy = window.scrollY - scroll.y;
      for (const { element, documentScroll, edges } of positioned) {
        if (!documentScroll) continue;
        for (const [edge, delta] of [['top', -dy], ['bottom', dy], ['left', -dx], ['right', dx]] as const) {
          const original = edges[edge];
          if (original === 'auto' || (delta === 0 && !state.shifted[edge === 'top' || edge === 'bottom' ? 'y' : 'x'])) continue;
          element.style.setProperty(edge, `${Number.parseFloat(original) + delta}px`, 'important');
        }
      }
      state.shifted = { x: dx !== 0, y: dy !== 0 };
      for (const { element, position, rect } of positioned) {
        const frozen = element.getBoundingClientRect();
        if (Math.abs(frozen.x + dx - rect.x) > 1 / 64 || Math.abs(frozen.y + dy - rect.y) > 1 / 64
          || Math.abs(frozen.width - rect.width) > 1 / 64 || Math.abs(frozen.height - rect.height) > 1 / 64) {
          const error = new Error(`Cannot preserve ${position} ${element.tagName} during band capture`);
          error.name = 'UnsupportedCaptureLayoutError';
          throw error;
        }
      }
    },
  };
  return (restore = true) => { if (restore) state.restore(); else state.pin(); };
});

const measureContent = (page: CapturePage): Promise<ContentGeometry> => page.evaluate(() => {
  const root = document.querySelector('#storybook-root') ?? document.body;
  const content = root.getBoundingClientRect();
  const boxes = [...root.querySelectorAll('*')].filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      && (element.matches('input,textarea,button,select,svg,img')
        || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()));
  }).map((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
  });
  const context = document.createElement('canvas').getContext('2d');
  if (!context) throw new Error('Cannot resolve page background');
  const background = [document.body, document.documentElement].map((element) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }).find((color) => color[3] === 255) ?? [255, 255, 255, 255];
  return { content: { x: content.x + window.scrollX, y: content.y + window.scrollY, width: content.width, height: content.height }, boxes, background };
});

const assertContentBands = (bounds: Clip[], clips: DecodedClip[], geometry: ContentGeometry): void => {
  for (const [index, band] of bounds.entries()) {
    const left = Math.max(0, Math.ceil(geometry.content.x));
    const right = Math.min(band.width, Math.floor(geometry.content.x + geometry.content.width));
    const contentExpected = geometry.boxes.some((box) => box.y < band.y + band.height && box.y + box.height > band.y
      && box.x < right && box.x + box.width > left);
    if (!contentExpected || right <= left) continue;
    const pixels = clips[index]?.data;
    if (!pixels) throw new Error(`Missing band ${index}`);
    let uniform = true;
    for (let row = 0; row < band.height && uniform; row++) for (let x = left; x < right && uniform; x++) {
      const offset = (row * band.width + x) * 4;
      for (let channel = 0; channel < 4; channel++) if (pixels[offset + channel] !== geometry.background[channel]) uniform = false;
    }
    if (uniform) {
      const error = new Error(`Content-less band ${index} at y=[${band.y}, ${band.y + band.height}) matches the page background`);
      error.name = 'ContentlessCaptureBandError';
      throw error;
    }
  }
};

export const captureScreenshot = async (page: CapturePage, options: CaptureOptions): Promise<void> => {
  const size = options.fullPage ? await measurePage(page) : undefined;
  const viewport = page.viewportSize();
  if (size === undefined || (viewport !== null && size.height <= viewport.height)) {
    await page.screenshot({ path: options.path, fullPage: options.fullPage, animations: 'disabled', caret: 'hide', scale: 'css', mask: options.mask });
    return;
  }
  if (viewport === null) throw new Error('Clip capture requires a viewport');
  if (size.width > viewport.width) {
    const error = new Error(`Band capture width ${size.width} exceeds viewport width ${viewport.width}`);
    error.name = 'UnsupportedCaptureLayoutError';
    throw error;
  }
  const bounds = clipBounds(size.width, size.height, viewport.height);
  const clips: DecodedClip[] = [];
  const first = bounds[0];
  if (first === undefined) throw new Error('Missing first capture band');
  await page.evaluate(() => { window.scrollTo({ left: 0, top: 0, behavior: 'instant' }); });
  await waitForPaint(page);
  // The document path settles layout into the geometry used by the committed goldens.
  const firstPng = await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: first.height }, animations: 'allow', caret: 'initial', scale: 'css', mask: options.mask });
  const firstDecoded = await sharp(firstPng, { ignoreIcc: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  validateClip(firstDecoded, { ...first, width: viewport.width });
  clips.push(firstDecoded);
  const afterFirst = await measurePage(page);
  if (size.width !== afterFirst.width || size.height !== afterFirst.height) {
    throw new Error(`Page size changed during clip capture: ${size.width}x${size.height} to ${afterFirst.width}x${afterFirst.height}`);
  }
  const restore = await freezePositionedElements(page);
  try {
    for (const clip of bounds.slice(1)) {
      await page.evaluate((y) => { window.scrollTo({ left: 0, top: y, behavior: 'instant' }); }, clip.y);
      await restore.evaluate((update) => update(false));
      await waitForPaint(page);
      const scrollY = await page.evaluate(() => window.scrollY);
      const png = await page.screenshot({ fullPage: false, animations: 'allow', caret: 'initial', scale: 'css', mask: options.mask });
      const decoded = await sharp(png, { ignoreIcc: true }).extract({ left: 0, top: clip.y - scrollY, width: clip.width, height: clip.height })
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      validateClip(decoded, clip);
      clips.push(decoded);
    }
    const after = await measurePage(page);
    if (size.width !== after.width || size.height !== after.height) {
      throw new Error(`Page size changed during clip capture: ${size.width}x${size.height} to ${after.width}x${after.height}`);
    }
    assertContentBands(bounds, clips, await measureContent(page));
  } finally {
    try {
      await restore.evaluate((reset) => reset());
      await waitForPaint(page);
    } finally { await restore.dispose(); }
  }
  const pixels = stitchClips(size.width, size.height, viewport.height, clips);
  const png = await sharp(pixels, { raw: { ...size, channels: 4 } })
    .png({ compressionLevel: 9, palette: false, adaptiveFiltering: false }).toBuffer();
  await writeFile(options.path, png);
};
