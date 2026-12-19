import { z } from 'zod';

import { appError, notFound, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import { TRANSACTIONAL_SES_CONFIGURATION_FAILURE, type TenantSesSettings } from './marketing-email.js';

export const EMAIL_TRANSPORT_KEYS = [
  'ses.accessKeyId', 'ses.secretAccessKey', 'ses.region',
  'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password', 'smtp.secure',
  'resend.apiKey',
] as const;

export const SES_CREDENTIAL_KEYS = ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'] as const;

export const isSesCredentialKey = (key: string): key is typeof SES_CREDENTIAL_KEYS[number] =>
  SES_CREDENTIAL_KEYS.some((candidate) => candidate === key);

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
  readonly verifiedWorkspaceDomains?: readonly string[];
  readonly sesStateFingerprint?: string;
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

export const emailTransportSesRegion = (bundle: EmailTransportBundle): string | null => {
  const region = emailTransportSecret(bundle, 'ses.region');
  return region.ok && region.value.trim() !== '' ? region.value.trim() : null;
};

const MAX_SENDER_FROM_NAME_LENGTH = 120;
const INVALID_FROM_NAME_PATTERN = /[\u0000-\u001F\u007F-\u009F<>@]/u;
const UNSAFE_SES_PROVIDER_DETAIL = /\barn:aws|\b[0-9]{12}\b|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAWS:|[\r\n{}]/u;

export const isValidSenderFromName = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0
    && trimmed.length <= MAX_SENDER_FROM_NAME_LENGTH
    && !INVALID_FROM_NAME_PATTERN.test(value);
};

export const sanitizeSesProviderError = (message: string): string => {
  const hasPrefix = message.startsWith(TRANSACTIONAL_SES_CONFIGURATION_FAILURE);
  const body = (hasPrefix ? message.slice(TRANSACTIONAL_SES_CONFIGURATION_FAILURE.length) : message).trim();
  const safe = body === '' || body.length > 200 || UNSAFE_SES_PROVIDER_DETAIL.test(body)
    ? (hasPrefix ? 'Provider request failed' : 'SES provider request failed')
    : body;
  return hasPrefix ? `${TRANSACTIONAL_SES_CONFIGURATION_FAILURE}${safe}` : safe;
};

const domainOf = (identity: string): string => {
  const trimmed = identity.trim().toLowerCase();
  const firstAt = trimmed.indexOf('@');
  if (firstAt !== -1 && firstAt !== trimmed.lastIndexOf('@')) return '';
  return trimmed.slice(trimmed.lastIndexOf('@') + 1).trim();
};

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
  if (leftDomain === '' || rightDomain === '') return false;
  return withinDomain(leftDomain, rightDomain) || withinDomain(rightDomain, leftDomain);
};

const domainOwnedByWorkspace = (candidate: string, verifiedWorkspaceDomains: readonly string[]): boolean => {
  const candidateDomain = domainOf(candidate);
  if (candidateDomain === '') return false;
  return verifiedWorkspaceDomains.some((raw) => {
    const verified = raw.trim().toLowerCase().replace(/\.$/, '');
    return verified !== '' && withinDomain(candidateDomain, verified);
  });
};

export const sesSenderOwnedByWorkspace = (
  settings: Pick<TenantSesSettings, 'fromAddress' | 'identity'>,
  verifiedWorkspaceDomains: readonly string[],
): boolean =>
  domainOwnedByWorkspace(settings.identity, verifiedWorkspaceDomains)
  && domainOwnedByWorkspace(settings.fromAddress, verifiedWorkspaceDomains);

export const sesSenderClaimedBySibling = (
  settings: Pick<TenantSesSettings, 'fromAddress' | 'identity'>,
  claimedSenderIdentities: readonly string[],
): boolean =>
  claimedSenderIdentities.some((claimed) =>
    sesIdentitiesOverlap(claimed, settings.identity) || sesIdentitiesOverlap(claimed, settings.fromAddress));

const emailTransportSesSenderAvailable = (bundle: EmailTransportBundle): boolean => {
  if (bundle.source === 'workspace') return true;
  const settings = bundle.settings;
  if (
    settings === null
    || !isValidSenderFromName(settings.fromName)
    || !sesSenderCoveredByIdentity(settings)
    || !sesSenderOwnedByWorkspace(settings, bundle.verifiedWorkspaceDomains ?? [])
  ) {
    return false;
  }
  return !sesSenderClaimedBySibling(settings, bundle.claimedSenderIdentities ?? []);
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

export const emailTransportSmtpSettings = (bundle: EmailTransportBundle): {
  host: string; port: number; user: string; password: string; secure: boolean;
} | null => {
  if (bundle.source === 'organization' || bundle.settings === null) return null;
  const host = emailTransportSecret(bundle, 'smtp.host');
  const port = emailTransportSecret(bundle, 'smtp.port');
  const user = emailTransportSecret(bundle, 'smtp.user');
  const password = emailTransportSecret(bundle, 'smtp.password');
  const secure = emailTransportSecret(bundle, 'smtp.secure');
  if (!host.ok || !port.ok || !user.ok || !password.ok || !secure.ok) return null;
  const portNumber = Number(port.value);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65_535) return null;
  if (secure.value !== 'true' && secure.value !== 'false') return null;
  return { host: host.value, port: portNumber, user: user.value, password: password.value, secure: secure.value === 'true' };
};

