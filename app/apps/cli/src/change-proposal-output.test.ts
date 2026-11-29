import { describe, expect, it } from 'vitest';

import type { CourseReachSentence } from '#core/domain/index.js';

import {
  changeProposalAppliedLine,
  changeProposalCourseReachLines,
  changeProposalCourseReviewLines,
  changeProposalGroupReachLines,
  changeProposalGroupReachSummary,
  changeProposalSenderLines,
  courseReachSentenceText,
  effectOutsideSenderReview,
} from './change-proposal-output.js';

describe('changeProposalAppliedLine', () => {
  it.each([
    ['price.create', 'price-1', 'applied: price price-1'],
    ['price.deactivate', 'price-1', 'applied: price price-1'],
    ['product.create', 'product-1', 'applied: product product-1'],
    ['stock.adjust', 'product-1', 'applied: product product-1'],
    ['sales-link.update', 'link-1', 'applied: sales link link-1'],
    ['settings.update', null, 'applied: settings'],
    ['image.attach', 'image-1', 'applied: image-1'],
    ['product.update', null, 'applied'],
    ['course.create', 'course-1', 'applied: course course-1'],
    ['course.update', 'course-1', 'applied: course course-1'],
    ['course.archive', 'course-1', 'applied: course course-1'],
    ['course.restore', 'course-1', 'applied: course course-1'],
  ] as const)('labels the resource %s applied as it is', (operation, appliedResourceId, line) => {
    expect(changeProposalAppliedLine(operation, appliedResourceId)).toBe(line);
  });

  it('prints control, direction and backslash characters of an applied id as visible escapes', () => {
    expect(changeProposalAppliedLine('course.create', 'course\u001b[2J\u202e\\1')).toBe(String.raw`applied: course course\u001b[2J\u202e\\1`);
    expect(changeProposalAppliedLine('course.update', 'course-\\u202e')).toBe(String.raw`applied: course course-\\u202e`);
    expect(changeProposalAppliedLine('image.attach', 'image\u2028-1')).toBe(String.raw`applied: image\u2028-1`);
  });
});

const sender = {
  name: 'Studio Parcels', company: null, email: 'parcels@studio.example.org', phone: '600100200',
  street: 'Main', buildingNumber: '12/4', city: 'Warsaw', postCode: '00-950',
};

