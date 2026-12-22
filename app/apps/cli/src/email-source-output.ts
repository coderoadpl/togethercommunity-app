import {
  emailSourceErrorDetailsSchema,
  err,
  type AppError,
  type EmailSourceChange,
  type EmailTransportStatus,
  type Result,
  type WorkspaceEmailSource,
} from '#core/domain/index.js';

import { terminalSafeText } from './output.js';

export const withEmailSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> => {
  if (json || result.ok) return result;
  const parsed = emailSourceErrorDetailsSchema.safeParse(result.error.details);
  return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
};

const yesNo = (value: boolean): string => value ? 'yes' : 'no';

const transportText = (transport: EmailTransportStatus): string => [
  `source: ${transport.source}`,
  `inherited SES available: ${yesNo(transport.inheritedSesAvailable)}`,
  `SES credentials usable: ${yesNo(transport.credentialsConfigured)}`,
  `SMTP configured: ${yesNo(transport.smtpConfigured)}`,
  `Resend configured: ${yesNo(transport.resendConfigured)}`,
  `sending configured: ${yesNo(transport.emailSendingConfigured)}`,
].join('\n');

export const emailSourceChangeText = (value: EmailSourceChange): string =>
  `${value.changed ? 'e-mail source switched' : 'e-mail source already in force'}\n${transportText(value.transport)}`;

export const workspaceEmailSourceText = (value: WorkspaceEmailSource): string => [
  `organization: ${value.organization === null ? '(none)' : `${terminalSafeText(value.organization.name)} (${terminalSafeText(value.organization.slug)})`}`,
  transportText(value.transport),
].join('\n');
