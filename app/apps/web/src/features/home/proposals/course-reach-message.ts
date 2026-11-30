import type { CourseReachLabel, CourseReachSentence, CourseSalesAddress } from '#core/domain/index.js';

import type { Messages } from '../../../i18n/index.js';
import type { CourseReachAddressParams } from '../../../i18n/messages.js';

type Translations = Messages['changeProposals'];

type CourseReachPart = { kind: 'text'; value: string } | { kind: 'names'; labels: readonly CourseReachLabel[] };

type CourseReachTemplate = (...slots: string[]) => string;

export interface CourseReachMessage {
  text: CourseReachTemplate;
  parts: CourseReachPart[];
}

export const COURSE_REACH_NAME_SEPARATOR = ', ';

export const courseReachNameMessage = (t: Translations, label: CourseReachLabel): { sentence: (slot: string) => string; value: string } =>
  label.title === null
    ? { sentence: (id) => t.accessGone({ id }), value: label.id }
    : { sentence: (name) => t.accessName({ name }), value: label.title };

const text = (value: string): CourseReachPart => ({ kind: 'text', value });

const names = (labels: readonly CourseReachLabel[]): CourseReachPart => ({ kind: 'names', labels });

const plain = (message: string): CourseReachMessage => ({ text: () => message, parts: [] });

const namesMessage = (
  sentence: (params: { names: string; count: number }) => string,
  labels: readonly CourseReachLabel[],
): CourseReachMessage => ({ text: (slot = '') => sentence({ names: slot, count: labels.length }), parts: [names(labels)] });

const addressParts = (address: CourseSalesAddress): CourseReachPart[] =>
  [text(address.address), text(address.site ?? ''), text(address.writtenHost ?? '')];

const addressParams = (address: CourseSalesAddress, stored: string, site: string, written: string): CourseReachAddressParams => ({
  address: stored,
  site: address.site === null ? null : site,
  written: address.writtenHost === null ? null : written,
});

const addressMessage = (sentence: (params: CourseReachAddressParams) => string, address: CourseSalesAddress): CourseReachMessage => ({
  text: (stored = '', site = '', written = '') => sentence(addressParams(address, stored, site, written)),
  parts: addressParts(address),
});

const addressChangeMessage = (t: Translations, before: CourseSalesAddress, after: CourseSalesAddress): CourseReachMessage => ({
  text: (stored = '', site = '', written = '', earlier = '', earlierSite = '', earlierWritten = '') => t.courseReachSalesAddressChanged({
    before: addressParams(before, earlier, earlierSite, earlierWritten),
    after: addressParams(after, stored, site, written),
  }),
  parts: [...addressParts(after), ...addressParts(before)],
});

export const courseReachMessage = (t: Translations, sentence: CourseReachSentence): CourseReachMessage => {
  switch (sentence.kind) {
    case 'renamed': {
      const renamed = sentence.publicPage ? t.courseReachRenamedPublic : t.courseReachRenamed;
      return { text: (before = '', after = '') => renamed({ before, after }), parts: [text(sentence.before), text(sentence.after)] };
    }
    case 'page-opens':
      return {
        text: (modules = '', previews = '') => [
          t.courseReachPageOpens({ names: modules, count: sentence.modules.length }),
          t.courseReachPagePreviews({ names: previews, count: sentence.previewLessons.length }),
          t.courseReachPageCheck,
        ].join(' '),
        parts: [names(sentence.modules), names(sentence.previewLessons)],
      };
    case 'previews-already-open':
      return namesMessage(t.courseReachPreviewsAlreadyOpen, sentence.lessons);
    case 'page-closes':
      return namesMessage(t.courseReachPageCloses, sentence.previewLessons);
    case 'previews-stay-open':
      return namesMessage(t.courseReachPreviewsStayOpen, sentence.lessons);
    case 'no-page':
      return plain(sentence.archived ? t.courseReachNoPageArchived : t.courseReachNoPagePrivate);
    case 'page-when-restored':
      return plain(sentence.opens ? t.courseReachOpensWhenRestored : t.courseReachClosedWhenRestored);
    case 'sales-address-set':
      return addressMessage(t.courseReachSalesAddressSet, sentence.address);
    case 'sales-address-changed':
      return addressChangeMessage(t, sentence.before, sentence.address);
    case 'sales-address-kept':
      return addressMessage(t.courseReachSalesAddressKept, sentence.address);
    case 'sales-address-removed':
      return addressMessage(t.courseReachSalesAddressRemoved, sentence.before);
    case 'member-access-unchanged':
      return plain(t.courseReachMemberAccessUnchanged);
    case 'members-see-outline':
      return plain(t.courseReachMembersSeeOutline);
    case 'members-list-leaves':
      return plain(t.courseReachMembersListLeaves);
    case 'members-list-returns':
      return plain(t.courseReachMembersListReturns);
  }
};

const plainPart = (t: Translations, part: CourseReachPart): string => part.kind === 'text'
  ? part.value
  : part.labels.map((label) => {
    const name = courseReachNameMessage(t, label);
    return name.sentence(name.value);
  }).join(COURSE_REACH_NAME_SEPARATOR);

export const courseReachMessageText = (t: Translations, sentence: CourseReachSentence): string => {
  const message = courseReachMessage(t, sentence);
  return message.text(...message.parts.map((part) => plainPart(t, part)));
};