describe('changeProposalSenderLines', () => {
  it('prints all eight sender fields, now and after approval, each marked', () => {
    expect(changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: { ...sender, phone: '600100300' } },
      effect: { senderDigest: { before: 'a', after: 'b' }, senderPhone: { before: '600100200', after: '600100300' } },
    })).toEqual([
      'InPost sender (now -> after approval):',
      '  name: "Studio Parcels" -> "Studio Parcels" (unchanged)',
      '  company: (no company) -> (no company) (unchanged)',
      '  e-mail: "parcels@studio.example.org" -> "parcels@studio.example.org" (unchanged)',
      '  phone: "600100200" -> "600100300" (changed)',
      '  street: "Main" -> "Main" (unchanged)',
      '  building number: "12/4" -> "12/4" (unchanged)',
      '  city: "Warsaw" -> "Warsaw" (unchanged)',
      '  post code: "00-950" -> "00-950" (unchanged)',
    ]);
  });

  it('prints a removal as removed fields and an unreadable stored sender in words', () => {
    const removal = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: null },
      effect: { senderState: { before: 'readable', after: 'absent' }, senderName: { before: 'Studio Parcels', after: null } },
    });
    expect(removal).toContain('  name: "Studio Parcels" -> (empty) (removed)');
    const replaced = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender },
      effect: { senderState: { before: 'unreadable', after: 'readable' }, senderName: { before: null, after: 'Studio Parcels' } },
    });
    expect(replaced).toContain('  the stored sender could not be read when this was proposed; approving replaces it');
    expect(replaced).toContain('  name: (could not be read) -> "Studio Parcels" (replaced)');
    expect(replaced).toContain('  company: (could not be read) -> (no company) (replaced)');
  });

  it('prints a stored value with control, bidirectional and line separator characters as visible escapes, and has no review for another operation', () => {
    const lines = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender },
      effect: { senderStreet: { before: 'Main\u001b[2J\u0085\u202eNorth\u2028Side\\', after: 'Main' } },
    });
    expect(lines).toContain('  street: "Main\\u{1b}[2J\\u{85}\\u{202e}North\\u{2028}Side\\\\" -> "Main" (changed)');
    expect((lines ?? []).join('\n')).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2028\u2029]/u);
    expect(changeProposalSenderLines({ operation: 'settings.update', status: 'pending', input: {}, effect: {} })).toBeNull();
  });

  it('escapes a double quote inside a value, so two changes that differ in where a quoted arrow sits print different lines', () => {
    const streetLine = (before: string, after: string) => (changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: { ...sender, street: after } },
      effect: { senderStreet: { before, after } },
    }) ?? []).find((line) => line.startsWith('  street: '));
    const first = streetLine('Main" -> "North', 'Side');
    const second = streetLine('Main', 'North" -> "Side');
    expect(first).toBe('  street: "Main\\" -> \\"North" -> "Side" (changed)');
    expect(second).toBe('  street: "Main" -> "North\\" -> \\"Side" (changed)');
    expect(first).not.toBe(second);
  });

  it('says that approving replaces an unreadable sender only while the proposal is pending', () => {
    const unreadable = (status: string) => changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status,
      input: { sender },
      effect: { senderState: { before: 'unreadable', after: 'readable' }, senderName: { before: null, after: 'Studio Parcels' } },
    });
    expect(unreadable('pending')).toContain('  the stored sender could not be read when this was proposed; approving replaces it');
    for (const status of ['applied', 'rejected', 'stale', 'expired']) {
      expect(unreadable(status), status).toContain('  the stored sender could not be read when this was proposed');
      expect((unreadable(status) ?? []).join('\n'), status).not.toContain('approving replaces it');
    }
  });

  it('keeps every effect field outside the sender review', () => {
    expect(effectOutsideSenderReview({ senderPhone: { before: '1', after: '2' }, senderDigest: { before: 'a', after: 'b' }, giftWrap: { before: false, after: true } }))
      .toEqual({ giftWrap: { before: false, after: true } });
  });
});

