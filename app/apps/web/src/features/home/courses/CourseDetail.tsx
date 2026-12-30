import { useEffect, useState, type DragEvent, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  List,
  ListItemText,
  IconButton,
  Menu,
  MenuItem,
  OutlinedInput,
  Paper,
  Select,
  Stack,
  Switch,
  Tooltip,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { ActionIcon } from '../studio-action-icons.js';
import { EditorSaveBar } from './EditorSaveBar.js';
import { KeyboardReorderHandle } from './KeyboardReorderHandle.js';
import { LessonForm, type AttachOutcome } from './LessonsSection.js';
import { useSharedEdit } from './use-shared-edit.js';
import { useEditorNavigation } from '../use-unsaved-changes.js';

import type { Chapter, Course, CourseLesson, CourseModule } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useTranslations, type Messages } from '../../../i18n/index.js';
import { PanelBackLink, PanelTextLink } from '../PanelBackLink.js';
import { ImageAssetField } from '../ImageAssetField.js';
import {
  DetailMeta,
  DetailThumb,
  DetailTitle,
  Eyebrow,
  OutlineIcon,
  RailCard,
  ReorderCard,
  ProgrammeModuleCard,
  ProgrammeChapterTitle,
  StatusPill,
  ReorderRow,
  TreeChapterTitle,
  TreeModuleTitle,
} from '../../../theme.js';
import { HistoryPanel } from './HistoryPanel.js';
import { MutationError, newId } from './feedback.js';

type ModulesData = Awaited<ReturnType<typeof actions.modules.queryFn>>;
type CoursesData = Awaited<ReturnType<typeof actions.courses.queryFn>>;

const contentSourceLabel = (
  lessons: CourseLesson[],
  content: { name: string; lessonId: string },
  t: Messages,
): string | undefined => {
  const source = lessons.find((lesson) => lesson.id === content.lessonId)?.name
    ?? t.courses.unknownLesson;
  return source === content.name ? undefined : t.courses.sourceLesson({ name: source });
};

