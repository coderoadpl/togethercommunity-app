import { beforeAll } from 'vitest';

import { preloadDictionaries } from './language.js';

beforeAll(() => preloadDictionaries());
