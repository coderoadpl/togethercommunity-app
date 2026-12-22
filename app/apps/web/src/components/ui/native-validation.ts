import type { Messages } from '../../i18n/index.js';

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

const TEMPORAL_TYPES = new Set(['date', 'datetime-local', 'month', 'week', 'time']);

const decimalsOf = (value: number): number => String(value).split('.')[1]?.length ?? 0;

const numberAttribute = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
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

const stepMismatchMessage = (control: ValidatedControl, t: Messages): string => {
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
  if (max !== null && upper > max) return t.nativeValidation.stepMismatchNearest({ value: String(lower) });
  return t.nativeValidation.stepMismatch({ lower: String(lower), upper: String(upper) });
};

export const nativeValidationMessage = (control: ValidatedControl, t: Messages): string | null => {
  const { validity, type } = control;
  const temporal = TEMPORAL_TYPES.has(type);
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
    return temporal ? t.nativeValidation.dateUnderflow({ min: control.min }) : t.nativeValidation.rangeUnderflow({ min: control.min });
  }
  if (validity.rangeOverflow) {
    return temporal ? t.nativeValidation.dateOverflow({ max: control.max }) : t.nativeValidation.rangeOverflow({ max: control.max });
  }
  if (validity.stepMismatch) return stepMismatchMessage(control, t);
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

export interface NativeValidationLocalizer {
  attach: (target: Document) => () => void;
  setMessages: (messages: Messages) => void;
}

export const createNativeValidationLocalizer = (initialMessages: Messages): NativeValidationLocalizer => {
  let messages = initialMessages;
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
    apply(element, element.isConnected ? nativeValidationMessage(describeControl(element), messages) : null);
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
    apply(target, nativeValidationMessage(describeControl(target), messages));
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
    setMessages: (next) => {
      messages = next;
      syncAll();
    },
  };
};
