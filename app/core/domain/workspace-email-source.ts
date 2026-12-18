import { notFound, type AppError } from './errors.js';
import { err, type Result } from './result.js';
import type { TenantSesSettings } from './marketing-email.js';

export const EMAIL_TRANSPORT_KEYS = [
  'ses.accessKeyId', 'ses.secretAccessKey', 'ses.region',
  'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password', 'smtp.secure',
  'resend.apiKey',
] as const;

const TENANT_EMAIL_TRANSPORT_ORDER = [
  { integration: 'ses', transactional: 'tenant-ses' },
  { integration: 'smtp', transactional: 'smtp' },
  { integration: 'resend', transactional: 'resend' },
] as const;

export type EmailTransportKey = typeof EMAIL_TRANSPORT_KEYS[number];
export type EmailTransportSource = 'workspace' | 'organization';
type TenantEmailTransportChoice = typeof TENANT_EMAIL_TRANSPORT_ORDER[number];

export const selectTenantEmailTransport = async <T>(
  source: EmailTransportSource,
  resolveOne: (integration: TenantEmailTransportChoice['integration']) => Promise<T | null>,
): Promise<{ outcome: 'selected'; transport: TenantEmailTransportChoice['transactional']; email: T } | { outcome: 'workspace_empty' | 'blocked' }> => {
  for (const { integration, transactional } of TENANT_EMAIL_TRANSPORT_ORDER) {
    const email = await resolveOne(integration);
    if (email !== null) return { outcome: 'selected', transport: transactional, email };
  }
  return { outcome: source === 'organization' ? 'blocked' : 'workspace_empty' };
};

export interface EmailTransportBundle {
  readonly source: EmailTransportSource;
  readonly settings: TenantSesSettings | null;
  readonly secrets: Readonly<Partial<Record<EmailTransportKey, Result<string, AppError>>>>;
}

export interface EmailTransportStatus {
  source: EmailTransportSource;
  inheritedSesAvailable: false;
  credentialsConfigured: boolean;
  smtpConfigured: boolean;
  resendConfigured: boolean;
  emailSendingConfigured: boolean;
}

export const emailTransportSecret = (bundle: EmailTransportBundle, key: EmailTransportKey): Result<string, AppError> =>
  bundle.source === 'organization' && key.startsWith('ses.')
    ? err(notFound('Inherited SES is not available'))
    : bundle.secrets[key] ?? err(notFound(`No "${key}" secret is configured for this tenant`));

const emailTransportSenderAvailable = (bundle: EmailTransportBundle): boolean =>
  bundle.settings !== null && (bundle.source === 'workspace'
    || (bundle.settings.fromName.trim() !== '' && bundle.settings.fromAddress.trim() !== ''));

export const emailTransportSmtpSettings = (bundle: EmailTransportBundle): {
  host: string; port: number; user: string; password: string; secure: boolean;
} | null => {
  if (!emailTransportSenderAvailable(bundle)) return null;
  const host = emailTransportSecret(bundle, 'smtp.host');
  const port = emailTransportSecret(bundle, 'smtp.port');
  const user = emailTransportSecret(bundle, 'smtp.user');
  const password = emailTransportSecret(bundle, 'smtp.password');
  const secure = emailTransportSecret(bundle, 'smtp.secure');
  if (!host.ok || !port.ok || !user.ok || !password.ok || !secure.ok) return null;
  if (bundle.source === 'organization' && [host.value, user.value, password.value].some((value) => value.trim() === '')) return null;
  if (bundle.source === 'organization' && !/^[0-9]+$/.test(port.value)) return null;
  const portNumber = Number(port.value);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65_535) return null;
  if (secure.value !== 'true' && secure.value !== 'false') return null;
  return { host: host.value, port: portNumber, user: user.value, password: password.value, secure: secure.value === 'true' };
};

export const emailTransportResendKey = (bundle: EmailTransportBundle): string | null => {
  if (!emailTransportSenderAvailable(bundle)) return null;
  const key = emailTransportSecret(bundle, 'resend.apiKey');
  return key.ok && (bundle.source === 'workspace' || key.value.trim() !== '') ? key.value : null;
};

export const emailTransportStatus = (bundle: EmailTransportBundle): EmailTransportStatus => {
  if (bundle.source === 'organization') {
    const smtpConfigured = emailTransportSmtpSettings(bundle) !== null;
    const resendConfigured = emailTransportResendKey(bundle) !== null;
    return { source: bundle.source, inheritedSesAvailable: false, credentialsConfigured: false,
      smtpConfigured, resendConfigured, emailSendingConfigured: smtpConfigured || resendConfigured };
  }
  const present = (key: EmailTransportKey): boolean => bundle.secrets[key] !== undefined;
  const credentialsConfigured = present('ses.accessKeyId') && present('ses.secretAccessKey') && present('ses.region');
  const smtp = present('smtp.host') && present('smtp.port') && present('smtp.user') && present('smtp.password') && present('smtp.secure');
  const resend = present('resend.apiKey');
  const sender = bundle.settings !== null && bundle.settings.fromName.trim() !== '' && bundle.settings.fromAddress.trim() !== '';
  return {
    source: bundle.source,
    inheritedSesAvailable: false,
    credentialsConfigured,
    smtpConfigured: sender && smtp,
    resendConfigured: sender && resend,
    emailSendingConfigured: bundle.settings !== null
      && ((credentialsConfigured && bundle.settings.identityVerifiedAt !== null) || smtp || resend),
  };
};
