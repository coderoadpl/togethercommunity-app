import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';
import { ProposalFieldRows, TargetLine } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import {
  amountCouponProposal,
  appliedArchiveProposal,
  goneProductCouponProposal,
  percentCouponProposal,
  subscriptionArchiveProposal,
  unreadableCouponProposal,
  windowCouponProposal,
} from '../test/coupon-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const SingleCoupon = ({ proposal }: { proposal: ChangeProposalOwnerView }) => {
  const pending = proposal.status === 'pending';
  return (
    <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
      <Stack useFlexGap spacing="1.25rem">
        <TargetLine proposal={proposal} />
        <ProposalFieldRows proposal={proposal} pendingProposalId={pending ? proposal.id : null} />
        {pending ? <Stack useFlexGap spacing="0.5rem"><ApprovalSummary proposal={proposal} /></Stack> : null}
      </Stack>
    </Paper>
  );
};

const meta = {
  title: 'Panel/CouponReview',
  decorators: [withQueryClient, withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' },
  render: () => <SingleCoupon proposal={percentCouponProposal} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const PercentCouponWithFreeOrderWarning: Story = {};
export const AmountCouponForTwoProductsPolish: Story = { parameters: { locale: 'pl' }, render: () => <SingleCoupon proposal={amountCouponProposal} /> };
export const DecidedCouponWithEndDate: Story = { render: () => <SingleCoupon proposal={windowCouponProposal} /> };
export const UnreadableCoupon: Story = { render: () => <SingleCoupon proposal={unreadableCouponProposal} /> };
export const CouponWithRemovedScopeProduct: Story = { render: () => <SingleCoupon proposal={goneProductCouponProposal} /> };
export const PendingCouponArchive: Story = { render: () => <SingleCoupon proposal={subscriptionArchiveProposal} /> };
export const PendingCouponArchivePolish: Story = { parameters: { locale: 'pl' }, render: () => <SingleCoupon proposal={subscriptionArchiveProposal} /> };
export const AppliedCouponArchive: Story = { render: () => <SingleCoupon proposal={appliedArchiveProposal} /> };
export const AppliedCouponArchivePolish: Story = { parameters: { locale: 'pl' }, render: () => <SingleCoupon proposal={appliedArchiveProposal} /> };
