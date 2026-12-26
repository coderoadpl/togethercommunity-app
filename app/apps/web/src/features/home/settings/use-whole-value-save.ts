import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { OUTDATED_COPY_REASON } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { errorCodeOf, reasonOf } from '../../../i18n/index.js';

type TenantSettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;

type SettingsChanges = Parameters<typeof actions.updateTenantSettings.mutationFn>[0];

const withSavedFields = (cached: TenantSettingsData, saved: TenantSettingsData, changes: SettingsChanges): TenantSettingsData => {
  const savedFields = Object.entries(saved.settings).filter(([field]) => field in changes);
  return { ...cached, settings: { ...cached.settings, ...Object.fromEntries(savedFields) } };
};

const isConflict = (error: unknown): boolean => errorCodeOf(error) === 'conflict';

const isOutdatedCopy = (error: unknown): boolean => isConflict(error) && reasonOf(error) === OUTDATED_COPY_REASON;

export const useWholeValueSave = ({ submission, onStored }: {
  submission: { sent(): void; stored(): void; outdated(): void };
  onStored?(): Promise<void>;
}) => {
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const [readDuringSave, setReadDuringSave] = useState<number | null>(null);
  const finishedReads = () => queryClient.getQueryState(actions.tenantSettings.queryKey)?.dataUpdateCount ?? 0;
  const refetchSettings = () => queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
  const save = useMutation({
    ...actions.updateTenantSettings,
    onMutate: () => {
      submission.sent();
      setReadDuringSave(null);
      return { submission, readsWhenSent: finishedReads() };
    },
    onSuccess: async (saved, changes, sent) => {
      const readsWhenAnswered = finishedReads();
      // A read that finished during the save may have run before or after the write, so neither value is known to be the current one.
      if (readsWhenAnswered !== sent.readsWhenSent) setReadDuringSave(readsWhenAnswered);
      else {
        queryClient.setQueryData<TenantSettingsData>(actions.tenantSettings.queryKey, (cached) =>
          cached === undefined ? undefined : withSavedFields(cached, saved, changes));
      }
      sent.submission.stored();
      await refetchSettings();
      await onStored?.();
    },
    onError: async (error, _changes, sent) => {
      if (isConflict(error)) await refetchSettings();
      if (isOutdatedCopy(error)) sent?.submission.outdated();
    },
  });
  const savedUnread = save.isSuccess && settings.isError && readDuringSave === finishedReads();
  return {
    submit: save.mutate,
    forgetOutcome: save.reset,
    saving: save.isPending,
    saved: save.isSuccess && !savedUnread,
    savedUnread,
    readAgain: () => void settings.refetch(),
    error: isOutdatedCopy(save.error) ? null : save.error,
  };
};
