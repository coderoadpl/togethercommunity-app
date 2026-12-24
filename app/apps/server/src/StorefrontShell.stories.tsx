import type { Meta, StoryObj } from '@storybook/react-vite';
import type { SyntheticEvent } from 'react';

import type { Language } from '#core/domain/index.js';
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

const storyDocument = (page: StorefrontPage, language: Language, scheme: 'light' | 'dark'): string => {
  const brand = shell(language);
  return renderStorefrontPage({ shell: brand, page, cataloguePath: '/', nonce: 'story' })
    .replace('<link rel="stylesheet" href="/brand.css">', `<style>${storefrontBrandStylesheet(brand.accent)}</style>`)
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
  render: () => frame({ kind: 'catalogue' }, 'light'),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const CatalogueLightDesktop: Story = { globals: { viewport: { value: 'desktop' } } };
export const CatalogueDarkMobile: Story = { render: () => frame({ kind: 'catalogue' }, 'dark'), globals: { viewport: { value: 'mobile' } } };
export const NotFoundLightMobile: Story = { render: () => frame({ kind: 'not_found' }, 'light'), globals: { viewport: { value: 'mobile' } } };
export const NotFoundPolishDarkDesktop: Story = { render: () => frame({ kind: 'not_found' }, 'dark', 'pl'), globals: { viewport: { value: 'desktop' } } };
