import { useNavigate } from '@tanstack/react-router';

import { changeProposalNotificationFacts, type Notification } from '#core/domain/index.js';

import { translateDeletedContent } from './i18n/deleted-content.js';
import type { Messages } from './i18n/index.js';

export type NotificationTarget =
  | { kind: 'space-thread'; spaceId: string; postId: string }
  | { kind: 'lesson-thread'; courseId: string; lessonId: string; rootPostId: string }
  | { kind: 'dm-conversation'; conversationId: string }
  | { kind: 'dm-reports' }
  | { kind: 'space-event'; spaceId: string; eventId: string }
  | { kind: 'tenant-domains' }
  | { kind: 'change-proposals' }
  | { kind: 'none' };

const TENANT_DOMAIN_KINDS: readonly Notification['kind'][] = [
  'tenant-domain-verified',
  'tenant-domain-error',
];

export const notificationTarget = (notification: Notification): NotificationTarget => {
  const { contextKind, contextId, rootPostId, courseId, eventId } = notification.payload;
  if (TENANT_DOMAIN_KINDS.includes(notification.kind)) return { kind: 'tenant-domains' };
  if (notification.kind === 'dm-report') return { kind: 'dm-reports' };
  if (notification.kind === 'change-proposal') return { kind: 'change-proposals' };
  if (contextId === null) return { kind: 'none' };
  if (notification.kind === 'space-event') {
    return eventId === null
      ? { kind: 'none' }
      : { kind: 'space-event', spaceId: contextId, eventId };
  }
  if (contextKind === 'dm') return { kind: 'dm-conversation', conversationId: contextId };
  if (rootPostId === null) return { kind: 'none' };
  if (contextKind === 'space') {
    return { kind: 'space-thread', spaceId: contextId, postId: rootPostId };
  }
  return courseId === null
    ? { kind: 'none' }
    : { kind: 'lesson-thread', courseId, lessonId: contextId, rootPostId };
};

/** The one value a title puts in bold: the actor, the space or the domain. */
const notificationSubject = (notification: Notification): string =>
  TENANT_DOMAIN_KINDS.includes(notification.kind)
    ? notification.payload.domain ?? ''
    : notification.kind === 'space-event'
      ? notification.payload.lessonName
      : notification.kind === 'change-proposal'
        ? changeProposalNotificationFacts(notification)?.keyName ?? ''
        : notification.payload.authorDisplay ?? '';

const changeProposalGroupTitle = (notification: Notification): string =>
  changeProposalNotificationFacts(notification)?.groupTitle ?? '';

const titleWithSubject = (t: Messages, notification: Notification, subject: string): string => {
  const { lessonName } = notification.payload;
  return notification.kind === 'tenant-domain-verified'
  ? t.notifications.tenantDomainVerified({ domain: subject })
  : notification.kind === 'tenant-domain-error'
  ? t.notifications.tenantDomainError({ domain: subject })
  : notification.kind === 'dm-report'
  ? t.notifications.dmReport({ reporter: subject })
  : notification.kind === 'change-proposal'
  ? t.notifications.changeProposal({ key: subject })
  : notification.kind === 'space-event'
    ? t.notifications.spaceEvent({ space: subject })
    : notification.kind === 'dm-message'
    ? t.notifications.dmMessage({ author: subject })
    : notification.kind === 'space-post'
      ? t.notifications.spacePost({ author: subject, space: lessonName })
      : notification.kind === 'lesson-question'
        ? t.notifications.lessonQuestion({ author: subject, lesson: lessonName })
        : t.notifications.threadReply({ author: subject, lesson: lessonName });
};

export const notificationSnippet = (t: Messages, notification: Notification): string => {
  if (notification.kind === 'change-proposal') {
    const title = changeProposalGroupTitle(notification);
    return title.length === 0 ? '' : t.notifications.changeProposalGroup({ title });
  }
  const { snippet } = notification.payload;
  return snippet.length === 0 ? '' : translateDeletedContent(snippet, t);
};

/** A placeholder no message bundle and no user-supplied name can contain. */
const SUBJECT_SLOT = '\u0000';

interface IsolatedLine {
  before: string;
  isolated: string;
  after: string;
}

export const notificationSnippetParts = (t: Messages, notification: Notification): IsolatedLine => {
  const snippet = changeProposalGroupTitle(notification);
  if (notification.kind !== 'change-proposal' || snippet.length === 0) {
    return { before: notificationSnippet(t, notification), isolated: '', after: '' };
  }
  const sentence = t.notifications.changeProposalGroup({ title: SUBJECT_SLOT });
  const slot = sentence.indexOf(SUBJECT_SLOT);
  if (slot === -1) return { before: notificationSnippet(t, notification), isolated: '', after: '' };
  return { before: sentence.slice(0, slot), isolated: snippet, after: sentence.slice(slot + 1) };
};

export const notificationTitle = (t: Messages, notification: Notification): string =>
  titleWithSubject(t, notification, translateDeletedContent(notificationSubject(notification), t));

export const notificationTitleParts = (
  t: Messages,
  notification: Notification,
): { before: string; subject: string; after: string } => {
  const subject = translateDeletedContent(notificationSubject(notification), t);
  if (subject.length === 0) return { before: notificationTitle(t, notification), subject, after: '' };
  const sentence = titleWithSubject(t, notification, SUBJECT_SLOT);
  const slot = sentence.indexOf(SUBJECT_SLOT);
  if (slot === -1) return { before: sentence, subject: '', after: '' };
  return { before: sentence.slice(0, slot), subject, after: sentence.slice(slot + 1) };
};

export const useNotificationNavigation = () => {
  const navigate = useNavigate();
  return (target: NotificationTarget) => {
    if (target.kind === 'space-thread') {
      void navigate({
        to: '/community/$spaceId/posts/$postId',
        params: { spaceId: target.spaceId, postId: target.postId },
      });
    } else if (target.kind === 'lesson-thread') {
      void navigate({
        to: '/my/courses/$courseId/lessons/$lessonId',
        params: { courseId: target.courseId, lessonId: target.lessonId },
        search: { thread: target.rootPostId },
      });
    } else if (target.kind === 'dm-conversation') {
      void navigate({
        to: '/messages/$conversationId',
        params: { conversationId: target.conversationId },
      });
    } else if (target.kind === 'dm-reports') {
      void navigate({ to: '/panel/reports' });
    } else if (target.kind === 'change-proposals') {
      void navigate({ to: '/panel/proposals' });
    } else if (target.kind === 'tenant-domains') {
      void navigate({ to: '/panel/settings', hash: 'addresses' });
    } else if (target.kind === 'space-event') {
      void navigate({
        to: '/community/$spaceId/events/$eventId',
        params: { spaceId: target.spaceId, eventId: target.eventId },
      });
    }
  };
};
