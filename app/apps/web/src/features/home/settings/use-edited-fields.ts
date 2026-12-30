import { useState } from 'react';

type FieldEdit<Value> = { value: Value; editedFrom: Value; lastStored: Value };
type FieldEdits<Fields> = { [Key in keyof Fields]?: FieldEdit<Fields[Key]> };

const isSame = (before: unknown, after: unknown): boolean => JSON.stringify(before) === JSON.stringify(after);

export const hasFields = (fields: object): boolean => Object.keys(fields).length > 0;

export const useEditedFields = <Fields extends object, Update extends Record<keyof Fields, unknown>>(
  stored: Fields,
  toUpdate: (fields: Fields) => Update,
  saving: boolean,
) => {
  const [edits, setEdits] = useState<FieldEdits<Fields>>({});

  const savesTheSame = <Key extends keyof Fields>(key: Key, one: Fields[Key], other: Fields[Key]): boolean =>
    isSame(toUpdate({ ...stored, [key]: one })[key], toUpdate({ ...stored, [key]: other })[key]);

  const withEdits = (current: FieldEdits<Fields>): Fields => {
    const fields = { ...stored };
    for (const key in current) {
      const fieldEdit = current[key];
      if (fieldEdit !== undefined) fields[key] = fieldEdit.value;
    }
    return fields;
  };

  const settledEdit = <Key extends keyof Fields>(key: Key, fieldEdit: FieldEdit<Fields[Key]>): FieldEdit<Fields[Key]> | undefined => {
    const { value, editedFrom, lastStored } = fieldEdit;
    const newest = stored[key];
    const newerArrived = !isSame(newest, lastStored);
    if (newerArrived && isSame(value, newest)) return undefined;
    if (newerArrived && savesTheSame(key, value, newest)) return { value, editedFrom: newest, lastStored: newest };
    if (saving) return fieldEdit;
    if (isSame(value, editedFrom)) return undefined;
    if (!newerArrived) return fieldEdit;
    return savesTheSame(key, value, editedFrom) ? undefined : { value, editedFrom, lastStored: newest };
  };

  const settle = (current: FieldEdits<Fields>): FieldEdits<Fields> => {
    const settled: FieldEdits<Fields> = {};
    for (const key in current) {
      const fieldEdit = current[key];
      const kept = fieldEdit === undefined ? undefined : settledEdit(key, fieldEdit);
      if (kept !== undefined) settled[key] = kept;
    }
    return settled;
  };

  const open = settle(edits);
  if (!isSame(open, edits)) setEdits(open);

  const value = withEdits(open);
  const update = toUpdate(value);
  const edited: Partial<Update> = {};
  for (const key in open) {
    const fieldEdit = open[key];
    if (fieldEdit !== undefined && !savesTheSame(key, fieldEdit.value, fieldEdit.editedFrom)) edited[key] = update[key];
  }

  const edit = (fields: Partial<Fields>) => setEdits((current) => {
    const shown = withEdits(current);
    const wanted = { ...shown, ...fields };
    const next = { ...current };
    for (const key in fields) {
      if (isSame(wanted[key], shown[key])) continue;
      const newest = stored[key];
      const editedFrom = savesTheSame(key, wanted[key], newest) ? newest : (current[key]?.editedFrom ?? newest);
      next[key] = { value: wanted[key], editedFrom, lastStored: newest };
    }
    return next;
  });

  const clearSubmitted = () => setEdits((current) => {
    const next: FieldEdits<Fields> = {};
    for (const key in current) {
      const fieldEdit = current[key];
      const submitted = open[key];
      if (fieldEdit === undefined || isSame(fieldEdit.value, submitted?.value)) continue;
      next[key] = submitted === undefined ? fieldEdit : { ...fieldEdit, editedFrom: submitted.value };
    }
    return next;
  });

  return { value, edited, edit, clearSubmitted };
};
