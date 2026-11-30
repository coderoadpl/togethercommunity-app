import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChangeProposalOwnerView } from '#core/domain/index.js';

import { expectedCourseReviewPl } from '../../../i18n/course-review-copy.expected.pl.js';
import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import {
  NON_ASCII_ADDRESS,
  reachArchivedVisibilityProposal,
  reachArchiveProposal,
  reachGroupProposals,
  reachMakePrivateProposal,
  reachMakePublicNoPreviewsProposal,
  reachMakePublicProposal,
  reachRestorePrivateProposal,
  reachRestorePublicProposal,
  reachSalesChangedProposal,
  reachSalesClearedProposal,
  reachSalesNonAsciiProposal,
  reachSalesSetProposal,
  reachUnknownShapeProposal,
  SALES_ADDRESS,
  coursePublicRenameProposal,
  courseCreateProposal,
} from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ProposalFieldRows } from './ProposalChanges.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupCourseSentences } from './ProposedCourse.js';

type Words = Messages['changeProposals'];

type Proposal = ChangeProposalOwnerView;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const names = (t: Words, titles: readonly string[]): string => titles.map((name) => t.accessName({ name })).join(', ');

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

type Expected = ReadonlyArray<readonly [string, string]>;

const keep = <T,>(value: T) => ({ before: value, after: value });

const opening = (t: Words, modules: readonly string[], lessons: readonly string[]): string => [
  t.courseReachPageOpens({ names: names(t, modules), count: modules.length }),
  t.courseReachPagePreviews({ names: names(t, lessons), count: lessons.length }),
  t.courseReachPageCheck,
].join(' ');

const archivedMadePrivate: Proposal = {
  ...reachArchivedVisibilityProposal,
  id: 'proposal-reach-archived-private',
  input: { id: 'course-studio-drafts', publiclyVisible: false },
  effect: { ...reachArchivedVisibilityProposal.effect, publiclyVisible: { before: true, after: false } },
};

const hiddenAddressCleared: Proposal = {
  ...reachSalesClearedProposal,
  id: 'proposal-reach-sales-cleared-hidden',
  effect: { publiclyVisible: keep(false), archived: keep(false), salesUrl: { before: SALES_ADDRESS, after: null }, previewLessonIds: keep(['lesson-studio-warm-up']) },
};

const renamedAndCleared: Proposal = {
  ...reachSalesClearedProposal,
  id: 'proposal-reach-renamed-public',
  input: { id: 'course-studio-sketching', name: 'Sketching', salesUrl: null },
  effect: { name: { before: 'Sketching from life', after: 'Sketching' }, ...reachSalesClearedProposal.effect },
};

const renamedHidden: Proposal = {
  ...hiddenAddressCleared,
  id: 'proposal-reach-renamed-hidden',
  input: { id: 'course-studio-sketching', name: 'Sketching', salesUrl: null },
  effect: { name: { before: 'Sketching from life', after: 'Sketching' }, ...hiddenAddressCleared.effect },
};

const studioSite = (address: string) => ({ address, site: 'studio.example.test', written: null });

const UNPARSEABLE_ADDRESS = 'https://[legacy';

const NON_ASCII_SITE = { address: NON_ASCII_ADDRESS, site: 'xn--bcher-kva.example', written: 'b\u00FCcher.example' };

const UNKNOWN_SITE = { address: UNPARSEABLE_ADDRESS, site: null, written: null };

const replacing = (before: string): Proposal => ({
  ...reachSalesChangedProposal,
  id: 'proposal-reach-sales-replacing',
  input: { id: 'course-studio-sketching', salesUrl: SALES_ADDRESS },
  effect: { ...reachSalesChangedProposal.effect, salesUrl: { before, after: SALES_ADDRESS } },
});

const removing = (before: string): Proposal => ({
  ...reachSalesClearedProposal,
  effect: { ...reachSalesClearedProposal.effect, salesUrl: { before, after: null } },
});

