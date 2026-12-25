import {
  err,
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

type EmailSendLookup = Pick<EmailSendRepository, 'listByEmailAcrossKinds'>;

export interface OwnSignInMailEvidenceDeps {
  deploymentEnvironment: string;
  emailSends: EmailSendLookup;
}

const SIGN_IN_MAIL_SOURCE_KIND = 'auth-magic-link';

const isSettlingStatus = (status: EmailSendProjection['status']): status is SignInMailEvidence['status'] =>
  status === 'queued' || status === 'sent' || status === 'failed';

export const findLatestSignInMail = async (
  input: { tenantId: string; email: string; since: string },
  deps: { emailSends: EmailSendLookup },
): Promise<SignInMailEvidence | null> => {
  const since = Date.parse(input.since);
  for (const send of await deps.emailSends.listByEmailAcrossKinds(input.tenantId, input.email)) {
    if (
      send.kind === 'transactional'
      && send.sourceKind === SIGN_IN_MAIL_SOURCE_KIND
      && send.transport === 'platform'
      && Date.parse(send.createdAt) >= since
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

export const readMyLatestSignInMail = async (
  ctx: Ctx,
  input: { since: string },
  deps: OwnSignInMailEvidenceDeps,
): Promise<Result<SignInMailEvidence | null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'account:session:self-read');
  if (!tenant.ok) return tenant;
  if (deps.deploymentEnvironment !== 'staging') return err(notFound());
  return ok(await findLatestSignInMail(
    { tenantId: tenant.value, email: ctx.identity.email, since: input.since },
    deps,
  ));
};
