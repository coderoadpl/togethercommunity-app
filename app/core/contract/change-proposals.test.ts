import { describe, expect, it } from 'vitest';

import { LESSON_HTML_TEXT_LIMITS } from '#core/domain/index.js';

import {
  changeProposalApproveOutputSchema,
  changeProposalGroupOutputSchema,
  changeProposalReceiptOutputSchema,
  changeProposalRejectOutputSchema,
  changeProposalShowOutputSchema,
  changeProposalsListOutputSchema,
} from './change-proposals.js';

const CREATED = '2026-03-01T10:00:00.000Z';
const NOTES = 'https://acme.example/notes';

const READABLE = {
  available: true,
  lines: [[{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }], [{ kind: 'marker', marker: 'horizontal-rule' }], []],
  addresses: [NOTES],
};

const ownerView = (overrides: Record<string, unknown> = {}) => ({
  id: 'proposal-1', groupId: null, groupTitle: null, groupPosition: null, operation: 'lesson.update-content',
  target: { kind: 'lesson', id: 'lesson-clay' }, targetLabel: 'Clay', targetPrice: null,
  input: { id: 'lesson-clay', contents: [{ type: 'html', html: `<p>Read <a href="${NOTES}">the notes</a></p><hr>` }] },
  effect: { contents: { before: [], after: [{ type: 'html', html: `<p>Read <a href="${NOTES}">the notes</a></p><hr>` }] } },
  status: 'pending',
  proposedBy: {
    keyId: 'key-1', keyName: 'Course agent', keyState: 'active', issuerUserId: 'user-owner',
    issuerEmail: 'owner@example.test', issuerIsVerifiedOwner: true, issuerIsFormerTeamMember: false,
  },
  createdAt: CREATED, expiresAt: '2026-03-31T10:00:00.000Z', decidedByUserId: null, decidedByEmail: null, decidedByIsFormerTeamMember: false,
  decidedAt: null, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
  lessonHtmlTexts: [{ entry: 1, text: READABLE }, { entry: 2, text: { available: false } }],
  ...overrides,
});

const listOf = (lessonHtmlTexts: unknown) => changeProposalsListOutputSchema.safeParse({
  proposals: [ownerView({ lessonHtmlTexts })], nextCursor: null, hasMore: false,
});

const withLines = (lines: unknown, addresses: unknown = [NOTES]) => [{ entry: 1, text: { available: true, lines, addresses } }];

