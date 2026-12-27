import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { useInlineCheckoutAttempt } from './use-inline-checkout-attempt.js';

const Attempt = () => {
  const { attemptId } = useInlineCheckoutAttempt();
  const [updates, setUpdates] = useState(0);
  return <><output data-testid="attempt">{attemptId}</output><button onClick={() => setUpdates(updates + 1)}>{updates}</button></>;
};

it('creates and retains a UUID attempt when randomUUID is unavailable on plain HTTP', () => {
  const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  try {
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
    expect(crypto.randomUUID).toBeUndefined();
    const view = renderWithProviders(<Attempt />);
    const first = screen.getByTestId('attempt').textContent;
    expect(first).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByTestId('attempt')).toHaveTextContent(first ?? '');
    view.unmount();
    renderWithProviders(<Attempt />);
    expect(screen.getByTestId('attempt').textContent).not.toBe(first);
  } finally {
    if (descriptor !== undefined) Object.defineProperty(crypto, 'randomUUID', descriptor);
    else Reflect.deleteProperty(crypto, 'randomUUID');
  }
});
