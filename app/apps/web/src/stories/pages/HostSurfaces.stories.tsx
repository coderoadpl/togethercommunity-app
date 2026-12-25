import type { Meta, StoryObj } from '@storybook/react-vite';
import checkoutFixture from '../fixtures/checkout.json';
import dashboardFixture from '../fixtures/panel-dashboard.json';
import homeFixture from '../fixtures/anon-home-tiles.json';
import startFixture from '../fixtures/start.json';
import { withPage } from '../page-decorators.js';

const meta = { title: 'Pages/HostSurfaces', render: () => <></>, decorators: [withPage], parameters: { locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const EverySurface: Story = { parameters: { fixture: startFixture, surfaces: ['studio', 'member', 'storefront', 'checkout'] } };
export const CheckoutOnly: Story = { parameters: { fixture: checkoutFixture, surfaces: ['checkout'] } };
export const CheckoutOnlyStudioPath: Story = { parameters: { fixture: { ...checkoutFixture, route: '/panel' }, surfaces: ['checkout'] } };
export const StorefrontOnly: Story = { parameters: { fixture: homeFixture, surfaces: ['storefront'] } };
export const StudioAndMember: Story = { parameters: { fixture: dashboardFixture, surfaces: ['studio', 'member'] } };
export const StudioAndMemberCheckoutPath: Story = { parameters: { fixture: checkoutFixture, surfaces: ['studio', 'member'] } };
