import { afterEach, expect, it, vi } from 'vitest';

import { appError, err, ok } from '#core/domain/index.js';

import { runBuyerTimeline } from './buyer-timeline-commands.js';

const oldExitCode = process.exitCode;
const page = { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) };
afterEach(() => { vi.restoreAllMocks(); process.exitCode = oldExitCode; });

it('continues a contact timeline from --before with one JSON reply', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const getContactTimeline = vi.fn(async () => ok(page));
  await runBuyerTimeline({ json: true, api: { getContactTimeline, getOrderTimeline: vi.fn() } }, 'contact', 'parent', { before: 'next' });
  expect(getContactTimeline).toHaveBeenCalledExactlyOnceWith('parent', { cursor: 'next' });
  expect(log).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: true, data: page }, null, 2));
});

it('uses the conflict exit code and gives the way back to the first page', async () => {
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const getOrderTimeline = vi.fn(async () => err(appError('owner_revision_stale', 'Buyer timeline owner changed; rerun without --before')));
  await runBuyerTimeline({ json: false, api: { getOrderTimeline, getContactTimeline: vi.fn() } }, 'order', 'parent', { before: 'old' });
  expect(process.exitCode).toBe(6);
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining('rerun without --before'));
});
