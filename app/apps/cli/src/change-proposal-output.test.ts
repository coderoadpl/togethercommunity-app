import { describe, expect, it } from 'vitest';

import {
  visibleUntrustedText,
  type ChangeProposal,
  type CourseReachSentence,
  type CourseStructureSentence,
  type LessonHtmlText,
} from '#core/domain/index.js';
import { LESSON_HTML_TEXT_CASES } from '#core/domain/lesson-html-text-cases.js';

import {
  changeProposalAppliedLine,
  changeProposalCouponLines,
  changeProposalCouponTargetText,
  changeProposalCourseDescriptionLines,
  changeProposalCourseReachLines,
  changeProposalCourseRenameLines,
  changeProposalCourseReviewLines,
  changeProposalCourseStructureLines,
  changeProposalIdText,
  changeProposalLessonContentLines,
  changeProposalLessonFlagsLines,
  changeProposalLiteralEffectLines,
  changeProposalRenameTargetText,
  changeProposalSenderLines,
  courseReachSentenceText,
  courseStructureSentenceText,
  effectOutsideSenderReview,
} from './change-proposal-output.js';
import { terminalSafeText } from './output.js';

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
    ['lesson.create', 'lesson-1', 'applied: lesson lesson-1'],
    ['module.create', 'module-1', 'applied: module module-1'],
    ['lesson.update-content', 'lesson-1', 'applied: lesson lesson-1'],
    ['lesson.set-duration', 'lesson-1', 'applied: lesson lesson-1'],
    ['lesson.set-preview', 'lesson-1', 'applied: lesson lesson-1'],
  ] as const)('labels the resource %s applied as it is', (operation, appliedResourceId, line) => {
    expect(changeProposalAppliedLine(operation, appliedResourceId)).toBe(line);
  });

  it('prints control, direction and backslash characters of an applied id as visible escapes, and those of a renamed row as labels', () => {
    expect(changeProposalAppliedLine('course.create', 'course\u001b[2J\u202e\\1')).toBe(String.raw`applied: course course\u001b[2J\u202e\\1`);
    expect(changeProposalAppliedLine('course.update', 'course-\\u202e')).toBe(String.raw`applied: course course-\\u202e`);
    expect(changeProposalAppliedLine('image.attach', 'image\u2028-1')).toBe(String.raw`applied: image\u2028-1`);
    expect(changeProposalAppliedLine('lesson.update', 'lesson\u200B-1')).toBe('applied: lesson lesson[U+200B]-1');
    expect(changeProposalAppliedLine('module.update', 'module\u001b-1')).toBe('applied: module module[U+001B]-1');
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

  it('prints a tag character of a proposed sender value as a visible escape', () => {
    const lines = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: { ...sender, city: 'War\u{e0041}saw' } },
      effect: { senderCity: { before: 'Warsaw', after: 'War\u{e0041}saw' } },
    });
    expect(lines).toContain('  city: "Warsaw" -> "War\\u{e0041}saw" (changed)');
    expect((lines ?? []).join('\n')).not.toContain('\u{e0041}');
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
      .toEqual({ lines: ['created course: "Field course"'], rest: {} });
  });

  it('leaves a field that is not private and empty to the generic lines and never says the course is private', () => {
    const visible = { ...created, publiclyVisible: { before: null, after: true } };
    const review = changeProposalCourseReviewLines({ operation: 'course.create', status: 'pending', input: { name: 'Field course' }, effect: visible });
    expect(review?.lines).toEqual(['new course: "Field course"']);
    expect(Object.keys(review?.rest ?? {})).toEqual(['description', 'publiclyVisible', 'archived', 'moduleOrder']);
  });

  it('prints hidden characters of a stored earlier name and of a proposed name as visible labels', () => {
    const review = changeProposalCourseReviewLines({
      operation: 'course.update', status: 'pending', input: { id: 'course-1', name: 'B' },
      effect: { name: { before: 'A\u001b[2J"\\', after: 'B\u2028\u200b' } }, targetCourse: { publiclyVisible: false, archived: false },
    });
    expect(review?.lines).toEqual([String.raw`course name (now -> after approval): "A[U+001B][2J\"\\" -> "B[U+2028][U+200B]"`]);
  });

  it('names the public page of a renamed public course only while pending', () => {
    const rename = { operation: 'course.update', input: { id: 'course-1', name: 'B' }, effect: { name: { before: 'A', after: 'B' } }, targetCourse: { publiclyVisible: true, archived: false } };
    expect(changeProposalCourseReviewLines({ ...rename, status: 'pending' })?.lines).toEqual([
      'course name (now -> after approval): "A" -> "B"', '  the course is public, so its public page shows the new name',
    ]);
    expect(changeProposalCourseReviewLines({ ...rename, status: 'applied' })?.lines).toEqual(['course name (recorded before -> after the change): "A" -> "B"']);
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
    expect(changeProposalCourseReviewLines(recorded(true, false), 'renamed')?.lines).toEqual(['course name (now -> after approval): "A" -> "B"']);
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
      'course name (recorded before -> proposed): "A" -> "B"',
      '  the course was made public or private, or archived or restored, after this was proposed; in its current state, approving would not apply this rename',
    ];
    expect(changeProposalCourseReviewLines(changed)).toEqual({ lines, rest: {} });
    expect(changeProposalCourseReviewLines(changed, 'renamed')?.lines).toEqual(lines);
    expect(changeProposalCourseReviewLines(changed, 'page-changes')?.lines).toEqual(lines);
    expect(changeProposalCourseReviewLines({ ...changed, status: 'stale' })?.lines).toEqual([lines[0]]);
  });

  it('says only that a later item changes who can see the course when a later item of the group opens or closes its page', () => {
    const rename = {
      operation: 'course.update', status: 'pending' as const, input: { id: 'course-1', name: 'B' },
      effect: { name: { before: 'A', after: 'B' }, publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } },
    };
    const later = '  a later item of this group changes who can see this course';
    expect(changeProposalCourseReviewLines(rename, 'page-changes')?.lines).toEqual(['course name (now -> after approval): "A" -> "B"', later]);
    expect(changeProposalCourseReviewLines({ ...rename, status: 'applied' }, 'page-changes')?.lines).toEqual(['course name (recorded before -> after the change): "A" -> "B"']);
    expect(changeProposalCourseReviewLines({ operation: 'course.create', status: 'pending', input: { name: 'Field course' }, effect: created }, 'page-changes')?.lines)
      .toEqual(['new course: "Field course"', later]);
  });
});

const lesson = (id: string, title: string | null) => ({ id, title });

