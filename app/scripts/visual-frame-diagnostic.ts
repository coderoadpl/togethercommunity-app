import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createVisualCapture, settlePage, waitForPaint } from './visual-browser-setup.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { VIEWPORTS } from './visual-screen-inventory.js';

const ITERATIONS = 20;
const SCREENS = ['sales-link-offer-light-mobile', 'survey-editor-light-mobile'] as const;
const VARIANTS = [
  { name: 'fresh', args: [] as string[], shared: false },
  { name: 'shared', args: [] as string[], shared: true },
  { name: 'fresh-no-gpu-raster', args: ['--disable-gpu-rasterization'], shared: false },
] as const;

interface FrameRow { variant: string; screen: string; iteration: number; frame: 'first' | 'second' | 'after-scroll'; sha: string; ms: number; golden: boolean }

const sha256 = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex');

const gpuStatus = async (browser: Browser): Promise<string> => {
  const page = await browser.newPage();
  try {
    await page.goto('chrome://gpu', { timeout: 10000 });
    const text = await page.evaluate('document.body.innerText');
    const body = String(text);
    const start = body.indexOf('Graphics Feature Status');
    return start === -1 ? body.slice(0, 600) : body.slice(start, start + 900);
  } catch (error) {
    return `unavailable: ${String(error).slice(0, 200)}`;
  } finally {
    await page.close();
  }
};

const scrollPass = async (page: Page): Promise<void> => {
  await page.evaluate(`(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    window.scrollTo(0, document.documentElement.scrollHeight);
    await frame();
    window.scrollTo(0, 0);
    await frame();
  })()`);
  await waitForPaint(page);
};

export const runFrameDiagnostic = async (output: string): Promise<void> => {
  const root = resolve('storybook-static');
  const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
  const server = createServer((req, res) => {
    void (async () => {
      const path = resolve(root, `.${new URL(req.url ?? '/', 'http://localhost').pathname}`);
      if (!path.startsWith(`${root}/`)) { res.writeHead(404).end(); return; }
      try {
        await stat(path);
        res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream');
        res.end(await readFile(path));
      } catch { res.writeHead(404).end(); }
    })();
  });
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Missing static server port');
  const directory = join(output, 'frame-diagnostic');
  mkdirSync(directory, { recursive: true });
  const viewport = VIEWPORTS.find((entry) => entry.name === 'mobile');
  if (!viewport) throw new Error('Missing mobile viewport');
  const specs = SCREENS.map((name) => {
    const spec = componentScreens.find((entry) => entry.name === name);
    if (!spec) throw new Error(`Missing screen ${name}`);
    return spec;
  });
  const goldens = new Map(SCREENS.map((name) => [name, sha256(readFileSync(resolve(`tasks/visual-goldens/${name}--shadcn--mobile.png`)))]));
  const rows: FrameRow[] = [];
  const saved = new Set<string>();
  const executablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
  try {
    for (const variant of VARIANTS) {
      const browser = await chromium.launch(executablePath ? { headless: true, executablePath, args: [...variant.args] } : { headless: true, channel: 'chrome', args: [...variant.args] });
      console.log(`frame-diagnostic ${variant.name} browser ${browser.version()} args ${JSON.stringify(variant.args)}`);
      console.log(`frame-diagnostic ${variant.name} gpu ${(await gpuStatus(browser)).replace(/\s+/g, ' ')}`);
      const shared = variant.shared ? await createVisualCapture(browser, viewport) : null;
      for (let iteration = 1; iteration <= ITERATIONS; iteration++) {
        for (const spec of specs) {
          const capture = shared ?? await createVisualCapture(browser, viewport);
          const { page } = capture;
          await page.goto(`http://studio.localhost:${address.port}/iframe.html?id=${componentStoryId(spec.name)}&viewMode=story`, { waitUntil: 'load' });
          await spec.ready(page);
          await settlePage(page, spec.waitForNetworkIdle ?? true);
          const shoot = async (frame: FrameRow['frame']): Promise<void> => {
            const startedAt = Date.now();
            const buffer = await page.screenshot({ fullPage: spec.fullPage ?? false, animations: 'disabled', caret: 'hide', scale: 'css', mask: spec.mask?.(page) ?? [] });
            const ms = Date.now() - startedAt;
            const sha = sha256(buffer);
            const row: FrameRow = { variant: variant.name, screen: spec.name, iteration, frame, sha: sha.slice(0, 12), ms, golden: sha === goldens.get(spec.name) };
            rows.push(row);
            console.log(`frame-diagnostic ${row.variant} ${row.screen} #${String(iteration)} ${frame} ${row.sha}${row.golden ? ' =golden' : ''} ${String(ms)}ms`);
            const key = `${spec.name}-${row.sha}`;
            if (!saved.has(key)) { saved.add(key); writeFileSync(join(directory, `${key}.png`), buffer); }
          };
          await shoot('first');
          await shoot('second');
          await scrollPass(page);
          await shoot('after-scroll');
          if (!shared) await capture.context.close();
        }
      }
      if (shared) await shared.context.close();
      await browser.close();
    }
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    writeFileSync(join(directory, 'frames.json'), JSON.stringify({ goldens: Object.fromEntries([...goldens].map(([name, sha]) => [name, sha.slice(0, 12)])), rows }, null, 2));
  }
  console.log('frame-diagnostic summary: variant | screen | frame | sha (count, golden?, ms min/median/max)');
  for (const variant of VARIANTS) {
    for (const screen of SCREENS) {
      for (const frame of ['first', 'second', 'after-scroll'] as const) {
        const subset = rows.filter((row) => row.variant === variant.name && row.screen === screen && row.frame === frame);
        const groups = new Map<string, number[]>();
        for (const row of subset) groups.set(row.sha, [...groups.get(row.sha) ?? [], row.ms]);
        const cells = [...groups].map(([sha, times]) => {
          const sorted = [...times].sort((left, right) => left - right);
          return `${sha} x${String(times.length)}${sha === goldens.get(screen)?.slice(0, 12) ? ' =golden' : ''} ${String(sorted[0])}/${String(sorted[Math.floor(sorted.length / 2)])}/${String(sorted.at(-1))}ms`;
        });
        console.log(`frame-diagnostic summary: ${variant.name} | ${screen} | ${frame} | ${cells.join(' ; ')}`);
      }
      const changed = rows.filter((row) => row.variant === variant.name && row.screen === screen && row.frame === 'first').filter((first) => {
        const others = rows.filter((row) => row.variant === variant.name && row.screen === screen && row.iteration === first.iteration && row.frame !== 'first');
        return others.some((row) => row.sha !== first.sha);
      }).map((row) => row.iteration);
      console.log(`frame-diagnostic summary: ${variant.name} | ${screen} | iterations whose frames differ within one page: ${changed.length === 0 ? 'none' : changed.join(',')}`);
    }
  }
};
