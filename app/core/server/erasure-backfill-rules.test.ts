import { expect, it } from 'vitest';

import { historicalRecipients, historicDeliveryRefs } from './erasure-backfill-rules.js';

const erasedAt = '2026-10-02T12:00:00.000Z';

it('does not echo an invalid erasure record', () => {
  expect(historicalRecipients('workspace', [{ emailHmac: 'hidden-key', erasedAt: 'former@example.test',
    memberId: 'hidden-member', contactId: 'hidden-contact', placeholder: null }], (email) => email)).toEqual({ ok: false, error: {
    code: 'conflict', message: 'An erasure record in workspace workspace has an invalid timestamp', details: { tenantId: 'workspace' },
  } });
});

it('lets a live owner override erasure evidence from the contact, placeholder and timestamp', () => {
  const placeholder = 'deleted-contact@anonymized.invalid';
  const evidence = historicalRecipients('workspace', [{ emailHmac: 'former@example.test', erasedAt,
    contactId: 'erased-contact', memberId: null, placeholder }], (email) => email);
  if (!evidence.ok) throw new Error(evidence.error.message);
  const row = { id: 'unattributed', email: placeholder, sesMessageId: 'old-ses', contactId: 'erased-contact',
    createdAt: '2026-10-03T12:00:00.000Z', ownerId: null, ownerDeletedAt: null };
  const refs = historicDeliveryRefs({ marketing: [row, { ...row, id: 'live', sesMessageId: 'live-ses', ownerId: 'live-owner' },
    { ...row, id: 'live-earlier', email: 'former@example.test', createdAt: erasedAt, ownerId: 'live-owner' }], transactional: [] }, evidence.value);
  expect([...refs.marketing]).toEqual(['unattributed']);
  expect([...refs.messageIds]).toEqual(['old-ses']);
});
