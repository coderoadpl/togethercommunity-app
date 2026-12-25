import { getPath, tryDecode } from 'hono/utils/url';

import { storableText } from '#core/domain/index.js';

import { PUBLIC_ROUTE_MANIFEST } from './public-route-manifest.js';
import { routePathMatches } from './route-path-matches.js';

const ENCODED_NUL = '%00';
const PERCENT_ENCODED_RUN = /(?:%[0-9a-f]{2})+/giu;
const publicParameterPaths = PUBLIC_ROUTE_MANIFEST.map(({ path }) => path).filter((path) => path.includes('/:'));

export const storableParameter = (value: string): string =>
  storableText(value) ? value : value.replaceAll('\u0000', ENCODED_NUL);

const withoutDecodableNul = (path: string): string =>
  path.replaceAll('\u0000', ENCODED_NUL).replace(PERCENT_ENCODED_RUN, (run) =>
    tryDecode(run, decodeURIComponent).includes('\u0000') ? run.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL)) : run);

export const publicRequestPath = (request: Request): string => {
  const path = getPath(request);
  const storablePath = withoutDecodableNul(path);
  return storablePath !== path && publicParameterPaths.some((route) => routePathMatches(route, path)) ? storablePath : path;
};

export const withStorableQuery = (request: Request): Request => {
  const url = new URL(request.url);
  if (!url.search.includes(ENCODED_NUL)) return request;
  url.search = url.search.replaceAll(ENCODED_NUL, encodeURIComponent(ENCODED_NUL));
  return new Request(url, request);
};
