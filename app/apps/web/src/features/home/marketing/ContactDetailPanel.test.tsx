import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { marketingDirectoryContracts } from '#core/client/index.js';
import { directoryTestFixtures } from './directory-test-data.js';
import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { fixtureValue, installDirectoryFixture, renderDirectory } from './directory-test-helpers.js';
import { server } from '../../../test/server.js';
import { ContactDetailPanel } from './ContactDetailPanel.js';

const fixture = directoryTestFixtures['panel-marketing-contact-detail'];

const initialRevision = 'a'.repeat(64);
const newRevision = 'b'.repeat(64);
const detail = marketingDirectoryContracts.getMarketingContact.output.parse(fixtureValue(fixture, 'getMarketingContact'));
describe('contact detail', () => {
  beforeEach(() => {
    server.use(http.get('/api/marketing/sends', () => HttpResponse.json({ ok: true, data: { sends: [], nextCursor: null } })));
  });

  it.each([true, false])('renders a note composer only for verified staff (%s)', async (emailVerified) => {
    installDirectoryFixture(fixture);
    server.use(http.get('/api/marketing/contacts/:id/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], ownerRevision: initialRevision, nextCursor: null } })));
    await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route, emailVerified);
    expect(await screen.findByText(en.buyerTimeline.empty)).toBeInTheDocument();
    expect(screen.queryByLabelText(en.buyerTimeline.noteBody) !== null).toBe(emailVerified);
  });

  it('retains the owner warning when the contact projection catches up', async () => {
    installDirectoryFixture(fixture);
    let memberId = detail.contact.memberId;
    let revision = initialRevision;
    let headerRevision = initialRevision;
    server.use(http.get('/api/marketing/contacts/:id', () => HttpResponse.json({ ok: true, data: { ...detail, ownerRevision: headerRevision, contact: { ...detail.contact, memberId } } })),
      http.get('/api/marketing/contacts/:id/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], ownerRevision: revision, nextCursor: null } })),
      http.post('/api/marketing/contacts/:id/timeline/notes', () => {
        revision = newRevision;
        return HttpResponse.json({ ok: false, error: { code: 'owner_revision_stale', message: 'Owner changed', details: { ownerRevision: revision } } }, { status: 409 });
      }));
    const { queryClient } = await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(en.buyerTimeline.noteBody), 'Old draft');
    await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
    await waitFor(() => expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument());
    memberId = 'new-member';
    headerRevision = newRevision;
    await act(async () => queryClient.invalidateQueries(actions.directory.invalidates('tenant-studio')));
    expect(await screen.findByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
    expect(screen.getByText(en.buyerTimeline.ownerChanged)).toBeInTheDocument();
  });

  it.each(['header', 'timeline'] as const)('hides notes and prevents writes when the %s revision changes first', async (first) => {
    installDirectoryFixture(fixture);
    let changed = false;
    let headerRequests = 0;
    let timelineRequests = 0;
    let writes = 0;
    let release = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const entry = (current: boolean) => ({
      id: current ? 'new' : 'old', channel: 'note', direction: 'internal', author: 'staff', authorEmail: null,
      createdAt: '2026-11-25T10:00:00.000Z', subject: null, bodyText: current ? 'New owner note' : 'Old owner note',
      status: null, deliveryStatus: null,
    });
    server.use(http.get('/api/marketing/contacts/:id', async () => {
      const current = changed;
      headerRequests += 1;
      if (current && first === 'timeline') await hold;
      return HttpResponse.json({ ok: true, data: {
        ...detail, ownerRevision: current ? newRevision : initialRevision,
        contact: { ...detail.contact, ...(current ? { displayName: 'Updated contact' } : {}) },
      } });
    }), http.get('/api/marketing/contacts/:id/timeline', async () => {
      const current = changed;
      timelineRequests += 1;
      if (current && first === 'header') await hold;
      return HttpResponse.json({ ok: true, data: { entries: [entry(current)], ownerRevision: current ? newRevision : initialRevision, nextCursor: null } });
    }), http.post('/api/marketing/contacts/:id/timeline/notes', () => {
      writes += 1;
      return HttpResponse.json({ ok: true, data: { entry: entry(true), ownerRevision: newRevision } }, { status: 201 });
    }));
    const { queryClient } = await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route);
    expect(await screen.findByText('Old owner note')).toBeInTheDocument();
    const user = userEvent.setup();
    const composer = screen.getByLabelText(en.buyerTimeline.noteBody);
    await user.type(composer, 'Old draft');
    const form = composer.closest('form');
    if (form === null) throw new Error('Missing note form');
    const previousSlowRequests = first === 'header' ? timelineRequests : headerRequests;
    changed = true;
    try {
      await act(async () => first === 'header'
        ? queryClient.invalidateQueries({ queryKey: actions.directory.contact('tenant-studio', { contactId: detail.contact.id }).queryKey, exact: true })
        : queryClient.invalidateQueries(actions.buyerTimelineRevisionFilter('contact', 'tenant-studio', detail.contact.id, null)));
      await waitFor(() => {
        expect(screen.queryByText('Old owner note')).not.toBeInTheDocument();
        expect(screen.queryByText('New owner note')).not.toBeInTheDocument();
        expect(screen.queryByLabelText(en.buyerTimeline.noteBody)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: en.buyerTimeline.addNote })).not.toBeInTheDocument();
      });
      fireEvent.submit(form);
      expect(writes).toBe(0);
      await waitFor(() => expect(first === 'header' ? timelineRequests : headerRequests).toBeGreaterThan(previousSlowRequests));
      expect(screen.queryByRole('heading', { name: 'Updated contact' }) !== null).toBe(first === 'header');
    } finally {
      release();
    }
    expect(await screen.findByText('New owner note')).toBeInTheDocument();
    expect(screen.getByText(en.buyerTimeline.ownerChanged)).toBeInTheDocument();
    expect(screen.getByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
    expect(writes).toBe(0);
  });

  it('edits names and tags without changing address identity and links import history', async () => {
    installDirectoryFixture(fixture);
    let updated: unknown;
    const projectionRequests: URL[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => { projectionRequests.push(new URL(request.url)); return HttpResponse.json({ ok: true, data: fixtureValue(fixture, 'listMarketingContacts') }); }));
    server.use(http.get('/api/marketing/contacts/:id', () => HttpResponse.json({ ok: true, data: { ...detail, events: detail.events.map((event) => ({ ...event, importId: 'import-contacts' })) } })));
    server.use(http.post('/api/marketing/contacts/:id/update', async ({ request }) => { updated = await request.json(); return HttpResponse.json({ ok: true, data: { contact: detail.contact } }); }));
    await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route);
    fireEvent.change(await screen.findByLabelText(en.directory.firstName), { target: { value: 'Anna' } });
    fireEvent.change(screen.getByLabelText(en.directory.tags), { target: { value: 'launch|news' } });
    await userEvent.click(screen.getByRole('button', { name: en.directory.save }));
    await waitFor(() => expect(updated).toMatchObject({ contactId: detail.contact.id, firstName: 'Anna', tags: ['launch', 'news'] }));
    expect(updated).not.toHaveProperty('email');
    expect(projectionRequests.length).toBeGreaterThan(0);
    expect(projectionRequests.every((url) => url.searchParams.get('id') === detail.contact.id && !url.searchParams.has('search'))).toBe(true);
    expect(screen.getByText(en.directory.evidenceHint)).toBeInTheDocument();
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href')?.includes('importId=import-contacts'))).toBe(true);
  });
});
