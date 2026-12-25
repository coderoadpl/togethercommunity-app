import {
  err,
  normalizeEmail,
  notFound,
  ok,
  type AppError,
  type EmailSendProjection,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { EmailSendRepository } from '../ports.js';

export interface SignInMailEvidence {
  status: 'queued' | 'sent' | 'failed';
  queuedAt: string;
  settledAt: string | null;
}

export interface OwnSignInMailEvidenceDeps {
  deploymentEnvironment: string;
  emailSends: Pick<EmailSendRepository, 'listForMember'>;
}

const SIGN_IN_MAIL_SOURCE_KIND = 'auth-magic-link';

const isSettlingStatus = (status: EmailSendProjection['status']): status is SignInMailEvidence['status'] =>
  status === 'queued' || status === 'sent' || status === 'failed';

const latestSignInMail = (sends: EmailSendProjection[], since: string): SignInMailEvidence | null => {
  const sinceMs = Date.parse(since);
  for (const send of sends) {
    if (
      send.kind === 'transactional'
      && send.sourceKind === SIGN_IN_MAIL_SOURCE_KIND
      && send.transport === 'platform'
      && Date.parse(send.createdAt) >= sinceMs
      && isSettlingStatus(send.status)
    ) {
      return {
        status: send.status,
        queuedAt: send.createdAt,
        settledAt: send.status === 'sent' ? send.sentAt : null,
      };
    }
  }
  return null;
};

export const findLatestSignInMail = async (
  input: { tenantId: string; email: string; since: string },
  deps: { emailSends: Pick<EmailSendRepository, 'listByEmailAcrossKinds'> },
): Promise<SignInMailEvidence | null> =>
  latestSignInMail(await deps.emailSends.listByEmailAcrossKinds(input.tenantId, input.email), input.since);

/** `listForMember` also returns sends without a recorded owner, matched by address, and marks them redacted. */
const hasRecordedOwner = (send: EmailSendProjection): boolean => send.subjectRedacted !== true;

export const readMyLatestSignInMail = async (
  ctx: Ctx,
  input: { since: string },
  deps: OwnSignInMailEvidenceDeps,
): Promise<Result<SignInMailEvidence | null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'account:session:self-read');
  if (!tenant.ok) return tenant;
  if (deps.deploymentEnvironment !== 'staging') return err(notFound());
  const { memberId } = ctx.identity;
  if (memberId === null) return ok(null);
  const email = normalizeEmail(ctx.identity.email);
  const sends = await deps.emailSends.listForMember(tenant.value, { memberId, email });
  return ok(latestSignInMail(
    sends.filter((send) => hasRecordedOwner(send) && normalizeEmail(send.recipient) === email),
    input.since,
  ));
};
