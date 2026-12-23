import type { Language } from '#core/domain/index.js';
import { storefrontBrandStylesheet, storefrontShell, type StorefrontShell } from '#core/domain/storefront-shell.js';

import { storefrontCopyEn, type StorefrontMessages } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import type { StorefrontDocumentRenderer, StorefrontDocumentRequest } from './surface-document-guard.js';

const storefrontCopy = (language: Language): StorefrontMessages => language === 'pl' ? storefrontCopyPl : storefrontCopyEn;

export type StorefrontPage = { kind: 'catalogue' } | { kind: 'not_found' };

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character] ?? character);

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

const pageContent = (page: StorefrontPage, copy: StorefrontMessages, cataloguePath: string): { title: string; main: string } => {
  if (page.kind === 'catalogue') {
    return {
      title: copy.catalogueTitle,
      main: `<h1>${escapeHtml(copy.catalogueTitle)}</h1><div class="panel" data-testid="storefront-catalogue-empty"><p class="lead">${escapeHtml(copy.catalogueEmpty)}</p></div>`,
    };
  }
  return {
    title: copy.notFoundTitle,
    main: `<div class="panel" data-testid="storefront-not-found"><h1>${escapeHtml(copy.notFoundTitle)}</h1><p class="lead">${escapeHtml(copy.notFoundMessage)}</p><a href="${escapeHtml(cataloguePath)}">${escapeHtml(copy.backToShop)}</a></div>`,
  };
};

export const renderStorefrontPage = (input: {
  shell: StorefrontShell;
  page: StorefrontPage;
  cataloguePath: '/' | '/shop';
  nonce: string;
}): string => {
  const { shell, page, cataloguePath } = input;
  const copy = storefrontCopy(shell.language);
  const content = pageContent(page, copy, cataloguePath);
  const favicon = shell.faviconPath === null ? '' : `<link rel="icon" href="${escapeHtml(shell.faviconPath)}">`;
  return `<!doctype html><html lang="${escapeHtml(shell.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${
    escapeHtml(`${content.title} · ${shell.name}`)
  }</title>${favicon}<style nonce="${escapeHtml(input.nonce)}">${SHELL_STYLES}</style><link rel="stylesheet" href="/brand.css"></head><body><a class="skip-link" href="#main">${
    escapeHtml(copy.skipToContent)
  }</a><header class="site-header" data-testid="storefront-header"><div class="bar"><a class="brand" href="${escapeHtml(cataloguePath)}">${brandMark(shell)}<span>${
    escapeHtml(shell.name)
  }</span></a><nav class="site-nav" aria-label="${escapeHtml(copy.storefrontNavigation)}"><ul class="links"><li><a href="${escapeHtml(cataloguePath)}">${
    escapeHtml(copy.catalogueLink)
  }</a></li></ul></nav></div></header><main id="main">${content.main}</main>${footer(shell, copy)}</body></html>`;
};

const htmlResponse = (html: string, status: 200 | 404): Response => new Response(html, {
  status,
  headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store' },
});

const stylesheetResponse = (request: StorefrontDocumentRequest): Response =>
  new Response(storefrontBrandStylesheet(storefrontShell({ name: request.tenant.name, settings: request.settings, host: request.host }).accent), {
    status: 200,
    headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'public, max-age=30',
      vary: 'Host, x-tenant',
      'x-content-type-options': 'nosniff',
    },
  });

const checkoutRedirect = (request: StorefrontDocumentRequest): Response => new Response(null, {
  status: 302,
  headers: { location: `${request.checkoutOrigin}${request.url.pathname}${request.url.search}`, 'cache-control': 'no-store' },
});

const storefrontDocumentResponse = (request: StorefrontDocumentRequest): Response => {
  if (request.document === 'stylesheet') return stylesheetResponse(request);
  if (request.document === 'offer_page') return checkoutRedirect(request);
  const shell = storefrontShell({ name: request.tenant.name, settings: request.settings, host: request.host });
  const page: StorefrontPage = request.document === 'catalogue' ? { kind: 'catalogue' } : { kind: 'not_found' };
  return htmlResponse(
    renderStorefrontPage({ shell, page, cataloguePath: request.cataloguePath, nonce: request.nonce }),
    page.kind === 'catalogue' ? 200 : 404,
  );
};

export const renderStorefrontDocument: StorefrontDocumentRenderer = (request) => Promise.resolve(storefrontDocumentResponse(request));
