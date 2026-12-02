import {
  ERASURE_BACKFILL_MAX_WORKSPACES, erasureBackfillCursorSchema, erasureBackfillInputSchema, erasureKeyMismatch, err, ok, tenantNotFound, unavailable, validation,
  type AppError, type ErasureBackfillChunk, type ErasureBackfillCursor, type ErasureBackfillEventPosition,
  type ErasureBackfillInput, type ErasureBackfillSummary, type PlatformAuditEvent, type Result,
} from '#core/domain/index.js';

import { authorize } from '../authorize.js';
import type { Ctx } from '../context.js';
import { historicalRecipients, historicDeliveryRefs } from '../erasure-backfill-rules.js';
import type { BackfillCursorCodec, BackfillPageMode, Clock, EmailHmac, ErasedAddressBackfillRepository, IdGenerator, PlatformAuditRepository } from '../ports.js';

export interface ErasureBackfillDeps {
  repository: ErasedAddressBackfillRepository;
  cursorCodec: BackfillCursorCodec;
  hmac: EmailHmac;
  clock: Clock;
  ids: IdGenerator;
  platformAudit: PlatformAuditRepository;
  environment: string;
}

type VerifyCursor = Extract<ErasureBackfillCursor, { phase: 'verify' }>;
type ScrubCursor = Exclude<ErasureBackfillCursor, VerifyCursor>;
type EventCursor = Extract<ScrubCursor, { phase: 'events-marketing' | 'events-transactional' }>;

type PhaseHandler = (state: ScrubCursor) => Promise<ScrubCursor | null | 'busy'>;
type AuditEvent = (status: PlatformAuditEvent['status'], detail: string) => PlatformAuditEvent;

const VERIFY_LIMIT = 100;
const REF_LIMIT = 500;
const KEY_LIMIT = 100;
const MAX_PAGES = 20;
const BUDGET_MS = 20_000;
const CURSOR_LIFETIME_MS = 6 * 60 * 60 * 1_000;

const startCursor = (input: ErasureBackfillInput, startedAt: string, runId: string): VerifyCursor => ({
  v: 1, mode: input.apply ? 'apply' : 'dry-run', tenantFilter: input.tenantId ?? null,
  runStartedAt: startedAt, runId, checked: false, checkedWorkspaces: [], phase: 'verify', tenantId: null, position: null,
});

const readCursor = (input: ErasureBackfillInput, startedAt: string, deps: ErasureBackfillDeps): ErasureBackfillCursor | null => {
  if (input.cursor === undefined) return startCursor(input, startedAt, deps.ids.nextId());
  const decoded = erasureBackfillCursorSchema.safeParse(deps.cursorCodec.open(input.cursor));
  if (!decoded.success) return null;
  const state = decoded.data;
  if (state.mode !== (input.apply ? 'apply' : 'dry-run') || state.tenantFilter !== (input.tenantId ?? null) || (state.phase !== 'verify') !== state.checked
    || Date.parse(startedAt) - Date.parse(state.runStartedAt) > CURSOR_LIFETIME_MS) return null;
  if (state.phase !== 'verify' && !state.checkedWorkspaces.some(({ id }) => id === state.tenantId)) return null;
  return state;
};

const startTenant = (state: ErasureBackfillCursor, tenantId: string): ScrubCursor =>
  ({ ...state, checked: true, phase: 'inbox', tenantId, position: null });

const workspaceLimit = () => validation('Too many workspaces for one backfill; run it for one workspace at a time');

const verifyTenants = async (state: VerifyCursor, summary: ErasureBackfillSummary, deps: ErasureBackfillDeps) => {
  const tenants = await deps.repository.listTenantIds({ tenantId: state.tenantFilter, afterId: state.tenantId,
    createdAtOrBefore: state.runStartedAt, limit: VERIFY_LIMIT });
  if (state.tenantFilter !== null && state.tenantId === null && tenants.length === 0) return err(tenantNotFound());
  if (state.checkedWorkspaces.length + tenants.length > ERASURE_BACKFILL_MAX_WORKSPACES) return err(workspaceLimit());
  const checkedWorkspaces = [...state.checkedWorkspaces];
  for (const tenantId of tenants) {
    const result = await deps.repository.checkAddressKey(tenantId, deps.hmac);
    if (result === 'mismatch') return err(erasureKeyMismatch());
    if (result === 'unverified') summary.unverifiedTenantIds.push(tenantId);
    checkedWorkspaces.push({ id: tenantId, keyConfirmed: result === 'matches' });
    summary.tenants += 1;
  }
  const checked = { ...state, checkedWorkspaces };
  const last = tenants.at(-1);
  if (tenants.length === VERIFY_LIMIT && last !== undefined) return ok({ ...checked, tenantId: last });
  const first = checkedWorkspaces[0];
  return ok(first === undefined ? null : startTenant(checked, first.id));
};

