import {
  htmlBlockProblem,
  LESSON_HTML_CHECK_MESSAGES,
  lessonBlockSchema,
  proposedLessonBlock,
  lessonContentRefusal,
  proposedEntryProblem,
  type LessonContentProblem,
  type LessonContentRefusal,
  type ProposedLessonBlock,
  type ProposedLessonContentEntry,
} from '#core/domain/index.js';

export const LESSON_CONTENT_CHECK_MESSAGES = {
  ...LESSON_HTML_CHECK_MESSAGES,
  block: 'the lesson page would not accept this block',
} as const;

const textProblem = (text: string | null): LessonContentProblem | null => text === null ? null : { message: text };

const newBlockProblem = (entry: ProposedLessonBlock): LessonContentProblem | null => {
  const own = entry.type === 'html' ? htmlBlockProblem(entry.html) : textProblem(proposedEntryProblem(entry));
  if (own !== null) return own;
  const block = proposedLessonBlock(entry);
  return block !== null && lessonBlockSchema.safeParse(block).success ? null : { message: LESSON_CONTENT_CHECK_MESSAGES.block };
};

export const proposedLessonContentRefusal = (
  contents: readonly ProposedLessonContentEntry[],
): LessonContentRefusal | null => {
  for (const [index, entry] of contents.entries()) {
    const problem = 'kept' in entry ? null : newBlockProblem(entry);
    if (problem !== null) return lessonContentRefusal(index + 1, problem);
  }
  return null;
};
