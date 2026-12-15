import { writeFile } from 'node:fs/promises';
import type { Locator, Page } from 'playwright-core';
import sharp from 'sharp';

interface PageSize { width: number; height: number }
interface Clip extends PageSize { x: number; y: number }
interface DecodedClip {
  data: Buffer;
  info: PageSize & { channels: number };
}
interface CapturePage extends Pick<Page, 'screenshot' | 'viewportSize'> {
  evaluate: (measure: () => PageSize) => Promise<PageSize>;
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

export const captureScreenshot = async (page: CapturePage, options: CaptureOptions): Promise<void> => {
  const size = options.fullPage ? await measurePage(page) : undefined;
  const viewport = page.viewportSize();
  if (size === undefined || (viewport !== null && size.height <= viewport.height)) {
    await page.screenshot({ path: options.path, fullPage: options.fullPage, animations: 'disabled', caret: 'hide', scale: 'css', mask: options.mask });
    return;
  }
  if (viewport === null) throw new Error('Clip capture requires a viewport');
  const clips: DecodedClip[] = [];
  for (const clip of clipBounds(size.width, size.height, viewport.height)) {
    const png = await page.screenshot({ fullPage: true, clip, animations: 'disabled', caret: 'hide', scale: 'css', mask: options.mask });
    const decoded = await sharp(png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    validateClip(decoded, clip);
    clips.push(decoded);
  }
  const after = await measurePage(page);
  if (size.width !== after.width || size.height !== after.height) {
    throw new Error(`Page size changed during clip capture: ${size.width}x${size.height} to ${after.width}x${after.height}`);
  }
  const pixels = stitchClips(size.width, size.height, viewport.height, clips);
  const png = await sharp(pixels, { raw: { ...size, channels: 4 } })
    .png({ compressionLevel: 9, palette: false, adaptiveFiltering: false }).toBuffer();
  await writeFile(options.path, png);
};