describe('changeProposalCourseReviewLines', () => {
  const created = {
    exists: { before: false, after: true }, name: { before: null, after: 'Field course' }, description: { before: null, after: '' },
    publiclyVisible: { before: null, after: false }, archived: { before: null, after: false }, moduleOrder: { before: null, after: [] },
  };

  it('prints a new course by its name, says it is private and empty while pending, and leaves nothing to the generic lines', () => {
    expect(changeProposalCourseReviewLines({ operation: 'course.create', status: 'pending', input: { name: 'Field course' }, effect: created })).toEqual({
      lines: ['new course: "Field course"', '  private, not archived, without modules or lessons and not on the public course list; staff see it at once, and a signed-in member of the workspace who has its id can read its name'],
      rest: {},
    });
    expect(changeProposalCourseReviewLines({ operation: 'course.create', status: 'applied', input: { name: 'Field course' }, effect: created }))
      .toEqual({ lines: ['new course: "Field course"'], rest: {} });
  });

  it('leaves a field that is not private and empty to the generic lines and never says the course is private', () => {
    const visible = { ...created, publiclyVisible: { before: null, after: true } };
    const review = changeProposalCourseReviewLines({ operation: 'course.create', status: 'pending', input: { name: 'Field course' }, effect: visible });
    expect(review?.lines).toEqual(['new course: "Field course"']);
    expect(Object.keys(review?.rest ?? {})).toEqual(['description', 'publiclyVisible', 'archived', 'moduleOrder']);
  });

  it('prints control, direction and quote characters of a stored name as visible escapes', () => {
    const review = changeProposalCourseReviewLines({
      operation: 'course.update', status: 'pending', input: { id: 'course-1', name: 'B' },
      effect: { name: { before: 'A\u001b[2J"\\', after: 'B\u2028' } }, targetCourse: { publiclyVisible: false, archived: false },
    });
    expect(review?.lines).toEqual([String.raw`course name (now -> after approval): "A\u001b[2J\"\\" -> "B\u2028"`]);
  });

  it('names the public page of a renamed public course only while pending', () => {
    const rename = { operation: 'course.update', input: { id: 'course-1', name: 'B' }, effect: { name: { before: 'A', after: 'B' } }, targetCourse: { publiclyVisible: true, archived: false } };
    expect(changeProposalCourseReviewLines({ ...rename, status: 'pending' })?.lines).toEqual([
      'course name (now -> after approval): "A" -> "B"', '  the course is public, so its public page shows the new name',
    ]);
    expect(changeProposalCourseReviewLines({ ...rename, status: 'applied' })?.lines).toEqual(['course name (now -> after approval): "A" -> "B"']);
    expect(changeProposalCourseReviewLines({ ...rename, operation: 'product.update', status: 'pending' })).toBeNull();
  });

  it('names the public page from the reach the rename recorded, only for a course public and not archived, and leaves no audience line to an earlier rename of a group', () => {
    const recorded = (publiclyVisible: boolean, archived: boolean) => ({
      operation: 'course.update', status: 'pending' as const, input: { id: 'course-1', name: 'B' },
      effect: { name: { before: 'A', after: 'B' }, publiclyVisible: { before: publiclyVisible, after: publiclyVisible }, archived: { before: archived, after: archived } },
    });
    expect(changeProposalCourseReviewLines(recorded(true, false))).toEqual({
      lines: ['course name (now -> after approval): "A" -> "B"', '  the course is public, so its public page shows the new name'],
      rest: {},
    });
    expect(changeProposalCourseReviewLines(recorded(true, true))?.lines).toEqual(['course name (now -> after approval): "A" -> "B"']);
    expect(changeProposalCourseReviewLines({ ...recorded(true, false), targetCourse: { publiclyVisible: true, archived: false } })?.lines).toEqual([
      'course name (now -> after approval): "A" -> "B"', '  the course is public, so its public page shows the new name',
    ]);
    expect(changeProposalCourseReviewLines(recorded(true, false), false)?.lines).toEqual(['course name (now -> after approval): "A" -> "B"']);
    expect(changeProposalCourseReviewLines({ ...recorded(false, false), effect: { name: { before: 'A', after: 'B' } } })?.lines[1])
      .toBe('  if the course is public and not archived when this is approved, its public page shows the new name');
  });

  it('claims no public page once the live course left the recorded reach, says approving changes nothing, also for an earlier rename of a group', () => {
    const changed = {
      operation: 'course.update', status: 'pending' as const, input: { id: 'course-1', name: 'B' },
      effect: { name: { before: 'A', after: 'B' }, publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } },
      targetCourse: { publiclyVisible: true, archived: true },
    };
    const lines = [
      'course name (now -> after approval): "A" -> "B"',
      '  the course was made public or private, or archived or restored, after this was proposed, so approving it changes nothing',
    ];
    expect(changeProposalCourseReviewLines(changed)).toEqual({ lines, rest: {} });
    expect(changeProposalCourseReviewLines(changed, false)?.lines).toEqual(lines);
    expect(changeProposalCourseReviewLines({ ...changed, status: 'stale' })?.lines).toEqual([lines[0]]);
  });
});

const lesson = (id: string, title: string | null) => ({ id, title });

const address = { address: 'https://b\u00FCcher.example/kurs', host: 'b\u00FCcher.example', asciiHost: 'xn--bcher-kva.example' };

