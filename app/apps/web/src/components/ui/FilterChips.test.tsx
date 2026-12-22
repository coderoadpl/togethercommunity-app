import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { FilterChip, FilterChips } from './FilterChips.js';

const options = [
  { value: 'all', label: 'All', count: 12, 'data-testid': 'filter-all' },
  { value: 'draft', label: 'Drafts', count: 0, 'data-testid': 'filter-draft' },
  { value: 'archived', label: 'Archived' },
] as const;

describe('FilterChips', () => {
  it('renders a labelled group of toggle buttons with their counts', () => {
    render(<FilterChips label="Status" options={options} value="all" onChange={vi.fn()} />);

    const group = screen.getByRole('group', { name: 'Status' });
    expect(group).toBeInTheDocument();
    expect(screen.getByTestId('filter-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('filter-all')).toHaveTextContent('All12');
    expect(screen.getByTestId('filter-draft')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('filter-draft')).toHaveTextContent('Drafts0');
    expect(screen.getByRole('button', { name: 'Archived' })).toHaveTextContent(/^Archived$/);
  });

  it('reports the chosen value and is reachable with the keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FilterChips label="Status" options={options} value="all" onChange={onChange} />);

    await user.tab();
    expect(screen.getByTestId('filter-all')).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId('filter-draft')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('draft');
  });

  it('renders a standalone chip as a plain button', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<FilterChip pressed={false} label="Archived" onClick={onClick} data-testid="archived" />);

    await user.click(screen.getByTestId('archived'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('archived')).toHaveAttribute('type', 'button');
  });
});
