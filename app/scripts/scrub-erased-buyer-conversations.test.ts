import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

import { buyerConversations, marketingContacts, marketingDirectoryEvents, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';

it('exits nonzero with only a fixed message when a database write is refused', async () => {
  const base = process.env['DATABASE_URL'];
  if (base === undefined) throw new Error('A base database is required');
  const fixture = await createTestDatabase('together_buyer_scrub_command', base);
  const tenantId = 'scrub-command';
  const createdAt = '2026-11-25T10:00:00.000Z';
  try {
    await fixture.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt });
    await fixture.db.insert(marketingContacts).values({ id: 'contact', tenantId, email: 'erased@example.test', emailHmac: 'erased-hmac', source: 'manual', createdAt, updatedAt: createdAt });
    await fixture.db.insert(marketingDirectoryEvents).values({ id: 'erased', tenantId, subjectKind: 'contact', subjectId: 'contact', sequence: 1,
      type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: createdAt, createdAt });
    await fixture.db.insert(buyerConversations).values({ id: 'conversation', tenantId, scope: 'contact', ownerContactId: 'contact', ownerEpoch: 0, replyToken: 'reply', createdAt, lastEntryAt: createdAt });
    const readOnly = new URL(fixture.url);
    readOnly.searchParams.set('options', '-c default_transaction_read_only=on');
    const run = promisify(execFile);
    const args = ['--import', 'tsx', 'scripts/scrub-erased-buyer-conversations.ts', '--tenant', tenantId, '--apply'];
    const result = await run(process.execPath, args, { env: { ...process.env, DATABASE_URL: readOnly.toString() } })
      .catch((failure: { code: number; stderr: string; stdout: string }) => ({
        code: failure.code, stdout: failure.stdout, fixedError: failure.stderr === 'Buyer conversation scrub failed.\n',
      }));
    expect(result).toEqual({ code: 1, stdout: '', fixedError: true });
    const { stdout, stderr } = await run(process.execPath, args, { env: { ...process.env, DATABASE_URL: fixture.url } });
    expect(JSON.parse(stdout)).toEqual({ mode: 'apply', conversations: 1, entries: 0, attachments: 0 });
    expect(stderr).toBe('');
  } finally {
    await fixture.close();
  }
}, 30_000);
