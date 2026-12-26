import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useWholeValueDraft } from './use-whole-value-draft.js';

const toEntered = (stored: string[]) => stored.join(' ');
const matches = (entered: string, stored: string[]) => entered.trim() === stored.join(' ');
const sameStored = (left: string[], right: string[]) => [...left].sort().join(' ') === [...right].sort().join(' ');

const renderDraft = (initial: string[]) => {
  const { result, rerender } = renderHook(({ stored }) => useWholeValueDraft({ stored, toEntered, matches, sameStored }), { initialProps: { stored: initial } });
  return {
    current: () => result.current,
    receive: (stored: string[]) => rerender({ stored }),
    enter: (entered: string) => act(() => result.current.enter(entered)),
    act: (action: (draft: typeof result.current) => void) => act(() => action(result.current)),
  };
};

describe('useWholeValueDraft', () => {
  it('follows the stored value while there is no edit', () => {
    const draft = renderDraft(['a']);
    draft.receive(['b']);
    expect(draft.current()).toMatchObject({ shown: 'b', edit: null, changedElsewhere: false });
  });

  it('keeps the edit and its starting point when another stored value arrives', () => {
    const draft = renderDraft(['a']);
    draft.enter('a x');
    draft.receive(['b']);
    draft.enter('a x y');
    draft.receive(['c']);
    expect(draft.current()).toMatchObject({ shown: 'a x y', edit: { entered: 'a x y', baseline: ['a'] }, changedElsewhere: true });
  });

  it('ends the draft when the edit is taken back', () => {
    const draft = renderDraft(['a']);
    draft.enter('a x');
    draft.receive(['b']);
    draft.enter('a');
    expect(draft.current()).toMatchObject({ shown: 'b', edit: null, changedElsewhere: false });
  });

  it('keeps text that differs only in form, sees no edit in it and follows the next stored value', () => {
    const draft = renderDraft(['a']);
    draft.enter('a ');
    expect(draft.current()).toMatchObject({ shown: 'a ', edit: null });
    draft.receive(['b']);
    expect(draft.current()).toMatchObject({ shown: 'b', edit: null });
  });

  it('moves the starting point when the stored value equals the draft', () => {
    const draft = renderDraft(['a']);
    draft.enter('b');
    draft.receive(['b']);
    expect(draft.current()).toMatchObject({ edit: null, changedElsewhere: false });
    draft.enter('b x');
    expect(draft.current().edit).toEqual({ entered: 'b x', baseline: ['b'] });
  });

  it('does not report a stored value that is the same for the comparison', () => {
    const draft = renderDraft(['a', 'b']);
    draft.enter('a');
    draft.receive(['b', 'a']);
    expect(draft.current()).toMatchObject({ changedElsewhere: false, edit: { baseline: ['a', 'b'] } });
  });

  it('shows the stored value on request and returns to the edit', () => {
    const draft = renderDraft(['a']);
    draft.enter('a x');
    draft.act((current) => current.showStored(true));
    expect(draft.current()).toMatchObject({ shown: 'a x', showingStored: false });
    draft.receive(['b']);
    expect(draft.current()).toMatchObject({ shown: 'b', showingStored: true });
    draft.act((current) => current.showStored(false));
    expect(draft.current()).toMatchObject({ shown: 'a x', showingStored: false });
  });

  it('settles a difference by dropping the edit or by starting it from the stored value', () => {
    const draft = renderDraft(['a']);
    draft.enter('a x');
    draft.receive(['b']);
    draft.act((current) => current.keepEdit());
    expect(draft.current()).toMatchObject({ changedElsewhere: false, edit: { entered: 'a x', baseline: ['b'] } });
    draft.receive(['c']);
    draft.act((current) => current.useStored());
    expect(draft.current()).toMatchObject({ shown: 'c', edit: null, changedElsewhere: false });
  });

  it('drops the invalid mark with the next input', () => {
    const draft = renderDraft(['a']);
    draft.enter('?');
    draft.act((current) => current.markInvalid());
    expect(draft.current().invalid).toBe(true);
    draft.enter('? x');
    expect(draft.current().invalid).toBe(false);
  });

  it('ends the submitted draft and keeps an edit entered after it', () => {
    const draft = renderDraft(['a']);
    draft.enter('b');
    draft.act(draft.current().clearSubmitted);
    expect(draft.current()).toMatchObject({ shown: 'a', edit: null });

    draft.enter('b');
    const { clearSubmitted } = draft.current();
    draft.enter('b x');
    draft.act(clearSubmitted);
    expect(draft.current().edit).toEqual({ entered: 'b x', baseline: ['a'] });
  });
});
