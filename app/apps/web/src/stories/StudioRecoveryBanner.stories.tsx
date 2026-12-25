import { Box } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';

import { StudioRecoveryBanner } from '../features/home/StudioRecoveryBanner.js';
import { withSurveyPreview } from './page-decorators.js';

const meta = {
  title: 'Panel/Studio recovery banner',
  decorators: [withSurveyPreview],
  parameters: { locale: 'en', colorScheme: 'light' },
  render: () => (
    <Box data-testid="story-studio-recovery">
      <StudioRecoveryBanner unreachableOrigin="https://studio.example.com" canChangeAddress />
      <StudioRecoveryBanner unreachableOrigin="https://studio.example.com" canChangeAddress={false} />
    </Box>
  ),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Light: Story = {};
export const Dark: Story = { parameters: { locale: 'pl', colorScheme: 'dark' } };
