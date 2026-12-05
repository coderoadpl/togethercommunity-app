import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import recorded from '../fixtures/panel-products.json';
import { COURSE_GROUP_ID, courseChangeProposalGroup, pendingCourseChangeProposals } from '../../test/course-proposal-fixtures.js';
import { fixtureKey } from '../fixture-key.js';
import { withPage } from '../page-decorators.js';

const fixture = {
  ...recorded,
  scenario: 'panel-proposal-courses',
  route: '/panel/proposals',
  calls: {
    ...recorded.calls,
    [fixtureKey('getChangeProposalSummary', [])]: { ok: true, value: { pending: pendingCourseChangeProposals.length, pendingGroups: 1, hasProposals: true } },
    [fixtureKey('listChangeProposals', [{ status: 'pending', limit: 100 }])]: { ok: true, value: { proposals: pendingCourseChangeProposals, nextCursor: null, hasMore: false } },
    [fixtureKey('getChangeProposalGroup', [{ id: COURSE_GROUP_ID }])]: { ok: true, value: { group: courseChangeProposalGroup } },
  },
};
const meta = { title: 'Pages/PanelProposalCourses', id: 'panel-proposal-courses', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const openGroupConfirmation: Story['play'] = async ({ canvasElement }) => {
  const page = within(canvasElement.ownerDocument.body);
  const group = await page.findByTestId(`proposal-group-card-${COURSE_GROUP_ID}`);
  await within(group).findByTestId('proposal-group-item-proposal-ink-course-pack');
  await userEvent.click(within(group).getByTestId('proposal-group-approve'));
  await page.findByTestId('proposal-approve-course-proposal-ink-course');
};
export const Desktop: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const Mobile: Story = { parameters: { viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
export const DesktopPolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const MobilePolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
export const GroupConfirmation: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
export const GroupConfirmationPolish: Story = { parameters: { locale: 'pl', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } }, play: openGroupConfirmation };
