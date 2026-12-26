import { useEffect, useState } from 'react';
import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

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
  const [readAfterAnswer, setReadAfterAnswer] = useState<'finished' | 'running' | 'missing'>('finished');
  // The promise of a paused or cancelled read resolves too, and a cache write also counts as an update, so only the query events tell that a read finished.
  useEffect(() => queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryHash !== hashKey(actions.tenantSettings.queryKey)) return;
    if (event.action.type === 'success' && event.action.manual !== true) setReadAfterAnswer('finished');
    else if (event.query.state.fetchStatus !== 'fetching') setReadAfterAnswer((read) => read === 'running' ? 'missing' : read);
  }), [queryClient]);
  const readSettings = () => {
    void queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    const started = queryClient.getQueryState(actions.tenantSettings.queryKey)?.fetchStatus === 'fetching';
    setReadAfterAnswer(started ? 'running' : 'missing');
  };
  const save = useMutation({
    ...actions.updateTenantSettings,
    onMutate: () => {
      submission.sent();
      setReadAfterAnswer('finished');
      return { submission };
    },
    onSuccess: (saved, changes, sent) => {
      queryClient.setQueryData<TenantSettingsData>(actions.tenantSettings.queryKey, (cached) =>
        cached === undefined ? undefined : withSavedFields(cached, saved, changes));
      sent.submission.stored();
      readSettings();
      void onStored?.();
    },
    onError: (error, _changes, sent) => {
      if (isConflict(error)) readSettings();
      if (isOutdatedCopy(error)) sent?.submission.outdated();
    },
  });
  const saving = save.isPending || readAfterAnswer === 'running';
  const savedUnread = save.isSuccess && readAfterAnswer === 'missing';
  return {
    submit: save.mutate,
    forgetOutcome: save.reset,
    saving,
    locked: saving || savedUnread,
    saved: save.isSuccess && readAfterAnswer === 'finished',
    savedUnread,
    readAgain: () => void settings.refetch(),
    error: isOutdatedCopy(save.error) ? null : save.error,
  };
};
