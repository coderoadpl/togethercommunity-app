import type { Meta, StoryObj } from '@storybook/react-vite';
import type { SyntheticEvent } from 'react';

import type { Language } from '#core/domain/index.js';
import type { StorefrontCart, StorefrontCartItem } from '#core/domain/storefront-cart.js';
import type { StorefrontCataloguePrice, StorefrontCatalogueProduct } from '#core/domain/storefront-catalogue.js';
import { storefrontImagePath } from '#core/domain/storefront-image.js';
import type { StorefrontProduct } from '#core/domain/storefront-product.js';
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
  { id: 'watercolour-basics', slug: 'watercolour-basics', title: 'Watercolour basics', coverUrl: STORED_COVER, price: price(19900), stock: 'available' },
  { id: 'linen-sketchbook', slug: 'linen-sketchbook', title: 'Linen sketchbook', coverUrl: '/api/public/assets/product-gallery/stand-front.svg', price: price(4900, { from: true }), stock: 'low' },
  { id: 'studio-membership', slug: 'studio-membership', title: 'Studio membership', coverUrl: null, price: price(3900, { kind: 'recurring', interval: 'month' }), stock: 'available' },
  { id: 'autumn-print', slug: 'autumn-print', title: 'Autumn print, signed and numbered, on heavyweight cotton paper', coverUrl: null, price: price(25000), stock: 'sold_out' },
  { id: 'sample-lesson', slug: 'sample-lesson', title: 'Sample lesson', coverUrl: null, price: price(0), stock: 'available' },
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
    selections: [],
  },
});

const printVariants = [
  { slug: 'autumn-print', label: '30 × 40 cm', soldOut: false },
  { slug: 'autumn-print-large', label: '50 × 70 cm', soldOut: false },
  { slug: 'autumn-print-framed', label: '50 × 70 cm, framed', soldOut: true },
];

const autumnPrint: StorefrontProduct = {
  id: 'autumn-print',
  slug: 'autumn-print',
  title: 'Autumn print, signed and numbered',
  descriptionHtml: '<p>Printed on <strong>heavyweight cotton paper</strong> in a run of two hundred.</p><ul><li>Signed by the artist</li><li>Packed flat</li></ul>',
  descriptionText: 'Printed on heavyweight cotton paper in a run of two hundred.',
  images: [{ url: STORED_COVER, alt: 'The print on a wall' }, ...['front', 'side'].map((view) => ({ url: `/api/public/assets/product-gallery/stand-${view}.svg`, alt: '' }))],
  price: price(25000),
  otherPrices: [],
  vat: { rate: 23, exemptionBasis: null },
  delivery: { kind: 'shipping', rates: [
    { label: 'Courier', amountCents: 1500, freeFromCents: 30000, currency: 'PLN', estimateDays: { min: 1, max: 2 } },
    { label: 'Parcel locker', amountCents: 1200, freeFromCents: null, currency: 'PLN', estimateDays: null },
  ] },
  safety: {
    manufacturer: { name: 'Example Print House', address: '1 Example Street, Warsaw', email: 'safety@example.com' },
    responsiblePerson: null, model: 'AP-200', batch: null, warningsHtml: '<p>Keep away from open flame.</p>', instructionsUrl: 'https://example.com/instructions.pdf',
  },
  variants: printVariants.map((variant) => ({ ...variant, current: variant.slug === 'autumn-print' })),
  stock: 'available',
  maxQuantity: 10,
  singlePiece: false,
  cartable: true,
};

const productPage = (product: StorefrontProduct, quantity = 1): StorefrontPage =>
  ({ kind: 'product', product, host: window.location.host, cartOrigin: window.location.origin, quantity, quantityRefusal: null });

const soldOutPrint: StorefrontProduct = {
  ...autumnPrint,
  slug: 'autumn-print-framed',
  variants: printVariants.map((variant) => ({ ...variant, current: variant.slug === 'autumn-print-framed' })),
  stock: 'sold_out',
  maxQuantity: 0,
  cartable: false,
};

