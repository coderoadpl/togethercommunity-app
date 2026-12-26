import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

afterEach(() => onlineManager.setOnline(true));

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
  await waitFor(() => expect(result.current.save.savedUnread).toBe(true));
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
    ['success without any later read', { ...success, saved: false, savedUnread: true, readDuringSave: false, readsFailAfter: true, cached: 'saved' }],
    ['success with a read during and after the save', { ...success, readDuringSave: true, readsFailAfter: false, cached: 'later' }],
    ['success with a read during the save only', { ...success, saved: false, savedUnread: true, readDuringSave: true, readsFailAfter: true, cached: 'saved' }],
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

describe('useWholeValueSave until the settings are read after a successful save', () => {
  const heldPromise = () => {
    let release: () => void = () => undefined;
    const promise = new Promise<undefined>((resolve) => { release = () => resolve(undefined); });
    return { promise, release };
  };

  const openSave = async (retry = 0) => {
    let stored = 'read';
    let readsFail = false;
    let beforeReading = Promise.resolve(undefined);
    let reads = 0;
    const answer = heldPromise();
    server.use(
      http.get('/api/tenant/settings', async () => {
        reads += 1;
        const settings = settingsWith(stored);
        await beforeReading;
        return readsFail
          ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unavailable' } }, { status: 500 })
          : HttpResponse.json({ ok: true, data: settings });
      }),
      http.post('/api/tenant/settings', async () => {
        await answer.promise;
        stored = 'saved';
        return HttpResponse.json({ ok: true, data: settingsWith(stored) });
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } });
    const submission = { sent: vi.fn(), stored: vi.fn(), outdated: vi.fn() };
    const { result } = renderHook(
      () => ({ save: useWholeValueSave({ submission }), settings: useQuery(actions.tenantSettings).data?.settings }),
      { wrapper: withClient(queryClient) },
    );
    const cachedName = () => queryClient.getQueryData<ReturnType<typeof settingsWith>>(actions.tenantSettings.queryKey)?.settings.name;
    await waitFor(() => expect(cachedName()).toBe('read'));
    act(() => result.current.save.submit({ name: 'saved' }));
    await waitFor(() => expect(result.current.save.saving).toBe(true));
    const readsBefore = reads;
    return {
      current: () => result.current.save,
      cachedName,
      reads: () => reads - readsBefore,
      holdReads: () => {
        const held = heldPromise();
        beforeReading = held.promise;
        return held.release;
      },
      failReads: (fail: boolean) => { readsFail = fail; },
      answer: async () => {
        answer.release();
        await waitFor(() => expect(submission.stored).toHaveBeenCalledOnce());
      },
      setOnline: (online: boolean) => act(() => onlineManager.setOnline(online)),
      refreshElsewhere: () => act(() => { void queryClient.invalidateQueries(actions.tenantSettingsInvalidates()); }),
      cancelRead: () => act(() => queryClient.cancelQueries(actions.tenantSettingsInvalidates())),
      writeAnotherField: async () => {
        const supportUrl = 'https://written.example.test/help';
        act(() => {
          queryClient.setQueryData<ReturnType<typeof settingsWith>>(actions.tenantSettings.queryKey, (cached) =>
            cached === undefined ? undefined : { ...cached, settings: { ...cached.settings, supportUrl } });
        });
        await waitFor(() => expect(result.current.settings?.supportUrl).toBe(supportUrl));
      },
    };
  };
  type OpenedSave = Awaited<ReturnType<typeof openSave>>;

  const reading = { saving: true, saved: false, savedUnread: false };
  const unread = { saving: false, saved: false, savedUnread: true };
  const confirmed = { saving: false, saved: true, savedUnread: false };

  const failedRead = async (save: OpenedSave) => {
    save.failReads(true);
    await save.answer();
    await waitFor(() => expect(save.current()).toMatchObject(unread));
  };
  const heldRead = async (save: OpenedSave) => {
    const release = save.holdReads();
    await save.answer();
    await waitFor(() => expect(save.reads()).toBe(1));
    return release;
  };

  it.each<[string, typeof reading, (save: OpenedSave) => Promise<void>]>([
    ['a running read', reading, async (save) => { await heldRead(save); }],
    ['a finished read', confirmed, async (save) => { (await heldRead(save))(); }],
    ['a failed read', unread, failedRead],
    ['a paused read', unread, async (save) => {
      save.setOnline(false);
      await save.answer();
    }],
    ['a paused read after a read of the old value during the save', unread, async (save) => {
      save.refreshElsewhere();
      await waitFor(() => expect(save.reads()).toBe(1));
      save.setOnline(false);
      await save.answer();
    }],
    ['a paused read that continues', confirmed, async (save) => {
      save.setOnline(false);
      await save.answer();
      await waitFor(() => expect(save.current()).toMatchObject(unread));
      save.setOnline(true);
    }],
    ['a cancelled read', unread, async (save) => {
      await heldRead(save);
      await save.cancelRead();
    }],
    ['a read replaced by the refresh of another panel', reading, async (save) => {
      await heldRead(save);
      save.refreshElsewhere();
      await waitFor(() => expect(save.reads()).toBe(2));
    }],
    ['a replacing read that finishes', confirmed, async (save) => {
      const release = await heldRead(save);
      save.refreshElsewhere();
      release();
    }],
    ['a partial cache write by another panel during the read', reading, async (save) => {
      await heldRead(save);
      await save.writeAnotherField();
    }],
    ['a partial cache write by another panel after a failed read', unread, async (save) => {
      await failedRead(save);
      await save.writeAnotherField();
    }],
    ['a partial cache write by another panel after a read during the save and a failed read', unread, async (save) => {
      save.refreshElsewhere();
      await waitFor(() => expect(save.reads()).toBe(1));
      await failedRead(save);
      await save.writeAnotherField();
    }],
    ['a running second read after a failed one', unread, async (save) => {
      await failedRead(save);
      save.holdReads();
      act(() => save.current().readAgain());
      await waitFor(() => expect(save.reads()).toBe(2));
    }],
    ['a finished second read after a failed one', confirmed, async (save) => {
      await failedRead(save);
      save.failReads(false);
      act(() => save.current().readAgain());
    }],
  ])('%s', async (_read, expected, reach) => {
    const save = await openSave();
    await reach(save);
    await waitFor(() => expect(save.current()).toMatchObject(expected));
    expect(save.cachedName()).toBe('saved');
  });

  it('is unread when the connection is lost between two attempts of the read', async () => {
    const save = await openSave(1);
    const release = await heldRead(save);
    save.failReads(true);
    save.setOnline(false);
    release();
    await waitFor(() => expect(save.current()).toMatchObject(unread));
    save.failReads(false);
    save.setOnline(true);
    await waitFor(() => expect(save.current()).toMatchObject(confirmed));
  });

  it('is not confirmed by a read that started before the answer', async () => {
    const save = await openSave();
    const releaseEarlier = save.holdReads();
    save.refreshElsewhere();
    await waitFor(() => expect(save.reads()).toBe(1));
    save.holdReads();
    await save.answer();
    await waitFor(() => expect(save.reads()).toBe(2));
    releaseEarlier();
    await save.cancelRead();
    await waitFor(() => expect(save.current()).toMatchObject(unread));
    expect(save.cachedName()).toBe('saved');
  });

  it('reads the settings once after a save', async () => {
    const save = await openSave();
    await save.answer();
    await waitFor(() => expect(save.current()).toMatchObject(confirmed));
    expect(save.reads()).toBe(1);
  });
});
