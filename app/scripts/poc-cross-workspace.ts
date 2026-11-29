import assert from 'node:assert/strict';

import type { ZodTypeAny, output } from 'zod';

import {
  API_KEY_HEADER,
  API_ROUTES,
  SHOP_CATALOG_ROUTES,
  TENANT_HEADER,
  apiKeysShopManagementCreateOutputSchema,
  apiKeysShopManagementRevokeOutputSchema,
  looseEnvelopeSchema,
  membersListOutputSchema,
  myProductsOutputSchema,
  ordersListOutputSchema,
  postOutputSchema,
  productsCreateOutputSchema,
  productsListOutputSchema,
  shopCatalogContracts,
  spaceFeedOutputSchema,
  spaceOutputSchema,
} from '#core/contract/index.js';

import { createAuthE2eTransport } from './auth-e2e-transport.js';

interface WorkspaceSessions {
  alfaStaff: string;
  alfaMember: string;
  betaStaff: string;
}

type Endpoint = { method: string; path: string };
type RequestHeaders = Record<string, string>;

const session = (token: string): RequestHeaders => ({ authorization: `Bearer ${token}` });

const readEnvelope = async (response: Response, label: string) => {
  const raw: unknown = await response.json().catch(() => null);
  const parsed = looseEnvelopeSchema.safeParse(raw);
  assert.ok(parsed.success, `${label}: expected an API envelope`);
  return { raw, envelope: parsed.data };
};

const expectSuccess = async <S extends ZodTypeAny>(pending: Promise<Response>, schema: S, label: string): Promise<output<S>> => {
  const response = await pending;
  assert.equal(response.status, 200, `${label}: expected HTTP 200, got ${response.status}`);
  const { envelope } = await readEnvelope(response, label);
  assert.ok(envelope.ok, `${label}: expected a success envelope`);
  const result = schema.safeParse(envelope.data);
  assert.ok(result.success, `${label}: unexpected success data shape`);
  return result.data;
};

const expectDenied = async (pending: Promise<Response>, status: 401 | 403, label: string): Promise<void> => {
  const response = await pending;
  assert.equal(response.status, status, `${label}: expected HTTP ${status}, got ${response.status}`);
  const { raw, envelope } = await readEnvelope(response, label);
  assert.ok(!envelope.ok, `${label}: expected an error envelope`);
  assert.equal(envelope.error.code, status === 401 ? 'unauthorized' : 'forbidden', `${label}: wrong error code`);
  assert.ok(typeof raw === 'object' && raw !== null && !Object.hasOwn(raw, 'data'), `${label}: response exposed data`);
  assert.ok(envelope.error.details === undefined, `${label}: error exposed details`);
};

