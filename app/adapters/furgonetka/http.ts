import { z } from 'zod';
import { err, furgonetkaPointCodeSchema, ok, storableText } from '#core/domain/index.js';
import type { FurgonetkaApp, FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaAccount, FurgonetkaPointLookup, FurgonetkaPointRequest, FurgonetkaProvider, FurgonetkaQuoteProvider, FurgonetkaResponse } from '#core/server/furgonetka-ports.js';
import { companiesSchema, mapClientSchema, mapClientsSchema, oauthGrantSchema, pointsSchema, quotePricesSchema, servicesSchema } from './wire.js';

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

const POINT_LIMIT = 30;
const pointText = (raw: string | null | undefined, max: number): string | null => {
  const text = raw?.trim().slice(0, max) ?? '';
  return text !== '' && storableText(text) && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : null;
};

const resolvePoint = (points: z.infer<typeof pointsSchema>['points'], query: FurgonetkaPointRequest): FurgonetkaPointLookup => {
  const matches = points.filter((point) => point.code === query.code && (query.pointId === undefined || point.point_id === query.pointId));
  if (matches.length === 0) return { kind: points.length === POINT_LIMIT ? 'unavailable' : 'not_found' };
  const [point] = matches;
  if (matches.length !== 1 || point === undefined) return { kind: 'unavailable' };
  const expected = [point.service, point.address?.country_code, point.active, point.is_delivery_point];
  const required = [query.carrierCode, 'PL', true, true];
  if (query.pointType !== 'any') { expected.push(point.service_type); required.push(query.pointType); }
  if (expected.some((value, index) => value != null && value !== required[index])) return { kind: 'not_found' };
  if (expected.some((value) => value == null) || !furgonetkaPointCodeSchema.safeParse(point.code).success) return { kind: 'unavailable' };
  const address = point.address;
  return { kind: 'found', point: {
    code: query.code,
    name: pointText(point.name, 200),
    address: pointText([address?.street, address?.postcode, address?.city].filter(Boolean).join(' '), 300),
  } };
};

const v2 = 'application/vnd.furgonetka.v2+json';
const jsonPost = (account: FurgonetkaAccount, version: string, payload: unknown): RequestInit => ({
  method: 'POST', headers: { ...serviceHeaders(account), accept: version, 'content-type': version }, body: JSON.stringify(payload),
});

const grossCents = (value: number | null | undefined) => {
  const price = value?.toString() ?? '';
  if (!/^\d+(?:\.\d{1,2})?$/.test(price)) return null;
  const [whole, fraction = ''] = price.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
};

export const createFurgonetkaHttpProvider = (fetcher: typeof fetch = fetch): FurgonetkaProvider & FurgonetkaQuoteProvider => {
  const request = async <T>(slot: FurgonetkaSlot, path: string, init: RequestInit, schema: z.ZodType<T, z.ZodTypeDef, unknown>, timeout = 5_000, expectedStatus?: 204): Promise<FurgonetkaResponse<T>> => {
    try {
      const response = await fetcher(`${origins[slot]}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) return err('unauthorized');
        if (response.status === 400 || response.status === 403) return err('denied');
        if (response.status === 429) return err('retryable');
        return err('ambiguous');
      }
      if (expectedStatus !== undefined && response.status !== expectedStatus) {
        await response.body?.cancel();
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
    lookupPoint: async (slot, account, query) => {
      const result = await request(slot, '/points/map', {
        method: 'POST', headers: { ...serviceHeaders(account), 'content-type': v1 },
        body: JSON.stringify({
          location: { search_phrase: query.pointId ?? query.code },
          filters: {
            services: [query.carrierCode], point_types: ['delivery_points'], country_codes: ['PL'], limit: POINT_LIMIT,
            ...(query.pointType === 'any' ? {} : { type: query.pointType }),
            ...(query.pointId === undefined ? {} : { point_id: query.pointId }),
          },
        }),
      }, pointsSchema, 2_000);
      return result.ok ? ok(resolvePoint(result.value.points, query)) : result;
    },
    sendingPoint: async (slot, account, query) => {
      const result = await request(slot, '/points/map', jsonPost(account, v1, {
        location: { search_phrase: query.code },
        filters: { services: [query.carrierCode], point_types: ['send_points'], country_codes: ['PL'], limit: POINT_LIMIT },
      }), pointsSchema, 2_000);
      if (!result.ok) return result;
      const exact = result.value.points.filter((point) => point.code === query.code);
      const [point] = exact;
      if (exact.length > 1 || (point === undefined && result.value.points.length === POINT_LIMIT)) return err('ambiguous');
      return ok(point !== undefined && point.service === query.carrierCode && point.address?.country_code === 'PL'
        && point.active === true && point.is_send_point === true && (!query.digital || point.digital_label === true));
    },
    validatePackage: (slot, account, payload) => request(slot, '/packages/validate', jsonPost(account, v2, payload), z.null(), 4_000, 204),
    calculateGrossCents: async (slot, account, payload) => {
      const result = await request(slot, '/packages/calculate-price', jsonPost(account, v2, {
        package: payload, services: { service_id: [payload.service_id] },
      }), quotePricesSchema, 4_000);
      if (!result.ok) return result;
      const matches = result.value.services_prices.filter((row) => row.service_id === payload.service_id);
      const [row] = matches;
      if (matches.length !== 1 || row?.available !== true || (row.calculation_pending_in_background != null && row.calculation_pending_in_background !== false)) return ok(null);
      return ok(grossCents(row.pricing?.price_gross));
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
