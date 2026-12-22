import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ListCover, ListRow } from './ListRow.js';

describe('ListRow', () => {
  it('renders the title, secondary line, status and actions', () => {
    render(
      <ListRow
        data-testid="row"
        title="JavaScript basics"
        cover={<ListCover src={null} name="JavaScript basics" />}
        secondary="4 modules · 12 lessons"
        status={<span>Published</span>}
        actions={<button type="button">Manage</button>}
      />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'JavaScript basics' })).toBeInTheDocument();
    expect(screen.getByText('4 modules · 12 lessons')).toBeInTheDocument();
    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage' })).toBeInTheDocument();
    expect(screen.getByText('J')).toHaveAttribute('aria-hidden', 'true');
  });

  it('uses the requested title element and leaves out empty slots', () => {
    render(<ListRow data-testid="row" titleTag="p" title="Untitled" />);

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByTestId('row').textContent).toBe('Untitled');
  });

  it('renders a cover image without alternative text', () => {
    const { container } = render(<ListCover src="/cover.png" name="Course" />);

    expect(container.querySelector('img')).toHaveAttribute('src', '/cover.png');
    expect(container.querySelector('img')).toHaveAttribute('alt', '');
  });
});
