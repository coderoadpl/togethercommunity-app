import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';

import { createBackfillCursorCodec } from '#adapters/crypto/backfill-cursor-codec.js';
import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER, envelopeSchema, erasureBackfillChunkSchema } from '#core/contract/index.js';
import { BACKFILL_NOW, makeErasureBackfillFixture } from '#core/server/testing/erasure-backfill-fakes.js';

import type { AppVars } from './app-vars.js';
import { registerOperatorErasureRoutes } from './operator-erasure-routes.js';
import { operatorTenantSecretGuard } from './operator-tenant-routes.js';

const secret = 'backfill-test-secret';
const harness = () => {
  const f = makeErasureBackfillFixture();
  f.deps.cursorCodec = createBackfillCursorCodec(Buffer.alloc(32, 5).toString('base64'));
  const logger = { error: vi.fn<(message: string) => void>() };
  const app = new Hono<AppVars>();
  app.use(API_PATHS.operatorErasureBackfill, operatorTenantSecretGuard(secret));
  registerOperatorErasureRoutes(app, { erasureBackfill: f.deps, logger, operatorSecret: secret });
  const request = (body: unknown, candidate: string | null = secret) => app.request(API_PATHS.operatorErasureBackfill, {
    method: 'POST', body: JSON.stringify(body), headers: {
      'content-type': 'application/json', ...(candidate === null ? {} : { [SCHEDULER_OPERATOR_SECRET_HEADER]: candidate }),
    },
  });
  const read = async (body: unknown) => {
    const response = await request(body);
    expect(response.status).toBe(200);
    const result = envelopeSchema(erasureBackfillChunkSchema).parse(await response.json());
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  return { ...f, request, read, logger };
};

it.each([null, 'wrong-secret'])('requires the operator secret', async (candidate) => {
  const h = harness();
  const listTenantIds = vi.spyOn(h.deps.repository, 'listTenantIds');
  expect((await h.request({ apply: true }, candidate)).status).toBe(401);
  expect(listTenantIds).not.toHaveBeenCalled();
  expect(h.audits).toEqual([]);
});

it('rejects invalid bodies, and verifies only the selected workspace or returns 404 for a missing one', async () => {
  const h = harness();
  const checkAddressKey = vi.spyOn(h.deps.repository, 'checkAddressKey');
  const invalid = await h.request({ tenantId: '', secret });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).not.toContain(secret);
  expect((await h.request({ tenantId: 'missing' })).status).toBe(404);
  expect(await h.read({ tenantId: 'workspace-b' })).toMatchObject({ mode: 'dry-run', tenants: 1, unverifiedTenantIds: ['workspace-b'] });
  expect(checkAddressKey.mock.calls.map(([id]) => id)).toEqual(['workspace-b']);
});

it('rejects invalid, tampered, expired, mode-bound and filter-bound cursors', async () => {
  const h = harness();
  const { cursor } = await h.read({ tenantId: 'workspace-a' });
  if (cursor === null) throw new Error('Expected continuation');
  const tampered = `${cursor[0] === 'A' ? 'B' : 'A'}${cursor.slice(1)}`;
  const requests = [{ cursor: 'invalid' }, { cursor: tampered, tenantId: 'workspace-a' },
    { cursor, tenantId: 'workspace-b' }, { cursor }, { cursor, tenantId: 'workspace-a', apply: true }];
  for (const input of requests) {
    const response = await h.request(input);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: 'Invalid backfill cursor' } });
  }
  h.deps.clock.nowIso = () => new Date(Date.parse(BACKFILL_NOW) + 6 * 60 * 60 * 1000 + 1).toISOString();
  expect((await h.request({ cursor, tenantId: 'workspace-a' })).status).toBe(400);
});

it('caps receipt work at 20 pages, repeats the same chunk idempotently and records only apply counts', async () => {
  const h = harness();
  const scrubbed = new Set<number>();
  h.deps.repository.scrubInboxPage = vi.fn(async (_id, _matcher, mode, position) => {
    const page = Number(position ?? '0') + 1;
    const changed = scrubbed.has(page) ? 0 : 500;
    if (mode.apply) {
      if (changed > 0) await h.deps.platformAudit.record(mode.audit(changed));
      scrubbed.add(page);
    }
    return { changed, deferred: 1, next: page < 21 ? String(page) : null };
  });
  for (const apply of [false, true]) {
    const input = { apply, tenantId: 'workspace-a' };
    const { cursor } = await h.read(input);
    if (cursor === null) throw new Error('Expected continuation');
    const first = await h.read({ ...input, cursor });
    const replay = await h.read({ ...input, cursor });
    expect(first).toMatchObject({ receiptsToScrub: 10_000, receiptsDeferred: 20, written: apply ? 10_000 : 0, addressKeys: 1 });
    expect(replay).toMatchObject({ receiptsToScrub: apply ? 0 : 10_000, receiptsDeferred: 20, written: 0 });
    if (first.cursor === null) throw new Error('Expected page continuation');
    expect(await h.read({ ...input, cursor: first.cursor })).toMatchObject({ receiptsToScrub: 500, receiptsDeferred: 1, addressKeys: 0 });
    const diagnostic = JSON.stringify([first, replay, h.audits, h.logger.error.mock.calls]);
    expect(diagnostic).not.toMatch(/hidden-address|hidden-member|backfill-test-secret/);
    if (!apply) expect(h.audits).toEqual([]);
  }
  const pages = h.audits.filter(({ detail }) => detail?.includes('page=true'));
  const chunks = h.audits.filter(({ detail }) => detail?.includes('chunk=true'));
  expect(pages).toHaveLength(21);
  expect(chunks).toHaveLength(4);
  expect(chunks[0]?.detail).toMatch(/^run=\S+ tenant=- phase=verify chunk=true$/);
  for (const entry of chunks.slice(1)) expect(entry.detail).toMatch(/^run=\S+ tenant=workspace-a phase=inbox chunk=true$/);
  for (const entry of pages) {
    expect(entry).toMatchObject({ action: 'erasure-backfill', actorUserId: 'operator-secret', environment: 'test', status: 'succeeded' });
    expect(entry.detail).toMatch(/^run=\S+ tenant=workspace-a phase=inbox page=true receipts=500$/);
  }
  expect(h.logger.error).not.toHaveBeenCalled();
});

it('returns HTTP 412 for a key mismatch and masks infrastructure errors', async () => {
  const h = harness();
  h.deps.repository.checkAddressKey = async () => 'mismatch';
  const mismatch = await h.request({ apply: true });
  expect(mismatch.status).toBe(412);
  expect(await mismatch.json()).toEqual({ ok: false, error: { code: 'erasure_key_mismatch', message: 'The server key does not match stored address keys' } });
  h.deps.repository.listTenantIds = async () => {
    throw Object.assign(new Error('connection attempt failed'), { detail: 'hidden-address@example.test hidden-key hidden-member', code: 'hidden-key' });
  };
  const failure = await h.request({ apply: true });
  expect(failure.status).toBe(500);
  expect(await failure.json()).toEqual({ ok: false, error: { code: 'internal', message: 'Erasure backfill failed' } });
  expect(h.logger.error.mock.calls).toEqual([['[erasure-backfill] class=Error code=internal']]);
  expect(h.audits.map(({ detail }) => detail)).toEqual(['error=erasure_key_mismatch', 'tenant=- phase=verify error=internal']);
});
