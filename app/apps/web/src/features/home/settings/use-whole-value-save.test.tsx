import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { tenantSettingsOutputSchema } from '#core/contract/index.js';

import { actions } from '../../../api.js';
import { server } from '../../../test/server.js';
import { useWholeValueDraft } from './use-whole-value-draft.js';
import { useWholeValueSave } from './use-whole-value-save.js';

const settingsWith = (name: string) => ({
  settings: { name, socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, supportUrl: `https://${name}.example.test/help` },
});
const withClient = (client: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const sameText = (left: string, right: string) => left === right;

it('writes only the saved field and keeps an edit entered while the save was running', async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<undefined>((resolve) => { answer = () => resolve(undefined); });
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unavailable' } }, { status: 500 })),
    http.post('/api/tenant/settings', async () => {
      await held;
      return HttpResponse.json({ ok: true, data: settingsWith('saved') });
    }),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cached = tenantSettingsOutputSchema.parse(settingsWith('read'));
  queryClient.setQueryData(actions.tenantSettings.queryKey, { ...cached, personalisationMaxBytes: 1024 });
  const { result } = renderHook(() => {
    const draft = useWholeValueDraft({ stored: 'read', toEntered: (stored: string) => stored, matches: sameText, sameStored: sameText });
    return { draft, save: useWholeValueSave({ submission: draft.submission }) };
  }, { wrapper: withClient(queryClient) });
  act(() => result.current.draft.enter('saved'));
  act(() => result.current.save.submit({ name: 'saved' }));
  await waitFor(() => expect(result.current.save.saving).toBe(true));
  act(() => result.current.draft.enter('second edit'));
  answer();
  await waitFor(() => expect(result.current.save.saved).toBe(true));
  expect(result.current.draft.edit).toEqual({ entered: 'second edit', baseline: 'read' });
  expect(queryClient.getQueryData(actions.tenantSettings.queryKey))
    .toMatchObject({ settings: { name: 'saved', supportUrl: cached.settings.supportUrl }, personalisationMaxBytes: 1024 });
});

describe('useWholeValueSave outcomes', () => {
  const outdatedCopy = { code: 'conflict', message: 'changed', details: { reason: 'outdated_copy' } };
  const otherConflict = { code: 'conflict', message: 'The carrier connection changed' };
  const otherReason = { ...otherConflict, details: { reason: 'configuration_changed' } };
  const refusedInput = { code: 'validation', message: 'refused' };

  const saveOnce = async ({ error, readDuringSave, readsFailAfter }: { error: object | null; readDuringSave: boolean; readsFailAfter: boolean }) => {
    let stored = 'read';
    let readsFail = false;
    let answer: () => void = () => undefined;
    const held = new Promise<undefined>((resolve) => { answer = () => resolve(undefined); });
    server.use(
      http.get('/api/tenant/settings', () => readsFail
        ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unavailable' } }, { status: 500 })
        : HttpResponse.json({ ok: true, data: settingsWith(stored) })),
      http.post('/api/tenant/settings', async () => {
        await held;
        return error === null ? HttpResponse.json({ ok: true, data: settingsWith('saved') }) : HttpResponse.json({ ok: false, error }, { status: 409 });
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const submission = { sent: vi.fn(), stored: vi.fn(), outdated: vi.fn() };
    const { result } = renderHook(() => useWholeValueSave({ submission }), { wrapper: withClient(queryClient) });
    const cachedName = () => queryClient.getQueryData<ReturnType<typeof settingsWith>>(actions.tenantSettings.queryKey)?.settings.name;
    const read = () => act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
    await waitFor(() => expect(cachedName()).toBe('read'));
    act(() => result.current.submit({ name: 'saved' }));
    await waitFor(() => expect(result.current.saving).toBe(true));
    expect(submission.sent).toHaveBeenCalledOnce();
    if (readDuringSave) await read();
    stored = 'later';
    readsFail = readsFailAfter;
    answer();
    await waitFor(() => expect(result.current.saving).toBe(false));
    return {
      result, submission, cachedName, read,
      setReadsFail: (fail: boolean) => { readsFail = fail; },
    };
  };

  const success = { error: null, saved: true, savedUnread: false, errorShown: false, ended: 1, refused: 0 };
  const failure = { saved: false, savedUnread: false, errorShown: true, ended: 0, refused: 0 };
  const refusal = { ...failure, error: outdatedCopy, errorShown: false, refused: 1 };

  it.each([
    ['success, then a read', { ...success, readDuringSave: false, readsFailAfter: false, cached: 'later' }],
    ['success without any later read', { ...success, readDuringSave: false, readsFailAfter: true, cached: 'saved' }],
    ['success with a read during and after the save', { ...success, readDuringSave: true, readsFailAfter: false, cached: 'later' }],
    ['success with a read during the save only', { ...success, saved: false, savedUnread: true, readDuringSave: true, readsFailAfter: true, cached: 'read' }],
    ['an outdated copy, then a read', { ...refusal, readDuringSave: false, readsFailAfter: false, cached: 'later' }],
    ['an outdated copy without a later read', { ...refusal, readDuringSave: false, readsFailAfter: true, cached: 'read' }],
    ['a conflict without a reason', { ...failure, error: otherConflict, readDuringSave: false, readsFailAfter: false, cached: 'later' }],
    ['a conflict with another reason', { ...failure, error: otherReason, readDuringSave: false, readsFailAfter: false, cached: 'later' }],
    ['another error', { ...failure, error: refusedInput, readDuringSave: false, readsFailAfter: false, cached: 'read' }],
  ])('%s', async (_outcome, { cached, saved, savedUnread, errorShown, ended, refused, ...conditions }) => {
    const { result, submission, cachedName } = await saveOnce(conditions);
    expect(result.current).toMatchObject({ saved, savedUnread });
    expect(result.current.error !== null).toBe(errorShown);
    expect(submission.stored).toHaveBeenCalledTimes(ended);
    expect(submission.outdated).toHaveBeenCalledTimes(refused);
    expect(cachedName()).toBe(cached);
  });

  it('does not repeat the unread notice when a later read succeeds and the one after it fails', async () => {
    const { result, read, setReadsFail } = await saveOnce({ error: null, readDuringSave: true, readsFailAfter: true });
    expect(result.current.savedUnread).toBe(true);
    setReadsFail(false);
    act(() => result.current.readAgain());
    await waitFor(() => expect(result.current).toMatchObject({ saved: true, savedUnread: false }));
    setReadsFail(true);
    await read();
    expect(result.current.savedUnread).toBe(false);
  });
});
