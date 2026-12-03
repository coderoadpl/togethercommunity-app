import { describe, expect, it } from 'vitest';

import type { ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import { courseSchema } from './course.js';
import {
  changeProposalCourseReachConflict,
  codeUnitOrder,
  courseGroupFollowUp,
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
    ]);
  });

  it('closes the page of a public course, naming the previews that close and those another public course keeps open', () => {
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement(['lesson-a', 'lesson-b'], ['lesson-b']) });
    expect(courseReachSentences(closing)).toEqual([
      { kind: 'page-closes', previewLessons: [{ id: 'lesson-a', title: null }] },
      { kind: 'previews-stay-open', lessons: [{ id: 'lesson-b', title: null }] },
      { kind: 'member-access-unchanged' },
      { kind: 'members-see-outline' },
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

  it('describes a set, changed or removed address by itself, whatever happens to the page', () => {
    const set = update({ salesUrl: 'https://acme.example.test/buy' }, { ...flags([false, false], [false, false]), salesUrl: { before: null, after: 'https://acme.example.test/buy' } });
    expect(courseReachSentences(set)).toEqual([
      { kind: 'no-page', archived: false },
      { kind: 'sales-address-set', address: { address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null } },
      { kind: 'member-access-unchanged' },
    ]);
    const changed = update({ salesUrl: 'https://acme.example.test/new' }, { ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/old', after: 'https://acme.example.test/new' } });
    expect(courseReachSentences(changed)).toEqual([
      {
        kind: 'sales-address-changed',
        before: { address: 'https://acme.example.test/old', site: 'acme.example.test', writtenHost: null },
        address: { address: 'https://acme.example.test/new', site: 'acme.example.test', writtenHost: null },
      },
      { kind: 'member-access-unchanged' },
    ]);
  });

  it('names the removed address when the page closes in the same item, and never says visitors see no change', () => {
    const closing = update({ publiclyVisible: false, salesUrl: null }, { ...flags([true, false], [false, false]), salesUrl: { before: 'https://acme.example.test/buy', after: null }, ...placement() });
    expect(courseReachSentences(closing)).toEqual([
      { kind: 'page-closes', previewLessons: [] },
      { kind: 'sales-address-removed', before: { address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null } },
      { kind: 'member-access-unchanged' },
      { kind: 'members-see-outline' },
    ]);
    expect(kinds(courseReachSentences(closing))).not.toContain('no-page');
  });

  it('opens the page and removes an old address without claiming a link leaves a page that did not exist', () => {
    const opening = update({ publiclyVisible: true, salesUrl: null }, { ...flags([false, true], [false, false]), salesUrl: { before: 'https://acme.example.test/old', after: null }, ...placement() });
    expect(courseReachSentences(opening)).toEqual([
      { kind: 'page-opens', modules: [{ id: 'module-1', title: null }], previewLessons: [] },
      { kind: 'sales-address-removed', before: { address: 'https://acme.example.test/old', site: 'acme.example.test', writtenHost: null } },
      { kind: 'member-access-unchanged' },
    ]);
  });

  it('names a kept address when the page is shown after the item, and none on a page that stays closed', () => {
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), salesUrl: kept('https://acme.example.test/kept'), ...placement() });
    expect(courseReachSentences(opening)).toContainEqual({ kind: 'sales-address-kept', address: { address: 'https://acme.example.test/kept', site: 'acme.example.test', writtenHost: null } });
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), salesUrl: kept('https://acme.example.test/kept'), ...placement() });
    expect(kinds(courseReachSentences(closing))?.filter((kind) => kind.startsWith('sales-address'))).toEqual([]);
    const unknown = restore({ ...flags([true, true], [true, false]), salesUrl: kept('not an address'), ...placement() });
    expect(courseReachSentences(unknown)).toContainEqual({ kind: 'sales-address-kept', address: { address: 'not an address', site: null, writtenHost: null } });
  });

  it('archives with the members sentences, and closes a page only for a course that had one', () => {
    const publicCourse = archive({ ...flags([true, true], [false, true]), ...placement(['lesson-a']) });
    expect(courseReachSentences(publicCourse)).toEqual([
      { kind: 'page-closes', previewLessons: [{ id: 'lesson-a', title: null }] },
      { kind: 'members-list-leaves' },
      { kind: 'members-see-outline' },
    ]);
    const privateCourse = archive({ ...flags([false, false], [false, true]), ...placement(['lesson-a']) });
    expect(kinds(courseReachSentences(privateCourse))).toEqual(['no-page', 'members-list-leaves', 'members-see-outline']);
  });

  it('restores with the members list sentence, opening a page only for a public course', () => {
    const publicCourse = restore({ ...flags([true, true], [true, false]), ...NO_ADDRESS, ...placement() });
    expect(kinds(courseReachSentences(publicCourse))).toEqual(['page-opens', 'members-list-returns']);
    const privateCourse = restore({ ...flags([false, false], [true, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(privateCourse)).toEqual([
      { kind: 'no-page', archived: false },
      { kind: 'members-list-returns' },
    ]);
  });

  it('says the public page shows a new name only when the page is shown after the item', () => {
    const shown = update({ name: 'B', salesUrl: null }, { name: { before: 'A', after: 'B' }, ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/', after: null } });
    expect(courseReachSentences(shown)?.[0]).toEqual({ kind: 'renamed', before: 'A', after: 'B', publicPage: true });
    const hidden = update({ name: 'B', publiclyVisible: false }, { name: { before: 'A', after: 'B' }, ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(hidden)?.[0]).toEqual({ kind: 'renamed', before: 'A', after: 'B', publicPage: false });
  });

  it('shows line breaks and direction overrides of the earlier course name as visible labels', () => {
    const before = `A${String.fromCodePoint(0x0a)}${String.fromCodePoint(0x202e)}Z`;
    const renamed = update({ name: 'B', publiclyVisible: false }, { name: { before, after: 'B' }, ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(courseReachSentences(renamed)?.[0]).toEqual({ kind: 'renamed', before: 'A[U+000A][U+202E]Z', after: 'B', publicPage: false });
  });

  it('says only that member access does not change unless the item makes the course private, archives it or restores it', () => {
    const members = (sentences: CourseReachSentence[] | null) => kinds(sentences)?.filter((kind) => kind.startsWith('member')) ?? null;
    const hiddenAddress = update({ salesUrl: 'https://acme.example.test/buy' }, { ...flags([false, false], [false, false]), salesUrl: { before: null, after: 'https://acme.example.test/buy' }, previewLessonIds: kept([]) });
    expect(members(courseReachSentences(hiddenAddress))).toEqual(['member-access-unchanged']);
    const archivedAddress = update({ name: 'B', salesUrl: null }, { name: { before: 'A', after: 'B' }, ...flags([false, false], [true, true]), salesUrl: { before: 'https://acme.example.test/buy', after: null } });
    expect(members(courseReachSentences(archivedAddress))).toEqual(['member-access-unchanged']);
    const opening = update({ publiclyVisible: true }, { ...flags([false, true], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(members(courseReachSentences(opening))).toEqual(['member-access-unchanged']);
    const closing = update({ publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(members(courseReachSentences(closing))).toEqual(['member-access-unchanged', 'members-see-outline']);
    const archivedClosing = update({ publiclyVisible: false }, { ...flags([true, false], [true, true]), ...NO_ADDRESS, ...placement() });
    expect(members(courseReachSentences(archivedClosing))).toEqual(['member-access-unchanged', 'members-see-outline']);
    expect(members(courseReachSentences(archive({ ...flags([false, false], [false, true]), ...placement() })))).toEqual(['members-list-leaves', 'members-see-outline']);
    expect(members(courseReachSentences(restore({ ...flags([true, true], [true, false]), ...NO_ADDRESS, ...placement() })))).toEqual(['members-list-returns']);
  });

  it('describes an address before a change or removal the way it describes the address after it', () => {
    const changed = (before: string) => update({ salesUrl: 'https://acme.example.test/new' }, {
      ...flags([true, true], [false, false]), salesUrl: { before, after: 'https://acme.example.test/new' }, previewLessonIds: kept([]),
    });
    expect(courseReachSentences(changed('https://b\u00FCcher.example/kurs'))?.[0]).toEqual({
      kind: 'sales-address-changed',
      before: { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' },
      address: { address: 'https://acme.example.test/new', site: 'acme.example.test', writtenHost: null },
    });
    expect(courseReachSentences(changed('https://[legacy'))?.[0]).toMatchObject({ before: { address: 'https://[legacy', site: null, writtenHost: null } });
    const removed = (before: string) => update({ salesUrl: null }, { ...flags([true, true], [false, false]), salesUrl: { before, after: null }, previewLessonIds: kept([]) });
    expect(courseReachSentences(removed('https://b\u00FCcher.example/kurs'))?.[0]).toEqual({
      kind: 'sales-address-removed',
      before: { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' },
    });
    expect(courseReachSentences(removed('https://[legacy'))?.[0]).toEqual({ kind: 'sales-address-removed', before: { address: 'https://[legacy', site: null, writtenHost: null } });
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
    expect(courseSalesAddress('https://Acme.Example.Test:8443/a?b=1#c')).toEqual({ address: 'https://Acme.Example.Test:8443/a?b=1#c', site: 'acme.example.test:8443', writtenHost: 'Acme.Example.Test:8443' });
    expect(courseSalesAddress('https://%65vil.example.test/')).toMatchObject({ site: 'evil.example.test' });
  });

  it('includes a port other than the default in the site, and shows a written default port as the written host', () => {
    expect(courseSalesAddress('https://acme.example.test:8443/buy')).toEqual({ address: 'https://acme.example.test:8443/buy', site: 'acme.example.test:8443', writtenHost: null });
    expect(courseSalesAddress('https://acme.example.test:443/buy')).toEqual({ address: 'https://acme.example.test:443/buy', site: 'acme.example.test', writtenHost: 'acme.example.test:443' });
    expect(courseSalesAddress('https://acme.example.test/buy')).toEqual({ address: 'https://acme.example.test/buy', site: 'acme.example.test', writtenHost: null });
  });

  it('reads a bracketed IPv6 host with its port, showing a written form the parser shortens', () => {
    expect(courseSalesAddress('https://[2001:db8::1]:8443/buy')).toEqual({ address: 'https://[2001:db8::1]:8443/buy', site: '[2001:db8::1]:8443', writtenHost: null });
    expect(courseSalesAddress('https://[2001:0db8:0:0::1]/buy')).toEqual({ address: 'https://[2001:0db8:0:0::1]/buy', site: '[2001:db8::1]', writtenHost: '[2001:0db8:0:0::1]' });
  });

  it('ends the written host where the parser ends the authority, so a stored backslash never puts a path into it', () => {
    expect(courseSalesAddress('https://checkout.example.test\\@other.example.test/buy'))
      .toEqual({ address: 'https://checkout.example.test\\@other.example.test/buy', site: 'checkout.example.test', writtenHost: null });
    expect(courseSalesAddress('https://Checkout.example.test\\@other.example.test/buy'))
      .toEqual({ address: 'https://Checkout.example.test\\@other.example.test/buy', site: 'checkout.example.test', writtenHost: 'Checkout.example.test' });
    expect(courseSalesAddress('https://agent:secret@Acme.example.test/legacy'))
      .toEqual({ address: 'https://agent:secret@Acme.example.test/legacy', site: 'acme.example.test', writtenHost: 'Acme.example.test' });
  });

  it('shows the parser host alone when the written authority cannot be identified the way the parser reads it', () => {
    expect(courseSalesAddress('https:/Acme.example.test/buy')).toEqual({ address: 'https:/Acme.example.test/buy', site: 'acme.example.test', writtenHost: null });
    expect(courseSalesAddress('https:///Acme.example.test/buy')).toEqual({ address: 'https:///Acme.example.test/buy', site: 'acme.example.test', writtenHost: null });
  });

  it('gives no site for a stored address the URL parser cannot read, and keeps the address as stored', () => {
    expect(courseSalesAddress('not an address')).toEqual({ address: 'not an address', site: null, writtenHost: null });
    expect(courseSalesAddress('https://')).toEqual({ address: 'https://', site: null, writtenHost: null });
  });

  it.each(ACCEPTED)('shows the parser host as the site of the accepted address %s', (address) => {
    expect(courseSalesUrlPassesProposalRule(address)).toBe(true);
    expect(courseSalesAddress(address).site).toBe(parsedCourseSalesUrl(address)?.host);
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
  const addressing = (id: string, target: string, previews: string[] | null) => item(id, 'course.update', target, { id: target, salesUrl: null }, {
    ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/buy', after: null }, ...(previews === null ? {} : { previewLessonIds: kept(previews) }),
  });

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

  it('refuses an address-only item and another reach item of courses that share a preview lesson, in either order', () => {
    expect(changeProposalCourseReachConflict([addressing('p1', 'course-1', ['lesson-a'])], archiving('course-2', ['lesson-a'])))
      .toEqual({ kind: 'course_reach_shares_preview', existingId: 'p1' });
    expect(changeProposalCourseReachConflict([closing('p1', 'course-1', ['lesson-a'])], addressing('p2', 'course-2', ['lesson-a'])))
      .toEqual({ kind: 'course_reach_shares_preview', existingId: 'p1' });
    expect(changeProposalCourseReachConflict([addressing('p1', 'course-1', ['lesson-a'])], addressing('p2', 'course-2', ['lesson-b']))).toBeNull();
  });

  it('refuses a reach item of a group when it or an earlier reach item recorded no preview list, instead of reading the list as empty', () => {
    expect(courseReachSentences(addressing('p1', 'course-1', null))).not.toBeNull();
    expect(changeProposalCourseReachConflict([addressing('p1', 'course-1', null)], archiving('course-2', []))).toEqual({ kind: 'course_reach_unreadable' });
    expect(changeProposalCourseReachConflict([closing('p1', 'course-1', [])], addressing('p2', 'course-2', null))).toEqual({ kind: 'course_reach_unreadable' });
    expect(changeProposalCourseReachConflict([], addressing('p2', 'course-2', null))).toEqual({ kind: 'course_reach_unreadable' });
  });

  it('refuses a reach item whose effect, or an earlier reach item\'s effect, the review cannot read', () => {
    const unreadable = { ...archiving('course-2', []), effect: { archived: { before: false, after: true } } };
    expect(changeProposalCourseReachConflict([], unreadable)).toEqual({ kind: 'course_reach_unreadable' });
    const earlier = { ...closing('p1', 'course-1', []), effect: { publiclyVisible: { before: true, after: false } } };
    expect(changeProposalCourseReachConflict([earlier], archiving('course-2', []))).toEqual({ kind: 'course_reach_unreadable' });
    expect(changeProposalCourseReachConflict([earlier], { operation: 'course.archive', input: { courseId: 'course-2' }, target: { kind: 'course', id: 'course-2' } })).toBeNull();
  });
});

describe('courseGroupFollowUp', () => {
  const entry = (id: string, operation: string, target: string | null, input: ChangeProposalInput, effect: ChangeProposalEffect = {}) =>
    ({ id, operation, input, effect, target: { kind: 'course', id: target } });
  const rename = entry('p1', 'course.update', 'course-1', { id: 'course-1', name: 'B' }, { name: { before: 'A', after: 'B' }, ...flags([true, true], [false, false]) });
  const closing = entry('p2', 'course.update', 'course-1', { id: 'course-1', publiclyVisible: false }, { ...flags([true, false], [false, false]), ...NO_ADDRESS, ...placement() });
  const archiving = entry('p2', 'course.archive', 'course-1', { courseId: 'course-1' }, { ...flags([true, true], [false, true]), ...placement() });
  const addressing = entry('p2', 'course.update', 'course-1', { id: 'course-1', salesUrl: null }, {
    ...flags([true, true], [false, false]), salesUrl: { before: 'https://acme.example.test/buy', after: null }, previewLessonIds: kept([]),
  });

  it('says a later item changes the public page of a renamed course when it closes or archives it', () => {
    expect(courseGroupFollowUp([rename, closing], 0)).toBe('page-changes');
    expect(courseGroupFollowUp([rename, archiving], 0)).toBe('page-changes');
    expect(courseGroupFollowUp([rename, { ...closing, target: { kind: 'course', id: 'course-2' } }], 0)).toBeNull();
  });

  it('keeps the audience of a rename when the later item only changes the address, and marks a later rename', () => {
    expect(courseGroupFollowUp([rename, addressing], 0)).toBeNull();
    const renamingAgain = { ...addressing, input: { id: 'course-1', name: 'C', salesUrl: null }, effect: { ...addressing.effect, name: { before: 'B', after: 'C' } } };
    expect(courseGroupFollowUp([rename, renamingAgain], 0)).toBe('renamed');
    expect(courseGroupFollowUp([rename, closing], 1)).toBeNull();
  });

  it('keeps the audience of a rename when a later address update repeats the new name, which its effect does not change', () => {
    const repeatingName = { ...addressing, input: { id: 'course-1', name: 'B', salesUrl: null } };
    expect(courseGroupFollowUp([rename, repeatingName], 0)).toBeNull();
    const unchangedEntry = { ...repeatingName, effect: { ...addressing.effect, name: { before: 'B', after: 'B' } } };
    expect(courseGroupFollowUp([rename, unchangedEntry], 0)).toBeNull();
  });

  it('says a later item opens the page of a course the group creates', () => {
    const created = entry('p0', 'course.create', null, { name: 'A' });
    const opening = entry('p3', 'course.update', '$proposal:p0', { id: '$proposal:p0', publiclyVisible: true }, { ...flags([false, true], [false, false]), ...NO_ADDRESS, ...placement() });
    expect(courseGroupFollowUp([created, opening], 0)).toBe('page-changes');
    expect(courseGroupFollowUp([created], 0)).toBeNull();
  });

  it('gives a description item no follow-up when a later item renames the same course, and keeps the rename review of the course', () => {
    const describing = entry('p0', 'course.update', 'course-1', { id: 'course-1', description: 'Wheel basics' }, {
      description: { before: '', after: 'Wheel basics' }, ...flags([true, true], [false, false]),
    });
    expect(courseGroupFollowUp([describing, rename], 0)).toBeNull();
    expect(courseGroupFollowUp([rename, describing], 0)).toBeNull();
  });

  it('counts a later visibility item whose effect the review cannot read as one that changes the page', () => {
    expect(courseGroupFollowUp([rename, { ...closing, effect: { publiclyVisible: { before: true, after: false } } }], 0)).toBe('page-changes');
  });
});

describe('codeUnitOrder', () => {
  it('orders by UTF-16 code units, not by locale', () => {
    expect(['b', 'B', 'a', '\u00E4', 'A'].sort(codeUnitOrder)).toEqual(['A', 'B', 'a', 'b', '\u00E4']);
  });
});
