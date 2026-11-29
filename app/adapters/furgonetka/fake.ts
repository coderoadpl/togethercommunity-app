import { randomUUID } from 'node:crypto';
import { err, ok } from '#core/domain/index.js';
import type { FurgonetkaMapClient, FurgonetkaProvider } from '#core/server/furgonetka-ports.js';

export const FAKE_FURGONETKA_POINT = {
  code: '001 DpD-1', name: 'Example parcel point', address: 'Example Street 1',
} as const;

export const createFakeFurgonetkaProvider = (): FurgonetkaProvider => {
  const companyId = (slot: string) => slot === 'sandbox' ? 101 : 201;
  const grant = (slot: string) => ({ accessToken: `fake-${slot}-${randomUUID()}`, refreshToken: `fake-${slot}-${randomUUID()}`, expiresIn: 3600 });
  const mapClients = new Map<string, FurgonetkaMapClient[]>();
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
    listMapClients: async (slot, account) => ok(mapClients.get(`${account.tenantId}/${slot}`) ?? []),
    createMapClient: async (slot, account, origin) => {
      const uuid = randomUUID();
      mapClients.set(`${account.tenantId}/${slot}`, [...(mapClients.get(`${account.tenantId}/${slot}`) ?? []), { uuid, status: 'active', urls: [origin] }]);
      return ok({ uuid, apiKey: `fake-map-${uuid}` });
    },
  };
};
