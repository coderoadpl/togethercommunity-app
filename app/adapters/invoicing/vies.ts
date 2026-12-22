import { z } from 'zod';

import type { ViesConsultation } from '#core/domain/index.js';
import type { ViesPort } from '#core/server/index.js';

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
const BODY_LIMIT = 64 * 1024;
const TIMEOUT_MS = 8_000;

const answerSchema = z.object({
  valid: z.boolean(),
  requestDate: z.string().nullish(),
  requestIdentifier: z.string().max(64).nullish(),
});

const failureSchema = z.object({
  actionSucceed: z.literal(false),
  errorWrappers: z.array(z.object({ error: z.string() })).min(1),
});

const REJECTED_INPUT = new Set(['INVALID_INPUT', 'INVALID_REQUESTER_INFO']);

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  return text.length > BODY_LIMIT ? null : JSON.parse(text);
};

export const createVies = (fetchImpl: typeof fetch = fetch, clock: () => Date = () => new Date()): ViesPort => ({
  async checkVatNumber({ prefix, number, requesterNip }) {
    const consultation = (status: ViesConsultation['status'], requestIdentifier: string | null = null): ViesConsultation => ({
      status, countryCode: prefix, vatNumber: number, requestIdentifier, checkedAt: clock().toISOString(),
    });
    if (!/^[A-Z]{2}$/u.test(prefix) || !/^[0-9A-Z+*]{2,12}$/u.test(number)) return consultation('invalid');
    try {
      const response = await fetchImpl(VIES_URL, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          countryCode: prefix,
          vatNumber: number,
          ...(requesterNip === null ? {} : { requesterMemberStateCode: 'PL', requesterNumber: requesterNip }),
        }),
      });
      if (response.status !== 200 && response.status !== 400) return consultation('unavailable');
      const body = await readJson(response);
      const failure = failureSchema.safeParse(body);
      if (failure.success) {
        return consultation(failure.data.errorWrappers.every(({ error }) => REJECTED_INPUT.has(error)) ? 'invalid' : 'unavailable');
      }
      const answer = answerSchema.safeParse(body);
      if (!answer.success) return consultation('unavailable');
      return consultation(answer.data.valid ? 'valid' : 'invalid', answer.data.requestIdentifier ?? null);
    } catch {
      return consultation('unavailable');
    }
  },
});

export const createFakeVies = (options: { valid: ReadonlySet<string>; down?: boolean }, clock: () => Date = () => new Date()): ViesPort => ({
  checkVatNumber: async ({ prefix, number }) => {
    const checkedAt = clock().toISOString();
    if (options.down === true) return { status: 'unavailable', countryCode: prefix, vatNumber: number, requestIdentifier: null, checkedAt };
    const valid = options.valid.has(`${prefix}${number}`);
    return {
      status: valid ? 'valid' : 'invalid',
      countryCode: prefix,
      vatNumber: number,
      requestIdentifier: valid ? `FAKE${prefix}${number}` : null,
      checkedAt,
    };
  },
});
