import type { Meta, StoryObj } from '@storybook/react-vite';
import type { SyntheticEvent } from 'react';

import type { Language } from '#core/domain/index.js';
import type { StorefrontCataloguePrice, StorefrontCatalogueProduct } from '#core/domain/storefront-catalogue.js';
import { storefrontImagePath } from '#core/domain/storefront-image.js';
import type { StorefrontSalesLink } from '#core/domain/storefront-sales-link.js';
import { storefrontBrandStylesheet, type StorefrontShell } from '#core/domain/storefront-shell.js';

import { renderStorefrontPage, type StorefrontPage } from './storefront-pages.js';

const shell = (language: Language): StorefrontShell => ({
  name: 'Acme Studio',
  language,
  logo: null,
  faviconPath: null,
  accent: { light: '#0f766e', dark: '#5eead4' },
  termsUrl: 'https://example.com/terms',
  privacyUrl: 'https://example.com/privacy',
  supportUrl: 'https://example.com/support',
  socialLinks: [{ label: 'Video channel', url: 'https://video.example.com/acme' }],
});

const catalogue = (products: StorefrontCatalogueProduct[]): StorefrontPage =>
  ({ kind: 'catalogue', products, host: window.location.host, memberAreaUrl: 'https://members.example.com/' });

const emptyCatalogue = catalogue([]);

const price = (amountCents: number, terms: Partial<StorefrontCataloguePrice> = {}): StorefrontCataloguePrice =>
  ({ kind: 'one_time', interval: null, amountCents, currency: 'PLN', from: false, ...terms });

const STORED_COVER = '/api/public/assets/product-cover/5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90.webp';

const STORED_COVER_FIXTURE = '/api/public/assets/product-cover/field-guide.webp';

const filledCatalogue = catalogue([
  { id: 'watercolour-basics', title: 'Watercolour basics', coverUrl: STORED_COVER, price: price(19900), stock: 'available' },
  { id: 'linen-sketchbook', title: 'Linen sketchbook', coverUrl: '/api/public/assets/product-gallery/stand-front.svg', price: price(4900, { from: true }), stock: 'low' },
  { id: 'studio-membership', title: 'Studio membership', coverUrl: null, price: price(3900, { kind: 'recurring', interval: 'month' }), stock: 'available' },
  { id: 'autumn-print', title: 'Autumn print, signed and numbered, on heavyweight cotton paper', coverUrl: null, price: price(25000), stock: 'sold_out' },
  { id: 'sample-lesson', title: 'Sample lesson', coverUrl: null, price: price(0), stock: 'available' },
]);

const salesLinkPage = (stock: StorefrontSalesLink['stock']): StorefrontPage => ({
  kind: 'sales_link',
  host: window.location.host,
  checkoutUrl: 'https://pay.example.com/offer/watercolour-starter-set',
  salesLink: {
    slug: 'watercolour-starter-set',
    heading: 'Watercolour starter set',
    descriptionHtml: '<p>Everything for the first month of painting, in <strong>one order</strong>.</p><h2>In the set</h2><ul><li><p>The Watercolour basics course</p></li><li><p>A linen sketchbook with cotton paper</p></li></ul>',
    descriptionText: 'Everything for the first month of painting, in one order.',
    coverUrl: null,
    price: price(22900),
    stock,
  },
});

const storyDocument = (page: StorefrontPage, language: Language, scheme: 'light' | 'dark'): string => {
  const brand = shell(language);
  return renderStorefrontPage({ shell: brand, page, cataloguePath: '/', storefront: { origin: 'https://shop.example.com', cataloguePath: '/' }, nonce: 'story' })
    .replace('<link rel="stylesheet" href="/brand.css">', `<style>${storefrontBrandStylesheet(brand.accent)}</style>`)
    .replace(storefrontImagePath({ kind: 'product_cover', productId: 'watercolour-basics' }), STORED_COVER_FIXTURE)
    .replaceAll('@media (prefers-color-scheme: dark)', scheme === 'dark' ? '@media all' : '@media not all');
};

const fitToDocument = ({ currentTarget }: SyntheticEvent<HTMLIFrameElement>) => {
  const root = currentTarget.contentDocument?.documentElement;
  if (root !== undefined) currentTarget.style.height = `${String(root.scrollHeight)}px`;
};

const frame = (page: StorefrontPage, scheme: 'light' | 'dark', language: Language = 'en') => (
  <iframe
    title="Storefront page"
    srcDoc={storyDocument(page, language, scheme)}
    onLoad={fitToDocument}
    style={{ colorScheme: scheme, display: 'block', border: 0, width: '100%', height: '100vh' }}
  />
);

const meta = {
  title: 'Pages/StorefrontShell',
  parameters: { layout: 'fullscreen', serverHtml: true },
  render: () => frame(emptyCatalogue, 'light'),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const CatalogueLightDesktop: Story = { globals: { viewport: { value: 'desktop' } } };
export const CatalogueDarkMobile: Story = { render: () => frame(emptyCatalogue, 'dark'), globals: { viewport: { value: 'mobile' } } };
export const CatalogueProductsLightDesktop: Story = { render: () => frame(filledCatalogue, 'light'), globals: { viewport: { value: 'desktop' } } };
export const CatalogueProductsDarkMobile: Story = { render: () => frame(filledCatalogue, 'dark'), globals: { viewport: { value: 'mobile' } } };
export const NotFoundLightMobile: Story = { render: () => frame({ kind: 'not_found' }, 'light'), globals: { viewport: { value: 'mobile' } } };
export const NotFoundPolishDarkDesktop: Story = { render: () => frame({ kind: 'not_found' }, 'dark', 'pl'), globals: { viewport: { value: 'desktop' } } };
export const SalesLinkLightDesktop: Story = { render: () => frame(salesLinkPage('available'), 'light'), globals: { viewport: { value: 'desktop' } } };
export const SalesLinkSoldOutDarkMobile: Story = { render: () => frame(salesLinkPage('sold_out'), 'dark'), globals: { viewport: { value: 'mobile' } } };
