import { useIsMutating, useMutation, useQueryClient, type MutationFilters } from '@tanstack/react-query';

import { OUTDATED_COPY_REASON } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { errorCodeOf, reasonOf } from '../../../i18n/index.js';
import { useWholeValueAnswers } from './whole-value-answers.js';

type SettingsField = keyof Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>['settings'];

const isConflict = (error: unknown): boolean => errorCodeOf(error) === 'conflict';
const isOutdatedCopy = (error: unknown): boolean => isConflict(error) && reasonOf(error) === OUTDATED_COPY_REASON;

export const useWholeValueSave = ({ submission, fields, onStored }: {
  submission: { sent(): void; stored(): void; outdated(): void };
  fields?: readonly SettingsField[];
  onStored?(): Promise<void>;
}) => {
  const queryClient = useQueryClient();
  const { answers, settings } = useWholeValueAnswers();
  const readSettings = () => {
    void queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
  };
  const save = useMutation({
    ...actions.updateTenantSettings,
    onMutate: (changes) => {
      submission.sent();
      return { submission, ticket: answers.sent(changes) };
    },
    onSuccess: (saved, _changes, sent) => {
      answers.answered(sent.ticket, 'stored', saved.settings);
      sent.submission.stored();
      readSettings();
      void onStored?.();
    },
    onError: (error, _changes, sent) => {
      if (isOutdatedCopy(error) && sent !== undefined) {
        answers.answered(sent.ticket, 'refused');
        sent.submission.outdated();
      }
      if (isConflict(error)) readSettings();
    },
  });
  const pendingSaves: MutationFilters = {
    mutationKey: actions.updateTenantSettings.mutationKey,
    predicate: ({ state: { variables } }) => fields === undefined || (typeof variables === 'object' && variables !== null && fields.some((field) => Object.hasOwn(variables, field))),
  };
  const pending = useIsMutating(pendingSaves) > 0;
  const status = answers.status(fields);
  const saving = pending || (status.reading && settings.fetchStatus === 'fetching');
  const locked = saving || status.stored || status.refusedUnchecked;
  return {
    submit: (changes: Parameters<typeof save.mutate>[0]) => {
      if (!locked && queryClient.isMutating(pendingSaves) === 0) save.mutate(changes);
    },
    forgetOutcome: save.reset,
    saving,
    locked,
    unreadFields: status.unreadFields,
    refusedFields: status.refusedFields,
    saved: save.isSuccess && !status.stored && answers.confirmed(save.context?.ticket),
    savedUnread: status.savedUnread || (status.stored && settings.fetchStatus !== 'fetching'),
    refusedUnchecked: status.refusedUnchecked,
    readAgain: () => void settings.refetch(),
    error: isOutdatedCopy(save.error) ? null : save.error,
  };
};
