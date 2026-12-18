import { z } from 'zod';

import { EXIT_CODE_BY_ERROR_CODE } from '#core/contract/index.js';
import { isLabelledCharacterAt, parseStripeSourceRefusal, REFUSED_HTML_NAME, type PaymentEventRejection, type AppError, type Result } from '#core/domain/index.js';

export const orderStatusLabel = (order: { status: string; cancelReason?: string | null | undefined; refundJobStatus?: string | null | undefined }): string => {
  if (order.cancelReason == null) return order.status;
  const refund = order.refundJobStatus == null ? '' : `, refund ${order.refundJobStatus}`;
  return `${order.status} (cancelled: ${order.cancelReason}${refund})`;
};

export const paymentEventRejectionLine = (row: PaymentEventRejection): string => {
  const mode = parseStripeSourceRefusal(row);
  const reason = mode === null ? terminalSafeText(`${row.reasonCode}: ${row.reasonMessage}`) : `Event received at an inactive payment source (${mode} mode)`;
  return `${row.firstSeenAt}\t${row.lastSeenAt}\t${row.attempts} attempts\t${reason}\t${terminalSafeText(row.eventId)}\t${terminalSafeText(row.checkoutSessionId ?? '-')}`;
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
export const terminalSafeJson = (value: unknown, { compact = false }: { compact?: boolean } = {}): string => {
  const document = compact ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  const written: string[] = [];
  let index = 0;
  for (const character of document) {
    const codePoint = character.codePointAt(0) ?? 0;
    const hidden = codePoint > 0x1f && (spoofs(codePoint) || isLabelledCharacterAt(document, index));
    written.push(hidden ? jsonEscape(character) : character);
    index += character.length;
  }
  return written.join('');
};

const refusedHtmlNameSchema = z.discriminatedUnion('changeProposalRefusal', [
  z.object({ changeProposalRefusal: z.literal(REFUSED_HTML_NAME.element), refusedElement: z.string() }).strict(),
  z.object({ changeProposalRefusal: z.literal(REFUSED_HTML_NAME.attribute), refusedElement: z.string(), refusedAttribute: z.string() }).strict(),
]);

const boundedName = (name: string): string => terminalSafeText(Array.from(name).slice(0, REFUSED_HTML_NAME.maxLength).join(''));

const refusedHtmlNameText = (error: AppError): string | null => {
  if (error.code !== 'validation') return null;
  const refused = refusedHtmlNameSchema.safeParse(error.details);
  if (!refused.success) return null;
  const element = boundedName(refused.data.refusedElement);
  return refused.data.changeProposalRefusal === REFUSED_HTML_NAME.element
    ? `<${element}>`
    : `attribute ${boundedName(refused.data.refusedAttribute)} on <${element}>`;
};

const errorLine = (error: AppError): string => {
  const name = refusedHtmlNameText(error);
  return name === null ? `error(${error.code}): ${error.message}` : `error(${error.code}): ${error.message} (${name})`;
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
  jsonFormat: 'pretty' | 'line' = 'pretty',
): void => {
  if (json) {
    const envelope = result.ok
      ? { ok: true, data: result.value }
      : { ok: false, error: result.error };
    console.log(terminalSafeJson(envelope, { compact: jsonFormat === 'line' }));
  } else if (result.ok) {
    console.log(human(result.value));
  } else {
    console.error(errorLine(result.error));
  }
  if (!result.ok) process.exitCode = EXIT_CODE_BY_ERROR_CODE[result.error.code];
};