const startIndex = (ids: string[], afterId: string | null, includeAfter = false): number => {
  if (afterId === null) return 0;
  let low = 0;
  let high = ids.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const id = ids[mid];
    if (id !== undefined && (id < afterId || (!includeAfter && id === afterId))) low = mid + 1;
    else high = mid;
  }
  return low;
};

const scrubEventPage = async (state: EventCursor, ids: string[], erasedKeys: ReadonlySet<string>, mode: BackfillPageMode, summary: ErasureBackfillSummary, deps: ErasureBackfillDeps) => {
  const after = state.position;
  const offset = startIndex(ids, after?.refId ?? null, after?.eventId != null);
  const batch = ids.slice(offset, offset + REF_LIMIT);
  const last = batch.at(-1);
  if (last === undefined) return null;
  const kind = state.phase === 'events-marketing' ? 'marketing' : 'transactional';
  const result = await deps.repository.scrubEventPage(state.tenantId, kind, batch, after, mode, { hmac: deps.hmac, erasedKeys });
  if (result.busy) return 'busy' as const;
  summary.eventsToScrub += result.changed;
  summary.suppressionsToScrub += result.suppressions;
  const completedBatch: ErasureBackfillEventPosition | null = offset + batch.length < ids.length ? { refId: last, eventId: null } : null;
  return result.next ?? completedBatch;
};

const pageMode = (state: ScrubCursor, audit: AuditEvent): BackfillPageMode => {
  if (state.mode === 'dry-run') return { apply: false };
  const count = state.phase === 'inbox' ? 'receipts' : state.phase === 'suppressions' ? 'suppressions' : 'events';
  const location = `run=${state.runId} tenant=${state.tenantId} phase=${state.phase}`;
  const suppressions = (changed: number) => count === 'events' ? ` suppressions=${String(changed)}` : '';
  return { apply: true, audit: (changed, suppressionCount = 0) =>
    audit('succeeded', `${location} page=true ${count}=${String(changed)}${suppressions(suppressionCount)}`) };
};

const scrubHandler = async (state: ScrubCursor, summary: ErasureBackfillSummary, deps: ErasureBackfillDeps, audit: AuditEvent): Promise<Result<PhaseHandler, AppError>> => {
  const { tenantId } = state;
  const keyConfirmed = state.checkedWorkspaces.find(({ id }) => id === tenantId)?.keyConfirmed === true;
  if (state.phase === 'inbox' && !keyConfirmed) return ok(async () => ({ ...state, phase: 'events-marketing', position: null }));
  const snapshot = await deps.repository.readSnapshot(tenantId, async (reader) => {
    const recipients = historicalRecipients(tenantId, await reader.readEvidence(), (email) => deps.hmac.compute(tenantId, email), keyConfirmed);
    if (!recipients.ok) return recipients;
    return ok({ recipients: recipients.value, refs: historicDeliveryRefs(await reader.readDeliveryCandidates(), recipients.value) });
  });
  if (!snapshot.ok) return snapshot;
  const { recipients, refs } = snapshot.value;
  const mode = pageMode(state, audit);
  const refIds = state.phase === 'events-marketing' ? [...refs.marketing].sort()
    : state.phase === 'events-transactional' ? [...refs.transactional].sort() : [];
  const keys = state.phase === 'suppressions' ? recipients.keys.sort() : [];
  const erasedKeys = new Set(recipients.keys);
  if (state.position === null && (state.phase === 'inbox' || (!keyConfirmed && state.phase === 'events-marketing'))) {
    summary.addressKeys = recipients.keys.length;
  }
  return ok(async (page) => {
    switch (page.phase) {
      case 'inbox': {
        const result = await deps.repository.scrubInboxPage(tenantId, {
          hmac: deps.hmac,
          matchesAddress: recipients.address,
          matches: (event, delivery) => (delivery === undefined
            ? refs.marketingByMessage.has(event.messageId) || refs.transactionalByMessage.has(event.messageId)
              || (event.campaignSendId !== undefined && refs.marketing.has(event.campaignSendId))
            : refs[delivery.kind].has(delivery.id)) || event.recipients.some(recipients.address),
        }, mode, page.position);
        if (result.busy) return 'busy';
        summary.receiptsToScrub += result.changed;
        summary.receiptsDeferred += result.deferred;
        return result.next === null ? { ...page, phase: 'events-marketing', position: null } : { ...page, position: result.next };
      }
      case 'events-marketing':
      case 'events-transactional': {
        const next = await scrubEventPage(page, refIds, erasedKeys, mode, summary, deps);
        if (next === 'busy') return next;
        if (next !== null) return { ...page, position: next };
        const phase = page.phase === 'events-marketing' ? 'events-transactional' : 'suppressions';
        return { ...page, phase, position: null };
      }
      case 'suppressions': {
        const offset = startIndex(keys, page.position);
        const batch = keys.slice(offset, offset + KEY_LIMIT);
        const last = batch.at(-1);
        if (last !== undefined) {
          summary.suppressionsToScrub += await deps.repository.scrubSuppressionKeys(tenantId, batch, mode);
          if (offset + batch.length < keys.length) return { ...page, position: last };
        }
        const next = page.checkedWorkspaces[page.checkedWorkspaces.findIndex(({ id }) => id === tenantId) + 1];
        return next === undefined ? null : startTenant(page, next.id);
      }
    }
  });
};

