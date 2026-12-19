import { z } from 'zod';

import { appError, notFound, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { TenantSesSettings } from './marketing-email.js';

export const EMAIL_TRANSPORT_KEYS = [
  'ses.accessKeyId', 'ses.secretAccessKey', 'ses.region',
  'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password', 'smtp.secure',
  'resend.apiKey',
] as const;

const SES_CREDENTIAL_KEYS = ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'] as const;

const SES_MISSING_MESSAGES: Readonly<Record<typeof SES_CREDENTIAL_KEYS[number], string>> = {
  'ses.accessKeyId': 'Tenant SES access key is not configured',
  'ses.secretAccessKey': 'Tenant SES secret key is not configured',
  'ses.region': 'Tenant SES region is not configured',
};

const TENANT_EMAIL_TRANSPORT_ORDER = [
  { integration: 'ses', transactional: 'tenant-ses' },
  { integration: 'smtp', transactional: 'smtp' },
  { integration: 'resend', transactional: 'resend' },
] as const;

const emailTransportSourceSchema = z.enum(['workspace', 'organization']);

export type EmailTransportKey = typeof EMAIL_TRANSPORT_KEYS[number];
export type EmailTransportSource = z.infer<typeof emailTransportSourceSchema>;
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
  readonly claimedSenderIdentities?: readonly string[];
}

export const emailTransportStatusSchema = z.object({
  source: emailTransportSourceSchema,
  inheritedSesAvailable: z.boolean(),
  credentialsConfigured: z.boolean(),
  smtpConfigured: z.boolean(),
  resendConfigured: z.boolean(),
  emailSendingConfigured: z.boolean(),
}).strict();

export type EmailTransportStatus = z.infer<typeof emailTransportStatusSchema>;

export interface EmailTransportSesCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export const emailTransportSecret = (bundle: EmailTransportBundle, key: EmailTransportKey): Result<string, AppError> =>
  bundle.secrets[key] ?? err(notFound(`No "${key}" secret is configured for this tenant`));

const domainOf = (identity: string): string => identity.slice(identity.lastIndexOf('@') + 1).trim().toLowerCase();

const withinDomain = (domain: string, parent: string): boolean => domain === parent || domain.endsWith(`.${parent}`);

export const sesSenderCoveredByIdentity = (settings: Pick<TenantSesSettings, 'fromAddress' | 'identity'>): boolean => {
  const identity = settings.identity.trim().toLowerCase();
  const fromAddress = settings.fromAddress.trim().toLowerCase();
  if (identity === '' || !fromAddress.includes('@')) return false;
  return identity.includes('@') ? fromAddress === identity : withinDomain(domainOf(fromAddress), identity);
};

export const sesIdentitiesOverlap = (left: string, right: string): boolean => {
  const normalizedLeft = left.trim().toLowerCase();
  const normalizedRight = right.trim().toLowerCase();
  if (normalizedLeft === '' || normalizedRight === '') return false;
  if (normalizedLeft.includes('@') && normalizedRight.includes('@')) return normalizedLeft === normalizedRight;
  const leftDomain = domainOf(normalizedLeft);
  const rightDomain = domainOf(normalizedRight);
  return withinDomain(leftDomain, rightDomain) || withinDomain(rightDomain, leftDomain);
};

const emailTransportSesSenderAvailable = (bundle: EmailTransportBundle): boolean => {
  if (bundle.source === 'workspace') return true;
  const settings = bundle.settings;
  if (settings === null || settings.fromName.trim() === '' || !sesSenderCoveredByIdentity(settings)) return false;
  return !(bundle.claimedSenderIdentities ?? []).some((claimed) => sesIdentitiesOverlap(claimed, settings.identity));
};

const inheritedSesCredentialsComplete = (bundle: EmailTransportBundle): boolean =>
  bundle.source === 'organization' && SES_CREDENTIAL_KEYS.every((key) => {
    const value = emailTransportSecret(bundle, key);
    return value.ok && value.value.trim() !== '';
  });

const sesSecret = (bundle: EmailTransportBundle, key: typeof SES_CREDENTIAL_KEYS[number]): Result<string, AppError> => {
  const resolved = emailTransportSecret(bundle, key);
  return !resolved.ok && resolved.error.code === 'not_found' ? err(appError('ses_not_configured', SES_MISSING_MESSAGES[key])) : resolved;
};

