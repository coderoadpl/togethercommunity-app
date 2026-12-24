import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { TestPurchaseButton } from './TestPurchaseButton.js';

const blankTab = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const tab = frame.contentWindow;
  if (tab === null) throw new Error('Missing frame window');
  return tab;
};

const serveMint = (status: 200 | 403) => {
  const bodies: unknown[] = [];
  server.use(http.post('/api/checkout/test-purchase-token', async ({ request }) => {
    bodies.push(await request.json());
    return status === 200
      ? HttpResponse.json({ ok: true, data: { url: 'https://pay.example.net/checkout/course-1#test_purchase_token=ctt_x', expiresAt: '2026-12-23T10:10:00.000Z' } })
      : HttpResponse.json({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 });
  }));
  return bodies;
};

const serveSeparateCheckout = () => server.use(http.get('/api/public/surfaces', () => HttpResponse.json({ ok: true, data: {
  surfaces: ['studio', 'member'],
  origins: { studio: window.location.origin, member: window.location.origin, storefront: 'https://pay.example.net', checkout: 'https://pay.example.net' },
} })));

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
});

describe('Studio test purchase button', () => {
  beforeEach(serveSeparateCheckout);

  it('renders nothing where Checkout shares the Studio host', async () => {
    server.resetHandlers();
    const { container, queryClient } = renderWithProviders(<TestPurchaseButton productId="course-1" disabled={false} />);
    await waitFor(() => expect(queryClient.getQueryState(['public-surfaces'])?.status).toBe('success'));
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the tab inside the click, detaches it and mints for the product', async () => {
    const bodies = serveMint(200);
    const tab = blankTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab);
    const close = vi.spyOn(tab, 'close');
    renderWithProviders(<TestPurchaseButton productId="course-1" disabled={false} />);

    await userEvent.click(await screen.findByTestId('studio-test-purchase'));
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    await waitFor(() => expect(bodies).toEqual([{ productId: 'course-1' }]));
    await waitFor(() => expect(screen.getByTestId('studio-test-purchase')).toBeEnabled());
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('closes the tab and shows the refusal when minting fails', async () => {
    serveMint(403);
    const tab = blankTab();
    vi.spyOn(window, 'open').mockReturnValue(tab);
    const close = vi.spyOn(tab, 'close');
    renderWithProviders(<TestPurchaseButton productId="course-1" disabled={false} />);

    await userEvent.click(await screen.findByTestId('studio-test-purchase'));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(close).toHaveBeenCalledOnce();
  });

  it('asks to allow pop-ups when the browser blocks the tab and mints nothing', async () => {
    const bodies = serveMint(200);
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithProviders(<TestPurchaseButton productId="course-1" disabled={false} />);

    await userEvent.click(await screen.findByTestId('studio-test-purchase'));
    expect(await screen.findByText(en.studioEditor.testPurchaseBlocked)).toBeVisible();
    expect(bodies).toEqual([]);
  });

  it('stays disabled while the product has unsaved changes', async () => {
    renderWithProviders(<TestPurchaseButton productId="course-1" disabled />);
    expect(await screen.findByTestId('studio-test-purchase')).toBeDisabled();
  });
});
