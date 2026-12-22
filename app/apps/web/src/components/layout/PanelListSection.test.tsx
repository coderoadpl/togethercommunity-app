import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PanelListSection } from './PanelListSection.js';

const toolbar = {
  search: <input aria-label="Search" />,
  filters: <span>Filters</span>,
  actions: <button type="button">Add</button>,
};

describe('PanelListSection', () => {
  it('renders one toolbar row in the order search, filters, actions above the rows and pagination', () => {
    render(
      <PanelListSection toolbar={toolbar} pagination={<span>Page 1</span>} isEmpty={false} empty={<p>No lessons</p>}>
        <p>Declaring variables</p>
      </PanelListSection>,
    );

    const search = screen.getByLabelText('Search');
    const filters = screen.getByText('Filters');
    const add = screen.getByRole('button', { name: 'Add' });
    expect(search.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filters.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Declaring variables')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    expect(screen.queryByText('No lessons')).not.toBeInTheDocument();
  });

  it('keeps the toolbar in the empty state and hides the rows and pagination', () => {
    render(
      <PanelListSection toolbar={toolbar} pagination={<span>Page 1</span>} isEmpty empty={<p>No lessons</p>}>
        <p>Should not appear</p>
      </PanelListSection>,
    );

    expect(screen.getByText('No lessons')).toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect(screen.queryByText('Should not appear')).not.toBeInTheDocument();
    expect(screen.queryByText('Page 1')).not.toBeInTheDocument();
  });

  it('swaps the rows for the no-matches message and keeps the pagination', () => {
    render(
      <PanelListSection toolbar={toolbar} pagination={<span>Page 1</span>} isEmpty={false} empty={<p>No lessons</p>} noMatches={<p>No results</p>}>
        <p>Should not appear</p>
      </PanelListSection>,
    );

    expect(screen.getByText('No results')).toBeInTheDocument();
    expect(screen.queryByText('Should not appear')).not.toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
  });

  it('shows a loading or error status inside the card under the toolbar', () => {
    const { rerender } = render(
      <PanelListSection toolbar={toolbar} pagination={<span>Page 1</span>} status={{ kind: 'loading', label: 'Loading lessons' }} isEmpty={false} empty={<p>No lessons</p>}>
        <p>Should not appear</p>
      </PanelListSection>,
    );

    expect(screen.getByText('Loading lessons')).toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toBeInTheDocument();
    expect(screen.queryByText('Should not appear')).not.toBeInTheDocument();
    expect(screen.queryByText('Page 1')).not.toBeInTheDocument();

    rerender(
      <PanelListSection toolbar={toolbar} status={{ kind: 'error', message: 'Could not load lessons', retry: { label: 'Retry', onRetry: () => undefined } }} isEmpty empty={<p>No lessons</p>}>
        <p>Should not appear</p>
      </PanelListSection>,
    );

    expect(screen.getByText('Could not load lessons')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No lessons')).not.toBeInTheDocument();
  });

  it('omits the toolbar row when no slot is given', () => {
    render(
      <PanelListSection title="Lessons" toolbar={{}} isEmpty={false} empty={null} data-testid="list">
        <p>Row</p>
      </PanelListSection>,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Lessons' })).toBeInTheDocument();
    expect(screen.getByTestId('list').querySelector('.PanelList-search')).toBeNull();
    expect(screen.getByTestId('list').querySelector('.PanelList-actions')).toBeNull();
  });
});