export const emailTransportSesCredentials = (bundle: EmailTransportBundle): Result<EmailTransportSesCredentials, AppError> => {
  const accessKeyId = sesSecret(bundle, 'ses.accessKeyId');
  if (!accessKeyId.ok) return accessKeyId;
  const secretAccessKey = sesSecret(bundle, 'ses.secretAccessKey');
  if (!secretAccessKey.ok) return secretAccessKey;
  const region = sesSecret(bundle, 'ses.region');
  if (!region.ok) return region;
  if (bundle.source === 'organization') {
    if (!inheritedSesCredentialsComplete(bundle)) return err(appError('ses_not_configured', 'The organization SES credentials are incomplete'));
    if (!emailTransportSesSenderAvailable(bundle)) {
      return err(appError('ses_not_configured', 'The sender identity is not available through the organization SES account'));
    }
  }
  return ok({ accessKeyId: accessKeyId.value, secretAccessKey: secretAccessKey.value, region: region.value });
};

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
    const credentialsConfigured = emailTransportSesCredentials(bundle).ok;
    const sesSending = credentialsConfigured && bundle.settings !== null && bundle.settings.identityVerifiedAt !== null;
    return { source: bundle.source, inheritedSesAvailable: inheritedSesCredentialsComplete(bundle), credentialsConfigured,
      smtpConfigured, resendConfigured, emailSendingConfigured: sesSending || smtpConfigured || resendConfigured };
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

export const organizationEmailTransportUsable = (bundle: EmailTransportBundle): boolean => {
  const status = emailTransportStatus(bundle);
  return bundle.source === 'organization' && (status.credentialsConfigured || status.smtpConfigured || status.resendConfigured);
};

export const sesTenantResourceName = (tenantId: string): string =>
  `together-${tenantId.replaceAll(/[^a-zA-Z0-9_-]/g, '-')}`.slice(0, 64);

export const sesTenantResourcesOwned = (
  tenantId: string,
  resources: { configurationSet: string | null; snsTopicArn: string | null },
): boolean => {
  const name = sesTenantResourceName(tenantId);
  const topicName = resources.snsTopicArn === null ? null : /^arn:aws[a-z-]*:sns:[a-z0-9-]+:[0-9]{12}:(.+)$/.exec(resources.snsTopicArn)?.[1];
  return (resources.configurationSet === null || resources.configurationSet === name)
    && (resources.snsTopicArn === null || topicName === name);
};

export const SES_ACCOUNT_STATE_RESET = {
  identityVerifiedAt: null,
  identityCheckedAt: null,
  identityCheckError: null,
  configurationSet: null,
  snsTopicArn: null,
  snsSubscriptionEndpoint: null,
  snsSubscriptionConfirmedAt: null,
  webhookVerifiedAt: null,
  trackingEnabled: false,
  quotaRatePerSec: 0,
  quotaDaily: 0,
  quotaSentLast24Hours: 0,
  quotaRefreshedAt: null,
  inSandbox: true,
  broadcastsEnabled: false,
} as const satisfies Partial<TenantSesSettings>;

export const organizationWorkspaceEmailSourceInputSchema = z.object({ source: emailTransportSourceSchema }).strict();

export type OrganizationWorkspaceEmailSourceInput = z.infer<typeof organizationWorkspaceEmailSourceInputSchema>;

export const workspaceEmailSourceInputSchema = z.object({ source: z.literal('workspace') }).strict();

export type WorkspaceEmailSourceInput = z.infer<typeof workspaceEmailSourceInputSchema>;

export const emailSourceChangeSchema = z.object({ changed: z.boolean(), transport: emailTransportStatusSchema }).strict();

export type EmailSourceChange = z.infer<typeof emailSourceChangeSchema>;

export const workspaceEmailSourceSchema = z.object({
  organization: z.object({ slug: z.string(), name: z.string() }).strict().nullable(),
  transport: emailTransportStatusSchema,
}).strict();

export type WorkspaceEmailSource = z.infer<typeof workspaceEmailSourceSchema>;

export const claimedSenderIdentitiesSchema = z.array(z.string());

export const emailSourceErrorDetailsSchema = z.object({
  reason: z.enum(['configuration_changed', 'organization_email_unconfigured', 'sender_settings_required']),
});

export type EmailSourceRefusalReason = z.infer<typeof emailSourceErrorDetailsSchema>['reason'];
