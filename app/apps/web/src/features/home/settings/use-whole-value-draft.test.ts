import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useWholeValueDraft } from './use-whole-value-draft.js';

const toEntered = (stored: string[]) => stored.join(' ');
const matches = (entered: string, stored: string[]) => entered.trim() === stored.join(' ');
const sameStored = (left: string[], right: string[]) => [...left].sort().join(' ') === [...right].sort().join(' ');

const renderDraft = (initial: string[]) => {
  const { result, rerender } = renderHook(({ stored, locked, answerUnread }) => useWholeValueDraft({ stored, locked, answerUnread, toEntered, matches, sameStored }), { initialProps: { stored: initial, locked: false, answerUnread: false } });
  let latest = { stored: initial, locked: false, answerUnread: false };
  const update = (change: Partial<typeof latest>) => {
    latest = { ...latest, ...change };
    rerender(latest);
  };
  return {
    current: () => result.current,
    receive: (stored: string[]) => update({ stored }),
    lock: (locked: boolean) => update({ locked, answerUnread: false }),
    awaitRead: () => update({ locked: true, answerUnread: true }),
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
    expect(draft.current()).toMatchObject({ shown: 'a x', showingStored: false });
    draft.act((current) => current.showStored(true));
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
    draft.act((current) => current.submission.stored());
    expect(draft.current()).toMatchObject({ shown: 'a', edit: null });

    draft.enter('b');
    const { submission } = draft.current();
    draft.enter('b x');
    draft.act(submission.outdated);
    expect(draft.current().refused).toBe(false);
    draft.act(submission.stored);
    expect(draft.current().edit).toEqual({ entered: 'b x', baseline: ['a'] });
  });
});

