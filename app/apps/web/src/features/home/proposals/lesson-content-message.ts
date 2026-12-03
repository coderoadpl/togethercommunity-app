import type { LessonContentSentence } from '#core/domain/index.js';

import type { Messages } from '../../../i18n/index.js';

export const lessonContentSentenceText = (t: Messages['changeProposals'], sentence: LessonContentSentence): string =>
  sentence.kind === 'no-grants-change' ? t.courseRenameNoGrants : t.courseContentSentence[sentence.kind];
