import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import recorded from '../fixtures/panel-products.json';
import { REACH_GROUP_ID, pendingReachProposals, reachChangeProposalGroup } from '../../test/course-proposal-fixtures.js';
import { fixtureKey } from '../fixture-key.js';
import { withPage } from '../page-decorators.js';

const fixture = {
  ...recorded,
  scenario: 'panel-proposal-course-reach',
  route: '/panel/proposals',
  calls: {
    ...recorded.calls,
    [fixtureKey('getChangeProposalSummary', [])]: { ok: true, value: { pending: pendingReachProposals.length, pendingGroups: 1, hasProposals: true } },
    [fixtureKey('listChangeProposals', [{ status: 'pending', limit: 100 }])]: { ok: true, value: { proposals: pendingReachProposals, nextCursor: null, hasMore: false } },
    [fixtureKey('getChangeProposalGroup', [{ id: REACH_GROUP_ID }])]: { ok: true, value: { group: reachChangeProposalGroup } },
  },
};
const meta = { title: 'Pages/PanelProposalCourseReach', id: 'panel-proposal-course-reach', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const openGroupConfirmation: Story['play'] = async ({ canvasElement }) => {
  const page = within(canvasElement.ownerDocument.body);
  const group = await page.findByTestId(`proposal-group-card-${REACH_GROUP_ID}`);
  await within(group).findByTestId('proposal-group-item-proposal-reach-group-archive');
  await userEvent.click(within(group).getByTestId('proposal-group-approve'));
  await page.findByTestId('proposal-approve-course-proposal-reach-group-private');
};
const openSingleConfirmation: Story['play'] = async ({ canvasElement }) => {
  const page = within(canvasElement.ownerDocument.body);
  const card = await page.findByTestId('proposal-card-proposal-reach-public');
  await userEvent.click(within(card).getByTestId('proposal-approve'));
  await page.findByTestId('proposal-approve-summary');
};
export const Desktop: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const MobilePolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
export const GroupConfirmation: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
export const GroupConfirmationPolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
export const SingleConfirmation: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openSingleConfirmation };
