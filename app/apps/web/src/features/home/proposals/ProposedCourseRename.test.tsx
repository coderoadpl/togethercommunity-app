import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChangeProposalOwnerView } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import {
  goneLessonRenameProposal,
  hiddenCharacterRenameProposal,
  lessonRenameProposal,
  moduleRenameProposal,
  reachSalesClearedProposal,
  renameGroupProposals,
  sameNameRenameGroupProposals,
} from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupItems, ProposalBody } from './ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows, TargetLine } from './ProposalChanges.js';
import { groupReferences } from './proposal-display.js';

type Words = Messages['changeProposals'];

type Proposal = ChangeProposalOwnerView;

type Expected = ReadonlyArray<readonly [string, string]>;

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const lessonSentences = (t: Words, before: string, after: string): Expected => [
  ['lesson-renamed', t.courseRenameLessonRenamed({ before, after })],
  ['lesson-name-shown', t.courseRenameLessonShown],
  ['lesson-public-page-kept', t.courseRenameLessonPublicPageKept],
  ['lesson-copies-kept', t.courseRenameLessonCopiesKept],
  ['lesson-current-edition', t.courseRenameLessonCurrentEdition],
  ['no-grants-change', t.courseRenameNoGrants],
];

const moduleSentences = (t: Words): Expected => [
  ['module-title-changed', t.courseRenameModuleTitle({ before: 'Basics', after: 'Foundations' })],
  ['module-prefix-removed', t.courseRenameModulePrefixRemoved({ prefix: 'Part 1' })],
  ['module-shown-as', t.courseRenameModuleShownAs({ before: 'Part 1 - Basics', after: 'Foundations' })],
  ['module-name-shown', t.courseRenameModuleShown],
  ['module-public-page-kept', t.courseRenameModulePublicPageKept],
  ['no-grants-change', t.courseRenameNoGrants],
];

const targetOf = (t: Words, kind: 'lesson' | 'module', label: string, id: string): string => normalized(`${t.targetKind[kind]}: ${label}${t.targetId({ id })}`);

const asShown = (expected: Expected): Array<[string, string]> => expected.map(([kind, text]) => [kind, normalized(text)]);

const renderCard = (proposal: Proposal, pending = true) => renderWithProviders(
  <LanguageProvider>
    <ProposalFieldRows proposal={proposal} pendingProposalId={pending ? proposal.id : null} />
  </LanguageProvider>,
);

const sentencesIn = (container: HTMLElement): Array<[string, string]> =>
  within(within(container).getByTestId('proposal-course-reach')).getAllByTestId(/^proposal-course-reach-/u)
    .map((element) => [String(element.dataset['testid']).replace('proposal-course-reach-', ''), normalized(element.textContent)]);

const confirmationIn = (block: HTMLElement) => {
  const [lead, ...rest] = Array.from(block.children);
  const target = rest.find((element) => element instanceof HTMLElement && element.dataset['testid'] === 'proposal-target');
  const [list, closing] = rest.filter((element) => element !== target);
  return {
    lead: normalized(lead?.textContent ?? null),
    target: target === undefined ? null : normalized(target.textContent),
    list: Array.from(list?.querySelectorAll('li') ?? []).map((item) => normalized(item.textContent)),
    closing: closing === undefined ? null : normalized(closing.textContent),
  };
};

const itemAt = (index: number): Proposal => {
  const item = renameGroupProposals[index];
  if (item === undefined) throw new Error(`fixture item ${String(index)}`);
  return item;
};

const swapped = (proposal: Proposal): Proposal => ({ ...proposal, effect: { name: { before: 'Clay and glaze', after: 'Clay' } }, input: { ...proposal.input, name: 'Clay' } });

afterEach(() => languagePreference.save('en'));