export const verifyCrossWorkspaceAccess = async (
  port: number,
  sessions: WorkspaceSessions,
  alfaProductId: string,
): Promise<void> => {
  const base = `http://localhost:${port}`;
  const requests = (workspace?: 'alfa' | 'beta') => {
    const origin = workspace === undefined ? base : `http://${workspace}.localhost:${port}`;
    const { request } = createAuthE2eTransport(base, origin, 5_000);
    return (route: Endpoint, headers: RequestHeaders, input?: unknown): Promise<Response> => request(new URL(route.path, base), {
      method: route.method,
      headers: input === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: input === undefined ? null : JSON.stringify(input),
    });
  };
  const alfa = requests('alfa');
  const beta = requests('beta');
  const selector = requests();
  const alfaStaff = session(sessions.alfaStaff);
  const alfaMember = session(sessions.alfaMember);
  const betaStaff = session(sessions.betaStaff);
  const createInput = shopCatalogContracts.createProduct.input.parse({ title: 'Isolation control', priceCents: 100 });
  const rejectedProduct = { ...createInput, title: 'Isolation denied product' };

  await expectSuccess(beta(API_ROUTES.orders, betaStaff), ordersListOutputSchema, 'beta staff lists own orders');
  const betaMembers = await expectSuccess(beta(API_ROUTES.members, betaStaff), membersListOutputSchema, 'beta staff lists own members');
  assert.ok(betaMembers.members.length > 0, 'beta staff member list is missing the owner fixture');
  const { product } = await expectSuccess(beta(API_ROUTES.productsCreate, betaStaff, createInput), productsCreateOutputSchema, 'beta staff creates an own product');
  assert.equal(product.title, createInput.title, 'beta staff product control did not create the fixture');

  await expectDenied(beta(API_ROUTES.orders, alfaStaff), 403, 'alfa staff cannot list beta orders on the beta host');
  await expectDenied(beta(API_ROUTES.productsCreate, alfaStaff, rejectedProduct), 403, 'alfa staff cannot create a beta product');
  await expectDenied(beta(API_ROUTES.members, alfaStaff), 403, 'alfa staff cannot list beta members');
  const betaSelection = { [TENANT_HEADER]: 'beta' };
  await expectSuccess(selector(API_ROUTES.orders, { ...betaStaff, ...betaSelection }), ordersListOutputSchema, 'beta staff selects beta on the base host');
  await expectDenied(selector(API_ROUTES.orders, { ...alfaStaff, ...betaSelection }), 403, 'alfa staff cannot list beta orders through tenant selection');

  const alfaProducts = await expectSuccess(alfa(API_ROUTES.myProducts, alfaMember), myProductsOutputSchema, 'alfa member reads their own grants');
  assert.ok(alfaProducts.products.some(({ id }) => id === alfaProductId), 'alfa member control is missing the granted product');
  const { space } = await expectSuccess(beta(API_ROUTES.spacesCreate, betaStaff, {
    slug: 'isolation-fixture', name: 'Isolation fixture', visibility: 'members',
  }), spaceOutputSchema, 'beta staff creates a members-only space');
  const { post } = await expectSuccess(beta(API_ROUTES.postsCreate, betaStaff, {
    contextKind: 'space', contextId: space.id, body: 'Private fixture post',
  }), postOutputSchema, 'beta staff creates a private post');
  const feedRoute = { ...API_ROUTES.spaceFeed, path: API_ROUTES.spaceFeed.path.replace(':spaceId', encodeURIComponent(space.id)) };
  const { feed } = await expectSuccess(beta(feedRoute, betaStaff), spaceFeedOutputSchema, 'beta staff reads own members-only feed');
  assert.ok(feed.items.some(({ id }) => id === post.id), 'beta private feed is missing its fixture post');
  await expectDenied(beta(feedRoute, alfaMember), 403, 'alfa member cannot read the beta members-only feed');

  const { apiKey, secret } = await expectSuccess(alfa(API_ROUTES.apiKeysShopManagementCreate, alfaStaff, {
    name: 'Isolation fixture', scopes: ['shop:catalog:read'], expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }), apiKeysShopManagementCreateOutputSchema, 'alfa staff issues a read-only shop key');
  const keyHeaders = { [API_KEY_HEADER]: secret };
  const ownCatalog = await expectSuccess(alfa(SHOP_CATALOG_ROUTES.listProducts, keyHeaders), productsListOutputSchema, 'active alfa key reads the alfa catalog');
  assert.ok(ownCatalog.products.some(({ id }) => id === alfaProductId), 'alfa key control did not return the alfa catalog');
  await expectDenied(beta(SHOP_CATALOG_ROUTES.listProducts, keyHeaders), 401, 'alfa key cannot read the beta catalog');
  await expectDenied(alfa(SHOP_CATALOG_ROUTES.createProduct, keyHeaders, rejectedProduct), 403, 'read-only alfa key cannot create a product');
  const revokeRoute = { ...API_ROUTES.apiKeysShopManagementRevoke, path: API_ROUTES.apiKeysShopManagementRevoke.path.replace(':id', encodeURIComponent(apiKey.id)) };
  const revoked = await expectSuccess(alfa(revokeRoute, alfaStaff), apiKeysShopManagementRevokeOutputSchema, 'alfa staff revokes the shop key');
  assert.ok(revoked.apiKey.id === apiKey.id && revoked.apiKey.revokedAt !== null, 'revocation did not mark the fixture key as revoked');
  await expectDenied(alfa(SHOP_CATALOG_ROUTES.listProducts, keyHeaders), 401, 'revoked alfa key cannot read its own catalog');

  const [alfaCatalog, betaCatalog] = await Promise.all([
    expectSuccess(alfa(API_ROUTES.products, alfaStaff), productsListOutputSchema, 'alfa staff checks the alfa catalog'),
    expectSuccess(beta(API_ROUTES.products, betaStaff), productsListOutputSchema, 'beta staff checks the beta catalog'),
  ]);
  assert.ok([...alfaCatalog.products, ...betaCatalog.products].every(({ title }) => title !== rejectedProduct.title), 'a denied write persisted a product');
};
