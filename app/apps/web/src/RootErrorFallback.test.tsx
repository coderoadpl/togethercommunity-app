import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ApiError } from '#core/client/index.js';
import { erasureKeyMismatch, unauthorized } from '#core/domain/index.js';

import { en } from './i18n/en.js';
import { RootErrorFallback, renderRootErrorFallback } from './RootErrorFallback.js';

describe('renderRootErrorFallback', () => {
  it('maps an ApiError to its taxonomy heading and message', () => {
    render(renderRootErrorFallback(new ApiError(unauthorized('Your session expired'))));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(en.errors.headingSessionEnded);
    expect(alert).toHaveTextContent(en.errors.messageUnauthorized);
    expect(alert).not.toHaveTextContent('Your session expired');
  });

  it('uses the generic heading for an erasure key mismatch', () => {
    render(renderRootErrorFallback(new ApiError(erasureKeyMismatch())));

    expect(screen.getByRole('heading')).toHaveTextContent(en.errors.headingGeneric);
    expect(screen.getByRole('alert')).toHaveTextContent(en.errors.messageInternal);
  });

  it('offers sign-in as the primary action once the session has ended', () => {
    render(renderRootErrorFallback(new ApiError(unauthorized('Your session expired'))));

    expect(screen.getByRole('link', { name: en.auth.signInLink })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('button', { name: en.common.reload })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.errors.backToStart })).toHaveAttribute('href', '/');
  });

  it('keeps reload as the primary action with a way back to start for other failures', () => {
    render(renderRootErrorFallback(new Error('boom')));

    expect(screen.getByRole('button', { name: en.common.reload })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.auth.signInLink })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.errors.backToStart })).toHaveAttribute('href', '/');
  });

  it('falls back to a generic heading for a non-ApiError throw', () => {
    render(renderRootErrorFallback(new Error('boom')));

    expect(screen.getByRole('alert')).toHaveTextContent(en.errors.headingGeneric);
  });
});

describe('RootErrorFallback', () => {
  it('renders the active trace id when one is present', () => {
    render(<RootErrorFallback error={new Error('boom')} traceId="0af7651916cd43dd8448eb211c80319c" />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      `${en.errors.traceId} 0af7651916cd43dd8448eb211c80319c`,
    );
    expect(screen.getByTestId('root-error-trace-hint')).toHaveTextContent(en.errors.traceIdHint);
  });

  it('omits the trace id line when tracing is inactive', () => {
    render(<RootErrorFallback error={new Error('boom')} traceId={undefined} />);

    expect(screen.getByRole('alert')).not.toHaveTextContent(en.errors.traceId);
    expect(screen.queryByTestId('root-error-trace-hint')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).not.toHaveTextContent(en.errors.traceIdHint);
  });
});
