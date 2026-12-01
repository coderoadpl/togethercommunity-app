import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import type { Browser, Page } from 'playwright-core';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { pageStoryId } from './storybook-page-screens.js';
import { createVisualCapture, rasterizeFullDocument, settlePage, waitForPaint } from './visual-browser-setup.js';
import { repaintLocator, repaintUnreadBadge, type ScreenSpec, type VIEWPORTS } from './visual-screen-inventory.js';

const targets = ['course--shadcn--desktop', 'course--shadcn--mobile-375', 'start--shadcn--desktop'] as const;
const arms = ['control', 'candidate'] as const;
const iterationsPerArm = 40;
const budgetMs = 8 * 60_000;
const comparisonLimitMs = 8 * 60_000;
const overlapMargin = 2;
const enlargement = 8;
const badgeWrapper = 'notification-badge';
type Arm = (typeof arms)[number];
type Viewport = (typeof VIEWPORTS)[number];

interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Size {
  width: number;
  height: number;
}

export interface OverlapGroup {
  viewport: Viewport;
  specs: readonly ScreenSpec[];
}

const intersectCrop = (a: Edges, b: Edges, { width, height }: Size, margin: number) => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (left >= right || top >= bottom) throw new Error('Badge experiment rectangles do not overlap');
  const cropLeft = Math.max(0, Math.floor(left - margin));
  const cropTop = Math.max(0, Math.floor(top - margin));
  const cropWidth = Math.min(width, Math.ceil(right + margin)) - cropLeft;
  const cropHeight = Math.min(height, Math.ceil(bottom + margin)) - cropTop;
  if (cropWidth <= 0 || cropHeight <= 0) throw new Error('Badge experiment crop is outside the viewport');
  return { left: cropLeft, top: cropTop, width: cropWidth, height: cropHeight };
};

export const deriveOverlapBoxes = (bell: Edges, badge: Edges, digit: Edges, viewport: Size) => ({
  overlapBox: intersectCrop(bell, badge, viewport, overlapMargin),
  digitBox: intersectCrop(digit, badge, viewport, 0),
});

interface CropBox extends Size {
  left: number;
  top: number;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const paeth = (left: number, up: number, upLeft: number) => {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  return upDistance <= upLeftDistance ? up : upLeft;
};

export const decodePng = (png: Buffer) => {
  if (!png.subarray(0, 8).equals(pngSignature)) throw new Error('Badge experiment screenshot is not a PNG');
  let width = 0;
  let height = 0;
  let channels = 0;
  const compressed: Buffer[] = [];
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const colorType = body.readUInt8(9);
      channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
      if (body.readUInt8(8) !== 8 || channels === 0 || body.readUInt8(12) !== 0) throw new Error('Badge experiment screenshot is not an 8-bit non-interlaced RGB or RGBA PNG');
    }
    if (type === 'IDAT') compressed.push(body);
    offset += length + 12;
  }
  const stride = width * channels;
  const filtered = inflateSync(Buffer.concat(compressed));
  if (stride === 0 || filtered.length !== (stride + 1) * height) throw new Error('Badge experiment screenshot has an unexpected pixel data length');
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = filtered.readUInt8(y * (stride + 1));
    if (filter > 4) throw new Error(`Badge experiment screenshot uses unknown row filter ${String(filter)}`);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels.readUInt8(y * stride + x - channels) : 0;
      const up = y > 0 ? pixels.readUInt8((y - 1) * stride + x) : 0;
      const upLeft = x >= channels && y > 0 ? pixels.readUInt8((y - 1) * stride + x - channels) : 0;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
      pixels.writeUInt8((filtered.readUInt8(y * (stride + 1) + 1 + x) + predicted) & 255, y * stride + x);
    }
  }
  return { width, height, channels, pixels };
};

export const cropRgba = (image: ReturnType<typeof decodePng>, box: CropBox) => {
  if (box.left < 0 || box.top < 0 || box.left + box.width > image.width || box.top + box.height > image.height) throw new Error('Badge experiment crop is outside the screenshot');
  const rgba = Buffer.alloc(box.width * box.height * 4, 255);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const source = ((box.top + y) * image.width + box.left + x) * image.channels;
      image.pixels.copy(rgba, (y * box.width + x) * 4, source, source + image.channels);
    }
  }
  return rgba;
};

