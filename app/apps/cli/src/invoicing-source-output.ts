import {
  err,
  invoicingSourceErrorDetailsSchema,
  type AppError,
  type InvoicingSourceChange,
  type Result,
  type WorkspaceInvoicingSource,
} from '#core/domain/index.js';

import { terminalSafeText } from './output.js';

export const withInvoicingSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> => {
  if (json || result.ok) return result;
  const parsed = invoicingSourceErrorDetailsSchema.safeParse(result.error.details);
  return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
};

const numbering = (series: string | null): string => series === null ? 'FV/<year>/<number>' : `FV/${series}/<year>/<number>`;

export const invoicingSourceChangeText = (value: InvoicingSourceChange): string =>
  `${value.changed ? 'invoicing source switched' : 'invoicing source already in force'}: ${value.source}, numbering ${numbering(value.series)}`;

const configured = (value: boolean) => value ? 'configured' : 'not configured';

export const workspaceInvoicingSourceText = (value: WorkspaceInvoicingSource): string => [
  `organization: ${value.organization === null ? '(none)' : `${terminalSafeText(value.organization.name)} (${terminalSafeText(value.organization.slug)})`}`,
  `invoicing\t${value.source}\tworkspace ${configured(value.workspaceConfigured)}\tin force ${configured(value.effectiveConfigured)}\tnumbering ${numbering(value.series)}`,
].join('\n');
