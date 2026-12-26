import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../../api.js';

type TenantSettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;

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
      await queryClient.cancelQueries(actions.ossThresholdCounter);
      await Promise.all([
        queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
        queryClient.invalidateQueries(actions.ossThresholdCounter),
      ]);
    },
  });
  return { save, saving };
};
