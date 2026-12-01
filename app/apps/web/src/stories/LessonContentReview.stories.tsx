import type { ReactNode } from 'react';
import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';
import { ProposalFieldRows, TargetLine } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import { lessonContentProposal } from '../test/course-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const Frame = ({ children }: { children: ReactNode }) => (
  <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
    <Stack useFlexGap spacing="1.25rem">{children}</Stack>
  </Paper>
);

const PendingContentChange = ({ proposal }: { proposal: ChangeProposalOwnerView }) => (
  <Stack useFlexGap spacing="1.25rem">
    <Frame>
      <TargetLine proposal={proposal} />
      <ProposalFieldRows proposal={proposal} pendingProposalId={proposal.id} />
    </Frame>
    <Frame><Stack useFlexGap spacing="0.5rem"><ApprovalSummary proposal={proposal} /></Stack></Frame>
  </Stack>
);

const meta = {
  title: 'Panel/LessonContentReview',
  decorators: [withQueryClient, withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' },
  render: () => <PendingContentChange proposal={lessonContentProposal} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const PendingLessonContentChange: Story = {};
export const PendingLessonContentChangePolish: Story = { parameters: { locale: 'pl' } };
