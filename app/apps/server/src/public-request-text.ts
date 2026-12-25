import { getPath, tryDecode } from 'hono/utils/url';

import { storableText } from '#core/domain/index.js';

import { routePathMatches } from './route-path-matches.js';

const ENCODED_NUL = '%00';
const PERCENT_ENCODED_RUN = /(?:%[0-9a-f]{2})+/giu;
const pathsRefusedByTheirSchemas = [
  '/api/m2m/shop/courses/',
  '/api/m2m/shop/lessons/',
  '/api/m2m/shop/modules/',
  '/api/m2m/shop/coupons/',
];

const keepsNulEncoded = (route: string): boolean =>
  route.includes('/:') && !pathsRefusedByTheirSchemas.some((prefix) => route.startsWith(prefix));

export const storableParameter = (value: string): string =>
  storableText(value) ? value : value.replaceAll('\u0000', ENCODED_NUL);

const withoutDecodableNul = (path: string): string =>
  path.replaceAll('\u0000', ENCODED_NUL).replace(PERCENT_ENCODED_RUN, (run) =>
    tryDecode(run, decodeURIComponent).includes('\u0000') ? run.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL)) : run);

export const storableRequestPath = (request: Request, routes: readonly { path: string }[]): string => {
  const path = getPath(request);
  const storablePath = withoutDecodableNul(path);
  return storablePath !== path && routes.some((route) => keepsNulEncoded(route.path) && routePathMatches(route.path, path)) ? storablePath : path;
};

export const withStorableQuery = (request: Request): Request => {
  const url = new URL(request.url);
  if (!url.search.includes(ENCODED_NUL)) return request;
  url.search = url.search.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL));
  return new Request(url, request);
};
