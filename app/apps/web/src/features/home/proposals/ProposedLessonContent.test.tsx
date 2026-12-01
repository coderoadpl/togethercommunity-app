import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { visibleUntrustedText, type ChangeProposalOwnerView, type LessonContentSentence } from '#core/domain/index.js';
import { LESSON_HTML_TEXT_CASES } from '#core/domain/lesson-html-text-cases.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import type { Messages } from '../../../i18n/messages.js';
import { pl } from '../../../i18n/pl.js';
import { lessonContentGroupProposals, lessonContentProposal, publicPreviewLessonContentProposal } from '../../../test/course-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupItems } from './ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows } from './ProposalChanges.js';
import { groupReferences } from './proposal-display.js';

type Words = Messages['changeProposals'];

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const SOURCE = [
  '<h2>Wedging</h2>',
  '<p>Wedge the clay for <strong>ten minutes</strong>, then read <a href="https://studio.example/wedging?step=1&amp;lang=en">the wedging notes</a>.</p>',
];

const sentenceText = (t: Words, kind: LessonContentSentence['kind']): string => (kind === 'no-grants-change' ? t.courseRenameNoGrants : t.courseContentSentence[kind]);

const sentences = (t: Words, reach: LessonContentSentence['kind']): Array<[string, string]> => ([
  'content-replaced', 'content-kept', 'content-html-source', 'content-external', reach,
  'content-editions-kept', 'content-current-edition', 'content-stale-check', 'no-grants-change',
] as const).map((kind) => [kind, sentenceText(t, kind)]);

const site = (t: Words, address: string, host: string): string => t.courseContentAddress({ address, site: host, written: null });

const TEXT = ['Wedging', 'Wedge the clay for ten minutes, then read the wedging notes[1].'];

const entryLines = (t: Words): string[][] => [
  [t.courseContentNew({ position: 1, kind: t.courseContentKind.html }), t.courseContentTextIntro, TEXT.join(' '), SOURCE.join(' '), t.courseContentLinks,
    `[1] ${site(t, 'https://studio.example/wedging?step=1&lang=en', 'studio.example')}`],
  [`${t.courseContentKept({ position: 2, block: 1, kind: t.courseContentKind.video })}: studio/clay-intro.mp4`],
  [t.courseContentNew({ position: 3, kind: t.courseContentKind.link }), site(t, 'https://studio.example/kiln', 'studio.example'),
    t.courseContentDescription({ description: 'Kiln firing schedule' })],
  [t.courseContentNew({ position: 4, kind: t.courseContentKind.embed }), site(t, 'https://www.youtube-nocookie.com/embed/abc123DEF45', 'www.youtube-nocookie.com'),
    t.courseContentCollapsed],
  [`${t.courseContentKept({ position: 5, block: 3, kind: t.courseContentKind.pdf })}: Glaze chart`],
].map((lines) => lines.map(normalized));

const leftOutLines = (t: Words): string[] => [
  t.courseContentLeftOutHeading,
  t.courseContentLeftOut({ block: 2, kind: t.courseContentKind.html }),
  `${t.courseContentLeftOut({ block: 4, kind: t.courseContentKind.link })}: https://studio.example/old-kiln`,
].map(normalized);

const TABLE = LESSON_HTML_TEXT_CASES.filter(({ html }) => html !== '');

const tableProposal = (): ChangeProposalOwnerView => {
  const blocks = TABLE.map(({ html }) => ({ type: 'html', html }));
  return {
    ...lessonContentProposal,
    input: { id: 'lesson-studio-clay', contents: blocks },
    effect: { ...lessonContentProposal.effect, contents: { before: [], after: blocks } },
    lessonHtmlTexts: TABLE.map(({ view }, index) => ({ entry: index + 1, text: view })),
  };
};

const renderCard = (proposal: ChangeProposalOwnerView) =>
  renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={proposal} pendingProposalId={proposal.id} labelComponent="h3" /></LanguageProvider>);

