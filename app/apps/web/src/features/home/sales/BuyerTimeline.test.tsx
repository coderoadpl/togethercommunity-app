import { focusManager } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useCallback, useState } from 'react';
import { expect, it } from 'vitest';

import type { BuyerTimelineEntry } from '#core/domain/index.js';

import { LanguageProvider } from '../../../i18n/index.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { BuyerTimeline } from './BuyerTimeline.js';

const firstRevision = 'a'.repeat(64);
const secondRevision = 'b'.repeat(64);
const entry = (id: string, bodyText: string): BuyerTimelineEntry => ({
  id, channel: 'note', direction: 'internal', author: 'staff', authorEmail: 'staff@example.test',
  createdAt: '2026-11-25T10:00:00.000Z', subject: null, bodyText, status: null, deliveryStatus: null,
});

const TestContactTimeline = ({ readRevision, canWrite = false }: { readRevision: () => string; canWrite?: boolean }) => {
  const [revision, setRevision] = useState(readRevision);
  const refetch = useCallback(async () => { setRevision(readRevision()); }, [readRevision]);
  return <BuyerTimeline scope="contact" tenantId="tenant" scopeId="contact" canWrite={canWrite}
    contactHeader={{ revision, fetching: false, refetch, isCurrent: (expected) => expected === revision }} />;
};

it('renders, paginates and removes every old-owner page after a conflict', async () => {
  const calls: (string | null)[] = [];
  let changed = false;
  server.use(http.get('*/api/marketing/contacts/contact/timeline', ({ request }) => {
    const cursor = new URL(request.url).searchParams.get('cursor');
    calls.push(cursor);
    if (cursor === 'old-last') {
      changed = true;
      return HttpResponse.json({ ok: false, error: { code: 'owner_revision_stale', message: 'Owner changed', details: { ownerRevision: secondRevision } } }, { status: 409 });
    }
    const data = changed ? { entries: [entry('new', 'Current owner')], nextCursor: null, ownerRevision: secondRevision, hasHiddenContactHistory: true }
      : cursor === 'old-next' ? { entries: [entry('old-2', 'Earlier old owner')], nextCursor: 'old-last', ownerRevision: firstRevision }
        : { entries: [entry('old-1', 'Old owner')], nextCursor: 'old-next', ownerRevision: firstRevision };
    return HttpResponse.json({ ok: true, data });
  }));
  const { queryClient } = renderWithProviders(<LanguageProvider><TestContactTimeline readRevision={() => changed ? secondRevision : firstRevision} /></LanguageProvider>);
  expect(await screen.findByText('Old owner')).toBeInTheDocument();
  expect(screen.getByText(en.buyerTimeline.internal)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: en.buyerTimeline.loadMore }));
  expect(await screen.findByText('Earlier old owner')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: en.buyerTimeline.loadMore }));
  expect(await screen.findByText('Current owner')).toBeInTheDocument();
  expect(screen.queryByText('Old owner')).not.toBeInTheDocument();
  expect(screen.queryByText('Earlier old owner')).not.toBeInTheDocument();
  expect(screen.getByText(en.buyerTimeline.hidden)).toBeInTheDocument();
  await waitFor(() => expect(queryClient.getQueryData(['buyer-timeline', 'contact', 'tenant', 'contact', firstRevision])).toBeUndefined());
  expect(calls).toEqual([null, 'old-next', 'old-last', null]);
});

it('opens and closes a sent email preview using the keyboard and renders only inert text', async () => {
  const previewText = '<strong>Printed guide</strong> https://mail.example.invalid/sample';
  const email = { ...entry('sent', ''), channel: 'email', direction: 'outbound', author: 'automatic',
    authorEmail: null, bodyText: null, subject: 'Purchase confirmed', status: 'sent' } as const;
  server.use(http.get('*/api/orders/order/timeline', () => HttpResponse.json({ ok: true, data: {
    entries: [{ ...email, previewText }, { ...email, id: 'protected', subject: 'auth-magic-link' }],
    nextCursor: null, ownerRevision: firstRevision,
  } })));
  renderWithProviders(<LanguageProvider><BuyerTimeline scope="order" tenantId="tenant" scopeId="order" /></LanguageProvider>);
  const user = userEvent.setup();
  const toggle = await screen.findByRole('button', { name: en.buyerTimeline.emailPreview });
  expect(screen.getByText('auth-magic-link')).toBeInTheDocument();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(previewText)).not.toBeInTheDocument();
  expect(screen.queryByText(en.buyerTimeline.emailPreviewNotice)).not.toBeInTheDocument();
  await user.tab();
  expect(toggle).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(en.buyerTimeline.emailPreviewNotice)).toBeVisible();
  const content = screen.getByText(previewText);
  expect(content).toBeVisible();
  expect(content.closest('[id]')?.id).toBe(toggle.getAttribute('aria-controls'));
  expect(content.children).toHaveLength(0);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(content.closest('[id]')?.querySelector('a, iframe, img, form')).toBeNull();
  await user.keyboard(' ');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(previewText)).not.toBeInTheDocument();
});