describe('the text views of an owner read', () => {
  it('carries the text views in the list, the detail, the decision answers and the group items', () => {
    const view = ownerView();
    expect(changeProposalsListOutputSchema.parse({ proposals: [view], nextCursor: null, hasMore: false }).proposals[0]?.lessonHtmlTexts)
      .toEqual(view.lessonHtmlTexts);
    const detail = { ...view, events: [] };
    expect(changeProposalShowOutputSchema.parse({ proposal: detail }).proposal.lessonHtmlTexts).toEqual(view.lessonHtmlTexts);
    expect(changeProposalApproveOutputSchema.parse({ proposal: view }).proposal.lessonHtmlTexts).toEqual(view.lessonHtmlTexts);
    expect(changeProposalRejectOutputSchema.parse({ proposal: view }).proposal.lessonHtmlTexts).toEqual(view.lessonHtmlTexts);
    const group = {
      id: 'group-1', title: 'Clay lessons', status: 'open', proposedBy: view.proposedBy, createdAt: CREATED, expiresAt: view.expiresAt,
      items: [detail],
    };
    expect(changeProposalGroupOutputSchema.parse({ group }).group.items[0]?.lessonHtmlTexts).toEqual(view.lessonHtmlTexts);
  });

  it('reads an owner view without text views, as every other operation answers it', () => {
    const other: Record<string, unknown> = ownerView({
      operation: 'product.update', target: { kind: 'product', id: 'product-mug' },
      input: { id: 'product-mug', title: 'Big mug' }, effect: { title: { before: 'Mug', after: 'Big mug' } },
    });
    delete other.lessonHtmlTexts;
    const parsed = changeProposalsListOutputSchema.parse({ proposals: [other], nextCursor: null, hasMore: false });
    expect(parsed.proposals[0]).not.toHaveProperty('lessonHtmlTexts');
    expect(listOf([]).success).toBe(true);
  });

  it('never carries text views in a key receipt', () => {
    const receipt = {
      id: 'proposal-1', groupId: null, operation: 'lesson.update-content', target: { kind: 'lesson', id: 'lesson-clay' },
      input: { id: 'lesson-clay', contents: [] }, status: 'pending', createdAt: CREATED, expiresAt: '2026-03-31T10:00:00.000Z',
      decisionNote: null, appliedResourceId: null, failureCode: null,
    };
    expect(changeProposalReceiptOutputSchema.safeParse({ proposal: receipt }).success).toBe(true);
    expect(changeProposalReceiptOutputSchema.safeParse({ proposal: { ...receipt, lessonHtmlTexts: [] } }).success).toBe(false);
  });

  it.each([
    ['an entry number below one', [{ entry: 0, text: { available: false } }]],
    ['an entry number past the entry limit', [{ entry: LESSON_HTML_TEXT_LIMITS.entries + 1, text: { available: false } }]],
    ['an entry listed twice', [{ entry: 2, text: { available: false } }, { entry: 2, text: { available: false } }]],
    ['entries out of order', [{ entry: 3, text: { available: false } }, { entry: 2, text: { available: false } }]],
    ['more views than entries', Array.from({ length: LESSON_HTML_TEXT_LIMITS.entries + 1 }, (_, index) => ({ entry: index + 1, text: { available: false } }))],
    ['an extra key on an entry', [{ entry: 1, text: { available: false }, html: '<p>Clay</p>' }]],
    ['an extra key on a view', [{ entry: 1, text: { available: false, lines: [] } }]],
    ['an address mark past the address list', withLines([[{ kind: 'address', number: 2 }]])],
    ['an address mark of zero', withLines([[{ kind: 'address', number: 0 }]])],
    ['an empty text part', withLines([[{ kind: 'text', text: '' }]])],
    ['an unknown marker', withLines([[{ kind: 'marker', marker: 'image' }]])],
    ['an unknown part', withLines([[{ kind: 'html', html: '<p>Clay</p>' }]])],
    ['an empty address', withLines([], [''])],
    ['an address longer than an address may be', withLines([], [`https://acme.example/${'a'.repeat(LESSON_HTML_TEXT_LIMITS.addressLength)}`])],
    ['more addresses than a source can hold', withLines([], Array.from({ length: LESSON_HTML_TEXT_LIMITS.addresses + 1 }, () => 'a'))],
    ['addresses longer in total than a source', withLines([], Array.from({ length: 10 }, () => 'a'.repeat(LESSON_HTML_TEXT_LIMITS.addressLength)))],
    ['more lines than a source can hold', withLines(Array.from({ length: LESSON_HTML_TEXT_LIMITS.lines + 1 }, () => []))],
    ['more parts than a source can hold', withLines(Array.from({ length: 2 }, () => Array.from({ length: LESSON_HTML_TEXT_LIMITS.parts / 2 + 1 }, () => ({ kind: 'marker', marker: 'horizontal-rule' }))))],
    ['more text than the view may hold', withLines([[{ kind: 'text', text: 'a'.repeat(LESSON_HTML_TEXT_LIMITS.textLength / 2 + 1) }], [{ kind: 'text', text: 'a'.repeat(LESSON_HTML_TEXT_LIMITS.textLength / 2) }]])],
  ])('refuses %s', (_label, lessonHtmlTexts) => {
    expect(listOf(lessonHtmlTexts).success).toBe(false);
  });

  it('takes the largest view each bound allows', () => {
    expect(listOf(Array.from({ length: LESSON_HTML_TEXT_LIMITS.entries }, (_, index) => ({ entry: index + 1, text: { available: false } }))).success).toBe(true);
    expect(listOf(withLines([[{ kind: 'text', text: 'a'.repeat(LESSON_HTML_TEXT_LIMITS.textLength) }]])).success).toBe(true);
    expect(listOf(withLines([[{ kind: 'address', number: LESSON_HTML_TEXT_LIMITS.addresses }]], Array.from({ length: LESSON_HTML_TEXT_LIMITS.addresses }, () => 'a'))).success).toBe(true);
    expect(listOf(withLines([], [`https://acme.example/${'a'.repeat(LESSON_HTML_TEXT_LIMITS.addressLength - 'https://acme.example/'.length)}`])).success).toBe(true);
  });
});