const sentencesIn = (container: HTMLElement): Array<[string, string]> =>
  within(container).getAllByTestId(/^proposal-lesson-content-(content-|no-grants)/u)
    .map((element) => [String(element.dataset['testid']).replace('proposal-lesson-content-', ''), normalized(element.textContent)]);

const entriesIn = (container: HTMLElement): string[][] =>
  Array.from(within(container).getByTestId('proposal-lesson-content-entries').children)
    .map((entry) => (entry.tagName === 'P' ? [entry] : Array.from(entry.children)).map((line) => normalized(line.textContent)));

const leftOutIn = (container: HTMLElement): string[] =>
  Array.from(within(container).getByTestId('proposal-lesson-content-left-out').children).map((line) => normalized(line.textContent));

afterEach(() => languagePreference.save('en'));

describe('the lesson content review on the card', () => {
  it.each(LANGUAGES)('states the sentences, lists the new content in its final order and the left-out blocks (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(lessonContentProposal);
    expect(normalized(screen.getByTestId('proposal-lesson-content').firstElementChild?.textContent ?? null)).toBe(t.courseReachOnceApproved);
    expect(sentencesIn(container)).toEqual(sentences(t, 'content-reach-members'));
    expect(entriesIn(container)).toEqual(entryLines(t));
    expect(leftOutIn(container)).toEqual(leftOutLines(t));
  });

  it.each(LANGUAGES)('names anyone on the internet as a reader of a preview lesson in a public course, and members otherwise (%s)', (language, t) => {
    languagePreference.save(language);
    const preview = renderCard(publicPreviewLessonContentProposal);
    expect(sentencesIn(preview.container)).toEqual(sentences(t, 'content-reach-public'));
    preview.unmount();
    expect(sentencesIn(renderCard(lessonContentProposal).container)).not.toContainEqual(['content-reach-public', t.courseContentSentence['content-reach-public']]);
  });

  it.each(LANGUAGES)('names every signed-in member as a reader of a preview lesson that no public course holds (%s)', (language, t) => {
    languagePreference.save(language);
    const signedIn = { ...lessonContentProposal, effect: { ...lessonContentProposal.effect, isPreview: { before: true, after: true } } };
    expect(sentencesIn(renderCard(signedIn).container)).toEqual(sentences(t, 'content-reach-signed-in'));
  });

  it('puts the address, its site and its written host each in its own bidirectional run', () => {
    const url = 'https://Studio.Example/kiln';
    const link = { type: 'link', url };
    renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [link] },
      effect: { ...lessonContentProposal.effect, contents: { before: [], after: [link] } },
    });
    const address = screen.getByTestId('proposal-lesson-content-address');
    expect(normalized(address.textContent)).toBe(normalized(en.changeProposals.courseContentAddress({ address: url, site: 'studio.example', written: 'Studio.Example' })));
    expect(Array.from(address.querySelectorAll('bdi'), (element) => element.textContent)).toEqual([url, 'studio.example', 'Studio.Example']);
    expect(Array.from(address.querySelectorAll('bdi'), (element) => element.children.length)).toEqual([0, 0, 0]);
  });

  it('keeps the spaces of the name or address of a kept and a left-out block', () => {
    const chart = { type: 'pdf', name: 'Glaze  chart', pdfUrl: 'https://files.studio.example/glaze.pdf' };
    const video = { type: 'video', storageKey: 'studio/clay  intro.mp4' };
    const { container } = renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [{ kept: 0 }] },
      effect: { ...lessonContentProposal.effect, contents: { before: [chart, video], after: [chart] } },
    });
    const kept = within(container).getByTestId('proposal-lesson-content-entries').children[0];
    const leftOut = within(container).getByTestId('proposal-lesson-content-left-out').children[1];
    for (const [line, detail] of [[kept, 'Glaze  chart'], [leftOut, 'studio/clay  intro.mp4']] as const) {
      if (line === undefined) throw new Error('missing block line');
      expect(line.querySelector('bdi')?.textContent).toBe(detail);
      expect(getComputedStyle(line).whiteSpace).toBe('pre-wrap');
      expect(getComputedStyle(line).overflowWrap).toBe('anywhere');
    }
  });

  it('shows the text view above the source as text that wraps anywhere, and renders no link, image or frame', () => {
    const withMarkup = {
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [{ type: 'html', html: '<p>a  b</p>\n<img src="https://studio.example/x.png">\n<iframe src="https://studio.example"></iframe>' }, { kept: 0 }] },
      effect: {
        ...lessonContentProposal.effect,
        contents: {
          before: [{ type: 'video', storageKey: 'studio/clay-intro.mp4' }],
          after: [{ type: 'html', html: '<p>a  b</p>\n<img src="https://studio.example/x.png">\n<iframe src="https://studio.example"></iframe>' }, { type: 'video', storageKey: 'studio/clay-intro.mp4' }],
        },
      },
      lessonHtmlTexts: [{ entry: 1, text: { available: false as const } }],
    };
    const table = tableProposal();
    for (const proposal of [lessonContentProposal, withMarkup, table]) {
      const { container, unmount } = renderCard(proposal);
      expect(container.querySelectorAll('iframe, img, a[href], video, embed, object')).toHaveLength(0);
      unmount();
    }
    const card = renderCard(lessonContentProposal);
    const text = screen.getByTestId('proposal-lesson-content-text');
    expect(text.textContent).toBe(TEXT.join('\n'));
    expect(text.children).toHaveLength(0);
    expect(getComputedStyle(text).whiteSpace).toBe('pre-wrap');
    expect(getComputedStyle(text).overflowWrap).toBe('anywhere');
    expect(text.compareDocumentPosition(screen.getByTestId('proposal-lesson-content-source')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    card.unmount();
    renderCard(withMarkup);
    expect(screen.queryByTestId('proposal-lesson-content-text')).toBeNull();
    expect(screen.getByTestId('proposal-lesson-content-text-unavailable').textContent).toBe(en.changeProposals.courseContentTextUnavailable);
    const source = screen.getByTestId('proposal-lesson-content-source');
    expect(source.textContent).toBe('<p>a  b</p>\n<img src="https://studio.example/x.png">\n<iframe src="https://studio.example"></iframe>');
    expect(source.children).toHaveLength(0);
    expect(getComputedStyle(source).whiteSpace).toBe('pre-wrap');
    expect(getComputedStyle(source).overflowWrap).toBe('anywhere');
  });

  it.each(LANGUAGES)('shows the sentence that the text view is not available, the source and unnumbered addresses when the answer carries no view (%s)', (language, t) => {
    languagePreference.save(language);
    const withoutViews: ChangeProposalOwnerView = { ...lessonContentProposal };
    delete withoutViews.lessonHtmlTexts;
    const { container } = renderCard(withoutViews);
    const [first] = entriesIn(container);
    expect(first).toEqual([
      t.courseContentNew({ position: 1, kind: t.courseContentKind.html }), t.courseContentTextUnavailable, SOURCE.join(' '), t.courseContentLinks,
      site(t, 'https://studio.example/wedging?step=1&lang=en', 'studio.example'),
    ].map(normalized));
    expect(screen.queryByTestId('proposal-lesson-content-text')).toBeNull();
  });

  it('shows an element the source spells with character references as the literal tag text, inside the text view element alone', () => {
    const tagged = TABLE.find(({ label }) => label === 'an element spelled with character references');
    if (tagged === undefined || tagged.lines === null) throw new Error('the shared table holds an element spelled with character references');
    const blocks = [{ type: 'html', html: tagged.html }];
    const { container } = renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: blocks },
      effect: { ...lessonContentProposal.effect, contents: { before: [], after: blocks } },
      lessonHtmlTexts: [{ entry: 1, text: tagged.view }],
    });
    const text = screen.getByTestId('proposal-lesson-content-text');
    expect(text.textContent).toBe('<b>bold</b> and <a href="https://acme.example/">');
    expect(text.children).toHaveLength(0);
    expect(container.querySelectorAll('b, iframe, img, a[href], video, embed, object')).toHaveLength(0);
    expect(screen.getByTestId('proposal-lesson-content-source').textContent).toBe(tagged.html);
  });

  it('shows a hidden character of new source as visible text', () => {
    const html = '<p>a\u202eb</p>';
    renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [{ type: 'html', html }] },
      effect: { ...lessonContentProposal.effect, contents: { before: [], after: [{ type: 'html', html }] } },
    });
    expect(screen.getByTestId('proposal-lesson-content-source').textContent).toBe('<p>a[U+202E]b</p>');
  });

  it('shows an escape character and a direction override of a received text view as visible text', () => {
    const html = '<p>a\u001b[2Jb\u202ec</p>';
    renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [{ type: 'html', html }] },
      effect: { ...lessonContentProposal.effect, contents: { before: [], after: [{ type: 'html', html }] } },
      lessonHtmlTexts: [{ entry: 1, text: { available: true, lines: [[{ kind: 'text', text: 'a\u001b[2Jb\u202ec' }]], addresses: [] } }],
    });
    const text = screen.getByTestId('proposal-lesson-content-text');
    expect(text.textContent).toBe('a[U+001B][2Jb[U+202E]c');
    expect(text.textContent).not.toMatch(/[\u001b\u202e]/u);
    expect(screen.getByTestId('proposal-lesson-content-source').textContent).toBe('<p>a[U+001B][2Jb[U+202E]c</p>');
  });

  it.each(LANGUAGES)('shows the text view of every case of the shared table, with its addresses numbered (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(tableProposal());
    const entries = Array.from(within(container).getByTestId('proposal-lesson-content-entries').children);
    expect(entries).toHaveLength(TABLE.length);
    for (const [index, { label, html, lines, addresses }] of TABLE.entries()) {
      const entry = entries[index];
      if (!(entry instanceof HTMLElement)) throw new Error(`no entry for ${label}`);
      const view = within(entry);
      expect(view.getByTestId('proposal-lesson-content-source').textContent, label).toBe(html.split('\n').map(visibleUntrustedText).join('\n'));
      if (lines === null) {
        expect(view.queryByTestId('proposal-lesson-content-text'), label).toBeNull();
        expect(view.getByTestId('proposal-lesson-content-text-unavailable').textContent, label).toBe(t.courseContentTextUnavailable);
        expect(view.queryAllByTestId('proposal-lesson-content-address').filter((line) => /^\[\d+\]/u.test(normalized(line.textContent))), label).toEqual([]);
        continue;
      }
      const expected = lines(t.courseContentTextMarker).map(visibleUntrustedText);
      if (expected.length === 0) expect(view.getByTestId('proposal-lesson-content-text-empty').textContent, label).toBe(t.courseContentTextEmpty);
      else expect(view.getByTestId('proposal-lesson-content-text').textContent, label).toBe(expected.join('\n'));
      expect(view.queryAllByTestId('proposal-lesson-content-address').map((line) => normalized(line.textContent)), label)
        .toEqual(addresses.map((address, at) => normalized(`[${String(at + 1)}] ${site(t, address, new URL(address).hostname)}`)));
    }
  });

  it('states only that nothing changes when the proposed content equals the current one', () => {
    const { container } = renderCard({
      ...lessonContentProposal,
      input: { id: 'lesson-studio-clay', contents: [{ kept: 0 }] },
      effect: { ...lessonContentProposal.effect, contents: { before: [{ type: 'link', url: 'https://studio.example/kiln' }], after: [{ type: 'link', url: 'https://studio.example/kiln' }] } },
    });
    expect(sentencesIn(container)).toEqual([['content-unchanged', en.changeProposals.courseContentSentence['content-unchanged']]]);
    expect(within(container).getByTestId('proposal-lesson-content-entries').children).toHaveLength(0);
    expect(within(container).queryByTestId('proposal-lesson-content-left-out')).toBeNull();
  });

  it.each(LANGUAGES)('lists the stored fields literally when the change cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard({ ...lessonContentProposal, effect: { ...lessonContentProposal.effect, isPreview: { before: false, after: true } } });
    expect(screen.queryByTestId('proposal-lesson-content')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(normalized(t.courseContentUnreadable));
  });
});

