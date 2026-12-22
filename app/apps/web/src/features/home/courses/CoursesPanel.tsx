import { useState, type FormEvent } from 'react';
import {
  Button,
  Chip,
  FormControl,
  FormLabel,
  OutlinedInput,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import type { Course } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { FilterChip, FilterChips } from '../../../components/ui/FilterChips.js';
import { ListCover, ListRow } from '../../../components/ui/ListRow.js';
import { ListPagination, usePagedList } from '../../../components/ui/ListPagination.js';
import { matchesQuery, SearchField, useDebouncedValue } from '../../../components/ui/SearchField.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDate } from '../../../lib/format.js';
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

export const CoursesListPanel = () => {
  const t = useTranslations();
  const { language } = useLanguage();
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
  const [structureFilter, setStructureFilter] = useState<'all' | 'with-modules' | 'without-modules'>('all');
  const query = useDebouncedValue(search);

  const moduleCount = (course: Course): number =>
    modules.data ? modules.data.modules.filter((module) => module.courseIds.includes(course.id)).length : 0;

  const lessonCount = (course: Course) => new Set((modules.data?.modules ?? []).filter((module) => module.courseIds.includes(course.id)).flatMap((module) => module.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)))).size;

  const visibleCourses = (courses.data?.courses ?? [])
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((course) => matchesQuery(query, course.name))
    .filter((course) => {
      if (structureFilter === 'all') return true;
      return structureFilter === 'with-modules' ? moduleCount(course) > 0 : moduleCount(course) === 0;
    });
  const paged = usePagedList(visibleCourses, `${query}|${structureFilter}|${archived}`);
  const loadedCourses = courses.data?.courses ?? [];
  const structureCount = (value: 'all' | 'with-modules' | 'without-modules') => {
    if (value === 'all') return loadedCourses.length;
    if (!modules.isSuccess) return undefined;
    return loadedCourses.filter((course) => (value === 'with-modules' ? moduleCount(course) > 0 : moduleCount(course) === 0)).length;
  };
  const addCourse = <Button component={Link} to="/panel/courses/new" variant="contained">+ {t.common.add}</Button>;

  return (
    <PanelPage width="studio" title={t.sections.courses}>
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
                label={t.courses.structureFilterAria}
                value={structureFilter}
                onChange={setStructureFilter}
                options={[
                  { value: 'all', label: t.courses.filterAll, count: structureCount('all') },
                  { value: 'with-modules', label: t.courses.filterWithModules, count: structureCount('with-modules') },
                  { value: 'without-modules', label: t.courses.filterWithoutModules, count: structureCount('without-modules') },
                ]}
              />
              <FilterChip pressed={archived} label={t.courses.archived} onClick={() => setArchived(!archived)} />
            </>
          ),
          actions: addCourse,
        }}
        status={courses.isPending
          ? { kind: 'loading', label: t.courses.loading }
          : courses.isError
            ? { kind: 'error', message: localizePanelError(courses.error, t), retry: { label: t.common.retry, onRetry: () => void courses.refetch() } }
            : undefined}
        pagination={visibleCourses.length > 0 ? <ListPagination paged={paged} testId="courses-pagination" /> : undefined}
        isEmpty={courses.isSuccess && loadedCourses.length === 0}
        empty={<StatusView surface={false} state={{ kind: 'empty', title: archived ? t.courses.emptyArchived : t.courses.empty, action: archived ? undefined : <Button component={Link} to="/panel/courses/new">+ {t.common.add}</Button> }} />}
        noMatches={visibleCourses.length > 0 ? undefined : <Typography variant="body1">{t.courses.noMatches}</Typography>}
      >
        {paged.pageItems.map((course) => (
          <ListRow
            key={course.id}
            data-testid="course-row"
            cover={<ListCover src={course.imageUrl ?? null} name={course.name} />}
            title={archived ? course.name : <PanelTextLink to="/panel/courses/$courseId" params={{ courseId: course.id }}>{course.name}</PanelTextLink>}
            secondary={<>
              {moduleCount(course)} {t.courses.moduleNoun({ count: moduleCount(course) })} · {modules.isSuccess ? t.courseOverview.lessonCount({ count: lessonCount(course) }) : '—'} ·{' '}
              <time dateTime={course.createdAt}>{formatDate(course.createdAt, language)}</time>
            </>}
            status={<Chip size="small" label={archived ? t.courses.archived : course.publiclyVisible ? t.products.listed : t.products.unlisted} />}
            actions={archived ? (
              <Button size="small" disabled={restoreCourse.isPending} onClick={() => restoreCourse.mutate({ courseId: course.id })}>
                {t.courses.restore}
              </Button>
            ) : (
              <Button size="small" component={Link} to={`/panel/courses/${encodeURIComponent(course.id)}`}>
                {t.courses.manage}
              </Button>
            )}
          />
        ))}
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
