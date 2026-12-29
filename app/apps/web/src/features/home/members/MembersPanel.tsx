import { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import type { MemberExportFormat, MemberWithProductIds, Product } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, ResponsiveTable, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { FilterChips } from '../../../components/ui/FilterChips.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizeErrorCodeForPanel, localizePanelError, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDate } from '../../../lib/format.js';
import { EntryDate, ListRowSecondary, ListRowTitle, MemberIdentity, MembersTableFrame, ProductChip, ProductChipRow, VisuallyHidden } from '../../../theme.js';
import { AddMemberDialog } from './AddMemberDialog.js';
import { ErasureRequestsSection } from './ErasureRequestsSection.js';
import { GrantAccessDrawer, useGrantSearch } from './GrantAccessDrawer.js';
import { MemberAvatar, MemberStatusPill } from './MemberIdentity.js';

const errorMessage = (error: unknown, t: Messages): string =>
  error instanceof ApiError ? localizeErrorCodeForPanel(error.appError.code, t) : t.members.exportFailed;

type GrantFilter = 'all' | 'active' | 'expired' | 'banned';

const GRANT_FILTERS: GrantFilter[] = ['all', 'active', 'expired', 'banned'];

const grantFilterLabel = (t: Messages, value: GrantFilter): string =>
  value === 'all' ? t.members.filterAll : value === 'active' ? t.members.filterActive : value === 'expired' ? t.members.filterExpired : t.members.filterBanned;

const matchesGrantFilter = (member: MemberWithProductIds, filter: GrantFilter): boolean => {
  if (filter === 'all') return true;
  if (filter === 'active') return member.activeProductIds.length > 0;
  if (filter === 'banned') return member.bannedAt !== null;
  return member.productIds.length > 0 && member.activeProductIds.length === 0;
};

const VISIBLE_PRODUCT_CHIPS = 2;

const ActiveProducts = ({ productIds, products }: { productIds: readonly string[]; products: ReadonlyMap<string, Product> | undefined }) => {
  if (productIds.length === 0) return <ListRowSecondary component="span">—</ListRowSecondary>;
  if (products === undefined) return <ListRowSecondary component="span">{productIds.length}</ListRowSecondary>;
  const known = productIds.flatMap((id) => {
    const product = products.get(id);
    return product === undefined ? [] : [product];
  });
  const shown = known.slice(0, VISIBLE_PRODUCT_CHIPS);
  const hidden = productIds.length - shown.length;
  const hiddenTitles = known.slice(VISIBLE_PRODUCT_CHIPS).map((product) => product.title).join(', ');
  return (
    <ProductChipRow>
      {shown.map((product) => (
        <ProductChip key={product.id} title={product.title}>
          <span className="ProductChip-cover" aria-hidden>
            {product.coverUrl === null ? product.title.trim().charAt(0).toLocaleUpperCase() : <img src={product.coverUrl} alt="" loading="lazy" />}
          </span>
          <span className="ProductChip-label">{product.title}</span>
        </ProductChip>
      ))}
      {hidden > 0 ? <ProductChip className="ProductChip-overflow" title={hiddenTitles.length > 0 ? hiddenTitles : undefined}>+{hidden}</ProductChip> : null}
    </ProductChipRow>
  );
};

export const MembersPanel = () => {
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  const t = useTranslations();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const members = useQuery(actions.members);
  const products = useQuery(actions.products);
  const productsById = products.isSuccess ? new Map(products.data.products.map((product) => [product.id, product])) : undefined;
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const grantSearch = useGrantSearch();
  const [selected, setSelected] = useState<string[]>([]);
  const [grantTargets, setGrantTargets] = useState<string[] | undefined>();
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

  const searchedMembers = [...(members.data?.members ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((member) => matchesQuery(query, member.email, member.displayName));
  const visibleMembers = searchedMembers.filter((member) => matchesGrantFilter(member, grantFilter));
  const paged = usePagedList(visibleMembers, `${query}|${grantFilter}`);
  const loadedMembers = members.data?.members ?? [];

  return (
    <PanelPage
      width="studio"
      title={t.members.heading}
      description={members.isSuccess
        ? t.members.headerSummary({ total: loadedMembers.length, active: loadedMembers.filter((member) => member.activeProductIds.length > 0).length })
        : undefined}
      action={
        <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <RowActionsMenu
            label={t.members.moreActions}
            data-testid="members-more-actions"
            actions={[
              { label: exporting === 'csv' ? t.members.exporting : t.members.exportCsv, disabled: exporting !== null, onSelect: () => void download('csv'), 'data-testid': 'export-csv' },
              { label: exporting === 'json' ? t.members.exporting : t.members.exportJson, disabled: exporting !== null, onSelect: () => void download('json'), 'data-testid': 'export-json' },
            ]}
          />
          <Button variant="contained" onClick={() => openGrant()}>{t.members.grantProduct}</Button>
        </Stack>
      }
    >
      <PanelListSection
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
            <FilterChips
              label={t.members.grantFilterAria}
              value={grantFilter}
              onChange={setGrantFilter}
              options={GRANT_FILTERS.map((value) => ({
                value,
                label: grantFilterLabel(t, value),
                count: members.isSuccess ? searchedMembers.filter((member) => matchesGrantFilter(member, value)).length : undefined,
                'data-testid': `members-grant-filter-${value}`,
              }))}
            />
          ),
          actions: (
            <Button id="invite-members" sx={{ scrollMarginTop: '1rem' }} variant="outlined" onClick={() => setAdding(true)}>
              {t.members.add}
            </Button>
          ),
        }}
        status={
          members.isPending
            ? { kind: 'loading', label: t.members.loading }
            : members.isError
              ? {
                  kind: 'error',
                  message: localizePanelError(members.error, t),
                  retry: { label: t.common.retry, onRetry: () => void members.refetch() },
                }
              : undefined
        }
        pagination={members.isSuccess && visibleMembers.length > 0 ? <ListPagination paged={paged} testId="members-pagination" /> : undefined}
        isEmpty={members.isSuccess && members.data.members.length === 0}
        empty={(
          <StatusView
            surface={false}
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
        <MembersTableFrame className="MembersTable-stacked">
        <ResponsiveTable>
            <TableContainer>
              <Table size="small" aria-label={t.members.heading}>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox" className="MembersTable-select"><Checkbox slotProps={{ input: { 'aria-label': t.members.selectPage } }} checked={paged.pageItems.some((member) => member.deletedAt === null) && paged.pageItems.filter((member) => member.deletedAt === null).every((member) => selected.includes(member.id))} onChange={(_event, checked) => setSelected((ids) => checked ? [...new Set([...ids, ...paged.pageItems.filter((member) => member.deletedAt === null).map((member) => member.id)])] : ids.filter((id) => !paged.pageItems.some((member) => member.id === id)))} /></TableCell>
                  <TableCell>{t.members.colName}</TableCell>
                  {phone ? null : <TableCell className="MembersTable-status">{t.members.colStatus}</TableCell>}
                  <TableCell className="MembersTable-wide">{t.members.colProducts}</TableCell>
                  <TableCell className="MembersTable-wide">{t.members.colCreated}</TableCell>
                  <TableCell align="right" className="MembersTable-actions"><VisuallyHidden>{t.members.colActions}</VisuallyHidden></TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {paged.pageItems.map((member) => (
                  <TableRow key={member.id} data-testid="member-row">
                    <TableCell padding="checkbox" className="MembersTable-select"><Checkbox slotProps={{ input: { 'aria-label': t.members.selectMember({ email: member.email }) } }} checked={selected.includes(member.id)} disabled={member.deletedAt !== null} onChange={(_event, checked) => setSelected((ids) => checked ? [...ids, member.id] : ids.filter((id) => id !== member.id))} /></TableCell>
                    <TableCell>
                      <MemberIdentity>
                        <MemberAvatar member={member} />
                        <span className="MemberIdentity-text">
                          <ListRowTitle component="span">
                            <Link to="/panel/members/$memberId" params={{ memberId: member.id }}>{member.displayName ?? member.email}</Link>
                          </ListRowTitle>
                          {member.displayName !== null ? <ListRowSecondary component="span">{member.email}</ListRowSecondary> : null}
                          <span className="MembersTable-narrow">
                            {phone ? <MemberStatusPill member={member} /> : null}
                            <ActiveProducts productIds={member.activeProductIds} products={productsById} />
                          </span>
                        </span>
                      </MemberIdentity>
                    </TableCell>
                    {phone ? null : (
                      <TableCell>
                        <MemberStatusPill member={member} />
                      </TableCell>
                    )}
                    <TableCell className="MembersTable-wide"><ActiveProducts productIds={member.activeProductIds} products={productsById} /></TableCell>
                    <TableCell className="MembersTable-wide">
                      <EntryDate component="time" dateTime={member.createdAt}>
                        {formatDate(member.createdAt, language)}
                      </EntryDate>
                    </TableCell>
                    <TableCell align="right">
                      <RowActionsMenu
                        label={t.members.rowActions({ email: member.email })}
                        actions={[
                          { label: t.members.manage, to: `/panel/members/${encodeURIComponent(member.id)}` },
                          member.deletedAt === null && { label: t.members.grantProduct, onSelect: () => openGrant([member.id]) },
                          member.deletedAt === null && {
                            label: t.members.remove,
                            destructive: true,
                            disabled: removeMember.isPending,
                            onSelect: () => setRemoving(member),
                          },
                        ]}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              </Table>
            </TableContainer>
        </ResponsiveTable>
        </MembersTableFrame>
      </PanelListSection>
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
      <Button component={Link} to="/panel/settings" hash="team-activity">{t.members.auditSettingsLink}</Button>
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
