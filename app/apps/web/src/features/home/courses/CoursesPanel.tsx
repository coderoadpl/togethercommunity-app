import { useState, type FormEvent } from 'react';
import {
  Button,
  FormControl,
  FormLabel,
  OutlinedInput,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import type { Course } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { FilterChip, FilterChips } from '../../../components/ui/FilterChips.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import {
  StudioCourseBody,
  StudioCourseCover,
  StudioCourseFooter,
  StudioCourseGrid,
  StudioCourseCard,
  StudioCourseTitle,
  ListRowSecondary,
  StudioNewCourseLink,
  StatusPill,
} from '../../../theme.js';
import { PanelBackLink, PanelTextLink } from '../PanelBackLink.js';
import { ImageAssetField } from '../ImageAssetField.js';
import { MutationError } from './feedback.js';

const CreateCourseForm = ({ onCreated }: { onCreated: (courseId: string) => void }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const errorId = 'create-course-error';

  const createCourse = useMutation({
    ...actions.createCourse,
    onSuccess: async ({ course }) => {
      await queryClient.invalidateQueries(actions.coursesInvalidates());
      onCreated(course.id);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    createCourse.mutate({
      name: name.trim(),
      description,
      imageUrl: imageUrl.trim() ? imageUrl.trim() : null,
    });
  };

  return (
    <SectionCard title={t.courses.detailsHeading} onSubmit={submit}>
      <FormControl fullWidth>
        <FormLabel htmlFor="course-name">{t.common.name}</FormLabel>
        <OutlinedInput id="course-name" value={name} onChange={(event) => setName(event.target.value)} required aria-describedby={createCourse.isError ? errorId : undefined} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="course-description">{t.common.description}</FormLabel>
        <OutlinedInput
          id="course-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          multiline
          minRows={3}
          aria-describedby={createCourse.isError ? errorId : undefined}
        />
      </FormControl>
      <ImageAssetField
        id="course-image"
        label={t.courses.imageUrl}
        value={imageUrl}
        onChange={setImageUrl}
        kind="course-cover"
        testId="course-image"
      />
      <Button type="submit" variant="contained" disabled={createCourse.isPending || name.trim().length === 0}>
        {createCourse.isPending ? t.courses.creating : t.courses.create}
      </Button>
      {createCourse.isError ? (
        <MutationError
          error={createCourse.error}
          id={errorId}
          fields={[
            { name: 'name', id: 'course-name', label: t.common.name },
            { name: 'description', id: 'course-description', label: t.common.description },
            { name: 'imageUrl', id: 'course-image', label: t.courses.imageUrl },
          ]}
        />
      ) : null}
    </SectionCard>
  );
};

type VisibilityFilter = 'all' | 'public' | 'not-public';

export const CoursesListPanel = () => {
  const t = useTranslations();
  const [archived, setArchived] = useState(false);
  const courses = useQuery(actions.coursesByStatus(archived));
  const queryClient = useQueryClient();
  const restoreCourse = useMutation({
    ...actions.restoreCourse,
    onSuccess: async ({ course }) => {
      await Promise.all([
        queryClient.invalidateQueries(actions.coursesInvalidates()),
        queryClient.invalidateQueries(actions.publicOfferInvalidates()),
        queryClient.invalidateQueries(actions.studentCourseInvalidates()),
        queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
        queryClient.invalidateQueries(actions.publicCourseStructure(course.id)),
      ]);
    },
  });
  const modules = useQuery(actions.modules);
  const [search, setSearch] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilter>('all');
  const query = useDebouncedValue(search);

  const courseModules = (course: Course) => (modules.data?.modules ?? []).filter((module) => module.courseIds.includes(course.id));
  const lessonCount = (course: Course) => new Set(courseModules(course).flatMap((module) => module.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)))).size;
  const matchesVisibility = (course: Course, value: VisibilityFilter) => value === 'all' || (value === 'public') === course.publiclyVisible;

  const loadedCourses = courses.data?.courses ?? [];
  const visibleCourses = [...loadedCourses]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((course) => matchesQuery(query, course.name))
    .filter((course) => matchesVisibility(course, visibilityFilter));
  const paged = usePagedList(visibleCourses, `${query}|${visibilityFilter}|${archived}`);
  const visibilityCount = (value: VisibilityFilter) => loadedCourses.filter((course) => matchesVisibility(course, value)).length;

  return (
    <PanelPage
      width="studio"
      title={t.sections.courses}
      description={t.courses.pageDescription}
      action={(
        <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap' }}>
          <Button component={Link} to="/panel/lessons/new" variant="outlined">{t.lessons.createLesson}</Button>
          <Button component={Link} to="/panel/courses/new" variant="contained">{t.courses.newCourse}</Button>
        </Stack>
      )}
    >
      {modules.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(modules.error, t), retry: { label: t.common.retry, onRetry: () => void modules.refetch() } }} /> : null}
      {restoreCourse.isError ? <MutationError error={restoreCourse.error} /> : null}
      <PanelListSection
        toolbar={{
          search: (
            <SearchField
              value={search}
              onChange={setSearch}
              label={t.courses.searchPlaceholder}
              placeholder={t.courses.searchPlaceholder}
              testId="courses-search"
            />
          ),
          filters: (
            <>
              <FilterChips
                label={t.courses.visibilityFilterAria}
                value={visibilityFilter}
                onChange={setVisibilityFilter}
                options={[
                  { value: 'all', label: t.courses.filterAll, count: visibilityCount('all') },
                  { value: 'public', label: t.courses.filterPublic, count: visibilityCount('public') },
                  { value: 'not-public', label: t.courses.filterNotPublic, count: visibilityCount('not-public') },
                ]}
              />
              <FilterChip pressed={archived} label={t.courses.archived} onClick={() => setArchived(!archived)} />
            </>
          ),
        }}
        status={courses.isPending
          ? { kind: 'loading', label: t.courses.loading }
          : courses.isError
            ? { kind: 'error', message: localizePanelError(courses.error, t), retry: { label: t.common.retry, onRetry: () => void courses.refetch() } }
            : undefined}
        pagination={visibleCourses.length > 0 ? <ListPagination paged={paged} testId="courses-pagination" /> : undefined}
        isEmpty={courses.isSuccess && loadedCourses.length === 0}
        empty={<StatusView surface={false} state={{ kind: 'empty', title: archived ? t.courses.emptyArchived : t.courses.empty }} />}
        noMatches={visibleCourses.length > 0 ? undefined : <Typography variant="body1">{t.courses.noMatches}</Typography>}
      >
        <StudioCourseGrid>
          {paged.pageItems.map((course) => (
            <StudioCourseCard component="article" key={course.id} data-testid="course-row">
              <StudioCourseCover>
                {course.imageUrl === null
                  ? <span aria-hidden>{course.name.trim().charAt(0).toLocaleUpperCase()}</span>
                  : <img src={course.imageUrl} alt="" loading="lazy" />}
                <StatusPill className="CourseCard-status" tone={!archived && course.publiclyVisible ? 'positive' : 'neutral'}>
                  {archived ? t.courses.archived : course.publiclyVisible ? t.courses.statusPublic : t.courses.statusNotPublic}
                </StatusPill>
              </StudioCourseCover>
              <StudioCourseBody>
                <StudioCourseTitle component="h2">
                  {archived ? course.name : <PanelTextLink to="/panel/courses/$courseId" params={{ courseId: course.id }}>{course.name}</PanelTextLink>}
                </StudioCourseTitle>
                <StudioCourseFooter>
                  <ListRowSecondary component="p">
                    {courseModules(course).length} {t.courses.moduleNoun({ count: courseModules(course).length })} · {modules.isSuccess ? t.courseOverview.lessonCount({ count: lessonCount(course) }) : '—'}
                  </ListRowSecondary>
                  {archived ? (
                    <Button size="small" disabled={restoreCourse.isPending} onClick={() => restoreCourse.mutate({ courseId: course.id })}>
                      {t.courses.restore}
                    </Button>
                  ) : (
                    <Button size="small" component={Link} to={`/panel/courses/${encodeURIComponent(course.id)}`}>
                      {t.courses.manage}
                    </Button>
                  )}
                </StudioCourseFooter>
              </StudioCourseBody>
            </StudioCourseCard>
          ))}
          {archived ? null : (
            <StudioNewCourseLink component={Link} to="/panel/courses/new">
              <span className="NewCourseCard-icon" aria-hidden>+</span>
              <span className="NewCourseCard-title">{t.courses.newCourse}</span>
              <span>{t.courses.newCourseHint}</span>
            </StudioNewCourseLink>
          )}
        </StudioCourseGrid>
      </PanelListSection>
    </PanelPage>
  );
};

export const CourseCreatePage = () => {
  const t = useTranslations();
  const navigate = useNavigate();

  return (
    <PanelPage title={t.courses.newCourse} backTo={<PanelBackLink to="/panel/courses">{t.courses.allCourses}</PanelBackLink>}>
      <CreateCourseForm
        onCreated={(courseId) => void navigate({ to: '/panel/courses/$courseId', params: { courseId } })}
      />
    </PanelPage>
  );
};
