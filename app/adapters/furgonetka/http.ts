import type { z } from 'zod';
import { err, ok } from '#core/domain/index.js';
import type { FurgonetkaApp, FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaAccount, FurgonetkaProvider, FurgonetkaResponse } from '#core/server/furgonetka-ports.js';
import { companiesSchema, mapClientSchema, mapClientsSchema, oauthGrantSchema, servicesSchema } from './wire.js';

const origins = { sandbox: 'https://api.sandbox.furgonetka.pl', production: 'https://api.furgonetka.pl' } as const;
const v1 = 'application/vnd.furgonetka.v1+json';
const bearer = (accessToken: string) => `Bearer ${accessToken}`;
const serviceHeaders = (account: FurgonetkaAccount) => ({ authorization: bearer(account.accessToken), 'X-Company-Id': String(account.companyId), accept: v1 });

const readJson = async (response: Response): Promise<unknown> => {
  const reader = response.body?.getReader();
  if (reader === undefined) return null;
  let size = 0;
  let text = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > 1_048_576) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  const raw: unknown = JSON.parse(text + decoder.decode());
  return raw;
};

export const createFurgonetkaHttpProvider = (fetcher: typeof fetch = fetch): FurgonetkaProvider => {
  const request = async <T>(slot: FurgonetkaSlot, path: string, init: RequestInit, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<FurgonetkaResponse<T>> => {
    try {
      const response = await fetcher(`${origins[slot]}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(5_000) });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) return err('unauthorized');
        if (response.status === 400 || response.status === 403) return err('denied');
        if (response.status === 429) return err('retryable');
        return err('ambiguous');
      }
      const parsed = schema.safeParse(await readJson(response));
      return parsed.success ? ok(parsed.data) : err('ambiguous');
    } catch {
      return err('ambiguous');
    }
  };
  const token = (slot: FurgonetkaSlot, app: FurgonetkaApp, fields: Record<string, string>) => request(slot, '/oauth/token', {
    method: 'POST', body: new URLSearchParams(fields), headers: {
      authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`, 'utf8').toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded', accept: 'application/json',
    },
  }, oauthGrantSchema);
  return {
    authorize: (slot, clientId, redirectUri, state) => `${origins[slot]}/oauth/authorize?${new URLSearchParams({ response_type: 'code', scope: 'api', client_id: clientId, redirect_uri: redirectUri, state })}`,
    exchange: (slot, app, code, redirectUri) => token(slot, app, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    refresh: (slot, app, refreshToken) => token(slot, app, { grant_type: 'refresh_token', refresh_token: refreshToken }),
    company: async (slot, accessToken) => {
      const result = await request(slot, '/account/companies', { headers: { authorization: bearer(accessToken), accept: 'application/json' } }, companiesSchema);
      if (!result.ok) return result;
      const active = result.value.companies.filter((company) => company.actual);
      return active.length === 1 && active[0] !== undefined ? ok(active[0].company_id) : err('denied');
    },
    services: async (slot, account) => {
      const result = await request(slot, '/account/services', { headers: serviceHeaders(account) }, servicesSchema);
      return result.ok ? ok(result.value.services.map((row) => ({
        serviceId: row.id, companyId: account.companyId, carrierCode: row.service,
        carrierLabel: row.name, owner: row.owner, configuration: row.configuration ?? null,
      }))) : result;
    },
    listMapClients: async (slot, account) => {
      const result = await request(slot, '/ecommerce/map/clients', { headers: serviceHeaders(account) }, mapClientsSchema);
      return result.ok ? ok(result.value.clients) : result;
    },
    createMapClient: (slot, account, origin) => request(slot, '/ecommerce/map/clients', {
      method: 'POST', headers: { ...serviceHeaders(account), 'content-type': v1 }, body: JSON.stringify({ urls: [origin] }),
    }, mapClientSchema),
  };
};
