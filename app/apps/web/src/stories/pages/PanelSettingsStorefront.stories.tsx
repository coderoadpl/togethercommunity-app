import type { Meta, StoryObj } from '@storybook/react-vite';
import recorded from '../fixtures/panel-settings-domains.json';
import { withPage } from '../page-decorators.js';

const tenantSettings = recorded.calls['getTenantSettings:[]'];
const fixture = {
  ...recorded,
  route: '/panel/settings#storefront',
  calls: {
    ...recorded.calls,
    'getTenantSettings:[]': {
      ...tenantSettings,
      value: {
        ...tenantSettings.value,
        settings: { ...tenantSettings.value.settings, storefront: { mode: 'external', externalOrigin: 'https://shop.example.com' } },
      },
    },
  },
};
const meta = { title: 'Pages/PanelSettingsStorefront', id: 'panel-settings-storefront', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { __id: 'panel-settings-storefront--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'panel-settings-storefront--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
