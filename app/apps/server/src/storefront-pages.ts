import type { Language } from '#core/domain/index.js';
import { serializeJsonForScript } from '#core/domain/markup-escape.js';
import { STOREFRONT_CART_PATH } from '#core/domain/storefront-cart-lines.js';
import type { StorefrontCatalogueProduct } from '#core/domain/storefront-catalogue.js';
import {
  storefrontDescription,
  storefrontLinkPreview,
  storefrontProductTags,
  storefrontSalesLinkPath,
  type StorefrontAddress,
  type StorefrontPageTags,
} from '#core/domain/storefront-discovery.js';
import { storefrontImageSource } from '#core/domain/storefront-image.js';
import type { StorefrontSalesLink } from '#core/domain/storefront-sales-link.js';
import { sameHostAssetPath, type StorefrontShell } from '#core/domain/storefront-shell.js';
import { storefrontProductPath } from '#core/domain/surface-path.js';

import { storefrontCopyEn, type StorefrontMessages } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { STOREFRONT_LIVE_STOCK_SCRIPT } from './storefront-live-stock-script.js';
import { escapeHtml, priceLabel, stockLabel } from './storefront-markup.js';
import { CART_PAGE_STYLES, cartPageMarkup, type StorefrontCartPage } from './storefront-cart-page.js';
import { STOREFRONT_CART_SCRIPT } from './storefront-cart-script.js';
import { PRODUCT_PAGE_STYLES, productPageMarkup, productPreviewImage, type StorefrontProductPage } from './storefront-product-page.js';
import { STOREFRONT_PRODUCT_SCRIPT } from './storefront-product-script.js';

const storefrontCopy = (language: Language): StorefrontMessages => language === 'pl' ? storefrontCopyPl : storefrontCopyEn;

export type StorefrontPage =
  | { kind: 'catalogue'; products: StorefrontCatalogueProduct[]; host: string; memberAreaUrl: string }
  | { kind: 'sales_link'; salesLink: StorefrontSalesLink; host: string; checkoutUrl: string }
  | StorefrontProductPage
  | StorefrontCartPage
  | { kind: 'not_found' };

const SHELL_STYLES = `
:root {
  color-scheme: light dark;
  --background: #f6f7f9;
  --surface: #ffffff;
  --text: #1d2129;
  --muted: #5f6673;
  --border: #e1e4ea;
  --accent: var(--brand-accent, #4f46e5);
}
@media (prefers-color-scheme: dark) {
  :root {
    --background: #101217;
    --surface: #1a1d24;
    --text: #f2f3f5;
    --muted: #b4bac6;
    --border: #343a46;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--background);
  color: var(--text);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
a { color: var(--accent); }
.skip-link { position: absolute; left: -9999px; }
.skip-link:focus { left: 16px; top: 16px; padding: 8px 12px; background: var(--surface); }
.site-header, .site-footer { background: var(--surface); border-color: var(--border); border-style: solid; border-width: 0; }
.site-header { border-bottom-width: 1px; }
.site-footer { border-top-width: 1px; color: var(--muted); font-size: 14px; }
.bar { width: 100%; max-width: 1080px; margin: 0 auto; padding: 16px 20px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; }
.brand { display: inline-flex; align-items: center; gap: 12px; color: var(--text); text-decoration: none; font-weight: 700; font-size: 18px; }
.brand img { display: block; height: 36px; width: auto; max-width: 160px; object-fit: contain; }
.site-nav { margin-left: auto; }
.links { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; padding: 0; list-style: none; }
.site-footer .links a { color: var(--muted); }
.footer-name { margin: 0 0 0 auto; }
main { flex: 1; width: 100%; max-width: 1080px; margin: 0 auto; padding: 48px 20px; }
h1 { margin: 0 0 12px; font-size: 32px; line-height: 1.2; }
.lead { margin: 0 0 24px; color: var(--muted); }
.panel { padding: 32px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
.catalogue { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 24px; margin: 24px 0 0; padding: 0; list-style: none; }
.product { position: relative; display: flex; flex-direction: column; overflow: hidden; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
.cover { aspect-ratio: 4 / 3; background: var(--border); }
.cover img { display: block; width: 100%; height: 100%; object-fit: cover; }
.product-body { flex: 1; display: flex; flex-direction: column; gap: 8px; padding: 16px; }
.product-title { margin: 0; font-size: 18px; line-height: 1.3; overflow-wrap: anywhere; }
.product-title a { color: inherit; text-decoration: none; }
.product-title a::after { content: ""; position: absolute; inset: 0; }
.product-title a:hover { text-decoration: underline; }
.product-terms { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 12px; margin: auto 0 0; }
.price { font-weight: 700; }
.stock { color: var(--muted); font-size: 14px; }
.sales-link { max-width: 720px; margin: 0 auto; }
.sales-link h1, .description { overflow-wrap: anywhere; }
.description h1, .description h2, .description h3 { margin: 24px 0 8px; font-size: 20px; line-height: 1.3; }
.description pre { overflow-x: auto; }
.sales-link .product-terms { justify-content: flex-start; margin: 24px 0; }
.sales-link .price { font-size: 24px; }
.buy { display: inline-block; padding: 12px 32px; border-radius: 8px; background: var(--text); color: var(--surface); font-weight: 700; text-decoration: none; }
@media (max-width: 600px) {
  main { padding: 32px 16px; }
  .bar { padding: 14px 16px; }
  .site-nav, .footer-name { margin-left: 0; }
  .panel { padding: 24px 20px; }
}
`;

