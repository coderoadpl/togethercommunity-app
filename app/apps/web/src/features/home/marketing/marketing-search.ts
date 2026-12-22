import { z } from 'zod';

import type { EmailSendPersonContext, EmailSendStatus } from '#core/domain/index.js';

export const isSendStatus = (value: string): value is EmailSendStatus =>
  ['queued', 'pending', 'sending', 'sent', 'failed', 'skipped'].includes(value);

export const validateSendsSearch = (search: Record<string, unknown>): { runId?: string; contactId?: string; status?: EmailSendStatus } => {
  const runId = search['runId'];
  const contactId = search['contactId'];
  const status = search['status'];
  return {
    ...(typeof runId === 'string' && runId.trim() ? { runId: runId.trim() } : {}),
    ...(typeof contactId === 'string' && contactId.trim() ? { contactId: contactId.trim() } : {}),
    ...(typeof status === 'string' && isSendStatus(status) ? { status } : {}),
  };
};

export const validateSendDetailSearch = ({ contactId, memberId }: Record<string, unknown>): EmailSendPersonContext => ({
  ...(contactId === undefined ? {} : { contactId: typeof contactId === 'string' ? contactId : '' }),
  ...(memberId === undefined ? {} : { memberId: typeof memberId === 'string' ? memberId : '' }),
});

const importSearchSchema = z.object({ importId: z.string().min(1).optional(), kind: z.enum(['contacts', 'suppressions']).optional() });
export const validateContactImportSearch = (search: Record<string, unknown>) => importSearchSchema.parse(search);
