import { VisuallyHidden } from '../../theme.js';

export const LiveAnnouncer = ({ message, 'data-testid': testId }: { message: string; 'data-testid'?: string }) => (
  <VisuallyHidden role="status" aria-live="polite" data-testid={testId}>
    {message}
  </VisuallyHidden>
);
