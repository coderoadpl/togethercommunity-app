import { useEffect, useId, useState, type ReactNode } from 'react';
import { Box, Button, Menu, MenuItem, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import type { MarketingContactListQuery, MarketingContactView } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { PanelPage, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { SearchField } from '../../../components/ui/SearchField.js';
import { useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDate } from '../../../lib/format.js';
import { ContactIdentity, ImportOrderHint, ListNameChip, StatusPill, StudioTableFrame, VisuallyHidden, type StatusTone } from '../../../theme.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { ActionIcon } from '../studio-action-icons.js';
import { usePanelContext } from '../panel-context.js';
import { DirectoryActions, DirectoryError, DirectoryField, DirectoryListSelect, DirectoryPagination, DirectorySelect, directoryTokens } from './DirectoryFields.js';

import { AddContactDialog } from './AddContactDialog.js';

const DirectoryTableLink = styled(Link)(({ theme }) => ({
  color: theme.palette.text.primary,
  fontWeight: 600,
  textDecoration: 'none',
  '&:hover': { textDecoration: 'underline' },
}));

export const ContactMemberLink = ({ memberId }: { memberId: string | null }) => {
  const t = useTranslations();
  return memberId === null ? <>{t.directory.noAccount}</> : <DirectoryTableLink to={`/panel/members/${encodeURIComponent(memberId)}`}>{t.directory.linked}</DirectoryTableLink>;
};

const useContactArchive = (contact: Pick<MarketingContactView, 'id' | 'archivedAt'>) => {
  const { tenant } = usePanelContext();
  const cache = useQueryClient();
  const onSuccess = async () => cache.invalidateQueries(actions.directory.invalidates(tenant.id));
  const archive = useMutation({ ...actions.directory.archiveMarketingContact, onSuccess });
  const restore = useMutation({ ...actions.directory.restoreMarketingContact, onSuccess });
  return contact.archivedAt === null ? archive : restore;
};

export const ContactArchiveAction = ({ contact }: { contact: Pick<MarketingContactView, 'id' | 'archivedAt'> }) => {
  const t = useTranslations();
  const action = useContactArchive(contact);
  return <><Button disabled={action.isPending} onClick={() => action.mutate({ contactId: contact.id })}>{contact.archivedAt === null ? t.directory.archive : t.directory.restore}</Button><DirectoryError error={action.error} /></>;
};

const consentStateLabel = (state: NonNullable<MarketingContactView['consentState']>, t: Messages): string =>
  state === 'active' ? t.directory.activeConsent : state === 'none' ? t.directory.none : state === 'pending_confirmation' ? t.directory.pending_confirmation : t.directory.withdrawn;

const consentTone = (state: NonNullable<MarketingContactView['consentState']>): StatusTone =>
  state === 'active' ? 'positive' : state === 'pending_confirmation' ? 'warning' : 'neutral';

const suppressionTone = (reason: string): StatusTone =>
  reason === 'unsubscribe_global' ? 'neutral' : reason === 'hard_bounce' ? 'warning' : 'negative';

const suppressionPillLabel = (reason: string, t: Messages): string =>
  reason === 'unsubscribe_global' ? t.directory.pillUnsubscribed : reason === 'hard_bounce' ? t.directory.pillBounced : reason === 'complaint' ? t.directory.pillComplaint : t.directory.pillBlocked;

const consentPillLabel = (state: NonNullable<MarketingContactView['consentState']>, t: Messages): string =>
  state === 'active' ? t.directory.pillSubscribed : state === 'withdrawn' ? t.directory.pillUnsubscribed : consentStateLabel(state, t);

const ContactStatus = ({ contact, consentShown }: { contact: MarketingContactView; consentShown: boolean }) => {
  const t = useTranslations();
  if (contact.suppressionReason !== null) return <StatusPill tone={suppressionTone(contact.suppressionReason)}>{suppressionPillLabel(contact.suppressionReason, t)}</StatusPill>;
  if (!consentShown || contact.consentState === null) return <>—</>;
  return <StatusPill tone={consentTone(contact.consentState)}>{consentPillLabel(contact.consentState, t)}</StatusPill>;
};

const LIST_PREVIEW = 2;

const ContactLists = ({ listKeys, listNames }: { listKeys: string[]; listNames: ReadonlyMap<string, string> | undefined }) => {
  if (listKeys.length === 0) return <>—</>;
  const nameOf = (key: string) => listNames?.get(key) ?? key;
  return (
    <Box title={listKeys.map(nameOf).join(', ')} sx={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
      {listKeys.slice(0, LIST_PREVIEW).map((key) => <ListNameChip key={key}><span>{nameOf(key)}</span></ListNameChip>)}
      {listKeys.length > LIST_PREVIEW ? <ListNameChip><span>+{listKeys.length - LIST_PREVIEW}</span></ListNameChip> : null}
    </Box>
  );
};

const ContactRowMenu = ({ contact }: { contact: MarketingContactView }) => {
  const t = useTranslations();
  const action = useContactArchive(contact);
  const name = contact.displayName ?? contact.email;
  return (
    <>
      <RowActionsMenu
        label={t.common.rowActions({ name })}
        data-testid={`contact-actions-${contact.id}`}
        actions={[
          { label: t.directory.openContact, to: `/panel/marketing/contacts/${encodeURIComponent(contact.id)}` },
          { label: contact.archivedAt === null ? t.directory.archive : t.directory.restore, disabled: action.isPending, onSelect: () => action.mutate({ contactId: contact.id }) },
        ]}
      />
      <DirectoryError error={action.error} />
    </>
  );
};

const ContactRow = ({ contact, consentShown, listNames, rowActions }: { contact: MarketingContactView; consentShown: boolean; listNames: ReadonlyMap<string, string> | undefined; rowActions: ReactNode | undefined }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  return (
    <tr>
      <td>
        <ContactIdentity>
          <Link className="ContactIdentity-name" to="/panel/marketing/contacts/$contactId" params={{ contactId: contact.id }}>{contact.displayName ?? contact.email}</Link>
          <span className="ContactIdentity-detail">
            {contact.displayName === null ? t.directory.noName : contact.email}
            {contact.memberId === null ? null : <>{' · '}<Link to="/panel/members/$memberId" params={{ memberId: contact.memberId }}>{t.directory.memberLink}</Link></>}
          </span>
        </ContactIdentity>
      </td>
      <td data-testid="contact-status"><ContactStatus contact={contact} consentShown={consentShown} /></td>
      <td className="StudioTable-wide"><ContactLists listKeys={contact.listKeys} listNames={listNames} /></td>
      <td className="StudioTable-wide StudioTable-muted">{formatDate(contact.createdAt, language)}</td>
      {rowActions === undefined ? <td className="StudioTable-actions"><ContactRowMenu contact={contact} /></td> : <td>{rowActions}</td>}
    </tr>
  );
};

export const ContactsTable = ({ contacts, consentDefinition, renderRowActions, listNames }: { contacts: MarketingContactView[]; consentDefinition?: string; renderRowActions?: (contact: MarketingContactView) => ReactNode; listNames?: ReadonlyMap<string, string> }) => {
  const t = useTranslations();
  return (
    <StudioTableFrame>
      <table aria-label={t.directory.contactsTitle}>
        <thead>
          <tr>
            <th scope="col">{t.directory.columnContact}</th>
            <th scope="col" title={consentDefinition}>{t.directory.columnStatus}</th>
            <th scope="col" className="StudioTable-wide">{t.directory.listsTitle}</th>
            <th scope="col" className="StudioTable-wide">{t.directory.columnAdded}</th>
            <th scope="col" className={renderRowActions ? undefined : 'StudioTable-actions'}><VisuallyHidden>{t.directory.actions}</VisuallyHidden></th>
          </tr>
        </thead>
        <tbody>
          {contacts.map((contact) => (
            <ContactRow key={contact.id} contact={contact} consentShown={consentDefinition !== undefined} listNames={listNames} rowActions={renderRowActions?.(contact)} />
          ))}
        </tbody>
      </table>
    </StudioTableFrame>
  );
};

const hasFilters = (query: MarketingContactListQuery): boolean =>
  (query.search ?? '').trim().length > 0 ||
  (query.tags ?? []).length > 0 ||
  query.listId !== undefined ||
  query.consentState !== undefined ||
  query.suppressed !== undefined ||
  query.linkedMember !== undefined ||
  query.archived === true;

type StatusFilter = 'all' | 'subscribed' | 'unsubscribed' | 'suppressed' | 'custom';

const STATUS_QUERIES = {
  all: { consentState: undefined, suppressed: undefined },
  subscribed: { consentState: 'active', suppressed: false },
  unsubscribed: { consentState: 'withdrawn', suppressed: undefined },
  suppressed: { consentState: undefined, suppressed: true },
} as const satisfies Record<Exclude<StatusFilter, 'custom'>, Pick<MarketingContactListQuery, 'consentState' | 'suppressed'>>;

const STATUS_FILTERS = ['all', 'subscribed', 'unsubscribed', 'suppressed'] as const;

const statusFilterOf = (query: MarketingContactListQuery): StatusFilter =>
  STATUS_FILTERS.find((key) => STATUS_QUERIES[key].consentState === query.consentState && STATUS_QUERIES[key].suppressed === query.suppressed) ?? 'custom';

const advancedFilterCount = (query: MarketingContactListQuery): number =>
  [(query.tags ?? []).length > 0, query.listId !== undefined, query.linkedMember !== undefined, query.archived === true, statusFilterOf(query) === 'custom'].filter(Boolean).length;

const FilterGrid = ({ id, children }: { id: string; children: ReactNode }) => (
  <Box
    id={id}
    sx={{
      display: 'grid',
      flexBasis: '100%',
      gap: '1rem',
      gridTemplateColumns: { xs: '1fr', md: 'repeat(4, 1fr)' },
      pt: '0.5rem',
    }}
  >
    {children}
  </Box>
);

export const ContactsPanel = () => {
  const t = useTranslations();
  const { tenant } = usePanelContext();
  const filtersId = useId();
  const [query, setQuery] = useState<MarketingContactListQuery>({ limit: 50, archived: false });
  const [tags, setTags] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [importAnchor, setImportAnchor] = useState<HTMLElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [defaultConsentApplied, setDefaultConsentApplied] = useState(false);
  const definitions = useQuery(actions.marketingConsents);
  const lists = useInfiniteQuery(actions.directory.listOptions(tenant.id));
  const activeDefinitions = (definitions.data?.definitions ?? []).filter((item) => item.status === 'active' && item.kind === 'optional_marketing');
  const defaultConsentDefinitionId = activeDefinitions.length === 1 ? activeDefinitions[0]?.id : undefined;
  useEffect(() => {
    if (!defaultConsentApplied && query.consentDefinitionId === undefined && defaultConsentDefinitionId !== undefined) {
      setQuery((previous) => ({ ...previous, consentDefinitionId: previous.consentDefinitionId ?? defaultConsentDefinitionId }));
      setDefaultConsentApplied(true);
    }
  }, [defaultConsentApplied, defaultConsentDefinitionId, query.consentDefinitionId]);
  const contactsQueryEnabled = !definitions.isPending && (defaultConsentDefinitionId === undefined || defaultConsentApplied || query.consentDefinitionId !== undefined);
  const contacts = useQuery({ ...actions.directory.contacts(tenant.id, query), enabled: contactsQueryEnabled, placeholderData: keepPreviousData });
  const change = (input: Partial<MarketingContactListQuery>) => setQuery((previous) => ({ ...previous, ...input, cursor: undefined }));
  const resetFilters = () => { setTags(''); setQuery({ limit: 50, archived: false }); };
  const definition = definitions.data?.definitions.find((item) => item.id === query.consentDefinitionId);
  const allLists = lists.data?.pages.flatMap((page) => page.lists) ?? [];
  const listNames = new Map(allLists.map((list) => [list.key, list.name]));
  const filtered = hasFilters(query);
  const empty = contacts.data?.contacts.length === 0;
  const emptyDirectory = empty === true && !filtered;
  const consentFilters = query.consentDefinitionId !== undefined;
  const statusLabels: Record<Exclude<StatusFilter, 'custom'>, string> = { all: t.directory.all, subscribed: t.directory.statusSubscribed, unsubscribed: t.directory.statusUnsubscribed, suppressed: t.directory.statusSuppressed };
  const statusOptions = STATUS_FILTERS
    .filter((value) => consentFilters || (value !== 'subscribed' && value !== 'unsubscribed'))
    .map((value) => ({ value, label: statusLabels[value] }));
  const advancedCount = advancedFilterCount(query);
  return <PanelPage
    width="wide"
    title={t.navigationGroups.marketing}
    documentTitle={t.directory.contactsTitle}
    {...(lists.isSuccess && !lists.hasNextPage ? { description: t.directory.marketingSummary({ lists: allLists.filter((list) => list.archivedAt === null).length }) } : {})}
    action={<DirectoryActions>
      <Button variant="outlined" aria-haspopup="menu" aria-expanded={importAnchor !== null} startIcon={<ActionIcon name="upload" />} endIcon={<ActionIcon name="chevronDown" />} onClick={(event) => setImportAnchor(event.currentTarget)}>{t.directory.importMenu}</Button>
      <Button variant="contained" startIcon={<ActionIcon name="personAdd" />} onClick={() => setAdding(true)}>{t.directory.addContact}</Button>
    </DirectoryActions>}
  >
    <Menu anchorEl={importAnchor} open={importAnchor !== null} onClose={() => setImportAnchor(null)}>
      <MenuItem component={Link} to="/panel/marketing/contacts/import?kind=suppressions" onClick={() => setImportAnchor(null)}>1. {t.directory.suppressionImport}</MenuItem>
      <MenuItem component={Link} to="/panel/marketing/contacts/import" onClick={() => setImportAnchor(null)}>2. {t.directory.importTitle}</MenuItem>
    </Menu>
    {adding ? <AddContactDialog onClose={() => setAdding(false)} /> : null}
    <DirectoryError error={definitions.error ?? contacts.error} />
    <PanelListSection
      {...(emptyDirectory ? {} : {
        toolbar: {
          search: <SearchField id="contacts-search-input" fullWidth value={query.search ?? ''} onChange={(search) => change({ search })} label={t.directory.searchLabel} placeholder={t.directory.search} testId="contacts-search" />,
          filters: <>
            <FilterChips<StatusFilter> label={t.directory.statusFilterAria} value={statusFilterOf(query)} onChange={(value) => { if (value !== 'custom') change(STATUS_QUERIES[value]); }} options={statusOptions} />
            <Button size="small" aria-expanded={filtersOpen} aria-controls={filtersId} startIcon={<ActionIcon name="filter" />} onClick={() => setFiltersOpen((open) => !open)} sx={{ ml: 'auto' }}>{t.directory.filtersToggle({ count: advancedCount })}</Button>
            {filtersOpen ? <FilterGrid id={filtersId}>
              <DirectoryField label={t.directory.tags} value={tags} onChange={(value) => { setTags(value); change({ tags: directoryTokens(value) }); }} helperText={t.directory.tagsHint} />
              <DirectoryListSelect value={query.listId ?? ''} onChange={(listId) => change({ listId: listId || undefined })} helperText={t.directory.listHint} />
              <DirectorySelect label={t.directory.consentDefinition} value={query.consentDefinitionId ?? ''} onChange={(consentDefinitionId) => change({ consentDefinitionId: consentDefinitionId || undefined, consentState: undefined })} helperText={t.directory.consentDefinitionHint} options={[{ value: '', label: t.directory.all }, ...(definitions.data?.definitions.map((item) => ({ value: item.id, label: item.key })) ?? [])]} />
              <DirectorySelect label={t.directory.consentState} value={query.consentState ?? ''} disabled={!consentFilters} helperText={consentFilters ? t.directory.consentStateHint : t.directory.consentStateDisabledHint} onChange={(consentState) => change({ consentState: consentState || undefined })} options={(['', 'none', 'pending_confirmation', 'active', 'withdrawn'] as const).map((value) => ({ value, label: value === '' ? t.directory.all : consentStateLabel(value, t) }))} />
              <DirectorySelect label={t.directory.suppression} value={query.suppressed === undefined ? '' : String(query.suppressed)} onChange={(value) => change({ suppressed: value ? value === 'true' : undefined })} helperText={t.directory.suppressionHint} options={[{ value: '', label: t.directory.all }, { value: 'true', label: t.directory.suppressed }, { value: 'false', label: t.directory.notSuppressed }]} />
              <DirectorySelect label={t.directory.member} value={query.linkedMember === undefined ? '' : String(query.linkedMember)} onChange={(value) => change({ linkedMember: value ? value === 'true' : undefined })} helperText={t.directory.memberHint} options={[{ value: '', label: t.directory.all }, { value: 'true', label: t.directory.linked }, { value: 'false', label: t.directory.noAccount }]} />
              <DirectorySelect label={t.directory.archiveState} value={query.archived ? 'true' : 'false'} onChange={(value) => change({ archived: value === 'true' })} helperText={t.directory.archiveStateHint} options={[{ value: 'false', label: t.directory.active }, { value: 'true', label: t.directory.archived }]} />
            </FilterGrid> : null}
          </>,
        },
      })}
      status={contacts.isPending || definitions.isPending ? { kind: 'loading', label: t.directory.loading } : undefined}
      isEmpty={emptyDirectory}
      empty={<StatusView surface={false} state={{ kind: 'empty', title: t.directory.emptyDirectoryTitle, body: t.directory.emptyDirectoryBody, action: <Button component={Link} to="/panel/marketing/contacts/import" variant="contained">{t.directory.importTitle}</Button> }} />}
      noMatches={empty ? <StatusView surface={false} state={{ kind: 'empty', title: t.directory.empty, action: <Button onClick={resetFilters}>{t.directory.clearFilters}</Button> }} /> : undefined}
      pagination={query.cursor !== undefined || (contacts.data?.nextCursor ?? null) !== null ? <DirectoryPagination cursor={query.cursor} nextCursor={contacts.data?.nextCursor} onChange={(cursor) => setQuery((previous) => ({ ...previous, cursor }))} /> : undefined}
    >
      {definition === undefined ? <Typography variant="body2" color="text.secondary" sx={{ px: '12px', py: '8px' }}>{t.directory.selectConsent}</Typography> : null}
      <ContactsTable contacts={contacts.data?.contacts ?? []} listNames={listNames} {...(definition ? { consentDefinition: definition.key } : {})} />
    </PanelListSection>
    <ImportOrderHint data-testid="contacts-import-hint">{t.directory.importOrderHint}</ImportOrderHint>
  </PanelPage>;
};
