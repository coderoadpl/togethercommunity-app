import { useEffect, type ReactNode } from 'react';
import { Box, Button, Link, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink, useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import type { MemberNavigationCourse } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { StatusView } from '../../components/layout/index.js';
import { CompletionMark } from '../../components/ui/CompletionMark.js';
import { localizeError, useTranslations } from '../../i18n/index.js';
import {
  CourseCardRoot,
  ProgressPercentText,
  RailProgressBar,
  SHELL_ANCHOR_TARGET_STYLE,
} from '../../theme.js';
import { CourseCard } from './CourseCards.js';
import { coursePercent, isCourseDone, type CourseLessonCounts } from './course-progress.js';
import { LiveNowBanner } from './events/LiveNowBanner.js';
import { UpcomingEventsStrip } from './events/UpcomingEventsStrip.js';
import { HomeFeedSection } from './HomeFeedSection.js';
import { MemberSurface } from './MemberSurface.js';
import { EmptyLibraryIcon } from './overview-icons.js';
import { anonHomePath } from './shell/member-nav.js';
import { SectionHeadingLink } from './shell/shell-chrome.js';
import { LockedSpaceCard, SpaceCard } from './SpaceCards.js';

const isUnauthorized = (error: Error | null) =>
  error instanceof ApiError && error.appError.code === 'unauthorized';

const isForbidden = (error: Error | null) =>
  error instanceof ApiError && error.appError.code === 'forbidden';

const latestActivityCourse = (courses: MemberNavigationCourse[]): MemberNavigationCourse | null =>
  courses.reduce<MemberNavigationCourse | null>((best, course) => {
    if (course.lastActivityAt === null) return best;
    if (best?.lastActivityAt == null) return course;
    return course.lastActivityAt > best.lastActivityAt ? course : best;
  }, null);

const continueCourse = (courses: MemberNavigationCourse[]): MemberNavigationCourse | null =>
  latestActivityCourse(courses)
  ?? courses.find((course) => course.completedLessonCount < course.accessibleLessonCount)
  ?? null;

const ContinueCard = ({ course }: { course: MemberNavigationCourse }) => {
  const t = useTranslations();
  const progress = useQuery({
    ...actions.studentProgress(course.courseId), staleTime: 0, refetchOnMount: 'always',
  });
  const target = progress.data?.progress.resume?.target;
  if (target == null) return null;

  const percent = coursePercent(course);
  const done = isCourseDone(course);
  const isReview = progress.data?.progress.resume?.isReview === true;

  return (
    <CourseCardRoot data-testid="start-continue">
      <Stack useFlexGap sx={{ rowGap: '0.85rem', p: '1.25rem' }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="overline" component="p">
            {t.start.continueHeading}
          </Typography>
          <Typography
            variant="h2"
            component="h2"
            sx={{
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {course.courseName}
          </Typography>
        </Box>
        <Typography variant="body2" component="p">
          {isReview
            ? t.start.reviewLabel({ lesson: target.name })
            : t.start.continueLabel({ lesson: target.name })}
        </Typography>
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center' }}>
          <RailProgressBar
            variant="determinate"
            value={percent}
            aria-label={t.courseOverview.progressTitle}
            sx={{ flex: 1 }}
          />
          <ProgressPercentText variant="caption" component="span" sx={{ mx: '0.5rem' }}>
            {t.courseOverview.percentValue({ percent })}
          </ProgressPercentText>
          {done ? <CompletionMark label={t.courseOverview.courseCompleted} /> : null}
        </Stack>
        <Box>
          <Button
            variant="contained"
            component={RouterLink}
            to={`/my/courses/${encodeURIComponent(course.courseId)}/lessons/${encodeURIComponent(target.id)}`}
            data-testid="start-continue-cta"
          >
            {isReview ? t.start.reviewCta : t.start.continueCta}
          </Button>
        </Box>
      </Stack>
    </CourseCardRoot>
  );
};

export const TileSection = ({
  title,
  to,
  id,
  testId,
  aside,
  children,
}: {
  title: string;
  to?: string;
  id?: string | undefined;
  testId: string;
  aside?: ReactNode;
  children: ReactNode;
}) => {
  const heading = (
    <Typography variant="h3" component="h2" sx={{ mb: '0.9rem' }}>
      {to === undefined ? title : (
        <SectionHeadingLink component={RouterLink} to={to} data-testid={`${testId}-link`}>
          {title}
          <Box component="span" aria-hidden sx={{ ml: '0.35rem' }}>
            →
          </Box>
        </SectionHeadingLink>
      )}
    </Typography>
  );
  return (
    <Box
      component="section"
      id={id}
      tabIndex={id === undefined ? undefined : -1}
      data-testid={testId}
      sx={id === undefined ? undefined : SHELL_ANCHOR_TARGET_STYLE}
    >
      {aside === undefined ? heading : (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: '1rem' }}>
          {heading}
          {aside}
        </Box>
      )}
      <Box
        sx={{
          display: 'grid',
          gap: '1rem',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)' },
        }}
      >
        {children}
      </Box>
    </Box>
  );
};

export const StartPage = () => {
  const t = useTranslations();
  const navigation = useQuery({ ...actions.memberNavigation, staleTime: 0, refetchOnMount: 'always' });
  const courses = useQuery(actions.studentCourses);
  const navigate = useNavigate();
  const unauthorized = isUnauthorized(navigation.error) || isUnauthorized(courses.error);

  useEffect(() => {
    if (unauthorized) void navigate({ to: anonHomePath() });
  }, [navigate, unauthorized]);

  if (navigation.isPending || courses.isPending) {
    return (
      <MemberSurface
        title={t.start.title}
        eyebrow={t.start.eyebrow}
        state={{ kind: 'loading', label: t.common.loading }}
      />
    );
  }

  if (unauthorized) return null;

  if (navigation.isError || courses.isError) {
    const error = navigation.error ?? courses.error;
    return (
      <MemberSurface
        title={t.start.title}
        eyebrow={t.start.eyebrow}
        state={{
          kind: 'error',
          message: isForbidden(error) ? t.student.staffNoMember : localizeError(error, t),
          retry: {
            label: t.common.retry,
            onRetry: () => {
              void navigation.refetch();
              void courses.refetch();
            },
          },
        }}
      />
    );
  }

  const { spaces, courses: navigationCourses, lockedSpaces } = navigation.data.navigation;
  const counts = new Map<string, CourseLessonCounts>(
    navigationCourses.map((course) => [course.courseId, course]),
  );
  const resumable = continueCourse(navigationCourses);

  if (spaces.length === 0 && courses.data.courses.length === 0 && lockedSpaces.length === 0) {
    return (
      <MemberSurface title={t.start.title} eyebrow={t.start.eyebrow}>
        <StatusView
          state={{
            kind: 'empty',
            icon: <EmptyLibraryIcon />,
            title: t.start.emptyTitle,
            body: t.start.emptyBody,
            action: <Link component={RouterLink} to="/my/products">{t.student.myProducts}</Link>,
          }}
          data-testid="start-empty-state"
        />
      </MemberSurface>
    );
  }

  return (
    <MemberSurface title={t.start.title} eyebrow={t.start.eyebrow}>
      <Stack useFlexGap sx={{ rowGap: '2rem' }}>
        {resumable === null ? null : <ContinueCard course={resumable} />}
        <LiveNowBanner spaceId={null} />
        <UpcomingEventsStrip />
        {spaces.length === 0 ? null : <HomeFeedSection />}
        {spaces.length === 0 ? null : (
          <TileSection title={t.start.spacesSection} to="/community" testId="start-spaces">
            {spaces.map((space) => (
              <SpaceCard key={space.id} space={space} />
            ))}
          </TileSection>
        )}
        {courses.data.courses.length === 0 ? null : (
          <TileSection title={t.start.coursesSection} to="/my" testId="start-courses">
            {courses.data.courses.map((course) => {
              const progress = counts.get(course.id);
              return (
                <CourseCard
                  key={course.id}
                  course={course}
                  {...(progress === undefined ? {} : { counts: progress })}
                />
              );
            })}
          </TileSection>
        )}
        {lockedSpaces.length === 0 ? null : (
          <TileSection title={t.start.lockedSection} testId="start-locked">
            {lockedSpaces.map((space) => (
              <LockedSpaceCard key={space.id} space={space} />
            ))}
          </TileSection>
        )}
      </Stack>
    </MemberSurface>
  );
};
