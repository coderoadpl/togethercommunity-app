import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';

describe('shipment tracking client', () => {
  it('requests the tenant-scoped order history route and parses events', async () => {
    const client = createApiClient({
      baseUrl: 'https://api.example.org',
      fetchImpl: async (input, init) => {
        expect(input).toBe('https://api.example.org/api/orders/order%2F1/shipment-tracking');
        expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
        return Response.json({
          ok: true,
          data: {
            events: [{
              id: 'event-1',
              provider: 'inpost_shipx',
              providerShipmentId: 'shipment-1',
              source: 'poll', trackingNumber: 'PL123', shipped: false, emailQueued: false,
              providerEventId: 'event-1',
              rawStatus: 'transit',
              status: 'in_transit',
              occurredAt: '2026-12-21T10:00:00.000Z',
              receivedAt: '2026-12-21T10:01:00.000Z',
              details: { location: 'Warsaw', retry: false },
            }],
          },
        });
      },
    });

    await expect(client.shipmentTrackingHistory({ orderId: 'order/1' })).resolves.toEqual({
      ok: true,
      value: {
        events: [{
          id: 'event-1',
          provider: 'inpost_shipx',
          providerShipmentId: 'shipment-1',
          source: 'poll', trackingNumber: 'PL123', shipped: false, emailQueued: false,
          providerEventId: 'event-1',
          rawStatus: 'transit',
          status: 'in_transit',
          occurredAt: '2026-12-21T10:00:00.000Z',
          receivedAt: '2026-12-21T10:01:00.000Z',
          details: { location: 'Warsaw', retry: false },
        }],
      },
    });
  });
});
