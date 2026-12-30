import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

export const readWebRouteSource = () => readFileSync(new URL('../apps/web/src/app-router.tsx', import.meta.url), 'utf8');

export const readWebAuthPathConstants = () => [
  ...readFileSync(new URL('../apps/web/src/lib/auth-return.ts', import.meta.url), 'utf8').matchAll(/^export const (\w+_PATH) = '([^']*)';$/gmu),
].map(([, name = '', path = '']) => [name, path]);
