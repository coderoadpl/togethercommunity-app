import { notFound, type AppError } from './errors.js';
import { err, type Result } from './result.js';
import type { TenantSesSettings } from './marketing-email.js';

export const EMAIL_TRANSPORT_KEYS = [
  'ses.accessKeyId', 'ses.secretAccessKey', 'ses.region',
  'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password', 'smtp.secure',
  'resend.apiKey',
] as const;

export type EmailTransportKey = typeof EMAIL_TRANSPORT_KEYS[number];
export type EmailTransportSource = 'workspace' | 'organization';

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

export const emailTransportStatus = (bundle: EmailTransportBundle): EmailTransportStatus => {
  const present = (key: EmailTransportKey): boolean =>
    !(bundle.source === 'organization' && key.startsWith('ses.')) && bundle.secrets[key] !== undefined;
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
