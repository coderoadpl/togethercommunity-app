import type { ReactNode } from 'react';
import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';
import { GroupItems } from '../features/home/proposals/ProposalCards.js';
import { GroupCourseSentences, ProposalFieldRows, TargetLine } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import { groupReferences } from '../features/home/proposals/proposal-display.js';
import {
  appliedLessonRenameProposal,
  goneLessonRenameProposal,
  hiddenCharacterRenameProposal,
  lessonRenameProposal,
  moduleRenameProposal,
  renameGroupProposals,
  sameNameRenameGroupProposals,
} from '../test/course-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const Frame = ({ children }: { children: ReactNode }) => (
  <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
    <Stack useFlexGap spacing="1.25rem">{children}</Stack>
  </Paper>
);

const SingleRename = ({ proposal }: { proposal: ChangeProposalOwnerView }) => {
  const pending = proposal.status === 'pending';
  return (
    <Stack useFlexGap spacing="1.25rem">
      <Frame>
        <TargetLine proposal={proposal} />
        <ProposalFieldRows proposal={proposal} pendingProposalId={pending ? proposal.id : null} />
      </Frame>
      {pending ? <Frame><Stack useFlexGap spacing="0.5rem"><ApprovalSummary proposal={proposal} /></Stack></Frame> : null}
    </Stack>
  );
};

const RenameGroup = ({ items }: { items: readonly ChangeProposalOwnerView[] }) => (
  <Stack useFlexGap spacing="1.25rem">
    <Frame><GroupItems items={items} references={groupReferences(items)} live /></Frame>
    <Frame><GroupCourseSentences items={items} references={groupReferences(items)} /></Frame>
  </Stack>
);

const meta = {
  title: 'Panel/CourseRenameReview',
  decorators: [withQueryClient, withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' },
  render: () => <SingleRename proposal={lessonRenameProposal} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const PendingLessonRename: Story = {};
export const PendingLessonRenamePolishMobile: Story = { parameters: { locale: 'pl' }, globals: { viewport: { value: 'mobile' } } };
export const ModuleTitleChangedAndPrefixRemoved: Story = { render: () => <SingleRename proposal={moduleRenameProposal} /> };
export const GroupOfCourseLessonAndModuleRenames: Story = { render: () => <RenameGroup items={renameGroupProposals} /> };
export const LessonDeletedAfterSubmission: Story = { render: () => <SingleRename proposal={goneLessonRenameProposal} /> };
export const GroupOfTwoSameNamedLessonRenames: Story = { render: () => <RenameGroup items={sameNameRenameGroupProposals} /> };
export const OldNameWithLineBreakAndDirectionOverride: Story = { render: () => <SingleRename proposal={hiddenCharacterRenameProposal} /> };
export const DecidedLessonRename: Story = { render: () => <SingleRename proposal={appliedLessonRenameProposal} /> };
