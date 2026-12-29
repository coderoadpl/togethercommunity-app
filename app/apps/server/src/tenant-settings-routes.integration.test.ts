import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS } from '#core/contract/index.js';
import { crossBorderVatSettingsSchema, ok } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const base = 'http://localhost:48730';
const acmeOrigin = 'http://acme.localhost:48730';
const beforeRegistration = {
  enabled: true, destinationTaxationChosen: false, ossRegistered: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: false,
} as const;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let ownerToken: string;

const signInOwner = async (): Promise<string> => {
  const credentials = { email: 'acme-owner@example.net', password: 'synthetic-settings-session-password' };
  const headers = { host: 'localhost:48730', origin: base, 'content-type': 'application/json', 'x-test-client-ip': '192.0.2.1' };
  const signup = await app.request(`${base}${BETTER_AUTH_SIGN_UP_PATH}`, { method: 'POST', headers, body: JSON.stringify({ ...credentials, name: 'Owner' }) });
  const { user: { id } } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }) }).parse(await signup.json());
  await database.db.execute(`update "user" set email_verified = true where id = '${id}'`);
  await database.db.insert(tenantAdmins).values({ id: 'acme-owner', tenantId: 'acme', userId: id, role: 'owner' });
  const signin = await app.request(`${base}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, { method: 'POST', headers, body: JSON.stringify(credentials) });
  return z.object({ token: z.string().min(1) }).parse(await signin.json()).token;
};

const ownerHeaders = () => ({ host: new URL(acmeOrigin).host, origin: acmeOrigin, authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' });

const saveSettings = (patch: unknown) => app.request(`${acmeOrigin}${API_PATHS.tenantSettingsUpdate}`, {
  method: 'POST', headers: ownerHeaders(), body: JSON.stringify(patch),
});

const readSettings = async () => {
  const response = await app.request(`${acmeOrigin}${API_PATHS.tenantSettings}`, { headers: ownerHeaders() });
  return z.object({ data: z.object({ settings: z.record(z.string(), z.unknown()) }) }).parse(await response.json()).data.settings;
};

const saveCrossBorderVat = (crossBorderVat: unknown) => saveSettings({ crossBorderVat });

const readCrossBorderVat = async () => crossBorderVatSettingsSchema.nullable().parse((await readSettings())['crossBorderVat']);

beforeAll(async () => {
  database = await createTestDatabase('together_settings_routes_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
  }), { db: database.db, clock: { nowIso: () => '2027-03-01T10:00:00.000Z' } });
  app = buildApp(deps);
  await database.db.insert(tenants).values({
    id: 'acme', slug: 'acme', name: 'Workspace', createdAt: '2026-01-01T00:00:00.000Z', invoiceVatMode: 'rate', invoiceVatRatePercent: 23,
  });
  ownerToken = await signInOwner();
});

beforeEach(async () => {
  await deps.tenants.changeSettings('acme', async () => ok({ crossBorderVat: beforeRegistration }));
});

afterAll(async () => {
  await database?.close();
});

describe('cross-border VAT settings over HTTP', () => {
  it('keeps a registration recorded through the API between the read and the save of one field', async () => {
    expect(await readCrossBorderVat()).toEqual(beforeRegistration);
    expect((await saveCrossBorderVat({ ...beforeRegistration, ossRegistered: true })).status).toBe(200);

    expect((await saveCrossBorderVat({ vatUeRegistered: true })).status).toBe(200);

    expect(await readCrossBorderVat()).toEqual({ ...beforeRegistration, ossRegistered: true, vatUeRegistered: true });
  });

  it('refuses an empty or misspelled edit and keeps the stored settings', async () => {
    for (const edit of [{}, { ossRegistred: true }, { vatUeRegistered: true, ossRegistred: true }]) {
      expect((await saveCrossBorderVat(edit)).status).toBe(400);
    }
    expect(await readCrossBorderVat()).toEqual(beforeRegistration);
  });

  it('removes the setting when null is sent', async () => {
    expect((await saveCrossBorderVat(null)).status).toBe(200);
    expect(await readCrossBorderVat()).toBeNull();
  });
});

describe('seller settings over HTTP', () => {
  const loadedSeller = {
    invoiceVatMode: 'rate', invoiceVatRatePercent: 23, invoiceExemptionBasisKind: null, invoiceExemptionBasis: null,
    invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Example Street 1',
  };
  const newerSeller = {
    invoiceVatMode: 'exempt', invoiceVatRatePercent: null, invoiceExemptionBasisKind: 'other_statute', invoiceExemptionBasis: 'Example Act, section 1',
    invoiceSellerName: 'Renamed Seller',
  };

  beforeEach(async () => {
    expect((await saveSettings({ ...loadedSeller, crossBorderVat: null })).status).toBe(200);
  });

  it('keeps VAT settings and a name changed through the API between the read and the save of the address', async () => {
    expect(await readSettings()).toMatchObject(loadedSeller);
    expect((await saveSettings(newerSeller)).status).toBe(200);

    expect((await saveSettings({ invoiceSellerAddress: 'Example Street 2' })).status).toBe(200);

    expect(await readSettings()).toMatchObject({ ...newerSeller, invoiceSellerAddress: 'Example Street 2' });
  });

  it('returns normalized VAT fields in the save response, matching a fresh read', async () => {
    const response = await saveSettings({ invoiceVatMode: 'exempt', invoiceVatRatePercent: 23, invoiceExemptionBasisKind: 'other_statute', invoiceExemptionBasis: 'Example Act, section 1' });
    expect(response.status).toBe(200);
    const saved = z.object({ data: z.object({ settings: z.record(z.string(), z.unknown()) }) }).parse(await response.json()).data.settings;
    expect(saved).toMatchObject({ invoiceVatMode: 'exempt', invoiceVatRatePercent: null, invoiceExemptionBasisKind: 'other_statute', invoiceExemptionBasis: 'Example Act, section 1' });
    expect(await readSettings()).toMatchObject(saved);
  });

  it('replaces every field when the complete set is sent', async () => {
    expect((await saveSettings(newerSeller)).status).toBe(200);

    expect((await saveSettings(loadedSeller)).status).toBe(200);

    expect(await readSettings()).toMatchObject(loadedSeller);
  });
});

describe('checkout return origins over HTTP', () => {
  const save = async (body: unknown) => {
    const response = await saveSettings(body);
    return { status: response.status, body: z.unknown().parse(await response.json()) };
  };

  it('answers 409 to an outdated copy and still replaces the list when only the complete value is sent', async () => {
    const read = ['https://shop.example.test', 'https://old.example.test'];
    expect(await save({ checkoutReturnOrigins: read })).toMatchObject({ status: 200 });
    const updated = await save({ checkoutReturnOrigins: ['https://shop.example.test'], startedFrom: { checkoutReturnOrigins: read } });
    expect(updated).toMatchObject({ status: 200, body: { data: { settings: { checkoutReturnOrigins: ['https://shop.example.test'] } } } });
    expect(updated).not.toHaveProperty('body.data.settings.startedFrom');

    expect(await save({ checkoutReturnOrigins: [...read, 'https://extra.example.test'], startedFrom: { checkoutReturnOrigins: read } }))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'outdated_copy' } } } });
    expect((await deps.tenants.findSettings('acme'))?.checkoutReturnOrigins).toEqual(['https://shop.example.test']);

    expect(await save({ checkoutReturnOrigins: read })).toMatchObject({ status: 200, body: { data: { settings: { checkoutReturnOrigins: read } } } });
  });

  it('refuses an address with a path as a starting point', async () => {
    expect(await save({ checkoutReturnOrigins: [], startedFrom: { checkoutReturnOrigins: ['https://shop.example.test/cart'] } }))
      .toMatchObject({ status: 400 });
  });
});