const brandMark = (shell: StorefrontShell): string => {
  if (shell.logo === null) return '';
  const darkSource = shell.logo.dark === shell.logo.light ? ''
    : `<source srcset="${escapeHtml(shell.logo.dark)}" media="(prefers-color-scheme: dark)">`;
  return `<picture>${darkSource}<img src="${escapeHtml(shell.logo.light)}" alt=""></picture>`;
};

const externalLink = (url: string, label: string): string =>
  `<li><a href="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(label)}</a></li>`;

const footer = (shell: StorefrontShell, copy: StorefrontMessages): string => {
  const legal = [
    shell.termsUrl === null ? '' : externalLink(shell.termsUrl, copy.terms),
    shell.privacyUrl === null ? '' : externalLink(shell.privacyUrl, copy.privacy),
    shell.supportUrl === null ? '' : externalLink(shell.supportUrl, copy.support),
  ].join('');
  const social = shell.socialLinks.map((link) => externalLink(link.url, link.label)).join('');
  return `<footer class="site-footer" data-testid="storefront-footer"><div class="bar">${
    legal === '' ? '' : `<nav aria-label="${escapeHtml(copy.footerNavigation)}"><ul class="links">${legal}</ul></nav>`
  }${
    social === '' ? '' : `<nav aria-label="${escapeHtml(copy.socialNavigation)}"><ul class="links">${social}</ul></nav>`
  }<p class="footer-name">${escapeHtml(shell.name)}</p></div></footer>`;
};

const productCard = (product: StorefrontCatalogueProduct, host: string, copy: StorefrontMessages, language: Language): string => {
  const cover = storefrontImageSource({ kind: 'product_cover', productId: product.id }, sameHostAssetPath(product.coverUrl, host));
  return `<li class="product"><div class="cover">${
    cover === null ? '' : `<img src="${escapeHtml(cover)}" alt="" loading="lazy">`
  }</div><div class="product-body"><h2 class="product-title"><a href="${escapeHtml(storefrontProductPath(product.slug))}">${escapeHtml(product.title)}</a></h2><p class="product-terms"><span class="price">${
    escapeHtml(priceLabel(product.price, copy, language))
  }</span><span class="stock">${escapeHtml(stockLabel(product.stock, copy))}</span></p></div></li>`;
};

interface PageContent {
  tags: StorefrontPageTags;
  main: string;
  styles?: string;
  script?: string;
}

