import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';
import { ProposalFieldRows } from '../features/home/proposals/ProposalChanges.js';
import { ApprovalSummary } from '../features/home/proposals/ProposalApproval.js';
import { GroupCourseSentences, GroupReachSummary, courseReachGroupSummaryOf } from '../features/home/proposals/ProposedCourse.js';
import {
  reachArchivedVisibilityProposal,
  reachArchiveProposal,
  reachGroupProposals,
  reachMakePrivateProposal,
  reachMakePublicNoPreviewsProposal,
  reachMakePublicProposal,
  reachRestorePrivateProposal,
  reachRestorePublicProposal,
  reachSalesChangedProposal,
  reachSalesClearedProposal,
  reachSalesNonAsciiProposal,
  reachSalesSetProposal,
  reachUnknownShapeProposal,
} from '../test/course-proposal-fixtures.js';
import { withAccountPreview, withQueryClient } from './page-decorators.js';

const Review = ({ proposal }: { proposal: ChangeProposalOwnerView }) => (
  <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
    <Stack useFlexGap spacing="1.25rem">
      <ProposalFieldRows proposal={proposal} targetKind="course" pendingProposalId={proposal.id} />
      <Stack useFlexGap spacing="0.5rem">
        <ApprovalSummary proposal={proposal} />
      </Stack>
    </Stack>
  </Paper>
);

const Group = () => {
  const summary = courseReachGroupSummaryOf(reachGroupProposals);
  return (
    <Paper elevation={1} sx={{ p: '1.5rem', maxWidth: '48rem' }}>
      <Stack useFlexGap spacing="1.25rem">
        <GroupReachSummary summary={summary} testId="proposal-group-course-reach-summary" />
        {reachGroupProposals.map((item) => (
          <ProposalFieldRows
            key={item.id}
            proposal={item}
            targetKind="course"
            pendingProposalId={item.id}
            labelComponent="h4"
            reachSummarized={summary?.summarizedLessonIds.get(item.id)}
          />
        ))}
        <Stack useFlexGap spacing="0.5rem">
          <GroupCourseSentences items={reachGroupProposals} />
        </Stack>
      </Stack>
    </Paper>
  );
};

const meta = {
  title: 'Panel/CourseReachReview',
  decorators: [withQueryClient, withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' },
  render: () => <Review proposal={reachMakePublicProposal} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const polishMobile = { parameters: { locale: 'pl' }, globals: { viewport: { value: 'mobile' } } };

export const MakePublicWithPreviews: Story = {};
export const MakePublicWithPreviewsPolishMobile: Story = { ...polishMobile };
export const MakePublicWithoutPreviews: Story = { render: () => <Review proposal={reachMakePublicNoPreviewsProposal} /> };
export const MakePrivateSharedPreview: Story = { render: () => <Review proposal={reachMakePrivateProposal} /> };
export const MakePrivateSharedPreviewPolishMobile: Story = { ...MakePrivateSharedPreview, ...polishMobile };
export const SalesAddressSet: Story = { render: () => <Review proposal={reachSalesSetProposal} /> };
export const SalesAddressChanged: Story = { render: () => <Review proposal={reachSalesChangedProposal} /> };
export const SalesAddressCleared: Story = { render: () => <Review proposal={reachSalesClearedProposal} /> };
export const SalesAddressNonAsciiHost: Story = { render: () => <Review proposal={reachSalesNonAsciiProposal} /> };
export const SalesAddressNonAsciiHostPolishMobile: Story = { ...SalesAddressNonAsciiHost, ...polishMobile };
export const Archive: Story = { render: () => <Review proposal={reachArchiveProposal} /> };
export const ArchivePolishMobile: Story = { ...Archive, ...polishMobile };
export const RestorePublic: Story = { render: () => <Review proposal={reachRestorePublicProposal} /> };
export const RestorePrivate: Story = { render: () => <Review proposal={reachRestorePrivateProposal} /> };
export const VisibilityOfArchivedCourse: Story = { render: () => <Review proposal={reachArchivedVisibilityProposal} /> };
export const VisibilityOfArchivedCoursePolishMobile: Story = { ...VisibilityOfArchivedCourse, ...polishMobile };
export const GroupOfTwoCourses: Story = { render: () => <Group /> };
export const GroupOfTwoCoursesPolishMobile: Story = { ...GroupOfTwoCourses, ...polishMobile };
export const UnknownToThisRelease: Story = { render: () => <Review proposal={reachUnknownShapeProposal} /> };
