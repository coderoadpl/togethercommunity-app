import { getPath } from 'hono/utils/url';

import { storableText } from '#core/domain/index.js';

import { PUBLIC_ROUTE_MANIFEST } from './public-route-manifest.js';
import { routePathMatches } from './route-path-matches.js';

const ENCODED_NUL = '%00';
const publicParameterPaths = PUBLIC_ROUTE_MANIFEST.map(({ path }) => path).filter((path) => path.includes('/:'));

export const storableParameter = (value: string): string =>
  storableText(value) ? value : value.replaceAll('\u0000', ENCODED_NUL);

export const publicRequestPath = (request: Request): string => {
  const path = getPath(request);
  if (storableText(path) || !publicParameterPaths.some((route) => routePathMatches(route, path))) return path;
  return path.replaceAll('\u0000', encodeURIComponent(ENCODED_NUL));
};

export const withStorableQuery = (request: Request): Request => {
  const url = new URL(request.url);
  if (!url.search.includes(ENCODED_NUL)) return request;
  url.search = url.search.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL));
  return new Request(url, request);
};
