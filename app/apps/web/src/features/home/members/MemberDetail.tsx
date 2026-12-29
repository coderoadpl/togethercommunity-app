import { DownloadCopies } from '../downloads/DownloadCopies.js';
import { lazy, Suspense, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControl,
  FormLabel,
  InputLabel,
  LinearProgress,
  Link as MuiLink,
  IconButton,
  Menu,
  MenuItem,
  OutlinedInput,
  Select,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import {
  EMAIL_SEND_SOURCE_KINDS,
  isRedactedAuthEmailKind,
  type GrantSource,
  type MemberCourseLearningSummary,
  type MemberTimelineEvent,
  type MemberGrant,
  type MemberWithProductIds,
} from '#core/domain/index.js';

import { AdoptStripeSubscriptionDialog } from './AdoptStripeSubscriptionDialog.js';
import { SubscriptionCancellation } from './SubscriptionCancellation.js';

import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useLanguage, useTranslations, type Messages } from '../../../i18n/index.js';
import { formatDate, formatDateTime, formatPrice, formatRelativeTime } from '../../../lib/format.js';
import { DetailMeta, DetailTitle, EntryDate, GrantsTableFrame, OutlineIcon, RailCard, RailFact, StatusPill } from '../../../theme.js';
import { MutationError } from '../courses/feedback.js';
import { EmailSendSummary, sendKindLabel, sourceKindLabel } from '../marketing/EmailSendSummary.js';
import { MessageMemberButton } from './MessageMemberButton.js';
import { ViewAsMemberButton } from './ViewAsMemberButton.js';
import { PanelBackLink } from '../PanelBackLink.js';
import { GrantAccessDrawer, useGrantSearch } from './GrantAccessDrawer.js';
import { MemberAvatar, MemberStatusPill } from './MemberIdentity.js';

const LazyMemberEmailReassignmentDialog = lazy(async () => ({ default: (await import('./MemberEmailReassignmentDialog.js')).MemberEmailReassignmentDialog }));

const toIsoOrNull = (localValue: string): string | null =>
  localValue.trim() === '' ? null : new Date(localValue).toISOString();

const grantSourceLabel = (source: GrantSource, t: Messages): string => {
  switch (source) {
    case 'manual':
      return t.members.sourceManual;
    case 'simulated':
      return t.members.sourceSimulated;
    case 'stripe':
      return t.members.sourceStripe;
    case 'import':
      return t.members.sourceImport;
  }
};

const completionPercent = (completed: number, total: number): number =>
  total === 0 ? 0 : Math.round((completed / total) * 100);

const ActivityTime = ({ value }: { value: string }) => {
  const { language } = useLanguage();
  return (
    <EntryDate component="time" dateTime={value}>
      {formatRelativeTime(value, language)}
    </EntryDate>
  );
};

const HeaderMeta = ({ member }: { member: MemberWithProductIds }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const summary = useQuery(actions.memberLearningSummary(member.id));
  const lastActivityAt = summary.data?.summary.lastActivityAt ?? null;
  return (
    <DetailMeta>
      <span>{member.email}</span>
      <span className="DetailMeta-separator" aria-hidden>·</span>
      <span>{t.members.headerJoined({ date: formatDate(member.createdAt, language) })}</span>
      {lastActivityAt === null ? null : (
        <>
          <span className="DetailMeta-separator" aria-hidden>·</span>
          <span>{t.members.headerLastActivity({ time: formatRelativeTime(lastActivityAt, language) })}</span>
        </>
      )}
    </DetailMeta>
  );
};

