import type { ReactNode } from 'react';
import { Paper, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChangeProposalOwnerView, LessonHtmlText } from '#core/domain/index.js';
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

const GLAZING = [
  '<h2>Glazing</h2>',
  '<p>Read the <a href="https://studio.example/glaze-notes">glaze notes</a> before you dip.</p>',
  '<ol><li>Mix<ul><li>stir for <strong>two</strong> minutes</li><li>sieve</li></ul></li><li>Dip</li></ol>',
  '<pre>cone 6\thold 10 min</pre>',
].join('\n');

const GLAZING_TEXT: LessonHtmlText = {
  available: true,
  lines: [
    [{ kind: 'text', text: 'Glazing' }],
    [{ kind: 'text', text: 'Read the glaze notes' }, { kind: 'address', number: 1 }, { kind: 'text', text: ' before you dip.' }],
    [{ kind: 'text', text: '1. Mix' }],
    [{ kind: 'text', text: '  - stir for two minutes' }],
    [{ kind: 'text', text: '  - sieve' }],
    [{ kind: 'text', text: '2. Dip' }],
    [{ kind: 'text', text: 'cone 6\thold 10 min' }],
  ],
  addresses: ['https://studio.example/glaze-notes'],
};

const NOT_CANONICAL = '<p class="note">Glazing</p>';

const CLAY_VIDEO = { type: 'video', storageKey: 'studio/clay-intro.mp4' };

const withHtmlBlock = (html: string, text: LessonHtmlText): ChangeProposalOwnerView => ({
  ...lessonContentProposal,
  input: { id: 'lesson-studio-clay', contents: [{ type: 'html', html }, { kept: 0 }] },
  effect: { ...lessonContentProposal.effect, contents: { before: [CLAY_VIDEO], after: [{ type: 'html', html }, CLAY_VIDEO] } },
  lessonHtmlTexts: [{ entry: 1, text }],
});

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
export const HtmlBlockTextView: Story = { render: () => <PendingContentChange proposal={withHtmlBlock(GLAZING, GLAZING_TEXT)} /> };
export const HtmlBlockTextNotAvailable: Story = { render: () => <PendingContentChange proposal={withHtmlBlock(NOT_CANONICAL, { available: false })} /> };
