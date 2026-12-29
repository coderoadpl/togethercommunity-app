import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('lists failing the erased buyer\'s pending zero-value checkout fulfilments among the erasure steps', () => {
  const guide = readFileSync(new URL('../docs/member-erasure.md', import.meta.url), 'utf8');
  const steps = guide.split('`MemberErasurePort.pseudonymize` then runs.')[1]?.split('\nThe erasure response reports')[0];
  expect(steps).toContain('`free_checkout_fulfilments`');
  expect(steps).toContain('`member_erased`');
  expect(steps).toContain('Completed and failed rows keep');
});
