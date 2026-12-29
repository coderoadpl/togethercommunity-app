import { describe, expect, it, vi } from 'vitest';

import { surfaceKeySchema, type SurfaceKey } from '#core/domain/surface-domain.js';
import { surfacePathOwner } from '#core/domain/surface-path.js';

import { createAppRouter } from './app-router.js';

const lazyImporters = vi.hoisted(() => new Map<unknown, () => Promise<unknown>>());

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lazyRouteComponent: (importer: () => Promise<unknown>) => {
    const component = () => null;
    lazyImporters.set(component, importer);
    return component;
  },
}));

const SOURCES = import.meta.glob<string>(
  ['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}', '!./**/*.stories.tsx', '!./test/**', '!./stories/**'],
  { query: '?raw', import: 'default', eager: true },
);

const ROUTE_MODULES = import.meta.glob('./routes/*.{ts,tsx}');

const SHELL_ENTRIES = ['./main.tsx', './app-router.tsx'];

const SURFACE_SETS: SurfaceKey[][] = surfaceKeySchema.options.reduce<SurfaceKey[][]>(
  (sets, surface) => [...sets, ...sets.map((set) => [...set, surface])],
  [[]],
);

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gmu;

const IN_APP_TARGET = /\bto(?:=\{?|:)\s*(?:'(\/[^']*)'|"(\/[^"]*)"|`(\/[^`]*)`)/gu;