describe('the lesson and module rename review on the card', () => {
  it.each(LANGUAGES)('states the lesson name before and after, the outlines, the saved editions, the stored chapter entry names and the grants (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(lessonRenameProposal);
    expect(sentencesIn(container)).toEqual(asShown(lessonSentences(t, 'Clay', 'Clay and glaze')));
    expect(normalized(screen.getByTestId('proposal-course-reach').firstElementChild?.textContent ?? null)).toBe(t.courseReachOnceApproved);
    expect(screen.queryByTestId('proposal-field-name')).toBeNull();
  });

  it.each(LANGUAGES)('reads differently when the lesson is renamed the other way (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(swapped(lessonRenameProposal));
    const [renamed] = sentencesIn(container);
    expect(renamed).toEqual(['lesson-renamed', normalized(t.courseRenameLessonRenamed({ before: 'Clay and glaze', after: 'Clay' }))]);
    expect(renamed?.[1]).not.toBe(normalized(t.courseRenameLessonRenamed({ before: 'Clay', after: 'Clay and glaze' })));
  });

  it.each(LANGUAGES)('states a module title change, the removed prefix and the name it is shown with (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(moduleRenameProposal);
    expect(sentencesIn(container)).toEqual(asShown(moduleSentences(t)));
    expect(screen.queryByTestId('proposal-field-prefix')).toBeNull();
  });

  it.each(LANGUAGES)('says a prefix is set, not removed, when the module gains one, and states no shown name when only the title stays (%s)', (language, t) => {
    languagePreference.save(language);
    const gains: Proposal = {
      ...moduleRenameProposal,
      input: { id: 'module-studio-basics', prefix: 'Part 2' },
      effect: { title: { before: 'Basics', after: 'Basics' }, prefix: { before: null, after: 'Part 2' } },
    };
    const { container } = renderCard(gains);
    expect(sentencesIn(container)).toEqual(asShown([
      ['module-prefix-set', t.courseRenameModulePrefixSet({ prefix: 'Part 2' })],
      ['module-shown-as', t.courseRenameModuleShownAs({ before: 'Basics', after: 'Part 2 - Basics' })],
      ['module-name-shown', t.courseRenameModuleShown],
      ['module-public-page-kept', t.courseRenameModulePublicPageKept],
      ['no-grants-change', t.courseRenameNoGrants],
    ]));
    expect(normalized(container.textContent)).not.toContain(normalized(t.courseRenameModulePrefixRemoved({ prefix: 'Part 2' })));
  });

  it('heads a decided rename as what the review stated', () => {
    renderCard({ ...lessonRenameProposal, status: 'applied' }, false);
    expect(normalized(screen.getByTestId('proposal-course-reach').firstElementChild?.textContent ?? null)).toBe(en.changeProposals.courseReachStated);
  });

  it.each([
    ['a line break', 'Clay\nfired', 'Clay[U+000A]fired'],
    ['a direction override', 'Clay\u202Eyalc', 'Clay[U+202E]yalc'],
  ])('shows %s in an old lesson name and an old module title as visible text, never as the character itself', (_character, before, shown) => {
    const t = en.changeProposals;
    const lesson: Proposal = { ...lessonRenameProposal, effect: { name: { before, after: 'Clay and glaze' } } };
    const lessonCard = renderCard(lesson);
    expect(sentencesIn(lessonCard.container)[0]).toEqual(['lesson-renamed', t.courseRenameLessonRenamed({ before: shown, after: 'Clay and glaze' })]);
    expect(lessonCard.container.textContent).not.toMatch(/[\n\u202E]/u);
    lessonCard.unmount();
    const titled: Proposal = {
      ...moduleRenameProposal,
      input: { id: 'module-studio-basics', title: 'Foundations' },
      effect: { title: { before, after: 'Foundations' }, prefix: { before: null, after: null } },
    };
    const moduleCard = renderCard(titled);
    expect(sentencesIn(moduleCard.container)[0]).toEqual(['module-title-changed', t.courseRenameModuleTitle({ before: shown, after: 'Foundations' })]);
    expect(moduleCard.container.textContent).not.toMatch(/[\n\u202E]/u);
  });

  it('shows the escapes of a stored old name as text inside the isolated name, with no markup of their own', () => {
    const { container } = renderCard(hiddenCharacterRenameProposal);
    const renamed = within(container).getByTestId('proposal-course-reach-lesson-renamed');
    const [before] = Array.from(renamed.querySelectorAll('bdi'));
    expect(before?.textContent).toBe('Clay[U+000A][U+202E]yalc');
    expect(before?.children).toHaveLength(0);
  });

  it.each(LANGUAGES)('lists the stored fields in words when a rename cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard({ ...lessonRenameProposal, effect: { name: { before: 'Clay', after: 'Other' } } });
    expect(screen.queryByTestId('proposal-course-reach')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(normalized(t.courseRenameUnreadable));
  });
});

