import { describe, expect, it } from 'vitest';

import { resolveCancelReturnUrl, salesLinkInputSchema, salesLinkOfferSchema, salesLinkSchema, salesLinkUpdateSchema } from './sales-link.js';

const input = { slug: 'bundle', title: 'Bundle', heading: 'Your bundle', productIds: ['product'] };
const configured = 'https://sales.example/offer#buy';
const oversized = `https://sales.example/${'x'.repeat(2001 - 'https://sales.example/'.length)}`;

describe('sales-link cancel return URL', () => {
  it('accepts and trims an optional nullable https address across management schemas', () => {
    const fields = { ...input, cancelReturnUrl: `  ${configured}  ` };
    expect(salesLinkInputSchema.parse(fields).cancelReturnUrl).toBe(configured);
    expect(salesLinkUpdateSchema.parse({ ...fields, id: 'link', expectedRevision: 1 }).cancelReturnUrl).toBe(configured);
    expect(salesLinkSchema.parse({ ...fields, id: 'link', tenantId: 'workspace', revision: 1, createdAt: '2026-10-12T12:00:00.000Z', updatedAt: '2026-10-12T12:00:00.000Z' }).cancelReturnUrl).toBe(configured);
    expect(salesLinkInputSchema.parse(input)).not.toHaveProperty('cancelReturnUrl');
    expect(salesLinkInputSchema.parse({ ...input, cancelReturnUrl: null }).cancelReturnUrl).toBeNull();
    expect(salesLinkOfferSchema.shape.salesLink.shape).not.toHaveProperty('cancelReturnUrl');
  });

  it.each(['', '   '])('normalizes an empty address %j to null', (cancelReturnUrl) => {
    expect(salesLinkInputSchema.parse({ ...input, cancelReturnUrl }).cancelReturnUrl).toBeNull();
  });

  it.each(['http://sales.example/offer', 'javascript:alert(1)', '/offer', oversized])('rejects invalid configured address %s', (cancelReturnUrl) => {
    expect(salesLinkInputSchema.safeParse({ ...input, cancelReturnUrl }).success).toBe(false);
  });

  it('accepts exactly 2000 characters', () => {
    expect(salesLinkInputSchema.safeParse({ ...input, cancelReturnUrl: oversized.slice(0, 2000) }).success).toBe(true);
  });
});

describe('sales-link variant and cover fields', () => {
  const variant = { variantGroup: 'volumes', variantLabel: 'Volume 1' };
  const update = { ...input, id: 'link', expectedRevision: 1 };

  it('accepts an omitted or null pair, and trims a complete pair', () => {
    expect(salesLinkInputSchema.parse(input)).not.toHaveProperty('variantGroup');
    expect(salesLinkInputSchema.parse({ ...input, variantGroup: null, variantLabel: null })).toMatchObject({ variantGroup: null, variantLabel: null });
    expect(salesLinkInputSchema.parse({ ...input, variantGroup: ' volumes ', variantLabel: ' Volume 1 ' })).toMatchObject(variant);
  });

  it.each([
    { variantGroup: 'volumes' }, { variantLabel: 'Volume 1' }, { ...variant, variantLabel: null },
    { ...variant, variantGroup: 'Not a slug' }, { ...variant, variantGroup: 'a'.repeat(61) },
    { ...variant, variantLabel: ' ' }, { ...variant, variantLabel: 'a'.repeat(61) },
  ])('refuses malformed or unpaired variant fields %j', (fields) => {
    expect(salesLinkInputSchema.safeParse({ ...input, ...fields }).success).toBe(false);
  });

  it('leaves both fields optional in a patch without accepting an explicitly mismatched pair', () => {
    const omitted = salesLinkUpdateSchema.parse(update);
    for (const field of ['variantGroup', 'variantLabel', 'coverUrl']) expect(omitted).not.toHaveProperty(field);
    expect(salesLinkUpdateSchema.parse({ ...update, variantLabel: 'Volume 2', coverUrl: null })).toMatchObject({ variantLabel: 'Volume 2', coverUrl: null });
    expect(salesLinkUpdateSchema.safeParse({ ...update, variantGroup: null, variantLabel: 'Volume 2' }).success).toBe(false);
  });

  it.each(['/api/public/assets/product-cover/cover.png', 'https://images.example.test/cover.png'])('accepts product cover address %s', (coverUrl) => {
    expect(salesLinkInputSchema.parse({ ...input, coverUrl: `  ${coverUrl}  ` }).coverUrl).toBe(coverUrl);
    expect(salesLinkUpdateSchema.parse({ ...update, coverUrl }).coverUrl).toBe(coverUrl);
  });

  it.each(['not-a-url', 'javascript:alert(1)', 'data:image/png;base64,YQ=='])('rejects invalid cover address %s', (coverUrl) => {
    expect(salesLinkInputSchema.safeParse({ ...input, coverUrl }).success).toBe(false);
    expect(salesLinkUpdateSchema.safeParse({ ...update, coverUrl }).success).toBe(false);
  });
});

describe('resolveCancelReturnUrl', () => {
  it.each([
    'https://sales.example/another?source=offer#buy',
    'https://SALES.example:443/offer#section',
  ])('accepts a same-origin https request %s without changing its text', (requested) => {
    expect(resolveCancelReturnUrl(configured, requested)).toBe(requested);
  });

  it.each([
    undefined,
    '',
    'https://other.example/offer',
    'https://sales.example:444/offer',
    'http://sales.example/offer',
    'ftp://sales.example/offer',
    'javascript:alert(1)',
    '/offer',
    'https://sales.example.other.example/offer',
    'https://sales.example@other.example/offer',
    oversized,
  ])('falls back to the configured address for %s', (requested) => {
    expect(resolveCancelReturnUrl(configured, requested)).toBe(configured);
  });

  it('refuses user info on the configured origin', () => {
    expect(resolveCancelReturnUrl(configured, 'https://buyer@sales.example/offer')).toBe(configured);
  });

  it('accepts the origins the workspace controls besides the configured one', () => {
    const workspace = ['https://shop.example', 'https://pay.example'];
    expect(resolveCancelReturnUrl(configured, 'https://shop.example/basket', workspace)).toBe('https://shop.example/basket');
    expect(resolveCancelReturnUrl(configured, 'https://PAY.example/basket', workspace)).toBe('https://PAY.example/basket');
    expect(resolveCancelReturnUrl(configured, 'https://shop.example.other.example/basket', workspace)).toBe(configured);
    expect(resolveCancelReturnUrl(configured, 'https://buyer@shop.example/basket', workspace)).toBe(configured);
    expect(resolveCancelReturnUrl(configured, 'http://shop.example/basket', workspace)).toBe(configured);
  });

  it('accepts a workspace origin when no cancel address is configured', () => {
    expect(resolveCancelReturnUrl(null, 'https://shop.example/basket', ['https://shop.example'])).toBe('https://shop.example/basket');
    expect(resolveCancelReturnUrl(null, 'https://other.example/basket', ['https://shop.example'])).toBeUndefined();
  });

  it.each([undefined, null])('returns undefined without configuration %s, even with a request', (value) => {
    expect(resolveCancelReturnUrl(value)).toBeUndefined();
    expect(resolveCancelReturnUrl(value, configured)).toBeUndefined();
  });
});