const pngChunk = (type: string, body: Buffer) => {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const chunk = Buffer.alloc(typed.length + 8);
  chunk.writeUInt32BE(body.length, 0);
  typed.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typed), typed.length + 4);
  return chunk;
};

export const encodeEnlargedPng = (rgba: Buffer, { width, height }: Size, scale: number) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width * scale, 0);
  header.writeUInt32BE(height * scale, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(6, 9);
  const stride = width * scale * 4 + 1;
  const rows = Buffer.alloc(stride * height * scale);
  for (let y = 0; y < height * scale; y++) {
    for (let x = 0; x < width * scale; x++) {
      const source = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 4;
      rgba.copy(rows, y * stride + 1 + x * 4, source, source + 4);
    }
  }
  return Buffer.concat([pngSignature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
};

interface OverlapHash {
  screen: string;
  arm: Arm;
  overlapSha256: string;
}

export const summarizeOverlapHashes = (samples: readonly OverlapHash[]) => {
  const groups = new Map<string, { screen: string; arm: Arm; counts: Map<string, number> }>();
  for (const { screen, arm, overlapSha256 } of samples) {
    const key = `${screen}/${arm}`;
    const group = groups.get(key) ?? { screen, arm, counts: new Map<string, number>() };
    group.counts.set(overlapSha256, (group.counts.get(overlapSha256) ?? 0) + 1);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ screen, arm, counts }) => ({
    screen, arm, distinctOverlapHashes: counts.size, occurrencesByHash: Object.fromEntries(counts),
  }));
};

const screenName = (spec: ScreenSpec, viewport: Viewport) => `${spec.name}--shadcn--${viewport.name}`;

const findTarget = (groups: readonly OverlapGroup[], screen: string) => {
  for (const { viewport, specs } of groups) {
    const index = specs.findIndex((spec) => screenName(spec, viewport) === screen);
    const spec = specs[index];
    if (!spec) continue;
    if (spec.isolateCapture || spec.fullPage) throw new Error(`${screen}: expected a shared-page viewport capture`);
    const preceding = specs.slice(0, index).findLast((entry) => !entry.isolateCapture);
    return { spec, viewport, preceding };
  }
  throw new Error(`Missing ${screen} in the normal capture order`);
};

const takeFrame = async (page: Page, errors: string[], spec: ScreenSpec, viewport: Viewport, port: number, arm?: Arm) => {
  errors.length = 0;
  const id = pageStoryId(spec.name, viewport.name);
  const host = spec.host ?? `${spec.tenantSlug ?? 'studio'}.localhost`;
  await page.goto(`http://${host}:${port}/iframe.html?id=${id}&viewMode=story`, { waitUntil: 'load' });
  await spec.ready(page);
  await page.waitForFunction(() => document.documentElement.dataset['fixtureReady'] === 'true');
  await settlePage(page, spec.waitForNetworkIdle ?? true);
  const settled = arm === 'candidate' ? (page: Page) => repaintLocator(page, page.getByTestId(badgeWrapper))
    : arm === 'control' ? spec.settled ?? repaintUnreadBadge : spec.settled;
  if (settled) {
    await settled(page);
    await waitForPaint(page);
  }
  if (spec.fullPage) await rasterizeFullDocument(page);
  const png = await page.screenshot({ fullPage: spec.fullPage ?? false, animations: 'disabled', caret: 'hide', scale: 'css', mask: spec.mask?.(page) ?? [] });
  const minBytes = spec.minBytes ?? 10 * 1024;
  if (png.length <= minBytes) throw new Error(`${spec.name}: screenshot is only ${String(png.length)} bytes (expected > ${String(minBytes)})`);
  const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
  const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: errors });
  if (fields.failsGate) throw new Error(`${spec.name}: invalid capture${fields.logSuffix}`);
  return png;
};

const readGeometry = async (page: Page) => {
  const { rects, ...scroll } = await page.getByTestId(badgeWrapper).evaluate((wrapper) => {
    const bell = wrapper.querySelector('svg');
    const badge = wrapper.querySelector('.MuiBadge-badge:not(.MuiBadge-invisible)');
    const header = wrapper.closest('header');
    if (!bell || !badge?.textContent?.trim() || !header) throw new Error('Missing notification bell, unread digit or header');
    const digits = document.createRange();
    digits.selectNodeContents(badge);
    return {
      rects: [bell, badge, digits, header].map((node) => {
        const { x, y, width, height, top, right, bottom, left } = node.getBoundingClientRect();
        return { x, y, width, height, top, right, bottom, left };
      }),
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      devicePixelRatio: window.devicePixelRatio,
    };
  });
  const [bell, badge, digit, header] = rects;
  if (!bell || !badge || !digit || !header) throw new Error('Badge experiment geometry is incomplete');
  return { bell, badge, digit, header, ...scroll };
};

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

