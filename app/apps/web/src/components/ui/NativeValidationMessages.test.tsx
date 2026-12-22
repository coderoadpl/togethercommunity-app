import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en.js';
import { LanguageProvider, useLanguage } from '../../i18n/index.js';
import { pl } from '../../i18n/pl.js';
import { languagePreference } from '../../theme-mode.js';
import { NativeValidationMessages } from './NativeValidationMessages.js';

interface HarnessProps {
  onSubmit: () => void;
  onReady?: (correct: (value: string) => void) => void;
  type?: string;
  max?: string;
  noValidate?: boolean;
  featureMessage?: string;
  submitButton?: boolean;
}

const Harness = ({ onSubmit, onReady, type = 'text', max, noValidate = false, featureMessage, submitButton = true }: HarnessProps) => {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const { setLanguage } = useLanguage();
  useEffect(() => onReady?.(setValue), [onReady]);
  useEffect(() => {
    if (featureMessage !== undefined) inputRef.current?.setCustomValidity(featureMessage);
  }, [featureMessage]);
  return (
    <form noValidate={noValidate} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <label htmlFor="field">Field</label>
      <input id="field" ref={inputRef} type={type} max={max} required value={value} onChange={(event) => setValue(event.target.value)} />
      {submitButton ? <button type="submit">Send</button> : null}
      <button type="button" onClick={() => setLanguage('pl')}>Polish</button>
    </form>
  );
};

const renderHarness = (props: Omit<HarnessProps, 'onSubmit'> = {}) => {
  const onSubmit = vi.fn();
  const view = render(<LanguageProvider><NativeValidationMessages /><Harness onSubmit={onSubmit} {...props} /></LanguageProvider>);
  const input = screen.getByLabelText('Field');
  if (!(input instanceof HTMLInputElement)) throw new Error('Expected an input');
  return { ...view, input, onSubmit, user: userEvent.setup() };
};

const send = () => screen.getByRole('button', { name: 'Send' });

describe('NativeValidationMessages', () => {
  beforeEach(() => {
    languagePreference.save('en');
  });

  it('sets the app-language message on a blocked submit and clears it when the user fixes the field', async () => {
    const { input, onSubmit, user } = renderHarness();

    await user.click(send());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.validity.valueMissing).toBe(true);
    expect(input.validationMessage).toBe(en.common.requiredField);

    await user.type(input, 'fixed');

    expect(input.validity.customError).toBe(false);
    expect(input.validity.valid).toBe(true);
    await user.click(send());
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('follows the failing constraint while the user edits', async () => {
    const { input, user } = renderHarness({ type: 'email' });

    await user.click(send());
    expect(input.validationMessage).toBe(en.common.requiredField);

    await user.type(input, 'name');
    expect(input.validity.typeMismatch).toBe(true);
    expect(input.validationMessage).toBe(en.nativeValidation.email);
  });

  it('switches the message when the app language changes', async () => {
    const { input, user } = renderHarness();

    await user.click(send());
    expect(input.validationMessage).toBe(en.common.requiredField);

    await user.click(screen.getByRole('button', { name: 'Polish' }));
    expect(input.validationMessage).toBe(pl.common.requiredField);
  });

  it('formats a limit for the app language and reformats it when the language changes', async () => {
    const { input, user } = renderHarness({ type: 'date', max: '2027-03-22' });

    fireEvent.change(input, { target: { value: '2027-03-23' } });
    await user.click(send());
    expect(input.validity.rangeOverflow).toBe(true);
    expect(input.validationMessage).toBe('The value must be 22 Mar 2027 or earlier.');

    await user.click(screen.getByRole('button', { name: 'Polish' }));
    const polishLimit = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2027-03-22'));
    expect(input.validationMessage).toBe(pl.nativeValidation.dateOverflow({ max: polishLimit }));
  });

  it.each([
    { trigger: 'a submit click', submitButton: true, submit: async (user: ReturnType<typeof userEvent.setup>) => user.click(send()) },
    {
      trigger: 'Enter in a form without a submit button',
      submitButton: false,
      submit: () => {
        const field = screen.getByLabelText('Field');
        fireEvent.keyDown(field, { key: 'Enter' });
        act(() => field.closest('form')?.requestSubmit());
      },
    },
  ])('does not block $trigger after a programmatic correction', async ({ submitButton, submit }) => {
    let correct: (value: string) => void = () => undefined;
    const { input, onSubmit, user } = renderHarness({ submitButton, onReady: (setter) => { correct = setter; } });

    await submit(user);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.validationMessage).toBe(en.common.requiredField);

    act(() => correct('filled by the app'));
    expect(input.validity.valueMissing).toBe(false);
    expect(input.validity.customError).toBe(true);

    await submit(user);

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(input.validity.valid).toBe(true);
  });

  it('keeps a custom validity message set by feature code', async () => {
    const { input, onSubmit, user } = renderHarness({ featureMessage: 'Feature message' });

    await user.click(send());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.validationMessage).toBe('Feature message');
  });

  it('hands a field over when feature code replaces the message', async () => {
    const { input, user } = renderHarness();

    await user.click(send());
    input.setCustomValidity('Already taken');
    await user.type(input, 'a');
    await user.click(send());

    expect(input.validationMessage).toBe('Already taken');
  });

  it('leaves noValidate forms alone', async () => {
    const { input, onSubmit, user } = renderHarness({ noValidate: true });

    await user.click(send());
    expect(onSubmit).toHaveBeenCalledOnce();

    input.reportValidity();
    expect(input.validity.valueMissing).toBe(true);
    expect(input.validity.customError).toBe(false);
  });

  it('removes its messages and listeners on unmount', async () => {
    const onSubmit = vi.fn();
    const tree = (mounted: boolean) => <LanguageProvider>{mounted ? <NativeValidationMessages /> : null}<Harness onSubmit={onSubmit} /></LanguageProvider>;
    const { rerender } = render(tree(true));
    const input = screen.getByLabelText('Field');
    if (!(input instanceof HTMLInputElement)) throw new Error('Expected an input');
    const user = userEvent.setup();

    await user.click(send());
    expect(input.validity.customError).toBe(true);

    rerender(tree(false));
    expect(input.validity.customError).toBe(false);

    await user.click(send());
    expect(input.validity.customError).toBe(false);
  });
});
