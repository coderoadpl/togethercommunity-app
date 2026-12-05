import { afterEach, expect, it, vi } from 'vitest';

import { appError, err, ok, type BuyerTimelinePage } from '#core/domain/index.js';

import { runBuyerNote, runBuyerTimeline } from './buyer-timeline-commands.js';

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

it('keeps multiline note text in one terminal row without changing JSON', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const createdAt = '2026-11-25T10:00:00.000Z';
  const timeline: BuyerTimelinePage = { ...page, nextCursor: 'next', entries: [{
    id: 'note', createdAt, channel: 'note', direction: 'internal', author: 'staff', authorEmail: 'staff@example.test',
    subject: null, bodyText: 'First paragraph\nSecond paragraph', status: null, deliveryStatus: null,
  }] };
  const api = { getOrderTimeline: vi.fn(async () => ok(timeline)), getContactTimeline: vi.fn() };
  await runBuyerTimeline({ json: false, api }, 'order', 'parent', {});
  expect(log).toHaveBeenCalledExactlyOnceWith([
    [createdAt, 'note', 'internal', 'staff@example.test', 'First paragraph\\u000aSecond paragraph'].join('\t'),
    `owner revision: ${page.ownerRevision}`, 'next cursor: next',
  ].join('\n'));
  log.mockClear();
  await runBuyerTimeline({ json: true, api }, 'order', 'parent', {});
  expect(log).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: true, data: timeline }, null, 2));
});

it('uses the stale-owner exit code and gives the way back to the first page', async () => {
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const getOrderTimeline = vi.fn(async () => err(appError('owner_revision_stale', 'Buyer timeline owner changed; rerun without --before')));
  await runBuyerTimeline({ json: false, api: { getOrderTimeline, getContactTimeline: vi.fn() } }, 'order', 'parent', { before: 'old' });
  expect(process.exitCode).toBe(39);
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining('rerun without --before'));
});

it.each(['contact', 'order'] as const)('sends the revision from a separate %s read and refuses a stale note', async (scope) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  let current = page.ownerRevision;
  const written: string[] = [];
  const read = vi.fn(async () => ok({ ...page, ownerRevision: current }));
  const post = vi.fn(async (_id: string, input: { body: string; ownerRevision: string }) => {
    if (input.ownerRevision !== current) return err(appError('owner_revision_stale', 'Owner changed', { ownerRevision: current }));
    written.push(input.body);
    throw new Error('The stale note should not be written');
  });
  const api = { getContactTimeline: read, getOrderTimeline: read, addContactBuyerNote: post, addOrderBuyerNote: post };
  await runBuyerTimeline({ json: false, api }, scope, 'parent', {});
  expect(log).toHaveBeenCalledWith(expect.stringContaining(page.ownerRevision));
  current = 'b'.repeat(64);
  await runBuyerNote({ json: false, api }, scope, 'parent', { revision: page.ownerRevision, body: 'Internal note' });
  expect(read).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledExactlyOnceWith('parent', { body: 'Internal note', ownerRevision: page.ownerRevision });
  expect(written).toEqual([]);
  expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/rerun.*timeline/i));
  expect(process.exitCode).toBe(39);
});

it('does not post a note without the revision from a successful read', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const read = vi.fn(async () => err(appError('forbidden', 'Timeline access denied')));
  const post = vi.fn();
  const api = { getOrderTimeline: read, getContactTimeline: read, addOrderBuyerNote: post, addContactBuyerNote: post };
  await runBuyerTimeline({ json: true, api }, 'contact', 'parent', {});
  expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Timeline access denied'));
  log.mockClear();
  await runBuyerNote({ json: true, api }, 'contact', 'parent', { body: 'Internal note' });
  expect(post).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Invalid note options'));
});