const ProgressRailCard = ({ memberId, onDetails }: { memberId: string; onDetails: () => void }) => {
  const t = useTranslations();
  const summary = useQuery(actions.memberLearningSummary(memberId));
  const courses = summary.data?.summary.courses ?? [];
  if (courses.length === 0) return null;
  return (
    <RailCard component="section" data-testid="member-progress-rail">
      <div className="RailCard-header">
        <h2>{t.members.progressTab}</h2>
        <Button size="small" variant="text" onClick={onDetails}>{t.members.progressDetails}</Button>
      </div>
      {courses.map((course) => {
        const percent = completionPercent(course.completedLessonCount, course.accessibleLessonCount);
        return (
          <Stack key={course.courseId} useFlexGap spacing="0.35rem">
            <RailFact>
              <dt>{course.courseName}</dt>
              <dd>{percent}%</dd>
            </RailFact>
            <LinearProgress variant="determinate" value={percent} aria-label={`${course.courseName} — ${percent}%`} />
          </Stack>
        );
      })}
    </RailCard>
  );
};

const AccountSummary = ({ member }: { member: MemberWithProductIds }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  return (
    <SectionCard title={t.members.accountHeading}>
      <Stack useFlexGap spacing="0.4rem">
        <Typography variant="body2">
          {t.members.accountName}: {member.displayName ?? '—'}
        </Typography>
        <Typography variant="body2">{t.members.accountEmail}: {member.email}</Typography>
        <Typography variant="body2">
          {t.members.joined}:{' '}
          <EntryDate component="time" dateTime={member.createdAt}>
            {formatDate(member.createdAt, language)}
          </EntryDate>
        </Typography>
        {member.deletedAt === null ? <MessageMemberButton memberId={member.id} /> : null}
      </Stack>
    </SectionCard>
  );
};

const subscriptionListHeading = (subscriptions: readonly { status: string }[], t: Messages): string =>
  subscriptions.every((subscription) => subscription.status === 'active') ? t.members.activeSubscriptionsHeading : t.members.subscriptionsHeading;

