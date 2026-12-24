import { ok, type AppError, type Invoice, type Result } from '#core/domain/index.js';

import { isOrganizationSuspendedError } from '../authorize.js';
import { safeLogMessage } from '../log-safety.js';
import type { KsefSubmissionJob, KsefSubmissionJobRepository } from '../ports.js';
import { runKsefSubmission, type KsefSubmissionDeps } from './ksef-submissions.js';

export interface DispatchKsefJobDeps extends KsefSubmissionDeps {
  jobs: KsefSubmissionJobRepository;
}

const maxJobsPerDispatch = 25;

const recordJobOutcome = (
  job: KsefSubmissionJob,
  submitted: Result<Invoice, AppError>,
  claimedAt: string,
  deps: DispatchKsefJobDeps,
): Promise<boolean> => {
  const retryAfter = (delayMs: number): string => new Date(Date.parse(claimedAt) + delayMs).toISOString();
  if (!submitted.ok) {
    return deps.jobs.reschedule(job.tenantId, job.id, job, {
      nextAttemptAt: retryAfter(isOrganizationSuspendedError(submitted.error)
        ? Math.max(deps.retry.capMs, deps.retry.baseMs)
        : deps.retry.baseMs),
      error: safeLogMessage(submitted.error.message),
    });
  }
  const ksef = submitted.value.ksef;
  const state = ksef?.state;
  if (state === 'held' || state === 'succeeded' || state === 'rejected' || state === 'numbering_conflict') {
    return deps.jobs.complete(job.tenantId, job.id, job);
  }
  return deps.jobs.reschedule(job.tenantId, job.id, job, {
    nextAttemptAt: ksef?.retryAt ?? retryAfter(deps.retry.baseMs),
    error: ksef?.lastTransportError ?? null,
  });
};

export const dispatchKsefJob = async (
  deps: DispatchKsefJobDeps,
): Promise<Result<{
  processed: boolean;
  invoiceId: string | null;
  processedCount: number;
}, AppError>> => {
  let processedCount = 0;
  let invoiceId: string | null = null;
  for (let claims = 0; claims < maxJobsPerDispatch; claims += 1) {
    const now = deps.clock.nowIso();
    const job = await deps.jobs.claimDue(now);
    if (job === null) break;
    const submitted = await runKsefSubmission(job.tenantId, job.invoiceId, deps);
    const claimHeld = await recordJobOutcome(job, submitted, now, deps);
    if (!claimHeld) continue;
    if (!submitted.ok && !isOrganizationSuspendedError(submitted.error)) return submitted;
    processedCount += 1;
    invoiceId = job.invoiceId;
  }
  return ok({ processed: processedCount > 0, invoiceId, processedCount });
};