const ChapterEditor = ({
  courseId, moduleId, chapters, chapterIndex, onReorderChapter, onMoveToChapter,
  chapter,
  lessons,
  onRename,
  onRemove,
  onAddContent,
  onRemoveContent,
  onMoveContent,
  onReorderContent,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  pending,
}: {
  courseId: string;
  moduleId: string;
  chapters: Chapter[];
  chapterIndex: number;
  onReorderChapter: (index: number) => void;
  onMoveToChapter: (contentId: string, chapterId: string) => void;
  chapter: Chapter;
  lessons: CourseLesson[];
  onRename: (name: string) => void;
  onRemove: () => void;
  onAddContent: (lessonId: string, name: string) => Promise<boolean>;
  onRemoveContent: (contentId: string, name: string) => void;
  onMoveContent: (contentId: string, direction: -1 | 1) => void;
  onReorderContent: (contentId: string, targetContentId: string) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  pending: boolean;
}) => {
  const t = useTranslations();
  const [name, setName] = useState(chapter.name);
  const [contentName, setContentName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [lessonId, setLessonId] = useState('');
  const [draggedContentId, setDraggedContentId] = useState<string | null>(null);
  const [contentDropTargetId, setContentDropTargetId] = useState<string | null>(null);

  const startContentDrag = (event: DragEvent<HTMLButtonElement>, contentId: string) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', contentId);
    setDraggedContentId(contentId);
  };

  const dropContent = (event: DragEvent<HTMLElement>, targetContentId: string) => {
    event.preventDefault();
    if (draggedContentId && draggedContentId !== targetContentId) {
      onReorderContent(draggedContentId, targetContentId);
    }
    setDraggedContentId(null);
    setContentDropTargetId(null);
  };

  const selectLesson = (nextLessonId: string) => {
    setLessonId(nextLessonId);
    if (!nameTouched) {
      const picked = lessons.find((lesson) => lesson.id === nextLessonId);
      setContentName(picked ? picked.name : '');
    }
  };

  const duplicate = lessonId !== '' && chapter.contents.some((content) => content.lessonId === lessonId);

  const submitContent = (event: FormEvent) => {
    event.preventDefault();
    if (!lessonId) return;
    const fallback = lessons.find((lesson) => lesson.id === lessonId)?.name ?? '';
    const finalName = contentName.trim().length > 0 ? contentName.trim() : fallback;
    if (finalName.length === 0) return;
    void onAddContent(lessonId, finalName).then((saved) => {
      if (!saved) return;
      setContentName((current) => current === contentName ? '' : current);
      setLessonId((current) => current === lessonId ? '' : current);
      setNameTouched(false);
    });
  };

  return (
    <Paper variant="outlined" sx={{ p: '0.9rem', display: 'grid', gap: '0.75rem' }}>
      <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <KeyboardReorderHandle name={chapter.name} index={chapterIndex} count={chapters.length} pending={pending} onCommit={onReorderChapter} testId={`chapter-drag-handle-${chapter.id}`} />
        <TreeChapterTitle component="span">{t.courses.chapterLabel}</TreeChapterTitle>
        <OutlinedInput
          size="small"
          value={name}
          onChange={(event) => setName(event.target.value)}
          inputProps={{ 'aria-label': t.courses.chapterNameAria({ name: chapter.name }) }}
        />
        <Button
          size="small"
          variant="text"
          disabled={pending || name.trim().length === 0 || name.trim() === chapter.name}
          onClick={() => onRename(name.trim())}
        >
          {t.courses.rename}
        </Button>
        <Box sx={{ flex: 1 }} />
        <Tooltip title={t.courses.moveChapterUp({ name: chapter.name })}>
          <span>
            <Button
              size="small"
              variant="text"
              disabled={pending || !canMoveUp}
              aria-label={t.courses.moveChapterUp({ name: chapter.name })}
              onClick={onMoveUp}
            >
              ↑
            </Button>
          </span>
        </Tooltip>
        <Tooltip title={t.courses.moveChapterDown({ name: chapter.name })}>
          <span>
            <Button
              size="small"
              variant="text"
              disabled={pending || !canMoveDown}
              aria-label={t.courses.moveChapterDown({ name: chapter.name })}
              onClick={onMoveDown}
            >
              ↓
            </Button>
          </span>
        </Tooltip>
        <Button size="small" variant="text" color="error" disabled={pending} onClick={onRemove}>
          {t.courses.removeChapter}
        </Button>
      </Stack>

      {chapter.contents.length === 0 ? (
        <Typography variant="caption">{t.courses.noLessonsInChapter}</Typography>
      ) : (
        <List disablePadding dense>
          {chapter.contents.map((content, index) => (
            <ReorderRow
              key={content.id}
              data-testid={`lesson-content-${content.id}`}
              disableGutters
              dropTarget={contentDropTargetId === content.id}
              onDragOver={(event) => {
                if (!draggedContentId || draggedContentId === content.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setContentDropTargetId(content.id);
              }}
              onDragLeave={(event) => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                setContentDropTargetId(null);
              }}
              onDrop={(event) => dropContent(event, content.id)}
              sx={{
                alignItems: { xs: 'stretch', sm: 'center' },
                flexDirection: { xs: 'column', sm: 'row' },
                gap: '0.5rem',
              }}
            >
              <ListItemText
                primary={<PanelTextLink to="/panel/courses/$courseId" params={{ courseId }} search={{ lesson: content.lessonId }}>{content.name}</PanelTextLink>}
                secondary={contentSourceLabel(lessons, content, t)}
                sx={{ minWidth: 0 }}
              />
              <Stack
                direction="row"
                useFlexGap
                spacing="0.25rem"
                sx={{ alignSelf: { xs: 'flex-end', sm: 'auto' }, flexWrap: 'wrap', justifyContent: 'flex-end' }}
              >
                <KeyboardReorderHandle name={content.name} index={index} count={chapter.contents.length} pending={pending} testId={`lesson-drag-handle-${content.id}`} onCommit={(target) => { const destination = chapter.contents[target]; if (destination) onReorderContent(content.id, destination.id); }} onDragStart={(event) => startContentDrag(event, content.id)} onDragEnd={() => { setDraggedContentId(null); setContentDropTargetId(null); }} />
                <Select size="small" displayEmpty value="" disabled={pending} inputProps={{ 'aria-label': `${t.studioEditor.moveChapter}: ${content.name}` }} onChange={(event) => onMoveToChapter(content.id, event.target.value)}><MenuItem value="" disabled>{t.studioEditor.moveChapter}</MenuItem>{chapters.filter((entry) => entry.id !== chapter.id).map((entry) => <MenuItem key={entry.id} value={entry.id}>{entry.name}</MenuItem>)}</Select>
                <Tooltip title={t.courses.moveContentUp({ name: content.name })}>
                  <span>
                    <Button
                      size="small"
                      variant="text"
                      disabled={pending || index === 0}
                      aria-label={t.courses.moveContentUp({ name: content.name })}
                      onClick={() => onMoveContent(content.id, -1)}
                    >
                      ↑
                    </Button>
                  </span>
                </Tooltip>
                <Tooltip title={t.courses.moveContentDown({ name: content.name })}>
                  <span>
                    <Button
                      size="small"
                      variant="text"
                      disabled={pending || index === chapter.contents.length - 1}
                      aria-label={t.courses.moveContentDown({ name: content.name })}
                      onClick={() => onMoveContent(content.id, 1)}
                    >
                      ↓
                    </Button>
                  </span>
                </Tooltip>
                <Button
                  size="small"
                  variant="text"
                  color="error"
                  disabled={pending}
                  onClick={() => onRemoveContent(content.id, content.name)}
                >
                  {t.common.remove}
                </Button>
              </Stack>
            </ReorderRow>
          ))}
        </List>
      )}

      <Box component="form" onSubmit={submitContent} sx={{ display: 'grid', gap: '0.5rem' }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.5rem">
          <FormControl sx={{ minWidth: '12rem', flex: 1 }} size="small">
            <FormLabel htmlFor={`content-lesson-${chapter.id}`}>{t.courses.lessonLabel}</FormLabel>
            <Select
              id={`content-lesson-${chapter.id}`}
              displayEmpty
              value={lessonId}
              onChange={(event) => selectLesson(event.target.value)}
              inputProps={{ 'aria-label': t.courses.lessonLabel }}
            >
              <MenuItem value="">
                <em>{t.courses.selectLesson}</em>
              </MenuItem>
              {lessons.map((lesson) => (
                <MenuItem key={lesson.id} value={lesson.id}>
                  {lesson.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl sx={{ flex: 1 }} size="small">
            <FormLabel htmlFor={`content-name-${chapter.id}`}>{t.courses.displayName}</FormLabel>
            <OutlinedInput
              id={`content-name-${chapter.id}`}
              size="small"
              value={contentName}
              onChange={(event) => {
                setNameTouched(true);
                setContentName(event.target.value);
              }}
            />
          </FormControl>
        </Stack>
        {duplicate ? (
          <Typography variant="caption" role="alert" color="warning.main">
            {t.courses.duplicateLessonWarning}
          </Typography>
        ) : null}
        <Box>
          <Button type="submit" size="small" variant="outlined" disabled={pending || !lessonId}>
            {t.courses.addLesson}
          </Button>
        </Box>
      </Box>
      <PanelTextLink to="/panel/courses/$courseId" params={{ courseId }} search={{ newLesson: moduleId, chapter: chapter.id }}>{t.studioEditor.createLesson}</PanelTextLink>
      <Typography variant="caption">{t.studioEditor.detachNote}</Typography>
    </Paper>
  );
};

const moveTo = <T,>(items: T[], sourceIndex: number, targetIndex: number): T[] => {
  if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= items.length || sourceIndex === targetIndex) return items;
  const next = [...items];
  const [moved] = next.splice(sourceIndex, 1);
  if (!moved) return items;
  next.splice(targetIndex, 0, moved);
  return next;
};

const move = <T,>(items: T[], index: number, direction: -1 | 1): T[] =>
  moveTo(items, index, index + direction);

const ModuleCard = ({
  courseId, moduleIndex, moduleCount, onReorderTo,
  module,
  lessons,
  onMoveUp,
  onMoveDown,
  onDetach,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  isDropTarget,
  canMoveUp,
  canMoveDown,
  reorderPending,
}: {
  courseId: string;
  moduleIndex: number;
  moduleCount: number;
  onReorderTo: (index: number) => void;
  module: CourseModule;
  lessons: CourseLesson[];
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDetach: () => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  isDropTarget: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  reorderPending: boolean;
}) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(module.title);
  const [prefix, setPrefix] = useState(module.prefix ?? '');
  const [chapterName, setChapterName] = useState('');
  const [chapterToRemove, setChapterToRemove] = useState<Chapter | null>(null);
  const [contentToRemove, setContentToRemove] = useState<{ chapterId: string; contentId: string; name: string } | null>(null);

  const updateModule = useMutation({
    ...actions.updateModule,
    onMutate: async ({ id, chapters }) => {
      if (!chapters) return { previous: undefined };
      await queryClient.cancelQueries(actions.modulesInvalidates());
      const previous = queryClient.getQueryData<ModulesData>(actions.modules.queryKey);
      queryClient.setQueryData<ModulesData>(actions.modules.queryKey, (current) =>
        current
          ? {
              ...current,
              modules: current.modules.map((entry) => (entry.id === id ? { ...entry, chapters } : entry)),
            }
          : current,
      );
      return { previous: previous?.modules.find((entry) => entry.id === id) };
    },
    onError: (_error, input, context) => {
      if (!context?.previous) return;
      const previous = context.previous;
      queryClient.setQueryData<ModulesData>(actions.modules.queryKey, (current) =>
        current
          ? {
              ...current,
              modules: current.modules.map((entry) => (entry.id === input.id ? previous : entry)),
            }
          : current,
      );
    },
    onSettled: async () => {
      await queryClient.invalidateQueries(actions.modulesInvalidates());
    },
  });

  const pending = updateModule.isPending || reorderPending;
  const shared = useSharedEdit('module', module.id, module.courseIds);
  const saveChapters = async (chapters: Chapter[]): Promise<boolean> => {
    if (pending || !await shared.confirm()) return false;
    try { await updateModule.mutateAsync({ id: module.id, chapters }); return true; }
    catch { return false; }
  };

  const addChapter = (event: FormEvent) => {
    event.preventDefault();
    if (chapterName.trim().length === 0) return;
    void saveChapters([...module.chapters, { id: newId(), name: chapterName.trim(), contents: [] }]).then((saved) => {
      if (saved) setChapterName((current) => current === chapterName ? '' : current);
    });
  };

  const renameChapter = (chapterId: string, name: string) =>
    saveChapters(module.chapters.map((chapter) => (chapter.id === chapterId ? { ...chapter, name } : chapter)));

  const removeChapter = (chapterId: string) =>
    saveChapters(module.chapters.filter((chapter) => chapter.id !== chapterId));

  const moveChapter = (index: number, direction: -1 | 1) => saveChapters(move(module.chapters, index, direction));

  const addContent = (chapterId: string, lessonId: string, name: string) =>
    saveChapters(
      module.chapters.map((chapter) =>
        chapter.id === chapterId
          ? { ...chapter, contents: [...chapter.contents, { id: newId(), name, lessonId }] }
          : chapter,
      ),
    );

  const removeContent = (chapterId: string, contentId: string) =>
    saveChapters(
      module.chapters.map((chapter) =>
        chapter.id === chapterId
          ? { ...chapter, contents: chapter.contents.filter((content) => content.id !== contentId) }
          : chapter,
      ),
    );

  const moveContent = (chapterId: string, contentId: string, direction: -1 | 1) =>
    saveChapters(
      module.chapters.map((chapter) => {
        if (chapter.id !== chapterId) return chapter;
        const index = chapter.contents.findIndex((content) => content.id === contentId);
        if (index < 0) return chapter;
        return { ...chapter, contents: move(chapter.contents, index, direction) };
      }),
    );

  const reorderContent = (chapterId: string, contentId: string, targetContentId: string) =>
    saveChapters(
      module.chapters.map((chapter) => {
        if (chapter.id !== chapterId) return chapter;
        const sourceIndex = chapter.contents.findIndex((content) => content.id === contentId);
        const targetIndex = chapter.contents.findIndex((content) => content.id === targetContentId);
        return { ...chapter, contents: moveTo(chapter.contents, sourceIndex, targetIndex) };
      }),
    );

  const [savedNames, setSavedNames] = useState({ title: module.title, prefix: module.prefix ?? '' });
  const namesDirty = title !== savedNames.title || prefix !== savedNames.prefix;
  const renameModule = async (): Promise<boolean> => {
    if (pending || title.trim().length === 0 || !await shared.confirm()) return false;
    try {
      await updateModule.mutateAsync({ id: module.id, title: title.trim(), prefix: prefix.trim() || null });
      setTitle((current) => current === title ? title.trim() : current);
      setPrefix((current) => current === prefix ? prefix.trim() : current);
      setSavedNames({ title: title.trim(), prefix: prefix.trim() });
      return true;
    } catch { return false; }
  };
  const discardNames = () => { setTitle(savedNames.title); setPrefix(savedNames.prefix); };
  const navigation = useEditorNavigation({ dirty: namesDirty, pending, save: renameModule, discard: discardNames });

  return (
    <ReorderCard
      elevation={1}
      sx={{ p: '1.1rem', display: 'grid', gap: '1rem' }}
      data-testid="module-card"
      dropTarget={isDropTarget}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <TreeModuleTitle component="h3">{module.name}</TreeModuleTitle>
        <Box sx={{ flex: 1 }} />
        <KeyboardReorderHandle name={module.name} index={moduleIndex} count={moduleCount} pending={pending} onCommit={onReorderTo} testId={`module-drag-handle-${module.id}`} onDragStart={onDragStart} onDragEnd={onDragEnd} />
        <Tooltip title={t.courses.moveModuleUp({ name: module.name })}>
          <span>
            <Button
              size="small"
              variant="text"
              disabled={pending || !canMoveUp}
              aria-label={t.courses.moveModuleUp({ name: module.name })}
              onClick={onMoveUp}
            >
              ↑
            </Button>
          </span>
        </Tooltip>
        <Tooltip title={t.courses.moveModuleDown({ name: module.name })}>
          <span>
            <Button
              size="small"
              variant="text"
              disabled={pending || !canMoveDown}
              aria-label={t.courses.moveModuleDown({ name: module.name })}
              onClick={onMoveDown}
            >
              ↓
            </Button>
          </span>
        </Tooltip>
        <Button size="small" variant="text" color="error" disabled={pending} onClick={onDetach}>
          {t.courses.detachModule}
        </Button>
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-end' }}>
        <FormControl sx={{ flex: 1 }} size="small">
          <FormLabel htmlFor={`module-title-${module.id}`}>{t.products.titleLabel}</FormLabel>
          <OutlinedInput
            id={`module-title-${module.id}`}
            size="small"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </FormControl>
        <FormControl sx={{ flex: 1 }} size="small">
          <FormLabel htmlFor={`module-prefix-${module.id}`}>{t.courses.prefixLabel}</FormLabel>
          <OutlinedInput
            id={`module-prefix-${module.id}`}
            size="small"
            value={prefix}
            onChange={(event) => setPrefix(event.target.value)}
          />
          <FormHelperText>{t.courses.prefixHint}</FormHelperText>
        </FormControl>
      </Stack>

      <Divider />

      <Stack useFlexGap spacing="0.75rem">
        <Eyebrow variant="overline" component="h4">
          {t.courses.chaptersHeading}
        </Eyebrow>
        {module.chapters.length === 0 ? (
          <Typography variant="caption">{t.courses.noChapters}</Typography>
        ) : (
          module.chapters.map((chapter, index) => (
            <ChapterEditor
              key={chapter.id}
              chapter={chapter}
              courseId={courseId} moduleId={module.id} chapters={module.chapters} chapterIndex={index}
              onReorderChapter={(target) => { void saveChapters(moveTo(module.chapters, index, target)); }}
              onMoveToChapter={(contentId, targetId) => { const content = chapter.contents.find((entry) => entry.id === contentId); if (content) void saveChapters(module.chapters.map((entry) => entry.id === chapter.id ? { ...entry, contents: entry.contents.filter((item) => item.id !== contentId) } : entry.id === targetId ? { ...entry, contents: [...entry.contents, content] } : entry)); }}
              lessons={lessons}
              pending={pending}
              canMoveUp={index > 0}
              canMoveDown={index < module.chapters.length - 1}
              onMoveUp={() => { void moveChapter(index, -1); }}
              onMoveDown={() => { void moveChapter(index, 1); }}
              onRename={(name) => { void renameChapter(chapter.id, name); }}
              onRemove={() => setChapterToRemove(chapter)}
              onAddContent={(lessonId, name) => addContent(chapter.id, lessonId, name)}
              onRemoveContent={(contentId, name) => setContentToRemove({ chapterId: chapter.id, contentId, name })}
              onMoveContent={(contentId, direction) => { void moveContent(chapter.id, contentId, direction); }}
              onReorderContent={(contentId, targetContentId) => {
                void reorderContent(chapter.id, contentId, targetContentId);
              }}
            />
          ))
        )}
        <Box component="form" onSubmit={addChapter}>
          <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'flex-end' }}>
            <FormControl sx={{ flex: 1 }} size="small">
              <FormLabel htmlFor={`new-chapter-${module.id}`}>{t.courses.newChapterName}</FormLabel>
              <OutlinedInput
                id={`new-chapter-${module.id}`}
                size="small"
                value={chapterName}
                onChange={(event) => setChapterName(event.target.value)}
              />
            </FormControl>
            <Button type="submit" variant="outlined" disabled={pending || chapterName.trim().length === 0}>
              {t.courses.addChapter}
            </Button>
          </Stack>
        </Box>
      </Stack>

      <EditorSaveBar dirty={namesDirty} pending={pending} disabled={title.trim().length === 0} onSave={() => void renameModule()} onDiscard={discardNames} />
      {navigation.dialog}
      {shared.dialog}
      {updateModule.isError ? <MutationError error={updateModule.error} /> : null}

      {chapterToRemove ? (
        <ConfirmDialog
          open
          title={t.courses.removeChapterConfirmTitle}
          body={
            <>
              <Typography variant="body1">
                {t.courses.removeChapterConfirmIntro({ name: chapterToRemove.name })}
              </Typography>
              {chapterToRemove.contents.length > 0 ? (
                <Typography variant="body2">
                  {t.courses.removeChapterLessonCount({ count: chapterToRemove.contents.length })}
                </Typography>
              ) : null}
              {module.courseIds.length > 1 ? (
                <Typography variant="body2" color="warning.main">
                  {t.courses.removeChapterSharedWarning({ count: module.courseIds.length - 1 })}
                </Typography>
              ) : null}
            </>
          }
          confirmLabel={t.courses.removeChapterConfirm}
          cancelLabel={t.common.cancel}
          pending={pending}
          onClose={() => setChapterToRemove(null)}
          onConfirm={() => {
            void removeChapter(chapterToRemove.id);
            setChapterToRemove(null);
          }}
          confirmTestId="chapter-delete-confirm"
        />
      ) : null}
      {contentToRemove ? (
        <ConfirmDialog
          open
          title={t.courses.removeContentConfirmTitle}
          body={<Typography variant="body1">{t.courses.removeContentConfirmBody({ name: contentToRemove.name })}</Typography>}
          confirmLabel={t.courses.removeContentConfirm}
          cancelLabel={t.common.cancel}
          pending={pending}
          onClose={() => setContentToRemove(null)}
          onConfirm={() => {
            void removeContent(contentToRemove.chapterId, contentToRemove.contentId);
            setContentToRemove(null);
          }}
          confirmTestId="chapter-content-remove-confirm"
        />
      ) : null}
    </ReorderCard>
  );
};

const AttachModuleForm = ({ courseId, modules }: { courseId: string; modules: CourseModule[] }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState('');

  const attachModule = useMutation({
    ...actions.attachModule,
    onSuccess: async () => {
      setModuleId('');
      await queryClient.invalidateQueries(actions.modulesInvalidates());
    },
  });

  if (modules.length === 0) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!moduleId) return;
    attachModule.mutate({ courseId, moduleId });
  };

  return (
    <SectionCard title={t.courses.attachExisting} onSubmit={submit}>
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-end' }}>
        <FormControl sx={{ flex: 1 }}>
          <FormLabel htmlFor="attach-module">{t.courses.moduleLabel}</FormLabel>
          <Select
            id="attach-module"
            displayEmpty
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value)}
            inputProps={{ 'aria-label': t.courses.moduleLabel }}
          >
            <MenuItem value="">
              <em>{t.courses.selectModule}</em>
            </MenuItem>
            {modules.map((module) => (
              <MenuItem key={module.id} value={module.id}>
                {module.name}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <Button type="submit" variant="outlined" disabled={attachModule.isPending || !moduleId}>
          {attachModule.isPending ? t.courses.attaching : t.courses.attachModule}
        </Button>
      </Stack>
      {attachModule.isError ? <MutationError error={attachModule.error} /> : null}
    </SectionCard>
  );
};

const orderAttachedModules = (course: Course, attached: CourseModule[]): CourseModule[] => {
  const rank = new Map(course.moduleOrder.map((moduleId, index) => [moduleId, index]));
  return [...attached].sort((a, b) => {
    const rankA = rank.get(a.id) ?? Number.POSITIVE_INFINITY;
    const rankB = rank.get(b.id) ?? Number.POSITIVE_INFINITY;
    if (rankA !== rankB) return rankA - rankB;
    if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return a.id.localeCompare(b.id);
  });
};

interface CourseDetailsDraft {
  name: string;
  description: string;
  imageUrl: string;
  salesUrl: string;
  publiclyVisible: boolean;
}

const courseDetailsDraft = (course: Course): CourseDetailsDraft => ({
  name: course.name,
  description: course.description,
  imageUrl: course.imageUrl ?? '',
  salesUrl: course.salesUrl ?? '',
  publiclyVisible: course.publiclyVisible,
});

const CourseDetailsSection = ({ course }: { course: Course }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [baseline, setBaseline] = useState(() => courseDetailsDraft(course));
  const [name, setName] = useState(baseline.name);
  const [description, setDescription] = useState(baseline.description);
  const [imageUrl, setImageUrl] = useState(baseline.imageUrl);
  const [salesUrl, setSalesUrl] = useState(baseline.salesUrl);
  const [publiclyVisible, setPubliclyVisible] = useState(baseline.publiclyVisible);
  const errorId = 'course-details-error';
  const save = useMutation({
    ...actions.updateCourse,
    onSuccess: async () => queryClient.invalidateQueries(actions.coursesInvalidates()),
  });

  const resetFeedback = () => {
    if (save.isSuccess || save.isError) save.reset();
  };

  const acknowledge = (draft: CourseDetailsDraft, sent: Partial<CourseDetailsDraft>) => {
    const unlessRetyped = <T,>(submitted: T, value: T | undefined) => (current: T): T =>
      value !== undefined && current === submitted ? value : current;
    setBaseline((current) => ({ ...current, ...sent }));
    setName(unlessRetyped(draft.name, sent.name));
    setDescription(unlessRetyped(draft.description, sent.description));
    setImageUrl(unlessRetyped(draft.imageUrl, sent.imageUrl));
    setSalesUrl(unlessRetyped(draft.salesUrl, sent.salesUrl));
    setPubliclyVisible(unlessRetyped(draft.publiclyVisible, sent.publiclyVisible));
  };

  const saveAll = async (): Promise<boolean> => {
    if (save.isPending || name.trim().length === 0) return false;
    const draft: CourseDetailsDraft = { name, description, imageUrl, salesUrl, publiclyVisible };
    const sent: Partial<CourseDetailsDraft> = {
      ...(draft.name === baseline.name ? {} : { name: draft.name.trim() }),
      ...(draft.description === baseline.description ? {} : { description: draft.description }),
      ...(draft.imageUrl === baseline.imageUrl ? {} : { imageUrl: draft.imageUrl.trim() }),
      ...(draft.publiclyVisible === baseline.publiclyVisible ? {} : { publiclyVisible: draft.publiclyVisible }),
      ...(draft.salesUrl === baseline.salesUrl ? {} : { salesUrl: draft.salesUrl.trim() }),
    };
    try {
      await save.mutateAsync({
        id: course.id,
        ...sent,
        ...(sent.imageUrl === undefined ? {} : { imageUrl: sent.imageUrl || null }),
        ...(sent.salesUrl === undefined ? {} : { salesUrl: sent.salesUrl || null }),
      });
      acknowledge(draft, sent); return true;
    } catch { return false; }
  };
  const dirty = JSON.stringify({ name, description, imageUrl, salesUrl, publiclyVisible }) !== JSON.stringify(baseline);
  const discard = () => { setName(baseline.name); setDescription(baseline.description); setImageUrl(baseline.imageUrl); setSalesUrl(baseline.salesUrl); setPubliclyVisible(baseline.publiclyVisible); };
  const navigation = useEditorNavigation({ dirty, pending: save.isPending, save: saveAll, discard });
  return <>
    <SectionCard
      title={t.courses.detailsHeading}
      onSubmit={(event) => { event.preventDefault(); void saveAll(); }}
      data-testid="course-details-section"
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="course-name">{t.courses.titleLabel}</FormLabel>
        <OutlinedInput
          id="course-name"
          value={name}
          required
          aria-describedby={save.isError ? errorId : undefined}
          onChange={(event) => {
            resetFeedback();
            setName(event.target.value);
          }}
        />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="course-description">{t.common.description}</FormLabel>
        <OutlinedInput
          id="course-description"
          value={description}
          multiline
          minRows={3}
          aria-describedby={save.isError ? errorId : undefined}
          onChange={(event) => {
            resetFeedback();
            setDescription(event.target.value);
          }}
        />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="course-sales-url">{t.courses.salesUrl}</FormLabel>
        <OutlinedInput
          id="course-sales-url"
          type="url"
          value={salesUrl}
          inputProps={{ pattern: 'https://.*' }}
          onChange={(event) => { resetFeedback(); setSalesUrl(event.target.value); }}
        />
        <FormHelperText>{t.courses.salesUrlHint}</FormHelperText>
      </FormControl>
      <ImageAssetField
        id="course-image"
        label={t.courses.imageUrl}
        value={imageUrl}
        onChange={(value) => {
          resetFeedback();
          setImageUrl(value);
        }}
        kind="course-cover"
        testId="course-image"
      />
      <FormControl>
        <FormControlLabel
          control={(
            <Switch
              checked={publiclyVisible}
              onChange={(event) => {
                resetFeedback();
                setPubliclyVisible(event.target.checked);
              }}
            />
          )}
          label={t.courses.publicVisibilityLabel}
        />
        <FormHelperText>{t.courses.publicVisibilityHelper}</FormHelperText>
      </FormControl>
      {save.isSuccess ? <Alert severity="success">{t.courses.detailsSaved}</Alert> : null}
      {save.isError ? (
        <MutationError
          error={save.error}
          id={errorId}
          fields={[
            { name: 'name', id: 'course-name', label: t.courses.titleLabel },
            { name: 'description', id: 'course-description', label: t.common.description },
            { name: 'imageUrl', id: 'course-image', label: t.courses.imageUrl },
            { name: 'salesUrl', id: 'course-sales-url', label: t.courses.salesUrl },
          ]}
        />
      ) : null}
    </SectionCard>
    <EditorSaveBar dirty={dirty} pending={save.isPending} disabled={name.trim().length === 0} onSave={() => void saveAll()} onDiscard={discard} />
    {navigation.dialog}
  </>;
};

export const CourseDetail = ({ course, onBack }: { course: Course; onBack: () => void }) => {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const modules = useQuery(actions.modules);
  const lessons = useQuery(actions.lessons);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const location = useLocation();
  const selection = new URLSearchParams(location.searchStr);
  const selectedModuleId = selection.get('module');
  const [defaultModuleId, setDefaultModuleId] = useState<string | undefined>();
  const selectedLessonId = selection.get('lesson');
  const newLessonModuleId = selection.get('newLesson');
  useEffect(() => {
    if (selectedModuleId !== null && modules.isSuccess && modules.fetchStatus === 'idle' && !modules.data.modules.some((module) => module.id === selectedModuleId && module.courseIds.includes(course.id))) void navigate({ to: '/panel/courses/$courseId', params: { courseId: course.id }, search: {}, replace: true });
  }, [course.id, modules.data, modules.isSuccess, modules.fetchStatus, navigate, selectedModuleId]);
  const targetModule = modules.data?.modules.find((module) => module.id === newLessonModuleId && module.courseIds.includes(course.id));
  const targetChapter = targetModule?.chapters.find((chapter) => chapter.id === selection.get('chapter'));
  const sharedTarget = useSharedEdit('module', targetModule?.id ?? '', targetModule?.courseIds ?? []);
  const attachLesson = useMutation({ ...actions.updateModule, onSuccess: async () => { await queryClient.invalidateQueries(actions.modulesInvalidates()); } });
  const [lostTarget, setLostTarget] = useState<{ moduleId: string; chapterId: string } | null>(null);
  const shownLostTarget = lostTarget !== null && lostTarget.moduleId === newLessonModuleId && lostTarget.chapterId === selection.get('chapter') && (targetModule === undefined || targetChapter === undefined) ? lostTarget : null;
  const archiveCourse = useMutation({
    ...actions.archiveCourse,
    onSuccess: async () => {
      setArchiveOpen(false);
      onBack();
      await Promise.all([
        queryClient.invalidateQueries(actions.coursesInvalidates()),
        queryClient.invalidateQueries(actions.publicOfferInvalidates()),
        queryClient.invalidateQueries(actions.studentCourseInvalidates()),
        queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
        queryClient.invalidateQueries(actions.publicCourseStructure(course.id)),
      ]);
    },
  });
  const [moduleToDetach, setModuleToDetach] = useState<CourseModule | null>(null);
  const [draggedModuleId, setDraggedModuleId] = useState<string | null>(null);
  const [moduleDropTargetId, setModuleDropTargetId] = useState<string | null>(null);

  const invalidateTree = async () => {
    await Promise.all([
      queryClient.invalidateQueries(actions.modulesInvalidates()),
      queryClient.invalidateQueries(actions.coursesInvalidates()),
    ]);
  };

  const reorderModules = useMutation({
    ...actions.updateCourse,
    onMutate: async ({ id, moduleOrder }) => {
      if (!moduleOrder) return { previous: undefined };
      await queryClient.cancelQueries(actions.coursesInvalidates());
      const previous = queryClient.getQueryData<CoursesData>(actions.courses.queryKey);
      queryClient.setQueryData<CoursesData>(actions.courses.queryKey, (current) =>
        current
          ? {
              ...current,
              courses: current.courses.map((entry) => (entry.id === id ? { ...entry, moduleOrder } : entry)),
            }
          : current,
      );
      return { previous: previous?.courses.find((entry) => entry.id === id) };
    },
    onError: (_error, input, context) => {
      if (!context?.previous) return;
      const previous = context.previous;
      queryClient.setQueryData<CoursesData>(actions.courses.queryKey, (current) =>
        current
          ? {
              ...current,
              courses: current.courses.map((entry) => (entry.id === input.id ? previous : entry)),
            }
          : current,
      );
    },
    onSettled: invalidateTree,
  });
  const detachModule = useMutation({ ...actions.detachModule, onSuccess: invalidateTree });

  if (modules.isPending || lessons.isPending) {
    return <PanelPage title={course.name} backTo={<PanelBackLink to="/panel/courses">{t.courses.allCourses}</PanelBackLink>} state={{ kind: 'loading', label: t.courses.loadingCourse }} />;
  }
  if (modules.isError) return <PanelPage title={course.name} backTo={<PanelBackLink to="/panel/courses">{t.courses.allCourses}</PanelBackLink>} state={{ kind: 'error', message: localizePanelError(modules.error, t), retry: { label: t.common.retry, onRetry: () => void modules.refetch() } }} />;
  if (lessons.isError) return <PanelPage title={course.name} backTo={<PanelBackLink to="/panel/courses">{t.courses.allCourses}</PanelBackLink>} state={{ kind: 'error', message: localizePanelError(lessons.error, t), retry: { label: t.common.retry, onRetry: () => void lessons.refetch() } }} />;

  const attached = orderAttachedModules(
    course,
    modules.data.modules.filter((module) => module.courseIds.includes(course.id)),
  );
  const defaultSelection = attached.some((module) => module.id === defaultModuleId) ? defaultModuleId : attached[0]?.id;
  if (defaultModuleId !== defaultSelection) setDefaultModuleId(defaultSelection);
  const activeModuleId = selectedModuleId ?? (selectedLessonId === null && newLessonModuleId === null ? defaultSelection : undefined);
  const unattached = modules.data.modules.filter((module) => !module.courseIds.includes(course.id));
  const reorderPending = reorderModules.isPending || detachModule.isPending;
  const lessonTotal = new Set(attached.flatMap((module) => module.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)))).size;
  const structureSummary = `${attached.length} ${t.courses.moduleNoun({ count: attached.length })} · ${t.courseOverview.lessonCount({ count: lessonTotal })}`;

  const moveModule = (index: number, direction: -1 | 1) => {
    const reordered = move(attached, index, direction);
    reorderModules.mutate({ id: course.id, moduleOrder: reordered.map((module) => module.id) });
  };

  const dropModule = (event: DragEvent<HTMLElement>, targetModuleId: string) => {
    event.preventDefault();
    if (draggedModuleId && draggedModuleId !== targetModuleId) {
      const sourceIndex = attached.findIndex((module) => module.id === draggedModuleId);
      const targetIndex = attached.findIndex((module) => module.id === targetModuleId);
      const reordered = moveTo(attached, sourceIndex, targetIndex);
      reorderModules.mutate({ id: course.id, moduleOrder: reordered.map((module) => module.id) });
    }
    setDraggedModuleId(null);
    setModuleDropTargetId(null);
  };

  return (
    <PanelPage
      width="studio"
      title={<DetailTitle><DetailThumb aria-hidden>{course.imageUrl === null ? course.name.charAt(0).toLocaleUpperCase() : <img src={course.imageUrl} alt="" />}</DetailThumb><span className="DetailTitle-text">{course.name}</span></DetailTitle>}
      documentTitle={course.name}
      description={<DetailMeta><StatusPill tone={course.publiclyVisible ? 'positive' : 'neutral'}>{course.publiclyVisible ? t.courses.statusPublic : t.courses.statusNotPublic}</StatusPill><span>{structureSummary}</span></DetailMeta>}
      backTo={<PanelBackLink
        to="/panel/courses"
        onClick={(event) => {
          event.preventDefault();
          onBack();
        }}
      >{t.courses.allCourses}</PanelBackLink>}
      action={
        <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ alignItems: 'center' }}>
          <Button
            variant="outlined"
            data-testid="add-module"
            onClick={() =>
              void navigate({ to: '/panel/courses/$courseId/modules/new', params: { courseId: course.id } })
            }
          >
            + {t.courses.addModule}
          </Button>
          <IconButton aria-label={t.studioEditor.more} onClick={(event) => setMenu(event.currentTarget)}><OutlineIcon aria-hidden viewBox="0 0 24 24"><path d="M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" /></OutlineIcon></IconButton>
        </Stack>
      }
    >
      <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)}><MenuItem onClick={() => { setMenu(null); setArchiveOpen(true); }}>{t.courses.archiveCourse}</MenuItem></Menu>
      <ConfirmDialog
        open={archiveOpen}
        title={t.courses.archiveCourse}
        body={<Stack spacing={1}><Typography>{t.courses.archiveBody}</Typography>{archiveCourse.isError ? <MutationError error={archiveCourse.error} /> : null}</Stack>}
        cancelLabel={t.common.cancel}
        confirmLabel={t.courses.archiveCourse}
        pending={archiveCourse.isPending}
        onClose={() => setArchiveOpen(false)}
        onConfirm={() => archiveCourse.mutate({ courseId: course.id })}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(280px, 360px) minmax(0, 1fr)' }, gap: 3, alignItems: 'start' }}>
      <RailCard component="nav" aria-label={t.studioEditor.programme} sx={{ position: { lg: 'sticky' }, top: 16, maxHeight: { lg: 'calc(100vh - 100px)' }, overflow: 'auto' }}>
        <div className="RailCard-header">
          <h2>{t.studioEditor.programme}</h2>
          <Typography component="span" variant="caption" color="text.secondary">{structureSummary}</Typography>
        </div>
        <Button component={Link} to={`/panel/courses/${encodeURIComponent(course.id)}`} sx={{ justifyContent: 'flex-start' }}>{t.studioEditor.courseData}</Button>
        {attached.map((module, index) => <ProgrammeModuleCard key={module.id} data-testid="programme-module" variant="outlined" dropTarget={moduleDropTargetId === module.id} onDragOver={(event) => {
          if (!draggedModuleId || draggedModuleId === module.id || reorderPending) return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setModuleDropTargetId(module.id);
        }} onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setModuleDropTargetId(null);
        }} onDrop={(event) => dropModule(event, module.id)}>
          <Stack direction="row" sx={{ alignItems: 'center', gap: '0.375rem' }}>
            <ActionIcon name="layers" />
            <PanelTextLink to="/panel/courses/$courseId" params={{ courseId: course.id }} search={{ module: module.id }}>{module.name}</PanelTextLink>
            <KeyboardReorderHandle name={module.name} index={index} count={attached.length} pending={reorderPending} testId={`tree-module-handle-${module.id}`} onCommit={(target) => reorderModules.mutate({ id: course.id, moduleOrder: moveTo(attached, index, target).map((entry) => entry.id) })} onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', module.id); setDraggedModuleId(module.id); }} onDragEnd={() => { setDraggedModuleId(null); setModuleDropTargetId(null); }} />
          </Stack>
          {module.courseIds.length > 1 ? <Typography variant="caption">{t.studioEditor.shared({ count: module.courseIds.length })}</Typography> : null}
          {module.chapters.map((chapter) => <Box key={chapter.id} sx={{ pl: 2, py: 0.5 }}><ProgrammeChapterTitle variant="subtitle2">{chapter.name}</ProgrammeChapterTitle>
            {chapter.contents.map((content) => <Box key={content.id} sx={{ py: 0.5 }}><PanelTextLink to="/panel/courses/$courseId" params={{ courseId: course.id }} search={{ lesson: content.lessonId }} sx={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem' }}><ActionIcon name="document" />{content.name}</PanelTextLink></Box>)}
            <PanelTextLink to="/panel/courses/$courseId" params={{ courseId: course.id }} search={{ newLesson: module.id, chapter: chapter.id }}>+ {t.studioEditor.createLesson}</PanelTextLink>
          </Box>)}
        </ProgrammeModuleCard>)}
        <AttachModuleForm courseId={course.id} modules={unattached} />
      </RailCard>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
      {selectedModuleId === null && selectedLessonId === null && newLessonModuleId === null ? <><CourseDetailsSection key={course.id} course={course} /><HistoryPanel courseId={course.id} /></> : null}
      {selectedLessonId === null ? null : lessons.data.lessons.filter((lesson) => lesson.id === selectedLessonId).map((lesson) => <Box key={lesson.id}><LessonForm lesson={lesson} onSaved={(id) => void navigate({ to: '/panel/courses/$courseId', params: { courseId: course.id }, search: { lesson: id } })} /><HistoryPanel lessonId={lesson.id} lessonName={lesson.name} /></Box>)}
      {shownLostTarget === null ? null : <SectionCard title={t.lessons.detailsHeading}><Typography role="alert">{t.studioEditor.attachFailed({ error: t.courses.noChapters })}</Typography><Button onClick={() => { setLostTarget(null); void navigate({ to: '/panel/courses/$courseId', params: { courseId: course.id }, search: { module: shownLostTarget.moduleId } }); }}>{t.studioEditor.leaveLibrary}</Button></SectionCard>}
      {targetModule === undefined || targetChapter === undefined ? null : <LessonForm key={`${targetModule.id}:${targetChapter.id}`} lesson={null} onSaved={() => void navigate({ to: '/panel/courses/$courseId', params: { courseId: course.id }, search: { module: targetModule.id } })} target={{ module: targetModule.name, chapter: targetChapter.name, attach: async (lessonId, name): Promise<AttachOutcome> => {
        setLostTarget(null);
        if (!await sharedTarget.confirm()) return { ok: false, message: t.studioEditor.sharedEditCancelled };
        const currentModule = queryClient.getQueryData<ModulesData>(actions.modules.queryKey)?.modules.find((entry) => entry.id === targetModule.id);
        if (!currentModule?.chapters.some((chapter) => chapter.id === targetChapter.id)) { setLostTarget({ moduleId: targetModule.id, chapterId: targetChapter.id }); return { ok: false, message: t.courses.noChapters }; }
        if (currentModule.chapters.some((chapter) => chapter.id === targetChapter.id && chapter.contents.some((content) => content.lessonId === lessonId))) return { ok: true };
        await attachLesson.mutateAsync({ id: currentModule.id, chapters: currentModule.chapters.map((chapter) => chapter.id === targetChapter.id ? { ...chapter, contents: [...chapter.contents, { id: newId(), lessonId, name }] } : chapter) });
        return { ok: true };
      } }} />}
      {sharedTarget.dialog}
      {reorderModules.isError ? <MutationError error={reorderModules.error} /> : null}
      {selectedLessonId === null && newLessonModuleId === null ? <Box component="section">
        {attached.length === 0 ? null : <Typography variant="h2" component="h2" sx={{ mb: '1rem' }}>
          {t.courses.modulesHeading}
        </Typography>}
        {detachModule.isError ? <MutationError error={detachModule.error} /> : null}
        {attached.length === 0 ? (
          <StatusView state={{ kind: 'empty', title: t.courses.noModulesInCourse }} />
        ) : (
          <Stack useFlexGap spacing="1rem">
            {attached.map((module, index) => module.id !== activeModuleId ? null : (
              <ModuleCard
                key={module.id}
                module={module}
                courseId={course.id} moduleIndex={index} moduleCount={attached.length}
                onReorderTo={(target) => reorderModules.mutate({ id: course.id, moduleOrder: moveTo(attached, index, target).map((entry) => entry.id) })}
                lessons={lessons.data.lessons}
                reorderPending={reorderPending}
                canMoveUp={index > 0}
                canMoveDown={index < attached.length - 1}
                onMoveUp={() => moveModule(index, -1)}
                onMoveDown={() => moveModule(index, 1)}
                onDetach={() => setModuleToDetach(module)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', module.id);
                  setDraggedModuleId(module.id);
                }}
                onDragEnd={() => {
                  setDraggedModuleId(null);
                  setModuleDropTargetId(null);
                }}
                onDragOver={(event) => {
                  if (!draggedModuleId || draggedModuleId === module.id) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setModuleDropTargetId(module.id);
                }}
                onDragLeave={(event) => {
                  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                  setModuleDropTargetId(null);
                }}
                onDrop={(event) => dropModule(event, module.id)}
                isDropTarget={moduleDropTargetId === module.id}
              />
            ))}
          </Stack>
        )}
      </Box> : null}
      </Stack>
      </Box>

      {moduleToDetach ? (
        <ConfirmDialog
          open
          title={t.courses.detachModuleConfirmTitle}
          body={
            <>
              <Typography variant="body1">
                {t.courses.detachModuleConfirmIntro({ name: moduleToDetach.name })}
              </Typography>
              {moduleToDetach.courseIds.length > 1 ? (
                <Typography variant="body2">
                  {t.courses.detachModuleSharedNote({ count: moduleToDetach.courseIds.length - 1 })}
                </Typography>
              ) : null}
            </>
          }
          confirmLabel={t.courses.detachModuleConfirm}
          cancelLabel={t.common.cancel}
          pending={detachModule.isPending}
          onClose={() => setModuleToDetach(null)}
          onConfirm={() => {
            detachModule.mutate({ courseId: course.id, moduleId: moduleToDetach.id });
            setModuleToDetach(null);
          }}
          confirmTestId="module-detach-confirm"
        />
      ) : null}
    </PanelPage>
  );
};
