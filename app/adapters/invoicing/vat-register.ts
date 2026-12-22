import { z } from 'zod';

import { appError, err, integrationUnavailable, ok, rateLimited } from '#core/domain/index.js';
import type { VatRegister } from '#core/server/index.js';

const VAT_REGISTER_ORIGIN = 'https://wykazpodatnikowvat.mf.gov.pl';
const BODY_LIMIT = 128 * 1024;
const TIMEOUT_MS = 5_000;

const answerSchema = z.object({ result: z.object({ subject: z.object({
  name: z.string().trim().min(1),
  residenceAddress: z.string().nullish(),
  workingAddress: z.string().nullish(),
}).nullable() }) });

const retryAfterSchema = z.string().regex(/^\d{1,5}$/u).transform(Number).pipe(z.number().int().min(1).max(86_400));

const registerLimited = (response: Response) => {
  const retryAfter = retryAfterSchema.safeParse(response.headers.get('retry-after'));
  return retryAfter.success ? appError('rate_limited', rateLimited().message, { retryAfterSeconds: retryAfter.data }) : rateLimited();
};

const readResponse = async (response: Response): Promise<unknown> => {
  if (response.body === null) return null;
  const reader = response.body.getReader();
  try {
    if (Number(response.headers.get('content-length')) > BODY_LIMIT) return null;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode());
      size += chunk.value.byteLength;
      if (size > BODY_LIMIT) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

export const createVatRegister = (fetchImpl: typeof fetch = fetch): VatRegister => ({
  async lookup(nip, date) {
    if (!/^\d{10}$/u.test(nip) || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return err(integrationUnavailable());
    const url = new URL(`/api/search/nip/${nip}`, VAT_REGISTER_ORIGIN);
    url.searchParams.set('date', date);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal });
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel().catch(() => undefined);
        return err(response.status === 429 ? registerLimited(response) : integrationUnavailable());
      }
      const parsed = answerSchema.safeParse(await readResponse(response));
      return parsed.success ? ok(parsed.data.result.subject) : err(integrationUnavailable());
    } catch {
      return err(integrationUnavailable());
    }
  },
});
