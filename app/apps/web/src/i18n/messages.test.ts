import { describe, expect, it } from 'vitest';

import { EMAIL_SEND_SOURCE_KINDS, MAX_CUSTOM_DOMAINS_PER_TENANT, SHIPX_SENDER_FIELDS } from '#core/domain/index.js';

import { en } from './en.js';
import { format, type Messages } from './messages.js';
import { pl } from './pl.js';
import { expectedCourseReviewPl } from './course-review-copy.expected.pl.js';
import { GENDERED_PAST_TENSE, SIGN_IN_LINK_TERM } from './sign-in-copy-rules.pl.js';

/**
 * The `: Messages` annotation on each dictionary already makes a missing key a
 * compile error; this `satisfies` re-states that contract at the call site and
 * the runtime check below backstops structural drift (e.g. a key present as a
 * plain string in one language and a param function in the other).
 */
const dictionaries = { pl, en } satisfies Record<string, Messages>;

const keyShape = (value: unknown): unknown => {
  if (typeof value === 'function') return 'fn';
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, keyShape(child)]),
    );
  }
  return 'leaf';
};

const plainStrings = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(plainStrings);
  return [];
};

describe('i18n dictionaries', () => {
  it.each(Object.entries(dictionaries))('uses the campaign-runs navigation label for the page heading in %s', (_locale, messages) => {
    expect(messages.marketing.activity.title).toBe(messages.sections.marketingActivity);
  });

  it('describes archived contacts without claiming list assignment', () => {
    expect(en.directory.contactArchived).toBe('This address is archived and was not restored.');
  });
  it('names both legal settings destinations', () => {
    expect(en.directory.legalSettingsLink).toBe('Terms and privacy policy →');
  });
  it.each([
    'team.admin_invited',
    'team.admin_activated',
    'team.invitation_revoked',
    'team.admin_added',
    'team.admin_removed',
  ] as const)('uses an event noun for the Polish %s audit label', (kind) => {
    const label = pl.members.auditLogKind[kind];

    expect(label.split(' ')).toHaveLength(2);
    expect(label.split(' ')[0]).toMatch(/(?:ja|nie|cie)$/u);
    expect(label).not.toBe(pl.tenantTeam.revokeInvitation);
    expect(label).not.toBe(pl.tenantTeam.invitationSent);
  });

  it('writes email without a hyphen across the English account copy', () => {
    expect(plainStrings(en.account).filter((text) => /e-mail/iu.test(text))).toEqual([]);
    expect(en.account.erasureConfirmLabel).toBe('Retype your email address');
  });

  it('names two-factor authentication and the setup link in English and translates the backup-code and session sign-out labels into Polish', () => {
    expect(en.security.disableTwoFactorConfirm).toContain('two-factor authentication');
    expect(en.security.otpauthUriLabel).toBe('Setup link (advanced)');
    expect(pl.security.backupCodesSaved).not.toBe(en.security.backupCodesSaved);
    expect(pl.security.sessionsRevokeOthers).not.toBe(en.security.sessionsRevokeOthers);
  });

  it('never names the retired sending-settings page', () => {
    expect(plainStrings(en).filter((text) => text.includes('Sending settings'))).toEqual([]);
  });

  it('keeps the sign-in step copy neutral about the typed address', () => {
    const enumerating = [
      /this account/iu,
      /has no password/iu,
      /does not exist/iu,
    ];
    const stepCopy = Object.values(dictionaries).flatMap((messages) => [
      messages.auth.signInRateLimitedRetryIn({ delay: '30 s' }),
      messages.auth.signInRateLimitedTitle,
      messages.auth.signInRateLimitedRetryNow,
      messages.auth.signInRateLimitedLeadRetryIn({ delay: '30 s' }),
      messages.auth.signInRateLimitedLeadWait,
      messages.auth.signInRateLimitedChooseMethod,
      messages.auth.magicLinkExpiredOnStep,
      messages.auth.methodLead,
      messages.auth.methodMagicLinkBody,
      messages.auth.methodPasswordBody,
      messages.auth.methodPasskeyBody,
    ]);

    for (const text of stepCopy) {
      expect([text, enumerating.filter((pattern) => pattern.test(text))]).toEqual([text, []]);
    }
  });

  it('keeps the sign-in copy consistent: one link term, one example address, neutral Polish', () => {
    expect(plainStrings(en.auth).filter((text) => text.includes('e-mail'))).toEqual([]);
    expect([pl.auth.signInLead, pl.auth.methodPasswordBody].filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    for (const messages of Object.values(dictionaries)) {
      expect(messages.auth.emailInvalid).toContain(messages.auth.emailPlaceholder);
      expect(messages.auth.magicLinkExpiredOnStep).toContain(messages.auth.methodMagicLinkTitle);
    }
    for (const text of [en.auth.methodMagicLinkTitle, en.auth.magicLinkFetching, en.auth.openMagicLink]) {
      expect(text).toContain('sign-in link');
    }
    for (const text of [pl.auth.methodMagicLinkTitle, pl.auth.magicLinkFetching, pl.auth.openMagicLink]) {
      expect(text).toContain(SIGN_IN_LINK_TERM);
    }
  });

  it('labels exactly the e-mail send source kinds in every language', () => {
    const expected = EMAIL_SEND_SOURCE_KINDS
      .map((kind) => kind.replaceAll(/-(?<letter>.)/gu, (_match, letter: string) => letter.toUpperCase()))
      .sort();

    for (const messages of Object.values(dictionaries)) {
      expect(Object.keys(messages.marketing.sourceKindLabels).sort()).toEqual(expected);
    }
  });

  it('counts lessons inline in lowercase with the right plural form', () => {
    expect([1, 3, 12, 22].map((count) => en.courseOverview.lessonCount({ count }))).toEqual([
      '1 lesson', '3 lessons', '12 lessons', '22 lessons',
    ]);
    const polishNouns = [1, 3, 12, 22].map((count) => {
      const text = pl.courseOverview.lessonCount({ count });
      expect(text.startsWith(`${count} `)).toBe(true);
      const noun = text.slice(`${count} `.length);
      expect(noun).toMatch(/^\S+$/u);
      expect(noun).toBe(noun.toLocaleLowerCase('pl'));
      return noun;
    });
    const [one, few, many, twentyTwo] = polishNouns;
    expect(new Set([one, few, many]).size).toBe(3);
    expect(twentyTwo).toBe(few);
  });

  it('states the custom domain limit in the Studio copy of both languages', () => {
    expect(en.tenantDomains.limitReached({ max: MAX_CUSTOM_DOMAINS_PER_TENANT }))
      .toBe('A workspace can hold at most 6 custom domains.');
    const polish = pl.tenantDomains.limitReached({ max: MAX_CUSTOM_DOMAINS_PER_TENANT });
    expect(polish).toContain(' 6 ');
    expect(polish).not.toBe(pl.tenantDomains.limitReached({ max: 3 }).replace(' 3 ', ' 6 '));
  });

  it('starts every open-thread link name with the visible link text', () => {
    for (const messages of [en, pl]) {
      for (const excerpt of ['', 'First words…']) {
        expect(messages.community.openThreadAria({ author: 'Olivia', excerpt })).toMatch(
          new RegExp(`^${messages.community.openThread}`, 'u'),
        );
      }
    }
  });

  it('labels every InPost sender field and words the sender confirmation in every language without gendered Polish', () => {
    for (const messages of Object.values(dictionaries)) {
      expect(Object.keys(messages.changeProposals.senderField)).toEqual([...SHIPX_SENDER_FIELDS]);
      expect(new Set(Object.values(messages.changeProposals.senderChange)).size).toBe(5);
      const sender = { name: 'Acme Studio', company: 'Acme Press', email: 'parcels@acme.example.test', phone: '600000001', street: 'Main', building: '1', postCode: '00-001', city: 'Warsaw' };
      for (const build of [messages.changeProposals.approveSenderSet, messages.changeProposals.approveSenderReplaceUnreadable]) {
        const text = build(sender);
        for (const value of Object.values(sender)) expect(text).toContain(value);
        const withoutCompany = build({ ...sender, company: null });
        expect(withoutCompany).not.toContain('Acme Press');
        expect(withoutCompany).not.toMatch(/\{\w+\}|, ,/u);
      }
      expect(messages.changeProposals.approveSenderCutover.startsWith(messages.changeProposals.approveSenderRemoveCutover)).toBe(true);
    }
    const polish = pl.changeProposals;
    expect([
      polish.senderUnreadablePending, polish.senderUnreadableDecided, polish.senderSharedNote, polish.approveSenderRemove,
      polish.approveSenderCutover, polish.approveSenderChange({ fields: polish.senderField.phone }), polish.approveSenderNoVisibleChange,
    ].filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    expect(polish.approveSenderCutover).not.toBe(en.changeProposals.approveSenderCutover);
  });

  it('words the course review and its confirmation in every language with the names in place and without gendered Polish', () => {
    for (const messages of Object.values(dictionaries)) {
      const t = messages.changeProposals;
      expect(t.approveCourseCreate({ name: 'NAME' })).toContain('NAME');
      expect(t.approveCourseRename({ before: 'BEFORE', after: 'AFTER' })).toMatch(/BEFORE.*AFTER/u);
      expect(t.accessCreatedCourse({ name: 'NAME', position: 2 })).toMatch(/NAME.*2/u);
      expect(t.accessCreatedCourseUnnamed({ position: 2 })).toContain('2');
      expect(t.accessRenamedCourse({ name: 'NAME', position: 2 })).toMatch(/NAME.*2/u);
      expect(new Set([t.courseRenameSeen, t.courseRenamePublic, t.courseRenameMaybePublic, t.courseRenameReachChanged]).size).toBe(4);
      for (const text of [t.approveCourseCreate({ name: 'NAME' }), t.approveCourseRename({ before: 'A', after: 'B' })]) expect(text).not.toMatch(/\{\w+\}/u);
    }
    const polish = pl.changeProposals;
    const english = en.changeProposals;
    const polishTexts = [
      polish.courseCreatePrivate, polish.courseRenameSeen, polish.courseRenamePublic, polish.courseRenameMaybePublic,
      polish.approveCourseCreate({ name: 'NAME' }), polish.approveCourseRename({ before: 'A', after: 'B' }),
      polish.accessCreatedCourse({ name: 'NAME', position: 1 }), polish.accessCreatedCourseUnnamed({ position: 1 }),
      polish.accessRenamedCourse({ name: 'NAME', position: 1 }), polish.courseRenameReachChanged,
      polish.operation['course.create'], polish.operation['course.update'],
    ];
    expect(polishTexts.filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    expect(polish.courseCreatePrivate).not.toBe(english.courseCreatePrivate);
    for (const text of [english.courseCreatePrivate, polish.courseCreatePrivate]) expect(text).not.toMatch(/nobody|nikt/u);
    expect(english.courseCreatePrivate).toBe('It has no modules or lessons and is not on the public course list. Staff see it in the panel at once, and a signed-in member of this workspace who has its id can read its name.');
    expect(english.courseRenameMaybePublic).toContain('public and not archived');
    for (const key of ['courseRenameMaybePublic', 'courseRenameReachChanged'] as const) expect(polish[key]).not.toBe(english[key]);
  });

  it('words every course reach sentence in every language with its names in place, never says nobody, and keeps Polish neutral', () => {
    const address = (site: string | null, written: string | null) => ({ address: 'ADDRESS', site, written });
    const earlier = (site: string | null, written: string | null) => ({ address: 'EARLIER', site, written });
    const forms = [[null, null], ['SITE', null], ['SITE', 'WRITTEN']] as const;
    const texts = (t: Messages['changeProposals']): string[] => [
      t.courseReachOnceApproved, t.courseReachStated, t.courseReachUpdateTitle,
      t.courseReachRenamed({ before: 'BEFORE', after: 'AFTER' }), t.courseReachRenamedPublic({ before: 'BEFORE', after: 'AFTER' }),
      ...[0, 1, 2].flatMap((count) => [t.courseReachPageOpens({ names: 'NAMES', count }), t.courseReachPagePreviews({ names: 'NAMES', count })]),
      t.courseReachPageCheck,
      ...[1, 2].flatMap((count) => [
        t.courseReachPreviewsAlreadyOpen({ names: 'NAMES', count }), t.courseReachPreviewsStayOpen({ names: 'NAMES', count }),
      ]),
      ...[0, 1, 2].map((count) => t.courseReachPageCloses({ names: 'NAMES', count })),
      t.courseReachNoPageArchived, t.courseReachNoPagePrivate, t.courseReachOpensWhenRestored, t.courseReachClosedWhenRestored,
      ...forms.flatMap(([site, written]) => [
        t.courseReachSalesAddressSet(address(site, written)), t.courseReachSalesAddressKept(address(site, written)),
        t.courseReachSalesAddressRemoved(earlier(site, written)),
        ...forms.map(([beforeSite, beforeWritten]) => t.courseReachSalesAddressChanged({ before: earlier(beforeSite, beforeWritten), after: address(site, written) })),
      ]),
      t.courseReachMemberAccessUnchanged, t.courseReachMembersSeeOutline, t.courseReachMembersListLeaves, t.courseReachMembersListReturns,
      t.courseLaterStepChangesPage, t.approveCourseReach({ course: 'COURSE' }), t.approveCourseReachUnnamed,
    ];
    for (const messages of Object.values(dictionaries)) {
      const t = messages.changeProposals;
      for (const text of texts(t)) {
        expect(text).not.toMatch(/\{\w+\}/u);
        expect(text).not.toMatch(/nobody|no one|\bnikt/iu);
        expect(text).not.toMatch(/product|produkt/iu);
      }
      expect(t.courseReachRenamed({ before: 'BEFORE', after: 'AFTER' })).toMatch(/BEFORE.*AFTER/u);
      expect(t.courseReachPageOpens({ names: 'NAMES', count: 2 })).toContain('NAMES');
      expect(t.courseReachPageOpens({ names: 'NAMES', count: 0 })).not.toContain('NAMES');
      expect(t.courseReachPagePreviews({ names: 'NAMES', count: 1 })).toContain('NAMES');
      expect(t.courseReachPagePreviews({ names: 'NAMES', count: 0 })).not.toContain('NAMES');
      expect(t.courseReachPageCloses({ names: 'NAMES', count: 0 })).not.toContain('NAMES');
      expect(t.courseReachPageCloses({ names: 'NAMES', count: 1 })).toContain('NAMES');
      expect(t.courseReachSalesAddressSet(address('SITE', 'WRITTEN'))).toMatch(/ADDRESS.*SITE.*WRITTEN/u);
      expect(t.courseReachSalesAddressChanged({ before: earlier('EARLIER-SITE', null), after: address('SITE', null) })).toMatch(/EARLIER.*EARLIER-SITE.*ADDRESS.*SITE/u);
      expect(t.courseReachSalesAddressKept(address(null, null))).not.toMatch(/SITE|WRITTEN|\(\)/u);
      expect(t.courseReachSalesAddressSet(address('SITE', null))).not.toContain('WRITTEN');
      expect(t.courseReachSalesAddressRemoved(earlier('SITE', 'WRITTEN'))).toMatch(/EARLIER.*SITE.*WRITTEN/u);
      expect(t.approveCourseReach({ course: 'COURSE' })).toContain('COURSE');
      expect(new Set(texts(t)).size).toBe(texts(t).length);
    }
    const polish = texts(pl.changeProposals);
    expect(polish.filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    expect(polish.filter((text) => expectedCourseReviewPl.repeatedMemberPhrase.test(text))).toEqual([]);
    const english = texts(en.changeProposals);
    expect(polish.filter((text, index) => text === english[index])).toEqual([]);
    expect(en.changeProposals.courseReachMemberAccessUnchanged).toBe('Member access does not change.');
  });

  it('states the claim of each course reach sentence in the words that carry it, in both languages', () => {
    const polishClaims = expectedCourseReviewPl.claims;
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['the page opens to anyone', (t) => t.courseReachPageOpens({ names: 'NAMES', count: 1 }), /becomes open to anyone on the internet/u, polishClaims.pageOpens],
      ['previews open with it, editions included', (t) => t.courseReachPagePreviews({ names: 'NAMES', count: 1 }), /opens with it to anyone on the internet.*any edition of it marked for readers/u, polishClaims.previewsOpen],
      ['their text is not compared', (t) => t.courseReachPageCheck, /differ when you approve, nothing is applied; their text is not part of that check/u, polishClaims.pageCheck],
      ['previews already open elsewhere', (t) => t.courseReachPreviewsAlreadyOpen({ names: 'NAMES', count: 1 }), /already open to anyone through another public course/u, polishClaims.previewsAlreadyOpen],
      ['the page closes', (t) => t.courseReachPageCloses({ names: 'NAMES', count: 1 }), /page closes.*stops being open to anyone/u, polishClaims.pageCloses],
      ['previews stay open elsewhere', (t) => t.courseReachPreviewsStayOpen({ names: 'NAMES', count: 1 }), /stays open to anyone through another public course/u, polishClaims.previewsStayOpen],
      ['no page, archived', (t) => t.courseReachNoPageArchived, /archived, so it has no public page/u, polishClaims.noPageArchived],
      ['no page, private', (t) => t.courseReachNoPagePrivate, /not public, so it has no public page/u, polishClaims.noPagePrivate],
      ['the page opens on restore', (t) => t.courseReachOpensWhenRestored, /restored later, its public page opens/u, polishClaims.opensWhenRestored],
      ['no page on restore', (t) => t.courseReachClosedWhenRestored, /restored later, it stays without a public page/u, polishClaims.closedWhenRestored],
      ['an address is set where the page links to an offer', (t) => t.courseReachSalesAddressSet({ address: 'ADDRESS', site: 'SITE', written: null }),
        /set to .ADDRESS. \(site SITE\)\. Where the course page links to an external offer, visitors are sent to this address\./u, polishClaims.addressSet],
      ['an address changes, both shown with their sites',
        (t) => t.courseReachSalesAddressChanged({ before: { address: 'EARLIER', site: 'EARLIER-SITE', written: 'EARLIER-WRITTEN' }, after: { address: 'ADDRESS', site: 'SITE', written: 'WRITTEN' } }),
        /changes from .EARLIER. \(site EARLIER-SITE, written as EARLIER-WRITTEN\) to .ADDRESS. \(site SITE, written as WRITTEN\)/u, polishClaims.addressChanged],
      ['an address that does not parse changes',
        (t) => t.courseReachSalesAddressChanged({ before: { address: 'EARLIER', site: null, written: null }, after: { address: 'ADDRESS', site: 'SITE', written: null } }),
        /changes from .EARLIER., whose destination cannot be determined, to .ADDRESS. \(site SITE\)/u, polishClaims.addressChangedFromUnknown],
      ['an address that does not parse', (t) => t.courseReachSalesAddressKept({ address: 'ADDRESS', site: null, written: null }),
        /stays .ADDRESS., whose destination cannot be determined/u, polishClaims.addressUnknown],
      ['an address is removed, and nothing more', (t) => t.courseReachSalesAddressRemoved({ address: 'EARLIER', site: 'SITE', written: null }),
        /^The sales address .EARLIER. \(site SITE\) is removed\.$/u, polishClaims.addressRemoved],
      ['an address that does not parse is removed', (t) => t.courseReachSalesAddressRemoved({ address: 'EARLIER', site: null, written: null }),
        /^The sales address .EARLIER., whose destination cannot be determined, is removed\.$/u, polishClaims.addressRemovedUnknown],
      ['members who have the address still see the outline', (t) => t.courseReachMembersSeeOutline,
        /^A signed-in member of this workspace who has its address can still see its name and outline\.$/u, polishClaims.membersSeeOutline],
      ['an archived course is on no member list', (t) => t.courseReachMembersListLeaves, /^An archived course is not on the course list of any member\.$/u, polishClaims.membersListLeaves],
      ['the member list rule, an empty granted module included', (t) => t.courseReachMembersListReturns,
        /not archived is on the course list of every member whose grants cover one of its modules, even one without lessons, or one of its lessons; a grant of a whole course counts only for that course\.$/u,
        polishClaims.membersListReturns],
      ['a later step changes who can see the course', (t) => t.courseLaterStepChangesPage, /^A later step of this group changes who can see this course\.$/u, polishClaims.laterStep],
    ];
    for (const [claim, text, english, polish] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polish);
    }
    for (const removed of [{ address: 'EARLIER', site: 'SITE', written: null }, { address: 'EARLIER', site: null, written: null }]) {
      expect(en.changeProposals.courseReachSalesAddressRemoved(removed)).not.toMatch(/link/u);
      expect(pl.changeProposals.courseReachSalesAddressRemoved(removed)).not.toMatch(expectedCourseReviewPl.removedLink);
    }
    expect(pl.changeProposals.courseReachStated).toBe(expectedCourseReviewPl.reachStated);
  });

  it('words every course structure sentence as one complete message with its names in place, and says nothing about a page or a visitor', () => {
    const texts = (t: Messages['changeProposals']): string[] => [
      t.courseStructureLessonCreated({ name: 'NAME' }), t.courseStructureLessonUnplaced, t.courseStructureLessonPlacedLater,
      t.courseStructureModuleCreated({ name: 'NAME', step: 3 }), t.courseStructureModuleCreatedInGroup({ name: 'NAME' }),
      t.courseStructureChapter({ position: 2, name: 'NAME', lessons: 'LESSONS' }), t.courseStructureChapterEmpty({ position: 2, name: 'NAME' }),
      t.courseStructureNoChapters, t.courseStructureFirstModule, t.courseStructureAfterEarlierStep, t.courseStructureAfterEarlierSteps,
      ...[[5], [5, 6], [2, 3, 4, 5, 6]].map((steps) => t.courseStructureAfterSteps({ steps })),
      t.courseStructureStaffOpen, t.approveCourseStructure,
    ];
    for (const messages of Object.values(dictionaries)) {
      const t = messages.changeProposals;
      for (const text of texts(t)) {
        expect(text).not.toMatch(/\{\w+\}/u);
        expect(text).not.toMatch(/nobody|no one|\bnikt/iu);
        expect(text).not.toMatch(/product|produkt/iu);
      }
      expect(new Set(texts(t)).size).toBe(texts(t).length);
    }
    const polish = texts(pl.changeProposals);
    const english = texts(en.changeProposals);
    expect(polish.filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    expect(polish.filter((text) => expectedCourseReviewPl.structureAudience.test(text))).toEqual([]);
    expect(english.filter((text) => /page|visitor|public|internet/iu.test(text))).toEqual([]);
    expect(polish.filter((text, index) => text === english[index])).toEqual([]);
    expect(en.changeProposals.courseStructureStaffOpen).toBe('No member\'s grants change; staff can open the new lessons.');
    expect(en.changeProposals.courseStructureStaffOpen).not.toBe(en.changeProposals.courseReachMemberAccessUnchanged);
  });

  it('states the claim of each course structure sentence in the words that carry it, with the plural of its steps, in both languages', () => {
    const polishClaims = expectedCourseReviewPl.structureClaims;
    const stored = expectedCourseReviewPl.storedFields;
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['a lesson is created', (t) => t.courseStructureLessonCreated({ name: 'NAME' }), /^A new lesson .NAME. is created\.$/u, polishClaims.lessonCreated],
      ['it is empty and unplaced', (t) => t.courseStructureLessonUnplaced, /^It has no content and is not a preview lesson; this step places it in no module\.$/u, polishClaims.lessonUnplaced],
      ['a later step places it', (t) => t.courseStructureLessonPlacedLater, /^A later step of this group places it in a module\.$/u, polishClaims.lessonPlacedLater],
      ['a module is added to the course of a step', (t) => t.courseStructureModuleCreated({ name: 'NAME', step: 3 }),
        /^A new module .NAME. is added to the course created in step 3\.$/u, polishClaims.moduleCreated],
      ['a module is added to the course of the group', (t) => t.courseStructureModuleCreatedInGroup({ name: 'NAME' }),
        /^A new module .NAME. is added to the course this group creates\.$/u, polishClaims.moduleCreatedInGroup],
      ['a chapter lists its lessons in order', (t) => t.courseStructureChapter({ position: 2, name: 'NAME', lessons: 'LESSONS' }),
        /^Chapter 2, .NAME., places in this order: LESSONS\.$/u, polishClaims.chapter],
      ['an empty chapter', (t) => t.courseStructureChapterEmpty({ position: 2, name: 'NAME' }), /^Chapter 2, .NAME., places no lesson\.$/u, polishClaims.chapterEmpty],
      ['a chapter of one lesson', (t) => t.courseStructureChapterOne({ position: 1, name: 'NAME', lesson: 'LESSON' }),
        /^Chapter 1, .NAME., places one lesson: LESSON\.$/u, polishClaims.chapterOne],
      ['a lesson named with its step', (t) => t.courseStructureChapterLessonInStep({ name: 'NAME', step: 3 }), /^.NAME. \(step 3\)$/u, polishClaims.chapterLessonInStep],
      ['no chapters', (t) => t.courseStructureNoChapters, /^It has no chapters\.$/u, polishClaims.noChapters],
      ['the first module', (t) => t.courseStructureFirstModule, /^It is the first module of the course\.$/u, polishClaims.firstModule],
      ['after the module of an earlier step', (t) => t.courseStructureAfterEarlierStep, /^It comes after the module that an earlier step of this group adds\.$/u, polishClaims.afterEarlierStep],
      ['after the modules of earlier steps', (t) => t.courseStructureAfterEarlierSteps, /^It comes after the modules that earlier steps of this group add\.$/u, polishClaims.afterEarlierSteps],
      ['after one step', (t) => t.courseStructureAfterSteps({ steps: [5] }), /^It comes after the module that step 5 adds\.$/u, polishClaims.afterOneStep],
      ['after two steps', (t) => t.courseStructureAfterSteps({ steps: [5, 6] }), /^It comes after the modules that steps 5 and 6 add\.$/u, polishClaims.afterTwoSteps],
      ['after five steps', (t) => t.courseStructureAfterSteps({ steps: [2, 3, 4, 5, 6] }), /^It comes after the modules that steps 2, 3, 4, 5 and 6 add\.$/u, polishClaims.afterFiveSteps],
      ['no grant changes and staff can open', (t) => t.courseStructureStaffOpen, /^No member's grants change; staff can open the new lessons\.$/u, polishClaims.staffOpen],
      ['an unreadable item lists its stored fields', (t) => t.courseStructureUnreadable,
        /^This change could not be read as a new lesson or module, so its fields are listed below as they were stored\.$/u, stored.unreadable],
      ['an unreadable item stored no field', (t) => t.courseStructureUnreadableEmpty,
        /^This change could not be read as a new lesson or module, and no field was stored for it\.$/u, stored.unreadableEmpty],
      ['a stored value before', (t) => t.courseStructureStoredBefore({ value: 'VALUE' }), /^Before: VALUE$/u, stored.before],
      ['a stored value after', (t) => t.courseStructureStoredAfter({ value: 'VALUE' }), /^After: VALUE$/u, stored.after],
      ['a stored change by', (t) => t.courseStructureStoredDelta({ value: 'VALUE' }), /^Change by: VALUE$/u, stored.delta],
      ['a named target created on approval', (t) => t.targetCreated({ kind: 'KIND', name: 'NAME' }),
        /^KIND: .NAME., created when this change was approved$/u, expectedCourseReviewPl.targets.created],
      ['an unnamed target created on approval', (t) => t.targetCreatedUnnamed({ kind: 'KIND' }),
        /^KIND: created when this change was approved$/u, expectedCourseReviewPl.targets.createdUnnamed],
      ['the id of a renamed row follows its label after a comma', (t) => t.targetId({ id: 'ID' }), /^, id ID$/u, expectedCourseReviewPl.targets.id],
    ];
    for (const [claim, text, english, polish] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polish);
    }
  });

  it('words every lesson and module rename sentence as one complete message, distinct in each language and neutral in Polish', () => {
    const texts = (t: Messages['changeProposals']): string[] => [
      t.courseRenameLessonRenamed({ before: 'BEFORE', after: 'AFTER' }), t.courseRenameLessonShown, t.courseRenameLessonPublicPageKept,
      t.courseRenameLessonCopiesKept, t.courseRenameLessonCurrentEdition, t.courseRenameModuleTitle({ before: 'BEFORE', after: 'AFTER' }), t.courseRenameModulePrefixSet({ prefix: 'PREFIX' }),
      t.courseRenameModulePrefixChanged({ before: 'BEFORE', after: 'AFTER' }), t.courseRenameModulePrefixRemoved({ prefix: 'PREFIX' }),
      t.courseRenameModuleShownAs({ before: 'BEFORE', after: 'AFTER' }), t.courseRenameModuleShown, t.courseRenameModulePublicPageKept, t.courseRenameNoGrants,
      t.courseRenameUnreadable, t.courseRenameUnreadableEmpty, t.approveCourseRenameUnreadable,
      t.approveGroupCourseRenameUnreadable({ count: 1 }), t.approveGroupCourseRenameUnreadable({ count: 2 }),
    ];
    for (const messages of Object.values(dictionaries)) {
      const t = messages.changeProposals;
      for (const text of texts(t)) {
        expect(text).not.toMatch(/\{\w+\}/u);
        expect(text).not.toMatch(/nobody|no one|\bnikt/iu);
      }
      expect(new Set(texts(t)).size).toBe(texts(t).length);
    }
    const polish = texts(pl.changeProposals);
    const english = texts(en.changeProposals);
    expect(polish.filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    const publicSentences = (t: Messages['changeProposals']) =>
      [t.courseRenameLessonShown, t.courseRenameLessonPublicPageKept, t.courseRenameModuleShown, t.courseRenameModulePublicPageKept];
    expect(polish.filter((text) => expectedCourseReviewPl.renameClaims.publicPages.test(text))).toEqual(publicSentences(pl.changeProposals));
    expect(english.filter((text) => /page|visitor|public|internet/iu.test(text))).toEqual(publicSentences(en.changeProposals));
    expect(polish.filter((text, index) => text === english[index])).toEqual([]);
  });

  it('states the claim of each lesson and module rename sentence in the words that carry it, in both languages', () => {
    const polishClaims = expectedCourseReviewPl.renameClaims;
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['a lesson name changes', (t) => t.courseRenameLessonRenamed({ before: 'BEFORE', after: 'AFTER' }),
        /^The lesson's name changes from .BEFORE. to .AFTER.\.$/u, polishClaims.lessonRenamed],
      ['live readers show the new lesson name', (t) => t.courseRenameLessonShown,
        /^The new name is shown wherever the lesson's name is read live, such as course outlines for members, public course pages and the preview lessons of the public offer\.$/u, polishClaims.lessonShown],
      ['a loaded public page can keep the earlier lesson name', (t) => t.courseRenameLessonPublicPageKept,
        /^Unless the lesson is a preview lesson, a browser that already loaded a public course page can keep showing the earlier name there\.$/u, polishClaims.lessonPublicPageKept],
      ['stored copies keep their text', (t) => t.courseRenameLessonCopiesKept,
        /^Copies stored earlier keep their text: saved editions, chapter entry labels, and notifications and e-mails already created\.$/u, polishClaims.lessonCopiesKept],
      ['the current edition follows the live lesson', (t) => t.courseRenameLessonCurrentEdition,
        /^A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this rename another edition, or none, can be marked as current\.$/u, polishClaims.lessonCurrentEdition],
      ['a module title changes', (t) => t.courseRenameModuleTitle({ before: 'BEFORE', after: 'AFTER' }),
        /^The module's title changes from .BEFORE. to .AFTER.\.$/u, polishClaims.moduleTitle],
      ['a module gets a prefix', (t) => t.courseRenameModulePrefixSet({ prefix: 'PREFIX' }), /^The module gets the prefix .PREFIX.\.$/u, polishClaims.modulePrefixSet],
      ['a module prefix changes', (t) => t.courseRenameModulePrefixChanged({ before: 'BEFORE', after: 'AFTER' }),
        /^The module's prefix changes from .BEFORE. to .AFTER.\.$/u, polishClaims.modulePrefixChanged],
      ['a module prefix is removed', (t) => t.courseRenameModulePrefixRemoved({ prefix: 'PREFIX' }), /^The module's prefix .PREFIX. is removed\.$/u, polishClaims.modulePrefixRemoved],
      ['the shown module name changes', (t) => t.courseRenameModuleShownAs({ before: 'BEFORE', after: 'AFTER' }),
        /^It is shown as .AFTER. \(before: .BEFORE.\)\.$/u, polishClaims.moduleShownAs],
      ['live readers show the new module name', (t) => t.courseRenameModuleShown,
        /^The new name is shown wherever the module's name is read live, such as course outlines for members and public course pages\.$/u, polishClaims.moduleShown],
      ['a loaded public page can keep the earlier module name', (t) => t.courseRenameModulePublicPageKept,
        /^A browser that already loaded a public course page can keep showing the earlier name there\.$/u, polishClaims.modulePublicPageKept],
      ['no grant changes', (t) => t.courseRenameNoGrants, /^No member's grants change\.$/u, polishClaims.noGrants],
      ['an unreadable rename lists its stored fields', (t) => t.courseRenameUnreadable,
        /^This change could not be read as a lesson or module rename, so its fields are listed below as they were stored\.$/u, polishClaims.unreadable],
      ['an unreadable rename stored no field', (t) => t.courseRenameUnreadableEmpty,
        /^This change could not be read as a lesson or module rename, and no field was stored for it\.$/u, polishClaims.unreadableEmpty],
      ['approving an unreadable rename applies nothing', (t) => t.approveCourseRenameUnreadable,
        /^This change cannot be applied as it was recorded\. Approving it only marks it as not applied, and nothing will be changed in your shop\.$/u, polishClaims.approveUnreadable],
      ['approving a one-item group with an unreadable rename changes nothing', (t) => t.approveGroupCourseRenameUnreadable({ count: 1 }),
        /^This change cannot be applied as it was recorded\. Approving it changes nothing in your shop\.$/u, polishClaims.approveGroupUnreadableOne],
      ['approving a larger group with an unreadable rename applies none of its changes', (t) => t.approveGroupCourseRenameUnreadable({ count: 5 }),
        /^This group holds a change that cannot be applied as it was recorded\. Approving the group applies none of its changes\.$/u, polishClaims.approveGroupUnreadableMany],
    ];
    for (const [claim, text, english, polish] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polish);
    }
    const swapped = { before: 'AFTER', after: 'BEFORE' };
    const reversed: ReadonlyArray<readonly [(t: Messages['changeProposals']) => string, RegExp]> = [
      [(t) => t.courseRenameLessonRenamed(swapped), polishClaims.lessonRenamed],
      [(t) => t.courseRenameModuleTitle(swapped), polishClaims.moduleTitle],
      [(t) => t.courseRenameModulePrefixChanged(swapped), polishClaims.modulePrefixChanged],
      [(t) => t.courseRenameModuleShownAs(swapped), polishClaims.moduleShownAs],
    ];
    for (const [text, polish] of reversed) {
      expect(text(en.changeProposals)).not.toMatch(/from .BEFORE. to .AFTER.|shown as .AFTER. \(before: .BEFORE./u);
      expect(text(pl.changeProposals)).not.toMatch(polish);
    }
    expect(pl.changeProposals.courseRenameModulePrefixSet({ prefix: 'PREFIX' })).not.toMatch(polishClaims.modulePrefixRemoved);
    expect(pl.changeProposals.courseRenameModulePrefixRemoved({ prefix: 'PREFIX' })).not.toMatch(polishClaims.modulePrefixSet);
    expect(pl.changeProposals.courseRenameModuleShown).not.toMatch(polishClaims.lessonShown);
  });

  it('states the claim of each lesson content sentence and line in the words that carry it, in both languages', () => {
    const polish = expectedCourseReviewPl.contentClaims;
    const sentence = (kind: keyof Messages['changeProposals']['courseContentSentence']) => (t: Messages['changeProposals']) => t.courseContentSentence[kind];
    const address = { address: 'ADDRESS', site: 'SITE', written: null };
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['the content is unchanged', sentence('content-unchanged'), /^The proposed content is the same as the current content, so approving changes nothing\.$/u, polish.unchanged],
      ['the content is replaced', sentence('content-replaced'), /^The lesson's content is replaced by the blocks listed below, in this order\.$/u, polish.replaced],
      ['the content is cleared', sentence('content-cleared'), /^All of the lesson's content is removed; the lesson will have no content\.$/u, polish.cleared],
      ['kept blocks are copied', sentence('content-kept'), /^Blocks marked as kept are copied unchanged from the current content\.$/u, polish.kept],
      ['HTML is shown as source', sentence('content-html-source'), /^HTML blocks are shown here as source text, exactly as they will be stored; readers see them as formatted text\.$/u, polish.htmlSource],
      ['outside addresses', sentence('content-external'),
        /^Readers' browsers will load or open the addresses listed with the new blocks; this workspace does not control them, and what they show can change after you approve\.$/u, polish.external],
      ['members read it', sentence('content-reach-members'), /^Staff and members whose access includes this lesson will read the new content as soon as you approve\.$/u, polish.reachMembers],
      ['signed-in members read a preview', sentence('content-reach-signed-in'),
        /^This is a free preview lesson: staff and every signed-in member of this workspace will read the new content as soon as you approve\.$/u, polish.reachSignedIn],
      ['anyone reads a public preview', sentence('content-reach-public'),
        /^This is a free preview lesson in a public course that is not archived: staff, every signed-in member of this workspace and anyone on the internet will read the new content as soon as you approve\.$/u, polish.reachPublic],
      ['saved editions keep their content', sentence('content-editions-kept'), /^Saved editions keep their content\.$/u, polish.editionsKept],
      ['the current edition follows the lesson', sentence('content-current-edition'),
        /^A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current\.$/u, polish.currentEdition],
      ['a changed lesson applies nothing', sentence('content-stale-check'),
        /^If, when you approve, the lesson's content differs, the lesson has become or stopped being a free preview lesson, or the public courses that are not archived and contain it differ, nothing is applied\.$/u, polish.staleCheck],
      ['a new block', (t) => t.courseContentNew({ position: 2, kind: 'KIND' }), /^2\. New: KIND$/u, polish.newBlock],
      ['a kept block', (t) => t.courseContentKept({ position: 2, block: 4, kind: 'KIND' }), /^2\. Kept: block 4 of the current content \(KIND\)$/u, polish.keptBlock],
      ['the left-out heading', (t) => t.courseContentLeftOutHeading, /^These blocks of the current content are not in the new content and will be removed:$/u, polish.leftOutHeading],
      ['a left-out block', (t) => t.courseContentLeftOut({ block: 4, kind: 'KIND' }), /^Block 4 \(KIND\)$/u, polish.leftOut],
      ['an address', (t) => t.courseContentAddress(address), /^.ADDRESS. \(site SITE\)$/u, polish.address],
      ['a written address', (t) => t.courseContentAddress({ ...address, written: 'WRITTEN' }), /^.ADDRESS. \(site SITE, written as WRITTEN\)$/u, polish.writtenAddress],
      ['an address of no site', (t) => t.courseContentAddress({ ...address, site: null }), /^.ADDRESS., whose destination cannot be determined$/u, polish.unknownAddress],
      ['the link addresses', (t) => t.courseContentLinks, /^Addresses its links lead to:$/u, polish.links],
      ['the text view', (t) => t.courseContentTextIntro, /^Text of this block without its markup\. What is saved is the source below\.$/u, polish.textIntro],
      ['no text view', (t) => t.courseContentTextUnavailable, /^The text view is not available for this block\. Read the source below\.$/u, polish.textUnavailable],
      ['an empty text view', (t) => t.courseContentTextEmpty, /^This block shows no text\.$/u, polish.textEmpty],
      ['a horizontal line marker', (t) => t.courseContentTextMarker['horizontal-rule'], /^horizontal line$/u, polish.textMarker],
      ['a link description', (t) => t.courseContentDescription({ description: 'DESCRIPTION' }), /^Description: DESCRIPTION$/u, polish.description],
      ['a collapsed embed', (t) => t.courseContentCollapsed, /^Stored as collapsed\.$/u, polish.collapsed],
      ['an unreadable change lists its fields', (t) => t.courseContentUnreadable,
        /^This change could not be read as a lesson content change, so its fields are listed below as they were stored\.$/u, polish.unreadable],
      ['an unreadable change stored no field', (t) => t.courseContentUnreadableEmpty,
        /^This change could not be read as a lesson content change, and no field was stored for it\.$/u, polish.unreadableEmpty],
      ['approving a one-item group with an unreadable change promises no change', (t) => t.approveGroupUnreadable({ count: 1 }),
        /^This change could not be read, so what approving it changes is not shown here\.$/u, polish.approveGroupUnreadableOne],
      ['approving a two-item group with an unreadable change applies all or none', (t) => t.approveGroupUnreadable({ count: 2 }),
        /^This group holds a change that could not be read, so what approving the group changes is not shown here\. All 2 changes will be applied together, or none\.$/u, polish.approveGroupUnreadableFew],
      ['approving a five-item group with an unreadable change applies all or none', (t) => t.approveGroupUnreadable({ count: 5 }),
        /^This group holds a change that could not be read, so what approving the group changes is not shown here\. All 5 changes will be applied together, or none\.$/u, polish.approveGroupUnreadableMany],
    ];
    for (const [claim, text, english, polishText] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polishText);
    }
    const reach = [
      ['content-reach-members', polish.reachMembers], ['content-reach-signed-in', polish.reachSignedIn], ['content-reach-public', polish.reachPublic],
    ] as const;
    for (const [kind] of reach) {
      expect(reach.filter(([, claim]) => claim.test(pl.changeProposals.courseContentSentence[kind])).map(([other]) => other)).toEqual([kind]);
    }
    expect(pl.changeProposals.courseContentSentence['content-replaced']).not.toMatch(polish.cleared);
    expect(pl.changeProposals.courseContentSentence['content-cleared']).not.toMatch(polish.replaced);
    expect(pl.changeProposals.courseContentSentence['content-unchanged']).not.toMatch(polish.replaced);
    const texts = (t: Messages['changeProposals']): string[] => [...Object.values(t.courseContentSentence), t.courseContentLeftOutHeading, t.courseContentLinks, t.courseContentCollapsed,
      t.courseContentTextIntro, t.courseContentTextUnavailable, t.courseContentTextEmpty];
    for (const messages of Object.values(dictionaries)) {
      const all = texts(messages.changeProposals);
      expect(new Set(all).size).toBe(all.length);
      for (const text of all) expect(text).not.toMatch(/\{\w+\}|nobody|no one|\bnikt/iu);
    }
    expect(texts(pl.changeProposals).filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
  });

  it('states the claim of each lesson duration and free preview lesson sentence in the words that carry it, in both languages', () => {
    const polish = expectedCourseReviewPl.flagsClaims;
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['a changed duration', (t) => t.lessonFlagsDurationChanged({ before: 30, after: 45 }), /^The lesson's duration changes from 30 min to 45 min\.$/u, polish.durationChanged],
      ['an added duration', (t) => t.lessonFlagsDurationAdded({ after: 45 }), /^The lesson gets a duration of 45 min\.$/u, polish.durationAdded],
      ['a removed duration', (t) => t.lessonFlagsDurationRemoved({ before: 30 }), /^The lesson's duration of 30 min is removed\.$/u, polish.durationRemoved],
      ['who sees the duration', (t) => t.lessonFlagsDurationReaders,
        /^The duration is shown in course outlines to members and staff and, on the page of a public course that is not archived, to anyone on the internet\. Unless the lesson is a free preview lesson, a browser that already loaded such a page can keep showing the earlier duration there\.$/u, polish.durationReaders],
      ['the current edition follows the duration', (t) => t.lessonFlagsDurationCurrentEdition,
        /^A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current\.$/u, polish.durationCurrentEdition],
      ['a changed duration applies nothing', (t) => t.lessonFlagsDurationStaleCheck, /^If the lesson's duration differs when you approve, nothing is applied\.$/u, polish.durationStaleCheck],
      ['what a preview opens and to whom', (t) => t.lessonFlagsPreviewOn,
        /^The lesson becomes a free preview lesson\. Every signed-in member of this workspace can open it, with its content, video, attachments and every edition marked for readers, as they are when you approve and after any later change; while a public course that is not archived contains it, anyone on the internet can open its content, video and editions marked for readers, but not the list of its attachments or links to download them, and that course's public page offers it as a preview\. A download link already handed out works for anyone holding it until it expires\.$/u, polish.previewOn],
      ['one public course', (t) => t.lessonFlagsPreviewPublicCourses({ names: 'NAMES', count: 1 }), /^It is in this public course that is not archived: NAMES\.$/u, polish.publicCourseOne],
      ['several public courses', (t) => t.lessonFlagsPreviewPublicCourses({ names: 'NAMES', count: 2 }), /^It is in these public courses that are not archived: NAMES\.$/u, polish.publicCourses],
      ['one archived public course', (t) => t.lessonFlagsPreviewArchivedCourses({ names: 'NAMES', count: 1 }),
        /^No public course that is not archived contains it, so anyone on the internet can open it only once such a course contains it; it is in the archived public course NAMES, and restoring that course opens it to anyone on the internet\.$/u, polish.archivedCourseOne],
      ['several archived public courses', (t) => t.lessonFlagsPreviewArchivedCourses({ names: 'NAMES', count: 2 }),
        /^No public course that is not archived contains it, so anyone on the internet can open it only once such a course contains it; it is in the archived public courses NAMES, and restoring any of them opens it to anyone on the internet\.$/u, polish.archivedCourses],
      ['a changed placement applies nothing', (t) => t.lessonFlagsPreviewOnStaleCheck,
        /^If, when you approve, the lesson is already a free preview lesson, or the courses that contain it, or whether they are public or archived, differ, nothing is applied\.$/u, polish.previewOnStaleCheck],
      ['what turning a preview off closes', (t) => t.lessonFlagsPreviewOff,
        /^The lesson stops being a free preview lesson: once you approve, only staff and members whose access includes it can open it, its attachments and its editions or get new links to its attachments and media, and public course pages no longer offer it as a preview\. A signed link handed out before, such as a download link for an attachment, can keep working until it expires; a media address that is public on its own \(an external video or document, or a video served without a signing key\) is not revoked and stays usable by anyone who kept it\.$/u, polish.previewOff],
      ['a lesson no longer a preview applies nothing', (t) => t.lessonFlagsPreviewOffStaleCheck,
        /^If, when you approve, the lesson is no longer a free preview lesson, nothing is applied\.$/u, polish.previewOffStaleCheck],
      ['an unreadable change lists its fields', (t) => t.lessonFlagsUnreadable,
        /^This change could not be read as a lesson duration or free preview lesson change, so its fields are listed below as they were stored\.$/u, polish.unreadable],
      ['an unreadable change stored no field', (t) => t.lessonFlagsUnreadableEmpty,
        /^This change could not be read as a lesson duration or free preview lesson change, and no field was stored for it\.$/u, polish.unreadableEmpty],
    ];
    for (const [claim, text, english, polishText] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polishText);
    }
    const all = (t: Messages['changeProposals']): string[] => claims.map(([, text]) => text(t));
    for (const messages of Object.values(dictionaries)) {
      const texts = all(messages.changeProposals);
      expect(new Set(texts).size).toBe(texts.length);
      for (const text of texts) expect(text).not.toMatch(/\{\w+\}/u);
    }
    expect(all(pl.changeProposals).filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
  });

  it('share an identical key structure across every language', () => {
    expect(keyShape(dictionaries.en)).toEqual(keyShape(dictionaries.pl));
  });

  it('interpolates named params through the format helper', () => {
    expect(format('checkout · {tenant}', { tenant: 'Acme' })).toBe('checkout · Acme');
    expect(en.checkout.eyebrow({ tenant: 'Acme' })).toBe('Checkout · Acme');
  });

  it('gives the Polish course progress line its own text that names both counts', () => {
    const lines = [1, 2, 5, 22].map((done) => pl.courseOverview.completedOf({ done, total: 25 }));
    for (const [index, done] of [1, 2, 5, 22].entries()) {
      expect(lines[index]).toContain(String(done));
      expect(lines[index]).toContain('25');
      expect(lines[index]).not.toBe(en.courseOverview.completedOf({ done, total: 25 }));
    }
    expect(new Set(lines).size).toBe(lines.length);
  });

  it('names the course program and the discussion search the same way in English as in the UI around them', () => {
    expect(en.courseOverview.curriculum).toBe(en.shell.programTitle);
    expect(en.courseOverview.completedOf({ done: 2, total: 8 })).toBe('2 of 8 lessons completed');
    expect(en.discussion.searchCoursePlaceholder).toBe('Search discussion posts…');
    expect(pl.discussion.searchCoursePlaceholder.trim()).not.toBe('');
    expect(pl.discussion.searchCoursePlaceholder).not.toBe(en.discussion.searchCoursePlaceholder);
  });
});
