import { useState } from 'react';
import {
  Alert,
  Button,
  Chip,
  Checkbox,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import type { MemberExportFormat, MemberWithProductIds } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ListSection, PanelPage, ResponsiveTable, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizeErrorCodeForPanel, localizePanelError, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDate } from '../../../lib/format.js';
import { EntryDate } from '../../../theme.js';
import { AddMemberDialog } from './AddMemberDialog.js';
import { ErasureRequestsSection } from './ErasureRequestsSection.js';
import { GrantAccessDrawer, useGrantSearch } from './GrantAccessDrawer.js';
import { TenantAuditLogSection } from './TenantAuditLogSection.js';

const errorMessage = (error: unknown, t: Messages): string =>
  error instanceof ApiError ? localizeErrorCodeForPanel(error.appError.code, t) : t.members.exportFailed;

type GrantFilter = 'all' | 'active' | 'expired';

const GRANT_FILTERS: GrantFilter[] = ['all', 'active', 'expired'];

const grantFilterLabel = (t: Messages, value: GrantFilter): string =>
  value === 'all' ? t.members.filterAll : value === 'active' ? t.members.filterActive : t.members.filterExpired;

const matchesGrantFilter = (member: MemberWithProductIds, filter: GrantFilter): boolean => {
  if (filter === 'all') return true;
  if (filter === 'active') return member.activeProductIds.length > 0;
  return member.productIds.length > 0 && member.activeProductIds.length === 0;
};