export const emailTransportResendKey = (bundle: EmailTransportBundle): string | null => {
  if (bundle.source === 'organization' || bundle.settings === null) return null;
  const key = emailTransportSecret(bundle, 'resend.apiKey');
  return key.ok ? key.value : null;
};

export const emailTransportStatus = (bundle: EmailTransportBundle): EmailTransportStatus => {
  if (bundle.source === 'organization') {
    const credentialsConfigured = emailTransportSesCredentials(bundle).ok;
    const sesSending = credentialsConfigured && bundle.settings !== null && bundle.settings.identityVerifiedAt !== null;
    return {
      source: bundle.source,
      inheritedSesAvailable: inheritedSesCredentialsComplete(bundle),
      credentialsConfigured,
      smtpConfigured: false,
      resendConfigured: false,
      emailSendingConfigured: sesSending,
    };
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

export const organizationEmailTransportUsable = (bundle: EmailTransportBundle): boolean =>
  bundle.source === 'organization' && emailTransportSesCredentials(bundle).ok;

const sesSecretValue = (bundle: EmailTransportBundle, key: typeof SES_CREDENTIAL_KEYS[number]): string | null => {
  const value = bundle.secrets[key];
  return value !== undefined && value.ok ? value.value : null;
};

export const sesVerificationContextMatches = (
  before: EmailTransportBundle,
  after: EmailTransportBundle,
): boolean => {
  if (before.source !== after.source) return false;
  if (before.settings === null || after.settings === null) return false;
  if (
    before.settings.identity !== after.settings.identity
    || before.settings.fromAddress !== after.settings.fromAddress
  ) {
    return false;
  }
  if (before.sesStateFingerprint !== undefined || after.sesStateFingerprint !== undefined) {
    if (before.sesStateFingerprint !== after.sesStateFingerprint) return false;
  }
  if (!SES_CREDENTIAL_KEYS.every((key) => sesSecretValue(before, key) === sesSecretValue(after, key))) {
    return false;
  }
  return after.source === 'workspace' || emailTransportSesCredentials(after).ok;
};

const SNS_TOPIC_ARN_PATTERN = /^arn:aws:sns:([a-z]{2}(?:-[a-z]+)+-[0-9]+):([0-9]{12}):([a-zA-Z0-9_-]{1,256})$/;

export const parseSnsTopicArn = (arn: string): { region: string; accountId: string; topicName: string } | null => {
  const match = SNS_TOPIC_ARN_PATTERN.exec(arn);
  if (match === null) return null;
  const [, region, accountId, topicName] = match;
  if (region === undefined || accountId === undefined || topicName === undefined) return null;
  return { region, accountId, topicName };
};

export const sesTenantResourceName = (tenantId: string): string =>
  `together-${tenantId.replaceAll(/[^a-zA-Z0-9_-]/g, '-')}`.slice(0, 64);

export const sesTenantResourcesOwned = (
  tenantId: string,
  resources: { configurationSet: string | null; snsTopicArn: string | null },
  expected: { region?: string | null; accountId?: string | null } = {},
): boolean => {
  const name = sesTenantResourceName(tenantId);
  if (resources.configurationSet !== null && resources.configurationSet !== name) return false;
  if (resources.snsTopicArn === null) return true;
  const parsed = parseSnsTopicArn(resources.snsTopicArn);
  if (parsed === null || parsed.topicName !== name) return false;
  if (expected.region !== undefined) {
    const expectedRegion = expected.region?.trim() ?? '';
    if (expectedRegion === '' || parsed.region !== expectedRegion) return false;
  }
  if (expected.accountId !== undefined && expected.accountId !== null && parsed.accountId !== expected.accountId) {
    return false;
  }
  return true;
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
export const verifiedWorkspaceDomainsSchema = z.array(z.string());

export const emailSourceErrorDetailsSchema = z.object({
  reason: z.enum([
    'configuration_changed',
    'email_delivery_in_progress',
    'organization_email_unconfigured',
    'sender_settings_required',
  ]),
});

export type EmailSourceRefusalReason = z.infer<typeof emailSourceErrorDetailsSchema>['reason'];
