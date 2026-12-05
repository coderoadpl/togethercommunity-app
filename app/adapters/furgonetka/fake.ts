import { randomUUID } from 'node:crypto';
import type { FurgonetkaLabelFormat, FurgonetkaRegulation } from '#core/domain/furgonetka-fulfilment.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import { err, ok } from '#core/domain/index.js';
import type { FurgonetkaAccount, FurgonetkaFulfilmentProvider, FurgonetkaMapClient, FurgonetkaPackage, FurgonetkaProvider } from '#core/server/furgonetka-ports.js';

export const FAKE_FURGONETKA_POINT = {
  code: '001 DpD-1', name: 'Example parcel point', address: 'Example Street 1',
} as const;

export const createFakeFurgonetkaProvider = (): FurgonetkaProvider & FurgonetkaFulfilmentProvider => {
  const companyId = (slot: string) => slot === 'sandbox' ? 101 : 201;
  const grant = (slot: string) => ({ accessToken: `fake-${slot}-${randomUUID()}`, refreshToken: `fake-${slot}-${randomUUID()}`, expiresIn: 3600 });
  const mapClients = new Map<string, FurgonetkaMapClient[]>();
  const terms: FurgonetkaRegulation = { service: 'dpd', version: 1, datetime: '2026-01-01T00:00:00Z', name: 'Example carrier terms',
    content: 'Example terms for a simulated shipment.', documents: [] };
  const accepted = new Set<string>();
  const packages = new Map<string, FurgonetkaPackage & { digital: boolean; format?: FurgonetkaLabelFormat }>();
  const commands = new Map<string, string>();
  const bucket = (slot: FurgonetkaSlot, account: FurgonetkaAccount) => `${account.tenantId}/${slot}/${account.companyId}`;
  const key = (slot: FurgonetkaSlot, account: FurgonetkaAccount, id: string) => `${bucket(slot, account)}/${id}`;
  let sequence = 100;
  return {
    authorize: (_slot, _id, uri, state) => `${uri}?${new URLSearchParams({ state, code: 'fake-code' })}`,
    exchange: async (slot, _app, code) => code === 'fake-code' ? ok(grant(slot)) : err('denied'),
    refresh: async (slot, _app, refreshToken) => refreshToken.startsWith(`fake-${slot}-`) ? ok(grant(slot)) : err('denied'),
    company: async (slot, token) => token.startsWith(`fake-${slot}-`) ? ok(companyId(slot)) : err('unauthorized'),
    services: async (slot, account) => {
      if (companyId(slot) !== account.companyId) return err('denied');
      return ok([
        { serviceId: account.companyId + 1, companyId: account.companyId, carrierCode: 'dpd', carrierLabel: 'DPD test pickup', owner: 'furgonetka', configuration: null },
        { serviceId: account.companyId + 2, companyId: account.companyId, carrierCode: 'dpd', carrierLabel: 'DPD test courier', owner: 'client', configuration: null },
      ]);
    },
    lookupPoint: async (slot, account, point) => {
      if (companyId(slot) !== account.companyId) return err('denied');
      return ok(point.carrierCode === 'dpd' && point.code === FAKE_FURGONETKA_POINT.code && point.pointType !== 'service_point'
        ? { kind: 'found', point: FAKE_FURGONETKA_POINT } : { kind: 'not_found' });
    },
    sendingPoint: async (_slot, _account, query) => ok(query.carrierCode === 'dpd' && query.code === FAKE_FURGONETKA_POINT.code),
    validatePackage: async () => ok(null),
    calculateGrossCents: async () => ok(1549),
    stage: async (account, slot, payload, reference) => {
      const id = String(++sequence);
      const row: FurgonetkaPackage & { digital: boolean } = { id, reference, serviceId: payload.service_id, grossCents: 1549,
        state: 'waiting', addedAt: new Date().toISOString(), draft: structuredClone(payload),
        trackingNumber: null, sendingCode: null, digital: payload.additional_services?.digital_label === true };
      packages.set(key(slot, account, id), row);
      return ok(row);
    },
    recoverPackage: async (account, slot, intent) => {
      const matches = [...packages].filter(([stored, row]) => stored.startsWith(`${bucket(slot, account)}/`)
        && row.reference === intent.reference && row.serviceId === intent.serviceId);
      return ok(matches.length === 1 ? matches[0]?.[1] ?? null : null);
    },
    packageDetails: async (account, slot, id) => {
      const row = packages.get(key(slot, account, id));
      return row === undefined ? err('denied') : ok(row);
    },
    tracking: async (account, slot, id) => packages.get(key(slot, account, id))?.state === 'ordered'
      ? ok({ trackingState: 'ordered', trackingObservedAt: '2026-01-01T00:00:00.000Z' }) : ok(null),
    regulations: async (account, slot, id) => packages.has(key(slot, account, id))
      ? ok(accepted.has(bucket(slot, account)) ? [] : [structuredClone(terms)]) : err('denied'),
    regulationsAccepted: async (account, slot, versions) => ok(accepted.has(bucket(slot, account))
      && versions.every(({ service, version }) => service === terms.service && version === terms.version)),
    acceptRegulations: async (account, slot, regulations) => {
      if (regulations.length !== 1 || regulations[0]?.service !== terms.service || regulations[0].version !== terms.version) return err('denied');
      accepted.add(bucket(slot, account));
      return ok(null);
    },
    order: async (account, slot, uuid, id, format) => {
      const packageKey = key(slot, account, id);
      const commandKey = key(slot, account, uuid);
      const row = packages.get(packageKey);
      if (commands.get(commandKey) === id) return ok(null);
      if (row === undefined || row.state !== 'waiting' || !accepted.has(bucket(slot, account)) || row.digital !== (format === 'digital')) return err('denied');
      commands.set(commandKey, id);
      packages.set(packageKey, { ...row, format, state: 'ordered', trackingNumber: `FAKE${id}`, sendingCode: row.digital ? `CODE${id}` : null });
      return ok(null);
    },
    orderResult: async (account, slot, uuid, id) => commands.get(key(slot, account, uuid)) === id ? ok('bought') : err('retryable'),
    label: async (account, slot, id, format) => {
      const row = packages.get(key(slot, account, id));
      if (row?.format !== format || row.state !== 'ordered') return ok(null);
      const pdf = format === 'pdf_a6';
      return ok({ bytes: new TextEncoder().encode(pdf ? '%PDF-1.4\n%%EOF' : '^XA^FO10,10^FDExample^FS^XZ'),
        filename: `furgonetka-${id}.${pdf ? 'pdf' : 'zpl'}`, contentType: pdf ? 'application/pdf' : 'text/plain; charset=utf-8' });
    },
    listMapClients: async (slot, account) => ok(mapClients.get(`${account.tenantId}/${slot}`) ?? []),
    createMapClient: async (slot, account, origin) => {
      const uuid = randomUUID();
      mapClients.set(`${account.tenantId}/${slot}`, [...(mapClients.get(`${account.tenantId}/${slot}`) ?? []), { uuid, status: 'active', urls: [origin] }]);
      return ok({ uuid, apiKey: `fake-map-${uuid}` });
    },
  };
};
