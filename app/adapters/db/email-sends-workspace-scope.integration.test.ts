import { afterAll, beforeAll, expect, it } from 'vitest';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailSendRepository } from './email-sends.js';
import { campaigns, campaignSends, consentDefinitions, emailEvents, emailOutbox, marketingContacts, members, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_sends_workspace_scope', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
});

afterAll(async () => { await database?.close(); });

const sends = () => createEmailSendRepository(database.db, hmac);

const workspacePair = async (name: string) => {
  const pair = { first: `${name}-a`, second: `${name}-b` };
  await database.db.insert(tenants).values(Object.values(pair).map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  return pair;
};

const storeTransactional = async (tenantId: string, id: string, to: string) => {
  await database.db.insert(emailOutbox).values({
    id, tenantId, to, kind: payload.kind, payload, status: 'sent', nextAttemptAt: at, createdAt: at, sentAt: at,
  });
};

const storeCampaign = async (tenantId: string, id: string, name: string) => {
  const consentDefinitionId = `${id}-consent`;
  await database.db.insert(consentDefinitions).values({
    id: consentDefinitionId, tenantId, key: 'newsletter', kind: 'optional_marketing', channel: 'email',
    documentRef: { mode: 'url', url: 'https://example.org/privacy' }, status: 'active', createdAt: at, updatedAt: at,
  });
  await database.db.insert(campaigns).values({
    id, tenantId, name, subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>', consentDefinitionId, status: 'finished', createdAt: at,
  });
};

it('ignores run events of another workspace that carry the same message id', async () => {
  const { first, second } = await workspacePair('run-events');
  const id = 'run-events-message';
  await storeTransactional(first, id, 'recipient@example.org');
  const event = { mailKind: 'transactional', refId: id, type: 'claimed', occurredAt: at, createdAt: at } as const;
  await database.db.insert(emailEvents).values([
    { ...event, id: 'run-events-own', tenantId: first, meta: { runId: 'own-run' } },
    { ...event, id: 'run-events-foreign', tenantId: second, meta: { runId: 'foreign-run' } },
  ]);

  expect((await sends().listPage(first, { runId: 'own-run', limit: 10 })).sends).toMatchObject([{ id }]);
  expect((await sends().listPage(first, { runId: 'foreign-run', limit: 10 })).sends).toEqual([]);
});

it('does not show the name of a campaign that belongs to another workspace', async () => {
  const { first, second } = await workspacePair('campaign-name');
  await storeCampaign(first, 'own-campaign', 'Own campaign');
  await storeCampaign(second, 'foreign-campaign', 'Foreign campaign');
  const send = { tenantId: first, source: 'broadcast', subject: 'News', status: 'sent', createdAt: at, sentAt: at } as const;
  await database.db.insert(campaignSends).values([
    { ...send, id: 'own-campaign-send', email: 'one@example.org', campaignId: 'own-campaign' },
    { ...send, id: 'foreign-campaign-send', email: 'two@example.org', campaignId: 'foreign-campaign' },
  ]);

  expect(await sends().findById(first, 'marketing', 'own-campaign-send')).toMatchObject({ campaignName: 'Own campaign' });
  expect(await sends().findById(first, 'marketing', 'foreign-campaign-send')).toMatchObject({ campaignName: null });
});

it('does not resolve a contact of another workspace', async () => {
  const { first, second } = await workspacePair('contact-scope');
  const email = 'contact@example.org';
  const contact = { email, createdAt: at, updatedAt: at };
  await database.db.insert(marketingContacts).values([
    { ...contact, id: 'own-contact', tenantId: first, emailHmac: hmac.compute(first, email) },
    { ...contact, id: 'foreign-contact', tenantId: second, emailHmac: hmac.compute(second, email) },
  ]);
  const id = 'contact-scope-message';
  await storeTransactional(first, id, email);

  expect((await sends().listPage(first, { contactId: 'own-contact', limit: 10 })).sends).toMatchObject([{ id }]);
  expect(await sends().listPage(first, { contactId: 'foreign-contact', limit: 10 })).toEqual({ sends: [], nextCursor: null });
});

it('resolves the address of a member id in the requested workspace', async () => {
  const { first, second } = await workspacePair('member-scope');
  const memberId = 'shared-member';
  const firstEmail = 'first-holder@example.org';
  const secondEmail = 'second-holder@example.org';
  await database.db.insert(members).values([
    { id: memberId, tenantId: first, userId: 'first-user', email: firstEmail, createdAt: at },
    { id: memberId, tenantId: second, userId: 'second-user', email: secondEmail, createdAt: at },
  ]);
  for (const tenantId of [first, second]) {
    await storeTransactional(tenantId, `${tenantId}-first`, firstEmail);
    await storeTransactional(tenantId, `${tenantId}-second`, secondEmail);
  }

  expect((await sends().listForMember(first, { memberId, email: firstEmail })).map(({ id }) => id)).toEqual([`${first}-first`]);
  expect((await sends().listForMember(second, { memberId, email: secondEmail })).map(({ id }) => id)).toEqual([`${second}-second`]);
});
