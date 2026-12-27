import { appError, emailSendError, isSmokeTenant, ok, type TransactionalEmailTransport } from '#core/domain/index.js';

import type { EmailIntegrationTransportResolver, EmailPort, PlatformTransactionalPool, TransactionalEmailSender } from '../ports.js';

export interface LayeredTransactionalEmailDeps {
  transports: EmailIntegrationTransportResolver;
  platform: EmailPort;
  pool: PlatformTransactionalPool;
  platformLimit: number;
  smokeTenantSink?: EmailPort;
}

export const resolveTenantTransactionalTransport = async (
  tenantId: string,
  transports: EmailIntegrationTransportResolver,
): ReturnType<EmailIntegrationTransportResolver['resolveFirst']> => transports.resolveFirst(tenantId);

const sendWith = async (transport: TransactionalEmailTransport, email: EmailPort, message: Parameters<TransactionalEmailSender['send']>[0]) => {
  const sent = await email.send(message);
  return sent.ok ? ok({ ...sent.value, transport }) : {
    ok: false as const,
    error: { ...sent.error, details: { transport, cause: sent.error.details } },
  };
};

export const createLayeredTransactionalEmailSender = (deps: LayeredTransactionalEmailDeps): TransactionalEmailSender => ({
  send: async (message) => {
    if (message.tenantId === null) return sendWith('platform', deps.platform, message);
    if (deps.smokeTenantSink !== undefined && isSmokeTenant(message.tenantId)) return sendWith('platform', deps.smokeTenantSink, message);
    if (message.forcePlatformTransport === true) {
      const sent = await sendWith('platform', deps.platform, message);
      if (sent.ok && message.unmeteredPlatformSend !== true) await deps.pool.recordCapExemptSend(message.tenantId);
      return sent;
    }
    const tenant = await resolveTenantTransactionalTransport(message.tenantId, deps.transports);
    if (tenant.outcome === 'selected') return sendWith(tenant.transport, tenant.email, message);
    if (tenant.outcome === 'blocked' || message.tenantTransportRequired === true) return {
      ok: false,
      error: emailSendError(appError('integration_not_configured', 'A tenant SES, SMTP or Resend transport is required for API-submitted e-mail'), { kind: 'blocked' }),
    };
    const reserved = await deps.pool.reserve(message.tenantId, deps.platformLimit);
    if (!reserved) return {
      ok: false,
      error: emailSendError(appError('transactional_platform_cap_reached', 'Transactional platform sending pool exhausted; configure tenant SES, SMTP or Resend'), { kind: 'blocked' }),
    };
    const sent = await sendWith('platform', deps.platform, message);
    await deps.pool.settle(message.tenantId, sent.ok);
    return sent;
  },
});