describe('the lesson and module rename confirmation', () => {
  it.each(LANGUAGES)('names the module with its id above the approval lead and lists the rename sentences with no closing line (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={moduleRenameProposal} /></LanguageProvider>);
    expect(normalized(screen.getByTestId('proposal-target').textContent)).toBe(targetOf(t, 'module', 'Part 1 - Basics', 'module-studio-basics'));
    expect(confirmationIn(screen.getByTestId('proposal-approve-summary'))).toEqual({
      lead: t.approveCourseStructure,
      target: null,
      list: moduleSentences(t).map(([, text]) => normalized(text)),
      closing: null,
    });
  });

  const mismatched = [
    { ...lessonRenameProposal, effect: { name: { before: 'Clay', after: 'Other' } } },
    { ...moduleRenameProposal, effect: { title: { before: 'Basics', after: 'Other' }, prefix: { before: 'Part 1', after: null } } },
  ];
  it.each(LANGUAGES.flatMap(([language, t]) => [lessonRenameProposal, moduleRenameProposal].map((proposal) => ({ ...proposal, effect: {} }))
    .concat(mismatched).map((proposal) => [language, t, proposal] as const)))(
    'says that approving an empty or mismatched rename applies nothing, with no closing line (%s, %#)',
    (language, t, proposal) => {
      languagePreference.save(language);
      renderWithProviders(<LanguageProvider><ApprovalSummary proposal={proposal} /></LanguageProvider>);
      expect(normalized(screen.getByTestId('proposal-approve-summary').textContent)).toBe(normalized(t.approveCourseRenameUnreadable));
    },
  );
});

describe('the target of a lesson or module rename', () => {
  it.each(LANGUAGES)('says a lesson deleted after submission no longer exists, beside its id, on the card and in the confirmation (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><TargetLine proposal={goneLessonRenameProposal} inline /><ApprovalSummary proposal={goneLessonRenameProposal} /></LanguageProvider>);
    const expected = normalized(`${t.targetKind.lesson}: ${t.targetGone}${t.targetId({ id: 'lesson-studio-clay' })}`);
    expect(screen.getAllByTestId('proposal-target').map((line) => normalized(line.textContent))).toEqual([expected, expected]);
  });

  it('tells two lessons of the same old and new name apart by their ids on each item and each confirmation step', () => {
    const t = en.changeProposals;
    const references = groupReferences(sameNameRenameGroupProposals);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={sameNameRenameGroupProposals} references={references} live />
        <GroupCourseSentences items={sameNameRenameGroupProposals} references={references} />
      </LanguageProvider>,
    );
    const expected = [targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay'), targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay-evening')];
    expect(sameNameRenameGroupProposals.map((item) => normalized(within(screen.getByTestId(`proposal-group-item-${item.id}`)).getByTestId('proposal-target').textContent))).toEqual(expected);
    expect(sameNameRenameGroupProposals.map((item) => confirmationIn(screen.getByTestId(`proposal-approve-course-${item.id}`)).target)).toEqual(expected);
  });

  it.each(LANGUAGES)('tells two same-named lessons apart by an isolated id that labels a hidden character (%s)', (language, t) => {
    languagePreference.save(language);
    const ids = ['lesson-studio-clay', 'lesson-studio-clay\u200b'];
    renderWithProviders(<LanguageProvider>{ids.map((id) => <TargetLine key={id} proposal={{ ...lessonRenameProposal, target: { kind: 'lesson', id } }} />)}</LanguageProvider>);
    const lines = screen.getAllByTestId('proposal-target');
    expect(lines.map((line) => normalized(line.textContent))).toEqual([targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay'), targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay[U+200B]')]);
    expect(lines.map((line) => within(line).getByTestId('proposal-target-id').querySelector('bdi')?.textContent)).toEqual(['lesson-studio-clay', 'lesson-studio-clay[U+200B]']);
  });

  it('shows an unreadable rename\'s stored hidden characters as escapes in its literal view', () => {
    const { container } = renderCard({ ...lessonRenameProposal, effect: { name: { before: 'Clay\u200b\ufeff\u2066', after: 'Other' } } });
    expect(container.textContent).toContain('Clay\\u200b\\ufeff\\u2066');
    expect(container.textContent).not.toMatch(/[\u200b\ufeff\u2066]/u);
  });
});

