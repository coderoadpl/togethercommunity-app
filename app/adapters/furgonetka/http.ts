import { z } from 'zod';
import { err, furgonetkaPointCodeSchema, ok, storableText } from '#core/domain/index.js';
import { furgonetkaRegulationSchema } from '#core/domain/furgonetka-fulfilment.js';
import type { FurgonetkaApp, FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaAccount, FurgonetkaPointLookup, FurgonetkaPointRequest, FurgonetkaProvider, FurgonetkaFulfilmentProvider, FurgonetkaPackage, FurgonetkaResponse } from '#core/server/furgonetka-ports.js';
import { companiesSchema, mapClientSchema, mapClientsSchema, oauthGrantSchema, orderCommandIdSchema, orderResultSchema, packageDetailsSchema, packageRegulationsSchema, packagesSchema, packageTrackingSchema, pointsSchema, quotePricesSchema, regulationDocumentsSchema, regulationsSchema, servicesSchema } from './wire.js';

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

const packageView = (row: z.output<typeof packageDetailsSchema>): FurgonetkaPackage => ({
  id: row.package_id, reference: row.user_reference_number ?? null, serviceId: row.service_id ?? null,
  grossCents: grossCents(row.pricing?.price_gross), ordered: row.state === 'ordered',
  trackingNumber: row.parcels?.length === 1 ? row.parcels[0]?.package_no ?? null : null, sendingCode: row.sendingCode,
});

const responseFailure = (status: number) => {
  if (status === 401) return 'unauthorized';
  if (status === 400 || status === 403) return 'denied';
  return status === 429 ? 'retryable' : 'ambiguous';
};

const readLabel = async (response: Response, pdf: boolean): Promise<Uint8Array | null> => {
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== (pdf ? 'application/pdf' : 'text/plain')) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (reader === undefined) return null;
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > 2_097_152) { await reader.cancel(); return null; }
    chunks.push(chunk.value);
  }
  const bytes = Buffer.concat(chunks);
  if (pdf) return bytes.subarray(0, 5).toString('ascii') === '%PDF-' ? bytes : null;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  return text.startsWith('^XA') && text.endsWith('^XZ') ? bytes : null;
};