describe('courseReachSentenceText', () => {
  const check = 'If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.';
  const lessonRule = 'Its lessons open only through a grant (a preview lesson opens to every signed-in member), and a signed-in member of this workspace who has its address can still see its name and outline.';
  it.each([
    [{ kind: 'renamed', before: 'A', after: 'B', publicPage: true }, 'The course name changes from "A" to "B", and its public page shows the new name.'],
    [{ kind: 'renamed', before: 'A', after: 'B', publicPage: false }, 'The course name changes from "A" to "B".'],
    [{ kind: 'page-opens', modules: [lesson('module-1', 'Basics')], previewLessons: [lesson('lesson-1', 'Taste')] },
      `The course page becomes open to anyone on the internet: its name, description, cover and outline with the module "Basics", and the preview lesson "Taste" with its content as it is when you approve. ${check}`],
    [{ kind: 'page-opens', modules: [lesson('module-1', 'Basics'), lesson('module-2', 'More')], previewLessons: [lesson('lesson-1', 'Taste'), lesson('lesson-2', 'Second')] },
      `The course page becomes open to anyone on the internet: its name, description, cover and outline with the modules "Basics", "More", and the preview lessons "Taste", "Second" with their content as they are when you approve. ${check}`],
    [{ kind: 'page-opens', modules: [], previewLessons: [] },
      `The course page becomes open to anyone on the internet: its name, description, cover and an outline with no modules yet. No preview lesson opens with it. ${check}`],
    [{ kind: 'previews-already-open', lessons: [lesson('lesson-1', null)] }, 'The preview lesson something that no longer exists (lesson-1) is already open to anyone through another public course.'],
    [{ kind: 'page-closes', previewLessons: [] }, 'The course page closes: it leaves the public course list and visitors can no longer open it.'],
    [{ kind: 'page-closes', previewLessons: [lesson('lesson-1', 'Taste')] },
      'The course page closes: it leaves the public course list, visitors can no longer open it, and the preview lesson "Taste" stops being open to anyone on the internet.'],
    [{ kind: 'previews-stay-open', lessons: [lesson('lesson-1', 'Taste'), lesson('lesson-2', 'Second')] }, 'The preview lessons "Taste", "Second" stay open to anyone through another public course.'],
    [{ kind: 'no-page', archived: true }, 'Visitors see no change: the course is archived, so it has no public page.'],
    [{ kind: 'no-page', archived: false }, 'Visitors see no change: the course is not public, so it has no public page.'],
    [{ kind: 'page-when-restored', opens: true }, 'If the course is restored later, its public page opens.'],
    [{ kind: 'page-when-restored', opens: false }, 'If the course is restored later, it stays without a public page.'],
    [{ kind: 'sales-address-active', address },
      'Visitors who press the offer link on its public page are sent to "https://b\u00FCcher.example/kurs" (site b\u00FCcher.example, written in ASCII as xn--bcher-kva.example); the page shows that link only while it offers no product of the shop.'],
    [{ kind: 'sales-address-unused', address: { address: 'https://acme.example.test/', host: 'acme.example.test', asciiHost: null } },
      'The sales address becomes "https://acme.example.test/" (site acme.example.test), but no page shows its offer link now: the course has no public page.'],
    [{ kind: 'sales-address-removed', pageShown: true }, 'The offer link leaves the public page; while the page offers no product of the shop, it says the course is not on sale.'],
    [{ kind: 'sales-address-removed', pageShown: false }, 'The sales address is removed; visitors see no change now: the course has no public page.'],
    [{ kind: 'member-access-unchanged' }, 'Member access does not change.'],
    [{ kind: 'members-without-page', archived: true }, `It is on no course list, neither the public one nor those of members. ${lessonRule}`],
    [{ kind: 'members-without-page', archived: false }, `It is not on the public course list. ${lessonRule}`],
    [{ kind: 'members-list-leaves' }, 'Members no longer see it in their course lists.'],
    [{ kind: 'members-list-returns' }, 'Members who can open one of its lessons through a product they hold see it in their course list again.'],
  ] satisfies Array<[CourseReachSentence, string]>)('renders %j', (sentence, text) => {
    expect(courseReachSentenceText(sentence)).toBe(text);
    expect(text).not.toMatch(/nobody|no one/iu);
  });

  it('prints control and direction characters of a stored name or address as visible escapes', () => {
    expect(courseReachSentenceText({ kind: 'previews-stay-open', lessons: [lesson('lesson-1', 'Taste\u001b[2J\u202e')] })).toContain(String.raw`"Taste\u001b[2J\u202e"`);
    expect(courseReachSentenceText({ kind: 'sales-address-active', address: { address: 'https://acme.example.test/\u202e', host: 'acme.example.test', asciiHost: null } }))
      .toContain(String.raw`"https://acme.example.test/\u202e"`);
  });
});

