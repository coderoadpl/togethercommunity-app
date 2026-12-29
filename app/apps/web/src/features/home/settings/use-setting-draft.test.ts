import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { sameTrimmedText, useSettingDraft } from './use-setting-draft.js';

const renderDraft = <Value>(initial: Value, same: (left: Value, right: Value) => boolean) => {
  const { result, rerender } = renderHook(({ stored }) => useSettingDraft(stored, same), { initialProps: { stored: initial } });
  return {
    receive: (stored: Value) => rerender({ stored }),
    edit: (value: Value) => act(() => result.current.edit(value)),
    discard: () => act(() => result.current.discard()),
    shown: () => ({ value: result.current.value, edited: result.current.edited }),
  };
};

const renderTextDraft = () => renderDraft<string>('A', sameTrimmedText);

describe('useSettingDraft', () => {
  it('keeps the baseline of an active edit through later keystrokes and newer stored values', () => {
    const draft = renderTextDraft();
    draft.edit('AX');
    draft.receive('B');
    draft.edit('AXY');
    draft.receive('C');
    expect(draft.shown()).toEqual({ value: 'AXY', edited: true });

    draft.edit('A');
    expect(draft.shown()).toEqual({ value: 'C', edited: false });
  });

  it('starts the next edit from the stored value of that moment', () => {
    const draft = renderTextDraft();
    draft.edit('AX');
    draft.receive('B');
    draft.edit('A');

    draft.edit('A');
    expect(draft.shown()).toEqual({ value: 'A', edited: true });
    draft.edit('B');
    expect(draft.shown()).toEqual({ value: 'B', edited: false });
  });

  it.each([
    ['arrives', (draft: ReturnType<typeof renderTextDraft>) => { draft.edit('B'); draft.receive('B'); }],
    ['is typed', (draft: ReturnType<typeof renderTextDraft>) => { draft.edit('AX'); draft.receive('B'); draft.edit('B'); }],
  ])('ends an edit when the same stored value %s', (_label, confirm) => {
    const draft = renderTextDraft();
    confirm(draft);
    expect(draft.shown()).toEqual({ value: 'B', edited: false });
    draft.receive('A');
    expect(draft.shown()).toEqual({ value: 'A', edited: false });
  });

  it('shows the raw text of an ended edit until the stored value moves', () => {
    const draft = renderTextDraft();
    draft.edit('A ');
    draft.receive('A');
    expect(draft.shown()).toEqual({ value: 'A ', edited: false });
    draft.edit('A B ');
    draft.receive('A B');
    expect(draft.shown()).toEqual({ value: 'A B ', edited: false });
    draft.receive('C');
    expect(draft.shown()).toEqual({ value: 'C', edited: false });
  });

  it('shows a choice that is not sent yet, although it counts as no edit', () => {
    const sameSentFields = (left: { rate: number; kind: string }, right: { rate: number; kind: string }) => left.rate === right.rate;
    const draft = renderDraft({ rate: 23, kind: '' }, sameSentFields);
    draft.edit({ rate: 23, kind: 'other' });
    draft.receive({ rate: 23, kind: '' });
    expect(draft.shown()).toEqual({ value: { rate: 23, kind: 'other' }, edited: false });
    draft.receive({ rate: 8, kind: '' });
    expect(draft.shown()).toEqual({ value: { rate: 8, kind: '' }, edited: false });
  });

  it('shows the stored value after a discard, also when it differs from the draft', () => {
    const draft = renderTextDraft();
    draft.edit('B');
    draft.receive('normalized B');
    draft.discard();
    expect(draft.shown()).toEqual({ value: 'normalized B', edited: false });
  });
});