it('saves internal notes under the current revision, but never retries a draft against a changed owner', async () => {
  let changed = false;
  let saved = false;
  const posted: unknown[] = [];
  server.use(http.get('*/api/orders/order/timeline', () => HttpResponse.json({ ok: true, data: {
    entries: saved && !changed ? [entry('saved', 'First note')] : [], nextCursor: null, ownerRevision: changed ? secondRevision : firstRevision,
  } })));
  server.use(http.post('*/api/orders/order/timeline/notes', async ({ request }) => {
    posted.push(await request.json());
    if (saved && !changed) {
      changed = true;
      return HttpResponse.json({ ok: false, error: { code: 'owner_revision_stale', message: 'Owner changed', details: { ownerRevision: secondRevision } } }, { status: 409 });
    }
    saved = true;
    return HttpResponse.json({ ok: true, data: { entry: entry('saved', 'First note'), ownerRevision: changed ? secondRevision : firstRevision } }, { status: 201 });
  }));
  renderWithProviders(<LanguageProvider><BuyerTimeline scope="order" tenantId="tenant" scopeId="order" canWrite /></LanguageProvider>);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText(en.buyerTimeline.noteBody), 'First note');
  await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
  expect(await screen.findByText('First note')).toBeInTheDocument();
  await user.type(screen.getByLabelText(en.buyerTimeline.noteBody), 'Stale draft');
  await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
  expect(await screen.findByText(en.buyerTimeline.empty)).toBeInTheDocument();
  expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
  expect(screen.queryByText('First note')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(en.buyerTimeline.ownerChanged);
  expect(posted).toEqual([{ body: 'First note', ownerRevision: firstRevision }, { body: 'Stale draft', ownerRevision: firstRevision }]);
  await user.type(screen.getByLabelText(en.buyerTimeline.noteBody), 'New note');
  await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
  await waitFor(() => expect(screen.queryByText(en.buyerTimeline.ownerChanged)).not.toBeInTheDocument());
  expect(posted.at(-1)).toEqual({ body: 'New note', ownerRevision: secondRevision });
});

const erasedNoteRefusal = () => HttpResponse.json({
  ok: false, error: { code: 'buyer_owner_erased', message: 'Buyer information was erased' },
}, { status: 409 });

