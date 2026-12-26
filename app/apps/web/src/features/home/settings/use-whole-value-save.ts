import { useMutation, useQueryClient } from '@tanstack/react-query';

import { OUTDATED_COPY_REASON } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { errorCodeOf, reasonOf } from '../../../i18n/index.js';
import { useWholeValueAnswers, type SettingsField } from './whole-value-answers.js';

const isConflict = (error: unknown): boolean => errorCodeOf(error) === 'conflict';
const isOutdatedCopy = (error: unknown): boolean => isConflict(error) && reasonOf(error) === OUTDATED_COPY_REASON;

export const useWholeValueSave = ({ submission, fields, onStored }: {
  submission: { sent(): void; stored(): void; outdated(): void };
  fields?: readonly SettingsField[];
  onStored?(): Promise<void>;
}) => {
  const queryClient = useQueryClient();
  const { answers, settings, status, pending, hasPendingSave, locked } = useWholeValueAnswers(fields);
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
  const outcome = answers.outcomeOf(save.context?.ticket);
  const saving = pending || (status.reading && settings.fetchStatus === 'fetching');
  return {
    submit: (changes: Parameters<typeof save.mutate>[0]) => {
      if (!locked && !hasPendingSave()) save.mutate(changes);
    },
    forgetOutcome: save.reset,
    saving,
    locked,
    unreadFields: status.unreadFields,
    refusedFields: status.refusedFields,
    submittedFields: save.context?.ticket.fields ?? [],
    unreadHere: outcome === 'unread',
    saved: save.isSuccess && outcome === 'confirmed',
    savedUnread: status.savedUnread || (status.stored && settings.fetchStatus !== 'fetching'),
    refusedUnchecked: status.refusedUnchecked,
    readAgain: () => void settings.refetch(),
    error: isOutdatedCopy(save.error) ? null : save.error,
  };
};
