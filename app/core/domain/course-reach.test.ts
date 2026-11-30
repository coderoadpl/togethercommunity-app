import { describe, expect, it } from 'vitest';

import type { ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import { courseSchema } from './course.js';
import {
  changeProposalCourseReachConflict,
  codeUnitOrder,
  courseReachKeptFields,
  courseReachSentences,
  courseSalesAddress,
  type CourseReachSentence,
} from './course-reach.js';
import { courseSalesUrlPassesProposalRule, parsedCourseSalesUrl } from './course-proposal.js';

const kept = <T>(value: T) => ({ before: value, after: value });

const flags = (publiclyVisible: [boolean, boolean], archived: [boolean, boolean]): ChangeProposalEffect => ({
  publiclyVisible: { before: publiclyVisible[0], after: publiclyVisible[1] },
  archived: { before: archived[0], after: archived[1] },
});

const placement = (previews: string[] = [], elsewhere: string[] = [], modules: string[] = ['module-1']): ChangeProposalEffect => ({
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
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b'], ['lesson-b']) });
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
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b'], ['lesson-b']) });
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
      { kind: 'sales-address-active', address: { address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null } },
      { kind: 'member-access-unchanged' },
    ]);
    const unused = update({ salesUrl: 'https://acme.example.test/buy' }, { ...flags([false, false], [false, false]), salesUrl: { before: null, after: 'https://acme.example.test/buy' } });
    expect(courseReachSentences(unused)).toEqual([
      { kind: 'no-page', archived: false },
      { kind: 'sales-address-unused', address: { address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null } },
      { kind: 'member-access-unchanged' },
      { kind: 'members-without-page', archived: false },
    ]);
  });

  it('names a kept address that becomes active when the page opens, and none that stays inactive', () => {
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), salesUrl: kept('https://acme.example.test/kept'), ...placement() });
    expect(courseReachSentences(opening)).toContainEqual({ kind: 'sales-address-active', address: { address: 'https://acme.example.test/kept', site: 'acme.example.test', writtenHost: null } });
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

const ACCEPTED = [
  'https://acme.example.test/buy',
  'https://b\u00FCcher.example/kurs',
  'https://xn--bcher-kva.example/kurs',
  'https://Acme.Example.Test:8443/a?b=1#c',
  'https://acme.example.test/a%20b?q=%40',
  `https://acme.example.test/${'a'.repeat(1_974)}`,
];

