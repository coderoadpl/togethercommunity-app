export interface MeasuredChunk {
  name: string;
  fileName: string;
  isEntry: boolean;
  staticImports: readonly string[];
  moduleIds: readonly string[];
  gzipBytes: number;
}

export interface BundleBudget {
  initialGzipBytes: number;
  namedLazyChunkGzipBytes: Readonly<Record<string, number>>;
  otherLazyChunkGzipBytes: number;
}

export interface BundleReport {
  initialChunks: readonly MeasuredChunk[];
  lazyChunks: readonly MeasuredChunk[];
  initialGzipBytes: number;
  violations: readonly string[];
}

const FORBIDDEN_INITIAL_MODULES: readonly RegExp[] = [
  /\/apps\/web\/src\/features\/(home|checkout|member|auth)\//,
  /\/node_modules\/@tiptap\//,
  /\/node_modules\/prosemirror-[^/]+\//,
  /\/node_modules\/linkifyjs\//,
  /\/node_modules\/qrcode\//,
  /\/node_modules\/@mui\/x-tree-view\//,
  /\/node_modules\/@mui\/x-data-grid\//,
];

const ALLOWED_INITIAL_LEAVES = [
  'apps/web/src/features/member/lesson-search.ts',
  'apps/web/src/features/home/marketing/marketing-search.ts',
  'apps/web/src/features/home/sales/order-filters.ts',
  'apps/web/src/routes/member-search.ts',
] as const;

const withoutQuery = (moduleId: string): string => moduleId.replaceAll('\\', '/').split('?')[0] ?? '';

export const isForbiddenInitialModule = (moduleId: string): boolean => {
  const path = withoutQuery(moduleId);
  if (ALLOWED_INITIAL_LEAVES.some((leaf) => path.endsWith(leaf))) return false;
  return FORBIDDEN_INITIAL_MODULES.some((forbidden) => forbidden.test(path));
};

const shortModulePath = (moduleId: string): string =>
  withoutQuery(moduleId).replace(/^.*\/node_modules\//, '').replace(/^.*\/apps\/web\/src\//, 'apps/web/src/');

const initialFileNames = (chunks: readonly MeasuredChunk[]): ReadonlySet<string> => {
  const byFileName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const reached = new Set<string>();
  const pending = chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName);
  for (let fileName = pending.pop(); fileName !== undefined; fileName = pending.pop()) {
    if (reached.has(fileName)) continue;
    reached.add(fileName);
    pending.push(...(byFileName.get(fileName)?.staticImports ?? []));
  }
  return reached;
};

export const formatKilobytes = (bytes: number): string => `${(bytes / 1000).toFixed(1)} kB`;

export const checkBundleBudget = (
  chunks: readonly MeasuredChunk[],
  budget: BundleBudget,
): BundleReport => {
  const initial = initialFileNames(chunks);
  const initialChunks = chunks.filter((chunk) => initial.has(chunk.fileName));
  const lazyChunks = chunks.filter((chunk) => !initial.has(chunk.fileName));
  const initialGzipBytes = initialChunks.reduce((total, chunk) => total + chunk.gzipBytes, 0);

  const violations = [
    ...(initialGzipBytes > budget.initialGzipBytes
      ? [`initial JavaScript is ${formatKilobytes(initialGzipBytes)} gzip, over the ${formatKilobytes(budget.initialGzipBytes)} budget`]
      : []),
    ...lazyChunks.flatMap((chunk) => {
      const limit = budget.namedLazyChunkGzipBytes[chunk.name] ?? budget.otherLazyChunkGzipBytes;
      return chunk.gzipBytes > limit
        ? [`lazy chunk ${chunk.fileName} is ${formatKilobytes(chunk.gzipBytes)} gzip, over its ${formatKilobytes(limit)} budget`]
        : [];
    }),
    ...initialChunks.flatMap((chunk) =>
      chunk.moduleIds
        .filter(isForbiddenInitialModule)
        .map((moduleId) => `initial chunk ${chunk.fileName} contains lazy-only module ${shortModulePath(moduleId)}`)),
  ];

  return { initialChunks, lazyChunks, initialGzipBytes, violations };
};