export const createFurgonetkaHttpProvider = (fetcher: typeof fetch = fetch): FurgonetkaProvider & FurgonetkaFulfilmentProvider => {
  const request = async <T>(slot: FurgonetkaSlot, path: string, init: RequestInit, schema: z.ZodType<T, z.ZodTypeDef, unknown>, timeout = 5_000, expectedStatus?: 204, orderCommand = false): Promise<FurgonetkaResponse<T>> => {
    try {
      const response = await fetcher(`${origins[slot]}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
      if (!response.ok) {
        await response.body?.cancel();
        return err(orderCommand && response.status === 409 ? 'terms_required' : responseFailure(response.status));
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
    stage: async (account, slot, payload, reference) => {
      const result = await request(slot, '/packages', jsonPost(account, v2, { ...payload, user_reference_number: reference }), packageDetailsSchema, 3_000);
      return result.ok ? ok(packageView(result.value)) : result;
    },
    recoverPackage: async (account, slot, intent, since) => {
      const seen = new Map<string, FurgonetkaPackage>();
      const query = new URLSearchParams({ list_type: 'all', limit: '25' });
      for (let page = 0; page < 2; page++) {
        const result = await request(slot, `/packages?${query}`, { headers: { ...serviceHeaders(account), accept: v2 } }, packagesSchema, 2_000);
        if (!result.ok) return result;
        for (const row of result.value.packages) {
          const added = Date.parse(row.datetime_add ?? '');
          if (row.user_reference_number === intent.reference && row.service_id === intent.serviceId
            && Number.isFinite(added) && added >= Date.parse(since) - 60_000 && added <= Date.parse(since) + 5 * 60_000) seen.set(row.package_id, packageView(row));
        }
        const last = result.value.packages.at(-1);
        if (last === undefined || result.value.packages.length < 25) break;
        query.set('last_package_id', last.package_id);
      }
      return ok(seen.size === 1 ? [...seen.values()][0] ?? null : null);
    },
    packageDetails: async (account, slot, id) => {
      const result = await request(slot, `/packages/${id}`, { headers: { ...serviceHeaders(account), accept: v2 } }, packageDetailsSchema, 2_000);
      if (!result.ok) return result;
      return result.value.package_id === id ? ok(packageView(result.value)) : err('ambiguous');
    },
    tracking: async (account, slot, id, trackingNumber) => {
      const result = await request(slot, `/packages/${encodeURIComponent(id)}/tracking`, { headers: { ...serviceHeaders(account), accept: v2 } }, packageTrackingSchema, 2_000);
      if (!result.ok) return result;
      const entries = Object.entries(result.value.parcels);
      const parcel = trackingNumber === null ? (entries.length === 1 ? entries[0]?.[1] : undefined)
        : entries.find(([number]) => number === trackingNumber)?.[1];
      let latest: { time: number; item: NonNullable<NonNullable<typeof parcel>['tracking'][number]> } | undefined;
      let conflict = false;
      for (const item of parcel?.tracking ?? []) {
        if (item === null) continue;
        const time = Date.parse(item.datetime);
        if (!Number.isFinite(time)) continue;
        if (latest === undefined || time > latest.time) { latest = { time, item }; conflict = false; }
        else if (time === latest.time && item.state !== latest.item.state) conflict = true;
      }
      return ok(latest === undefined || conflict ? null : { trackingState: latest.item.state, trackingObservedAt: new Date(latest.time).toISOString() });
    },
    regulations: async (account, slot, id) => {
      const required = await request(slot, `/packages/regulations?${new URLSearchParams({ 'packagesIds[]': id })}`, { headers: serviceHeaders(account) }, packageRegulationsSchema, 2_000);
      if (!required.ok) return required;
      const services = [...new Set(required.value.servicesRegulation)].sort();
      if (services.length === 0) return ok([]);
      const current = await request(slot, '/regulations?companyOwnerRegulations=true', { headers: serviceHeaders(account) }, regulationsSchema, 2_000);
      if (!current.ok) return current;
      const regulations = [];
      for (const service of services) {
        const matches = current.value.regulations.filter((row) => row.service === service && row.accepted !== true && row.marketing !== true);
        const [row] = matches;
        if (matches.length !== 1 || row === undefined) return err('ambiguous');
        const documents = regulationDocumentsSchema.safeParse(row.documents ?? []);
        if (!documents.success) return err('ambiguous');
        const parsed = furgonetkaRegulationSchema.safeParse({ ...row, documents: documents.data, content: row.content ?? null });
        if (!parsed.success || (parsed.data.documents.length === 0 && !parsed.data.content?.trim())) return err('ambiguous');
        regulations.push(parsed.data);
      }
      return ok(regulations);
    },
    acceptRegulations: async (account, slot, regulations) => {
      if (regulations.some(({ datetime }) => datetime === null)) return err('denied');
      const result = await request(slot, '/regulations', jsonPost(account, v1, {
        regulations: regulations.map(({ service, version, datetime }) => ({ service, version, datetime, accepted: true })),
      }), regulationsSchema, 3_000);
      if (!result.ok) return result;
      return regulations.every(({ service, version }) => result.value.regulations.some((row) => row.service === service && row.version === version && row.accepted === true))
        ? ok(null) : err('ambiguous');
    },
    order: async (account, slot, uuid, id, format) => {
      const label = format === 'pdf_a6' ? { file_format: 'pdf', page_format: 'a6' } : format === 'zpl' ? { file_format: 'zpl' } : undefined;
      const result = await request(slot, `/order-commands/${uuid}`, {
        ...jsonPost(account, v1, { packages: [{ id }], ...(label === undefined ? {} : { label }) }), method: 'PUT',
      }, orderCommandIdSchema, 3_000, undefined, true);
      if (!result.ok) return result;
      return result.value.uuid === uuid ? ok(null) : err('ambiguous');
    },
    orderResult: async (account, slot, uuid, id, timeoutMs) => {
      const result = await request(slot, `/order-commands/${uuid}`, { headers: serviceHeaders(account) }, orderResultSchema, timeoutMs);
      if (!result.ok) return result;
      if (result.value.uuid !== uuid) return err('ambiguous');
      const { status, successfully_ordered_packages: packages } = result.value;
      if (status === 'queueing' || status === 'running') return ok('pending');
      return ok((status === 'successful' || status === 'partial_success') && packages?.includes(id) === true ? 'bought' : 'failed');
    },
    label: async (account, slot, id, format) => {
      const pdf = format === 'pdf_a6';
      const query = pdf ? `?${new URLSearchParams({ 'label[page_format]': 'a6' })}` : '';
      const contentType = pdf ? 'application/pdf' : 'text/plain; charset=utf-8';
      try {
        const response = await fetcher(`${origins[slot]}/packages/${id}/label${query}`, {
          headers: { ...serviceHeaders(account), accept: contentType }, redirect: 'error', signal: AbortSignal.timeout(4_000),
        });
        if (response.status === 204) return ok(null);
        if (!response.ok) { await response.body?.cancel(); return err(responseFailure(response.status)); }
        const bytes = await readLabel(response, pdf);
        return bytes === null ? err('ambiguous') : ok({ bytes, contentType, filename: `furgonetka-${id}.${pdf ? 'pdf' : 'zpl'}` });
      } catch { return err('ambiguous'); }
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