const resolveImport = (from: string, specifier: string, files: ReadonlySet<string>): string | null => {
  const base = new URL(specifier, `file:///src/${from.slice(2)}`).pathname.replace(/^\/src\//u, './');
  const stem = base.replace(/\.js$/u, '');
  return [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`].find((file) => files.has(file)) ?? null;
};

const reachableFiles = (
  sources: Readonly<Record<string, string>>,
  entries: readonly string[],
  enters: (file: string) => boolean = () => true,
): Set<string> => {
  const files = new Set(Object.keys(sources));
  const seen = new Set<string>();
  const pending = [...entries];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, specifier = ''] of (sources[file] ?? '').matchAll(IMPORT_SPECIFIER)) {
      const target = resolveImport(file, specifier, files);
      if (target !== null && enters(target)) pending.push(target);
    }
  }
  return seen;
};

const inAppTargets = (source: string): string[] =>
  [...source.matchAll(IN_APP_TARGET)].map(([, single, double, template]) =>
    (single ?? double ?? template ?? '')
      .replaceAll(/\$\{[^}]*\}/gu, 'sample')
      .replace(/[?#].*$/su, '')
      .replace(/(.)\/$/u, '$1'),
  );

const routePattern = (fullPath: string): RegExp => {
  const segments = fullPath.replace(/(.)\/$/u, '$1').split('/').map((segment) => {
    if (segment === '$') return '.*';
    return segment.startsWith('$') ? '[^/]+' : segment.replaceAll(/[.*+?^()|[\]\\]/gu, '\\$&');
  });
  return new RegExp(`^${segments.join('/') || '/'}$`, 'u');
};

const moduleFiles = async (): Promise<Map<unknown, string>> => {
  const byNamespace = new Map<unknown, string>();
  for (const [file, load] of Object.entries(ROUTE_MODULES)) byNamespace.set(await load(), file);
  return byNamespace;
};

type HostRouting = { routes: RegExp[]; renderedFiles: Set<string> };

const hostRouting = async (surfaces: readonly SurfaceKey[], files: Map<unknown, string>, shell: ReadonlySet<string>): Promise<HostRouting> => {
  const routes = Object.values(createAppRouter(surfaces).routesById).filter((route) => !route.isRoot);
  const entries: string[] = [];
  for (const route of routes) {
    const importer = lazyImporters.get(route.options.component);
    const file = importer === undefined ? undefined : files.get(await importer());
    if (file !== undefined) entries.push(file);
  }
  return {
    routes: routes.map((route) => routePattern(route.fullPath)),
    renderedFiles: new Set([...shell, ...reachableFiles(SOURCES, entries)]),
  };
};

const crossSurfaceTransitions = (
  sources: Readonly<Record<string, string>>,
  everyHostRoutes: readonly RegExp[],
  hosts: ReadonlyArray<{ surfaces: readonly SurfaceKey[]; routing: HostRouting }>,
): string[] => {
  const offenders = new Set<string>();
  for (const { surfaces, routing } of hosts) {
    for (const file of routing.renderedFiles) {
      for (const target of inAppTargets(sources[file] ?? '')) {
        const ownedByAnotherSurface = everyHostRoutes.some((route) => route.test(target)) && !routing.routes.some((route) => route.test(target));
        const renderedByTheServer = surfacePathOwner(target) === 'storefront';
        if (ownedByAnotherSurface || renderedByTheServer) offenders.add(`${file} → ${target} (host serving ${surfaces.join(', ') || 'no surface'})`);
      }
    }
  }
  return [...offenders].sort();
};

const appHosts = async () => {
  const files = await moduleFiles();
  const shell = reachableFiles(SOURCES, SHELL_ENTRIES, (file) => !file.startsWith('./routes/'));
  const hosts = await Promise.all(SURFACE_SETS.map(async (surfaces) => ({ surfaces, routing: await hostRouting(surfaces, files, shell) })));
  const everyHost = hosts.at(-1);
  if (everyHost === undefined) throw new Error('no surface sets');
  return { hosts, everyHostRoutes: everyHost.routing.routes };
};

describe('cross-surface links', () => {
  it('never transition in-app to a route that the host rendering the link does not serve', async () => {
    const { hosts, everyHostRoutes } = await appHosts();

    expect(hosts.every(({ routing }) => routing.renderedFiles.size > SHELL_ENTRIES.length)).toBe(true);
    expect(crossSurfaceTransitions(SOURCES, everyHostRoutes, hosts)).toEqual([]);
  });

  it('reports an in-app transition from a member page to a Studio route', async () => {
    const { hosts, everyHostRoutes } = await appHosts();
    const sources = {
      ...SOURCES,
      './features/member/StartPage.tsx': `${SOURCES['./features/member/StartPage.tsx'] ?? ''}\nconst Offender = () => <Link to="/panel/products">Studio</Link>;`,
    };

    expect(crossSurfaceTransitions(sources, everyHostRoutes, hosts)).toContain(
      './features/member/StartPage.tsx → /panel/products (host serving member)',
    );
  });

  it.each([
    { target: "'/shop'", reported: '/shop' },
    { target: '`/p/${encodeURIComponent(product.slug)}`', reported: '/p/sample' },
  ])('reports an in-app transition from the home offer section to the storefront path $reported on every host', async ({ target, reported }) => {
    const { hosts, everyHostRoutes } = await appHosts();
    const section = './features/member/AnonOfferSection.tsx';
    const sources = { ...SOURCES, [section]: `${SOURCES[section] ?? ''}\nconst Offender = () => <Link to={${target}}>Shop</Link>;` };

    const reports = crossSurfaceTransitions(sources, everyHostRoutes, hosts);

    expect(reports).toContain(`${section} → ${reported} (host serving member)`);
    expect(reports).toContain(`${section} → ${reported} (host serving studio, member, storefront, checkout)`);
  });

  it('reads string, template and object targets and the imports that reach them', () => {
    const source = [
      "import { A } from './a.js';",
      "const B = lazy(() => import('../b/index.js'));",
      '<Button to="/start" />',
      "navigate({ to: '/my/products' });",
      '<Link to={`/checkout/${encodeURIComponent(id)}?step=1`} />',
      '<Link to={target} />',
      '<a href="/panel" />',
    ].join('\n');

    expect(inAppTargets(source)).toEqual(['/start', '/my/products', '/checkout/sample']);
    expect([...reachableFiles({ './x/entry.tsx': source, './x/a.ts': '', './b/index.tsx': '' }, ['./x/entry.tsx'])].sort()).toEqual([
      './b/index.tsx',
      './x/a.ts',
      './x/entry.tsx',
    ]);
  });
});
