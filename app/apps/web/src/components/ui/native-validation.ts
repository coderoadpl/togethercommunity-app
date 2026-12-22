import type { Messages } from '../../i18n/index.js';
import { formatDate, formatDateTime, formatMonth, formatNumber, formatTime } from '../../lib/format.js';

export type ValidityFlags = Pick<
  ValidityState,
  'badInput' | 'valueMissing' | 'typeMismatch' | 'patternMismatch' | 'tooLong' | 'tooShort' | 'rangeUnderflow' | 'rangeOverflow' | 'stepMismatch'
>;

export interface ValidatedControl {
  readonly validity: ValidityFlags;
  readonly type: string;
  readonly value: string;
  readonly minLength: number;
  readonly maxLength: number;
  readonly min: string;
  readonly max: string;
  readonly step: string;
  readonly title: string;
}

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

type LimitFormatter = (limit: string, language: string) => string;

const TEMPORAL_LIMIT_FORMATTERS: Partial<Record<string, LimitFormatter>> = {
  date: (limit, language) => formatDate(limit, language, 'UTC'),
  month: (limit, language) => formatMonth(limit, language, 'UTC'),
  'datetime-local': (limit, language) => formatDateTime(limit, language),
  time: (limit, language) => formatTime(`1970-01-01T${limit}`, language),
  week: (limit) => limit,
};

const decimalsOf = (value: number): number => String(value).split('.')[1]?.length ?? 0;

const numberAttribute = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatNumericLimit: LimitFormatter = (limit, language) => {
  const parsed = numberAttribute(limit);
  return parsed === null ? limit : formatNumber(parsed, language);
};

const valueMissingMessage = (type: string, t: Messages): string => {
  if (type === 'checkbox') return t.nativeValidation.requiredCheckbox;
  if (type === 'radio' || type.startsWith('select')) return t.nativeValidation.requiredOption;
  if (type === 'file') return t.nativeValidation.requiredFile;
  return t.common.requiredField;
};

const typeMismatchMessage = (type: string, t: Messages): string => {
  if (type === 'email') return t.nativeValidation.email;
  if (type === 'url') return t.nativeValidation.url;
  return t.nativeValidation.invalidValue;
};

const stepMismatchMessage = (control: ValidatedControl, t: Messages, language: string): string => {
  const step = numberAttribute(control.step === '' ? '1' : control.step);
  const value = numberAttribute(control.value);
  if ((control.type !== 'number' && control.type !== 'range') || step === null || step <= 0 || value === null) {
    return t.nativeValidation.invalidValue;
  }
  const base = numberAttribute(control.min) ?? 0;
  const decimals = Math.max(decimalsOf(step), decimalsOf(base));
  const lower = Number((base + Math.floor((value - base) / step) * step).toFixed(decimals));
  const upper = Number((lower + step).toFixed(decimals));
  const max = numberAttribute(control.max);
  if (max !== null && upper > max) return t.nativeValidation.stepMismatchNearest({ value: formatNumber(lower, language) });
  return t.nativeValidation.stepMismatch({ lower: formatNumber(lower, language), upper: formatNumber(upper, language) });
};

export const nativeValidationMessage = (control: ValidatedControl, t: Messages, language: string): string | null => {
  const { validity, type } = control;
  const formatTemporalLimit = TEMPORAL_LIMIT_FORMATTERS[type];
  if (validity.badInput) return type === 'number' ? t.nativeValidation.number : t.nativeValidation.invalidValue;
  if (validity.valueMissing) return valueMissingMessage(type, t);
  if (validity.typeMismatch) return typeMismatchMessage(type, t);
  if (validity.patternMismatch) {
    const hint = control.title.trim();
    return hint === '' ? t.nativeValidation.pattern : t.nativeValidation.patternWithHint({ hint });
  }
  if (validity.tooLong) return t.nativeValidation.tooLong({ max: control.maxLength, length: control.value.length });
  if (validity.tooShort) return t.nativeValidation.tooShort({ min: control.minLength, length: control.value.length });
  if (validity.rangeUnderflow) {
    return formatTemporalLimit === undefined
      ? t.nativeValidation.rangeUnderflow({ min: formatNumericLimit(control.min, language) })
      : t.nativeValidation.dateUnderflow({ min: formatTemporalLimit(control.min, language) });
  }
  if (validity.rangeOverflow) {
    return formatTemporalLimit === undefined
      ? t.nativeValidation.rangeOverflow({ max: formatNumericLimit(control.max, language) })
      : t.nativeValidation.dateOverflow({ max: formatTemporalLimit(control.max, language) });
  }
  if (validity.stepMismatch) return stepMismatchMessage(control, t, language);
  return null;
};

const describeControl = (element: FormControl): ValidatedControl => {
  if (element instanceof HTMLInputElement) return element;
  const lengths = element instanceof HTMLTextAreaElement ? element : { minLength: -1, maxLength: -1 };
  return {
    validity: element.validity,
    type: element.type,
    value: element.value,
    minLength: lengths.minLength,
    maxLength: lengths.maxLength,
    min: '',
    max: '',
    step: '',
    title: element.title,
  };
};

const isFormControl = (target: EventTarget | null): target is FormControl =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;

export interface ValidationCopy {
  readonly messages: Messages;
  readonly language: string;
}

export interface NativeValidationLocalizer {
  attach: (target: Document) => () => void;
  setCopy: (copy: ValidationCopy) => void;
}

export const createNativeValidationLocalizer = (initialCopy: ValidationCopy): NativeValidationLocalizer => {
  let copy = initialCopy;
  const messageFor = (element: FormControl) => nativeValidationMessage(describeControl(element), copy.messages, copy.language);
  const owned = new Map<FormControl, string>();

  const apply = (element: FormControl, message: string | null) => {
    if (message === (owned.get(element) ?? null)) return;
    element.setCustomValidity(message ?? '');
    if (message === null) owned.delete(element);
    else owned.set(element, message);
  };

  const sync = (element: FormControl) => {
    const ours = owned.get(element);
    if (ours === undefined) return;
    if (element.isConnected && !element.willValidate) return;
    if (element.validationMessage !== ours) {
      owned.delete(element);
      return;
    }
    apply(element, element.isConnected ? messageFor(element) : null);
  };

  const syncAll = () => {
    for (const element of [...owned.keys()]) sync(element);
  };

  const onInvalid = (event: Event) => {
    const { target } = event;
    if (!isFormControl(target) || target.form?.noValidate === true) return;
    if (target.validity.customError && target.validationMessage !== owned.get(target)) {
      owned.delete(target);
      return;
    }
    apply(target, messageFor(target));
  };

  const onEdit = (event: Event) => {
    if (isFormControl(event.target)) sync(event.target);
  };

  const onBeforeValidation = (event: Event) => {
    if (!(event instanceof KeyboardEvent) || event.key === 'Enter') syncAll();
  };

  const listeners = [
    ['invalid', onInvalid],
    ['input', onEdit],
    ['change', onEdit],
    ['click', onBeforeValidation],
    ['keydown', onBeforeValidation],
  ] as const;

  return {
    attach: (target) => {
      for (const [type, listener] of listeners) target.addEventListener(type, listener, true);
      return () => {
        for (const [type, listener] of listeners) target.removeEventListener(type, listener, true);
        for (const [element, message] of owned) {
          if (element.validationMessage === message) element.setCustomValidity('');
        }
        owned.clear();
      };
    },
    setCopy: (next) => {
      copy = next;
      syncAll();
    },
  };
};
