import type { ReactNode } from 'react';
import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';
import { GroupItems } from '../features/home/proposals/ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import { groupReferences } from '../features/home/proposals/proposal-display.js';
import { appliedStructureGroupProposals, lessonCreateProposal, structureGroupProposals, unreadableModuleStepProposals } from '../test/course-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const Frame = ({ children }: { children: ReactNode }) => (
  <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
    <Stack useFlexGap spacing="1.25rem">{children}</Stack>
  </Paper>
);

const GroupCard = ({ items, pending }: { items: readonly ChangeProposalOwnerView[]; pending: boolean }) => (
  <Frame>
    <GroupItems items={items} references={groupReferences(items)} live={pending} />
  </Frame>
);

const GroupConfirmation = ({ items }: { items: readonly ChangeProposalOwnerView[] }) => (
  <Frame>
    <GroupCourseSentences items={items} references={groupReferences(items)} />
  </Frame>
);

const SingleLesson = () => (
  <Frame>
    <ProposalFieldRows proposal={lessonCreateProposal} targetKind="lesson" pendingProposalId={lessonCreateProposal.id} />
    <Stack useFlexGap spacing="0.5rem">
      <ApprovalSummary proposal={lessonCreateProposal} />
    </Stack>
  </Frame>
);

const meta = {
  title: 'Panel/CourseStructureReview',
  decorators: [withQueryClient, withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' },
  render: () => <GroupCard items={structureGroupProposals} pending />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const PendingGroup: Story = {};
export const PendingGroupPolishMobile: Story = { parameters: { locale: 'pl' }, globals: { viewport: { value: 'mobile' } } };
export const GroupConfirmationOfSteps: Story = { render: () => <GroupConfirmation items={structureGroupProposals} /> };
export const UnreadableModuleStep: Story = { render: () => <GroupConfirmation items={unreadableModuleStepProposals} /> };
export const SingleLessonOutsideAGroup: Story = { render: () => <SingleLesson /> };
export const DecidedGroup: Story = { render: () => <GroupCard items={appliedStructureGroupProposals} pending={false} /> };
