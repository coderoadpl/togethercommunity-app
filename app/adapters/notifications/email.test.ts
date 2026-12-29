import { describe, expect, it } from 'vitest';

import { ok, type EmailOutboxPayload, type Notification } from '#core/domain/index.js';
import type { EmailOutboxRepository, NotificationDeliveryContext } from '#core/server/index.js';

import { createEmailNotificationChannel } from './email.js';

const notification: Notification = {
  id: 'n1',
  tenantId: 't1',
  recipientUserId: 'u2',
  kind: 'thread-reply',
  payload: {
    rootPostId: 'p1',
    postId: 'p2',
    contextKind: 'lesson',
    contextId: 'l1',
    courseId: 'c1',
    eventId: null,
    domain: null,
    lessonName: 'Hammock lesson',
    authorDisplay: 'Olivia',
    authorAvatarUrl: null,
    snippet: 'Great question!',
  },
  sourceKey: null,
  readAt: null,
  createdAt: '2026-07-15T10:00:00.000Z',
};

const context: NotificationDeliveryContext = {
  recipientMemberId: 'member-u2',
  recipientEmail: 'u2@example.com',
  tenantName: 'Caravan',
  contextName: 'Hammock lesson',
  contextUrl: 'http://acme.localhost:48730/my/courses/c1/lessons/l1',
  language: 'en',
};

const captureEmail = () => {
  const sent: Array<{ to: string; payload: EmailOutboxPayload }> = [];
  const port: EmailOutboxRepository = {
    enqueue: async (message) => {
      sent.push({ to: message.to, payload: message.payload });
      return ok({ id: message.id });
    },
    deferTenant: async () => undefined,
    claimBatch: async () => ok([]),
    markSent: async () => ok(undefined),
    markFailed: async () => ok({ applied: true, redacted: false }),
  };
  return { sent, port };
};

const channel = (port: EmailOutboxRepository) => createEmailNotificationChannel(
  port,
  { nowIso: () => '2026-07-15T10:00:00.000Z' },
  () => undefined,
);

describe('email notification channel', () => {
  it('uses the persisted notification id as the outbox id across retry attempts', async () => {
    const { port } = captureEmail();
    const ids: string[] = [];
    port.enqueue = async (input) => {
      expect(input.onConflict).toBe('keep-existing');
      ids.push(input.id);
      return ok({ id: input.id });
    };
    await channel(port).deliver(notification, context);
    await channel(port).deliver(notification, context);
    await channel(port).deliver({ ...notification, id: 'n2' }, context);
    expect(ids).toEqual(['notification:n1', 'notification:n1', 'notification:n2']);
  });

  it('renders the threadReply template onto the recipient address', async () => {
    const { sent, port } = captureEmail();

    const delivered = await channel(port).deliver(notification, context);

    expect(delivered.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('u2@example.com');
    expect(sent[0]?.payload).toMatchObject({ kind: 'thread-reply', lessonName: 'Hammock lesson', authorDisplay: 'Olivia', snippet: 'Great question!', tenantName: 'Caravan' });
  });

  it('renders the spacePost template for space-post notifications', async () => {
    const { sent, port } = captureEmail();

    const delivered = await channel(port).deliver(
      {
        ...notification,
        kind: 'space-post',
        payload: {
          ...notification.payload,
          contextKind: 'space',
          contextId: 's1',
          courseId: null,
          lessonName: 'Community',
        },
      },
      {
        ...context,
        contextName: 'Community',
        contextUrl: 'http://acme.localhost:48730/community/s1/posts/p1',
      },
    );

    expect(delivered.ok).toBe(true);
    expect(sent[0]?.payload).toMatchObject({ kind: 'space-post', spaceName: 'Community', url: 'http://acme.localhost:48730/community/s1/posts/p1' });
  });

  it('renders the lesson question template for lesson-question notifications', async () => {
    const { sent, port } = captureEmail();

    const delivered = await channel(port).deliver(
      { ...notification, kind: 'lesson-question' },
      { ...context, language: 'en' },
    );

    expect(delivered.ok).toBe(true);
    expect(sent[0]?.payload).toMatchObject({ kind: 'lesson-question', language: 'en', lessonName: 'Hammock lesson' });
  });

  it('renders the directMessage template for dm-message notifications', async () => {
    const { sent, port } = captureEmail();

    const delivered = await channel(port).deliver(
      {
        ...notification,
        kind: 'dm-message',
        payload: {
          ...notification.payload,
          contextKind: 'dm',
          contextId: 'dc1',
          courseId: null,
          lessonName: 'Olivia',
          snippet: 'Hi, I have a question about hammocks',
        },
      },
      {
        ...context,
        contextName: 'Olivia',
        contextUrl: 'http://acme.localhost:48730/messages/dc1',
      },
    );

    expect(delivered.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload).toMatchObject({
      kind: 'direct-message',
      language: 'en',
      tenantName: 'Caravan',
      senderDisplay: 'Olivia',
      snippet: 'Hi, I have a question about hammocks',
      url: 'http://acme.localhost:48730/messages/dc1',
    });
  });

  it.each(['tenant-domain-verified', 'tenant-domain-error'] as const)(
    'sends no e-mail for the in-app-only %s notification',
    async (kind) => {
      const { sent, port } = captureEmail();

      const delivered = await channel(port).deliver(
        {
          ...notification,
          kind,
          payload: {
            ...notification.payload,
            contextKind: 'tenant',
            rootPostId: null,
            postId: null,
            contextId: null,
            courseId: null,
            domain: 'course.acme.example',
            lessonName: '',
            authorDisplay: null,
          },
        },
        context,
      );

      expect(delivered.ok).toBe(true);
      expect(sent).toEqual([]);
    },
  );

  it('skips recipients without an email address', async () => {
    const { sent, port } = captureEmail();

    const delivered = await channel(port).deliver(notification, {
      ...context,
      recipientEmail: null,
    });

    expect(delivered.ok).toBe(true);
    expect(sent).toEqual([]);
  });
});