describe('a course update that changes the name and the sales address together', () => {
  const combined: Proposal = {
    ...reachSalesClearedProposal,
    id: 'proposal-reach-renamed-override',
    targetLabel: 'Sketching\u202Efrom life',
    input: { id: 'course-studio-sketching', name: 'Sketching', salesUrl: null },
    effect: { name: { before: 'Sketching\u202Efrom life', after: 'Sketching' }, ...reachSalesClearedProposal.effect },
  };

  it.each([
    ['the card', () => <><TargetLine proposal={combined} inline /><ProposalBody proposal={combined} live labelComponent="h3" /></>],
    ['the group detail', () => <><GroupItems items={[combined]} references={groupReferences([combined])} live /><GroupCourseSentences items={[combined]} references={groupReferences([combined])} /></>],
  ])('shows the direction override of the old name as visible text on %s', (_where, view) => {
    const { container } = renderWithProviders(<LanguageProvider>{view()}</LanguageProvider>);
    expect(normalized(screen.getByTestId('proposal-target').textContent)).toContain('Sketching[U+202E]from life');
    expect(normalized(screen.getByTestId('proposal-field-name').textContent)).toContain('Sketching[U+202E]from life');
    expect(container.textContent).not.toContain('\u202E');
  });
});

describe('a group of a course rename, a lesson rename and a module rename', () => {
  const [course, lesson, module] = [itemAt(0), itemAt(1), itemAt(2)];

  const renderGroup = () => renderWithProviders(
    <LanguageProvider>
      <GroupItems items={renameGroupProposals} references={groupReferences(renameGroupProposals)} live />
    </LanguageProvider>,
  );

  it.each(LANGUAGES)('states the sentences of each rename on its own item under the live name and id of its target (%s)', (language, t) => {
    languagePreference.save(language);
    renderGroup();
    expect(sentencesIn(screen.getByTestId(`proposal-group-item-${lesson.id}`))).toEqual(asShown(lessonSentences(t, 'Clay', 'Clay and glaze')));
    expect(sentencesIn(screen.getByTestId(`proposal-group-item-${module.id}`))).toEqual(asShown(moduleSentences(t)));
    expect(within(screen.getByTestId(`proposal-group-item-${course.id}`)).getByTestId('proposal-target').textContent).toContain('Ink drafts');
    const targets = [lesson, module].map((item) => normalized(within(screen.getByTestId(`proposal-group-item-${item.id}`)).getByTestId('proposal-target').textContent));
    expect(targets).toEqual([targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay'), targetOf(t, 'module', 'Part 1 - Basics', 'module-studio-basics')]);
  });

  it.each(LANGUAGES)('leads each rename with its step in the confirmation and lists its sentences (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><GroupCourseSentences items={renameGroupProposals} references={groupReferences(renameGroupProposals)} /></LanguageProvider>);
    const step = (proposal: Proposal) => confirmationIn(screen.getByTestId(`proposal-approve-course-${proposal.id}`));
    expect(step(lesson)).toEqual({
      lead: t.groupStep({ position: 2, operation: t.operation['lesson.update'] }),
      target: targetOf(t, 'lesson', 'Clay', 'lesson-studio-clay'),
      list: lessonSentences(t, 'Clay', 'Clay and glaze').map(([, text]) => normalized(text)),
      closing: null,
    });
    expect(step(module)).toEqual({
      lead: t.groupStep({ position: 3, operation: t.operation['module.update'] }),
      target: targetOf(t, 'module', 'Part 1 - Basics', 'module-studio-basics'),
      list: moduleSentences(t).map(([, text]) => normalized(text)),
      closing: null,
    });
    expect(normalized(screen.getByTestId(`proposal-approve-course-${course.id}`).textContent))
      .toContain(normalized(t.approveCourseRenameRecorded({ before: 'Ink drafts', after: 'Ink drawing drafts' })));
  });
});
