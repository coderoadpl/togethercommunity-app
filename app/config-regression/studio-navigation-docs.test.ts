import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents the current owner proposal entry points without browser-memory gating', () => {
  const doc = readFileSync(new URL('../docs/change-proposals.md', import.meta.url), 'utf8');
  const ownerPanel = doc.split('## Owner panel')[1]?.split('**Waiting for you**')[0] ?? '';
  for (const entry of ['Overview', 'Integrations', 'Settings', 'command palette', 'pending > 0']) {
    expect(ownerPanel).toContain(entry);
  }
  expect(ownerPanel).not.toContain('Offer group');
  expect(ownerPanel).not.toContain('local storage');
  expect(ownerPanel).not.toContain('remembered answer');
});