describe('the lesson content confirmation', () => {
  it.each(LANGUAGES)('leads with the approval sentence and shows the same review (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={lessonContentProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(summary.firstElementChild?.textContent ?? null)).toBe(t.approveCourseStructure);
    expect(sentencesIn(summary)).toEqual(sentences(t, 'content-reach-members'));
    expect(entriesIn(summary)).toEqual(entryLines(t));
    expect(leftOutIn(summary)).toEqual(leftOutLines(t));
  });
});

describe('a group with a lesson rename and a lesson content change', () => {
  it.each(LANGUAGES)('shows the content review on the group item and in the confirmation step (%s)', (language, t) => {
    languagePreference.save(language);
    const references = groupReferences(lessonContentGroupProposals);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={lessonContentGroupProposals} references={references} live />
        <GroupCourseSentences items={lessonContentGroupProposals} references={references} />
      </LanguageProvider>,
    );
    const item = screen.getByTestId('proposal-group-item-proposal-clay-content');
    expect(sentencesIn(item)).toEqual(sentences(t, 'content-reach-members'));
    const step = screen.getByTestId('proposal-approve-course-proposal-clay-content');
    expect(normalized(step.firstElementChild?.textContent ?? null)).toBe(normalized(t.groupStep({ position: 2, operation: t.operation['lesson.update-content'] })));
    expect(entriesIn(step)).toEqual(entryLines(t));
    expect(leftOutIn(step)).toEqual(leftOutLines(t));
  });
});

