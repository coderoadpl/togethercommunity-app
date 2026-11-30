import { describe, expect, it } from 'vitest';

import { EMAIL_SEND_SOURCE_KINDS, SHIPX_SENDER_FIELDS } from '#core/domain/index.js';

import { en } from './en.js';
import { format, type Messages } from './messages.js';
import { pl } from './pl.js';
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
      ...[address(null, null), address('SITE', null), address('SITE', 'WRITTEN')].flatMap((params) => [
        t.courseReachSalesAddressSet(params), t.courseReachSalesAddressChanged({ ...params, before: 'EARLIER' }), t.courseReachSalesAddressKept(params),
      ]),
      t.courseReachSalesAddressRemoved({ before: 'EARLIER' }), t.courseReachMemberAccessUnchanged,
      t.courseReachMembersArchived, t.courseReachMembersPrivate, t.courseReachMembersListLeaves, t.courseReachMembersListReturns,
      t.approveCourseReach({ course: 'COURSE' }), t.approveCourseReachUnnamed,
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
      expect(t.courseReachSalesAddressChanged({ ...address('SITE', null), before: 'EARLIER' })).toMatch(/EARLIER.*ADDRESS.*SITE/u);
      expect(t.courseReachSalesAddressKept(address(null, null))).not.toMatch(/SITE|WRITTEN|\(\)/u);
      expect(t.courseReachSalesAddressSet(address('SITE', null))).not.toContain('WRITTEN');
      expect(t.courseReachSalesAddressRemoved({ before: 'EARLIER' })).toContain('EARLIER');
      expect(t.approveCourseReach({ course: 'COURSE' })).toContain('COURSE');
      expect(new Set(texts(t)).size).toBe(texts(t).length);
    }
    const polish = texts(pl.changeProposals);
    expect(polish.filter((text) => GENDERED_PAST_TENSE.test(text))).toEqual([]);
    const english = texts(en.changeProposals);
    expect(polish.filter((text, index) => text === english[index])).toEqual([]);
    expect(en.changeProposals.courseReachMemberAccessUnchanged).toBe('Member access does not change.');
  });

  it('states the claim of each course reach sentence in the words that carry it, in both languages', () => {
    const claims: ReadonlyArray<readonly [string, (t: Messages['changeProposals']) => string, RegExp, RegExp]> = [
      ['the page opens to anyone', (t) => t.courseReachPageOpens({ names: 'NAMES', count: 1 }), /becomes open to anyone on the internet/u, /stanie si\u0119 dost\u0119pna dla ka\u017Cdego w internecie/u],
      ['previews open with it, editions included', (t) => t.courseReachPagePreviews({ names: 'NAMES', count: 1 }), /opens with it to anyone on the internet.*any edition of it marked for readers/u, /dla ka\u017Cdego w internecie otworzy si\u0119.*ka\u017Cdym jej wydaniem oznaczonym dla czytelnik\u00F3w/u],
      ['previews already open elsewhere', (t) => t.courseReachPreviewsAlreadyOpen({ names: 'NAMES', count: 1 }), /already open to anyone through another public course/u, /ju\u017C dost\u0119pna dla ka\u017Cdego przez inny kurs publiczny/u],
      ['the page closes', (t) => t.courseReachPageCloses({ names: 'NAMES', count: 1 }), /page closes.*stops being open to anyone/u, /zostanie zamkni\u0119ta.*przestanie by\u0107 dost\u0119pna dla ka\u017Cdego/u],
      ['previews stay open elsewhere', (t) => t.courseReachPreviewsStayOpen({ names: 'NAMES', count: 1 }), /stays open to anyone through another public course/u, /pozostanie dost\u0119pna dla ka\u017Cdego przez inny kurs publiczny/u],
      ['no page, archived', (t) => t.courseReachNoPageArchived, /archived, so it has no public page/u, /w archiwum, wi\u0119c nie ma strony publicznej/u],
      ['no page, private', (t) => t.courseReachNoPagePrivate, /not public, so it has no public page/u, /nie jest publiczny, wi\u0119c nie ma strony publicznej/u],
      ['the page opens on restore', (t) => t.courseReachOpensWhenRestored, /restored later, its public page opens/u, /przywr\u00F3cony z archiwum, jego strona publiczna si\u0119 otworzy/u],
      ['no page on restore', (t) => t.courseReachClosedWhenRestored, /restored later, it stays without a public page/u, /przywr\u00F3cony z archiwum, nadal nie b\u0119dzie mia\u0142 strony publicznej/u],
      ['an address is set where the page links to an offer', (t) => t.courseReachSalesAddressSet({ address: 'ADDRESS', site: 'SITE', written: null }),
        /set to .ADDRESS. \(site SITE\)\. Where the course page links to an external offer, visitors are sent to this address\./u,
        /ustawiony na .ADDRESS. \(witryna SITE\)\. Tam, gdzie strona kursu prowadzi do zewn\u0119trznej oferty, osoby odwiedzaj\u0105ce trafi\u0105 pod ten adres\./u],
      ['an address changes', (t) => t.courseReachSalesAddressChanged({ before: 'EARLIER', address: 'ADDRESS', site: 'SITE', written: 'WRITTEN' }),
        /changes from .EARLIER. to .ADDRESS. \(site SITE, written as WRITTEN\)/u, /zmieni si\u0119 z .EARLIER. na .ADDRESS. \(witryna SITE, w zapisie WRITTEN\)/u],
      ['an address that does not parse', (t) => t.courseReachSalesAddressKept({ address: 'ADDRESS', site: null, written: null }),
        /stays .ADDRESS., whose destination cannot be determined/u, /pozostanie .ADDRESS., ale nie da si\u0119 ustali\u0107, dok\u0105d prowadzi/u],
      ['an address is removed', (t) => t.courseReachSalesAddressRemoved({ before: 'EARLIER' }), /.EARLIER. is removed, so the course page no longer links to it/u, /.EARLIER. zostanie usuni\u0119ty, wi\u0119c strona kursu przestanie do niego prowadzi\u0107/u],
      ['members of an archived course', (t) => t.courseReachMembersArchived,
        /on no course list.*preview lessons open to every signed-in member of this workspace.*other lessons only to staff and to members whose grants cover them.*signed-in member of this workspace who has its address can still see its name and outline/u,
        /na \u017Cadnej li\u015Bcie kurs\u00F3w.*lekcje pr\u00F3bne otwieraj\u0105 si\u0119 ka\u017Cdej zalogowanej osobie, kt\u00F3ra jest uczestnikiem tej przestrzeni.*pozosta\u0142e lekcje tylko zespo\u0142owi i uczestnikom, kt\u00F3rych dost\u0119p je obejmuje.*uczestnik tej przestrzeni, kt\u00F3ra zna adres kursu, nadal mo\u017Ce zobaczy\u0107 jego nazw\u0119 i program/u],
      ['members of a private course', (t) => t.courseReachMembersPrivate,
        /not on the public course list; members whose grants open one of its lessons within this course still see it in their course list.*every signed-in member of this workspace/u,
        /nie jest na publicznej li\u015Bcie kurs\u00F3w; uczestnicy, kt\u00F3rych dost\u0119p otwiera kt\u00F3r\u0105\u015B z jego lekcji w ramach tego kursu, nadal widz\u0105 go na swojej li\u015Bcie kurs\u00F3w.*uczestnikiem tej przestrzeni/u],
      ['members lose it from their lists', (t) => t.courseReachMembersListLeaves, /no longer see it in their course lists/u, /przestan\u0105 widzie\u0107 ten kurs na swoich listach kurs\u00F3w/u],
      ['members get it back by the list rule', (t) => t.courseReachMembersListReturns,
        /returns to the course list of every member whose grants open at least one of its lessons within this course/u,
        /wr\u00F3ci na listy kurs\u00F3w uczestnik\u00F3w, kt\u00F3rych dost\u0119p otwiera co najmniej jedn\u0105 z jego lekcji w ramach tego kursu/u],
    ];
    for (const [claim, text, english, polish] of claims) {
      expect(text(en.changeProposals), claim).toMatch(english);
      expect(text(pl.changeProposals), claim).toMatch(polish);
    }
    for (const t of [en.changeProposals, pl.changeProposals]) {
      for (const text of [t.courseReachMembersArchived, t.courseReachMembersPrivate]) expect(text).not.toMatch(/every signed-in person|each signed-in person|ka\u017Cdej zalogowanej osobie\)/u);
    }
    expect(pl.changeProposals.courseReachStated).toBe('Skutki opisane w przegl\u0105dzie');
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
