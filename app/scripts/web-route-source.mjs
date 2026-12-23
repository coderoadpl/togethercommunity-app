import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

export const readWebRouteSource = () => readFileSync(new URL('../apps/web/src/app-router.tsx', import.meta.url), 'utf8');