describe('useWholeValueDraft transitions from the starting value "a" and the edit "a x"', () => {
  type RenderedDraft = ReturnType<typeof renderDraft>;
  type Step = (draft: RenderedDraft) => void;

  const type: Step = (draft) => draft.enter('a x');
  const typeMore: Step = (draft) => draft.enter('a x y');
  const takeBack: Step = (draft) => draft.enter('a');
  const read = (...stored: string[]): Step => (draft) => draft.receive(stored);
  const markInvalid: Step = (draft) => draft.act((current) => current.markInvalid());
  const send: Step = (draft) => draft.act((current) => current.submission.sent());
  const succeed: Step = (draft) => draft.act((current) => current.submission.stored());
  const refuse: Step = (draft) => draft.act((current) => current.submission.outdated());
  const showStored: Step = (draft) => draft.act((current) => current.showStored(true));
  const backToEdit: Step = (draft) => draft.act((current) => current.showStored(false));
  const keep: Step = (draft) => draft.act((current) => current.keepEdit());
  const discard: Step = (draft) => draft.act((current) => current.useStored());

  const lock: Step = (draft) => draft.lock(true);
  const unlock: Step = (draft) => draft.lock(false);
  const awaitRead: Step = (draft) => draft.awaitRead();

  const noDraft: Step[] = [];
  const edited = [type];
  const invalid = [type, markInvalid];
  const refused = [type, send, refuse];
  const moved = [type, read('b')];
  const refusedAndMoved = [type, send, read('b'), refuse];
  const viewed = [...moved, showStored];
  const refusedAndViewed = [...refusedAndMoved, showStored];

  const quiet = { invalid: false, refused: false, changedElsewhere: false, showingStored: false };
  const untouched = (shown: string) => ({ ...quiet, shown, edit: null });
  const editing = (entered = 'a x', baseline = 'a') => ({ ...quiet, shown: entered, edit: { entered, baseline: [baseline] } });

  it.each([
    ['no draft', 'a read', noDraft, [read('b')], untouched('b')],
    ['no draft', 'an outcome of an older save', noDraft, [refuse, showStored, keep, markInvalid], untouched('a')],
    ['draft', 'taking back', edited, [takeBack], untouched('a')],
    ['draft', 'success', edited, [send, succeed], untouched('a')],
    ['draft', 'a refusal', edited, [send, refuse], { ...editing(), refused: true }],
    ['draft', 'a read of a newer value', edited, [read('b')], { ...editing(), changedElsewhere: true }],
    ['draft', 'a read of the edit itself', edited, [read('a x')], untouched('a x')],
    ['draft', 'a request to show a value that did not change', edited, [showStored, read('b')], { ...editing(), changedElsewhere: true }],
    ['invalid', 'typing', invalid, [typeMore], editing('a x y')],
    ['invalid', 'taking back and typing again', invalid, [takeBack, type], editing()],
    ['invalid', 'the end of the submitted draft', invalid, [succeed, type], editing()],
    ['invalid', 'a read of a newer value and of the starting value', invalid, [read('b'), read('a')], { ...editing(), invalid: true }],
    ['invalid', 'a read of the edit itself', invalid, [read('a x'), typeMore], editing('a x y', 'a x')],
    ['refused', 'typing', refused, [typeMore], { ...editing('a x y'), refused: true }],
    ['refused', 'taking back and typing again', refused, [takeBack, type], editing()],
    ['refused', 'the next submission', refused, [send], editing()],
    ['refused', 'a read of the edit itself and typing', refused, [read('a x'), typeMore], editing('a x y', 'a x')],
    ['refused after the edit was stored', 'typing', [type, send, read('a x'), refuse], [typeMore], editing('a x y', 'a x')],
    ['refused, stored value moved', 'typing', refusedAndMoved, [typeMore], { ...editing('a x y'), refused: true, changedElsewhere: true }],
    ['refused, stored value moved', 'taking back and typing again', refusedAndMoved, [takeBack, type], editing('a x', 'b')],
    ['refused, stored value moved', 'a read of the starting value', refusedAndMoved, [read('a')], { ...editing(), refused: true }],
    ['refused, stored value moved', 'a read of the starting value and the next submission', refusedAndMoved, [read('a'), send], editing()],
    ['refused, stored value moved', 'a read of the starting value, taking back and typing again', refusedAndMoved, [read('a'), takeBack, type], editing()],
    ['refused, stored value moved', 'a read of the starting value and of the edit itself, then typing', refusedAndMoved, [read('a'), read('a x'), typeMore], editing('a x y', 'a x')],
    ['refused, stored value back at the start before the first read', 'any number of reads', refused, [read('a'), read('a')], { ...editing(), refused: true }],
    ['refused, stored value back at the start before the first read', 'a read of a newer value', refused, [read('a'), read('b')], { ...editing(), refused: true, changedElsewhere: true }],
    ['refused', 'an invalid submission and typing', refused, [markInvalid, typeMore], { ...editing('a x y'), refused: true }],
    ['refused, stored value moved', 'a read of the edit itself', refusedAndMoved, [read('a x')], untouched('a x')],
    ['refused, stored value moved', 'keep', refusedAndMoved, [keep], editing('a x', 'b')],
    ['refused, stored value moved', 'discard and typing again', refusedAndMoved, [discard, type], editing('a x', 'b')],
    ['showing stored', 'going back', viewed, [backToEdit], { ...editing(), changedElsewhere: true }],
    ['showing stored', 'another newer value', viewed, [read('c')], { ...editing(), shown: 'c', changedElsewhere: true, showingStored: true }],
    ['showing stored', 'a refusal', viewed, [refuse], { ...editing(), refused: true, changedElsewhere: true }],
    ['showing stored', 'success, typing and a newer value', viewed, [succeed, type, read('c')], { ...editing('a x', 'b'), changedElsewhere: true }],
    ['showing stored', 'the starting value and a newer value', viewed, [read('a'), read('c')], { ...editing(), changedElsewhere: true }],
    ['showing stored', 'the edit itself, typing and a newer value', viewed, [read('a x'), typeMore, read('c')], { ...editing('a x y', 'a x'), changedElsewhere: true }],
    ['showing stored', 'taking back, typing and a newer value', viewed, [takeBack, type, read('c')], { ...editing('a x', 'b'), changedElsewhere: true }],
    ['showing stored', 'keep and a newer value', viewed, [keep, read('c')], { ...editing('a x', 'b'), changedElsewhere: true }],
    ['locked', 'a read of the edit itself', [type, lock], [read('a x')], editing()],
    ['locked', 'a read of the edit itself, a refusal and a read of a newer value', [type, lock, send], [read('a x'), refuse, read('b'), unlock], { ...editing(), refused: true, changedElsewhere: true }],
    ['locked', 'a read of the edit itself, a refusal and the same read after it', [type, lock, send], [read('a x'), refuse, unlock], untouched('a x')],
    ['locked', 'a read of the edit itself and success', [type, lock, send], [read('a x'), succeed, unlock], untouched('a x')],
    ['locked by another copy', 'an unread value equal to the edit and a read of a newer value', [type, lock], [read('a x'), read('b'), unlock], { ...editing(), changedElsewhere: true }],
    ['locked by another copy', 'an unread value equal to the edit and a read of the starting value', [type, lock], [read('a x'), read('a'), unlock], editing()],
    ['not sent', 'the refusal of another field', [type, takeBack, lock, send], [refuse, awaitRead], untouched('a')],
    ['refused, stored value moved', 'an unread answer', refusedAndMoved, [awaitRead], { ...editing(), refused: true }],
    ['refused, stored value moved', 'an unread answer and a read', refusedAndMoved, [awaitRead, unlock], { ...editing(), refused: true, changedElsewhere: true }],
    ['showing stored', 'an unread answer', viewed, [awaitRead], editing()],
    ['showing stored', 'an unread answer and a read', viewed, [awaitRead, unlock], { ...editing(), shown: 'b', changedElsewhere: true, showingStored: true }],
    ['locked, showing stored', 'the starting value and a newer value', [...viewed, lock], [read('a')], editing()],
    ['refused, showing stored', 'discard, typing and a newer value', refusedAndViewed, [discard, type, read('c')], { ...editing('a x', 'b'), changedElsewhere: true }],
  ])('%s: %s', (_state, _event, reach, events, expected) => {
    const draft = renderDraft(['a']);
    [...reach, ...events].forEach((step) => step(draft));
    expect(draft.current()).toMatchObject(expected);
  });
});
