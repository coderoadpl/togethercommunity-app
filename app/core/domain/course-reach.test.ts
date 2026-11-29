import { describe, expect, it } from 'vitest';

import type { ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import {
  changeProposalCourseReachRepeat,
  codeUnitOrder,
  courseReachGroupSummary,
  courseReachKeptFields,
  courseReachSentences,
  courseSalesAddress,
  type CourseReachSentence,
} from './course-reach.js';
import { courseSalesUrlPassesProposalRule } from './course-proposal.js';

const kept = <T>(value: T) => ({ before: value, after: value });

const flags = (publiclyVisible: [boolean, boolean], archived: [boolean, boolean]): ChangeProposalEffect => ({
  publiclyVisible: { before: publiclyVisible[0], after: publiclyVisible[1] },
  archived: { before: archived[0], after: archived[1] },
});

const placement = (previews: string[] = [], elsewhere: Array<{ lessonId: string; courseId: string }> = [], modules: string[] = ['module-1']): ChangeProposalEffect => ({
  placedModuleIds: kept(modules),
  previewLessonIds: kept(previews),
  previewsOpenElsewhere: kept(elsewhere),
});

const update = (input: ChangeProposalInput, effect: ChangeProposalEffect) => ({ operation: 'course.update', input: { id: 'course-1', ...input }, effect });

const archive = (effect: ChangeProposalEffect) => ({ operation: 'course.archive', input: { courseId: 'course-1' }, effect });

const restore = (effect: ChangeProposalEffect) => ({ operation: 'course.restore', input: { courseId: 'course-1' }, effect });

const kinds = (sentences: CourseReachSentence[] | null) => sentences?.map((sentence) => sentence.kind) ?? null;

const NO_ADDRESS = { salesUrl: kept(null) };

describe('courseReachSentences', () => {
  it('opens the page of a private course with its modules and only the previews nobody can open yet, never on an archived one', () => {
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b'], [{ lessonId: 'lesson-b', courseId: 'course-2' }]) });
    expect(courseReachSentences(opening, { labels: { modules: [{ id: 'module-1', title: 'M module-1' }], lessons: [{ id: 'lesson-a', title: 'L lesson-a' }, { id: 'lesson-b', title: 'L lesson-b' }] } })).toEqual([
      { kind: 'page-opens', modules: [{ id: 'module-1', title: 'M module-1' }], previewLessons: [{ id: 'lesson-a', title: 'L lesson-a' }] },
      { kind: 'previews-already-open', lessons: [{ id: 'lesson-b', title: 'L lesson-b' }] },
      { kind: 'member-access-unchanged' },
    ]);
    const archived = update({ publiclyVisible: true }, { ...flags([false, true], [true, true]), ...NO_ADDRESS, ...placement(['lesson-a']) });
    expect(courseReachSentences(archived)).toEqual([
      { kind: 'no-page', archived: true },
      { kind: 'page-when-restored', opens: true },
      { kind: 'member-access-unchanged' },
      { kind: 'members-without-page', archived: true },
    ]);
  });

  it('closes the page of a public course, naming the previews that close and those another public course keeps open', () => {
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b'], [{ lessonId: 'lesson-b', courseId: 'course-2' }]) });
    expect(courseReachSentences(closing)).toEqual([
      { kind: 'page-closes', previewLessons: [{ id: 'lesson-a', title: null }] },
      { kind: 'previews-stay-open', lessons: [{ id: 'lesson-b', title: null }] },
      { kind: 'member-access-unchanged' },
      { kind: 'members-without-page', archived: false },
    ]);
    const alone = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b']) });
    expect(courseReachSentences(alone)?.[0]).toEqual({ kind: 'page-closes', previewLessons: [{ id: 'lesson-a', title: null }, { id: 'lesson-b', title: null }] });
    expect(kinds(courseReachSentences(alone))).not.toContain('previews-stay-open');
  });

  it('says an archived course stays without a page when it is made private, and opens one when made public', () => {
    const hidden = update({ publiclyVisible: false }, { ...flags([true, false], [true, true]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(hidden)).toContainEqual({ kind: 'page-when-restored', opens: false });
    const shown = update({ publiclyVisible: true }, { ...flags([false, true], [true, true]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(shown)).toContainEqual({ kind: 'page-when-restored', opens: true });
  });

  it('states where the offer link sends visitors only while the page is shown, and that nobody is sent there otherwise', () => {
    const shown = update({ salesUrl: 'https://acme.example.test/buy' }, { ...flags([true, true], [false, false]), salesUrl: { before: null, after: 'https://acme.example.test/buy' } });
    expect(courseReachSentences(shown)).toEqual([
      { kind: 'sales-address-active', address: { address: 'https://acme.example.test/buy', host: 'acme.example.test', asciiHost: null } },
      { kind: 'member-access-unchanged' },
    ]);
    const unused = update({ salesUrl: 'https://acme.example.test/buy' }, { ...flags([false, false], [false, false]), salesUrl: { before: null, after: 'https://acme.example.test/buy' } });
    expect(courseReachSentences(unused)).toEqual([
      { kind: 'no-page', archived: false },
      { kind: 'sales-address-unused', address: { address: 'https://acme.example.test/buy', host: 'acme.example.test', asciiHost: null } },
      { kind: 'member-access-unchanged' },
      { kind: 'members-without-page', archived: false },
    ]);
  });

  it('names a kept address that becomes active when the page opens, and none that stays inactive', () => {
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), salesUrl: kept('https://acme.example.test/kept'), ...placement() });
    expect(courseReachSentences(opening)).toContainEqual({ kind: 'sales-address-active', address: { address: 'https://acme.example.test/kept', host: 'acme.example.test', asciiHost: null } });
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), salesUrl: kept('https://acme.example.test/kept'), ...placement() });
    expect(kinds(courseReachSentences(closing))).not.toContain('sales-address-active');
    expect(kinds(courseReachSentences(closing))).not.toContain('sales-address-unused');
  });

  it('says the offer link leaves a shown page when the address is removed, and that visitors see no change without a page', () => {
    const shown = update({ salesUrl: null }, { ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/buy', after: null } });
    expect(courseReachSentences(shown)).toContainEqual({ kind: 'sales-address-removed', pageShown: true });
    const hidden = update({ salesUrl: null }, { ...flags([false, false], [false, false]), salesUrl: { before: 'https://acme.example.test/buy', after: null } });
    expect(courseReachSentences(hidden)).toContainEqual({ kind: 'sales-address-removed', pageShown: false });
  });

  it('archives with the members sentences, and closes a page only for a course that had one', () => {
    const publicCourse = archive({ ...flags([true, true], [false, true]), ...placement(['lesson-a']) });
    expect(courseReachSentences(publicCourse)).toEqual([
      { kind: 'page-closes', previewLessons: [{ id: 'lesson-a', title: null }] },
      { kind: 'members-list-leaves' },
      { kind: 'members-without-page', archived: true },
    ]);
    const privateCourse = archive({ ...flags([false, false], [false, true]), ...placement(['lesson-a']) });
    expect(kinds(courseReachSentences(privateCourse))).toEqual(['no-page', 'members-list-leaves', 'members-without-page']);
  });

  it('restores with the members list sentence, opening a page only for a public course', () => {
    const publicCourse = restore({ ...flags([true, true], [true, false]), ...NO_ADDRESS, ...placement() });
    expect(kinds(courseReachSentences(publicCourse))).toEqual(['page-opens', 'members-list-returns']);
    const privateCourse = restore({ ...flags([false, false], [true, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(privateCourse)).toEqual([
      { kind: 'no-page', archived: false },
      { kind: 'members-list-returns' },
      { kind: 'members-without-page', archived: false },
    ]);
  });

  it('says the public page shows a new name only when the page is shown after the item', () => {
    const shown = update({ name: 'B', salesUrl: null }, { name: { before: 'A', after: 'B' }, ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/', after: null } });
    expect(courseReachSentences(shown)?.[0]).toEqual({ kind: 'renamed', before: 'A', after: 'B', publicPage: true });
    const hidden = update({ name: 'B', publiclyVisible: false }, { name: { before: 'A', after: 'B' }, ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(hidden)?.[0]).toEqual({ kind: 'renamed', before: 'A', after: 'B', publicPage: false });
  });

  it('has no review for a name-only update, another operation or an effect without the facts a sentence needs', () => {
    expect(courseReachSentences(update({ name: 'B' }, { name: { before: 'A', after: 'B' } }))).toBeNull();
    expect(courseReachSentences({ operation: 'course.create', input: { name: 'A' }, effect: {} })).toBeNull();
    expect(courseReachSentences(update({ publiclyVisible: true }, { publiclyVisible: { before: false, after: true } }))).toBeNull();
    expect(courseReachSentences(update({ publiclyVisible: true }, { ...flags([false, true], [false, false]) }))).toBeNull();
    expect(courseReachSentences(archive({ ...flags([true, true], [false, true]), previewLessonIds: kept('lesson-a') }))).toBeNull();
  });
});

describe('courseSalesAddress', () => {
  it('shows the host as stored and, for a host outside ASCII, the ASCII form too', () => {
    expect(courseSalesAddress('https://b\u00FCcher.example/kurs')).toEqual({ address: 'https://b\u00FCcher.example/kurs', host: 'b\u00FCcher.example', asciiHost: 'xn--bcher-kva.example' });
    expect(courseSalesAddress('https://xn--bcher-kva.example/kurs')).toEqual({ address: 'https://xn--bcher-kva.example/kurs', host: 'xn--bcher-kva.example', asciiHost: null });
    expect(courseSalesAddress('https://Acme.Example.Test:8443/a?b=1#c')).toEqual({ address: 'https://Acme.Example.Test:8443/a?b=1#c', host: 'Acme.Example.Test', asciiHost: null });
    expect(courseSalesAddress('not an address')).toEqual({ address: 'not an address', host: null, asciiHost: null });
  });
});

describe('courseSalesUrlPassesProposalRule', () => {
  it('passes an https address without credentials of at most 2,000 characters, and nothing else', () => {
    expect(courseSalesUrlPassesProposalRule('https://acme.example.test/buy')).toBe(true);
    expect(courseSalesUrlPassesProposalRule('https://b\u00FCcher.example/')).toBe(true);
    for (const text of ['http://acme.example.test/', 'https://a:b@acme.example.test/', 'https://a@acme.example.test/', 'https://acme.example.test/\u200Fx', 'ftp://acme.example.test/', `https://acme.example.test/${'a'.repeat(1_975)}`]) {
      expect(courseSalesUrlPassesProposalRule(text), text).toBe(false);
    }
  });
});

describe('courseReachKeptFields', () => {
  it('lists the entries a reach item recorded unchanged and none of another operation', () => {
    const item = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachKeptFields(item)).toEqual(['archived', 'salesUrl', 'placedModuleIds', 'previewLessonIds', 'previewsOpenElsewhere']);
    expect(courseReachKeptFields(update({ name: 'B' }, { name: { before: 'A', after: 'B' }, publiclyVisible: kept(true), archived: kept(false) }))).toEqual([]);
  });
});

describe('reach items of a group', () => {
  const item = (id: string, operation: string, target: string, input: ChangeProposalInput, effect: ChangeProposalEffect) =>
    ({ id, operation, input, effect, target: { kind: 'course', id: target } });

  it('finds an earlier reach item of the same course by live id or reference, never a name-only update', () => {
    const items = [
      item('p1', 'course.update', 'course-1', { id: 'course-1', name: 'A' }, {}),
      item('p2', 'course.update', '$proposal:p0', { id: '$proposal:p0', publiclyVisible: true }, {}),
    ];
    expect(changeProposalCourseReachRepeat(items, { operation: 'course.archive', input: { courseId: 'course-1' }, target: { kind: 'course', id: 'course-1' } })).toBeNull();
    expect(changeProposalCourseReachRepeat(items, { operation: 'course.update', input: { id: '$proposal:p0', salesUrl: null }, target: { kind: 'course', id: '$proposal:p0' } })).toBe('p2');
    expect(changeProposalCourseReachRepeat(items, { operation: 'course.update', input: { id: '$proposal:p0', name: 'B' }, target: { kind: 'course', id: '$proposal:p0' } })).toBeNull();
  });

  it('computes the final state of a shared preview from the group, and keeps it open while a course no item changes still holds it', () => {
    const closeFirst = item('p1', 'course.update', 'course-1', { id: 'course-1', publiclyVisible: false },
      { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a'], [{ lessonId: 'lesson-a', courseId: 'course-2' }, { lessonId: 'lesson-a', courseId: 'course-3' }]) });
    const closeSecond = item('p2', 'course.archive', 'course-2', { courseId: 'course-2' },
      { ...flags([true, true], [false, true]), ...placement(['lesson-a'], [{ lessonId: 'lesson-a', courseId: 'course-3' }]) });
    const summary = courseReachGroupSummary([closeFirst, closeSecond]);
    expect(summary?.lessons).toEqual([{ lesson: { id: 'lesson-a', title: null }, openAfterGroup: true }]);
    expect([...summary?.summarizedLessonIds.get('p1') ?? []]).toEqual(['lesson-a']);
    expect(summary?.summarizedLessonIds.has('p2')).toBe(false);
    const onlyTwo = item('p1', 'course.update', 'course-1', { id: 'course-1', publiclyVisible: false },
      { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a'], [{ lessonId: 'lesson-a', courseId: 'course-2' }]) });
    expect(courseReachGroupSummary([onlyTwo, closeSecond])?.lessons).toEqual([{ lesson: { id: 'lesson-a', title: null }, openAfterGroup: true }]);
    const lastClosed = item('p2', 'course.archive', 'course-2', { courseId: 'course-2' }, { ...flags([true, true], [false, true]), ...placement(['lesson-a']) });
    expect(courseReachGroupSummary([onlyTwo, lastClosed])?.lessons).toEqual([{ lesson: { id: 'lesson-a', title: null }, openAfterGroup: false }]);
    expect(courseReachGroupSummary([closeSecond])?.lessons).toEqual([]);
  });

  it('cannot be computed from an item whose stored effect this release cannot read', () => {
    expect(courseReachGroupSummary([item('p1', 'course.archive', 'course-1', { courseId: 'course-1' }, { archived: { before: false, after: true } })])).toBeNull();
    expect(courseReachGroupSummary([item('p1', 'course.update', 'course-1', { id: 'course-1', name: 'A' }, {})])).toEqual({ lessons: [], summarizedLessonIds: new Map() });
  });
});

describe('codeUnitOrder', () => {
  it('orders by UTF-16 code units, not by locale', () => {
    expect(['b', 'B', 'a', '\u00E4', 'A'].sort(codeUnitOrder)).toEqual(['A', 'B', 'a', 'b', '\u00E4']);
  });
});
