import type { AutoInvoiceJob, AutoInvoiceJobClaim, AutoInvoiceJobRepository } from '../ports.js';

const leaseMs = 15 * 60_000;

export const createAutoInvoiceJobFake = () => {
  const jobs: AutoInvoiceJob[] = [];
  const heldByClaim = (tenantId: string, jobId: string, claim: AutoInvoiceJobClaim) =>
    jobs.find((job) => job.tenantId === tenantId && job.id === jobId && job.status === 'running' && job.attempts === claim.attempts);
  const repository: AutoInvoiceJobRepository = {
    enqueue: async (tenantId, job) => {
      if (jobs.some((existing) => existing.id === job.id || existing.webhookEventId === job.webhookEventId)) return false;
      jobs.push({ ...structuredClone(job), tenantId });
      return true;
    },
    claimDue: async (now) => {
      for (const job of jobs) {
        if (job.status === 'running' && job.lockedAt !== null && Date.parse(job.lockedAt) < Date.parse(now) - leaseMs) {
          Object.assign(job, { status: 'queued', lockedAt: null });
        }
      }
      const due = jobs
        .filter((job) => job.status === 'queued' && Date.parse(job.nextAttemptAt) <= Date.parse(now))
        .toSorted((left, right) =>
          Date.parse(left.nextAttemptAt) - Date.parse(right.nextAttemptAt)
          || Date.parse(left.createdAt) - Date.parse(right.createdAt)
          || left.id.localeCompare(right.id))[0];
      if (due === undefined) return null;
      Object.assign(due, { status: 'running', attempts: due.attempts + 1, lockedAt: now });
      return structuredClone(due);
    },
    reschedule: async (tenantId, jobId, claim, { nextAttemptAt, error }) => {
      const job = heldByClaim(tenantId, jobId, claim);
      if (job === undefined) return false;
      Object.assign(job, { status: 'queued', nextAttemptAt, lockedAt: null, lastError: error });
      return true;
    },
    complete: async (tenantId, jobId, claim) => {
      const job = heldByClaim(tenantId, jobId, claim);
      if (job === undefined) return false;
      Object.assign(job, { status: 'completed', lockedAt: null, lastError: null });
      return true;
    },
  };
  return { repository, jobs };
};
