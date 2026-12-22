import { describe, expect, it } from 'vitest';

import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import { nativeValidationMessage, type ValidatedControl, type ValidityFlags } from './native-validation.js';

const valid: ValidityFlags = {
  badInput: false,
  valueMissing: false,
  typeMismatch: false,
  patternMismatch: false,
  tooLong: false,
  tooShort: false,
  rangeUnderflow: false,
  rangeOverflow: false,
  stepMismatch: false,
};

const control = (flags: Partial<ValidityFlags>, attributes: Partial<Omit<ValidatedControl, 'validity'>> = {}): ValidatedControl => ({
  validity: { ...valid, ...flags },
  type: 'text',
  value: '',
  minLength: -1,
  maxLength: -1,
  min: '',
  max: '',
  step: '',
  title: '',
  ...attributes,
});

describe('nativeValidationMessage', () => {
  it('returns null when no native constraint fails', () => {
    expect(nativeValidationMessage(control({}), en)).toBeNull();
  });

  it('interpolates limits into English messages', () => {
    expect(nativeValidationMessage(control({ valueMissing: true }), en)).toBe('This field is required');
    expect(nativeValidationMessage(control({ typeMismatch: true }, { type: 'email' }), en)).toBe('Enter a valid email address.');
    expect(nativeValidationMessage(control({ tooShort: true }, { minLength: 3, value: 'a' }), en)).toBe('Enter at least 3 characters (currently 1).');
    expect(nativeValidationMessage(control({ tooLong: true }, { maxLength: 1, value: 'ab' }), en)).toBe('Enter at most 1 character (currently 2).');
    expect(nativeValidationMessage(control({ rangeUnderflow: true }, { type: 'number', min: '5', value: '2' }), en)).toBe('Enter a value of 5 or more.');
    expect(nativeValidationMessage(control({ stepMismatch: true }, { type: 'number', step: '0.5', min: '0.25', value: '1' }), en)).toBe(
      'Enter a valid value. The two nearest valid values are 0.75 and 1.25.',
    );
  });

  describe.each([{ language: 'en', t: en }, { language: 'pl', t: pl }] as const)('$language', ({ t }) => {
    it.each([
      { name: 'a required text field', flags: { valueMissing: true }, attributes: {}, expected: t.common.requiredField },
      { name: 'a required checkbox', flags: { valueMissing: true }, attributes: { type: 'checkbox' }, expected: t.nativeValidation.requiredCheckbox },
      { name: 'a required radio group', flags: { valueMissing: true }, attributes: { type: 'radio' }, expected: t.nativeValidation.requiredOption },
      { name: 'a required select', flags: { valueMissing: true }, attributes: { type: 'select-one' }, expected: t.nativeValidation.requiredOption },
      { name: 'a required file', flags: { valueMissing: true }, attributes: { type: 'file' }, expected: t.nativeValidation.requiredFile },
      { name: 'an invalid email', flags: { typeMismatch: true }, attributes: { type: 'email' }, expected: t.nativeValidation.email },
      { name: 'an invalid URL', flags: { typeMismatch: true }, attributes: { type: 'url' }, expected: t.nativeValidation.url },
      { name: 'a pattern without a hint', flags: { patternMismatch: true }, attributes: {}, expected: t.nativeValidation.pattern },
      {
        name: 'a pattern with a title hint',
        flags: { patternMismatch: true },
        attributes: { title: ' Lowercase letters only ' },
        expected: t.nativeValidation.patternWithHint({ hint: 'Lowercase letters only' }),
      },
      { name: 'a short value', flags: { tooShort: true }, attributes: { minLength: 5, value: 'ab' }, expected: t.nativeValidation.tooShort({ min: 5, length: 2 }) },
      { name: 'a long value', flags: { tooLong: true }, attributes: { maxLength: 2, value: 'abc' }, expected: t.nativeValidation.tooLong({ max: 2, length: 3 }) },
      { name: 'a number below min', flags: { rangeUnderflow: true }, attributes: { type: 'number', min: '1' }, expected: t.nativeValidation.rangeUnderflow({ min: '1' }) },
      { name: 'a number above max', flags: { rangeOverflow: true }, attributes: { type: 'number', max: '10' }, expected: t.nativeValidation.rangeOverflow({ max: '10' }) },
      { name: 'a date before min', flags: { rangeUnderflow: true }, attributes: { type: 'date', min: '2026-01-01' }, expected: t.nativeValidation.dateUnderflow({ min: '2026-01-01' }) },
      { name: 'a date after max', flags: { rangeOverflow: true }, attributes: { type: 'date', max: '2026-12-31' }, expected: t.nativeValidation.dateOverflow({ max: '2026-12-31' }) },
      {
        name: 'a number off the default step',
        flags: { stepMismatch: true },
        attributes: { type: 'number', value: '2.5' },
        expected: t.nativeValidation.stepMismatch({ lower: '2', upper: '3' }),
      },
      {
        name: 'a number whose next step exceeds max',
        flags: { stepMismatch: true },
        attributes: { type: 'number', step: '5', max: '12', value: '11' },
        expected: t.nativeValidation.stepMismatchNearest({ value: '10' }),
      },
      { name: 'a time off its step', flags: { stepMismatch: true }, attributes: { type: 'time', step: '900', value: '10:07' }, expected: t.nativeValidation.invalidValue },
      { name: 'an unparsable number', flags: { badInput: true, valueMissing: true }, attributes: { type: 'number' }, expected: t.nativeValidation.number },
      { name: 'an incomplete date', flags: { badInput: true }, attributes: { type: 'date' }, expected: t.nativeValidation.invalidValue },
    ])('maps $name', ({ flags, attributes, expected }) => {
      expect(nativeValidationMessage(control(flags, attributes), t)).toBe(expected);
    });
  });
});
