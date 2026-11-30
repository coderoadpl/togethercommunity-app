import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import recorded from '../fixtures/panel-products.json';
import { pendingSenderChangeProposals, SENDER_GROUP_ID, senderChangeProposalGroup } from '../../test/sender-proposal-fixtures.js';
import { fixtureKey } from '../fixture-key.js';
import { withPage } from '../page-decorators.js';

const fixture = {
  ...recorded,
  scenario: 'panel-proposal-sender',
  route: '/panel/proposals',
  calls: {
    ...recorded.calls,
    [fixtureKey('getChangeProposalSummary', [])]: { ok: true, value: { pending: pendingSenderChangeProposals.length, pendingGroups: 1, hasProposals: true } },
    [fixtureKey('listChangeProposals', [{ status: 'pending', limit: 100 }])]: { ok: true, value: { proposals: pendingSenderChangeProposals, nextCursor: null, hasMore: false } },
    [fixtureKey('getChangeProposalGroup', [{ id: SENDER_GROUP_ID }])]: { ok: true, value: { group: senderChangeProposalGroup } },
  },
};
const meta = { title: 'Pages/PanelProposalSender', id: 'panel-proposal-sender', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const openGroupConfirmation: Story['play'] = async ({ canvasElement }) => {
  const page = within(canvasElement.ownerDocument.body);
  const group = await page.findByTestId(`proposal-group-card-${SENDER_GROUP_ID}`);
  await within(group).findByTestId('proposal-group-item-proposal-shipping-sender');
  await userEvent.click(within(group).getByTestId('proposal-group-approve'));
  await page.findByTestId('proposal-approve-sender-note');
};
export const ShadcnDesktop: Story = { parameters: { __id: 'panel-proposal-sender--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'panel-proposal-sender--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
export const ShadcnDesktopPolish: Story = { parameters: { __id: 'panel-proposal-sender--shadcn--desktop-polish', locale: 'pl', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobilePolish: Story = { parameters: { __id: 'panel-proposal-sender--shadcn--mobile-polish', locale: 'pl', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
export const GroupConfirmation: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
export const GroupConfirmationPolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
