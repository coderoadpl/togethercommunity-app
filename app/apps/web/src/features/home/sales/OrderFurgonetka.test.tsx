import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FurgonetkaShipmentView } from '#core/domain/furgonetka-fulfilment.js';
import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { OrderFurgonetka } from './OrderFurgonetka.js';

const fake = vi.hoisted(() => ({ shipment: vi.fn<() => Promise<FurgonetkaShipmentView>>(), quote: vi.fn(), refresh: vi.fn(), buy: vi.fn(), accept: vi.fn(), sendingCode: vi.fn(), label: vi.fn() }));
vi.mock('../../../api.js', async (importOriginal) => {
  const actual = await importOriginal<{ actions: typeof actions }>();
  return { actions: { ...actual.actions, furgonetka: {
    ...fake,
    shipment: (orderId: string) => ({ ...actual.actions.furgonetka.shipment(orderId), queryFn: fake.shipment }),
  } } };
});

const messages = en.furgonetkaOrder;
const order = { ...sampleBundleOrder, status: 'paid', fulfilmentStatus: 'to_pack' } as const;
const empty = { state: 'none', packageId: null, format: null, trackingNumber: null } as const;
const handle = `1893456000000.1549.${'a'.repeat(64)}`;
const consent = 'b'.repeat(64);

const requestQuote = async () => userEvent.click(await screen.findByRole('button', { name: messages.quote }));
const buy = async () => {
  await userEvent.click(await screen.findByRole('button', { name: messages.buy }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: messages.buy }));
};

describe('OrderFurgonetka', () => {
  it('requires a fresh quote after consent and shows a sending code instead of a file', async () => {
    fake.shipment.mockResolvedValue(empty);
    fake.quote.mockResolvedValue({ grossCents: 1549, handle, expiresAt: '2030-01-01T00:00:00Z' });
    const staged = { ...empty, packageId: '47001', format: 'digital' };
    fake.buy.mockResolvedValueOnce({ ...staged, state: 'regulations_required', consent, regulations: [{
      name: 'Example carrier terms', service: 'dpd', version: 3, datetime: '2026-12-01T00:00:00Z', content: 'Example terms', documents: [],
    }] }).mockResolvedValueOnce({ ...staged, state: 'bought', trackingNumber: 'TRACK001' });
    fake.accept.mockResolvedValue({ ...staged, state: 'staged' });
    fake.sendingCode.mockResolvedValue({ code: 'CODE123' });
    renderWithProviders(<OrderFurgonetka order={order} canWrite canAccept />);
    await requestQuote();
    expect(await screen.findByText(new RegExp(messages.quotePrice))).toBeVisible();
    expect(fake.buy).not.toHaveBeenCalled();
    await buy();
    expect(await screen.findByText(/Example carrier terms/u)).toBeVisible();
    expect(fake.buy).toHaveBeenCalledExactlyOnceWith({ orderId: order.id, parcel: {}, confirmation: handle });
    expect(fake.accept).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: messages.accept }));
    expect(await screen.findByText(messages.accepted)).toBeVisible();
    expect(fake.accept).toHaveBeenCalledExactlyOnceWith({ orderId: order.id, consent });
    expect(screen.queryByRole('button', { name: messages.buy })).not.toBeInTheDocument();
    await requestQuote();
    await buy();
    expect(screen.queryByRole('button', { name: messages.label })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: messages.showCode }));
    expect(await screen.findByText(`${messages.code}: CODE123`)).toBeVisible();
    expect(fake.label).not.toHaveBeenCalled();
  });

  it('keeps a pending label retryable without creating an empty attachment', async () => {
    fake.shipment.mockResolvedValue({ ...empty, state: 'bought', format: 'pdf_a6', packageId: '47001' });
    fake.label.mockResolvedValue(null);
    renderWithProviders(<OrderFurgonetka order={order} canWrite canAccept={false} />);
    await userEvent.click(await screen.findByRole('button', { name: messages.label }));
    expect(await screen.findByText(messages.labelPending)).toBeVisible();
    expect(screen.getByRole('button', { name: messages.label })).toBeEnabled();
  });
});

it('refreshes the localized carrier status without requesting dispatch', async () => {
  const bought = { state: 'bought', packageId: '47001', format: 'pdf_a6', trackingNumber: 'TRACK001' } as const;
  fake.shipment.mockResolvedValue(bought);
  fake.refresh.mockResolvedValue({ ...bought, trackingState: 'delivered', trackingObservedAt: '2026-11-28T10:00:00.000Z' });
  const { queryClient } = renderWithProviders(<OrderFurgonetka order={order} canWrite canAccept />);
  const detail = actions.order(order.id).queryKey;
  const history = actions.shipmentTrackingHistory(order.id).queryKey;
  queryClient.setQueryDefaults(detail, { gcTime: Infinity });
  queryClient.setQueryDefaults(history, { gcTime: Infinity });
  queryClient.setQueryData(detail, { order });
  queryClient.setQueryData(history, { events: [] });
  await userEvent.click(await screen.findByRole('button', { name: messages.refresh }));
  expect(fake.refresh).toHaveBeenCalledWith({ orderId: order.id, markShipped: false });
  expect(await screen.findByText('Carrier status: Delivered')).toBeInTheDocument();
  expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(history)?.isInvalidated).toBe(true);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it.each(['pdf_a6', 'digital'] as const)('shows newer tracking after a local refresh and hides canceled %s shipment actions', async (format) => {
  const bought = { ...empty, state: 'bought', packageId: '47001', format, trackingNumber: 'TRACK001' } as const;
  fake.shipment.mockResolvedValue(bought);
  fake.refresh.mockResolvedValue({ ...bought, trackingState: 'transit', trackingObservedAt: '2026-11-28T10:00:00.000Z' });
  const { queryClient } = renderWithProviders(<OrderFurgonetka order={order} canWrite canAccept />);
  await userEvent.click(await screen.findByRole('button', { name: messages.refresh }));
  expect(await screen.findByText('Carrier status: In transit')).toBeVisible();
  expect(screen.getByRole('button', { name: messages.markShipped })).toBeVisible();
  fake.shipment.mockResolvedValue({ ...bought, trackingState: 'canceled', trackingObservedAt: '2026-11-29T09:00:00.000Z' });
  await act(() => queryClient.invalidateQueries({ queryKey: actions.furgonetka.shipment(order.id).queryKey }));
  expect(await screen.findByText('Carrier status: Canceled by carrier')).toBeVisible();
  expect(screen.queryByRole('button', { name: messages.markShipped })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: format === 'digital' ? messages.showCode : messages.label })).not.toBeInTheDocument();
});

it('can match a saved provider draft by ID without buying or dispatching', async () => {
  fake.shipment.mockResolvedValue({ ...empty, state: 'reconciliation_required' });
  fake.refresh.mockResolvedValue({ ...empty, state: 'staged', packageId: '47001' });
  renderWithProviders(<OrderFurgonetka order={order} canWrite canAccept />);
  await userEvent.type(await screen.findByRole('textbox', { name: messages.packageId }), '47001');
  await userEvent.click(screen.getByRole('button', { name: messages.reconcilePackage }));
  expect(await screen.findByText(messages.staged)).toBeVisible();
  expect(fake.refresh).toHaveBeenLastCalledWith({ orderId: order.id, reconcilePackageId: '47001' });
});
