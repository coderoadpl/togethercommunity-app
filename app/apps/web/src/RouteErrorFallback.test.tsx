import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '#core/client/index.js';
import { notFound } from '#core/domain/index.js';

import { en } from './i18n/en.js';
import { reportError } from './observability.js';
import { RouteErrorFallback } from './RouteErrorFallback.js';

vi.mock(import('./observability.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  reportError: vi.fn(),
}));

describe('RouteErrorFallback', () => {
  beforeEach(() => {
    vi.mocked(reportError).mockClear();
  });

  it('renders the taxonomy fallback for a route failure', () => {
    render(<RouteErrorFallback error={new ApiError(notFound('Lesson missing'))} />);

    expect(screen.getByRole('alert')).toHaveTextContent(en.errors.headingNotFound);
  });

  it('reports the failure once across re-renders', () => {
    const error = new Error('chunk failed');
    const { rerender } = render(<RouteErrorFallback error={error} />);

    rerender(<RouteErrorFallback error={error} />);

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(error);
  });

  it('reports a new failure that replaces the previous one', () => {
    const { rerender } = render(<RouteErrorFallback error={new Error('first')} />);
    const second = new Error('second');

    rerender(<RouteErrorFallback error={second} />);

    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenLastCalledWith(second);
  });
});
