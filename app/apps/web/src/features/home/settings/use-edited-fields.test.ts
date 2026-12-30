import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useEditedFields } from './use-edited-fields.js';

type Fields = { title: string; links: string[] };

const stored: Fields = { title: 'Academy', links: ['https://example.org/a'] };
const toUpdate = (fields: Fields) => ({ title: fields.title.trim() || null, links: fields.links });

const renderFields = () => {
  const { result, rerender } = renderHook(
    (props: { stored: Fields; saving: boolean }) => useEditedFields(props.stored, toUpdate, props.saving),
    { initialProps: { stored, saving: false } },
  );
  return {
    result,
    edit: (fields: Partial<Fields>) => act(() => result.current.edit(fields)),
    receive: (patch: Partial<Fields>, saving = false) => rerender({ stored: { ...stored, ...patch }, saving }),
  };
};

describe('useEditedFields', () => {
  it('compares an edit with the value stored when the edit began', () => {
    const { result, edit, receive } = renderFields();
    edit({ title: 'Workshop' });
    receive({ title: 'Studio' });
    expect(result.current.value.title).toBe('Workshop');

    edit({ title: 'Academy' });
    edit({ links: [] });

    expect(result.current.value).toEqual({ title: 'Studio', links: [] });
    expect(result.current.edited).toEqual({ links: [] });
  });

  it('ends an edit confirmed by a newer stored value, also when only the trimmed text is equal', () => {
    for (const title of ['Workshop', 'Workshop ']) {
      const { result, edit, receive } = renderFields();
      edit({ title });
      receive({ title: 'Workshop' });
      expect(result.current.value.title).toBe(title);
      expect(result.current.edited).toEqual({});

      receive({ title: 'Studio' });

      expect(result.current.value.title).toBe('Studio');
      expect(result.current.edited).toEqual({});
    }
  });

  it('keeps a trailing space while the person is still typing', () => {
    const { result, edit, receive } = renderFields();
    edit({ title: 'Academy ' });
    expect(result.current).toMatchObject({ value: { title: 'Academy ' }, edited: {} });
    edit({ title: 'Academy o' });
    receive({ title: 'Studio' });
    edit({ title: 'Academy ' });
    expect(result.current).toMatchObject({ value: { title: 'Academy ' }, edited: {} });
    edit({ title: 'Academy of' });
    expect(result.current.edited).toEqual({ title: 'Academy of' });

    edit({ title: 'Studio ' });
    expect(result.current).toMatchObject({ value: { title: 'Studio ' }, edited: {} });
  });

  it('does not count a field passed with its shown value as edited', () => {
    const { result, edit, receive } = renderFields();
    edit({ ...stored, links: [] });

    receive({ title: 'Studio' });

    expect(result.current.value).toEqual({ title: 'Studio', links: [] });
  });

  it('keeps what was typed while a save was running and drops what was saved', () => {
    const { result, edit, receive } = renderFields();
    edit({ title: 'Workshop', links: [] });
    const { clearSubmitted } = result.current;
    receive({}, true);
    edit({ title: 'Academy' });

    receive({ title: 'Workshop', links: [] }, true);
    act(() => clearSubmitted());
    receive({ title: 'Workshop', links: ['https://example.org/b'] });

    expect(result.current.value).toEqual({ title: 'Academy', links: ['https://example.org/b'] });
    expect(result.current.edited).toEqual({ title: 'Academy' });
  });

  it('keeps an edit whose save failed', () => {
    const { result, edit, receive } = renderFields();
    edit({ title: 'Workshop' });
    receive({}, true);
    receive({ links: [] });

    expect(result.current.value).toEqual({ title: 'Workshop', links: [] });
    expect(result.current.edited).toEqual({ title: 'Workshop' });
  });
});
