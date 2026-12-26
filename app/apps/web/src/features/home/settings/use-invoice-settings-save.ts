import { useIsMutating, useMutation, useQueryClient, type Query } from '@tanstack/react-query';

import { actions } from '../../../api.js';

type TenantSettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;

const hasNoData = (query: Query) => query.state.data === undefined;

export const useInvoiceSettingsSave = () => {
  const queryClient = useQueryClient();
  const saving = useIsMutating({ mutationKey: actions.updateTenantSettings.mutationKey }) > 0;
  const save = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: (saved, sent) => {
      const savedFields = Object.fromEntries(Object.entries(saved.settings).filter(([field]) => field in sent));
      queryClient.setQueryData<TenantSettingsData>(actions.tenantSettings.queryKey, (cached) =>
        cached === undefined ? undefined : { ...cached, settings: { ...cached.settings, ...savedFields } });
    },
    onSettled: async () => {
      // Invalidation itself replaces a running read of a query that has data; cancelling that read would end another panel's wait for it on the old data.
      await Promise.all([
        queryClient.cancelQueries({ ...actions.tenantSettingsInvalidates(), predicate: hasNoData }),
        queryClient.cancelQueries(actions.ossThresholdCounter),
      ]);
      await Promise.all([
        queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
        queryClient.invalidateQueries(actions.ossThresholdCounter),
      ]);
    },
  });
  return { save, saving };
};
