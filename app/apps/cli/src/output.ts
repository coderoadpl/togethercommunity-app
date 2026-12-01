import { z } from 'zod';

import { EXIT_CODE_BY_ERROR_CODE } from '#core/contract/index.js';
import type { AppError, Result } from '#core/domain/index.js';

export const orderStatusLabel = (order: { status: string; cancelReason?: string | null | undefined; refundJobStatus?: string | null | undefined }): string => {
  if (order.cancelReason == null) return order.status;
  const refund = order.refundJobStatus == null ? '' : `, refund ${order.refundJobStatus}`;
  return `${order.status} (cancelled: ${order.cancelReason}${refund})`;
};

const SPOOFING_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x2028, 0x202e],
  [0x2066, 0x2069],
  [0xe0000, 0xe007f],
];

const spoofs = (codePoint: number): boolean => SPOOFING_RANGES.some(([first, last]) => codePoint >= first && codePoint <= last);

const hexEscape = (codePoint: number): string =>
  codePoint > 0xffff ? `\\u{${codePoint.toString(16)}}` : `\\u${codePoint.toString(16).padStart(4, '0')}`;

export const terminalSafeText = (value: string): string => [...value].map((character) => {
  if (character === '\\') return '\\\\';
  const codePoint = character.codePointAt(0) ?? 0;
  return spoofs(codePoint) ? hexEscape(codePoint) : character;
}).join('');

const jsonEscape = (character: string): string =>
  Array.from({ length: character.length }, (_unit, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join('');

// JSON.stringify already escapes C0 controls inside strings, so a raw one in its output is the document's own line break.
const terminalSafeJson = (value: unknown): string => [...JSON.stringify(value, null, 2)].map((character) => {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint > 0x1f && spoofs(codePoint) ? jsonEscape(character) : character;
}).join('');

const refusedHtmlNameSchema = z.object({ refusedElement: z.string(), refusedAttribute: z.string().optional() });

const errorLine = (error: AppError): string => {
  const refused = refusedHtmlNameSchema.safeParse(error.details);
  if (!refused.success) return `error(${error.code}): ${error.message}`;
  const { refusedElement, refusedAttribute } = refused.data;
  const name = refusedAttribute === undefined ? `<${refusedElement}>` : `attribute ${refusedAttribute} on <${refusedElement}>`;
  return `error(${error.code}): ${error.message} (${terminalSafeText(name)})`;
};

/**
 * Single output funnel for every command:
 *  --json  → exactly one JSON document on stdout (the agent contract),
 *  human   → readable line(s) on stdout, errors on stderr.
 * Exit code is always mapped from the error taxonomy — never ad hoc.
 */
export const emit = <T>(
  result: Result<T, AppError>,
  json: boolean,
  human: (value: T) => string,
): void => {
  if (json) {
    const envelope = result.ok
      ? { ok: true, data: result.value }
      : { ok: false, error: result.error };
    console.log(terminalSafeJson(envelope));
  } else if (result.ok) {
    console.log(human(result.value));
  } else {
    console.error(errorLine(result.error));
  }
  if (!result.ok) process.exitCode = EXIT_CODE_BY_ERROR_CODE[result.error.code];
};