const address = { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' };

describe('courseReachSentenceText', () => {
  const check = 'If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.';
  const target = 'Where the course page links to an external offer, visitors are sent to this address.';
  it.each([
    [{ kind: 'renamed', before: 'A', after: 'B', publicPage: true }, 'The course name changes from "A" to "B", and its public page shows the new name.'],
    [{ kind: 'renamed', before: 'A', after: 'B', publicPage: false }, 'The course name changes from "A" to "B".'],
    [{ kind: 'page-opens', modules: [lesson('module-1', 'Basics')], previewLessons: [lesson('lesson-1', 'Taste')] },
      `The course page becomes open to anyone on the internet: its name, description, cover and outline with the module "Basics". The preview lesson "Taste" opens with it to anyone on the internet, with its content as it is when you approve and any edition of it marked for readers. ${check}`],
    [{ kind: 'page-opens', modules: [lesson('module-1', 'Basics'), lesson('module-2', 'More')], previewLessons: [lesson('lesson-1', 'Taste'), lesson('lesson-2', 'Second')] },
      `The course page becomes open to anyone on the internet: its name, description, cover and outline with the modules "Basics", "More". The preview lessons "Taste", "Second" open with it to anyone on the internet, with their content as they are when you approve and any edition of them marked for readers. ${check}`],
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
    [{ kind: 'sales-address-set', address },
      `The sales address is set to "https://b\u00FCcher.example/kurs" (site xn--bcher-kva.example, written as b\u00FCcher.example). ${target}`],
    [{ kind: 'sales-address-changed', before: { address: 'https://acme.example.test/old', site: 'acme.example.test', writtenHost: null }, address: { address: 'https://acme.example.test/', site: 'acme.example.test', writtenHost: null } },
      `The sales address changes from "https://acme.example.test/old" (site acme.example.test) to "https://acme.example.test/" (site acme.example.test). ${target}`],
    [{ kind: 'sales-address-changed', before: address, address: { address: 'https://acme.example.test/', site: 'acme.example.test', writtenHost: null } },
      `The sales address changes from "https://b\u00FCcher.example/kurs" (site xn--bcher-kva.example, written as b\u00FCcher.example) to "https://acme.example.test/" (site acme.example.test). ${target}`],
    [{ kind: 'sales-address-changed', before: { address: 'https://[legacy', site: null, writtenHost: null }, address: { address: 'https://acme.example.test/', site: 'acme.example.test', writtenHost: null } },
      `The sales address changes from "https://[legacy", whose destination cannot be determined, to "https://acme.example.test/" (site acme.example.test). ${target}`],
    [{ kind: 'sales-address-kept', address: { address: 'https://', site: null, writtenHost: null } },
      `The sales address stays "https://", whose destination cannot be determined. ${target}`],
    [{ kind: 'sales-address-removed', before: { address: 'https://acme.example.test/old', site: 'acme.example.test', writtenHost: null } },
      'The sales address "https://acme.example.test/old" (site acme.example.test) is removed.'],
    [{ kind: 'sales-address-removed', before: address },
      'The sales address "https://b\u00FCcher.example/kurs" (site xn--bcher-kva.example, written as b\u00FCcher.example) is removed.'],
    [{ kind: 'sales-address-removed', before: { address: 'https://[legacy', site: null, writtenHost: null } },
      'The sales address "https://[legacy", whose destination cannot be determined, is removed.'],
    [{ kind: 'member-access-unchanged' }, 'Member access does not change.'],
    [{ kind: 'members-see-outline' }, 'A signed-in member of this workspace who has its address can still see its name and outline.'],
    [{ kind: 'members-list-leaves' }, 'An archived course is not on the course list of any member.'],
    [{ kind: 'members-list-returns' },
      'A course that is not archived is on the course list of every member whose grants cover one of its modules, even one without lessons, or one of its lessons; a grant of a whole course counts only for that course.'],
  ] satisfies Array<[CourseReachSentence, string]>)('renders %j', (sentence, text) => {
    expect(courseReachSentenceText(sentence)).toBe(text);
    expect(text).not.toMatch(/nobody|no one|product/iu);
  });

  it('prints control and direction characters of a stored name or address as visible escapes', () => {
    expect(courseReachSentenceText({ kind: 'previews-stay-open', lessons: [lesson('lesson-1', 'Taste\u001b[2J\u202e')] })).toContain(String.raw`"Taste\u001b[2J\u202e"`);
    expect(courseReachSentenceText({ kind: 'sales-address-kept', address: { address: 'https://acme.example.test/\u202e', site: 'acme.example.test', writtenHost: null } }))
      .toContain(String.raw`"https://acme.example.test/\u202e"`);
    expect(courseReachSentenceText({ kind: 'sales-address-removed', before: { address: 'https://acme.example.test/\u001b[2J', site: null, writtenHost: null } }))
      .toContain(String.raw`"https://acme.example.test/\u001b[2J"`);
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
        '  The course page becomes open to anyone on the internet: its name, description, cover and outline with the module "Basics". The preview lesson "Taste" opens with it to anyone on the internet, with its content as it is when you approve and any edition of it marked for readers. If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.',
        '  Member access does not change.',
      ],
      rest: {},
    });
  });

  it('heads the sentences of a decided proposal as what the review stated', () => {
    expect(changeProposalCourseReachLines({ ...visibility, status: 'applied' })?.lines[2]).toBe('what the review stated:');
  });

  it('prints a hidden character of the old course name as a code point label beside a visibility change', () => {
    const renamed = {
      ...visibility,
      input: { id: 'course-1', name: 'Clay', publiclyVisible: true },
      effect: { ...visibility.effect, name: { before: 'Clay\u202Eyalc', after: 'Clay' } },
    };
    expect(changeProposalCourseReachLines(renamed)?.lines).toContain('  name: "Clay[U+202E]yalc" -> "Clay"');
  });

  it('has no reach review for a name-only rename, which keeps its own lines', () => {
    expect(changeProposalCourseReachLines({ ...visibility, input: { id: 'course-1', name: 'B' }, effect: { name: { before: 'A', after: 'B' } } })).toBeNull();
  });
});