it.each([200, 500])('clears a refused note and old contact history before the fresh read returns %s', async (status) => {
  let erased = false;
  let readStarted = false;
  let releaseRead = () => {};
  const holdRead = new Promise<void>((resolve) => { releaseRead = resolve; });
  let nextStatus = status;
  let headerReads = 0;
  const posted: unknown[] = [];
  server.use(http.get('*/api/marketing/contacts/contact/timeline', async () => {
    if (erased) {
      readStarted = true;
      await holdRead;
      if (nextStatus === 500) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Read unavailable' } }, { status: 500 });
    }
    const masked = { ...entry('private', ''), author: null, authorEmail: null, bodyText: null };
    return HttpResponse.json({ ok: true, data: {
      entries: erased ? [masked] : [entry('private', 'Previously loaded note')], nextCursor: null,
      ownerRevision: erased ? secondRevision : firstRevision,
    } });
  }));
  server.use(http.post('*/api/marketing/contacts/contact/timeline/notes', async ({ request }) => {
    posted.push(await request.json());
    erased = true;
    return erasedNoteRefusal();
  }));
  const { queryClient } = renderWithProviders(<LanguageProvider><TestContactTimeline canWrite readRevision={() => {
    headerReads += 1;
    return erased ? secondRevision : firstRevision;
  }} /></LanguageProvider>);
  const user = userEvent.setup();
  const draft = await screen.findByLabelText(en.buyerTimeline.noteBody);
  await user.type(draft, 'Submitted draft');
  expect(screen.getByText('Previously loaded note')).toBeInTheDocument();
  try {
    await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
    await waitFor(() => expect(readStarted).toBe(true));
    expect(await screen.findByRole('status')).toHaveTextContent(en.buyerTimeline.loading);
    expect(screen.queryByText('Previously loaded note')).not.toBeInTheDocument();
    expect(draft).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
    expect(queryClient.getQueryData(['buyer-timeline', 'contact', 'tenant', 'contact', firstRevision])).toBeUndefined();
    expect(headerReads).toBe(2);
  } finally {
    releaseRead();
  }
  if (status === 500) {
    expect(await screen.findByText(en.buyerTimeline.error)).toBeInTheDocument();
    expect(screen.queryByText('Previously loaded note')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
    nextStatus = 200;
    await user.click(screen.getByRole('button', { name: en.buyerTimeline.retry }));
  }
  expect(await screen.findByRole('listitem')).toHaveTextContent(en.buyerTimeline.internal);
  expect(screen.queryByText('Previously loaded note')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
  expect(posted).toEqual([{ body: 'Submitted draft', ownerRevision: firstRevision }]);
});

it('clears the draft and history on an erased note response after a same-owner refresh', async () => {
  let refreshed = false;
  let erased = false;
  let releaseNote = () => {};
  let releaseRead = () => {};
  const holdNote = new Promise<void>((resolve) => { releaseNote = resolve; });
  const holdRead = new Promise<void>((resolve) => { releaseRead = resolve; });
  const posted: unknown[] = [];
  server.use(http.get('*/api/orders/order/timeline', async () => {
    if (erased) {
      await holdRead;
      return HttpResponse.json({ ok: true, data: { entries: [], nextCursor: null, ownerRevision: secondRevision } });
    }
    return HttpResponse.json({ ok: true, data: {
      entries: [entry('current', refreshed ? 'Refreshed note' : 'Original note')],
      nextCursor: null, ownerRevision: firstRevision,
    } });
  }));
  server.use(http.post('*/api/orders/order/timeline/notes', async ({ request }) => {
    posted.push(await request.json());
    await holdNote;
    erased = true;
    return erasedNoteRefusal();
  }));
  const { queryClient } = renderWithProviders(<LanguageProvider><BuyerTimeline scope="order" tenantId="tenant" scopeId="order" canWrite /></LanguageProvider>);
  const user = userEvent.setup();
  const draft = await screen.findByLabelText(en.buyerTimeline.noteBody);
  const queryKey = ['buyer-timeline', 'order', 'tenant', 'order', null];
  const submittedConfirmation = queryClient.getQueryData(queryKey);
  await user.type(draft, 'Submitted draft');
  try {
    await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
    await waitFor(() => expect(posted).toHaveLength(1));
    refreshed = true;
    act(() => { void queryClient.invalidateQueries({ queryKey, exact: true }); });
    expect(await screen.findByText('Refreshed note')).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryData(queryKey)).not.toBe(submittedConfirmation));
    releaseNote();
    expect(await screen.findByRole('status')).toHaveTextContent(en.buyerTimeline.loading);
    expect(screen.queryByText('Refreshed note')).not.toBeInTheDocument();
    expect(draft).not.toBeInTheDocument();
  } finally {
    releaseNote();
    releaseRead();
  }
  expect(await screen.findByText(en.buyerTimeline.empty)).toBeInTheDocument();
  expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
  expect(posted).toEqual([{ body: 'Submitted draft', ownerRevision: firstRevision }]);
});

it('preserves loaded pages and the draft on a same-owner refresh, but replaces both when the owner changes', async () => {
  let revision = firstRevision;
  let firstPageReads = 0;
  let refreshed = false;
  const cursors: string[] = [];
  server.use(http.get('*/api/marketing/contacts/contact/timeline', ({ request }) => {
    const cursor = new URL(request.url).searchParams.get('cursor');
    if (cursor === null) firstPageReads += 1;
    else cursors.push(cursor);
    const page = revision === secondRevision
      ? { entries: [entry('new', 'Current owner')], nextCursor: null }
      : cursor === 'next' ? { entries: [entry('old-2', 'Earlier entry')], nextCursor: null }
        : cursor === 'shifted' ? { entries: [entry('old-1', 'Latest entry'), entry('old-2', 'Earlier entry')], nextCursor: null }
          : refreshed ? { entries: [entry('added', 'Another staff note')], nextCursor: 'shifted' }
            : { entries: [entry('old-1', 'Latest entry')], nextCursor: 'next' };
    return HttpResponse.json({ ok: true, data: { ...page, ownerRevision: revision } });
  }));
  const { queryClient } = renderWithProviders(<LanguageProvider><TestContactTimeline readRevision={() => revision} canWrite /></LanguageProvider>);
  const user = userEvent.setup();
  const key = ['buyer-timeline', 'contact', 'tenant', 'contact', null];
  const draft = await screen.findByLabelText(en.buyerTimeline.noteBody);
  await user.type(draft, 'Unsent draft');
  await user.click(screen.getByRole('button', { name: en.buyerTimeline.loadMore }));
  expect(await screen.findByText('Earlier entry')).toBeInTheDocument();
  const refresh = async () => {
    const previousReads = firstPageReads;
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await waitFor(() => expect(firstPageReads).toBeGreaterThan(previousReads));
    await waitFor(() => expect(queryClient.isFetching({ queryKey: key, exact: true })).toBe(0));
  };
  try {
    refreshed = true;
    await refresh();
    expect(await screen.findByText('Another staff note')).toBeInTheDocument();
    expect(cursors).toEqual(['next', 'shifted']);
    expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toBe(draft);
    expect(screen.getByText('Latest entry')).toBeInTheDocument();
    expect(screen.getByText('Earlier entry')).toBeInTheDocument();
    expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toHaveValue('Unsent draft');
    revision = secondRevision;
    await refresh();
    expect(await screen.findByText('Current owner')).toBeInTheDocument();
    expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
    expect(screen.queryByText('Earlier entry')).not.toBeInTheDocument();
    expect(screen.getByText(en.buyerTimeline.ownerChanged)).toBeInTheDocument();
    expect(queryClient.getQueryData(['buyer-timeline', 'contact', 'tenant', 'contact', firstRevision])).toBeUndefined();
  } finally {
    act(() => focusManager.setFocused(undefined));
  }
});