interface PageContext {
  shell: StorefrontShell;
  copy: StorefrontMessages;
  cataloguePath: string;
  storefront: StorefrontAddress;
}

const titleAndPrice = (title: string, price: string, copy: StorefrontMessages): string =>
  copy.titleAndPrice.replaceAll(/\{(?:title|price)\}/gu, (placeholder) => placeholder === '{title}' ? title : price);

const cataloguePage = (page: Extract<StorefrontPage, { kind: 'catalogue' }>, { shell, copy, storefront }: PageContext): PageContent => {
  const catalogue = page.products.length === 0
    ? `<div class="panel" data-testid="storefront-catalogue-empty"><p class="lead">${escapeHtml(copy.catalogueEmpty)}</p><a href="${escapeHtml(page.memberAreaUrl)}">${escapeHtml(copy.memberArea)}</a></div>`
    : `<ul class="catalogue" data-testid="storefront-catalogue-list">${page.products.map((product) => productCard(product, page.host, copy, shell.language)).join('')}</ul>`;
  return {
    tags: storefrontLinkPreview({
      path: storefront.cataloguePath,
      title: copy.catalogueTitle,
      description: storefrontDescription(copy.catalogueDescription.replace('{name}', () => shell.name), copy.catalogueTitle),
      imagePath: shell.logo?.light ?? null,
    }, storefront),
    main: `<h1>${escapeHtml(copy.catalogueTitle)}</h1>${catalogue}`,
  };
};

const salesLinkPage = (page: Extract<StorefrontPage, { kind: 'sales_link' }>, { shell, copy, storefront }: PageContext): PageContent => {
  const { salesLink } = page;
  const price = priceLabel(salesLink.price, copy, shell.language);
  const buy = salesLink.stock === 'sold_out' ? ''
    : `<a class="buy" href="${escapeHtml(page.checkoutUrl)}" data-testid="storefront-buy">${escapeHtml(copy.buy)}</a>`;
  return {
    tags: storefrontLinkPreview({
      path: storefrontSalesLinkPath(salesLink.slug),
      title: salesLink.heading,
      description: storefrontDescription(
        salesLink.descriptionText,
        titleAndPrice(salesLink.heading, price, copy),
      ),
      imagePath: sameHostAssetPath(salesLink.coverUrl, page.host) ?? shell.logo?.light ?? null,
    }, storefront),
    main: `<article class="panel sales-link" data-testid="storefront-sales-link"><h1>${escapeHtml(salesLink.heading)}</h1>${
      salesLink.descriptionHtml === '' ? '' : `<div class="description">${salesLink.descriptionHtml}</div>`
    }<p class="product-terms"><span class="price">${escapeHtml(price)}</span><span class="stock">${escapeHtml(stockLabel(salesLink.stock, copy))}</span></p>${buy}</article>`,
  };
};

const productPage = (page: StorefrontProductPage, { shell, copy, storefront }: PageContext): PageContent => {
  const { slug, title, descriptionText, price, stock } = page.product;
  return {
    tags: storefrontProductTags({
      slug,
      title,
      description: storefrontDescription(descriptionText, titleAndPrice(title, priceLabel(price, copy, shell.language), copy)),
      imagePath: productPreviewImage(page) ?? shell.logo?.light ?? null,
      price,
      stock,
    }, storefront),
    main: productPageMarkup(page, copy, shell.language),
    styles: PRODUCT_PAGE_STYLES,
    script: `${STOREFRONT_PRODUCT_SCRIPT}${STOREFRONT_LIVE_STOCK_SCRIPT}${STOREFRONT_CART_SCRIPT}`,
  };
};

const cartPage = (page: StorefrontCartPage, { shell, copy, cataloguePath, storefront }: PageContext): PageContent => ({
  tags: storefrontLinkPreview({
    path: STOREFRONT_CART_PATH,
    title: copy.cartTitle,
    description: storefrontDescription(copy.cartDescription.replace('{name}', () => shell.name), copy.cartTitle),
    imagePath: shell.logo?.light ?? null,
  }, storefront),
  main: cartPageMarkup(page, copy, shell.language, cataloguePath),
  styles: CART_PAGE_STYLES,
  script: STOREFRONT_CART_SCRIPT,
});

