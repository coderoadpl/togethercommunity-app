import { Fragment } from 'react';
import { Box, Divider, List, ListItemIcon, ListItemText, Tooltip, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';

import type { MemberNavigationSpace } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { TenantLogo } from '../../../branding.js';
import { CompletionMark } from '../../../components/ui/CompletionMark.js';
import { ProgressRing } from '../../../components/ui/ProgressRing.js';
import { useTranslations } from '../../../i18n/index.js';
import { useCheckoutLink } from '../checkout-link.js';
import { CountBadge, SidebarProgressPercent, VisuallyHidden } from '../../../theme.js';
import { MemberAccountIdentityBlock, useMemberAccountActions } from '../MemberAccountActions.js';
import { coursePercent, isCourseDone } from '../course-progress.js';
import { UserAvatar } from '../../../components/ui/UserAvatar.js';
import { LockClosed } from '../tree-icons.js';
import { LockedSpaceTooltipTitle } from '../SpaceCards.js';
import { nestSpacesUnderCourses } from './course-spaces.js';
import {
  activeNavEntry,
  memberHomePath,
  memberSearchPath,
  type MemberNavEntry,
} from './member-nav.js';
import {
  BrandLink,
  IdentityRow,
  NavRow,
  type ShellLinkProps,
  type ShellVariant,
} from './shell-chrome.js';
import { ProductsIcon, SearchIcon, SpaceIcon, StartIcon } from './shell-icons.js';
import { LinkRow, SidebarError, SidebarLoading, SubLinkRow } from './sidebar-rows.js';

const NavigationList = ({ active }: { active: MemberNavEntry | null }) => {
  const t = useTranslations();
  const navigation = useQuery(actions.memberNavigation);
  const checkoutLink = useCheckoutLink();

  if (navigation.isPending) return <SidebarLoading />;

  if (navigation.isError) {
    return <SidebarError error={navigation.error} onRetry={() => void navigation.refetch()} />;
  }

  const { spaces, courses, lockedSpaces } = navigation.data.navigation;
  const { spacesByCourse, ungroupedSpaces } = nestSpacesUnderCourses(spaces, courses);

  const spaceRowProps = (space: MemberNavigationSpace) => ({
    to: `/community/${encodeURIComponent(space.id)}`,
    label: space.name,
    active: active?.kind === 'space' && active.spaceId === space.id,
    testId: `sidebar-space-${space.id}`,
    ...(space.unread
      ? { unread: { label: t.shell.spaceUnreadLabel({ name: space.name }) } }
      : {}),
  });

  return (
    <List component="div" disablePadding>
      {ungroupedSpaces.map((space) => (
        <LinkRow key={space.id} icon={<SpaceIcon />} {...spaceRowProps(space)} />
      ))}
      {courses.map((course) => {
        const percent = coursePercent(course);
        const done = isCourseDone(course);
        return (
          <Fragment key={course.courseId}>
            <NavRow
              component={Link}
              to={`/my/courses/${encodeURIComponent(course.courseId)}`}
              selected={active?.kind === 'course' && active.courseId === course.courseId}
              aria-current={
                active?.kind === 'course' && active.courseId === course.courseId ? 'page' : undefined
              }
              aria-label={t.shell.courseProgressLabel({ name: course.courseName, percent })}
              data-testid={`sidebar-course-${course.courseId}`}
            >
              <ListItemIcon>
                {done ? (
                  <CompletionMark label={t.courseOverview.courseCompleted} />
                ) : (
                  <ProgressRing value={percent} />
                )}
              </ListItemIcon>
              <Tooltip title={course.courseName} enterDelay={600} describeChild>
                <ListItemText
                  primary={course.courseName}
                  slotProps={{ primary: { noWrap: true } }}
                />
              </Tooltip>
              {done ? null : (
                <SidebarProgressPercent variant="caption" component="span" sx={{ flexShrink: 0 }}>
                  {`${percent}%`}
                </SidebarProgressPercent>
              )}
            </NavRow>
            {(spacesByCourse.get(course.courseId) ?? []).map((space) => (
              <SubLinkRow key={space.id} {...spaceRowProps(space)} />
            ))}
          </Fragment>
        );
      })}
      {lockedSpaces.map((space) => {
        const checkout = checkoutLink(space.productIds[0]);
        const linkProps: ShellLinkProps & { disabled?: boolean } = checkout === null
          ? { component: 'div', disabled: true }
          : { component: Link, to: checkout };
        return (
          <Tooltip key={space.id} title={<LockedSpaceTooltipTitle space={space} />}>
            <NavRow {...linkProps} data-testid={`sidebar-locked-${space.id}`}>
              <ListItemIcon>
                <LockClosed />
              </ListItemIcon>
              <ListItemText primary={space.name} slotProps={{ primary: { noWrap: true } }} />
            </NavRow>
          </Tooltip>
        );
      })}
    </List>
  );
};

const DownloadsSection = ({ active }: { active: MemberNavEntry | null }) => {
  const t = useTranslations();
  const products = useQuery(actions.myProducts);

  if (products.isPending) return <SidebarLoading />;
  if (products.isError) {
    return <SidebarError error={products.error} onRetry={() => void products.refetch()} />;
  }

  const downloads = products.data.products.filter(
    (product) => product.grantStatus === 'active' && product.downloads.length > 0,
  );
  if (downloads.length === 0) return null;

  return (
    <Box component="section" data-testid="sidebar-downloads">
      <Typography variant="overline" component="h2" sx={{ px: '0.6rem', pt: '0.75rem' }}>
        {t.shell.downloadsSection}
      </Typography>
      <List component="div" disablePadding>
        {downloads.map((product) => (
          <LinkRow
            key={product.id}
            to={`/my/course/${encodeURIComponent(product.id)}`}
            label={product.title}
            icon={<ProductsIcon />}
            active={active?.kind === 'product' && active.productId === product.id}
            testId={`sidebar-product-${product.id}`}
          />
        ))}
      </List>
    </Box>
  );
};

export const MemberSidebar = ({
  name,
  email,
  avatarUrl,
  variant,
}: {
  name: string;
  email: string;
  avatarUrl: string | null;
  variant: ShellVariant;
}) => {
  const t = useTranslations();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const active = activeNavEntry(pathname);
  const account = useMemberAccountActions();
  const messages = account.actions.find((action) => action.key === 'messages');

  return (
    <Box
      component="nav"
      aria-label={t.shell.navigationAria}
      data-testid="member-sidebar"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        px: '0.6rem',
        pt: '0.5rem',
        pb: '0.75rem',
      }}
    >
      {variant === 'drawer' ? (
        <BrandLink
          component={Link}
          to={memberHomePath()}
          data-testid="sidebar-brand"
          sx={{ px: '0.6rem', pb: '0.9rem' }}
        >
          <TenantLogo />
        </BrandLink>
      ) : null}
      {variant === 'sheet' ? (
        <>
          <MemberAccountIdentityBlock
            avatarUrl={avatarUrl}
            displayName={name}
            email={email}
            surface="sheet"
            testId="member-identity"
          />
          <Divider sx={{ my: '0.5rem' }} />
        </>
      ) : null}
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {variant === 'drawer' ? (
          <List component="div" disablePadding>
            <LinkRow
              to={memberHomePath()}
              label={t.shell.start}
              icon={<StartIcon />}
              active={active?.kind === 'start'}
              testId="sidebar-start"
            />
            <LinkRow
              to={memberSearchPath()}
              label={t.shell.searchEntry}
              icon={<SearchIcon />}
              active={active?.kind === 'search'}
              testId="sidebar-search"
            />
          </List>
        ) : null}
        {variant === 'drawer' && messages?.kind === 'link' ? (
          <List component="div" disablePadding>
            <NavRow
              component={Link}
              to={messages.to}
              selected={active?.kind === 'messages'}
              aria-current={active?.kind === 'messages' ? 'page' : undefined}
              data-testid="sidebar-messages"
            >
              <ListItemIcon>{messages.icon}</ListItemIcon>
              <ListItemText primary={messages.label} />
              {messages.unread === undefined ? null : (
                <>
                  <CountBadge aria-hidden data-testid="sidebar-messages-unread">
                    {messages.unread.count}
                  </CountBadge>
                  <VisuallyHidden>{messages.unread.label}</VisuallyHidden>
                </>
              )}
            </NavRow>
          </List>
        ) : null}
        <Typography
          variant="overline"
          component="p"
          sx={{ px: '0.6rem', pt: variant === 'drawer' ? '0.75rem' : 0 }}
        >
          {t.shell.spacesSection}
        </Typography>
        <NavigationList active={active} />
        <DownloadsSection active={active} />
      </Box>
      {variant === 'drawer' ? (
        <>
          <Divider sx={{ my: '0.5rem' }} />
          <IdentityRow component={Link} to="/account" data-testid="member-identity">
            <UserAvatar name={name} email={email} imageUrl={avatarUrl} />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" component="p" noWrap>
                {name}
              </Typography>
              <Typography variant="caption" component="p" color="text.secondary" noWrap>
                {email}
              </Typography>
            </Box>
          </IdentityRow>
        </>
      ) : null}
    </Box>
  );
};
