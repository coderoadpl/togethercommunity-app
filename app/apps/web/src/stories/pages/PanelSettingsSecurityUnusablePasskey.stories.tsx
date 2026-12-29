import type { Meta, StoryObj } from '@storybook/react-vite';
import recorded from '../fixtures/panel-settings-security.json';
import { accountPasskeys, formerDomainPasskey } from '../account-fixtures.js';
import { withPage } from '../page-decorators.js';

const fixture = {
  ...recorded,
  calls: {
    ...recorded.calls,
    'listPasskeys:[]': { ok: true, value: [...accountPasskeys.slice(0, 1), formerDomainPasskey] },
  },
};
const meta = { title: 'Pages/PanelSettingsSecurityUnusablePasskey', id: 'panel-settings-security-unusable-passkey', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { __id: 'panel-settings-security-unusable-passkey--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'panel-settings-security-unusable-passkey--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