const expectations = (t: Words): ReadonlyArray<readonly [Proposal, Expected]> => [
  [archivedMadePrivate, [
    ['no-page', t.courseReachNoPageArchived],
    ['page-when-restored', t.courseReachClosedWhenRestored],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-see-outline', t.courseReachMembersSeeOutline],
  ]],
  [hiddenAddressCleared, [
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-removed', t.courseReachSalesAddressRemoved(studioSite(SALES_ADDRESS))],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [renamedAndCleared, [
    ['renamed', t.courseReachRenamedPublic({ before: 'Sketching from life', after: 'Sketching' })],
    ['sales-address-removed', t.courseReachSalesAddressRemoved(studioSite(SALES_ADDRESS))],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [renamedHidden, [
    ['renamed', t.courseReachRenamed({ before: 'Sketching from life', after: 'Sketching' })],
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-removed', t.courseReachSalesAddressRemoved(studioSite(SALES_ADDRESS))],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachMakePublicProposal, [
    ['page-opens', opening(t, ['First lines', 'Washes'], ['Holding the pen'])],
    ['previews-already-open', t.courseReachPreviewsAlreadyOpen({ names: names(t, ['A first wash']), count: 1 })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachMakePublicNoPreviewsProposal, [
    ['page-opens', opening(t, ['First lines'], [])],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachMakePrivateProposal, [
    ['page-closes', t.courseReachPageCloses({ names: names(t, ['Warm-up drills']), count: 1 })],
    ['previews-stay-open', t.courseReachPreviewsStayOpen({ names: names(t, ['A first wash']), count: 1 })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-see-outline', t.courseReachMembersSeeOutline],
  ]],
  [reachSalesSetProposal, [
    ['sales-address-set', t.courseReachSalesAddressSet({ address: SALES_ADDRESS, site: 'studio.example.test', written: null })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesChangedProposal, [
    ['sales-address-changed', t.courseReachSalesAddressChanged({ before: studioSite(SALES_ADDRESS), after: studioSite(`${SALES_ADDRESS}-2027`) })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesClearedProposal, [
    ['sales-address-removed', t.courseReachSalesAddressRemoved(studioSite(SALES_ADDRESS))],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesNonAsciiProposal, [
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-set', t.courseReachSalesAddressSet({ address: NON_ASCII_ADDRESS, site: 'xn--bcher-kva.example', written: 'b\u00FCcher.example' })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachArchiveProposal, [
    ['page-closes', t.courseReachPageCloses({ names: names(t, ['Warm-up drills']), count: 1 })],
    ['members-list-leaves', t.courseReachMembersListLeaves],
    ['members-see-outline', t.courseReachMembersSeeOutline],
  ]],
  [reachRestorePublicProposal, [
    ['page-opens', opening(t, ['First lines'], ['Warm-up drills'])],
    ['sales-address-kept', t.courseReachSalesAddressKept({ address: SALES_ADDRESS, site: 'studio.example.test', written: null })],
    ['members-list-returns', t.courseReachMembersListReturns],
  ]],
  [reachRestorePrivateProposal, [
    ['no-page', t.courseReachNoPagePrivate],
    ['members-list-returns', t.courseReachMembersListReturns],
  ]],
  [reachArchivedVisibilityProposal, [
    ['no-page', t.courseReachNoPageArchived],
    ['page-when-restored', t.courseReachOpensWhenRestored],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
];

const renderRows = (proposal: Proposal, pending = true) =>
  renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={proposal} targetKind="course" pendingProposalId={pending ? proposal.id : null} /></LanguageProvider>);

const shownSentences = (): Array<[string, string]> =>
  within(screen.getByTestId('proposal-course-reach')).getAllByTestId(/^proposal-course-reach-/u)
    .map((element) => [String(element.dataset['testid']).replace('proposal-course-reach-', ''), normalized(element.textContent)]);

afterEach(() => languagePreference.save('en'));

describe('the course reach review on the card', () => {
  it.each(LANGUAGES)('shows exactly the sentences of each reach operation in its own words (%s)', (language, t) => {
    languagePreference.save(language);
    for (const [proposal, expected] of expectations(t)) {
      const { unmount } = renderRows(proposal);
      expect(shownSentences(), proposal.id).toEqual(expected.map(([kind, text]) => [kind, normalized(text)]));
      expect(within(screen.getByTestId('proposal-course-reach')).getByText(t.courseReachOnceApproved)).toBeInTheDocument();
      unmount();
    }
  });

  it('never shows a kept entry as a change, only the entries the item changes', () => {
    const shownRows = (proposal: Proposal): string[] => {
      const { unmount } = renderRows(proposal);
      const rows = screen.queryAllByTestId(/^proposal-field-(?!rows)/u).map((row) => String(row.dataset['testid']));
      unmount();
      return rows;
    };
    expect(shownRows(reachMakePublicProposal)).toEqual(['proposal-field-publiclyVisible']);
    expect(shownRows(reachSalesSetProposal)).toEqual(['proposal-field-salesUrl']);
    expect(shownRows(reachArchiveProposal)).toEqual(['proposal-field-archived']);
    expect(shownRows(reachRestorePublicProposal)).toEqual(['proposal-field-archived']);
  });

  it('shows the full stored address with its site, and the written host only where it differs from the site', () => {
    const { unmount } = renderRows(reachSalesNonAsciiProposal);
    const written = screen.getByTestId('proposal-course-reach-sales-address-set');
    expect(written).toHaveTextContent(NON_ASCII_ADDRESS);
    expect(written).toHaveTextContent('site xn--bcher-kva.example, written as b\u00FCcher.example');
    expect(written.querySelectorAll('bdi')[0]?.textContent).toBe(NON_ASCII_ADDRESS);
    expect(screen.getByTestId('proposal-field-salesUrl')).toHaveTextContent(NON_ASCII_ADDRESS);
    unmount();
    renderRows(reachSalesSetProposal);
    const plain = screen.getByTestId('proposal-course-reach-sales-address-set');
    expect(plain).toHaveTextContent(`${SALES_ADDRESS}\u201D (site studio.example.test)`);
    expect(plain).not.toHaveTextContent('written as');
  });

  it.each(LANGUAGES)('says the destination of a stored address that does not parse cannot be determined, and names no site, in a view no submission records (%s)', (language, t) => {
    languagePreference.save(language);
    const fallbackOnly = { ...reachRestorePublicProposal, effect: { ...reachRestorePublicProposal.effect, salesUrl: keep(UNPARSEABLE_ADDRESS) } };
    renderRows(fallbackOnly);
    const kept = screen.getByTestId('proposal-course-reach-sales-address-kept');
    expect(normalized(kept.textContent)).toBe(normalized(t.courseReachSalesAddressKept(UNKNOWN_SITE)));
    expect(kept.textContent).toMatch(language === 'en' ? /destination cannot be determined/u : expectedCourseReviewPl.unknownDestination);
    expect(kept.textContent).not.toMatch(language === 'en' ? /\(site/u : expectedCourseReviewPl.site);
  });

  it.each(LANGUAGES)('describes the address a change replaces with its site, its written host or an unknown destination, like the new one (%s)', (language, t) => {
    languagePreference.save(language);
    for (const [before, expected] of [
      [NON_ASCII_ADDRESS, t.courseReachSalesAddressChanged({ before: NON_ASCII_SITE, after: studioSite(SALES_ADDRESS) })],
      [UNPARSEABLE_ADDRESS, t.courseReachSalesAddressChanged({ before: UNKNOWN_SITE, after: studioSite(SALES_ADDRESS) })],
    ] as const) {
      const { unmount } = renderRows(replacing(before));
      const changed = screen.getByTestId('proposal-course-reach-sales-address-changed');
      expect(normalized(changed.textContent), before).toBe(normalized(expected));
      expect(changed.textContent).toContain(before);
      unmount();
    }
    const { unmount } = renderRows(replacing(UNPARSEABLE_ADDRESS));
    expect(screen.getByTestId('proposal-course-reach-sales-address-changed').textContent)
      .toMatch(language === 'en' ? /destination cannot be determined/u : expectedCourseReviewPl.unknownDestination);
    unmount();
  });

  it.each(LANGUAGES)('describes a removed address with its site, its written host or an unknown destination, and says nothing about a link (%s)', (language, t) => {
    languagePreference.save(language);
    for (const [before, expected] of [
      [NON_ASCII_ADDRESS, t.courseReachSalesAddressRemoved(NON_ASCII_SITE)],
      [UNPARSEABLE_ADDRESS, t.courseReachSalesAddressRemoved(UNKNOWN_SITE)],
    ] as const) {
      const { unmount } = renderRows(removing(before));
      const removed = screen.getByTestId('proposal-course-reach-sales-address-removed');
      expect(normalized(removed.textContent), before).toBe(normalized(expected));
      expect(removed.textContent).toContain(before);
      expect(removed.textContent).not.toMatch(language === 'en' ? /link/u : expectedCourseReviewPl.removedLink);
      unmount();
    }
  });

  it('shows the site and the written host of a replaced address in English', () => {
    renderRows(replacing(NON_ASCII_ADDRESS));
    expect(screen.getByTestId('proposal-course-reach-sales-address-changed')).toHaveTextContent('(site xn--bcher-kva.example, written as b\u00FCcher.example) to');
  });

  it.each(LANGUAGES)('gives an item that changes neither visibility nor archive the single member sentence (%s)', (language, t) => {
    languagePreference.save(language);
    for (const proposal of [reachSalesSetProposal, reachSalesNonAsciiProposal, renamedAndCleared, renamedHidden, hiddenAddressCleared]) {
      const { unmount } = renderRows(proposal);
      expect(shownSentences().filter(([kind]) => kind.startsWith('member')), proposal.id).toEqual([['member-access-unchanged', normalized(t.courseReachMemberAccessUnchanged)]]);
      unmount();
    }
  });

  it('never says nobody, and says not public or archived instead of a page for a course without one', () => {
    for (const [, t] of LANGUAGES) {
      for (const [, expected] of expectations(t)) for (const [, text] of expected) expect(text).not.toMatch(/nobody|no one|nikt/iu);
    }
  });

  it('heads the sentences of a decided proposal as what the review stated', () => {
    renderRows(reachMakePublicProposal, false);
    expect(within(screen.getByTestId('proposal-course-reach')).getByText(en.changeProposals.courseReachStated)).toBeInTheDocument();
    expect(screen.queryByText(en.changeProposals.courseReachOnceApproved)).toBeNull();
  });

  it('keeps the generic change list for a reach item whose stored effect this release cannot read', () => {
    renderRows(reachUnknownShapeProposal);
    expect(screen.queryByTestId('proposal-course-reach')).toBeNull();
    expect(screen.getByTestId('proposal-field-archived')).toBeInTheDocument();
  });

  it('names a module or lesson that no longer exists by its id', () => {
    renderRows({ ...reachMakePublicNoPreviewsProposal, accessLabels: { courses: [], modules: [{ id: 'module-studio-lines', title: null }], lessons: [] } });
    expect(screen.getByTestId('proposal-course-reach-page-opens')).toHaveTextContent(en.changeProposals.accessGone({ id: 'module-studio-lines' }));
  });
});

interface Confirmation {
  lead: string;
  list: string[];
  closing: string | null;
}

const confirmationIn = (block: HTMLElement): Confirmation => {
  const [lead, list, closing] = Array.from(block.children);
  return {
    lead: normalized(lead?.textContent ?? null),
    list: Array.from(list?.querySelectorAll('li') ?? []).map((item) => normalized(item.textContent)),
    closing: closing === undefined ? null : normalized(closing.textContent),
  };
};

const confirmationOf = (proposal: Proposal): Confirmation => {
  const { unmount } = render(<ApprovalSummary proposal={proposal} />);
  const confirmation = confirmationIn(screen.getByTestId('proposal-approve-summary'));
  unmount();
  return confirmation;
};

describe('the course reach confirmation', () => {
  it('leads with the course name, lists the sentences of the card as the card does, then says nothing else changes', () => {
    const t = en.changeProposals;
    for (const [proposal, expected] of expectations(t)) {
      expect(confirmationOf(proposal), proposal.id).toEqual({
        lead: normalized(t.approveCourseReach({ course: proposal.targetLabel ?? '' })),
        list: expected.map(([, text]) => normalized(text)),
        closing: t.approveNothingElse,
      });
    }
  });

  it('renders the sentences with the list the card uses, one item per sentence', () => {
    render(<ApprovalSummary proposal={reachMakePrivateProposal} />);
    const summary = screen.getByTestId('proposal-approve-summary');
    const list = within(summary).getByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(within(list).getByTestId('proposal-approve-course-reach-page-closes')).toBeInTheDocument();
    expect(summary.querySelector('p ul')).toBeNull();
  });

  it('confirms an unreadable reach item with the general sentence and its count of changed fields', () => {
    const t = en.changeProposals;
    render(<ApprovalSummary proposal={reachUnknownShapeProposal} />);
    expect(normalized(screen.getByTestId('proposal-approve-summary').textContent))
      .toBe(`${t.approveFallback({ operation: t.operation['course.archive'] })} ${t.approveFieldCount({ count: 1 })}`);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it.each(LANGUAGES)('in a group, gives each item its own lead and list (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={reachGroupProposals} /></LanguageProvider>);
    const [closing, archiving] = reachGroupProposals;
    if (closing === undefined || archiving === undefined) throw new Error('fixture');
    expect(confirmationIn(screen.getByTestId(`proposal-approve-course-${closing.id}`))).toEqual({
      lead: normalized(t.approveCourseReach({ course: 'Sketching from life' })),
      list: [
        t.courseReachPageCloses({ names: names(t, ['Warm-up drills']), count: 1 }),
        t.courseReachPreviewsStayOpen({ names: names(t, ['A first wash']), count: 1 }),
        t.courseReachMemberAccessUnchanged,
        t.courseReachMembersSeeOutline,
      ].map(normalized),
      closing: null,
    });
    expect(confirmationIn(screen.getByTestId(`proposal-approve-course-${archiving.id}`))).toEqual({
      lead: normalized(t.approveCourseReach({ course: 'Colour basics' })),
      list: [t.courseReachPageCloses({ names: '', count: 0 }), t.courseReachMembersListLeaves, t.courseReachMembersSeeOutline].map(normalized),
      closing: null,
    });
  });
});

describe('a rename followed in its group by a reach item of the same course', () => {
  const rename = { ...coursePublicRenameProposal, id: 'proposal-rename-first', groupId: 'proposal-group-sketching', groupPosition: 1 };
  const later = (fields: Pick<Proposal, 'operation' | 'input' | 'effect'>): Proposal =>
    ({ ...reachSalesClearedProposal, id: 'proposal-reach-later', groupId: 'proposal-group-sketching', groupPosition: 2, ...fields });
  const closing = later({ operation: 'course.update', input: { id: 'course-studio-sketching', publiclyVisible: false }, effect: reachMakePrivateProposal.effect });
  const archiving = later({ operation: 'course.archive', input: { courseId: 'course-studio-sketching' }, effect: reachArchiveProposal.effect });
  const addressOnly = later({ operation: 'course.update', input: { id: 'course-studio-sketching', salesUrl: null }, effect: reachSalesClearedProposal.effect });
  const renameLine = (t: Words) => t.approveCourseRename({ before: 'Sketching from life', after: 'Sketching from life, second edition' });

  it.each(LANGUAGES.flatMap(([language, t]) => [[language, t, 'closes', closing], [language, t, 'archives', archiving]] as const))(
    'confirms the rename with the later-step line and without its audience notes (%s) when a later item %s its page',
    (language, t, _label, step) => {
      languagePreference.save(language);
      renderWithProviders(<LanguageProvider><GroupCourseSentences items={[rename, step]} /></LanguageProvider>);
      expect(normalized(screen.getByTestId(`proposal-approve-course-${rename.id}`).textContent))
        .toBe(normalized([renameLine(t), t.courseLaterStepChangesPage].join(' ')));
    },
  );

  it.each(LANGUAGES)('keeps the audience notes of the rename when the later item only changes the address (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={[rename, addressOnly]} /></LanguageProvider>);
    expect(normalized(screen.getByTestId(`proposal-approve-course-${rename.id}`).textContent))
      .toBe(normalized([renameLine(t), t.courseRenameSeen, t.courseRenamePublic].join(' ')));
  });

  it.each(LANGUAGES)('keeps the audience notes of the rename when the later address update repeats the new name, and drops them for a later rename (%s)', (language, t) => {
    languagePreference.save(language);
    const repeating = later({ operation: 'course.update', input: { id: 'course-studio-sketching', name: 'Sketching from life, second edition', salesUrl: null }, effect: reachSalesClearedProposal.effect });
    const renaming = later({
      operation: 'course.update',
      input: { id: 'course-studio-sketching', name: 'Sketching, third edition', salesUrl: null },
      effect: { ...reachSalesClearedProposal.effect, name: { before: 'Sketching from life, second edition', after: 'Sketching, third edition' } },
    });
    const { unmount } = renderWithProviders(<LanguageProvider><GroupCourseSentences items={[rename, repeating]} /></LanguageProvider>);
    expect(normalized(screen.getByTestId(`proposal-approve-course-${rename.id}`).textContent))
      .toBe(normalized([renameLine(t), t.courseRenameSeen, t.courseRenamePublic].join(' ')));
    unmount();
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={[rename, renaming]} /></LanguageProvider>);
    expect(normalized(screen.getByTestId(`proposal-approve-course-${rename.id}`).textContent)).toBe(normalized(renameLine(t)));
  });

  it.each(LANGUAGES)('shows the later-step line on the rename card in place of its audience notes (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(
      <LanguageProvider>
        <ProposalFieldRows proposal={rename} targetKind="course" pendingProposalId={rename.id} followUp="page-changes" />
      </LanguageProvider>,
    );
    expect(screen.getByTestId('proposal-course-later-step')).toHaveTextContent(t.courseLaterStepChangesPage);
    expect(screen.queryByTestId('proposal-course-seen')).toBeNull();
    expect(screen.queryByTestId('proposal-course-public')).toBeNull();
  });
});

describe('a new course followed in its group by a new module of it', () => {
  const course = { ...courseCreateProposal, id: 'proposal-course-first', groupId: 'proposal-group-clay', groupPosition: 1 };
  const module: Proposal = {
    ...course,
    id: 'proposal-module-later',
    groupPosition: 2,
    operation: 'module.create',
    target: { kind: 'module', id: null },
    input: { courseId: '$proposal:proposal-course-first', title: 'Basics', chapters: [] },
    effect: { exists: { before: false, after: true } },
  };

  it.each(LANGUAGES)('says on the card and in the confirmation that a later step adds modules, never that the course has none (%s)', (language, t) => {
    languagePreference.save(language);
    const { unmount } = renderWithProviders(
      <LanguageProvider>
        <ProposalFieldRows proposal={course} targetKind="course" pendingProposalId={course.id} followUp="gets-modules" />
      </LanguageProvider>,
    );
    expect(screen.getByTestId('proposal-new-record-note')).toHaveTextContent(t.courseLaterStepAddsModules);
    expect(screen.queryByText(t.courseCreatePrivate)).toBeNull();
    unmount();
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={[course, module]} /></LanguageProvider>);
    const confirmation = normalized(screen.getByTestId(`proposal-approve-course-${course.id}`).textContent);
    expect(confirmation).toContain(normalized(t.courseLaterStepAddsModules));
    expect(confirmation).not.toContain(normalized(t.courseCreatePrivate));
  });
});
