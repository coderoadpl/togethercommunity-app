import { describe, expect, it } from 'vitest';

import { err, ok } from '#core/domain/index.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';

import { createFakeFurgonetkaProvider, FAKE_FURGONETKA_POINT } from './fake.js';

const provider = createFakeFurgonetkaProvider();
const redirect = 'https://shop.example.test/api/integrations/furgonetka/oauth/callback';
const app = { clientId: 'fixture-id', clientSecret: 'fixture-secret' };

const connect = async (slot: FurgonetkaSlot) => {
  const authorization = new URL(provider.authorize(slot, app.clientId, redirect, 'fixture-state'));
  expect(`${authorization.origin}${authorization.pathname}`).toBe(redirect);
  expect(authorization.searchParams.get('state')).toBe('fixture-state');
  const grant = await provider.exchange(slot, app, authorization.searchParams.get('code') ?? '', redirect);
  if (!grant.ok) throw new Error('Could not exchange fixture code');
  const company = await provider.company(slot, grant.value.accessToken);
  if (!company.ok) throw new Error('Could not resolve fixture company');
  return { tenantId: 'fixture-workspace', companyId: company.value, accessToken: grant.value.accessToken };
};

describe('fake Furgonetka provider', () => {
  it('offers distinct pickup and door contracts per slot, fencing the company', async () => {
    const sandbox = await connect('sandbox');
    const production = await connect('production');
    expect(sandbox.companyId).not.toBe(production.companyId);
    expect(await provider.company('production', sandbox.accessToken)).toEqual(err('unauthorized'));
    expect(await provider.services('production', sandbox)).toEqual(err('denied'));
    const sandboxList = await provider.services('sandbox', sandbox);
    const productionList = await provider.services('production', production);
    if (!sandboxList.ok || !productionList.ok) throw new Error('Could not list fixture contracts');
    expect(sandboxList.value.map((service) => service.owner)).toEqual(['furgonetka', 'client']);
    expect(new Set([...sandboxList.value, ...productionList.value].map((service) => service.serviceId)).size).toBe(4);
  });

  it('matches only the exact pickup code for a parcel machine with the right carrier and company', async () => {
    const account = await connect('sandbox');
    const point = { carrierCode: 'dpd', code: FAKE_FURGONETKA_POINT.code, pointType: 'parcel_machine' } as const;
    expect(await provider.lookupPoint('sandbox', account, point)).toEqual(ok({ kind: 'found', point: FAKE_FURGONETKA_POINT }));
    for (const invalid of [{ ...point, code: point.code.toUpperCase() }, { ...point, carrierCode: 'orlen' }, { ...point, pointType: 'service_point' } as const]) {
      expect(await provider.lookupPoint('sandbox', account, invalid)).toEqual(ok({ kind: 'not_found' }));
    }
    expect(await provider.lookupPoint('production', account, point)).toEqual(err('denied'));
  });

  it('does not return the map key from the map client list or share clients across slots or workspaces', async () => {
    const production = await connect('production');
    const sandbox = await connect('sandbox');
    const origin = 'https://shop.example.test';
    const created = await provider.createMapClient('production', production, origin);
    if (!created.ok) throw new Error('Could not create fixture map client');
    expect(await provider.listMapClients('production', production)).toEqual(ok([{ uuid: created.value.uuid, urls: [origin], status: 'active' }]));
    expect(await provider.listMapClients('sandbox', sandbox)).toEqual(ok([]));
    expect(await provider.listMapClients('production', { ...production, tenantId: 'another-workspace' })).toEqual(ok([]));
  });
});