const scrub = async (state: ScrubCursor, summary: ErasureBackfillSummary, elapsed: () => number, deps: ErasureBackfillDeps, audit: AuditEvent) => {
  const handle = await scrubHandler(state, summary, deps, audit);
  if (!handle.ok) return handle;
  let page: ScrubCursor | null = state;
  for (let index = 0; index < MAX_PAGES && page !== null; index += 1) {
    const next = await handle.value(page);
    if (next === 'busy') return index === 0 ? err(unavailable('A backfill page is busy; retry the request')) : ok(page);
    page = next;
    if (page?.phase !== state.phase || elapsed() >= BUDGET_MS) break;
  }
  return ok(page);
};

export const runErasureBackfillChunk = async (
  ctx: Ctx, input: ErasureBackfillInput, deps: ErasureBackfillDeps,
): Promise<Result<ErasureBackfillChunk, AppError>> => {
  const denial = authorize(ctx, 'erasure:backfill');
  if (denial !== null) return err(denial);
  const startedAt = deps.clock.nowIso();
  const elapsed = () => Math.max(0, Date.parse(deps.clock.nowIso()) - Date.parse(startedAt));
  const state = readCursor(input, startedAt, deps);
  const location = `tenant=${state?.tenantId ?? '-'} phase=${state?.phase ?? 'verify'}`;
  const event: AuditEvent = (status, detail) => ({
    id: deps.ids.nextId(), action: 'erasure-backfill', actorUserId: 'operator-secret', actorEmail: 'operator@together.invalid',
    environment: deps.environment, status, detail, durationMs: elapsed(), createdAt: deps.clock.nowIso(),
  });
  const audit = async (status: PlatformAuditEvent['status'], detail: string) => {
    if (input.apply) await deps.platformAudit.record(event(status, detail));
  };
  const auditFailure = (code: AppError['code']) => audit('failed', code === 'erasure_key_mismatch'
    ? 'error=erasure_key_mismatch' : `${location} error=${code}`).catch(() => undefined);
  const summary: ErasureBackfillSummary = {
    mode: input.apply ? 'apply' : 'dry-run', tenants: 0, unverifiedTenantIds: [], addressKeys: 0,
    suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, receiptsDeferred: 0, written: 0,
  };
  const execute = async (): Promise<Result<ErasureBackfillChunk, AppError>> => {
    if (state === null) return err(validation('Invalid backfill cursor'));
    const next = state.phase === 'verify' ? await verifyTenants(state, summary, deps) : await scrub(state, summary, elapsed, deps, event);
    if (!next.ok) return next;
    if (input.apply) summary.written = summary.suppressionsToScrub + summary.receiptsToScrub + summary.eventsToScrub;
    const cursor = next.value === null ? null : deps.cursorCodec.seal(next.value);
    if (cursor !== null && !erasureBackfillInputSchema.shape.cursor.safeParse(cursor).success) return err(workspaceLimit());
    return ok({ ...summary, cursor });
  };
  let result: Awaited<ReturnType<typeof execute>>;
  try {
    result = await execute();
  } catch (error) {
    await auditFailure('internal');
    throw error;
  }
  if (!result.ok) {
    await auditFailure(result.error.code);
  } else {
    await audit('succeeded', `run=${state?.runId ?? '-'} ${location} chunk=true`);
  }
  return result;
};
