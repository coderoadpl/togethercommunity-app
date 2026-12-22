import { useParams, useSearch } from '@tanstack/react-router';

import { LessonPlayerPage } from './LessonPlayerPage.js';

export const LessonPlayerRoute = () => {
  const params = useParams({ strict: false });
  const { thread } = useSearch({ strict: false });
  return (
    <LessonPlayerPage
      courseId={params.courseId ?? ''}
      lessonId={params.lessonId ?? ''}
      threadRootPostId={thread ?? null}
      editionNumber={params.number}
    />
  );
};
