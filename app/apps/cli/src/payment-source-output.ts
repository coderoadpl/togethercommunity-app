import type { ApiClient } from '#core/client/index.js';
import {
  err,
  paymentGroupOfStripeMode,
  paymentSourceErrorDetailsSchema,
  type AppError,
  type PaymentSourceChange,
  type Result,
  type StripeMode,
  type WorkspacePaymentSources,
} from '#core/domain/index.js';

import { terminalSafeText } from './output.js';

export const withPaymentSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> => {
  if (json || result.ok) return result;
  const parsed = paymentSourceErrorDetailsSchema.safeParse(result.error.details);
  return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
};

export const paymentSourceChangeText = (value: PaymentSourceChange): string =>
  value.changed ? 'payment source switched' : 'payment source already in force';

const configured = (value: boolean) => value ? 'configured' : 'not configured';

export const workspacePaymentSourcesText = (value: WorkspacePaymentSources): string => [
  `organization: ${value.organization === null ? '(none)' : `${terminalSafeText(value.organization.name)} (${terminalSafeText(value.organization.slug)})`}`,
  ...value.payments.map((entry) =>
    `${entry.group}\t${entry.source}\tworkspace ${configured(entry.workspaceConfigured)}\tin force ${configured(entry.effectiveConfigured)}`),
].join('\n');

const INHERITED_CONFIGURATION_NOTICE = "saved; the organization's configuration stays in force";

export const inheritedConfigurationNotice = async (
  api: Pick<ApiClient, 'getWorkspacePaymentSources'>,
  mode: StripeMode,
): Promise<string | null> => {
  const sources = await api.getWorkspacePaymentSources();
  if (!sources.ok) return null;
  const group = paymentGroupOfStripeMode(mode);
  return sources.value.payments.some((entry) => entry.group === group && entry.source === 'organization')
    ? INHERITED_CONFIGURATION_NOTICE
    : null;
};
