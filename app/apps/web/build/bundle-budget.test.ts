import { build, type Plugin } from 'vite';
import { describe, expect, it } from 'vitest';

import { checkBundleBudget, formatKilobytes, isForbiddenInitialModule, type BundleBudget, type MeasuredChunk } from './bundle-budget.js';
import { WEB_BUNDLE_BUDGET, webBundleBudget } from './web-bundle-budget.js';

const budget: BundleBudget = {
  initialGzipBytes: 1_000,
  namedLazyChunkGzipBytes: { panel: 500 },
  otherLazyChunkGzipBytes: 100,
};

const chunk = (overrides: Partial<MeasuredChunk> & Pick<MeasuredChunk, 'fileName'>): MeasuredChunk => ({
  name: overrides.fileName.replace(/\.js$/, ''),
  isEntry: false,
  staticImports: [],
  moduleIds: [],
  gzipBytes: 10,
  ...overrides,
});

describe('isForbiddenInitialModule', () => {
  it.each([
    '/repo/apps/web/src/features/home/sales/SalesPanel.tsx',
    '/repo/apps/web/src/features/checkout/CheckoutPage.tsx',
    '/repo/apps/web/src/features/member/SpaceFeedPage.tsx',
    '/repo/apps/web/src/features/member/future-search.ts',
    '/repo/apps/web/src/features/auth/LoginPage.tsx',
    '/repo/apps/web/src/i18n/pl.ts',
    '/repo/node_modules/.pnpm/@tiptap+core@3.0.0/node_modules/@tiptap/core/dist/index.js',
    '/repo/node_modules/.pnpm/prosemirror-view@1.0.0/node_modules/prosemirror-view/dist/index.js',
    '/repo/node_modules/.pnpm/linkifyjs@4.0.0/node_modules/linkifyjs/dist/linkify.mjs',
    '/repo/node_modules/.pnpm/qrcode@1.5.0/node_modules/qrcode/lib/browser.js',
    '/repo/node_modules/.pnpm/@mui+x-tree-view@8.0.0/node_modules/@mui/x-tree-view/index.js',
    '/repo/node_modules/.pnpm/@mui+x-data-grid@8.0.0/node_modules/@mui/x-data-grid/index.js?commonjs-proxy',
    'C:\\repo\\apps\\web\\src\\features\\member\\CourseTree.tsx',
  ])('keeps %s out of the initial chunks', (moduleId) => {
    expect(isForbiddenInitialModule(moduleId)).toBe(true);
  });

  it.each([
    '/repo/apps/web/src/features/member/lesson-search.ts',
    '/repo/apps/web/src/features/home/marketing/marketing-search.ts',
    '/repo/apps/web/src/features/home/sales/order-filters.ts',
    '/repo/apps/web/src/features/format.ts',
    '/repo/apps/web/src/routes/member-search.ts',
    '/repo/apps/web/src/i18n/en.ts',
    '/repo/node_modules/.pnpm/@mui+material@9.0.0/node_modules/@mui/material/Button/Button.js',
  ])('allows %s in the initial chunks', (moduleId) => {
    expect(isForbiddenInitialModule(moduleId)).toBe(false);
  });
});

