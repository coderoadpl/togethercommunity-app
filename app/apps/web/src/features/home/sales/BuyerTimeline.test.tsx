import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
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
  const { queryClient } = renderWithProviders(<LanguageProvider><BuyerTimeline scope="contact" tenantId="tenant" scopeId="contact" /></LanguageProvider>);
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
