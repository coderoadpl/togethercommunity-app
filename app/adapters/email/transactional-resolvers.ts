import { emailTransportSecret, type EmailTransportBundle, transactionalSesConfigurationSetName, TRANSACTIONAL_SES_CONFIGURATION_FAILURE } from '#core/domain/index.js';
import type {
  EmailIntegrationTransportResolver,
  EmailPort,
  EffectiveEmailTransport,
  TransactionalSesReadiness,
  TenantSesSettingsRepository,
  TransactionalEmailTransportResolver,
} from '#core/server/index.js';

import { createSesEmailPort } from './ses.js';
import { marketingSesCredentials } from './marketing-credentials.js';
import { createSmtpEmailPort, type SmtpEmailSettings } from './smtp.js';
import { createResendEmailPort, type ResendEmailSettings } from './resend.js';

const fromLine = (name: string, address: string): string => `${name} <${address}>`;

export const createTenantSesTransactionalResolver = (
  settings: TenantSesSettingsRepository,
  transport: EffectiveEmailTransport,
  infrastructure: {
    readiness: TransactionalSesReadiness;
    logger: { warn(message: string): void };
  },
  emailFor: (input: {
    from: string;
    replyTo: string;
    region: string;
    credentials: { accessKeyId: string; secretAccessKey: string };
    configurationSet: string | null;
    configurationRecovery: { tenantId: string; repair: (tenantId: string) => Promise<void> };
  }) => EmailPort = createSesEmailPort,
): TransactionalEmailTransportResolver => ({
  resolve: async (tenantId, snapshot) => {
    const bundle = snapshot ?? await transport.read(tenantId);
    const tenantSettings = bundle.settings;
    if (tenantSettings === null || tenantSettings.identityVerifiedAt === null) return null;
    const resolved = marketingSesCredentials(bundle);
    if (!resolved.ok) return null;
    if (tenantSettings.identityCheckError?.startsWith(TRANSACTIONAL_SES_CONFIGURATION_FAILURE)) {
      infrastructure.logger.warn(`[transactional-ses] configuration requires repair tenant=${tenantId} sending=continues`);
    } else if (tenantSettings.configurationSet === null) {
      infrastructure.logger.warn(`[transactional-ses] no configuration set tenant=${tenantId} sending=without-set`);
    }
    return emailFor({
      from: fromLine(tenantSettings.fromName, tenantSettings.fromAddress),
      replyTo: tenantSettings.replyTo ?? tenantSettings.fromAddress,
      region: resolved.value.region,
      credentials: {
        accessKeyId: resolved.value.accessKeyId,
        secretAccessKey: resolved.value.secretAccessKey,
      },
      configurationSet: tenantSettings.configurationSet === null
        ? null
        : transactionalSesConfigurationSetName(tenantSettings.configurationSet),
      configurationRecovery: {
        tenantId,
        repair: async (tenantId) => {
          const repaired = await infrastructure.readiness.ensure(tenantId, resolved.value, tenantSettings);
          infrastructure.logger.warn(`[transactional-ses] missing configuration tenant=${tenantId} repair=${repaired.ok ? 'ready' : repaired.error.code} retry=outbox`);
          if (!repaired.ok) {
            const current = await transport.read(tenantId);
            if (current.source === 'workspace' && current.settings !== null) await settings.upsert(tenantId, { ...current.settings, identityCheckError: repaired.error.message });
          }
        },
      },
    });
  },
});

const smtpSettings = (bundle: EmailTransportBundle): Omit<SmtpEmailSettings, 'from'> | null => {
  const host = emailTransportSecret(bundle, 'smtp.host');
  const port = emailTransportSecret(bundle, 'smtp.port');
  const user = emailTransportSecret(bundle, 'smtp.user');
  const password = emailTransportSecret(bundle, 'smtp.password');
  const secure = emailTransportSecret(bundle, 'smtp.secure');
  if (!host.ok || !port.ok || !user.ok || !password.ok || !secure.ok) return null;
  const portNumber = Number(port.value);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65_535) return null;
  if (secure.value !== 'true' && secure.value !== 'false') return null;
  return {
    host: host.value,
    port: portNumber,
    user: user.value,
    password: password.value,
    secure: secure.value === 'true',
  };
};

export const createSmtpTransactionalResolver = (
  transport: EffectiveEmailTransport,
  emailFor: (input: SmtpEmailSettings) => EmailPort = createSmtpEmailPort,
): TransactionalEmailTransportResolver => ({
  resolve: async (tenantId, snapshot) => {
    const bundle = snapshot ?? await transport.read(tenantId);
    const tenantSettings = bundle.settings;
    const smtp = smtpSettings(bundle);
    if (tenantSettings === null || smtp === null) return null;
    return emailFor({
      ...smtp,
      from: fromLine(tenantSettings.fromName, tenantSettings.fromAddress),
    });
  },
});

export const createResendTransactionalResolver = (
  transport: EffectiveEmailTransport,
  emailFor: (input: ResendEmailSettings) => EmailPort = createResendEmailPort,
): TransactionalEmailTransportResolver => ({
  resolve: async (tenantId, snapshot) => {
    const bundle = snapshot ?? await transport.read(tenantId);
    const tenantSettings = bundle.settings;
    const apiKey = emailTransportSecret(bundle, 'resend.apiKey');
    if (tenantSettings === null || !apiKey.ok) return null;
    return emailFor({
      apiKey: apiKey.value,
      from: fromLine(tenantSettings.fromName, tenantSettings.fromAddress),
    });
  },
});

export const createEmailIntegrationTransportResolver = (input: {
  smtp: TransactionalEmailTransportResolver;
  ses: TransactionalEmailTransportResolver;
  resend: TransactionalEmailTransportResolver;
}, transport: EffectiveEmailTransport): EmailIntegrationTransportResolver => ({
  resolve: (tenantId, selected) => input[selected].resolve(tenantId),
  resolveFirst: async (tenantId) => {
    const bundle = await transport.read(tenantId);
    for (const selected of ['ses', 'smtp', 'resend'] as const) {
      const email = await input[selected].resolve(tenantId, bundle);
      if (email !== null) return { outcome: 'selected', transport: selected === 'ses' ? 'tenant-ses' : selected, email };
    }
    return { outcome: bundle.source === 'organization' ? 'blocked' : 'workspace_empty' };
  },
});
