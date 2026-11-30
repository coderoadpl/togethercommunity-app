import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChangeProposalOwnerView } from '#core/domain/index.js';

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
} from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ProposalFieldRows } from './ProposalChanges.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupCourseSentences, renamedLaterInGroup } from './ProposedCourse.js';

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
  effect: { publiclyVisible: keep(false), archived: keep(false), salesUrl: { before: SALES_ADDRESS, after: null } },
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

const expectations = (t: Words): ReadonlyArray<readonly [Proposal, Expected]> => [
  [archivedMadePrivate, [
    ['no-page', t.courseReachNoPageArchived],
    ['page-when-restored', t.courseReachClosedWhenRestored],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-without-page', t.courseReachMembersArchived],
  ]],
  [hiddenAddressCleared, [
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-removed', t.courseReachSalesAddressRemoved({ before: SALES_ADDRESS })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-without-page', t.courseReachMembersPrivate],
  ]],
  [renamedAndCleared, [
    ['renamed', t.courseReachRenamedPublic({ before: 'Sketching from life', after: 'Sketching' })],
    ['sales-address-removed', t.courseReachSalesAddressRemoved({ before: SALES_ADDRESS })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [renamedHidden, [
    ['renamed', t.courseReachRenamed({ before: 'Sketching from life', after: 'Sketching' })],
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-removed', t.courseReachSalesAddressRemoved({ before: SALES_ADDRESS })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-without-page', t.courseReachMembersPrivate],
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
    ['members-without-page', t.courseReachMembersPrivate],
  ]],
  [reachSalesSetProposal, [
    ['sales-address-set', t.courseReachSalesAddressSet({ address: SALES_ADDRESS, site: 'studio.example.test', written: null })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesChangedProposal, [
    ['sales-address-changed', t.courseReachSalesAddressChanged({ before: SALES_ADDRESS, address: `${SALES_ADDRESS}-2027`, site: 'studio.example.test', written: null })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesClearedProposal, [
    ['sales-address-removed', t.courseReachSalesAddressRemoved({ before: SALES_ADDRESS })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
  ]],
  [reachSalesNonAsciiProposal, [
    ['no-page', t.courseReachNoPagePrivate],
    ['sales-address-set', t.courseReachSalesAddressSet({ address: NON_ASCII_ADDRESS, site: 'xn--bcher-kva.example', written: 'b\u00FCcher.example' })],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-without-page', t.courseReachMembersPrivate],
  ]],
  [reachArchiveProposal, [
    ['page-closes', t.courseReachPageCloses({ names: names(t, ['Warm-up drills']), count: 1 })],
    ['members-list-leaves', t.courseReachMembersListLeaves],
    ['members-without-page', t.courseReachMembersArchived],
  ]],
  [reachRestorePublicProposal, [
    ['page-opens', opening(t, ['First lines'], ['Warm-up drills'])],
    ['sales-address-kept', t.courseReachSalesAddressKept({ address: SALES_ADDRESS, site: 'studio.example.test', written: null })],
    ['members-list-returns', t.courseReachMembersListReturns],
  ]],
  [reachRestorePrivateProposal, [
    ['no-page', t.courseReachNoPagePrivate],
    ['members-list-returns', t.courseReachMembersListReturns],
    ['members-without-page', t.courseReachMembersPrivate],
  ]],
  [reachArchivedVisibilityProposal, [
    ['no-page', t.courseReachNoPageArchived],
    ['page-when-restored', t.courseReachOpensWhenRestored],
    ['member-access-unchanged', t.courseReachMemberAccessUnchanged],
    ['members-without-page', t.courseReachMembersArchived],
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

  it.each(LANGUAGES)('says the destination of a stored address that does not parse cannot be determined, and names no site (%s)', (language, t) => {
    languagePreference.save(language);
    renderRows({ ...reachRestorePublicProposal, effect: { ...reachRestorePublicProposal.effect, salesUrl: keep('https://') } });
    const kept = screen.getByTestId('proposal-course-reach-sales-address-kept');
    expect(normalized(kept.textContent)).toBe(normalized(t.courseReachSalesAddressKept({ address: 'https://', site: null, written: null })));
    expect(kept.textContent).toMatch(language === 'en' ? /destination cannot be determined/u : /nie da si\u0119 ustali\u0107, dok\u0105d prowadzi/u);
    expect(kept.textContent).not.toMatch(/\(site|\(witryna/u);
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

const summaryOf = (proposal: Proposal): string => {
  const { unmount } = render(<ApprovalSummary proposal={proposal} />);
  const text = normalized(screen.getByTestId('proposal-approve-summary').textContent);
  unmount();
  return text;
};

describe('the course reach confirmation', () => {
  it('repeats the sentences of the card after the course name, then says nothing else changes', () => {
    const t = en.changeProposals;
    for (const [proposal, expected] of expectations(t)) {
      const lead = t.approveCourseReach({ course: proposal.targetLabel ?? '' });
      expect(summaryOf(proposal), proposal.id).toBe(normalized([lead, ...expected.map(([, text]) => text), t.approveNothingElse].join(' ')));
    }
  });

  it('confirms an unreadable reach item with the general sentence and its count of changed fields', () => {
    const t = en.changeProposals;
    expect(summaryOf(reachUnknownShapeProposal)).toBe(`${t.approveFallback({ operation: t.operation['course.archive'] })} ${t.approveFieldCount({ count: 1 })}`);
  });

  it.each(LANGUAGES)('in a group, states the sentences of each item on its own (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={reachGroupProposals} /></LanguageProvider>);
    const [closing, archiving] = reachGroupProposals;
    if (closing === undefined || archiving === undefined) throw new Error('fixture');
    expect(normalized(screen.getByTestId(`proposal-approve-course-${closing.id}`).textContent)).toBe(normalized([
      t.approveCourseReach({ course: 'Sketching from life' }),
      t.courseReachPageCloses({ names: names(t, ['Warm-up drills']), count: 1 }),
      t.courseReachPreviewsStayOpen({ names: names(t, ['A first wash']), count: 1 }),
      t.courseReachMemberAccessUnchanged,
      t.courseReachMembersPrivate,
    ].join(' ')));
    expect(normalized(screen.getByTestId(`proposal-approve-course-${archiving.id}`).textContent)).toBe(normalized([
      t.approveCourseReach({ course: 'Colour basics' }),
      t.courseReachPageCloses({ names: '', count: 0 }),
      t.courseReachMembersListLeaves,
      t.courseReachMembersArchived,
    ].join(' ')));
  });
});

describe('a rename followed in its group by a reach item of the same course', () => {
  const rename = { ...coursePublicRenameProposal, id: 'proposal-rename-first', groupId: 'proposal-group-sketching', groupPosition: 1 };
  const later = (input: Record<string, unknown>): Proposal => ({ ...reachSalesClearedProposal, id: 'proposal-reach-later', groupId: 'proposal-group-sketching', groupPosition: 2, input: { id: 'course-studio-sketching', ...input } });

  it('keeps the audience notes of the rename when the later item names no name, and drops them when it does', () => {
    expect(renamedLaterInGroup([rename, later({ salesUrl: null })], 0)).toBe(false);
    expect(renamedLaterInGroup([rename, later({ name: 'Sketching', salesUrl: null })], 0)).toBe(true);
    expect(renamedLaterInGroup([rename, later({ salesUrl: null })], 1)).toBe(false);
  });
});