const cartPage = (cart: StorefrontCart): StorefrontPage => ({ kind: 'cart', cart, cartOrigin: window.location.origin });

const emptyCart = cartPage({ items: [], handoff: null });

const cartItems: StorefrontCartItem[] = [
  { productId: 'autumn-print', slug: 'autumn-print', title: 'Autumn print, signed and numbered', quantity: 2, offerTerms: '', state: 'ready', unitPrice: { amountCents: 25000, currency: 'PLN' }, maxQuantity: 10 },
  { productId: 'watercolour-basics', slug: 'watercolour-basics', title: 'Watercolour basics', quantity: 1, offerTerms: '', state: 'ready', unitPrice: { amountCents: 19900, currency: 'PLN' }, maxQuantity: 1 },
];

const filledCart = cartPage({
  items: cartItems,
  handoff: { kind: 'open', id: 'story', address: 'https://pay.example.com/checkout/cart/pay', total: { amountCents: 69900, currency: 'PLN' } },
});

const blockedCart = cartPage({
  items: [
    ...cartItems,
    { productId: 'linen-sketchbook', slug: 'linen-sketchbook', title: 'Linen sketchbook', quantity: 4, offerTerms: '', state: 'above_maximum', unitPrice: { amountCents: 4900, currency: 'PLN' }, maxQuantity: 2 },
    { productId: 'autumn-print-framed', slug: 'autumn-print-framed', title: 'Autumn print, framed', quantity: 1, offerTerms: '', state: 'sold_out' },
    { productId: 'retired-print', quantity: 1, offerTerms: '', state: 'missing' },
  ],
  handoff: { kind: 'blocked', reason: 'lines' },
});

const asShownByItsScript = (html: string): string => html
  .replace(/<script nonce="[^"]*">.*<\/script>/su, '')
  .replace('<html ', '<html data-scripts ')
  .replace('data-testid="storefront-cart" hidden', 'data-testid="storefront-cart"');

const storyDocument = (page: StorefrontPage, language: Language, scheme: 'light' | 'dark'): string => {
  const brand = shell(language);
  const html = renderStorefrontPage({ shell: brand, page, cataloguePath: '/', storefront: { origin: 'https://shop.example.com', cataloguePath: '/' }, nonce: 'story' });
  return asShownByItsScript(html)
    .replace('<link rel="stylesheet" href="/brand.css">', `<style>${storefrontBrandStylesheet(brand.accent)}</style>`)
    .replace(storefrontImagePath({ kind: 'product_cover', productId: 'watercolour-basics' }), STORED_COVER_FIXTURE)
    .replaceAll(storefrontImagePath({ kind: 'product_page', productId: 'autumn-print', position: 0 }), STORED_COVER_FIXTURE)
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
export const ProductLightDesktop: Story = { render: () => frame(productPage(autumnPrint, 2), 'light'), globals: { viewport: { value: 'desktop' } } };
export const ProductDarkMobile: Story = { render: () => frame(productPage(autumnPrint), 'dark'), globals: { viewport: { value: 'mobile' } } };
export const ProductSoldOutLightMobile: Story = { render: () => frame(productPage(soldOutPrint), 'light'), globals: { viewport: { value: 'mobile' } } };
export const ProductSoldOutPolishDarkDesktop: Story = { render: () => frame(productPage(soldOutPrint), 'dark', 'pl'), globals: { viewport: { value: 'desktop' } } };
export const CartEmptyLightMobile: Story = { render: () => frame(emptyCart, 'light'), globals: { viewport: { value: 'mobile' } } };
export const CartEmptyPolishDarkDesktop: Story = { render: () => frame(emptyCart, 'dark', 'pl'), globals: { viewport: { value: 'desktop' } } };
export const CartLightDesktop: Story = { render: () => frame(filledCart, 'light'), globals: { viewport: { value: 'desktop' } } };
export const CartBlockedDarkMobile: Story = { render: () => frame(blockedCart, 'dark'), globals: { viewport: { value: 'mobile' } } };
