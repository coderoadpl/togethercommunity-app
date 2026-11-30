import { describe, expect, it } from 'vitest';

import type { CourseReachLabel, CourseReachSentence, CourseSalesAddress } from '#core/domain/index.js';

import { courseReachSentenceText } from '../apps/cli/src/change-proposal-output.js';
import { en } from '../apps/web/src/i18n/en.js';

const t = en.changeProposals;

const names = (labels: readonly CourseReachLabel[]): string =>
  labels.map((label) => (label.title === null ? t.accessGone({ id: label.id }) : t.accessName({ name: label.title }))).join(', ');

const named = (labels: readonly CourseReachLabel[]) => ({ names: names(labels), count: labels.length });

const address = ({ address: stored, site, writtenHost }: CourseSalesAddress) => ({ address: stored, site, written: writtenHost });

const panelText = (sentence: CourseReachSentence): string => {
  switch (sentence.kind) {
    case 'renamed':
      return (sentence.publicPage ? t.courseReachRenamedPublic : t.courseReachRenamed)({ before: sentence.before, after: sentence.after });
    case 'page-opens':
      return [t.courseReachPageOpens(named(sentence.modules)), t.courseReachPagePreviews(named(sentence.previewLessons)), t.courseReachPageCheck].join(' ');
    case 'previews-already-open':
      return t.courseReachPreviewsAlreadyOpen(named(sentence.lessons));
    case 'page-closes':
      return t.courseReachPageCloses(named(sentence.previewLessons));
    case 'previews-stay-open':
      return t.courseReachPreviewsStayOpen(named(sentence.lessons));
    case 'no-page':
      return sentence.archived ? t.courseReachNoPageArchived : t.courseReachNoPagePrivate;
    case 'page-when-restored':
      return sentence.opens ? t.courseReachOpensWhenRestored : t.courseReachClosedWhenRestored;
    case 'sales-address-set':
      return t.courseReachSalesAddressSet(address(sentence.address));
    case 'sales-address-changed':
      return t.courseReachSalesAddressChanged({ ...address(sentence.address), before: sentence.before });
    case 'sales-address-kept':
      return t.courseReachSalesAddressKept(address(sentence.address));
    case 'sales-address-removed':
      return t.courseReachSalesAddressRemoved({ before: sentence.before });
    case 'member-access-unchanged':
      return t.courseReachMemberAccessUnchanged;
    case 'members-without-page':
      return sentence.archived ? t.courseReachMembersArchived : t.courseReachMembersPrivate;
    case 'members-list-leaves':
      return t.courseReachMembersListLeaves;
    case 'members-list-returns':
      return t.courseReachMembersListReturns;
  }
};

const straightQuotes = (text: string): string => text.replaceAll(/[\u201C\u201D]/gu, '"');

const label = (id: string, title: string | null): CourseReachLabel => ({ id, title });

const idn = { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' };

const plain = { address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null };

const unparsed = { address: 'https://', site: null, writtenHost: null };

const SENTENCES: readonly CourseReachSentence[] = [
  { kind: 'renamed', before: 'A', after: 'B', publicPage: true },
  { kind: 'renamed', before: 'A', after: 'B', publicPage: false },
  { kind: 'page-opens', modules: [], previewLessons: [] },
  { kind: 'page-opens', modules: [label('module-1', 'Basics')], previewLessons: [label('lesson-1', 'Taste')] },
  { kind: 'page-opens', modules: [label('module-1', 'Basics'), label('module-2', null)], previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste')] },
  { kind: 'previews-already-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', null)] },
  { kind: 'page-closes', previewLessons: [] },
  { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste')] },
  { kind: 'page-closes', previewLessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste')] },
  { kind: 'previews-stay-open', lessons: [label('lesson-1', 'Taste'), label('lesson-2', 'Second')] },
  { kind: 'no-page', archived: true },
  { kind: 'no-page', archived: false },
  { kind: 'page-when-restored', opens: true },
  { kind: 'page-when-restored', opens: false },
  ...[idn, plain, unparsed].flatMap((shown): CourseReachSentence[] => [
    { kind: 'sales-address-set', address: shown },
    { kind: 'sales-address-changed', before: 'https://acme.example.test/old', address: shown },
    { kind: 'sales-address-kept', address: shown },
  ]),
  { kind: 'sales-address-removed', before: 'https://acme.example.test/old' },
  { kind: 'member-access-unchanged' },
  { kind: 'members-without-page', archived: true },
  { kind: 'members-without-page', archived: false },
  { kind: 'members-list-leaves' },
  { kind: 'members-list-returns' },
];

describe('the owner CLI course reach sentences', () => {
  it('cover every sentence kind the domain builds', () => {
    const kinds = new Set(SENTENCES.map((sentence) => sentence.kind));
    expect(kinds.size).toBe(15);
  });

  it.each(SENTENCES)('say in English what the panel says for %j', (sentence) => {
    expect(courseReachSentenceText(sentence)).toBe(straightQuotes(panelText(sentence)));
  });
});
