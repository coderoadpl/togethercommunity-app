import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents explicit month loading from the Orders export menu', () => {
  const guide = readFileSync(new URL('../docs/invoicing.md', import.meta.url), 'utf8');
  const summary = guide.split('## Uninvoiced consumer sales summary')[1]?.split('\n## ')[0];
  expect(summary).toContain('**Export** → **Consumer sales without invoice (WEW)**');
  expect(summary).toContain('**Load month**');
  expect(summary).not.toContain('defaults to the previous calendar month');
});