describe('checkBundleBudget', () => {
  it('counts the entry and its transitive static imports as initial JavaScript', () => {
    const report = checkBundleBudget(
      [
        chunk({ fileName: 'index.js', isEntry: true, staticImports: ['vendor.js'], gzipBytes: 400 }),
        chunk({ fileName: 'vendor.js', staticImports: ['runtime.js', 'index.js'], gzipBytes: 300 }),
        chunk({ fileName: 'runtime.js', gzipBytes: 200 }),
        chunk({ fileName: 'panel.js', staticImports: ['vendor.js'], gzipBytes: 450 }),
      ],
      budget,
    );

    expect(report.initialChunks.map((initial) => initial.fileName)).toEqual(['index.js', 'vendor.js', 'runtime.js']);
    expect(report.lazyChunks.map((lazy) => lazy.fileName)).toEqual(['panel.js']);
    expect(report.initialGzipBytes).toBe(900);
    expect(report.violations).toEqual([]);
  });

  it('reports initial JavaScript over its budget', () => {
    const report = checkBundleBudget([chunk({ fileName: 'index.js', isEntry: true, gzipBytes: 1_100 })], budget);

    expect(report.violations).toEqual(['initial JavaScript is 1.1 kB gzip, over the 1.0 kB budget']);
  });

  it('holds a named lazy chunk to its own budget and every other lazy chunk to the shared one', () => {
    const report = checkBundleBudget(
      [
        chunk({ fileName: 'index.js', isEntry: true }),
        chunk({ fileName: 'assets/panel-a1b2.js', name: 'panel', gzipBytes: 600 }),
        chunk({ fileName: 'assets/member-c3d4.js', name: 'member', gzipBytes: 200 }),
        chunk({ fileName: 'assets/login-e5f6.js', name: 'login', gzipBytes: 100 }),
      ],
      budget,
    );

    expect(report.violations).toEqual([
      'lazy chunk assets/panel-a1b2.js is 0.6 kB gzip, over its 0.5 kB budget',
      'lazy chunk assets/member-c3d4.js is 0.2 kB gzip, over its 0.1 kB budget',
    ]);
  });

  it('names every lazy-only module that leaked into an initial chunk', () => {
    const report = checkBundleBudget(
      [
        chunk({
          fileName: 'index.js',
          isEntry: true,
          staticImports: ['vendor.js'],
          moduleIds: ['/repo/apps/web/src/main.tsx', '/repo/apps/web/src/features/member/SpaceFeedPage.tsx'],
        }),
        chunk({ fileName: 'vendor.js', moduleIds: ['/repo/node_modules/.pnpm/qrcode@1.5.0/node_modules/qrcode/lib/browser.js'] }),
        chunk({ fileName: 'member.js', moduleIds: ['/repo/apps/web/src/features/member/CourseTree.tsx'] }),
      ],
      budget,
    );

    expect(report.violations).toEqual([
      'initial chunk index.js contains lazy-only module apps/web/src/features/member/SpaceFeedPage.tsx',
      'initial chunk vendor.js contains lazy-only module qrcode/lib/browser.js',
    ]);
  });
});

describe('formatKilobytes', () => {
  it('prints decimal kilobytes with one fraction digit', () => {
    expect(formatKilobytes(560_970)).toBe('561.0 kB');
  });
});

const ENTRY = 'virtual:entry';
const LAZY_ROUTE = '/repo/apps/web/src/routes/panel.tsx';
const EDITOR = '/repo/node_modules/@tiptap/core/dist/index.js';

const virtualApp = (modules: Readonly<Record<string, string>>): Plugin => ({
  name: 'virtual-app',
  resolveId: (source) => (source in modules ? source : undefined),
  load: (id) => modules[id],
});

const buildVirtualApp = (modules: Readonly<Record<string, string>>, limits: BundleBudget) =>
  build({
    configFile: false,
    logLevel: 'silent',
    plugins: [virtualApp(modules), webBundleBudget(limits)],
    build: { write: false, rollupOptions: { input: ENTRY } },
  });

describe('webBundleBudget', () => {
  it('passes a build whose chunks fit the budget', async () => {
    await expect(
      buildVirtualApp(
        { [ENTRY]: `import(${JSON.stringify(LAZY_ROUTE)});`, [LAZY_ROUTE]: 'export const Panel = "panel";' },
        { initialGzipBytes: 50_000, namedLazyChunkGzipBytes: {}, otherLazyChunkGzipBytes: 50_000 },
      ),
    ).resolves.toBeDefined();
  });

  it('fails a build whose lazy chunk outgrows its budget', async () => {
    await expect(
      buildVirtualApp(
        { [ENTRY]: `import(${JSON.stringify(LAZY_ROUTE)});`, [LAZY_ROUTE]: 'export const Panel = "panel";' },
        { initialGzipBytes: 50_000, namedLazyChunkGzipBytes: { panel: 1 }, otherLazyChunkGzipBytes: 50_000 },
      ),
    ).rejects.toThrow(/Web bundle budget exceeded:\n- lazy chunk assets\/panel-.+\.js is .+ kB gzip, over its 0\.0 kB budget/);
  });

  it('fails a build that pulls the editor into the entry chunk', async () => {
    await expect(
      buildVirtualApp(
        { [ENTRY]: `import { editor } from ${JSON.stringify(EDITOR)}; globalThis.editor = editor;`, [EDITOR]: 'export const editor = "tiptap";' },
        { initialGzipBytes: 50_000, namedLazyChunkGzipBytes: {}, otherLazyChunkGzipBytes: 50_000 },
      ),
    ).rejects.toThrow('contains lazy-only module @tiptap/core/dist/index.js');
  });

  it('budgets every route chunk the application splits out', () => {
    expect(Object.keys(WEB_BUNDLE_BUDGET.namedLazyChunkGzipBytes)).toEqual([
      'panel',
      'MarkdownEditorCore',
      'StudioDataGrid',
      'member',
      'panel-marketing',
      'checkout',
      'pl',
    ]);
  });
});