interface ExperimentOptions {
  output: string;
  port: number;
  browser: Browser;
  browserVersion: string;
  driverBugWorkarounds: readonly string[];
  comparisonMs: number;
  groups: readonly OverlapGroup[];
}

const captureSample = async ({ browser, port }: ExperimentOptions, target: ReturnType<typeof findTarget>, arm: Arm) => {
  const { spec, viewport, preceding } = target;
  const { context, page } = await createVisualCapture(browser, viewport);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    if (preceding) await takeFrame(page, errors, preceding, viewport, port);
    const png = await takeFrame(page, errors, spec, viewport, port, arm);
    const geometry = await readGeometry(page);
    const { overlapBox, digitBox } = deriveOverlapBoxes(geometry.bell, geometry.badge, geometry.digit, viewport);
    const frame = decodePng(png);
    const overlapPixels = cropRgba(frame, overlapBox);
    const digitPixels = cropRgba(frame, digitBox);
    return {
      overlapPixels,
      row: {
        screen: screenName(spec, viewport), arm, precedingScreen: preceding ? screenName(preceding, viewport) : null,
        overlapSha256: sha256(overlapPixels), digitSha256: sha256(digitPixels), overlapBox, digitBox, ...geometry,
      },
    };
  } finally {
    await context.close();
  }
};

export const runBadgeOverlapExperiment = async (options: ExperimentOptions) => {
  const { output, browserVersion, driverBugWorkarounds, comparisonMs, groups } = options;
  const imageDir = 'overlap-experiment';
  const reportPath = join(output, 'overlap-experiment.json');
  const captures: (Awaited<ReturnType<typeof captureSample>>['row'] & { iteration: number; overlapPng: string })[] = [];
  const saved = new Set<string>();
  const startedAt = performance.now();
  const checkpoint = (state: { failure?: string; skipped?: string; truncated?: boolean } = {}) => writeFileSync(reportPath, `${JSON.stringify({
    browserVersion, driverBugWorkarounds, iterationsPerArm, budgetMs, comparisonMs, milliseconds: Math.round(performance.now() - startedAt),
    captures, summary: summarizeOverlapHashes(captures), ...state,
  }, null, 2)}\n`);

  if (comparisonMs > comparisonLimitMs) {
    const skipped = `comparison took ${String(Math.round(comparisonMs / 1000))} s, over the ${String(comparisonLimitMs / 1000)} s that leave room for the experiment in the job time limit`;
    checkpoint({ skipped });
    console.log(`Badge overlap experiment: skipped, ${skipped}`);
    return;
  }

  const captureAll = async () => {
    const resolved = targets.map((screen) => ({ screen, target: findTarget(groups, screen) }));
    for (let iteration = 1; iteration <= iterationsPerArm; iteration++) {
      for (const { screen, target } of resolved) {
        for (const arm of arms) {
          if (performance.now() - startedAt > budgetMs) return true;
          try {
            const { row, overlapPixels } = await captureSample(options, target, arm);
            const overlapPng = `${imageDir}/${row.screen}--${arm}--${row.overlapSha256}.png`;
            if (!saved.has(overlapPng)) {
              writeFileSync(join(output, overlapPng), encodeEnlargedPng(overlapPixels, row.overlapBox, enlargement));
              saved.add(overlapPng);
            }
            captures.push({ ...row, iteration, overlapPng });
            checkpoint();
          } catch (error) {
            throw new Error(`${screen} ${arm} #${String(iteration)}: ${String(error)}`, { cause: error });
          }
        }
      }
    }
    return false;
  };

  try {
    mkdirSync(join(output, imageDir), { recursive: true });
    checkpoint();
    console.log(`Badge overlap experiment: up to ${String(iterationsPerArm)} captures per screen and arm`);
    const truncated = await captureAll();
    checkpoint({ truncated });
    console.log(`Badge overlap experiment: ${String(captures.length)} captures written to ${reportPath}${truncated ? '; stopped at the time budget' : ''}`);
  } catch (error) {
    checkpoint({ failure: String(error) });
    throw error;
  }
};