describe('courseSalesAddress', () => {
  it('shows the host the URL parser resolves as the site, and the written host beside it only when it differs', () => {
    expect(courseSalesAddress('https://b\u00FCcher.example/kurs')).toEqual({ address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' });
    expect(courseSalesAddress('https://xn--bcher-kva.example/kurs')).toEqual({ address: 'https://xn--bcher-kva.example/kurs', site: 'xn--bcher-kva.example', writtenHost: null });
    expect(courseSalesAddress('https://Acme.Example.Test:8443/a?b=1#c')).toEqual({ address: 'https://Acme.Example.Test:8443/a?b=1#c', site: 'acme.example.test', writtenHost: 'Acme.Example.Test' });
    expect(courseSalesAddress('https://checkout.example.test\\@other.example.test/buy')).toMatchObject({ site: 'checkout.example.test' });
    expect(courseSalesAddress('https://%65vil.example.test/')).toMatchObject({ site: 'evil.example.test' });
  });

  it('gives no site for a stored address the URL parser cannot read, and keeps the address as stored', () => {
    expect(courseSalesAddress('not an address')).toEqual({ address: 'not an address', site: null, writtenHost: null });
    expect(courseSalesAddress('https://')).toEqual({ address: 'https://', site: null, writtenHost: null });
  });

  it.each(ACCEPTED)('shows the parser host as the site of the accepted address %s', (address) => {
    expect(courseSalesUrlPassesProposalRule(address)).toBe(true);
    expect(courseSalesAddress(address).site).toBe(parsedCourseSalesUrl(address)?.hostname);
  });
});

describe('courseSalesUrlPassesProposalRule', () => {
  it.each(ACCEPTED)('passes %s, which the stored course schema accepts as sent', (address) => {
    expect(courseSalesUrlPassesProposalRule(address)).toBe(true);
    expect(courseSchema.shape.salesUrl.parse(address)).toBe(address);
  });

  it.each([
    ['an http address', 'http://acme.example.test/'],
    ['another scheme', 'ftp://acme.example.test/'],
    ['no slashes after the scheme', 'https:acme.example.test'],
    ['one slash after the scheme', 'https:/acme.example.test/'],
    ['an upper-case scheme', 'HTTPS://acme.example.test/'],
    ['a backslash before the at sign', 'https://checkout.example.test\\@other.example.test/buy'],
    ['a backslash in the path', 'https://acme.example.test/a\\b'],
    ['a user name and password', 'https://a:b@acme.example.test/'],
    ['a user name alone', 'https://a@acme.example.test/'],
    ['a password alone', 'https://:b@acme.example.test/'],
    ['a percent sign in the host', 'https://%65vil.example.test/'],
    ['an unpaired surrogate', 'https://acme.example.test/\uD800'],
    ['a direction mark', 'https://acme.example.test/\u200Fx'],
    ['a control character', 'https://acme.example.test/\u0007'],
    ['a space', 'https://acme.example.test/a b'],
    ['no host', 'https:///buy'],
    ['over 2,000 characters', `https://acme.example.test/${'a'.repeat(1_975)}`],
  ])('refuses %s', (_label, address) => {
    expect(courseSalesUrlPassesProposalRule(address)).toBe(false);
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
  const closing = (id: string, target: string, previews: string[]) =>
    item(id, 'course.update', target, { id: target, publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(previews) });
  const archiving = (target: string, previews: string[]) =>
    ({ operation: 'course.archive', input: { courseId: target }, target: { kind: 'course', id: target }, effect: { ...flags([true, true], [false, true]), ...placement(previews) } });

  it('refuses a second reach item of a course by live id or reference, never counting a name-only update', () => {
    const items = [
      item('p1', 'course.update', 'course-1', { id: 'course-1', name: 'A' }, {}),
      item('p2', 'course.update', '$proposal:p0', { id: '$proposal:p0', publiclyVisible: true }, {}),
    ];
    expect(changeProposalCourseReachConflict(items, { operation: 'course.archive', input: { courseId: 'course-1' }, target: { kind: 'course', id: 'course-1' } })).toBeNull();
    expect(changeProposalCourseReachConflict(items, { operation: 'course.update', input: { id: '$proposal:p0', salesUrl: null }, target: { kind: 'course', id: '$proposal:p0' } }))
      .toEqual({ kind: 'course_reach_repeated', existingId: 'p2' });
  });

  it('refuses a name-only update after a reach item of its course, and allows one before it or of another course', () => {
    const items = [closing('p1', 'course-1', [])];
    const rename = (target: string) => ({ operation: 'course.update', input: { id: target, name: 'B' }, target: { kind: 'course', id: target } });
    expect(changeProposalCourseReachConflict(items, rename('course-1'))).toEqual({ kind: 'course_rename_after_reach', existingId: 'p1' });
    expect(changeProposalCourseReachConflict(items, rename('course-2'))).toBeNull();
    expect(changeProposalCourseReachConflict([item('p0', 'course.update', 'course-1', { id: 'course-1', name: 'A' }, {})], archiving('course-1', []))).toBeNull();
  });

  it('refuses a reach item whose course shares a preview lesson with the course of an earlier reach item, and allows courses that share none', () => {
    const items = [closing('p1', 'course-1', ['lesson-a', 'lesson-b'])];
    expect(changeProposalCourseReachConflict(items, archiving('course-2', ['lesson-b']))).toEqual({ kind: 'course_reach_shares_preview', existingId: 'p1' });
    expect(changeProposalCourseReachConflict(items, archiving('course-2', ['lesson-c']))).toBeNull();
    expect(changeProposalCourseReachConflict([closing('p1', 'course-1', [])], archiving('course-2', []))).toBeNull();
  });

  it('refuses a reach item whose effect, or an earlier reach item\'s effect, the review cannot read', () => {
    const unreadable = { ...archiving('course-2', []), effect: { archived: { before: false, after: true } } };
    expect(changeProposalCourseReachConflict([], unreadable)).toEqual({ kind: 'course_reach_unreadable' });
    const earlier = { ...closing('p1', 'course-1', []), effect: { publiclyVisible: { before: true, after: false } } };
    expect(changeProposalCourseReachConflict([earlier], archiving('course-2', []))).toEqual({ kind: 'course_reach_unreadable' });
    expect(changeProposalCourseReachConflict([earlier], { operation: 'course.archive', input: { courseId: 'course-2' }, target: { kind: 'course', id: 'course-2' } })).toBeNull();
  });
});

describe('codeUnitOrder', () => {
  it('orders by UTF-16 code units, not by locale', () => {
    expect(['b', 'B', 'a', '\u00E4', 'A'].sort(codeUnitOrder)).toEqual(['A', 'B', 'a', 'b', '\u00E4']);
  });
});
