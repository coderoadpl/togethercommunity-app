import { useIsMutating, useMutation, useQueryClient, type Query } from '@tanstack/react-query';

import { actions } from '../../../api.js';

type TenantSettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;
type InvoiceSettingsData = TenantSettingsData & { invoiceSettingsRefreshPending?: true };

const hasNoData = (query: Query) => query.state.data === undefined;

const invoiceSettingsFields = new Set([
  'crossBorderVat', 'autoIssueInvoices', 'autoIssueInvoiceScope', 'invoicingProvider', 'ksefSubmissionMode',
  'invoiceVatMode', 'invoiceVatRatePercent', 'invoiceExemptionBasisKind', 'invoiceExemptionBasis',
  'invoiceSellerName', 'invoiceSellerAddress',
]);

const editsInvoiceSettings = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && Object.keys(value).some((field) => invoiceSettingsFields.has(field));

export const useInvoiceSettingsSave = () => {
  const queryClient = useQueryClient();
  const invoiceSettingsSaving = useIsMutating({ mutationKey: actions.updateTenantSettings.mutationKey, predicate: (mutation) => editsInvoiceSettings(mutation.state.variables) }) > 0;
  const settingsReadRequired = queryClient.getQueryData<InvoiceSettingsData>(actions.tenantSettings.queryKey)?.invoiceSettingsRefreshPending === true;
  const save = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: (saved, sent) => {
      const savedFields = Object.fromEntries(Object.entries(saved.settings).filter(([field]) => field in sent));
      queryClient.setQueryData<TenantSettingsData>(actions.tenantSettings.queryKey, (cached) =>
        cached === undefined ? undefined : { ...cached, settings: { ...cached.settings, ...savedFields } });
    },
    onSettled: async (_saved, _error, sent) => {
      const invoiceSettingsChanged = editsInvoiceSettings(sent);
      if (invoiceSettingsChanged) {
        queryClient.setQueryData<InvoiceSettingsData>(actions.tenantSettings.queryKey, (cached) =>
          cached === undefined ? undefined : { ...cached, invoiceSettingsRefreshPending: true });
      }
      // Invalidation cancels and restarts a running read; separate cancellation with cached data would release another panel's wait on old data.
      await Promise.all([
        queryClient.cancelQueries({ ...actions.tenantSettingsInvalidates(), predicate: hasNoData }),
        ...(invoiceSettingsChanged ? [queryClient.cancelQueries(actions.ossThresholdCounter)] : []),
      ]);
      await Promise.all([
        queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
        ...(invoiceSettingsChanged ? [queryClient.invalidateQueries(actions.ossThresholdCounter)] : []),
      ]);
    },
  });
  return { save, saving: invoiceSettingsSaving || save.isPending, settingsReadRequired };
};