const notFoundPage = ({ copy, cataloguePath }: PageContext): PageContent => ({
  tags: { title: copy.notFoundTitle, description: copy.notFoundMessage, canonicalUrl: null, imageUrl: null, structuredData: null },
  main: `<div class="panel" data-testid="storefront-not-found"><h1>${escapeHtml(copy.notFoundTitle)}</h1><p class="lead">${escapeHtml(copy.notFoundMessage)}</p><a href="${escapeHtml(cataloguePath)}">${escapeHtml(copy.backToShop)}</a></div>`,
});

const pageContent = (page: StorefrontPage, context: PageContext): PageContent => {
  switch (page.kind) {
    case 'catalogue': return cataloguePage(page, context);
    case 'sales_link': return salesLinkPage(page, context);
    case 'product': return productPage(page, context);
    case 'cart': return cartPage(page, context);
    case 'not_found': return notFoundPage(context);
  }
};

const propertyTag = (property: string, value: string): string =>
  `<meta property="${property}" content="${escapeHtml(value)}">`;

export const storefrontHeadTags = (tags: StorefrontPageTags, shell: Pick<StorefrontShell, 'name'>, nonce: string): string => {
  const title = `${tags.title} · ${shell.name}`;
  const address = tags.canonicalUrl === null
    ? '<meta name="robots" content="noindex">'
    : `<link rel="canonical" href="${escapeHtml(tags.canonicalUrl)}">${propertyTag('og:url', tags.canonicalUrl)}`;
  const structuredData = tags.structuredData === null ? ''
    : `<script type="application/ld+json" nonce="${escapeHtml(nonce)}">${serializeJsonForScript(tags.structuredData)}</script>`;
  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(tags.description)}">`,
    address,
    propertyTag('og:type', 'website'),
    propertyTag('og:site_name', shell.name),
    propertyTag('og:title', title),
    propertyTag('og:description', tags.description),
    tags.imageUrl === null ? '' : propertyTag('og:image', tags.imageUrl),
    structuredData,
  ].join('');
};

export const renderStorefrontPage = (input: {
  shell: StorefrontShell;
  page: StorefrontPage;
  cataloguePath: '/' | '/shop';
  storefront: StorefrontAddress;
  nonce: string;
}): string => {
  const { shell, page, cataloguePath, storefront, nonce } = input;
  const copy = storefrontCopy(shell.language);
  const content = pageContent(page, { shell, copy, cataloguePath, storefront });
  const script = content.script === undefined ? '' : `<script nonce="${escapeHtml(nonce)}">${content.script}</script>`;
  const favicon = shell.faviconPath === null ? '' : `<link rel="icon" href="${escapeHtml(shell.faviconPath)}">`;
  return `<!doctype html><html lang="${escapeHtml(shell.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">${
    storefrontHeadTags(content.tags, shell, nonce)
  }${favicon}<style nonce="${escapeHtml(nonce)}">${SHELL_STYLES}${content.styles ?? ''}</style><link rel="stylesheet" href="/brand.css"></head><body><a class="skip-link" href="#main">${
    escapeHtml(copy.skipToContent)
  }</a><header class="site-header" data-testid="storefront-header"><div class="bar"><a class="brand" href="${escapeHtml(cataloguePath)}">${brandMark(shell)}<span>${
    escapeHtml(shell.name)
  }</span></a><nav class="site-nav" aria-label="${escapeHtml(copy.storefrontNavigation)}"><ul class="links"><li><a href="${escapeHtml(cataloguePath)}">${
    escapeHtml(copy.catalogueLink)
  }</a></li></ul></nav></div></header><main id="main">${content.main}</main>${footer(shell, copy)}${script}</body></html>`;
};
