import type { Plugin } from 'vite';

import { checkBundleBudget, formatKilobytes, type BundleBudget, type MeasuredChunk } from './bundle-budget.js';

export const WEB_BUNDLE_BUDGET: BundleBudget = {
  initialGzipBytes: 590_000,
  namedLazyChunkGzipBytes: {
    panel: 190_000,
    MarkdownEditorCore: 160_000,
    StudioDataGrid: 135_000,
    member: 65_000,
    'panel-marketing': 37_000,
    checkout: 35_000,
    pl: 115_000,
  },
  otherLazyChunkGzipBytes: 20_000,
};

const gzipByteLength = async (code: string): Promise<number> => {
  const compressed = new Blob([code]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(compressed).arrayBuffer()).byteLength;
};

export const webBundleBudget = (budget: BundleBudget = WEB_BUNDLE_BUDGET): Plugin => ({
  name: 'together-web-bundle-budget',
  apply: 'build',
  async generateBundle(_options, bundle) {
    const chunks: MeasuredChunk[] = [];
    for (const output of Object.values(bundle)) {
      if (output.type !== 'chunk') continue;
      chunks.push({
        name: output.name,
        fileName: output.fileName,
        isEntry: output.isEntry,
        staticImports: output.imports,
        moduleIds: Object.keys(output.modules),
        gzipBytes: await gzipByteLength(output.code),
      });
    }

    const report = checkBundleBudget(chunks, budget);
    if (report.violations.length > 0) {
      this.error(`Web bundle budget exceeded:\n${report.violations.map((violation) => `- ${violation}`).join('\n')}`);
    }
    this.info(`Web bundle budget: initial JavaScript ${formatKilobytes(report.initialGzipBytes)} gzip of ${formatKilobytes(budget.initialGzipBytes)}, ${report.lazyChunks.length} lazy chunks within their budgets`);
  },
});
