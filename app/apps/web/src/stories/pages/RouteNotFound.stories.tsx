import type { Meta, StoryObj } from '@storybook/react-vite';
import fixture from '../fixtures/checkout.json';
import { withPage } from '../page-decorators.js';

const meta = { title: 'Pages/RouteNotFound', id: 'route-not-found', render: () => <></>, decorators: [withPage], parameters: { fixture, surfaces: ['studio', 'member'], locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { __id: 'route-not-found--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'route-not-found--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