describe('courseStructureSentenceText', () => {
  it.each<[CourseStructureSentence, string]>([
    [{ kind: 'lesson-created', name: 'Clay "wet"' }, 'A new lesson "Clay \\"wet\\"" is created.'],
    [{ kind: 'lesson-unplaced' }, 'It has no content and is not a preview lesson; this step places it in no module.'],
    [{ kind: 'lesson-placed-later' }, 'A later step of this group places it in a module.'],
    [{ kind: 'module-created', name: 'Part 1 - Basics', courseStep: 1 }, 'A new module "Part 1 - Basics" is added to the course created in step 1.'],
    [{ kind: 'module-created', name: 'Basics', courseStep: null }, 'A new module "Basics" is added to the course this group creates.'],
    [{ kind: 'module-chapter', position: 2, name: 'Start', lessons: [{ name: 'Glaze', step: 3 }, { name: 'Clay', step: null }] }, 'Chapter 2, "Start", places in this order: "Glaze" (step 3), "Clay".'],
    [{ kind: 'module-chapter', position: 1, name: 'Heat', lessons: [{ name: 'Kiln', step: 4 }] }, 'Chapter 1, "Heat", places one lesson: "Kiln" (step 4).'],
    [{ kind: 'module-chapter', position: 1, name: 'Empty', lessons: [] }, 'Chapter 1, "Empty", places no lesson.'],
    [{ kind: 'module-no-chapters' }, 'It has no chapters.'],
    [{ kind: 'module-position', afterSteps: [] }, 'It is the first module of the course.'],
    [{ kind: 'module-position', afterSteps: [5] }, 'It comes after the module that step 5 adds.'],
    [{ kind: 'module-position', afterSteps: [5, 6, 8] }, 'It comes after the modules that steps 5, 6 and 8 add.'],
    [{ kind: 'module-position', afterSteps: [null] }, 'It comes after the module that an earlier step of this group adds.'],
    [{ kind: 'module-position', afterSteps: [5, null] }, 'It comes after the modules that earlier steps of this group add.'],
    [{ kind: 'module-position', afterSteps: [null, null] }, 'It comes after the modules that earlier steps of this group add.'],
    [{ kind: 'staff-open-new-lessons' }, 'No member\'s grants change; staff can open the new lessons.'],
  ])('says %j as %s', (sentence, text) => {
    expect(courseStructureSentenceText(sentence)).toBe(text);
  });

  it('prints control and direction characters of a name as visible escapes', () => {
    expect(courseStructureSentenceText({ kind: 'lesson-created', name: 'Clay\u202e' })).toBe(String.raw`A new lesson "Clay\u202e" is created.`);
  });
});

const groupItem = (id: string, position: number, operation: string, input: ChangeProposal['input'], effect: ChangeProposal['effect']) => ({
  id, groupPosition: position, operation, input, effect, status: 'pending' as const, target: { kind: operation.split('.')[0] ?? 'course', id: null },
});

describe('changeProposalCourseStructureLines', () => {
  const course = groupItem('p-course', 1, 'course.create', { name: 'Ceramics' }, {});
  const lesson = groupItem('p-clay', 2, 'lesson.create', { name: 'Clay' }, {
    exists: { before: false, after: true }, name: { before: null, after: 'Clay' }, isPreview: { before: null, after: false }, contentBlocks: { before: null, after: 0 },
  });
  const module = groupItem('p-basics', 3, 'module.create', { courseId: '$proposal:p-course', title: 'Basics', chapters: [{ name: 'Start', lessons: ['$proposal:p-clay'] }] }, {
    exists: { before: false, after: true },
    title: { before: null, after: 'Basics' },
    name: { before: null, after: 'Basics' },
    courseIds: { before: null, after: ['$proposal:p-course'] },
    chapters: { before: null, after: [{ id: 'p-basics.c1', name: 'Start', contents: [{ id: 'p-basics.c1.e1', name: 'Clay', lessonId: '$proposal:p-clay' }] }] },
    courseModuleOrder: { before: [], after: ['$proposal:p-basics'] },
  });
  const items = [course, lesson, module];

  it('prints a lesson of a group with the step that places it and the access sentence', () => {
    expect(changeProposalCourseStructureLines(lesson, { items, index: 1 })?.lines).toEqual([
      'lesson (now -> after approval):',
      '  name: (none) -> "Clay"',
      'once you approve:',
      '  A new lesson "Clay" is created.',
      '  It has no content and is not a preview lesson; this step places it in no module.',
      '  A later step of this group places it in a module.',
      '  No member\'s grants change; staff can open the new lessons.',
    ]);
  });

  it('prints a module with its course step, chapters and lessons in order and points a single view to the group', () => {
    expect(changeProposalCourseStructureLines(module, { items, index: 2 })?.lines).toEqual([
      'module (now -> after approval):',
      '  name: (none) -> "Basics"',
      '  title: (none) -> "Basics"',
      'once you approve:',
      '  A new module "Basics" is added to the course created in step 1.',
      '  Chapter 1, "Start", places one lesson: "Clay" (step 2).',
      '  It is the first module of the course.',
      '  No member\'s grants change; staff can open the new lessons.',
    ]);
    expect(changeProposalCourseStructureLines(module, { shownAloneFromGroup: 'group-1' })?.lines).toEqual(expect.arrayContaining([
      '  A new module "Basics" is added to the course this group creates.',
      '  this item is one step of a group; read the whole group with: together proposals group show group-1',
    ]));
    expect(changeProposalCourseStructureLines({ ...module, status: 'applied' as const }, { items, index: 2 })?.lines).toContain('what the review stated:');
  });

  it('has no structure lines for another operation', () => {
    expect(changeProposalCourseStructureLines(course)).toBeNull();
  });

  it.each([
    ['an effect it cannot read', { ...module, effect: { title: { before: null, after: 'Basics' } } }],
    ['a target kind this version does not know', { ...module, target: { kind: 'chapter', id: null } }],
    ['a lesson effect without its preview flag', { ...lesson, effect: { exists: { before: false, after: true }, name: { before: null, after: 'Clay' } } }],
    ['a module effect with a field no sentence states', { ...module, effect: { ...module.effect, sortKey: { before: null, after: 3 } } }],
  ])('labels %s as unread and hands back its whole stored effect', (_name, proposal) => {
    expect(changeProposalCourseStructureLines(proposal, { items, index: 2 })).toEqual({
      lines: ['this item could not be read as a new lesson or module; its stored changes follow as they are'],
      rest: proposal.effect,
    });
  });

  it('replaces the private and empty note of a new course that later items give modules', () => {
    const created = { operation: 'course.create', status: 'pending' as const, input: { name: 'Ceramics' }, effect: {
      exists: { before: false, after: true }, name: { before: null, after: 'Ceramics' }, publiclyVisible: { before: null, after: false }, moduleOrder: { before: null, after: [] },
    } };
    expect(changeProposalCourseReviewLines(created, 'gets-modules')?.lines).toEqual([
      'new course: "Ceramics"',
      '  private, not archived and not on the public course list; a later item of this group adds modules to it',
    ]);
    const unread = { ...created, effect: { exists: { before: false, after: true }, name: { before: null, after: 'Ceramics' } } };
    expect(changeProposalCourseReviewLines(unread, 'gets-modules')?.lines.join('\n')).not.toContain('adds modules');
  });
});

