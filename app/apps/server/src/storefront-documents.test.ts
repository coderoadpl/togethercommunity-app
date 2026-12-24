import { describe, expect, it, vi } from 'vitest';

import { z } from 'zod';

import { publicOfferOutputSchema } from '#core/contract/index.js';
import { tenantSettingsSchema, type Product, type Tenant, type TenantSettings } from '#core/domain/index.js';
import { storefrontCatalogueSourceSchema } from '#core/domain/storefront-catalogue.js';
import type { StorefrontCatalogueDeps } from '#core/server/index.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontDocumentRenderer } from './storefront-documents.js';
import type { StorefrontDocumentRequest } from './surface-document-guard.js';

const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const settings = (overrides: Partial<TenantSettings> = {}): TenantSettings => ({
  ...tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null }),
  ...overrides,
});
const request = (overrides: Partial<StorefrontDocumentRequest> = {}): StorefrontDocumentRequest => ({
  tenant,
  settings: settings(),
  document: 'catalogue',
  cataloguePath: '/',
  url: new URL('https://shop.example.net/'),
  host: 'shop.example.net',
  nonce: 'nonce-one',
  checkoutOrigin: 'https://pay.example.net',
  memberOrigin: 'https://members.example.net',
  ...overrides,
});
const poster: Product = {
  id: 'poster', tenantId: 't-acme', type: 'physical', slug: 'poster', title: 'Poster', description: '', coverUrl: null,
  priceCents: 4900, currency: 'EUR', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  published: true, accessItems: [], legacyId: null, createdAt: '1998-07-12T00:00:00.000Z',
};
const offerDeps = (products: Product[]): StorefrontCatalogueDeps => ({
  courses: { list: async () => [] },
  lessons: { listPreviews: async () => [] },
  products: { listPublishedByTenant: vi.fn(async (tenantId: string) => products.filter((candidate) => candidate.tenantId === tenantId)) },
  prices: { listActiveByProducts: async () => [] },
  tenants: { findSettings: async () => null },
});
const render = storefrontDocumentRenderer(offerDeps([poster]));

const fieldPaths = (schema: z.ZodTypeAny, prefix = ''): string[] => {
  if (schema instanceof z.ZodDefault) return fieldPaths(schema.removeDefault(), prefix);
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) return fieldPaths(schema.unwrap(), prefix);
  if (schema instanceof z.ZodArray) return fieldPaths(schema.element, `${prefix}[]`);
  if (schema instanceof z.ZodObject) {
    const shape: z.ZodRawShape = schema.shape;
    return Object.entries(shape).flatMap(([key, field]) => fieldPaths(field, `${prefix}.${key}`));
  }
  return [prefix];
};

describe('storefront documents', () => {
  it('can render only product fields the public offer route answers', () => {
    const offered = fieldPaths(publicOfferOutputSchema.shape.products);
    const rendered = fieldPaths(storefrontCatalogueSourceSchema);

    expect(rendered).toEqual([
      '[].id', '[].title', '[].coverUrl', '[].priceCents', '[].currency',
      '[].prices[].kind', '[].prices[].interval', '[].prices[].amountCents', '[].prices[].currency',
      '[].stock.soldOut', '[].stock.low', '[].variants[].productId', '[].variants[].soldOut',
    ]);
    expect(rendered.filter((path) => !offered.includes(path))).toEqual([]);
  });

  it('answers the catalogue with 200 and every other storefront page with the not-found page and 404', async () => {
    const catalogue = await render(request());
    const notFound = await render(request({ document: 'storefront', url: new URL('https://shop.example.net/p/one') }));

    expect(catalogue.status).toBe(200);
    expect(notFound.status).toBe(404);
    for (const response of [catalogue, notFound]) {
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(await catalogue.text()).toContain('Poster');
    expect(await notFound.text()).toContain(storefrontCopyEn.notFoundMessage);
  });

  it('serves the brand stylesheet as CSS from the validated accent', async () => {
    const response = await render(request({
      document: 'stylesheet',
      settings: settings({ accentColor: '#aabbcc', accentLight: 'red;}</style>' }),
    }));
    const css = await response.text();

    expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(css).toContain('--brand-accent-light-scheme: #aabbcc;');
    expect(css).not.toContain('red');
  });

  it('hands a sales link on a storefront host to the Checkout origin', async () => {
    const response = await render(request({
      document: 'offer_page',
      url: new URL('https://shop.example.net/offer/bundle?utm_source=mail'),
    }));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://pay.example.net/offer/bundle?utm_source=mail');
  });

  it('links the member area origin from the catalogue of a workspace without products', async () => {
    const response = await storefrontDocumentRenderer(offerDeps([]))(request());
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(storefrontCopyEn.catalogueEmpty);
    expect(html).toContain('<a href="https://members.example.net/">');
  });

  it('reads the offer of the requested workspace only for the catalogue', async () => {
    const deps = offerDeps([{ ...poster, tenantId: 't-other', title: 'Other workspace' }]);
    const renderer = storefrontDocumentRenderer(deps);
    for (const document of ['storefront', 'offer_page', 'stylesheet'] as const) await renderer(request({ document }));
    expect(deps.products.listPublishedByTenant).not.toHaveBeenCalled();

    const html = await (await renderer(request())).text();

    expect(deps.products.listPublishedByTenant).toHaveBeenCalledExactlyOnceWith('t-acme');
    expect(html).not.toContain('Other workspace');
  });

  it('answers a failed offer read with the error status and no page', async () => {
    const deps: StorefrontCatalogueDeps = {
      ...offerDeps([poster]),
      products: { listPublishedByTenant: async () => [Object.assign({ ...poster }, { title: null })] },
    };
    const response = await storefrontDocumentRenderer(deps)(request());

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