describe('changeProposalCourseReachLines', () => {
  const visibility = {
    id: 'proposal-1',
    operation: 'course.update',
    status: 'pending' as const,
    input: { id: 'course-1', publiclyVisible: true },
    effect: {
      publiclyVisible: { before: false, after: true },
      archived: { before: false, after: false },
      salesUrl: { before: null, after: null },
      placedModuleIds: { before: ['module-1'], after: ['module-1'] },
      previewLessonIds: { before: ['lesson-1'], after: ['lesson-1'] },
      previewsOpenElsewhere: { before: [], after: [] },
    },
    accessLabels: { courses: [], modules: [{ id: 'module-1', title: 'Basics' }], lessons: [{ id: 'lesson-1', title: 'Taste' }] },
  };

  it('prints only the changed entry as a change, then the sentences with the labels read for the owner, and leaves nothing to the generic rows', () => {
    expect(changeProposalCourseReachLines(visibility)).toEqual({
      lines: [
        'course (now -> after approval):',
        '  publicly visible: no -> yes',
        'once you approve:',
        '  The course page becomes open to anyone on the internet: its name, description, cover and outline with the module "Basics", and the preview lesson "Taste" with its content as it is when you approve. If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.',
        '  Member access does not change.',
      ],
      rest: {},
    });
  });

  it('heads the sentences of a decided proposal as what the review stated', () => {
    expect(changeProposalCourseReachLines({ ...visibility, status: 'applied' })?.lines[2]).toBe('what the review stated:');
  });

  it('has no reach review for a name-only rename, which keeps its own lines', () => {
    expect(changeProposalCourseReachLines({ ...visibility, input: { id: 'course-1', name: 'B' }, effect: { name: { before: 'A', after: 'B' } } })).toBeNull();
  });

  it('prints the final state of a shared preview for a group that closes both courses that held it', () => {
    const closing = (id: string, courseId: string, other: string) => ({
      id, operation: 'course.update', input: { id: courseId, publiclyVisible: false }, target: { kind: 'course', id: courseId },
      effect: {
        publiclyVisible: { before: true, after: false }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
        placedModuleIds: { before: [], after: [] }, previewLessonIds: { before: ['lesson-1'], after: ['lesson-1'] },
        previewsOpenElsewhere: { before: [{ lessonId: 'lesson-1', courseId: other }], after: [{ lessonId: 'lesson-1', courseId: other }] },
      },
      accessLabels: { courses: [], modules: [], lessons: [{ id: 'lesson-1', title: 'Taste' }] },
    });
    const summary = changeProposalGroupReachSummary([closing('item-1', 'course-1', 'course-2'), closing('item-2', 'course-2', 'course-1')]);
    expect(changeProposalGroupReachLines(summary)).toEqual([
      'After the whole group, the preview lesson "Taste", shared by courses this group changes, is no longer open to anyone on the internet.',
    ]);
    expect(changeProposalGroupReachLines(changeProposalGroupReachSummary([closing('item-1', 'course-1', 'course-2')]))).toEqual([]);
    const held = { ...closing('item-2', 'course-2', 'course-1'), effect: { ...closing('item-2', 'course-2', 'course-1').effect, previewsOpenElsewhere: {
      before: [{ lessonId: 'lesson-1', courseId: 'course-1' }, { lessonId: 'lesson-1', courseId: 'course-3' }],
      after: [{ lessonId: 'lesson-1', courseId: 'course-1' }, { lessonId: 'lesson-1', courseId: 'course-3' }],
    } } };
    expect(changeProposalGroupReachLines(changeProposalGroupReachSummary([closing('item-1', 'course-1', 'course-2'), held]))).toEqual([
      'After the whole group, the preview lesson "Taste", shared by courses this group changes, stays open to anyone through a public course.',
    ]);
  });
});
