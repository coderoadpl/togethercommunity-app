import { describe, expect, it } from 'vitest';

import { parseMarketingSesEvents, storedCanonicalSnsEnvelopeSchema } from './marketing-sns-inbox.js';

const NOW = '2026-09-10T10:00:00.000Z';

it.each((['Notification', 'SubscriptionConfirmation'] as const).flatMap((type) =>
  [undefined, null, { recipient: 'private@example.test' }, 'https://sns.example.test/confirm'].map((subscribeUrl) => ({ type, subscribeUrl }))))('retains only canonical fields for $type with SubscribeURL=$subscribeUrl', ({ type, subscribeUrl }) => {
  const signed = { Type: type, MessageId: 'receipt-id', TopicArn: 'topic', Timestamp: NOW, Message: 'signed-message' };
  const canonical = storedCanonicalSnsEnvelopeSchema.parse({ ...signed, SubscribeURL: subscribeUrl, unsignedRecipient: 'private@example.test' });
  expect(JSON.stringify(canonical)).toBe(JSON.stringify({ ...signed,
    ...(type === 'SubscriptionConfirmation' && typeof subscribeUrl === 'string' ? { SubscribeURL: subscribeUrl } : {}),
  }));
});

describe('parseMarketingSesEvents', () => {
  it('reads a Send event as a correlation event at the mail timestamp', () => {
    expect(parseMarketingSesEvents({ eventType: 'Send', mail: { messageId: 'ses-send', timestamp: NOW, tags: { 'together-send-id': ['send-1'] } }, send: {} }, 'topic'))
      .toMatchObject([{ kind: 'send', messageId: 'ses-send', campaignSendId: 'send-1', occurredAt: NOW }]);
    expect(parseMarketingSesEvents({ eventType: 'Send', mail: { messageId: 'ses-send' } }, 'topic')).toEqual([]);
  });

  it.each(['notificationType', 'eventType'] as const)(
    'preserves bounce diagnostics from the %s payload shape',
    (discriminator) => {
      const events = parseMarketingSesEvents({
        [discriminator]: 'Bounce',
        mail: { messageId: 'ses-message-1' },
        bounce: {
          timestamp: NOW,
          bounceType: 'Undetermined',
          bounceSubType: 'Undetermined',
          bouncedRecipients: [{
            emailAddress: 'recipient@example.test',
            status: '5.0.0',
            diagnosticCode: 'smtp; 250 automated response',
            action: 'failed',
          }],
        },
      }, 'arn:aws:sns:eu-central-1:000000000000:events');

      expect(events).toMatchObject([{
        kind: 'bounce',
        bounceType: 'Undetermined',
        bounceSubType: 'Undetermined',
        status: '5.0.0',
        diagnosticCode: 'smtp; 250 automated response',
        action: 'failed',
      }]);
    },
  );

  it.each([
    { bounceType: 'Permanent', destination: ['one@example.test'], recipient: 'one@example.test' },
    { bounceType: 'Permanent', destination: ['one@example.test', 'two@example.test'], recipient: undefined },
    { bounceType: 'Transient', destination: ['one@example.test'], recipient: undefined },
  ])('uses a single destination only for a permanent bounce with no named recipients ($bounceType, $destination)', ({ bounceType, destination, recipient }) => {
    const events = parseMarketingSesEvents({ eventType: 'Bounce', mail: { messageId: 'ses-message', destination },
      bounce: { timestamp: NOW, bounceType, bouncedRecipients: [] },
    }, 'topic');
    if (recipient === undefined) expect(events).toEqual([]);
    else expect(events).toMatchObject([{ kind: 'bounce', recipient, status: null, diagnosticCode: null, action: null }]);
  });

  it('normalizes omitted bounce diagnostics to null', () => {
    expect(parseMarketingSesEvents({
      eventType: 'Bounce',
      mail: { messageId: 'ses-message-2' },
      bounce: {
        timestamp: NOW,
        bounceType: 'Permanent',
        bouncedRecipients: [{ emailAddress: 'recipient@example.test' }],
      },
    }, 'arn:aws:sns:eu-central-1:000000000000:events')).toMatchObject([{
      kind: 'bounce',
      bounceSubType: null,
      status: null,
      diagnosticCode: null,
      action: null,
    }]);
  });
});
