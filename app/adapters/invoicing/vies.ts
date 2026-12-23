import { z } from 'zod';

import type { ViesConsultation } from '#core/domain/cross-border-vat.js';
import type { ViesPort } from '#core/server/index.js';

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
const BODY_LIMIT = 64 * 1024;
const TIMEOUT_MS = 8_000;

const answerSchema = z.object({
  valid: z.boolean(),
  requestDate: z.string().nullish(),
  requestIdentifier: z.string().max(64).nullish(),
  name: z.string().nullish(),
});

const failureSchema = z.object({
  actionSucceed: z.literal(false),
  errorWrappers: z.array(z.object({ error: z.string() })).min(1),
});

const failureStatus = (errors: readonly string[]): ViesConsultation['status'] => {
  if (errors.includes('INVALID_REQUESTER_INFO')) return 'requester_error';
  return errors.every((error) => error === 'INVALID_INPUT') ? 'invalid' : 'unavailable';
};

const registeredName = (name: string | null | undefined): string | null => {
  const trimmed = name?.trim() ?? '';
  return trimmed === '' || trimmed === '---' ? null : trimmed.slice(0, 300);
};

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  return text.length > BODY_LIMIT ? null : JSON.parse(text);
};

export const createVies = (fetchImpl: typeof fetch = fetch, clock: () => Date = () => new Date()): ViesPort => ({
  async checkVatNumber({ prefix, number, requesterNip }) {
    const consultation = (
      status: ViesConsultation['status'],
      registry: { requestIdentifier?: string | null | undefined; requestDate?: string | null | undefined; name?: string | null } = {},
    ): ViesConsultation => ({
      status,
      countryCode: prefix,
      vatNumber: number,
      name: registry.name ?? null,
      requestIdentifier: registry.requestIdentifier ?? null,
      requestDate: registry.requestDate?.slice(0, 40) ?? null,
      checkedAt: clock().toISOString(),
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
        return consultation(failureStatus(failure.data.errorWrappers.map(({ error }) => error)));
      }
      const answer = answerSchema.safeParse(body);
      if (!answer.success) return consultation('unavailable');
      const { requestIdentifier, requestDate } = answer.data;
      return answer.data.valid
        ? consultation('valid', { requestIdentifier, requestDate, name: registeredName(answer.data.name) })
        : consultation('invalid', { requestIdentifier, requestDate });
    } catch {
      return consultation('unavailable');
    }
  },
});

export const createFakeVies = (options: { valid: ReadonlyMap<string, string>; down?: boolean }, clock: () => Date = () => new Date()): ViesPort => ({
  checkVatNumber: async ({ prefix, number }) => {
    const checkedAt = clock().toISOString();
    if (options.down === true) return { status: 'unavailable', countryCode: prefix, vatNumber: number, name: null, requestIdentifier: null, requestDate: null, checkedAt };
    const name = options.valid.get(`${prefix}${number}`) ?? null;
    return {
      status: name === null ? 'invalid' : 'valid',
      countryCode: prefix,
      vatNumber: number,
      name,
      requestIdentifier: name === null ? null : `FAKE${prefix}${number}`,
      requestDate: checkedAt,
      checkedAt,
    };
  },
});
