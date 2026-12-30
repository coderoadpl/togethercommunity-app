import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Browser, BrowserContextOptions, Page, Request } from 'playwright-core';

const redactionRules: [string, string][] = [
  ['(https?://)[^/\\s<>"\']+@', '$1[redacted]@'],
  ['([?&][^\\s<>"\'&=?#]+)=([^\\s<>"\'&#)]*)', '$1=[redacted]'],
  ['(https?://[^\\s<>"\'#]+)#[^\\s<>"\']*', '$1#[redacted]'],
  ['\\b(?:set-cookie|cookie|authorization)\\s*[:=][^\\r\\n<]*', '[redacted header]'],
  ['\\bbearer\\s+[^\\s<>"\']+', 'Bearer [redacted]'],
  ['\\b(token|password|secret|code)["\']?\\s*[:=]\\s*["\']?[^\\s<>"\',;]+', '$1=[redacted]'],
];

export const redactDiagnosticText = (text: string): string =>
  redactionRules.reduce((value, [pattern, replacement]) => value.replace(new RegExp(pattern, 'giu'), replacement), text);

export const diagnosticUrl = (value: string): string => {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return '[unavailable URL]';
  }
};

const bounded = async <T>(operation: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Diagnostic collection timed out')), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

type NavigationPage = {
  url: () => string;
  evaluate: (read: () => DocumentReadyState) => Promise<string>;
};

export const withNavigationDiagnostics = async <T>(
  page: NavigationPage,
  name: string,
  expectedPath: string,
  wait: () => Promise<T>,
): Promise<T> => {
  try {
    return await wait();
  } catch (cause) {
    const readyState = await bounded(page.evaluate(() => document.readyState)).catch(() => 'unavailable');
    const original = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    throw new Error(redactDiagnosticText(
      `[${name}] expected path=${expectedPath}; current URL=${diagnosticUrl(page.url())}; document.readyState=${readyState}\n${original}`,
    ), { cause });
  }
};

export const gotoWithDiagnostics = (page: Page, name: string, url: string, options?: Parameters<Page['goto']>[1]) =>
  withNavigationDiagnostics(page, name, new URL(url).pathname || url, () => page.goto(url, options));

type RequestState = { url: string; method: string; resourceType: string; failure?: string };
type PageState = {
  id: number;
  consoleErrors: { kind: string; source?: string; line?: number; column?: number }[];
  pending: Map<Request, RequestState>;
  failed: RequestState[];
};

const redactDocument = (rules: [string, string][]): string => {
  const secrets = new Set<string>();
  for (const raw of [location.href, ...[...document.querySelectorAll('[href], [src]')].flatMap((element) => [element.getAttribute('href') ?? '', element.getAttribute('src') ?? ''])]) {
    try {
      for (const [key, value] of new URL(raw, location.href).searchParams) {
        if (/token|code|secret|password|credential|key|state/iu.test(key) && value !== '') secrets.add(value);
      }
    } catch {
      continue;
    }
  }
  const redactor = {
    text(text: string) {
      return rules.reduce(
        (value, [pattern, replacement]) => value.replace(new RegExp(pattern, 'giu'), replacement),
        [...secrets].reduce((value, secret) => value.replaceAll(secret, '[redacted]'), text),
      );
    },
  };
  for (const style of document.querySelectorAll('style')) {
    if (style.sheet !== null) style.textContent = redactor.text([...style.sheet.cssRules].map((rule) => rule.cssText).join('\n'));
  }
  document.querySelectorAll('script, iframe, object, embed, meta, base').forEach((element) => element.remove());
  const safeAttributes = new Set([
    'class', 'id', 'role', 'href', 'src', 'alt', 'title', 'style', 'width', 'height', 'rel', 'type', 'disabled', 'hidden', 'inert',
    'viewBox', 'd', 'fill', 'stroke', 'stroke-width', 'focusable', 'xmlns', 'transform', 'cx', 'cy', 'r', 'x', 'y', 'points',
  ]);
  for (const element of document.querySelectorAll('*')) {
    const editable = element.hasAttribute('contenteditable');
    for (const attribute of [...element.attributes]) {
      if (!safeAttributes.has(attribute.name) && !attribute.name.startsWith('aria-') && attribute.name !== 'data-testid') {
        element.removeAttribute(attribute.name);
      } else if (attribute.name === 'href' || attribute.name === 'src') {
        try {
          const url = new URL(attribute.value, location.href);
          url.username = '';
          url.password = '';
          url.search = '';
          url.hash = '';
          if (url.protocol === 'http:' || url.protocol === 'https:') element.setAttribute(attribute.name, url.toString());
          else element.removeAttribute(attribute.name);
        } catch {
          element.removeAttribute(attribute.name);
        }
      } else {
        element.setAttribute(attribute.name, redactor.text(attribute.value));
      }
    }
    if (element instanceof HTMLInputElement) element.value = '';
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement || editable) {
      element.replaceChildren();
    }
  }
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
  const nodes: Node[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.nodeType === Node.COMMENT_NODE) node.parentNode?.removeChild(node);
    else node.textContent = redactor.text(node.textContent ?? '');
  }
  return `<!doctype html>\n${document.documentElement.outerHTML}`;
};

