import type { ReactNode } from 'react';
import { Paper, Stack, Typography } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { knownChangeProposalTargetKind, type ChangeProposalOwnerView } from '#core/domain/index.js';
import { ProposalFieldRows } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import { GroupCourseSentences } from '../features/home/proposals/ProposedCourse.js';
import { operationTitle } from '../features/home/proposals/proposal-text.js';
import { useTranslations } from '../i18n/index.js';
import { appliedStructureGroupProposals, lessonCreateProposal, structureGroupProposals } from '../test/course-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const Frame = ({ children }: { children: ReactNode }) => (
  <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
    <Stack useFlexGap spacing="1.25rem">{children}</Stack>
  </Paper>
);

const GroupCard = ({ items, pending }: { items: readonly ChangeProposalOwnerView[]; pending: boolean }) => {
  const t = useTranslations().changeProposals;
  return (
    <Frame>
      {items.map((item, index) => (
        <Stack key={item.id} useFlexGap spacing="0.5rem">
          <Typography variant="h3" component="h3">{t.groupStep({ position: item.groupPosition ?? index + 1, operation: operationTitle(t, item.operation) })}</Typography>
          <ProposalFieldRows proposal={item} targetKind={knownChangeProposalTargetKind(item.target.kind) ?? 'course'} pendingProposalId={pending ? item.id : null} labelComponent="h4" group={{ items, index }} />
        </Stack>
      ))}
    </Frame>
  );
};

const GroupConfirmation = () => (
  <Frame>
    <GroupCourseSentences items={structureGroupProposals} />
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
export const GroupConfirmationOfSteps: Story = { render: () => <GroupConfirmation /> };
export const SingleLessonOutsideAGroup: Story = { render: () => <SingleLesson /> };
export const DecidedGroup: Story = { render: () => <GroupCard items={appliedStructureGroupProposals} pending={false} /> };