const CommerceSummary = ({ memberId, mode }: { memberId: string; mode: 'all' | 'live' | 'test' }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const commerce = useQuery(actions.memberCommerce(memberId));
  if (commerce.isPending) {
    return <StatusView state={{ kind: 'loading', label: t.members.commerceLoading }} />;
  }
  if (commerce.isError) {
    return <StatusView state={{ kind: 'error', message: localizePanelError(commerce.error, t), retry: { label: t.common.retry, onRetry: () => void commerce.refetch() } }} />;
  }

  const subscriptions = commerce.data.activeSubscriptions.filter((subscription) => mode === 'all' || subscription.mode === mode);
  const subscriptionsHeading = subscriptionListHeading(subscriptions, t);

  return (
    <Box sx={{ display: 'grid', gap: '1rem', alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', xl: 'repeat(2, minmax(0, 1fr))' } }}>
      <SectionCard title={t.members.purchasesHeading}>
        {commerce.data.purchases.length === 0 ? (
          <StatusView state={{ kind: 'empty', title: t.members.purchasesEmpty }} />
        ) : (
          <TableContainer>
            <Table size="small" aria-label={t.members.purchasesHeading}>
              <TableHead>
                <TableRow>
                  <TableCell>{t.sales.date}</TableCell>
                  <TableCell>{t.sales.product}</TableCell>
                  <TableCell>{t.sales.amount}</TableCell>
                  <TableCell>{t.sales.status}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {commerce.data.purchases.filter((purchase) => mode === 'all' || purchase.mode === mode).map((purchase) => (
                  <TableRow key={purchase.id} data-testid="member-purchase-row">
                    <TableCell>
                      <MuiLink
                        component={Link}
                        to={`/panel/sales/${purchase.id}`}
                      >
                        {formatDateTime(purchase.createdAt, language)}
                      </MuiLink>
                    </TableCell>
                    <TableCell>{purchase.productTitle} {purchase.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}</TableCell>
                    <TableCell>{formatPrice(purchase.amountCents, purchase.currency, language)}</TableCell>
                    <TableCell>{t.sales[purchase.status]}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </SectionCard>

      <SectionCard title={subscriptionsHeading}>
        {subscriptions.length === 0 ? (
          <StatusView state={{ kind: 'empty', title: t.members.subscriptionsEmpty }} />
        ) : (
          <TableContainer>
            <Table size="small" aria-label={subscriptionsHeading}>
              <TableHead>
                <TableRow>
                  <TableCell>{t.sales.product}</TableCell>
                  <TableCell>{t.sales.status}</TableCell>
                  <TableCell>{t.members.subscriptionProvider}</TableCell>
                  <TableCell>{t.members.subscriptionPeriodEnd}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {subscriptions.map((subscription) => (
                  <TableRow key={subscription.id} data-testid="member-subscription-row">
                    <TableCell>{subscription.productTitle} {subscription.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}</TableCell>
                    <TableCell>
                      <Stack useFlexGap spacing="0.25rem">
                        <Chip
                          size="small"
                          color={subscription.status === 'active' ? 'success' : 'warning'}
                          label={t.members.subscriptionStatuses[subscription.status]}
                          sx={{ alignSelf: 'flex-start' }}
                        />
                        {subscription.cancelAtPeriodEnd ? (
                          <Typography variant="caption">{t.members.subscriptionWillCancel}</Typography>
                        ) : null}
                      </Stack>
                    </TableCell>
                    <TableCell>{t.members.providerLabels[subscription.provider]}</TableCell>
                    <TableCell>
                      {formatDate(subscription.currentPeriodEnd, language)}
                      {subscription.provider === 'stripe' ? <SubscriptionCancellation subscriptionId={subscription.id} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </SectionCard>
    </Box>
  );
};

const timelineDetails = (event: MemberTimelineEvent, t: Messages, language: 'pl' | 'en'): string => {
  const product = 'productTitle' in event.payload
    ? event.payload.productTitle ?? t.members.timelineUnavailableProduct
    : t.members.timelineUnavailableProduct;
  switch (event.type) {
    case 'purchase':
      return t.members.timelinePurchase({
        product,
        amount: formatPrice(event.payload.amountCents, event.payload.currency, language),
        status: t.sales[event.payload.status],
      });
    case 'subscription-adopted':
      return t.members.timelineAdoption({ product });
    case 'subscription-change':
      return t.members.timelineSubscription({
        product,
        status: t.members.subscriptionStatuses[event.payload.status],
        date: formatDate(event.payload.currentPeriodEnd, language),
      });
    case 'grant':
      return t.members.timelineGrant({ product, date: formatDate(event.payload.startsAt, language) });
    case 'revoke':
      return t.members.timelineRevoke({ product, date: formatDate(event.payload.expiresAt, language) });
    case 'lesson-completion':
      return t.members.timelineLesson({
        course: event.payload.courseTitle ?? t.members.timelineUnavailableCourse,
        lesson: event.payload.lessonTitle ?? t.members.timelineUnavailableLesson,
      });
    case 'sign-in':
      return '';
    case 'email-sent': {
      const { mailKind, source, subject, subjectRedacted } = event.payload;
      const kind = EMAIL_SEND_SOURCE_KINDS.find((candidate) => candidate === subject);
      if (subjectRedacted && mailKind === 'marketing' && source === 'api') return t.members.timelineEmail({ subject: t.marketing.apiCampaignLabel });
      if (subjectRedacted) return t.members.timelineEmail({ subject: kind === undefined ? sendKindLabel(mailKind, t) : sourceKindLabel(kind, t) });
      return t.members.timelineEmail({ subject: isRedactedAuthEmailKind(source) ? sourceKindLabel(source, t) : subject });
    }
    case 'banned':
      return t.members.timelineBan({ reason: event.payload.reason ?? '—' });
    case 'unbanned':
      return t.members.timelineUnban;
  }
};

const MemberTimeline = ({ memberId }: { memberId: string }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const timeline = useQuery(actions.memberTimeline(memberId));

  return (
    <Box component="section">
      <Typography variant="h2" component="h2" sx={{ mb: '1rem' }}>
        {t.members.timelineHeading}
      </Typography>
      {timeline.isPending ? (
        <StatusView state={{ kind: 'loading', label: t.members.timelineLoading }} />
      ) : timeline.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(timeline.error, t), retry: { label: t.common.retry, onRetry: () => void timeline.refetch() } }} />
      ) : timeline.data.events.length === 0 ? (
        <StatusView state={{ kind: 'empty', title: t.members.timelineEmpty }} />
      ) : (
        <TableContainer>
          <Table size="small" aria-label={t.members.timelineHeading}>
            <TableBody>
              {timeline.data.events.map((event) => (
                <TableRow key={event.id} data-testid="member-timeline-row">
                  <TableCell>
                    <EntryDate component="time" dateTime={event.occurredAt}>
                      {formatDateTime(event.occurredAt, language)}
                    </EntryDate>
                  </TableCell>
                  <TableCell>{t.members.timelineEventLabels[event.type]}</TableCell>
                  <TableCell>{timelineDetails(event, t, language)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Box>
  );
};

const LearningSummary = ({ memberId }: { memberId: string }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const summary = useQuery(actions.memberLearningSummary(memberId));
  const [resetting, setResetting] = useState<MemberCourseLearningSummary | null>(null);

  const reset = useMutation({
    ...actions.resetMemberProgress,
    onSuccess: async () => {
      setResetting(null);
      await queryClient.invalidateQueries(actions.memberLearningSummaryInvalidates(memberId));
    },
  });

  return (
    <Box component="section">
      <Typography variant="h2" component="h2" sx={{ mb: '0.35rem' }}>
        {t.members.learningHeading}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: '1rem' }}>
        {t.members.learningScopeHint}
      </Typography>
      {summary.isPending ? (
        <StatusView state={{ kind: 'loading', label: t.members.loadingLearning }} />
      ) : summary.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(summary.error, t), retry: { label: t.common.retry, onRetry: () => void summary.refetch() } }} />
      ) : (
        <Stack useFlexGap spacing="1rem">
          <Typography variant="body2">
            {t.members.lastActivity}:{' '}
            {summary.data.summary.lastActivityAt === null ? (
              t.members.noActivity
            ) : (
              <ActivityTime value={summary.data.summary.lastActivityAt} />
            )}
          </Typography>
          {summary.data.summary.courses.length === 0 ? (
            <StatusView state={{ kind: 'empty', title: t.members.noAccessibleCourses }} />
          ) : (
            <TableContainer>
              <Table size="small" aria-label={t.members.learningHeading}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t.members.colCourse}</TableCell>
                    <TableCell>{t.members.colProgress}</TableCell>
                    <TableCell>{t.members.colLatestCompleted}</TableCell>
                    <TableCell>{t.members.colCourseActivity}</TableCell>
                    <TableCell align="right">{t.members.colActions}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {summary.data.summary.courses.map((course) => {
                    const percent = completionPercent(
                      course.completedLessonCount,
                      course.accessibleLessonCount,
                    );
                    return (
                      <TableRow key={course.courseId} data-testid="learning-summary-row">
                        <TableCell>{course.courseName}</TableCell>
                        <TableCell>
                          <Stack useFlexGap spacing="0.35rem" sx={{ minWidth: '9rem' }}>
                            <Typography variant="body2">
                              {t.members.lessonsProgress({
                                completed: course.completedLessonCount,
                                total: course.accessibleLessonCount,
                              })}{' '}
                              · {percent}%
                            </Typography>
                            <LinearProgress
                              variant="determinate"
                              value={percent}
                              aria-label={`${course.courseName} — ${percent}%`}
                            />
                          </Stack>
                        </TableCell>
                        <TableCell>
                          {course.latestCompletedLesson === null
                            ? t.members.noLessonCompleted
                            : course.latestCompletedLesson.name}
                        </TableCell>
                        <TableCell>
                          {course.lastActivityAt === null ? (
                            t.members.noActivity
                          ) : (
                            <ActivityTime value={course.lastActivityAt} />
                          )}
                        </TableCell>
                        <TableCell align="right">
                          <Button
                            size="small"
                            variant="text"
                            color="error"
                            data-testid="reset-progress"
                            onClick={() => setResetting(course)}
                          >
                            {t.members.resetProgress}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {reset.isError ? <MutationError error={reset.error} /> : null}
        </Stack>
      )}

      <ConfirmDialog
        open={resetting !== null}
        title={t.members.resetProgressTitle}
        body={t.members.resetProgressConfirm({
          count: resetting?.completedLessonCount ?? 0,
          course: resetting?.courseName ?? '',
        })}
        confirmLabel={reset.isPending ? t.members.resettingProgress : t.members.resetProgress}
        cancelLabel={t.common.cancel}
        pending={reset.isPending}
        onClose={() => setResetting(null)}
        onConfirm={() => {
          if (resetting) reset.mutate({ memberId, courseId: resetting.courseId });
        }}
        confirmTestId="reset-progress-confirm"
      />
    </Box>
  );
};

const RenewControl = ({
  grant,
  memberId,
  onRenewed,
}: {
  grant: MemberGrant;
  memberId: string;
  onRenewed: () => Promise<void>;
}) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [expiresAt, setExpiresAt] = useState('');

  const renew = useMutation({
    ...actions.grantProductToMember,
    onSuccess: async () => {
      setOpen(false);
      setExpiresAt('');
      await onRenewed();
    },
  });

  if (!open) {
    return (
      <Button size="small" variant="text" onClick={() => setOpen(true)}>
        {t.members.renew}
      </Button>
    );
  }

  return (
    <Stack direction="row" useFlexGap spacing="0.4rem" sx={{ alignItems: 'center' }}>
      <OutlinedInput
        size="small"
        type="datetime-local"
        value={expiresAt}
        onChange={(event) => setExpiresAt(event.target.value)}
        inputProps={{ 'aria-label': t.members.renewExpiryLabel }}
      />
      <Button
        size="small"
        variant="text"
        disabled={renew.isPending}
        onClick={() => renew.mutate({ memberId, productId: grant.productId, expiresAt: toIsoOrNull(expiresAt) })}
      >
        {t.common.save}
      </Button>
      {renew.isError ? <MutationError error={renew.error} /> : null}
    </Stack>
  );
};

export const MemberDetail = ({ member, onBack }: { member: MemberWithProductIds; onBack: () => void }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const grants = useQuery(actions.memberGrants(member.id));
  const [mode, setMode] = useState<'all' | 'live' | 'test'>('all');
  const [tab, setTab] = useState<'overview' | 'progress' | 'timeline' | 'emails' | 'copies'>('overview');
  const grantSearch = useGrantSearch();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const commerce = useQuery(actions.memberCommerce(member.id));
  const purchases = (commerce.data?.purchases ?? []).filter((item) => mode === 'all' || item.mode === mode);
  const subscriptions = (commerce.data?.activeSubscriptions ?? []).filter((item) => mode === 'all' || item.mode === mode);
  const subscriptionsHeading = subscriptionListHeading(subscriptions, t);
  const hasCommerceRail = purchases.length > 0 || subscriptions.length > 0;
  const learning = useQuery(actions.memberLearningSummary(member.id));
  const hasRail = hasCommerceRail || (learning.data?.summary.courses.length ?? 0) > 0;
  const emails = useQuery({
    ...actions.memberEmailSends(member.id),
    enabled: tab === 'emails',
  });
  const [revoking, setRevoking] = useState<MemberGrant | null>(null);
  const [banReason, setBanReason] = useState('');
  const [confirmingBan, setConfirmingBan] = useState(false);
  const [reassigning, setReassigning] = useState(false);
  const [reassignRequested, setReassignRequested] = useState(false);
  const [reassigned, setReassigned] = useState<string | null>(null);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries(actions.memberGrantsInvalidates(member.id)),
      queryClient.invalidateQueries(actions.membersInvalidates()),
    ]);
  };

  const revoke = useMutation({
    ...actions.revokeGrant,
    onSuccess: async () => {
      setRevoking(null);
      await refresh();
    },
  });
  const setBanned = useMutation({
    ...actions.setMemberBanned,
    onSuccess: async () => {
      setConfirmingBan(false);
      setBanReason('');
      await queryClient.invalidateQueries(actions.membersInvalidates());
    },
  });

  return (
    <PanelPage
      width="studio"
      title={<DetailTitle><MemberAvatar member={member} large /><span className="DetailTitle-text">{member.displayName ?? member.email}</span><MemberStatusPill member={member} /></DetailTitle>}
      documentTitle={member.displayName ?? member.email}
      description={<HeaderMeta member={member} />}
      action={member.deletedAt === null ? <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}><ViewAsMemberButton memberId={member.id} memberName={member.displayName ?? member.email} /><Button variant="contained" onClick={() => grantSearch.setOpen(true)}>{t.members.grantProduct}</Button><IconButton aria-label={t.members.colActions} onClick={(event) => setMenuAnchor(event.currentTarget)}><OutlineIcon aria-hidden viewBox="0 0 24 24"><path d="M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" /></OutlineIcon></IconButton></Stack> : undefined}
      backTo={<PanelBackLink
        to="/panel/members"
        onClick={(event) => {
          event.preventDefault();
          onBack();
        }}
      >{t.members.allMembersBack}</PanelBackLink>}
    >
      {setBanned.isError ? <MutationError error={setBanned.error} /> : null}
      <Menu anchorEl={menuAnchor} open={menuAnchor !== null} onClose={() => setMenuAnchor(null)}>
        <MenuItem onClick={() => { setMenuAnchor(null); setConfirmingBan(true); }}>{member.bannedAt === null ? t.members.ban : t.members.unban}</MenuItem>
        {member.deletedAt === null ? (
          <MenuItem onClick={() => { setMenuAnchor(null); setReassigned(null); setReassignRequested(true); setReassigning(true); }}>{t.members.reassignAction}</MenuItem>
        ) : null}
      </Menu>
      {reassigned === null ? null : <Alert severity="success" onClose={() => setReassigned(null)}>{reassigned}</Alert>}
      {grantSearch.open && member.deletedAt === null ? <GrantAccessDrawer members={[member]} memberIds={[member.id]} onClose={() => grantSearch.setOpen(false)} /> : null}
      <Tabs value={tab} variant="scrollable" scrollButtons="auto" onChange={(_event, value: string) => setTab(value === 'emails' || value === 'progress' || value === 'timeline' || value === 'copies' ? value : 'overview')} aria-label={t.members.heading}>
        <Tab value="overview" label={t.members.accessTab} />
        <Tab value="progress" label={t.members.progressTab} />
        <Tab value="timeline" label={t.members.timelineHeading} />
        <Tab value="emails" label={t.members.emailsTab} />
        <Tab value="copies" label={t.members.copiesTab} />
      </Tabs>
      <Box sx={{ display: 'grid', gap: '1.5rem', alignItems: 'start', gridTemplateColumns: hasRail ? { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 18rem' } : 'minmax(0, 1fr)' }}>
      <Stack spacing="1.5rem" sx={{ minWidth: 0 }}>
      {tab === 'progress' ? <LearningSummary memberId={member.id} /> : null}
      {tab === 'timeline' ? <MemberTimeline memberId={member.id} /> : null}
      {tab === 'copies' ? <DownloadCopies query={{ memberId: member.id }} /> : null}

      {tab === 'emails' ? (
        <Box component="section">
          <Typography variant="h2" component="h2" sx={{ mb: '1rem' }}>
            {t.members.emailsTab}
          </Typography>
          {emails.isPending ? (
            <StatusView state={{ kind: 'loading', label: t.members.emailsLoading }} />
          ) : emails.isError ? (
            <StatusView state={{ kind: 'error', message: localizePanelError(emails.error, t), retry: { label: t.common.retry, onRetry: () => void emails.refetch() } }} />
          ) : emails.data.sends.length === 0 ? (
            <StatusView state={{ kind: 'empty', title: t.members.emailsEmpty }} />
          ) : (
            <Stack useFlexGap spacing="1rem">
              {emails.data.sends.map((send) => (
                <EmailSendSummary key={`${send.kind}:${send.id}`} send={send} memberId={member.id} />
              ))}
            </Stack>
          )}
        </Box>
      ) : tab === 'overview' ? (
        <>
          <FormControl size="small" sx={{ alignSelf: 'flex-start', minWidth: '12rem' }}>
            <InputLabel id="member-payment-mode-label">{t.sales.mode}</InputLabel>
            <Select labelId="member-payment-mode-label" label={t.sales.mode} value={mode} onChange={(event) => {
              const value = event.target.value; setMode(value === 'live' || value === 'test' ? value : 'all');
            }}>
              <MenuItem value="all">{t.sales.all}</MenuItem>
              <MenuItem value="live">{t.integrations.stripeLiveMode}</MenuItem>
              <MenuItem value="test">{t.integrations.stripeTestMode}</MenuItem>
            </Select>
          </FormControl>
          <SectionCard title={t.members.grantedProducts}>
            {grants.isPending ? (
              <StatusView state={{ kind: 'loading', label: t.members.loadingGrants }} />
            ) : grants.isError ? (
              <StatusView state={{ kind: 'error', message: localizePanelError(grants.error, t), retry: { label: t.common.retry, onRetry: () => void grants.refetch() } }} />
            ) : grants.data.grants.length === 0 ? (
              <StatusView state={{ kind: 'empty', title: t.members.noGrants }} />
            ) : (
              <GrantsTableFrame>
                <Table size="small" role="table" aria-label={t.members.grantedProducts}>
                  <TableHead>
                    <TableRow>
                      <TableCell>{t.members.colProduct}</TableCell>
                      <TableCell>{t.members.colWindow}</TableCell>
                      <TableCell>{t.members.colSource}</TableCell>
                      <TableCell>{t.members.colStatus}</TableCell>
                      <TableCell align="right">{t.members.colActions}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody role="rowgroup">
                    {grants.data.grants.filter((grant) => mode === 'all' || grant.mode === mode).map((grant) => (
                      <TableRow key={grant.id} role="row" data-testid="grant-row">
                        <TableCell role="cell" className="GrantsTable-product">{grant.productName} {grant.mode === 'test' ? <Chip size="small" label={t.sales.testChip} /> : null}</TableCell>
                        <TableCell role="cell" data-label={t.members.colWindow}>
                          {formatDate(grant.startsAt, language)} –{' '}
                          {grant.expiresAt === null
                            ? t.members.perpetual
                            : formatDate(grant.expiresAt, language)}
                        </TableCell>
                        <TableCell role="cell" data-label={t.members.colSource}>{grantSourceLabel(grant.source, t)}</TableCell>
                        <TableCell role="cell" data-label={t.members.colStatus}>
                          <StatusPill tone={grant.active ? 'positive' : 'neutral'}>
                            {grant.active ? t.members.active : t.members.expired}
                          </StatusPill>
                        </TableCell>
                        <TableCell align="right" role="cell" className="GrantsTable-actions">
                          <Stack
                            direction="row"
                            useFlexGap
                            spacing="0.4rem"
                            sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}
                          >
                            {member.deletedAt === null && grant.mode === 'live' ? (
                              <RenewControl grant={grant} memberId={member.id} onRenewed={refresh} />
                            ) : null}
                            <Button
                              size="small"
                              variant="text"
                              color="error"
                              onClick={() => setRevoking(grant)}
                            >
                              {t.members.revoke}
                            </Button>
                          </Stack>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </GrantsTableFrame>
            )}
            {revoke.isError ? <MutationError error={revoke.error} /> : null}
          </SectionCard>
          <AccountSummary member={member} />
          <CommerceSummary mode={mode} memberId={member.id} />
          {member.deletedAt === null ? (
            <SectionCard title={t.members.moderationHeading}>
              <Stack useFlexGap spacing="0.75rem">
                <Typography variant="body2" color="text.secondary">{t.members.banVsRemoval}</Typography>
                {member.bannedAt === null ? null : (
                  <>
                    <Chip
                      color="warning"
                      label={t.members.bannedSince({ date: formatDate(member.bannedAt, language) })}
                      sx={{ alignSelf: 'flex-start' }}
                    />
                    {member.bannedReason === null ? null : <Typography variant="body2">{member.bannedReason}</Typography>}
                  </>
                )}
              </Stack>
            </SectionCard>
          ) : null}
          {member.deletedAt === null ? (
            <>
              <Typography variant="body2" color="text.secondary">{t.members.adoptionHint}</Typography>
              <AdoptStripeSubscriptionDialog memberId={member.id} onAdopted={refresh} />
            </>
          ) : (
            <StatusView
              state={{ kind: 'empty', title: t.members.tombstoneNotice }}
              data-testid="member-tombstone-notice"
            />
          )}
        </>
      ) : null}
      </Stack>
      {hasRail ? (
        <Stack component="aside" useFlexGap spacing="1rem" sx={{ minWidth: 0 }}>
          <ProgressRailCard memberId={member.id} onDetails={() => setTab('progress')} />
          {hasCommerceRail ? (
            <RailCard sx={{ display: { xs: 'none', lg: 'flex' } }}>
              {subscriptions.length > 0 ? <><div className="RailCard-header"><h2>{subscriptionsHeading}</h2></div>{subscriptions.map((item) => <Stack key={item.id}><Typography variant="body2">{item.productTitle} {item.mode === 'test' ? <Chip component="span" size="small" label={t.sales.testChip} /> : null}</Typography><Typography variant="caption">{t.members.subscriptionStatuses[item.status]}</Typography></Stack>)}</> : null}
              {purchases.length > 0 ? <><div className="RailCard-header"><h2>{t.members.purchasesHeading}</h2></div>{purchases.slice(0, 5).map((item) => <Button key={item.id} component={Link} to={`/panel/sales/${item.id}`} sx={{ justifyContent: 'flex-start' }}>{item.productTitle} · {formatPrice(item.amountCents, item.currency, language)} {item.mode === 'test' ? <Chip component="span" size="small" label={t.sales.testChip} /> : null}</Button>)}</> : null}
            </RailCard>
          ) : null}
        </Stack>
      ) : null}
      </Box>
          <ConfirmDialog
            open={revoking !== null}
            title={t.members.revokeAccess}
            body={t.members.revokeConfirm({ product: revoking?.productName ?? '', email: member.email })}
            confirmLabel={revoke.isPending ? t.members.revoking : t.members.revoke}
            cancelLabel={t.common.cancel}
            pending={revoke.isPending}
            onClose={() => setRevoking(null)}
            onConfirm={() => {
              if (revoking) revoke.mutate({ grantId: revoking.id });
            }}
          />
          <ConfirmDialog
            open={confirmingBan}
            title={member.bannedAt === null ? t.members.ban : t.members.unban}
            body={member.bannedAt === null ? (
              <Stack useFlexGap spacing="0.75rem">
                <Typography variant="body2">{t.members.banConfirm({ email: member.email })}</Typography>
                <FormControl size="small">
                  <FormLabel htmlFor="member-ban-reason">{t.members.banReasonLabel}</FormLabel>
                  <OutlinedInput
                    id="member-ban-reason"
                    value={banReason}
                    onChange={(event) => setBanReason(event.target.value)}
                    inputProps={{ maxLength: 500 }}
                  />
                </FormControl>
              </Stack>
            ) : t.members.unbanConfirm({ email: member.email })}
            confirmLabel={member.bannedAt === null ? t.members.ban : t.members.unban}
            cancelLabel={t.common.cancel}
            pending={setBanned.isPending}
            onClose={() => setConfirmingBan(false)}
            onConfirm={() => setBanned.mutate({
              memberId: member.id,
              banned: member.bannedAt === null,
              ...(member.bannedAt === null && banReason.trim() !== '' ? { reason: banReason } : {}),
            })}
          />
          {member.deletedAt === null && reassignRequested ? (
            <Suspense fallback={null}>
              <LazyMemberEmailReassignmentDialog
                member={member}
                open={reassigning}
                onClose={() => setReassigning(false)}
                onDone={(message) => {
                  setReassigning(false);
                  setReassigned(message);
                }}
              />
            </Suspense>
          ) : null}
    </PanelPage>
  );
};
