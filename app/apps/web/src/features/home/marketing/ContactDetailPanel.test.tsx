import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { marketingDirectoryContracts } from '#core/client/index.js';
import { directoryTestFixtures } from './directory-test-data.js';
import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { fixtureValue, installDirectoryFixture, renderDirectory } from './directory-test-helpers.js';
import { server } from '../../../test/server.js';
import { ContactDetailPanel } from './ContactDetailPanel.js';

const fixture = directoryTestFixtures['panel-marketing-contact-detail'];

const detail = marketingDirectoryContracts.getMarketingContact.output.parse(fixtureValue(fixture, 'getMarketingContact'));
describe('contact detail', () => {
  it.each([true, false])('renders a note composer only for verified staff (%s)', async (emailVerified) => {
    installDirectoryFixture(fixture);
    server.use(http.get('/api/marketing/contacts/:id/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], ownerRevision: 'a'.repeat(64), nextCursor: null } })));
    await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route, emailVerified);
    expect(await screen.findByText(en.buyerTimeline.empty)).toBeInTheDocument();
    expect(screen.queryByLabelText(en.buyerTimeline.noteBody) !== null).toBe(emailVerified);
  });

  it('retains the owner warning when the contact projection catches up', async () => {
    installDirectoryFixture(fixture);
    let memberId = detail.contact.memberId;
    let revision = 'a'.repeat(64);
    server.use(http.get('/api/marketing/contacts/:id', () => HttpResponse.json({ ok: true, data: { ...detail, contact: { ...detail.contact, memberId } } })),
      http.get('/api/marketing/contacts/:id/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], ownerRevision: revision, nextCursor: null } })),
      http.post('/api/marketing/contacts/:id/timeline/notes', () => {
        revision = 'b'.repeat(64);
        return HttpResponse.json({ ok: false, error: { code: 'owner_revision_stale', message: 'Owner changed', details: { ownerRevision: revision } } }, { status: 409 });
      }));
    const { queryClient } = await renderDirectory(ContactDetailPanel, '/panel/marketing/contacts/$contactId', fixture.route);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(en.buyerTimeline.noteBody), 'Old draft');
    await user.click(screen.getByRole('button', { name: en.buyerTimeline.addNote }));
    expect(await screen.findByText(en.buyerTimeline.ownerChanged)).toBeInTheDocument();
    memberId = 'new-member';
    await act(async () => queryClient.invalidateQueries(actions.directory.invalidates('tenant-studio')));
    expect(screen.getByText(en.buyerTimeline.ownerChanged)).toBeInTheDocument();
    expect(await screen.findByLabelText(en.buyerTimeline.noteBody)).toHaveValue('');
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
