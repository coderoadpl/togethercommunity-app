import { useMutation, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../../api.js';
import { errorCodeOf } from '../../../i18n/index.js';

type TenantSettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;

type SettingsChanges = Parameters<typeof actions.updateTenantSettings.mutationFn>[0];

const fieldsOf = (data: TenantSettingsData) => new Map<string, unknown>(Object.entries(data.settings));

const withSavedFields = (cached: TenantSettingsData, submittedFrom: TenantSettingsData | undefined, saved: TenantSettingsData, changes: SettingsChanges): TenantSettingsData => {
  if (submittedFrom === undefined) return cached;
  const before = fieldsOf(submittedFrom);
  const now = fieldsOf(cached);
  // The query cache keeps the reference of a field that a later read returned unchanged, so another reference means a newer value.
  const savedFields = Object.entries(saved.settings).filter(([field]) => field in changes && now.get(field) === before.get(field));
  return { ...cached, settings: { ...cached.settings, ...Object.fromEntries(savedFields) } };
};

export const useWholeValueSave = ({ editOpen, clearSubmitted, onStored }: {
  editOpen: boolean;
  clearSubmitted(): void;
  onStored?(): Promise<void>;
}) => {
  const queryClient = useQueryClient();
  const refetchSettings = () => queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
  const save = useMutation({
    ...actions.updateTenantSettings,
    onMutate: () => ({
      submittedFrom: queryClient.getQueryData<TenantSettingsData>(actions.tenantSettings.queryKey),
      clearSubmitted,
    }),
    onSuccess: async (saved, changes, submission) => {
      queryClient.setQueryData<TenantSettingsData>(actions.tenantSettings.queryKey, (cached) =>
        cached === undefined ? undefined : withSavedFields(cached, submission.submittedFrom, saved, changes));
      submission.clearSubmitted();
      await refetchSettings();
      await onStored?.();
    },
    onError: async (error) => {
      if (errorCodeOf(error) === 'conflict') await refetchSettings();
    },
  });
  const outdated = errorCodeOf(save.error) === 'conflict';
  return {
    submit: save.mutate,
    forgetOutcome: save.reset,
    saving: save.isPending,
    saved: save.isSuccess,
    refused: outdated && editOpen,
    error: outdated ? null : save.error,
  };
};
