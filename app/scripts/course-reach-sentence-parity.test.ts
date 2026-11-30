import { describe, expect, it } from 'vitest';

import type { CourseReachLabel, CourseReachSentence, CourseSalesAddress } from '#core/domain/index.js';

import { courseReachSentenceText } from '../apps/cli/src/change-proposal-output.js';
import { courseReachMessageText } from '../apps/web/src/features/home/proposals/course-reach-message.js';
import { en } from '../apps/web/src/i18n/en.js';

const straightQuotes = (text: string): string => text.replaceAll(/[\u201C\u201D]/gu, '"');

const label = (id: string, title: string | null): CourseReachLabel => ({ id, title });

const ADDRESSES: readonly CourseSalesAddress[] = [
  { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' },
  { address: 'https://acme.example.test:8443/buy', site: 'acme.example.test:8443', writtenHost: null },
  { address: 'https://', site: null, writtenHost: null },
];

type SentenceFixtures = { [Kind in CourseReachSentence['kind']]: ReadonlyArray<Extract<CourseReachSentence, { kind: Kind }>> };

const FIXTURES: SentenceFixtures = {
  renamed: [
    { kind: 'renamed', before: 'A', after: 'B', publicPage: true },
    { kind: 'renamed', before: 'A', after: 'B', publicPage: false },
  ],
  'page-opens': [
    { kind: 'page-opens', modules: [], previewLessons: [] },
    { kind: 'page-opens', modules: [label('module-1', 'Basics')], previewLessons: [label('lesson-1', 'Taste')] },
    { kind: 'page-opens', modules: [label('module-1', 'Basics'), label('module-2', null)], previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'previews-already-open': [
    { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste')] },
    { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', null)] },
  ],
  'page-closes': [
    { kind: 'page-closes', previewLessons: [] },
    { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste')] },
    { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'previews-stay-open': [
    { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste')] },
    { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  ],
  'no-page': [{ kind: 'no-page', archived: true }, { kind: 'no-page', archived: false }],
  'page-when-restored': [{ kind: 'page-when-restored', opens: true }, { kind: 'page-when-restored', opens: false }],
  'sales-address-set': ADDRESSES.map((address) => ({ kind: 'sales-address-set' as const, address })),
  'sales-address-changed': ADDRESSES.map((address) => ({ kind: 'sales-address-changed' as const, before: 'https://acme.example.test/old', address })),
  'sales-address-kept': ADDRESSES.map((address) => ({ kind: 'sales-address-kept' as const, address })),
  'sales-address-removed': [{ kind: 'sales-address-removed', before: 'https://acme.example.test/old' }],
  'member-access-unchanged': [{ kind: 'member-access-unchanged' }],
  'members-without-page': [{ kind: 'members-without-page', archived: true }, { kind: 'members-without-page', archived: false }],
  'members-list-leaves': [{ kind: 'members-list-leaves' }],
  'members-list-returns': [{ kind: 'members-list-returns' }],
};

const SENTENCES: readonly CourseReachSentence[] = Object.values(FIXTURES).flat();

describe('the owner CLI course reach sentences', () => {
  it.each(SENTENCES)('say in English what the panel formatter says for %j', (sentence) => {
    expect(courseReachSentenceText(sentence)).toBe(straightQuotes(courseReachMessageText(en.changeProposals, sentence)));
  });
});
