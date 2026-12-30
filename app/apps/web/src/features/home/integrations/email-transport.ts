import type { Messages } from '../../../i18n/index.js';

export type EmailTransport = 'ses' | 'smtp' | 'resend' | 'pool';

export const activeEmailTransport = ({ credentialsConfigured, settings, smtpConfigured, resendConfigured }: {
  credentialsConfigured: boolean;
  settings: { fromAddress: string; fromName: string } | null;
  smtpConfigured: boolean;
  resendConfigured: boolean;
}): EmailTransport => {
  if (credentialsConfigured && settings !== null && settings.fromAddress.trim() !== '' && settings.fromName.trim() !== '') return 'ses';
  if (smtpConfigured) return 'smtp';
  if (resendConfigured) return 'resend';
  return 'pool';
};

export const emailTransportLabel = (t: Messages, transport: EmailTransport): string => ({
  ses: t.marketing.ownSes,
  smtp: t.marketing.ownSmtp,
  resend: t.marketing.ownResend,
  pool: t.marketing.poolTransport,
})[transport];
