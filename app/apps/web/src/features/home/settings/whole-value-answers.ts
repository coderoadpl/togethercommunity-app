import { useCallback, useSyncExternalStore } from 'react';
import { notifyManager, useQuery, useQueryClient, type MutationFilters, type QueryClient } from '@tanstack/react-query';

import { actions } from '../../../api.js';

type SettingsData = Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>;
export type SettingsField = keyof SettingsData['settings'];
type SettingsChanges = Parameters<typeof actions.updateTenantSettings.mutationFn>[0];
type Answer = { afterRead: number; kind: 'stored' | 'refused'; missing: boolean; values: Partial<SettingsData['settings']> };
type Submission = { owner: object; fields: string[]; afterRead: number | null };

const createAnswers = (client: QueryClient) => {
  const query = client.getQueryCache().find(actions.tenantSettings);
  const owner = {};
  let revision = 0;
  let read = 0;
  let finishedRead = 0;
  let removed = false;
  const answers = new Map<string, Answer>();
  const listeners = new Set<() => void>();
  const publish = () => { revision += 1; listeners.forEach((listener) => listener()); };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === 'removed') {
      removed = true;
      answers.clear();
      unsubscribe();
      publish();
    }
    if (event.type !== 'updated') return;
    if (event.action.type === 'fetch') read += 1;
    if (event.action.type === 'success' && event.action.manual !== true) finishedRead = read;
    for (const [field, answer] of answers) {
      if (event.action.type === 'success' && event.action.manual !== true && read > answer.afterRead) answers.delete(field);
      else if (event.action.type === 'error' || event.action.type === 'pause' || (event.action.type === 'fetch' && event.query.state.fetchStatus === 'paused')) answer.missing = true;
    }
    publish();
  });
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => revision,
    sent: (changes: SettingsChanges): Submission => ({ owner, fields: Object.keys(changes).filter((field) => field !== 'startedFrom'), afterRead: null }),
    outcomeOf: (submission: Submission | undefined): 'none' | 'unread' | 'confirmed' => {
      if (removed || submission?.owner !== owner || submission.afterRead === null) return 'none';
      return finishedRead > submission.afterRead ? 'confirmed' : 'unread';
    },
    answered: (ticket: Submission, kind: Answer['kind'], values: Partial<SettingsData['settings']> = {}) => {
      if (removed || ticket.owner !== owner) return;
      ticket.afterRead = read;
      for (const field of ticket.fields) {
        answers.set(field, {
          afterRead: read,
          kind,
          missing: false,
          values: Object.fromEntries(Object.entries(values).filter(([name]) => name === field)),
        });
      }
      publish();
    },
    effective: (cached: SettingsData['settings']) => {
      const saved = [...answers.values()].filter((answer) => answer.kind === 'stored');
      return { ...cached, ...Object.fromEntries(saved.flatMap((answer) => Object.entries(answer.values))) };
    },
    status: (fields?: readonly SettingsField[]) => {
      const selected = [...answers].filter(([field]) => fields === undefined || fields.some((name) => name === field));
      return {
        reading: selected.some(([, answer]) => !answer.missing),
        stored: selected.some(([, answer]) => answer.kind === 'stored'),
        unreadFields: selected.filter(([, answer]) => answer.kind === 'stored').map(([field]) => field),
        refusedFields: selected.filter(([, answer]) => answer.kind === 'refused').map(([field]) => field),
        savedUnread: selected.some(([, answer]) => answer.kind === 'stored' && answer.missing),
        refusedUnchecked: selected.some(([, answer]) => answer.kind === 'refused'),
      };
    },
  };
};

const clients = new WeakMap<QueryClient, WeakMap<object, ReturnType<typeof createAnswers>>>();

const savesOf = (fields?: readonly SettingsField[]): MutationFilters => ({
  mutationKey: actions.updateTenantSettings.mutationKey,
  predicate: ({ state: { variables } }) => fields === undefined || (typeof variables === 'object' && variables !== null && fields.some((field) => Object.hasOwn(variables, field))),
});

export const useWholeValueAnswers = (fields?: readonly SettingsField[]) => {
  const client = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const query = client.getQueryCache().find(actions.tenantSettings);
  if (query === undefined) throw new Error('The settings query is missing');
  let queries = clients.get(client);
  if (queries === undefined) { queries = new WeakMap(); clients.set(client, queries); }
  let answers = queries.get(query);
  if (answers === undefined) { answers = createAnswers(client); queries.set(query, answers); }
  useSyncExternalStore(answers.subscribe, answers.snapshot, answers.snapshot);
  const subscribeToSaves = useCallback((notify: () => void) => client.getMutationCache().subscribe(notifyManager.batchCalls(notify)), [client]);
  const hasPendingSave = () => client.isMutating(savesOf(fields)) > 0;
  const pending = useSyncExternalStore(subscribeToSaves, hasPendingSave, hasPendingSave);
  const status = answers.status(fields);
  return { answers, settings, status, pending, hasPendingSave, locked: pending || status.stored || status.refusedUnchecked };
};

export const useWholeValueSettings = (fields?: readonly SettingsField[]) => {
  const { answers, settings, locked } = useWholeValueAnswers(fields);
  return {
    locked,
    data: settings.data === undefined ? undefined : { ...settings.data, settings: answers.effective(settings.data.settings) },
    isSuccess: settings.isSuccess,
    isPending: settings.isPending,
    isError: settings.isError,
    error: settings.error,
    refetch: settings.refetch,
  };
};