describe('a lesson content change whose target does not match its input', () => {
  const TARGETS = [
    ['a target that names another lesson', { kind: 'lesson', id: 'lesson-studio-other' }],
    ['a target of another kind', { kind: 'module', id: 'lesson-studio-clay' }],
  ] as const;

  it.each(TARGETS)('lists the stored fields with no numbered review on the card and in the confirmation (%s)', (_case, target) => {
    const proposal = { ...lessonContentProposal, target };
    const card = renderCard(proposal);
    expect(screen.queryByTestId('proposal-lesson-content')).toBeNull();
    expect(screen.getByTestId('proposal-structure-unreadable')).toBeTruthy();
    card.unmount();
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={proposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(within(summary).queryByTestId('proposal-lesson-content')).toBeNull();
    expect(normalized(summary.textContent)).not.toContain(en.changeProposals.approveCourseStructure);
    expect(within(summary).getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });

  it('lists the stored fields with no numbered review when the rows receive no target', () => {
    const { id, operation, input, effect } = lessonContentProposal;
    const withoutTarget = { id, operation, input, effect };
    renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={withoutTarget} pendingProposalId={withoutTarget.id} labelComponent="h3" /></LanguageProvider>);
    expect(screen.queryByTestId('proposal-lesson-content')).toBeNull();
    expect(screen.getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });

  it.each(TARGETS)('lists the stored fields with no numbered review on the group item and in the confirmation step (%s)', (_case, target) => {
    const items = lessonContentGroupProposals.map((item) => (item.id === 'proposal-clay-content' ? { ...item, target } : item));
    const references = groupReferences(items);
    renderWithProviders(
      <LanguageProvider>
        <GroupItems items={items} references={references} live />
        <GroupCourseSentences items={items} references={references} />
      </LanguageProvider>,
    );
    const item = screen.getByTestId('proposal-group-item-proposal-clay-content');
    expect(within(item).queryByTestId('proposal-lesson-content')).toBeNull();
    expect(within(item).getByTestId('proposal-structure-unreadable')).toBeTruthy();
    const step = screen.getByTestId('proposal-approve-course-proposal-clay-content');
    expect(within(step).queryByTestId('proposal-lesson-content')).toBeNull();
    expect(within(step).getByTestId('proposal-structure-unreadable')).toBeTruthy();
  });
});