export const createPageDiagnostics = (directory: string) => {
  const pages = new Map<Page, PageState>();
  let nextId = 0;
  const observe = (page: Page) => {
    const state: PageState = { id: ++nextId, consoleErrors: [], pending: new Map(), failed: [] };
    pages.set(page, state);
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const location = message.location();
      state.consoleErrors.push({ kind: 'console.error', source: diagnosticUrl(location.url), line: location.lineNumber, column: location.columnNumber });
    });
    page.on('pageerror', () => state.consoleErrors.push({ kind: 'pageerror' }));
    page.on('request', (request) => state.pending.set(request, {
      url: diagnosticUrl(request.url()), method: request.method(), resourceType: request.resourceType(),
    }));
    page.on('requestfinished', (request) => state.pending.delete(request));
    page.on('requestfailed', (request) => {
      const pending = state.pending.get(request);
      if (pending !== undefined) state.failed.push({ ...pending, failure: 'network failure' });
      state.pending.delete(request);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const request = state.pending.get(response.request());
      if (request !== undefined) state.failed.push({ ...request, failure: `HTTP ${response.status()}` });
    });
  };

  const capture = async (browser: Browser | null, error: unknown): Promise<void> => {
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'public-authz-failure.json'), JSON.stringify({
        error: redactDiagnosticText(error instanceof Error ? error.message : String(error)),
        consoleText: 'Omitted because arbitrary console text can contain credentials.',
      }, null, 2));
      const openPages = browser?.contexts().flatMap((context) => context.pages()) ?? [];
      await Promise.all(openPages.map(async (page) => {
        const state = pages.get(page);
        if (state === undefined) return;
        const prefix = join(directory, `public-authz-page-${state.id}`);
        const metadata = {
          url: diagnosticUrl(page.url()), consoleErrors: state.consoleErrors,
          failedRequests: state.failed, pendingRequests: [...state.pending.values()],
        };
        const save = async (name: string, operation: () => Promise<unknown>) => {
          try {
            await bounded(operation());
          } catch {
            console.error(`public-authz-e2e: could not collect page-${state.id} ${name}`);
          }
        };
        await save('metadata', () => writeFile(`${prefix}.json`, JSON.stringify(metadata, null, 2)));
        let redacted = false;
        await save('redacted HTML', async () => {
          const html = await page.evaluate(redactDocument, redactionRules);
          await writeFile(`${prefix}.html`, html);
          redacted = true;
        });
        if (redacted) await save('screenshot', () => page.screenshot({ path: `${prefix}.png`, fullPage: true, timeout: 2000 }));
      }));
    } catch {
      console.error('public-authz-e2e: failure artifacts unavailable');
    }
  };

  return {
    newContext: async (browser: Browser, options?: BrowserContextOptions) => {
      const context = await browser.newContext(options);
      context.on('page', observe);
      return context;
    },
    capture,
  };
};