it.each([403, 404])('hides and clears protected pages after a refresh returns %s', async (status) => {
  let deny = false;
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let started = false;
  server.use(http.get('*/api/orders/order/timeline', async () => {
    if (deny) {
      started = true;
      await hold;
      return status === 404 ? HttpResponse.text('Not found', { status })
        : HttpResponse.json({ ok: false, error: { code: 'forbidden', message: 'Timeline unavailable' } }, { status });
    }
    return HttpResponse.json({ ok: true, data: { entries: [entry('private', 'Previously loaded note')], ownerRevision: firstRevision, nextCursor: null } });
  }));
  const { queryClient } = renderWithProviders(<LanguageProvider><BuyerTimeline scope="order" tenantId="tenant" scopeId="order" canWrite /></LanguageProvider>);
  const draft = await screen.findByLabelText(en.buyerTimeline.noteBody);
  await userEvent.type(draft, 'Unsent draft');
  expect(screen.getByText('Previously loaded note')).toBeInTheDocument();
  deny = true;
  act(() => { void queryClient.invalidateQueries({ queryKey: ['buyer-timeline', 'order', 'tenant', 'order', null], exact: true }); });
  try {
    await waitFor(() => expect(started).toBe(true));
    expect(draft).toHaveValue('Unsent draft');
  } finally {
    release();
  }
  expect(await screen.findByText(en.buyerTimeline.error)).toBeInTheDocument();
  expect(screen.queryByText('Previously loaded note')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
  await waitFor(() => expect(queryClient.getQueryData(['buyer-timeline', 'order', 'tenant', 'order', firstRevision])).toBeUndefined());
  deny = false;
  await userEvent.click(screen.getByRole('button', { name: en.buyerTimeline.retry }));
  expect(await screen.findByText('Previously loaded note')).toBeInTheDocument();
  expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
});

it('keeps the draft and loaded entries on a pagination failure and retries the same cursor', async () => {
  let fail = true;
  const cursors: string[] = [];
  server.use(http.get('*/api/orders/order/timeline', ({ request }) => {
    const cursor = new URL(request.url).searchParams.get('cursor');
    if (cursor !== null) cursors.push(cursor);
    if (cursor !== null && fail) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 });
    const page = cursor === null ? { entries: [entry('latest', 'Latest note')], nextCursor: 'earlier' }
      : { entries: [entry('earlier', 'Earlier note')], nextCursor: null };
    return HttpResponse.json({ ok: true, data: { ...page, ownerRevision: firstRevision } });
  }));
  renderWithProviders(<LanguageProvider><BuyerTimeline scope="order" tenantId="tenant" scopeId="order" canWrite /></LanguageProvider>);
  const draft = await screen.findByLabelText(en.buyerTimeline.noteBody);
  await userEvent.type(draft, 'Unsent draft');
  await userEvent.click(screen.getByRole('button', { name: en.buyerTimeline.loadMore }));
  expect(await screen.findByText(en.buyerTimeline.error)).toBeInTheDocument();
  expect(screen.getByText('Latest note')).toBeInTheDocument();
  expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toBe(draft);
  expect(draft).toHaveValue('Unsent draft');
  fail = false;
  await userEvent.click(screen.getByRole('button', { name: en.buyerTimeline.retry }));
  expect(await screen.findByText('Earlier note')).toBeInTheDocument();
  expect(screen.queryByText(en.buyerTimeline.error)).not.toBeInTheDocument();
  expect(cursors).toEqual(['earlier', 'earlier']);
});
