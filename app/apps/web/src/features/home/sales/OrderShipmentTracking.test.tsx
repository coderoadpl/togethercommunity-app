import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { OrderShipmentTracking } from './OrderShipmentTracking.js';

describe('OrderShipmentTracking', () => {
  it('renders every carrier event in chronological order', () => {
    renderWithProviders(
      <LanguageProvider>
        <OrderShipmentTracking
          events={[
            {
              id: 'event-1',
              provider: 'inpost_shipx',
              providerShipmentId: 'shipment-1',
              source: 'poll', trackingNumber: 'PL123', shipped: true, emailQueued: true,
              providerEventId: 'provider-event-1',
              rawStatus: 'transit',
              status: 'in_transit',
              occurredAt: '2026-12-21T10:00:00.000Z',
              receivedAt: '2026-12-21T10:01:00.000Z',
              details: { location: 'Warsaw' },
            },
            {
              id: 'event-2',
              provider: 'inpost_shipx',
              providerShipmentId: 'shipment-1',
              source: 'poll', trackingNumber: 'PL123', shipped: false, emailQueued: false,
              providerEventId: 'provider-event-2',
              rawStatus: 'delivered',
              status: 'delivered',
              occurredAt: '2026-12-22T10:00:00.000Z',
              receivedAt: '2026-12-22T10:01:00.000Z',
              details: {},
            },
          ]}
          isPending={false}
          error={null}
          onRetry={vi.fn()}
        />
      </LanguageProvider>,
    );

    const history = screen.getByTestId('order-shipment-tracking');
    expect(history).toHaveTextContent('In transit');
    expect(history).toHaveTextContent('Delivered');
    expect(history.textContent?.indexOf('transit')).toBeLessThan(history.textContent?.indexOf('delivered') ?? -1);
    expect(history).toHaveTextContent('PL123');
    expect(history).toHaveTextContent('Order marked as shipped · Email queued');
  });

  it('offers retry when the history request fails', async () => {
    const onRetry = vi.fn();
    renderWithProviders(
      <LanguageProvider>
        <OrderShipmentTracking events={[]} isPending={false} error="History unavailable" onRetry={onRetry} />
      </LanguageProvider>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('History unavailable');
    await screen.getByRole('button', { name: 'Retry' }).click();
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