export const MembersPanel = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const members = useQuery(actions.members);
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const grantSearch = useGrantSearch();
  const [selected, setSelected] = useState<string[]>([]);
  const [grantTargets, setGrantTargets] = useState<string[] | undefined>();
  const [menu, setMenu] = useState<{ anchor: HTMLElement; member: MemberWithProductIds } | null>(null);
  const [bulkGrant, setBulkGrant] = useState(false);
  const openGrant = (targets?: string[], bulk = false) => { setGrantTargets(targets); setBulkGrant(bulk); grantSearch.setOpen(true); };
  const [exporting, setExporting] = useState<MemberExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [grantFilter, setGrantFilter] = useState<GrantFilter>('all');
  const [removing, setRemoving] = useState<MemberWithProductIds | null>(null);
  const [failedSubscriptionIds, setFailedSubscriptionIds] = useState<string[]>([]);
  const query = useDebouncedValue(search);
  const filterKey = `${query}|${grantFilter}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setSelected([]);
  }
  const impactMemberId = removing?.id ?? '';
  const removalGrants = useQuery({
    ...actions.memberGrants(impactMemberId),
    enabled: removing !== null,
  });
  const removalProgress = useQuery({
    ...actions.memberLearningSummary(impactMemberId),
    enabled: removing !== null,
  });
  const removeMember = useMutation({
    ...actions.removeMember,
    onSuccess: async (result, variables) => {
      setFailedSubscriptionIds(
        result.subscriptionCancellations.flatMap((cancellation) =>
          cancellation.outcome === 'failed' && cancellation.providerSubscriptionId !== null
            ? [cancellation.providerSubscriptionId]
            : [],
        ),
      );
      setSelected((ids) => ids.filter((id) => id !== variables.memberId));
      setRemoving(null);
      await queryClient.invalidateQueries(actions.membersInvalidates());
    },
  });

  const download = async (format: MemberExportFormat) => {
    setExporting(format);
    setExportError(null);
    try {
      const file = await queryClient.fetchQuery(actions.membersExport(format));
      const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(errorMessage(error, t));
    } finally {
      setExporting(null);
    }
  };

  const openMember = (memberId: string) =>
    void navigate({ to: '/panel/members/$memberId', params: { memberId } });
  const openCheckoutLinks = () =>
    void navigate({ to: '/panel/products', hash: 'product-actions' });

  const visibleMembers = (members.data?.members ?? [])
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((member) => matchesQuery(query, member.email, member.displayName))
    .filter((member) => matchesGrantFilter(member, grantFilter));
  const paged = usePagedList(visibleMembers, `${query}|${grantFilter}`);

  return (
    <PanelPage
      width="studio"
      title={t.members.heading}
      action={
        <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ flexWrap: 'wrap' }}>
          <Button variant="outlined" onClick={() => openGrant()}>{t.members.grantProduct}</Button>
          <Button
            variant="outlined"
            data-testid="export-csv"
            disabled={exporting !== null}
            onClick={() => void download('csv')}
          >
            {exporting === 'csv' ? t.members.exporting : t.members.exportCsv}
          </Button>
          <Button
            variant="outlined"
            data-testid="export-json"
            disabled={exporting !== null}
            onClick={() => void download('json')}
          >
            {exporting === 'json' ? t.members.exporting : t.members.exportJson}
          </Button>
          <Button id="invite-members" sx={{ scrollMarginTop: '1rem' }} variant="contained" onClick={() => setAdding(true)}>
            {t.members.add}
          </Button>
        </Stack>
      }
    >
      <ListSection
        toolbar={{
          search: (
          <SearchField
            value={search}
            onChange={setSearch}
            label={t.members.searchPlaceholder}
            placeholder={t.members.searchPlaceholder}
            testId="members-search"
          />
          ),
          filters: (
            <Stack direction="row" useFlexGap spacing="0.4rem" role="group" aria-label={t.members.grantFilterAria}>
              {GRANT_FILTERS.map((value) => (
                <Chip
                  key={value}
                  size="small"
                  clickable
                  variant={grantFilter === value ? 'filled' : 'outlined'}
                  color={grantFilter === value ? 'primary' : 'default'}
                  label={grantFilterLabel(t, value)}
                  aria-pressed={grantFilter === value}
                  data-testid={`members-grant-filter-${value}`}
                  onClick={() => setGrantFilter(value)}
                />
              ))}
            </Stack>
          ),
        }}
        pagination={members.isSuccess && visibleMembers.length > 0 ? <ListPagination paged={paged} testId="members-pagination" /> : undefined}
        isEmpty={members.isSuccess && members.data.members.length === 0}
        empty={(
          <StatusView
            state={{
              kind: 'empty',
              title: t.members.empty,
              action: (
                <Button onClick={openCheckoutLinks}>
                  {t.members.checkoutLinkAction}
                </Button>
              ),
            }}
          />
        )}
        noMatches={members.isSuccess && members.data.members.length > 0 && visibleMembers.length === 0 ? <Typography variant="body1">{t.members.noMatches}</Typography> : undefined}
      >
        {members.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.members.loading }} />
        ) : members.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(members.error, t), retry: { label: t.common.retry, onRetry: () => void members.refetch() } }} />
        ) : (
          <ResponsiveTable>
            <TableContainer>
              <Table size="small" aria-label={t.members.heading}>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox"><Checkbox slotProps={{ input: { 'aria-label': t.members.selectPage } }} checked={paged.pageItems.some((member) => member.deletedAt === null) && paged.pageItems.filter((member) => member.deletedAt === null).every((member) => selected.includes(member.id))} onChange={(_event, checked) => setSelected((ids) => checked ? [...new Set([...ids, ...paged.pageItems.filter((member) => member.deletedAt === null).map((member) => member.id)])] : ids.filter((id) => !paged.pageItems.some((member) => member.id === id)))} /></TableCell>
                  <TableCell>{t.members.colName}</TableCell>
                  <TableCell>{t.members.colStatus}</TableCell>
                  <TableCell align="right">{t.members.colProducts}</TableCell>
                  <TableCell>{t.members.colCreated}</TableCell>
                  <TableCell align="right">{t.members.colActions}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {paged.pageItems.map((member) => (
                  <TableRow key={member.id} data-testid="member-row">
                    <TableCell padding="checkbox"><Checkbox slotProps={{ input: { 'aria-label': t.members.selectMember({ email: member.email }) } }} checked={selected.includes(member.id)} disabled={member.deletedAt !== null} onChange={(_event, checked) => setSelected((ids) => checked ? [...ids, member.id] : ids.filter((id) => id !== member.id))} /></TableCell>
                    <TableCell><Button component={Link} to={`/panel/members/${encodeURIComponent(member.id)}`}><Stack sx={{ alignItems: 'flex-start' }}><span>{member.displayName ?? member.email}</span>{member.displayName !== null ? <Typography component="span" variant="caption">{member.email}</Typography> : null}</Stack></Button></TableCell>
                    <TableCell>
                      {member.deletedAt !== null ? (
                        <Chip size="small" variant="outlined" label={t.members.deletedBadge} data-testid="member-deleted-badge" />
                      ) : member.bannedAt !== null ? (
                        <Chip size="small" color="warning" label={t.members.bannedBadge} data-testid="member-banned-badge" />
                      ) : member.activeProductIds.length > 0 ? (
                        <Chip size="small" variant="outlined" color="success" label={t.members.active} />
                      ) : member.productIds.length > 0 ? (
                        <Chip size="small" variant="outlined" label={t.members.expired} />
                      ) : (
                        <Chip size="small" variant="outlined" label={t.members.noAccess} />
                      )}
                    </TableCell>
                    <TableCell align="right">{member.activeProductIds.length}</TableCell>
                    <TableCell>
                      <EntryDate component="time" dateTime={member.createdAt}>
                        {formatDate(member.createdAt, language)}
                      </EntryDate>
                    </TableCell>
                    <TableCell align="right">
                      <IconButton aria-label={t.members.rowActions({ email: member.email })} onClick={(event) => setMenu({ anchor: event.currentTarget, member })}>⋯</IconButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              </Table>
            </TableContainer>
          </ResponsiveTable>
        )}
      </ListSection>
      {adding ? (
        <AddMemberDialog
          onClose={() => setAdding(false)}
          onCreated={(memberId) => {
            setAdding(false);
            openMember(memberId);
          }}
        />
      ) : null}
      <ErasureRequestsSection />
      <TenantAuditLogSection />
      <Button component={Link} to="/panel/settings" hash="security">{t.members.auditSettingsLink}</Button>
      <Menu anchorEl={menu?.anchor} open={menu !== null} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => { if (menu) openMember(menu.member.id); setMenu(null); }}>{t.members.manage}</MenuItem>
        {menu?.member.deletedAt === null ? <MenuItem onClick={() => { if (menu) openGrant([menu.member.id]); setMenu(null); }}>{t.members.grantProduct}</MenuItem> : null}
        {menu?.member.deletedAt === null ? <MenuItem disabled={removeMember.isPending} onClick={() => { if (menu) setRemoving(menu.member); setMenu(null); }}>{t.members.remove}</MenuItem> : null}
      </Menu>
      {selected.length > 0 ? <Paper elevation={4} sx={{ position: 'sticky', bottom: 0, p: '1rem' }} data-testid="members-bulk-bar"><Stack direction="row" spacing="1rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}><Typography>{t.members.selectedCount({ count: selected.length })}</Typography><Button onClick={() => openGrant(selected, true)}>{t.members.grantProduct}</Button><Button onClick={() => setSelected([])}>{t.members.clearSelection}</Button></Stack></Paper> : null}
      {grantSearch.open ? <GrantAccessDrawer bulk={bulkGrant} members={members.data?.members ?? []} {...(grantTargets === undefined ? {} : { memberIds: grantTargets })} onClose={() => grantSearch.setOpen(false)} onProcessed={(id) => { setSelected((ids) => ids.filter((entry) => entry !== id)); setGrantTargets((ids) => bulkGrant ? ids?.filter((entry) => entry !== id) : ids); }} /> : null}
      {exportError !== null ? <Alert severity="error">{exportError}</Alert> : null}
      {failedSubscriptionIds.length > 0 ? (
        <Alert severity="warning" data-testid="member-remove-cancellation-warning">
          {t.members.removeCancellationWarning({
            providerSubscriptionIds: failedSubscriptionIds.join(', '),
          })}
        </Alert>
      ) : null}
      {removeMember.isError ? <Alert severity="error">{errorMessage(removeMember.error, t)}</Alert> : null}
      <ConfirmDialog
        open={removing !== null}
        title={t.members.removeConfirmTitle}
        body={
          <>
            <Typography variant="body1">
              {t.members.removeConfirmIntro({ email: removing?.email ?? '' })}
            </Typography>
            {removalGrants.isPending || removalProgress.isPending ? (
              <StatusView state={{ kind: 'loading', label: t.common.loading }} />
            ) : removalGrants.isError || removalProgress.isError ? (
              <StatusView
                state={{
                  kind: 'error',
                  message: localizePanelError(removalGrants.error ?? removalProgress.error, t),
                  retry: {
                    label: t.common.reload,
                    onRetry: () => {
                      void removalGrants.refetch();
                      void removalProgress.refetch();
                    },
                  },
                }}
              />
            ) : (
              <Typography variant="body2" data-testid="member-remove-impact">
                {t.members.removeImpact({
                  grants: removalGrants.data?.grants.length ?? 0,
                  completedLessons:
                    removalProgress.data?.summary.courses.reduce(
                      (total, course) => total + course.completedLessonCount,
                      0,
                    ) ?? 0,
                })}
              </Typography>
            )}
            {removeMember.isError ? <Alert severity="error">{errorMessage(removeMember.error, t)}</Alert> : null}
          </>
        }
        confirmLabel={removeMember.isPending ? t.members.removing : t.members.remove}
        cancelLabel={t.common.cancel}
        pending={removeMember.isPending}
        confirmDisabled={!removalGrants.isSuccess || !removalProgress.isSuccess}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing !== null && removalGrants.isSuccess && removalProgress.isSuccess) {
            removeMember.mutate({ memberId: removing.id });
          }
        }}
        data-testid="member-remove-dialog"
      />
    </PanelPage>
  );
};
