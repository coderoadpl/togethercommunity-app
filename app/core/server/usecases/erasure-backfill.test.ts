import { expect, it, vi } from 'vitest';

import { type ErasureBackfillChunk, type ErasureBackfillCursor, type ErasureBackfillInput } from '#core/domain/index.js';

import type { ErasedAddressBackfillRepository } from '../ports.js';
import { BACKFILL_NOW, makeErasureBackfillFixture } from '../testing/erasure-backfill-fakes.js';
import { operatorCtx } from '../testing/operator-tenant-fakes.js';
import { runErasureBackfillChunk, type ErasureBackfillDeps } from './erasure-backfill.js';

const call = (deps: ErasureBackfillDeps, input: ErasureBackfillInput) => runErasureBackfillChunk(operatorCtx, input, deps);
const chunk = async (deps: ErasureBackfillDeps, input: ErasureBackfillInput) => {
  const result = await call(deps, input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const collect = async (deps: ErasureBackfillDeps, apply: boolean) => {
  const chunks: ErasureBackfillChunk[] = [];
  let cursor: string | null = null;
  do {
    const data = await chunk(deps, { apply, ...(cursor === null ? {} : { cursor }) });
    chunks.push(data);
    cursor = data.cursor;
    if (chunks.length > 20) throw new Error('Backfill did not finish');
  } while (cursor !== null);
  return chunks;
};

it('verifies every workspace before scrubbing and runs each phase in workspace order, with dry-run and apply parity', async () => {
  const run = async (apply: boolean) => {
    const phases: string[] = [];
    const f = makeErasureBackfillFixture({
      checkAddressKey: async (id) => { phases.push(`verify:${id}`); return id === 'workspace-b' ? 'unverified' : 'matches'; },
      readSnapshot: async (tenantId, read) => read({
        readEvidence: async () => [{ emailHmac: `${tenantId}:hidden-address@example.test`, erasedAt: BACKFILL_NOW, memberId: null, contactId: null, placeholder: null }],
        readDeliveryCandidates: async () => {
          const row = { id: 'send', email: 'hidden-address@example.test', sesMessageId: null, createdAt: BACKFILL_NOW, ownerId: null, ownerDeletedAt: null, liveOwner: false, erasedSubject: false };
          return { marketing: [{ ...row, contactId: null }], transactional: [row] };
        },
      }),
      scrubInboxPage: async (id, matcher, write) => {
        expect(write.apply).toBe(apply);
        expect(matcher.matches({ messageId: 'ses', recipients: ['hidden-address@example.test'] })).toBe(true);
        phases.push(`inbox:${id}`);
        return { changed: 2, deferred: 1, next: null };
      },
      scrubEventPage: async (id, kind, refs, _after, write) => {
        expect(write.apply).toBe(apply);
        expect(refs).toEqual(['send']);
        phases.push(`${kind}:${id}`);
        return { changed: 3, suppressions: 0, next: null };
      },
      scrubSuppressionKeys: async (id, _keys, write) => { expect(write.apply).toBe(apply); phases.push(`suppressions:${id}`); return 4; },
    });
    const chunks = await collect(f.deps, apply);
    expect(phases).toEqual([...f.workspaceIds.map((id) => `verify:${id}`), ...f.workspaceIds.flatMap((id) =>
      [...(id === 'workspace-b' ? [] : ['inbox']), 'marketing', 'transactional', 'suppressions'].map((phase) => `${phase}:${id}`))]);
    expect(chunks[0]).toMatchObject({ tenants: 2, unverifiedTenantIds: ['workspace-b'] });
    expect(chunks.at(-1)?.cursor).toBeNull();
    for (const data of chunks) expect(data.written).toBe(apply ? data.eventsToScrub + data.receiptsToScrub + data.suppressionsToScrub : 0);
    expect(f.audits).toHaveLength(apply ? chunks.length : 0);
    return chunks.map(({ addressKeys, suppressionsToScrub, receiptsToScrub, eventsToScrub, receiptsDeferred }) =>
      ({ addressKeys, suppressionsToScrub, receiptsToScrub, eventsToScrub, receiptsDeferred }));
  };
  expect(await run(false)).toEqual(await run(true));
});

it.each([false, true])('does not touch scrub ports even if a later verify chunk has a mismatched key (apply=%s)', async (apply) => {
  const checkAddressKey = vi.fn<ErasedAddressBackfillRepository['checkAddressKey']>(async (id) => id === 'workspace-100' ? 'mismatch' : 'matches');
  const f = makeErasureBackfillFixture({ checkAddressKey });
  const readSnapshot = vi.spyOn(f.deps.repository, 'readSnapshot');
  f.workspaceIds.splice(0, 2, ...Array.from({ length: 101 }, (_, index) => `workspace-${String(index).padStart(3, '0')}`));
  const first = await chunk(f.deps, { apply });
  expect(first.tenants).toBe(100);
  expect(checkAddressKey).toHaveBeenCalledTimes(100);
  if (first.cursor === null) throw new Error('Expected continuation');
  expect(f.cursors.get(first.cursor)).toMatchObject({ checked: false, phase: 'verify' });
  await expect(call(f.deps, { apply, cursor: first.cursor })).resolves.toMatchObject({ ok: false, error: { code: 'erasure_key_mismatch' } });
  expect(readSnapshot).not.toHaveBeenCalled();
  if (apply) expect(f.audits.at(-1)).toMatchObject({ status: 'failed', detail: 'error=erasure_key_mismatch' });
  else expect(f.audits).toEqual([]);
});

it.each([250, 251])('verifies the workspace limit before any scrub page (%s workspaces)', async (count) => {
  const f = makeErasureBackfillFixture({ scrubInboxPage: async () => ({ changed: 1, deferred: 0, next: null }) });
  f.workspaceIds.splice(0, 2, ...Array.from({ length: count }, (_, index) => `workspace-${String(index).padStart(3, '0')}`));
  const readSnapshot = vi.spyOn(f.deps.repository, 'readSnapshot');
  const scrubPorts = [vi.spyOn(f.deps.repository, 'scrubInboxPage'), vi.spyOn(f.deps.repository, 'scrubEventPage'),
    vi.spyOn(f.deps.repository, 'scrubSuppressionKeys')];
  const input = { apply: true };
  let cursor: string | undefined;
  for (const afterId of ['workspace-099', 'workspace-199']) {
    const first = await chunk(f.deps, { ...input, ...(cursor === undefined ? {} : { cursor }) });
    expect(first.tenants).toBe(100);
    if (first.cursor === null) throw new Error('Expected verification continuation');
    expect(f.cursors.get(first.cursor)).toMatchObject({ phase: 'verify', tenantId: afterId });
    cursor = first.cursor;
  }
  if (cursor === undefined) throw new Error('Expected verification cursor');
  const limit = await call(f.deps, { ...input, cursor });
  expect(readSnapshot).not.toHaveBeenCalled();
  for (const scrub of scrubPorts) expect(scrub).not.toHaveBeenCalled();
  expect(f.audits.some(({ detail }) => detail?.includes('page=true'))).toBe(false);
  if (count === 251) {
    expect(limit).toMatchObject({ ok: false, error: { code: 'validation',
      message: 'Too many workspaces for one backfill; run it for one workspace at a time' } });
    expect(f.audits.at(-1)).toMatchObject({ status: 'failed', detail: expect.stringContaining('phase=verify') });
    return;
  }
  if (!limit.ok || limit.value.cursor === null) throw new Error('Expected scrub continuation');
  expect(limit.value).toMatchObject({ tenants: 50 });
  expect(f.cursors.get(limit.value.cursor)).toMatchObject({ phase: 'inbox', checked: true, tenantId: 'workspace-000' });
  expect(await chunk(f.deps, { ...input, cursor: limit.value.cursor })).toMatchObject({ receiptsToScrub: 1 });
  expect(scrubPorts[0]).toHaveBeenCalledTimes(1);
});

it('rejects a sealed verification continuation that exceeds the cursor bound', async () => {
  const f = makeErasureBackfillFixture();
  const seal = vi.spyOn(f.deps.cursorCodec, 'seal').mockReturnValue('a'.repeat(64 * 1024 + 1));
  const readSnapshot = vi.spyOn(f.deps.repository, 'readSnapshot');
  await expect(call(f.deps, { apply: true })).resolves.toMatchObject({ ok: false, error: { code: 'validation',
    message: 'Too many workspaces for one backfill; run it for one workspace at a time' } });
  expect(seal).toHaveBeenCalledOnce();
  expect(readSnapshot).not.toHaveBeenCalled();
});

it('skips the unverified inbox without reading a snapshot and still counts address keys', async () => {
  const f = makeErasureBackfillFixture();
  const readSnapshot = vi.spyOn(f.deps.repository, 'readSnapshot');
  const scrubInbox = vi.spyOn(f.deps.repository, 'scrubInboxPage');
  const input = { apply: true, tenantId: 'workspace-b' };
  const verified = await chunk(f.deps, input);
  if (verified.cursor === null) throw new Error('Expected inbox continuation');
  const inbox = await chunk(f.deps, { ...input, cursor: verified.cursor });
  expect(readSnapshot).not.toHaveBeenCalled();
  expect(scrubInbox).not.toHaveBeenCalled();
  expect(inbox).toMatchObject({ addressKeys: 0, receiptsToScrub: 0 });
  if (inbox.cursor === null) throw new Error('Expected marketing events continuation');
  expect(f.cursors.get(inbox.cursor)).toMatchObject({ phase: 'events-marketing', position: null });
  expect(await chunk(f.deps, { ...input, cursor: inbox.cursor })).toMatchObject({ addressKeys: 1 });
});

it('rejects a sealed scrub cursor for a workspace outside the checked list', async () => {
  const f = makeErasureBackfillFixture();
  const readSnapshot = vi.spyOn(f.deps.repository, 'readSnapshot');
  const cursor = f.deps.cursorCodec.seal({ v: 1, mode: 'apply', tenantFilter: null, runStartedAt: BACKFILL_NOW, runId: 'test-run',
    checked: true, checkedWorkspaces: [{ id: 'workspace-a', keyConfirmed: true }], phase: 'inbox', tenantId: 'workspace-b', position: null });
  await expect(call(f.deps, { apply: true, cursor })).resolves.toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid backfill cursor' } });
  expect(readSnapshot).not.toHaveBeenCalled();
  expect(f.audits.some(({ detail }) => detail?.includes('page=true'))).toBe(false);
});

it('returns a safe conflict on an invalid erasure timestamp before scrubbing a workspace', async () => {
  const f = makeErasureBackfillFixture({ readSnapshot: async (_id, read) => read({
    readEvidence: async () => [{ emailHmac: 'hidden-key', erasedAt: 'hidden-address@example.test', memberId: 'hidden-member', contactId: null, placeholder: null }],
    readDeliveryCandidates: async () => { throw new Error('Unexpected candidates'); },
  }) });
  const scrubInbox = vi.spyOn(f.deps.repository, 'scrubInboxPage');
  const input = { apply: true, tenantId: 'workspace-a' };
  const first = await chunk(f.deps, input);
  if (first.cursor === null) throw new Error('Expected continuation');
  expect(await call(f.deps, { ...input, cursor: first.cursor })).toEqual({ ok: false, error: {
    code: 'conflict', message: 'An erasure record in workspace workspace-a has an invalid timestamp', details: { tenantId: 'workspace-a' },
  } });
  expect(scrubInbox).not.toHaveBeenCalled();
  expect(f.audits.at(-1)?.detail).toBe('tenant=workspace-a phase=inbox error=conflict');
});

it('stops at a page boundary after 20 seconds and resumes after the last id', async () => {
  let now = Date.parse(BACKFILL_NOW);
  const scrubInboxPage = vi.fn<ErasedAddressBackfillRepository['scrubInboxPage']>(async (_id, _matcher, _apply, after) => {
    now += 10_000;
    return { changed: 1, deferred: 2, next: after === null ? 'page-1' : after === 'page-1' ? 'page-2' : null };
  });
  const f = makeErasureBackfillFixture({ scrubInboxPage });
  f.deps.clock.nowIso = () => new Date(now).toISOString();
  const input = { apply: false, tenantId: 'workspace-a' };
  const first = await chunk(f.deps, input);
  if (first.cursor === null) throw new Error('Expected inbox continuation');
  const inbox = await chunk(f.deps, { ...input, cursor: first.cursor });
  expect(inbox).toMatchObject({ receiptsToScrub: 2, receiptsDeferred: 4, addressKeys: 1 });
  if (inbox.cursor === null) throw new Error('Expected page continuation');
  expect(f.cursors.get(inbox.cursor)).toMatchObject({ phase: 'inbox', position: 'page-2' });
  expect(await chunk(f.deps, { ...input, cursor: inbox.cursor })).toMatchObject({ receiptsToScrub: 1, receiptsDeferred: 2, addressKeys: 0 });
  expect(scrubInboxPage.mock.calls.map((args) => args[3])).toEqual([null, 'page-1', 'page-2']);
});

it('preserves completed page counts and resumes at the same position when the next page is busy', async () => {
  let busy = true;
  const scrubInboxPage = vi.fn<ErasedAddressBackfillRepository['scrubInboxPage']>(async (_id, _matcher, _mode, after) => {
    if (after === null) return { changed: 1, deferred: 3, next: 'page-1' };
    return busy ? { changed: 0, next: after, busy: true } : { changed: 2, deferred: 4, next: null };
  });
  const f = makeErasureBackfillFixture({ scrubInboxPage });
  const input = { apply: true, tenantId: 'workspace-a' };
  const verified = await chunk(f.deps, input);
  if (verified.cursor === null) throw new Error('Expected inbox continuation');
  const first = await chunk(f.deps, { ...input, cursor: verified.cursor });
  expect(first).toMatchObject({ written: 1, receiptsToScrub: 1, receiptsDeferred: 3 });
  if (first.cursor === null) throw new Error('Expected busy page continuation');
  expect(f.cursors.get(first.cursor)).toMatchObject({ phase: 'inbox', position: 'page-1' });
  const retry = { ...input, cursor: first.cursor };
  await expect(call(f.deps, retry)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
  busy = false;
  expect(await chunk(f.deps, retry)).toMatchObject({ written: 2, receiptsToScrub: 2, receiptsDeferred: 4 });
  expect(scrubInboxPage.mock.calls.map((args) => args[3])).toEqual([null, 'page-1', 'page-1', 'page-1']);
});

it('rejects an unchecked scrub cursor and rejects callers without the operator capability', async () => {
  const f = makeErasureBackfillFixture();
  const state = { v: 1, mode: 'dry-run', tenantFilter: null, runStartedAt: BACKFILL_NOW, runId: 'test-run', checked: false, checkedWorkspaces: [{ id: 'workspace-a', keyConfirmed: true }], phase: 'inbox', tenantId: 'workspace-a', position: null } satisfies ErasureBackfillCursor;
  await expect(call(f.deps, { apply: false, cursor: f.deps.cursorCodec.seal(state) })).resolves.toMatchObject({ ok: false, error: { code: 'validation' } });
  await expect(runErasureBackfillChunk({ ...operatorCtx, capabilities: [] }, { apply: true }, f.deps)).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(f.audits).toEqual([]);
});

it('bounds suppression chunks to 2000 keys and seeks by key when earlier evidence changes', async () => {
  const evidence = Array.from({ length: 2001 }, (_, index) => ({ emailHmac: String(index + 1).padStart(5, '0'),
    erasedAt: BACKFILL_NOW, memberId: null, contactId: null, placeholder: null }));
  const scrubSuppressionKeys = vi.fn<ErasedAddressBackfillRepository['scrubSuppressionKeys']>(async (_id, keys) => keys.length);
  const f = makeErasureBackfillFixture({ scrubSuppressionKeys, readSnapshot: async (_id, read) => read({
    readEvidence: async () => evidence,
    readDeliveryCandidates: async () => ({ marketing: [], transactional: [] }),
  }) });
  const initial = { v: 1, mode: 'dry-run', tenantFilter: 'workspace-a', runStartedAt: BACKFILL_NOW, runId: 'test-run',
    checked: true, checkedWorkspaces: [{ id: 'workspace-a', keyConfirmed: true }], phase: 'suppressions', tenantId: 'workspace-a', position: null } satisfies ErasureBackfillCursor;
  const input = { apply: false, tenantId: 'workspace-a' };
  const first = await chunk(f.deps, { ...input, cursor: f.deps.cursorCodec.seal(initial) });
  expect(first.suppressionsToScrub).toBe(2000);
  expect(scrubSuppressionKeys.mock.calls.map(([, keys]) => keys.length)).toEqual(Array(20).fill(100));
  const firstEvidence = evidence[0];
  if (firstEvidence === undefined || first.cursor === null) throw new Error('Expected continuation');
  evidence.unshift({ ...firstEvidence, emailHmac: '00000' });
  expect(await chunk(f.deps, { ...input, cursor: first.cursor })).toMatchObject({ suppressionsToScrub: 1, cursor: null });
  expect(scrubSuppressionKeys.mock.calls.at(-1)?.[1]).toEqual(['02001']);
});

it('does not replace an infrastructure failure when its failed audit cannot be recorded', async () => {
  const failure = new Error('Original failure');
  const f = makeErasureBackfillFixture({ checkAddressKey: async () => { throw failure; } });
  f.deps.platformAudit.record = async () => { throw new Error('Audit failure'); };
  await expect(call(f.deps, { apply: true })).rejects.toBe(failure);
});

it('does not replace a domain failure when its failed audit cannot be recorded', async () => {
  const f = makeErasureBackfillFixture({ checkAddressKey: async () => 'mismatch' });
  f.deps.platformAudit.record = async () => { throw new Error('Audit failure'); };
  await expect(call(f.deps, { apply: true })).resolves.toMatchObject({ ok: false, error: { code: 'erasure_key_mismatch' } });
});
