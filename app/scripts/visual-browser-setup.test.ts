import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pinMonospaceFont, settleChildFrames, waitForVisibleFramePaints } from './visual-browser-setup.js';

type FramedPage = Parameters<typeof settleChildFrames>[0];
type CaptureFrame = ReturnType<FramedPage['frames']>[number];

const never = new Promise<void>(() => undefined);
const paintAfter = (milliseconds: number) => () => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

const mainFrame: CaptureFrame = {
  url: () => 'http://studio.localhost/',
  isDetached: () => false,
  parentFrame: () => null,
  frameElement: () => Promise.reject(new Error('The main frame has no element')),
  waitForLoadState: async () => undefined,
  evaluate: async () => { throw new Error('The main frame is not a child frame'); },
};

const childFrame = ({ paint, inViewport = () => true, y = 100, parent = mainFrame, isDetached = () => false }: {
  paint: () => Promise<void>;
  inViewport?: () => boolean;
  y?: number;
  parent?: CaptureFrame;
  isDetached?: () => boolean;
}) => {
  const evaluate = vi.fn<CaptureFrame['evaluate']>().mockImplementation(paint);
  const measure = vi.fn(async () => inViewport());
  const frame: CaptureFrame = {
    url: () => 'https://video.example/embed/1',
    isDetached,
    parentFrame: () => parent,
    frameElement: async () => ({ boundingBox: async () => ({ y, height: 200 }), evaluate: measure, dispose: async () => undefined }),
    waitForLoadState: async () => undefined,
    evaluate,
  };
  return { frame, evaluate, measure };
};

const documentPage = (frames: CaptureFrame[]) => {
  const view = { innerHeight: 900, scrollX: 0, scrollY: 0, scrollTo: ({ top }: { top: number }) => { view.scrollY = top; } };
  vi.stubGlobal('window', view);
  const page: FramedPage = {
    frames: () => [mainFrame, ...frames],
    evaluate: vi.fn<FramedPage['evaluate']>().mockImplementation(async (run, argument) => (typeof run === 'function' ? run(argument) : undefined)),
  };
  return { page, view };
};

const settle = (page: FramedPage, fullPage = false) => {
  const unconfirmed: string[] = [];
  const outcome = { settled: false, error: '' };
  const done = settleChildFrames(page, { fullPage, onUnconfirmedFramePaint: (url) => { unconfirmed.push(url); } })
    .then(() => { outcome.settled = true; }, (error: unknown) => { outcome.error = String(error); });
  return { unconfirmed, outcome, done };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('child frame paint', () => {
  it('waits for a captured frame whose paint is delayed past the short cap', async () => {
    const { page } = documentPage([childFrame({ paint: paintAfter(6_000) }).frame]);
    const { unconfirmed, outcome } = settle(page);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(outcome).toEqual({ settled: false, error: '' });
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.settled).toBe(true);
    expect(unconfirmed).toEqual([]);
  });

  it('fails with the frame URL when a captured frame never paints', async () => {
    const { page } = documentPage([childFrame({ paint: () => never }).frame]);
    const { unconfirmed, outcome } = settle(page);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(outcome).toEqual({ settled: false, error: '' });
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ settled: false, error: 'Error: Child frame in the capture did not paint within 20000 ms: https://video.example/embed/1' });
    expect(unconfirmed).toEqual([]);
  });

  it('continues after the short cap for a hidden frame and reports the expiry', async () => {
    const { page } = documentPage([childFrame({ paint: () => never, inViewport: () => false }).frame]);
    const { unconfirmed, outcome } = settle(page, true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(outcome.settled).toBe(false);
    expect(unconfirmed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.settled).toBe(true);
    expect(unconfirmed).toEqual(['https://video.example/embed/1']);
  });

  it('reports no expiry for a hidden frame that paints', async () => {
    const { page } = documentPage([childFrame({ paint: paintAfter(50), inViewport: () => false }).frame]);
    const { unconfirmed, outcome } = settle(page);
    await vi.advanceTimersByTimeAsync(50);
    expect(outcome.settled).toBe(true);
    expect(unconfirmed).toEqual([]);
  });

  it('scrolls a full-page capture to a frame below the first screen for its paint and back', async () => {
    const child = childFrame({ paint: paintAfter(3_000), y: 2_000, inViewport: () => view.scrollY === 2_000 });
    const { page, view } = documentPage([child.frame]);
    const { unconfirmed, outcome } = settle(page, true);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(view.scrollY).toBe(2_000);
    expect(outcome.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.settled).toBe(true);
    expect(view.scrollY).toBe(0);
    expect(unconfirmed).toEqual([]);
  });

  it('leaves a viewport capture unscrolled and treats a frame below it as uncaptured', async () => {
    const child = childFrame({ paint: () => never, y: 2_000, inViewport: () => view.scrollY === 2_000 });
    const { page, view } = documentPage([child.frame]);
    const { unconfirmed, outcome } = settle(page);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome.settled).toBe(true);
    expect(view.scrollY).toBe(0);
    expect(unconfirmed).toEqual(['https://video.example/embed/1']);
  });

  it('treats a frame nested in a hidden frame as hidden without measuring it', async () => {
    const outer = childFrame({ paint: paintAfter(0), inViewport: () => false });
    const inner = childFrame({ paint: () => never, parent: outer.frame });
    const { page } = documentPage([outer.frame, inner.frame]);
    const { unconfirmed, outcome } = settle(page);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome.settled).toBe(true);
    expect(inner.measure).not.toHaveBeenCalled();
    expect(unconfirmed).toHaveLength(1);
  });

  it('fails when the paint of a captured frame is interrupted, and skips a frame that detached', async () => {
    const interrupted = () => Promise.reject(new Error('Execution context was destroyed'));
    const attached = settle(documentPage([childFrame({ paint: interrupted }).frame]).page);
    await attached.done;
    expect(attached.outcome.error).toContain('https://video.example/embed/1');
    expect(attached.outcome.error).toContain('Execution context was destroyed');

    let detached = false;
    const leaving = childFrame({ isDetached: () => detached, paint: () => { detached = true; return interrupted(); } });
    const skipped = settle(documentPage([leaving.frame]).page);
    await skipped.done;
    expect(skipped.outcome).toEqual({ settled: true, error: '' });
  });

  it('requires the paint of a frame that a later scroll brought into the capture, and ignores one still outside it', async () => {
    const shown = childFrame({ paint: () => never });
    const hidden = childFrame({ paint: () => never, inViewport: () => false });
    const { page } = documentPage([hidden.frame, shown.frame]);
    const failure = expect(waitForVisibleFramePaints(page)).rejects.toThrow('https://video.example/embed/1');
    await vi.advanceTimersByTimeAsync(20_000);
    await failure;
    expect(hidden.evaluate).not.toHaveBeenCalled();
  });
});

describe('monospace font pin', () => {
  it('adds a zero-specificity Courier rule after the sheets the document already adopted', () => {
    const replaceSync = vi.fn();
    const document = { adoptedStyleSheets: ['existing sheet'] };
    vi.stubGlobal('document', document);
    vi.stubGlobal('CSSStyleSheet', class { replaceSync = replaceSync; });

    pinMonospaceFont();

    expect(document.adoptedStyleSheets).toEqual(['existing sheet', { replaceSync }]);
    expect(replaceSync).toHaveBeenCalledExactlyOnceWith(':where(code, kbd, pre, samp, textarea, tt) { font-family: Courier; }');
  });
});
