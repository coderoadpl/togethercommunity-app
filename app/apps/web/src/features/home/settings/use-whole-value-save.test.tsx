import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';

import { tenantSettingsOutputSchema } from '#core/contract/index.js';

import { actions } from '../../../api.js';
import { server } from '../../../test/server.js';
import { useWholeValueDraft } from './use-whole-value-draft.js';
import { useWholeValueSave } from './use-whole-value-save.js';

const settingsWith = (name: string) => ({
  settings: { name, socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, supportUrl: `https://${name}.example.test/help` },
});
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
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => {
    const draft = useWholeValueDraft({ stored: 'read', toEntered: (stored: string) => stored, matches: sameText, sameStored: sameText });
    return { draft, save: useWholeValueSave({ editOpen: draft.edit !== null, clearSubmitted: draft.clearSubmitted }) };
  }, { wrapper });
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
