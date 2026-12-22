import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { marketingDirectoryContracts } from '#core/client/index.js';
import { actions } from '../../../api.js';
import { directoryTestFixtures } from './directory-test-data.js';
import { en } from '../../../i18n/en.js';
import { fixtureValue, installDirectoryFixture, renderDirectory } from './directory-test-helpers.js';
import { server } from '../../../test/server.js';
import { ContactsPanel } from './ContactsPanel.js';


const fixture = directoryTestFixtures['panel-marketing-contacts'];

const page = marketingDirectoryContracts.listMarketingContacts.output.parse(fixtureValue(fixture, 'listMarketingContacts'));
const openFilters = async () => userEvent.click(await screen.findByRole('button', { name: en.directory.filtersToggle({ count: 0 }) }));
const statusCells = () => screen.getAllByTestId('contact-status').map((cell) => cell.textContent);
describe('marketing contacts', () => {
  it('orders suppression import before contact import', async () => {
    installDirectoryFixture(fixture);
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.importMenu }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([`1. ${en.directory.suppressionImport}`, `2. ${en.directory.importTitle}`]);
    expect(items[0]).toHaveAttribute('href', '/panel/marketing/contacts/import?kind=suppressions');
    expect(items[1]).toHaveAttribute('href', '/panel/marketing/contacts/import');
    expect(screen.getByTestId('contacts-import-hint')).toHaveTextContent(en.directory.importOrderHint);
  });

  it('creates a contact without inventing consent or list membership', async () => {
    installDirectoryFixture(fixture);
    const received: unknown[] = [];
    server.use(http.post('/api/marketing/contacts', async ({ request }) => {
      received.push(marketingDirectoryContracts.upsertMarketingContact.input.parse(await request.json()));
      return HttpResponse.json({ ok: true, data: { contact: { ...page.contacts[0], source: 'studio' }, outcome: 'created' } });
    }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.addContact }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(en.directory.addContactConsentHint)).toBeInTheDocument();
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.email }), 'new@example.org');
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.name }), 'New Contact');
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.tags }), 'news | launch | news');
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(received).toEqual([{ email: 'new@example.org', displayName: 'New Contact', tags: ['news', 'launch'] }]);
    expect(received[0]).not.toHaveProperty('source');
  });

  it.each(['updated', 'unchanged'])('does not assign or report success for an archived contact returned as %s', async (outcome) => {
    installDirectoryFixture(fixture);
    const received: unknown[] = [];
    const assignments: unknown[] = [];
    server.use(
      http.post('/api/marketing/contacts', async ({ request }) => {
        received.push(marketingDirectoryContracts.upsertMarketingContact.input.parse(await request.json()));
        return HttpResponse.json({ ok: true, data: { contact: { ...page.contacts[0], archivedAt: '2026-07-02T10:00:00.000Z', source: 'import' }, outcome } });
      }),
      http.post('/api/marketing/lists/:id/add', async ({ request }) => {
        assignments.push(await request.json());
        return HttpResponse.json({ ok: true, data: { changed: 1 } });
      }),
    );
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.addContact }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.email }), 'archived@example.org');
    await userEvent.click(dialog.getByRole('combobox', { name: en.directory.list }));
    await userEvent.click(await screen.findByRole('option', { name: 'Newsletter (newsletter)' }));
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    expect(await dialog.findByText('This address is archived and was not restored.')).toBeInTheDocument();
    expect(dialog.getByRole('combobox', { name: en.directory.list })).toHaveAttribute('aria-disabled', 'true');
    expect(dialog.queryByRole('button', { name: en.common.save })).not.toBeInTheDocument();
    expect(assignments).toEqual([]);
    expect(received).toEqual([{ email: 'archived@example.org', displayName: null, tags: [] }]);
    expect(received[0]).not.toHaveProperty('source');
  });

  it('disables list selection when an unchanged contact notice closes the save flow', async () => {
    installDirectoryFixture(fixture);
    server.use(http.post('/api/marketing/contacts', () => HttpResponse.json({ ok: true, data: { contact: page.contacts[0], outcome: 'unchanged' } })));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.addContact }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.email }), 'anna@example.org');
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    expect(await dialog.findByText(en.directory.contactUnchanged)).toBeInTheDocument();
    expect(dialog.getByRole('combobox', { name: en.directory.list })).toHaveAttribute('aria-disabled', 'true');
    expect(dialog.queryByRole('button', { name: en.common.save })).not.toBeInTheDocument();
  });

  it('assigns an active duplicate to a list without overwriting its source', async () => {
    installDirectoryFixture(fixture);
    const received: unknown[] = [];
    const assignments: unknown[] = [];
    server.use(
      http.post('/api/marketing/contacts', async ({ request }) => {
        received.push(marketingDirectoryContracts.upsertMarketingContact.input.parse(await request.json()));
        return HttpResponse.json({ ok: true, data: { contact: page.contacts[0], outcome: 'unchanged' } });
      }),
      http.post('/api/marketing/lists/:id/add', async ({ request }) => {
        assignments.push(await request.json());
        return HttpResponse.json({ ok: true, data: { changed: 1 } });
      }),
    );
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.addContact }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.email }), 'anna@example.org');
    await userEvent.click(dialog.getByRole('combobox', { name: en.directory.list }));
    await userEvent.click(await screen.findByRole('option', { name: 'Newsletter (newsletter)' }));
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(received).toEqual([{ email: 'anna@example.org', displayName: null, tags: [] }]);
    expect(received[0]).not.toHaveProperty('source');
    expect(assignments).toEqual([{ listId: 'list-newsletter', contactIds: [page.contacts[0]?.id] }]);
  });

  it('retries failed list assignment without upserting the saved contact twice', async () => {
    installDirectoryFixture(fixture);
    let contactRequests = 0;
    const assignments: unknown[] = [];
    server.use(
      http.post('/api/marketing/contacts', () => {
        contactRequests += 1;
        return HttpResponse.json({ ok: true, data: { contact: page.contacts[0], outcome: 'created' } });
      }),
      http.post('/api/marketing/lists/:id/add', async ({ request }) => {
        assignments.push(marketingDirectoryContracts.addMarketingListContacts.input.parse(await request.json()));
        if (assignments.length === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 });
        return HttpResponse.json({ ok: true, data: { changed: 1 } });
      }),
    );
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await userEvent.click(screen.getByRole('button', { name: en.directory.addContact }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', { name: en.directory.email }), 'new@example.org');
    await userEvent.click(dialog.getByRole('combobox', { name: en.directory.list }));
    await userEvent.click(await screen.findByRole('option', { name: 'Newsletter (newsletter)' }));
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    expect(await dialog.findByText(en.directory.contactSavedListFailed)).toBeInTheDocument();
    expect(dialog.getByRole('textbox', { name: en.directory.email })).toBeDisabled();
    await userEvent.click(dialog.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(contactRequests).toBe(1);
    expect(assignments).toEqual([{ listId: 'list-newsletter', contactIds: [page.contacts[0]?.id] }, { listId: 'list-newsletter', contactIds: [page.contacts[0]?.id] }]);
  });

  it('distinguishes an empty directory from filters with no matches', async () => {
    installDirectoryFixture(fixture);
    server.use(http.get('/api/marketing/contacts', () => HttpResponse.json({ ok: true, data: { contacts: [], nextCursor: null } })));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    expect(await screen.findByText(en.directory.emptyDirectoryTitle)).toBeInTheDocument();
    expect(screen.getByText(en.directory.emptyDirectoryBody)).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: en.directory.consentState })).not.toBeInTheDocument();
    expect(screen.queryByText(en.directory.empty)).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: en.navigationGroups.marketing })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: en.directory.statusFilterAria })).not.toBeInTheDocument();
  });

  it('clears filters from the filtered empty state', async () => {
    installDirectoryFixture(fixture);
    const requests: URL[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      return HttpResponse.json({ ok: true, data: url.searchParams.get('search') === 'Anna' ? { contacts: [], nextCursor: null } : page });
    }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    expect(await screen.findByRole('row', { name: /Anna Example/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Anna' } });
    await waitFor(() => expect(screen.getByText(en.directory.empty)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: en.directory.clearFilters }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.has('search')).toBe(false));
    expect(requests.at(-1)?.searchParams.get('limit')).toBe('50');
    expect(requests.at(-1)?.searchParams.get('archived')).toBe('false');
    expect(requests.at(-1)?.searchParams.has('consentDefinitionId')).toBe(false);
  });

  it('defaults the consent definition when one active marketing definition exists', async () => {
    installDirectoryFixture(fixture);
    const requests: URL[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      const contacts = page.contacts.map((contact) => ({ ...contact, consentState: contact.id === 'contact-anna' ? 'active' : 'none' }));
      return HttpResponse.json({ ok: true, data: { ...page, contacts } });
    }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await waitFor(() => expect(requests.some((url) => url.searchParams.get('consentDefinitionId') === 'definition-news')).toBe(true));
    await openFilters();
    expect(screen.getByRole('combobox', { name: en.directory.consentState })).toBeEnabled();
    expect(screen.queryByText(en.directory.selectConsent)).not.toBeInTheDocument();
    const row = await screen.findByRole('row', { name: /Anna Example/ });
    await waitFor(() => expect(within(row).getByTestId('contact-status')).toHaveTextContent(en.directory.pillSubscribed));
    expect(within(row).getByRole('link', { name: 'Anna Example' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: en.directory.consentDefinition }));
    await userEvent.click(screen.getByRole('option', { name: en.directory.all }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.has('consentDefinitionId')).toBe(false));
    await waitFor(() => expect(statusCells()).toEqual(page.contacts.map((contact) => contact.suppressionReason === null ? '—' : en.directory.pillUnsubscribed)));
  });

  it('shows unselected consent state once when multiple active definitions exist', async () => {
    installDirectoryFixture(fixture);
    server.use(
      http.get('/api/marketing/consent-definitions', () => HttpResponse.json({ ok: true, data: { definitions: [
        { id: 'definition-news', tenantId: 'tenant-studio', key: 'directory-news', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: { mode: 'url', url: 'https://courses.example.org/privacy' }, status: 'active', createdAt: '2026-07-01T12:00:00.000Z', updatedAt: '2026-07-01T12:00:00.000Z' },
        { id: 'definition-events', tenantId: 'tenant-studio', key: 'directory-events', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: { mode: 'url', url: 'https://courses.example.org/privacy' }, status: 'active', createdAt: '2026-07-01T12:00:00.000Z', updatedAt: '2026-07-01T12:00:00.000Z' },
      ] } })),
      http.get('/api/marketing/contacts', () => HttpResponse.json({ ok: true, data: { ...page, contacts: page.contacts.map((contact) => ({ ...contact, consentState: 'active' })) } })),
    );
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    expect(await screen.findByText(en.directory.selectConsent)).toBeInTheDocument();
    expect(screen.getAllByText(en.directory.selectConsent)).toHaveLength(1);
    expect(statusCells()).toEqual(page.contacts.map((contact) => contact.suppressionReason === null ? '—' : en.directory.pillUnsubscribed));
  });

  it('explains why the consent-state filter is disabled', async () => {
    installDirectoryFixture(fixture);
    server.use(http.get('/api/marketing/consent-definitions', () => HttpResponse.json({ ok: true, data: { definitions: [] } })));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    await openFilters();
    expect(await screen.findByRole('combobox', { name: en.directory.consentState })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(en.directory.consentStateDisabledHint)).toBeInTheDocument();
  });

  it('returns from page four to page three and resets history with filters', async () => {
    installDirectoryFixture(fixture);
    const cursors: (string | null)[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      cursors.push(cursor);
      return HttpResponse.json({ ok: true, data: { ...page, nextCursor: String(Number(cursor ?? 1) + 1) } });
    }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    for (const cursor of ['2', '3', '4']) {
      await userEvent.click(await screen.findByRole('button', { name: en.directory.next }));
      await waitFor(() => expect(cursors.at(-1)).toBe(cursor));
    }
    await userEvent.click(screen.getByRole('button', { name: en.directory.back }));
    await waitFor(() => expect(cursors.at(-1)).toBe('3'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Anna' } });
    await waitFor(() => expect(cursors.at(-1)).toBeNull());
    expect(screen.queryByRole('button', { name: en.directory.back })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.directory.next }));
    await waitFor(() => expect(cursors.at(-1)).toBe('2'));
    await userEvent.click(screen.getByRole('button', { name: en.directory.back }));
    await waitFor(() => expect(cursors.at(-1)).toBeNull());
  });
  it('filters independently by definition and suppression, and resets the cursor on search', async () => {
    installDirectoryFixture(fixture);
    const requests: URL[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => { requests.push(new URL(request.url)); return HttpResponse.json({ ok: true, data: { ...page, nextCursor: 'next-page' } }); }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    const row = await screen.findByRole('row', { name: /Blocked Contact/ });
    expect(within(row).getByTestId('contact-status')).toHaveTextContent(en.directory.pillUnsubscribed);
    expect(within(row).queryByRole('link', { name: en.directory.memberLink })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.directory.next }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('cursor')).toBe('next-page'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Anna' } });
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('search')).toBe('Anna'));
    expect(requests.at(-1)?.searchParams.has('cursor')).toBe(false);
    await openFilters();
    await userEvent.click(screen.getByRole('combobox', { name: en.directory.suppression }));
    await userEvent.click(screen.getByRole('option', { name: en.directory.notSuppressed }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('suppressed')).toBe('false'));
    expect(requests.at(-1)?.searchParams.get('consentDefinitionId')).toBe('definition-news');
  });

  it('narrows the list with status chips and shows the list names of each contact', async () => {
    installDirectoryFixture(fixture);
    const requests: URL[] = [];
    server.use(http.get('/api/marketing/contacts', ({ request }) => { requests.push(new URL(request.url)); return HttpResponse.json({ ok: true, data: page }); }));
    await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    const row = await screen.findByRole('row', { name: /Anna Example/ });
    expect(within(row).getByText('Newsletter')).toBeInTheDocument();
    const chips = screen.getByRole('group', { name: en.directory.statusFilterAria });
    await userEvent.click(within(chips).getByRole('button', { name: en.directory.statusSubscribed }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('consentState')).toBe('active'));
    expect(requests.at(-1)?.searchParams.get('suppressed')).toBe('false');
    await userEvent.click(within(chips).getByRole('button', { name: en.directory.statusSuppressed }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('suppressed')).toBe('true'));
    expect(requests.at(-1)?.searchParams.has('consentState')).toBe(false);
    expect(within(chips).getByRole('button', { name: en.directory.statusSuppressed })).toHaveAttribute('aria-pressed', 'true');
  });

  it('archives a contact and invalidates only the current tenant directory', async () => {
    installDirectoryFixture(fixture);
    const contact = page.contacts.find((item) => item.email === 'anna@example.org');
    if (!contact) throw new Error('Missing fixture contact');
    let archived = false;
    server.use(
      http.get('/api/marketing/contacts', () => HttpResponse.json({ ok: true, data: { ...page, contacts: page.contacts.filter((item) => !archived || item.id !== contact.id) } })),
      http.post('/api/marketing/contacts/:id/archive', () => {
        archived = true;
        return HttpResponse.json({ ok: true, data: { contact: { ...contact, archivedAt: '2026-07-02T10:00:00.000Z' } } });
      }),
    );
    const { queryClient } = await renderDirectory(ContactsPanel, '/panel/marketing/contacts');
    const otherTenantQuery = actions.directory.contacts('other-tenant', { limit: 50, archived: false });
    queryClient.setQueryDefaults(otherTenantQuery.queryKey, { gcTime: Infinity });
    queryClient.setQueryData(otherTenantQuery.queryKey, page);
    const row = await screen.findByRole('row', { name: /Anna Example/ });
    await userEvent.click(within(row).getByRole('button', { name: en.common.rowActions({ name: 'Anna Example' }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.directory.archive }));
    await waitFor(() => expect(screen.queryByRole('row', { name: /Anna Example/ })).not.toBeInTheDocument());
    expect(queryClient.getQueryState(otherTenantQuery.queryKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData(otherTenantQuery.queryKey)).toEqual(page);
  });
});
