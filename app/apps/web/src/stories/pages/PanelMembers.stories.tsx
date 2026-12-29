import type { Meta, StoryObj } from '@storybook/react-vite';
import fixture from '../fixtures/panel-members.json';
import { withPage } from '../page-decorators.js';

const meta = { title: 'Pages/PanelMembers', id: 'panel-members', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { __id: 'panel-members--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'panel-members--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };

const LONG_TITLES: Record<string, string> = {
  'product-club': 'Studio Club with weekly group sessions and the complete recording archive - subscription',
  'product-download-workbook': 'Creator Workbook with printable planning sheets and worked examples',
};
export const LongContentPhone: Story = {
  parameters: { fixture: { ...fixture, calls: { ...fixture.calls,
    'listMembers:[]': { ok: true, value: { members: fixture.calls['listMembers:[]'].value.members.map((member) => member.id === 'member-studio-active'
      ? { ...member, displayName: 'Alexandra Maria Montgomery-Featherstone', email: 'alexandra.montgomery-featherstone@studio.example.test' }
      : member) } },
    'listProducts:[]': { ok: true, value: { products: fixture.calls['listProducts:[]'].value.products.map((product) => ({ ...product, title: LONG_TITLES[product.id] ?? product.title })) } },
  } } },
  globals: { viewport: { value: 'mobile' } },
};
