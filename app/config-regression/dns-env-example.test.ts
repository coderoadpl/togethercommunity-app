import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { expect, it } from 'vitest';

it.each(['.env.example', '.env.self-host.example'])('ships %s with DNS mode disabled', (file) => {
  const example = parseEnv(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  expect(example.DOMAIN_PROVISIONER).toBe('');
  expect(example.DOMAIN_CHECK_SECRET).toBe('');
});
