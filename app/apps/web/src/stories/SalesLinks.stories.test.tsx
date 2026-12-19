import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { en } from '../i18n/en.js';
import salesLinkStories from './SalesLinks.stories.js';

it('renders the ordinary sales-link story without remote price or settings data', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{salesLinkStories.render()}</QueryClientProvider>);
  await waitFor(() => expect(screen.queryByText(en.studioEditor.checking)).not.toBeInTheDocument());
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: en.salesLinks.save })).toBeEnabled();
  expect(client.getQueryCache().getAll().every((query) => query.state.error === null && query.state.fetchStatus === 'idle')).toBe(true);
});
