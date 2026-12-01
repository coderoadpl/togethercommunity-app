import type { ErasureBackfillCursor, PlatformAuditEvent } from '#core/domain/index.js';

import type { ErasedAddressBackfillRepository } from '../ports.js';
import type { ErasureBackfillDeps } from '../usecases/erasure-backfill.js';

export const BACKFILL_NOW = '2026-10-10T12:00:00.000Z';

export const makeErasureBackfillFixture = (overrides: Partial<ErasedAddressBackfillRepository> = {}) => {
  const workspaceIds = ['workspace-a', 'workspace-b'];
  let nextId = 0;
  const audits: PlatformAuditEvent[] = [];
  const cursors = new Map<string, ErasureBackfillCursor>();
  const repository: ErasedAddressBackfillRepository = {
    listTenantIds: async ({ tenantId, afterId, limit }) => workspaceIds.filter((id) =>
      (tenantId === null || id === tenantId) && (afterId === null || id > afterId)).sort().slice(0, limit),
    checkAddressKey: async (tenantId) => tenantId === 'workspace-b' ? 'unverified' : 'matches',
    readSnapshot: async (tenantId, read) => read({
      readEvidence: async () => [{ emailHmac: `${tenantId}:hidden-address@example.test`, erasedAt: BACKFILL_NOW,
        memberId: 'hidden-member', contactId: null, placeholder: null }],
      readDeliveryCandidates: async () => ({ marketing: [], transactional: [] }),
    }),
    scrubInboxPage: async () => ({ changed: 0, deferred: 0, next: null }),
    scrubEventPage: async () => ({ changed: 0, suppressions: 0, next: null }),
    scrubSuppressionKeys: async () => 0,
    ...overrides,
  };
  const deps: ErasureBackfillDeps = {
    repository,
    cursorCodec: {
      seal: (cursor) => {
        const id = `cursor-${cursors.size}`;
        cursors.set(id, cursor);
        return id;
      },
      open: (token) => cursors.get(token),
    },
    hmac: { compute: (tenantId, email) => `${tenantId}:${email}` },
    clock: { nowIso: () => BACKFILL_NOW },
    ids: { nextId: () => `audit-${nextId++}` },
    platformAudit: { record: async (event) => { audits.push(event); } },
    environment: 'test',
  };
  return { deps, workspaceIds, audits, cursors };
};
