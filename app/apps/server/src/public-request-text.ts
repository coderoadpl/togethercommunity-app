import { getPath } from 'hono/utils/url';

import { storableText } from '#core/domain/index.js';

import { routePathMatches } from './route-path-matches.js';

const ENCODED_NUL = '%00';
const pathsRefusedByTheirSchemas = ['/api/m2m/shop/courses/', '/api/m2m/shop/lessons/', '/api/m2m/shop/coupons/'];

const keepsNulEncoded = (route: string): boolean =>
  route.includes('/:') && !pathsRefusedByTheirSchemas.some((prefix) => route.startsWith(prefix));

export const storableParameter = (value: string): string =>
  storableText(value) ? value : value.replaceAll('\u0000', ENCODED_NUL);

export const storableRequestPath = (request: Request, routes: readonly { path: string }[]): string => {
  const path = getPath(request);
  if (storableText(path) || !routes.some((route) => keepsNulEncoded(route.path) && routePathMatches(route.path, path))) return path;
  return path.replaceAll('\u0000', encodeURIComponent(ENCODED_NUL));
};

export const withStorableQuery = (request: Request): Request => {
  const url = new URL(request.url);
  if (!url.search.includes(ENCODED_NUL)) return request;
  url.search = url.search.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL));
  return new Request(url, request);
};
