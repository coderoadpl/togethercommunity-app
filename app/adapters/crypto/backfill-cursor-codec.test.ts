import { expect, it } from 'vitest';

import type { ErasureBackfillCursor } from '#core/domain/index.js';

import { createBackfillCursorCodec } from './backfill-cursor-codec.js';

it('authenticates a randomly sealed cursor and rejects changed bytes or a different key', () => {
  const codec = createBackfillCursorCodec(Buffer.alloc(32, 17).toString('base64'));
  const rotated = createBackfillCursorCodec(Buffer.alloc(32, 18).toString('base64'));
  const state = { v: 1, mode: 'apply', tenantFilter: 'workspace', runStartedAt: '2026-10-10T12:00:00.000Z', runId: 'test-run',
    checked: true, checkedWorkspaces: [{ id: 'workspace', keyConfirmed: true }],
    phase: 'suppressions', tenantId: 'workspace', position: 'hidden-address-key' } satisfies ErasureBackfillCursor;
  const token = codec.seal(state);
  expect(token).not.toBe(codec.seal(state));
  expect(Buffer.from(token, 'base64url').toString('utf8')).not.toContain(state.position);
  expect(codec.open(token)).toEqual(state);
  expect(rotated.open(token)).toBeNull();
  const changed = Buffer.from(token, 'base64url');
  changed[15] = (changed[15] ?? 0) ^ 1;
  expect(codec.open(changed.toString('base64url'))).toBeNull();
  expect(codec.open(`${token}=`)).toBeNull();
});