describe('changeProposalCourseRenameLines', () => {
  const lesson = {
    operation: 'lesson.update',
    target: { kind: 'lesson', id: 'lesson-1' },
    status: 'pending' as const,
    input: { id: 'lesson-1', name: 'Kiln' },
    effect: { name: { before: 'Glaze', after: 'Kiln' } },
  };
  const module = {
    operation: 'module.update',
    target: { kind: 'module', id: 'module-1' },
    status: 'applied' as const,
    input: { id: 'module-1', prefix: null },
    effect: { title: { before: 'Firing', after: 'Firing' }, prefix: { before: 'Part 1\u202e\n', after: null } },
  };

  it('prints a lesson rename with where the new name shows, the stored copies, the current edition and the grants, and leaves nothing to the generic rows', () => {
    expect(changeProposalCourseRenameLines(lesson)).toEqual({
      lines: [
        'once you approve:',
        '  The lesson\'s name changes from "Glaze" to "Kiln".',
        "  The new name is shown wherever the lesson's name is read live, such as course outlines for members, public course pages and the preview lessons of the public offer.",
        '  Unless the lesson is a preview lesson, a browser that already loaded a public course page can keep showing the earlier name there.',
        '  Copies stored earlier keep their text: saved editions, chapter entry labels, and notifications and e-mails already created.',
        '  A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this rename another edition, or none, can be marked as current.',
        "  No member's grants change.",
      ],
      rest: {},
    });
  });

  it('prints the hidden characters of a stored prefix as visible labels and heads a decided proposal as what the review stated', () => {
    const review = changeProposalCourseRenameLines(module);
    expect(review).toEqual({
      lines: [
        'what the review stated:',
        '  The module\'s prefix "Part 1[U+202E][U+000A]" is removed.',
        '  It is shown as "Firing" (before: "Part 1[U+202E][U+000A] - Firing").',
        "  The new name is shown wherever the module's name is read live, such as course outlines for members and public course pages.",
        '  A browser that already loaded a public course page can keep showing the earlier name there.',
        "  No member's grants change.",
      ],
      rest: {},
    });
    expect(review?.lines.join('')).not.toMatch(/[\u202e\n]/u);
  });

  it.each([
    ['a line break', 'Glaze\nfired', '"Glaze[U+000A]fired"'],
    ['a direction override', 'Glaze\u202EezalG', '"Glaze[U+202E]ezalG"'],
  ])('prints %s in an old lesson name and an old module title as a visible label', (_character, before, shown) => {
    const lessonLines = changeProposalCourseRenameLines({ ...lesson, effect: { name: { before, after: 'Kiln' } } })?.lines ?? [];
    expect(lessonLines[1]).toBe(`  The lesson's name changes from ${shown} to "Kiln".`);
    const titled = { ...module, input: { id: 'module-1', title: 'Kiln' }, effect: { title: { before, after: 'Kiln' }, prefix: { before: null, after: null } } };
    const moduleLines = changeProposalCourseRenameLines(titled)?.lines ?? [];
    expect(moduleLines[1]).toBe(`  The module's title changes from ${shown} to "Kiln".`);
    expect([...lessonLines, ...moduleLines].join('')).not.toMatch(/[\u202E\n]/u);
  });

  it('says in words that a stored effect it cannot read follows as stored, and has no rename review for another operation', () => {
    const unreadable = { ...lesson, effect: { name: { before: 'Glaze', after: 'Other' } } };
    expect(changeProposalCourseRenameLines(unreadable)).toEqual({
      lines: ['this item could not be read as a lesson or module rename; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalCourseRenameLines({ ...lesson, operation: 'course.update' })).toBeNull();
  });

  it('names the stored target kind, also when it is not the kind the operation renames', () => {
    expect(changeProposalRenameTargetText({ ...lesson, targetLabel: 'Glaze' })).toBe('lesson "Glaze", id lesson-1');
    expect(changeProposalRenameTargetText({ ...lesson, target: { kind: 'module', id: 'module-1' }, targetLabel: 'Firing' })).toBe('module "Firing", id module-1');
  });
});

describe('changeProposalLessonContentLines', () => {
  type Block = Record<string, string | number | boolean>;
  const VIDEO = { type: 'video', storageKey: 'studio/clay.mp4' };
  const NOTES = { type: 'html', html: '<p>Old notes</p>' };
  const CHART = { type: 'pdf', name: 'Glaze chart', pdfUrl: 'https://files.studio.example/glaze.pdf' };
  const OLD_LINK = { type: 'link', url: 'https://studio.example/old-kiln' };
  const HTML = '<h2>Wedging</h2>\n<p>Read <a href="https://studio.example/wedging?step=1&amp;lang=en">the notes</a>.</p>';
  const KILN = { type: 'link', url: 'https://studio.example/kiln', description: 'Kiln schedule' };
  const content = (input: Block[], after: Block[], before: Block[] = [VIDEO, NOTES, CHART, OLD_LINK]) => ({
    operation: 'lesson.update-content',
    target: { kind: 'lesson', id: 'lesson-1' },
    status: 'pending' as const,
    input: { id: 'lesson-1', contents: input },
    effect: {
      contents: { before, after },
      isPreview: { before: false, after: false },
      publicCourseIds: { before: [], after: [] },
    },
  });
  const WEDGING = 'https://studio.example/wedging?step=1&lang=en';
  const WEDGING_VIEW = {
    available: true,
    lines: [[{ kind: 'text', text: 'Wedging' }], [{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }, { kind: 'text', text: '.' }]],
    addresses: [WEDGING],
  } satisfies LessonHtmlText;
  const proposal = {
    ...content(
      [{ type: 'html', html: HTML }, { kept: 0 }, KILN, { type: 'embed', embedUrl: 'https://www.youtube.com/watch?v=abc123DEF45', collapsed: true }, { kept: 2 }],
      [{ type: 'html', html: HTML }, VIDEO, KILN, { type: 'embed', embedUrl: 'https://www.youtube-nocookie.com/embed/abc123DEF45', collapsed: true }, CHART],
    ),
    lessonHtmlTexts: [{ entry: 1, text: WEDGING_VIEW }],
  };
  const lines = changeProposalLessonContentLines(proposal)?.lines ?? [];

  it('heads a pending proposal with what approving does and states its sentences', () => {
    expect(lines.slice(0, 10)).toEqual([
      'once you approve:',
      "  The lesson's content is replaced by the blocks listed below, in this order.",
      '  Blocks marked as kept are copied unchanged from the current content.',
      '  HTML blocks are shown here as source text, exactly as they will be stored; readers see them as formatted text.',
      "  Readers' browsers will load or open the addresses listed with the new blocks; this workspace does not control them, and what they show can change after you approve.",
      '  Staff and members whose access includes this lesson will read the new content as soon as you approve.',
      '  Saved editions keep their content.',
      '  A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current.',
      "  If, when you approve, the lesson's content differs, the lesson has become or stopped being a free preview lesson, or the public courses that are not archived and contain it differ, nothing is applied.",
      "  No member's grants change.",
    ]);
  });

  it('prints the text of a new HTML block, then its source line by line, then the numbered addresses of its links', () => {
    expect(lines.slice(10, 18)).toEqual([
      '  1. New: text (HTML)',
      '     Text of this block without its markup. What is saved is the source below.',
      '     : Wedging',
      '     : Read the notes[1].',
      '     | <h2>Wedging</h2>',
      '     | <p>Read <a href="https://studio.example/wedging?step=1&amp;lang=en">the notes</a>.</p>',
      '     addresses its links lead to:',
      '       [1] "https://studio.example/wedging?step=1&lang=en" (site studio.example)',
    ]);
  });

  it('prints the sentence that the text view is not available, the source and the unnumbered addresses when the answer carries no view', () => {
    const withoutViews: Parameters<typeof changeProposalLessonContentLines>[0] = { ...proposal };
    delete withoutViews.lessonHtmlTexts;
    for (const received of [withoutViews, { ...proposal, lessonHtmlTexts: [{ entry: 1, text: { available: false as const } }] }]) {
      expect(changeProposalLessonContentLines(received)?.lines.slice(10, 16)).toEqual([
        '  1. New: text (HTML)',
        '     The text view is not available for this block. Read the source below.',
        '     | <h2>Wedging</h2>',
        '     | <p>Read <a href="https://studio.example/wedging?step=1&amp;lang=en">the notes</a>.</p>',
        '     addresses its links lead to:',
        '       "https://studio.example/wedging?step=1&lang=en" (site studio.example)',
      ]);
    }
  });

  it('prints a kept block by its position, kind and name, never its text', () => {
    expect(lines[18]).toBe('  2. Kept: block 1 of the current content (video): "studio/clay.mp4"');
    expect(lines[25]).toBe('  5. Kept: block 3 of the current content (PDF): "Glaze chart"');
  });

  it('prints a new link with its address and description', () => {
    expect(lines.slice(19, 22)).toEqual(['  3. New: link', '     "https://studio.example/kiln" (site studio.example)', '     description: "Kiln schedule"']);
  });

  it('prints a new embed at its stored address and says it is stored as collapsed', () => {
    expect(lines.slice(22, 25)).toEqual(['  4. New: embedded video', '     "https://www.youtube-nocookie.com/embed/abc123DEF45" (site www.youtube-nocookie.com)', '     stored as collapsed']);
  });

  it('lists the left-out blocks under their header, with no text of a left-out text block', () => {
    expect(lines.slice(26)).toEqual([
      '  These blocks of the current content are not in the new content and will be removed:',
      '    block 2 (text (HTML))',
      '    block 4 (link): "https://studio.example/old-kiln"',
    ]);
    expect(changeProposalLessonContentLines(proposal)?.rest).toEqual({});
  });

  it('heads a decided proposal as what the review stated and an equal proposal with the unchanged sentence alone', () => {
    expect(changeProposalLessonContentLines({ ...proposal, status: 'applied' })?.lines[0]).toBe('what the review stated:');
    expect(changeProposalLessonContentLines(content([{ kept: 0 }], [VIDEO], [VIDEO]))?.lines).toEqual([
      'once you approve:',
      '  The proposed content is the same as the current content, so approving changes nothing.',
    ]);
  });

  it('says in words that a stored effect it cannot read follows as stored, and has no content review for another operation', () => {
    const unreadable = { ...proposal, effect: { ...proposal.effect, isPreview: { before: false, after: true } } };
    expect(changeProposalLessonContentLines(unreadable)).toEqual({
      lines: ['this item could not be read as a lesson content change; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalLessonContentLines({ ...proposal, operation: 'lesson.update' })).toBeNull();
  });

  it.each([
    ['a target that names another lesson', { kind: 'lesson', id: 'lesson-2' }],
    ['a target of another kind', { kind: 'module', id: 'lesson-1' }],
  ])('prints the stored effect as it is and no numbered review for %s', (_case, target) => {
    const mismatched = { ...proposal, target };
    expect(changeProposalLessonContentLines(mismatched)).toEqual({
      lines: ['this item could not be read as a lesson content change; its stored changes follow as they are'],
      rest: mismatched.effect,
    });
  });

  it('names the lesson and labels a hidden character of its id in the target and list lines', () => {
    expect(changeProposalRenameTargetText({ ...proposal, targetLabel: 'Clay' })).toBe('lesson "Clay", id lesson-1');
    expect(changeProposalRenameTargetText({ ...proposal, targetLabel: null })).toBe('lesson no longer exists, id lesson-1');
    expect(changeProposalIdText('lesson.update-content', 'lesson\u202e-1')).toBe('lesson[U+202E]-1');
  });

  it('prints an escape character of proposed source and of a proposed description as visible text', () => {
    const html = '<p>a\u001b[2Jb</p>';
    const link = { type: 'link', url: 'https://studio.example/kiln', description: 'Kiln\u001b[31m' };
    const escaped = changeProposalLessonContentLines(content([{ type: 'html', html }, link], [{ type: 'html', html }, link], []))?.lines ?? [];
    expect(escaped).toContain('     The text view is not available for this block. Read the source below.');
    expect(escaped).toContain('     | <p>a[U+001B][2Jb</p>');
    expect(escaped).toContain('     description: "Kiln[U+001B][31m"');
    expect(escaped.join('')).not.toContain('\u001b');
  });

  it('prints an escape character and a direction override of a received text view as visible text', () => {
    const html = '<p>a\u001b[2Jb\u202ec</p>';
    const received = {
      ...content([{ type: 'html', html }], [{ type: 'html', html }], []),
      lessonHtmlTexts: [{ entry: 1, text: { available: true as const, lines: [[{ kind: 'text' as const, text: 'a\u001b[2Jb\u202ec' }]], addresses: [] } }],
    };
    const escaped = changeProposalLessonContentLines(received)?.lines ?? [];
    expect(escaped).toContain('     : a[U+001B][2Jb[U+202E]c');
    expect(escaped).toContain('     | <p>a[U+001B][2Jb[U+202E]c</p>');
    expect(escaped.join('')).not.toMatch(/[\u001b\u202e]/u);
  });

  describe('the text view of a new HTML block, case by case from the table the panel shares', () => {
    const TABLE = LESSON_HTML_TEXT_CASES.filter(({ html }) => html !== '');
    const MARKERS = { 'horizontal-rule': 'horizontal line' } as const;
    const blocks = TABLE.map(({ html }) => ({ type: 'html', html }));
    const lessonHtmlTexts = TABLE.map(({ view }, index) => ({ entry: index + 1, text: view }));
    const tableLines = changeProposalLessonContentLines({ ...content(blocks, blocks, []), lessonHtmlTexts })?.lines ?? [];
    const entries = tableLines.reduce<string[][]>((found, line) => {
      if (/^ {2}\d+\. New: /u.test(line)) found.push([]);
      found.at(-1)?.push(line);
      return found;
    }, []);

    it('gives every case its own entry', () => {
      expect(entries).toHaveLength(TABLE.length);
    });

    it.each(TABLE.map((entry, index) => [entry.label, entry, index] as const))('%s', (_label, { html, lines: expected, addresses }, index) => {
      const entry = entries[index] ?? [];
      const source = html.split('\n').map((line) => `     | ${terminalSafeText(visibleUntrustedText(line))}`);
      const text = expected === null
        ? ['     The text view is not available for this block. Read the source below.']
        : [
          '     Text of this block without its markup. What is saved is the source below.',
          ...(expected(MARKERS).length === 0 ? ['     This block shows no text.'] : expected(MARKERS).map((line) => `     : ${terminalSafeText(visibleUntrustedText(line))}`)),
        ];
      const head = [`  ${String(index + 1)}. New: text (HTML)`, ...text, ...source];
      if (expected === null) {
        expect(entry.slice(0, head.length)).toEqual(head);
        expect(entry.slice(head.length).filter((line) => /^ {7}\[\d+\] /u.test(line))).toEqual([]);
        return;
      }
      const listed = addresses.map((address, at) => `       [${String(at + 1)}] "${terminalSafeText(address).replaceAll('"', '\\"')}" (site ${new URL(address).hostname})`);
      expect(entry).toEqual([...head, ...(listed.length === 0 ? [] : ['     addresses its links lead to:', ...listed])]);
    });

    it('prints a tab of preformatted text and a label shape of the text as visible text, never as the raw character', () => {
      const all = entries.flat().join('\n');
      expect(all).toContain('     : [U+0009]open');
      expect(all).toContain('     : [U+005B]U+41]');
      expect(all).not.toContain('\t');
    });

    it('prints an element the source spells with character references as the literal tag text', () => {
      const at = TABLE.findIndex(({ label }) => label === 'an element spelled with character references');
      expect(entries[at]).toContain('     : <b>bold</b> and <a href="https://acme.example/">');
    });
  });
});

describe('changeProposalLessonFlagsLines', () => {
  const duration = {
    operation: 'lesson.set-duration',
    target: { kind: 'lesson', id: 'lesson-1' },
    status: 'pending' as const,
    input: { id: 'lesson-1', durationMinutes: 45 },
    effect: { durationMinutes: { before: 30, after: 45 } },
  };
  const previewOn = {
    operation: 'lesson.set-preview',
    target: { kind: 'lesson', id: 'lesson-1' },
    status: 'pending' as const,
    input: { id: 'lesson-1', isPreview: true },
    effect: {
      isPreview: { before: false, after: true },
      placingCourses: {
        before: [{ id: 'course-1', publiclyVisible: true, archived: false }, { id: 'course-2', publiclyVisible: true, archived: false }],
        after: [{ id: 'course-1', publiclyVisible: true, archived: false }, { id: 'course-2', publiclyVisible: true, archived: false }],
      },
    },
    accessLabels: { courses: [{ id: 'course-1', title: 'Studio\u202e\npottery' }, { id: 'course-2', title: null }], modules: [], lessons: [] },
  };

  it('prints a duration change with who reads it, the current edition, the stale rule and the grants, and leaves nothing to the generic rows', () => {
    expect(changeProposalLessonFlagsLines(duration)).toEqual({
      lines: [
        'once you approve:',
        "  The lesson's duration changes from 30 min to 45 min.",
        '  The duration is shown in course outlines to members and staff and, on the page of a public course that is not archived, to anyone on the internet. Unless the lesson is a free preview lesson, a browser that already loaded such a page can keep showing the earlier duration there.',
        '  A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current.',
        "  If the lesson's duration differs when you approve, nothing is applied.",
        "  No member's grants change.",
      ],
      rest: {},
    });
    expect(changeProposalLessonFlagsLines({ ...duration, input: { id: 'lesson-1', durationMinutes: null }, effect: { durationMinutes: { before: 30, after: null } } })?.lines[1])
      .toBe("  The lesson's duration of 30 min is removed.");
  });

  it('names the public courses of a preview turned on, with hidden characters escaped and a gone course by its id', () => {
    const lines = changeProposalLessonFlagsLines(previewOn)?.lines ?? [];
    expect(lines[0]).toBe('once you approve:');
    expect(lines[1]).toMatch(/^ {2}The lesson becomes a free preview lesson\. Every signed-in member of this workspace can open it/u);
    expect(lines[1]).toMatch(/ A download link already handed out works for anyone holding it until it expires\.$/u);
    expect(lines[2]).toBe('  It is in these public courses that are not archived: "Studio\\u202e\\u000apottery", something that no longer exists (course-2).');
    expect(lines.slice(3)).toEqual([
      '  If, when you approve, the lesson is already a free preview lesson, or the courses that contain it, or whether they are public or archived, differ, nothing is applied.',
      "  No member's grants change.",
    ]);
    expect(lines.join('')).not.toMatch(/[\u202e\n]/u);
  });

  it('heads a decided proposal as what the review stated and points a group step shown alone to its group', () => {
    const off = { ...duration, operation: 'lesson.set-preview', status: 'applied' as const, input: { id: 'lesson-1', isPreview: false }, effect: { isPreview: { before: true, after: false } } };
    expect(changeProposalLessonFlagsLines(off)?.lines).toEqual([
      'what the review stated:',
      '  The lesson stops being a free preview lesson: once you approve, only staff and members whose access includes it can open it, its attachments and its editions or get new links to its attachments and media, and public course pages no longer offer it as a preview. A signed link handed out before, such as a download link for an attachment, can keep working until it expires; a media address that is public on its own (an external video or document, or a video served without a signing key) is not revoked and stays usable by anyone who kept it.',
      '  If, when you approve, the lesson is no longer a free preview lesson, nothing is applied.',
      "  No member's grants change.",
    ]);
    expect(changeProposalLessonFlagsLines(duration, { shownAloneFromGroup: 'group-1' })?.lines.at(-1))
      .toBe('  this item is one step of a group; read the whole group with: together proposals group show group-1');
  });

  it('says in words that a stored effect it cannot read follows as stored, and has no flag review for another operation', () => {
    const unreadable = { ...duration, effect: { durationMinutes: { before: 30, after: 60 } } };
    expect(changeProposalLessonFlagsLines(unreadable)).toEqual({
      lines: ['this item could not be read as a lesson duration or free preview lesson change; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalLessonFlagsLines({ ...duration, operation: 'lesson.update-content' })).toBeNull();
  });

  it('names the lesson in the target line of either flag operation', () => {
    expect(changeProposalRenameTargetText({ ...duration, targetLabel: 'Clay' })).toBe('lesson "Clay", id lesson-1');
    expect(changeProposalRenameTargetText({ ...previewOn, targetLabel: null })).toBe('lesson no longer exists, id lesson-1');
    expect(changeProposalIdText('lesson.set-preview', 'lesson\u202e-1')).toBe('lesson[U+202E]-1');
  });
});

describe('changeProposalCourseDescriptionLines', () => {
  const describing = {
    operation: 'course.update',
    target: { kind: 'course', id: 'course-acme' },
    status: 'pending' as const,
    input: { id: 'course-acme', description: 'Wheel basics\nGlaze <b>bold</b>' },
    effect: {
      description: { before: 'Old text', after: 'Wheel basics\nGlaze <b>bold</b>' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
    },
  };
  const tail = [
    "  If, when you approve, the course's description, or whether the course is public or archived, differs, nothing is applied.",
    "  No member's grants change.",
  ];

  it('prints a new description with who reads it, the stale rule, the grants and both texts line by line, and leaves nothing to the generic rows', () => {
    expect(changeProposalCourseDescriptionLines(describing)).toEqual({
      lines: [
        'once you approve:',
        "  The course's description is replaced by the text below, shown as plain text.",
        "  The course is public and not archived, so anyone on the internet will see this change on its public page and the public course list; members whose access includes one of its modules or lessons will see it on their course list and the course's page, and staff will see it too.",
        ...tail,
        '  description at submission:',
        '     | Old text',
        '  description after approval:',
        '     | Wheel basics',
        '     | Glaze <b>bold</b>',
      ],
      rest: {},
    });
  });

  it('states a removed description with an empty text, and who reads it while the course is private or archived', () => {
    const cleared = { ...describing, input: { id: 'course-acme', description: '' }, effect: { ...describing.effect, description: { before: 'Old text', after: '' } } };
    expect(changeProposalCourseDescriptionLines(cleared)?.lines).toEqual([
      'once you approve:',
      "  The course's description is removed.",
      expect.stringMatching(/^ {2}The course is public and not archived/u),
      ...tail,
      '  description at submission:',
      '     | Old text',
      '  description after approval:',
      '     (empty)',
    ]);
    const kept = (publiclyVisible: boolean, archived: boolean) => ({
      ...describing,
      effect: { ...describing.effect, publiclyVisible: { before: publiclyVisible, after: publiclyVisible }, archived: { before: archived, after: archived } },
    });
    expect(changeProposalCourseDescriptionLines(kept(false, false))?.lines[2])
      .toBe("  The course is not public and not archived, so it has no public page: staff and members whose access includes one of its modules or lessons will see this change on their course list and the course's page.");
    expect(changeProposalCourseDescriptionLines(kept(true, true))?.lines[2])
      .toMatch(/^ {2}The course is archived, so until it is restored only staff can read this change\. .* while the course is public, anyone on the internet will see it on its public page and the public course list\.$/u);
    expect(changeProposalCourseDescriptionLines(kept(false, true))?.lines[2])
      .toMatch(/^ {2}The course is archived, so until it is restored only staff can read this change\. .*\. The course is not public, so restoring it does not publish the description; if the course is public when it is restored, anyone on the internet can read the description on its public page and the public course list\.$/u);
    for (const archived of [kept(true, true), kept(false, true)]) {
      expect(changeProposalCourseDescriptionLines(archived)?.lines[2]).not.toContain('panel');
    }
  });

  it('labels line-control and bidi characters of the current text and escapes a backslash of the proposed one', () => {
    const hidden = {
      ...describing,
      input: { id: 'course-acme', description: 'Studio <i>pottery</i>\nkiln\\path' },
      effect: { ...describing.effect, description: { before: 'Akademia\r\nclay\u2066\u2028glaze\u202e', after: 'Studio <i>pottery</i>\nkiln\\path' } },
    };
    const lines = changeProposalCourseDescriptionLines(hidden)?.lines ?? [];
    expect(lines.slice(-5)).toEqual([
      '     | Akademia[U+000D]',
      '     | clay[U+2066][U+2028]glaze[U+202E]',
      '  description after approval:',
      '     | Studio <i>pottery</i>',
      '     | kiln\\\\path',
    ]);
    expect(lines.join('')).not.toMatch(/[\u202e\u2028\u2066\r]/u);
  });

  it('heads a decided proposal as what the review stated and points an item shown alone to its group', () => {
    const lines = changeProposalCourseDescriptionLines({ ...describing, status: 'applied' as const })?.lines ?? [];
    expect(lines[0]).toBe('what the review stated:');
    expect(lines).toContain('  description proposed:');
    expect(changeProposalCourseDescriptionLines(describing, { shownAloneFromGroup: 'group-1' })?.lines.at(-1))
      .toBe('  this item is one step of a group; read the whole group with: together proposals group show group-1');
  });

  it('says in words that a stored effect it cannot read follows as stored, and has no description review for another change', () => {
    const unreadable = { ...describing, effect: { ...describing.effect, publiclyVisible: { before: false, after: true } } };
    expect(changeProposalCourseDescriptionLines(unreadable)).toEqual({
      lines: ['this item could not be read as a course description change; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalCourseDescriptionLines({ ...describing, input: { id: 'course-acme', name: 'Clay' } })).toBeNull();
  });

  it('prints the stored fields of an item it cannot read with hidden characters labelled, as the panel does', () => {
    const unreadable = { ...describing, effect: { description: { before: 'Akademia\u202e', after: 'Studio\u2066 [U+202E]' } } };
    expect(changeProposalLiteralEffectLines(unreadable.effect, unreadable)).toEqual(['  description: "Akademia[U+202E]" -> "Studio[U+2066] [U+005B]U+202E]"']);
    expect(changeProposalLiteralEffectLines(unreadable.effect, { ...unreadable, input: { id: 'course-acme', name: 'Clay' } }))
      .toEqual(['  description: "Akademia\\u202e" -> "Studio\\u2066 [U+202E]"']);
  });

  it('names the course and its id in the target line, with a hidden character of the id labelled', () => {
    expect(changeProposalRenameTargetText({ ...describing, targetLabel: 'Clay\u202e' })).toBe('course "Clay[U+202E]", id course-acme');
    expect(changeProposalRenameTargetText({ ...describing, target: { kind: 'course', id: 'course\u2066' }, targetLabel: null })).toBe('course no longer exists, id course[U+2066]');
    expect(changeProposalRenameTargetText({ ...describing, input: { id: 'course-acme', name: 'Clay' }, targetLabel: 'Clay' })).toBeNull();
  });
});

describe('changeProposalCouponLines', () => {
  const created = <T,>(after: T) => ({ before: null, after });
  const coupon = {
    operation: 'coupon.create',
    status: 'pending' as const,
    effect: {
      exists: { before: false, after: true },
      codeFree: { before: true, after: true },
      code: created('STUDIO-50'),
      kind: created('amount'),
      value: created(5000),
      currency: created('PLN'),
      scope: created({ kind: 'products', productIds: ['product-studio-bowl', 'product-studio-mug'] }),
      scopeProducts: { before: ['product-studio-bowl', 'product-studio-mug'], after: ['product-studio-bowl', 'product-studio-mug'] },
      appliesTo: created('one_time'),
      recurringDuration: created('first_invoice'),
      status: created('active'),
      endsAt: created('2030-01-31T22:00:00.000Z'),
      maxRedemptionsPerMember: created(1),
    },
    scopeProducts: [{ id: 'product-studio-bowl', title: 'Glazed bowl' }, { id: 'product-studio-mug', title: null }],
  };

  it('says what approving a coupon does, marks the free-order warnings and shows instants in UTC', () => {
    expect(changeProposalCouponLines(coupon)).toEqual({
      lines: [
        'once you approve:',
        '  Approving creates the coupon code "STUDIO-50". Buyers can type it in any letter case.',
        "  The discount is 50.00 PLN, or the products' total when that is lower; it applies only to prices in PLN.",
        "  The products' total is each product's price with tax times its quantity, before shipping.",
        "  warning: An order whose products' total is 50.00 PLN or less is fully discounted: an otherwise eligible one-time order without shipping can then be completed without payment.",
        '  warning: An order with shipping is never completed this way: it still pays for shipping, or it is refused.',
        '  It applies to one-time purchases only.',
        '  It works only on orders whose products are all among these 2 products (names as they are now): "Glazed bowl" (id product-studio-bowl), a product that no longer exists (id product-studio-mug).',
        '  It works when a buyer enters it at checkout or opens a sales link that carries it. It changes no listed price and is shown on no page by itself.',
        '  New checkouts accept the code from approval until 2030-01-31 22:00 UTC.',
        '  If this is approved at or after 2030-01-31 22:00 UTC, the code never works.',
        '  No total limit.',
        '  Once 1 use with one email address is recorded, new checkouts with that address no longer accept the code; the buyer enters the email before the code is accepted.',
        '  The per-buyer limit is counted per email address given at checkout; a different address has its own count.',
        '  A refund does not give a use back.',
        '  A payment page opened before 2030-01-31 22:00 UTC and before a limit is reached can still be paid with the discount; if one is reached in the meantime, the collected payment keeps the discount and no use is recorded.',
      ],
      rest: {},
    });
    expect(changeProposalCouponLines({ ...coupon, status: 'applied' })?.lines[0]).toBe('what the review stated:');
  });

  it('leaves the sales link out of where a subscription-only coupon works, and says renewals are not counted', () => {
    const subscription = { ...coupon, effect: { ...coupon.effect, appliesTo: created('recurring'), recurringDuration: created('forever') } };
    const lines = changeProposalCouponLines(subscription)?.lines ?? [];
    expect(lines).toContain('  It works when a buyer enters it at checkout. It changes no listed price and is shown on no page by itself.');
    expect(lines).toContain('  Renewals keep the discount and are not counted against the limits.');
    expect(lines.join('\n')).not.toContain('sales link');
  });

  it('lists a stored effect it cannot read as stored, with no sentence, and has no coupon review for another operation', () => {
    const unreadable = { ...coupon, effect: { ...coupon.effect, giftWrap: { before: false, after: true } } };
    expect(changeProposalCouponLines(unreadable)).toEqual({
      lines: ['this item could not be read as a new coupon; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalCouponLines({ ...coupon, scopeProducts: undefined })?.lines).toEqual(['this item could not be read as a new coupon; its stored changes follow as they are']);
    const offMinute = { ...coupon, effect: { ...coupon.effect, endsAt: created('2030-01-31T22:00:30.000Z') } };
    expect(changeProposalCouponLines(offMinute)).toEqual({ lines: ['this item could not be read as a new coupon; its stored changes follow as they are'], rest: offMinute.effect });
    expect(changeProposalCouponLines({ ...coupon, operation: 'product.create' })).toBeNull();
  });
});

describe('a coupon archive in the owner CLI', () => {
  const kept = <T,>(value: T) => ({ before: value, after: value });
  const archive = {
    operation: 'coupon.archive',
    status: 'pending' as const,
    target: { kind: 'coupon', id: 'coupon-studio-sub' },
    effect: { status: { before: 'active', after: 'archived' }, code: kept('STUDIO\u001b[2J'), appliesTo: kept('both'), recurringDuration: kept('forever') },
  };
  const unreadable = { ...archive, effect: { ...archive.effect, code: { before: 'STUDIO', after: 'OTHER' } } };

  it('names the coupon by its stored code with control characters escaped, and by its id alone when the change cannot be read', () => {
    expect(changeProposalCouponTargetText(archive)).toBe('coupon "STUDIO[U+001B][2J", id coupon-studio-sub');
    expect(changeProposalCouponTargetText(unreadable)).toBe('coupon id coupon-studio-sub');
    expect(changeProposalCouponTargetText({ ...archive, operation: 'coupon.create', target: { kind: 'coupon', id: null } })).toBeNull();
  });

  it('says what approving the archive does, states the refused free first invoice for a coupon that is not one-time and the provider discount and renewals only when it is also forever, and heads a decided archive', () => {
    expect(changeProposalCouponLines(archive)).toEqual({
      lines: [
        'once you approve:',
        '  Approving archives the coupon with the code "STUDIO[U+001B][2J": new checkouts no longer accept it.',
        '  A checkout that already accepted the code can still be paid at the discounted price.',
        '  A subscription checkout whose first invoice the discount makes free is refused if it completes after the approval: no order and no access, although the payment provider has already started the subscription.',
        '  The payment provider keeps the discount on every invoice of a subscription started from a checkout that accepted the code before the approval.',
        '  Subscriptions that already have its discount keep it on their renewals.',
        '  An archived coupon cannot be made active again, and its code stays taken: no new coupon of this workspace can use it.',
      ],
      rest: {},
    });
    const oneTime = { ...archive, effect: { ...archive.effect, appliesTo: kept('one_time'), recurringDuration: kept('first_invoice') } };
    expect(changeProposalCouponLines(oneTime)?.lines).toEqual([
      'once you approve:',
      '  Approving archives the coupon with the code "STUDIO[U+001B][2J": new checkouts no longer accept it.',
      '  A checkout that already accepted the code can still be paid at the discounted price.',
      '  An archived coupon cannot be made active again, and its code stays taken: no new coupon of this workspace can use it.',
    ]);
    const firstInvoice = { ...archive, effect: { ...archive.effect, appliesTo: kept('recurring'), recurringDuration: kept('first_invoice') } };
    expect(changeProposalCouponLines(firstInvoice)?.lines).toEqual([
      'once you approve:',
      '  Approving archives the coupon with the code "STUDIO[U+001B][2J": new checkouts no longer accept it.',
      '  A checkout that already accepted the code can still be paid at the discounted price.',
      '  A subscription checkout whose first invoice the discount makes free is refused if it completes after the approval: no order and no access, although the payment provider has already started the subscription.',
      '  An archived coupon cannot be made active again, and its code stays taken: no new coupon of this workspace can use it.',
    ]);
    expect(changeProposalCouponLines({ ...archive, status: 'stale' })?.lines[0]).toBe('what the review stated:');
  });

  it('lists a stored archive it cannot read as stored, and reports an applied archive by the coupon id', () => {
    expect(changeProposalCouponLines(unreadable)).toEqual({
      lines: ['this item could not be read as a coupon archive; its stored changes follow as they are'],
      rest: unreadable.effect,
    });
    expect(changeProposalAppliedLine('coupon.archive', 'coupon-studio-sub')).toBe('applied: coupon coupon-studio-sub');
  });
});
