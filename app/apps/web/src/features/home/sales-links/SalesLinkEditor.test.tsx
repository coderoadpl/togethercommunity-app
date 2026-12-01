import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { SalesLinkEditor } from './SalesLinkEditor.js';
import { sampleBundleProducts, sampleSalesLink } from '../../../test/sales-link-fixtures.js';
import { formatValidityTime, parseValidityTime } from './validity-time.js';

it('saves reordered non-duplicated lines and workspace validity instants', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.click(screen.getByRole('button', { name: `${en.salesLinks.moveDown}: 1` }));
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['product-2', 'product-1', 'product-3'], listed: false, validFrom: null, validTo: null }));
});

it('does not save an empty bundle', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, productIds: ['product-1'] }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.click(screen.getByRole('button', { name: en.common.remove }));
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(en.salesLinks.invalid);
});

it('shows the configured cancel return address and submits it', async () => {
  const save = vi.fn();
  const cancelReturnUrl = 'https://sales.example.test/offer#details';
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, cancelReturnUrl }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl })).toHaveValue(cancelReturnUrl);
  expect(screen.getByText(en.salesLinks.cancelReturnHelp)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl }));
});

it('submits null when the cancel return address is cleared', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, cancelReturnUrl: 'https://sales.example.test/offer' }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl }));
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl: null }));
});

it('submits an entered cancel return address', async () => {
  const save = vi.fn();
  const cancelReturnUrl = 'https://sales.example.test/offer#pricing';
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.type(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl }), cancelReturnUrl);
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl }));
});

it('round-trips unchanged variant metadata and accepts a platform cover path', async () => {
  const save = vi.fn();
  const { variantGroup, variantLabel } = sampleSalesLink;
  const coverUrl = '/api/public/assets/product-cover/bundle.png';
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, coverUrl }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByRole('textbox', { name: en.salesLinks.variantGroup })).toHaveValue(variantGroup);
  expect(screen.getByRole('textbox', { name: en.salesLinks.variantLabel })).toHaveValue(variantLabel);
  expect(screen.getByRole('textbox', { name: en.salesLinks.coverUrl })).toHaveValue(coverUrl);
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ variantGroup, variantLabel, coverUrl }));
});

it('requires a complete variant pair and clears the saved fields when emptied', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.variantGroup }));
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(en.salesLinks.invalid);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.variantLabel }));
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.coverUrl }));
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ variantGroup: null, variantLabel: null, coverUrl: null }));
});

describe('workspace validity time', () => {
  it('converts winter and summer wall times independently of the browser timezone', () => {
    expect(parseValidityTime('2026-01-10T12:00', 'Europe/Warsaw')).toBe('2026-01-10T11:00:00.000Z');
    expect(parseValidityTime('2026-07-10T12:00', 'Europe/Warsaw')).toBe('2026-07-10T10:00:00.000Z');
    expect(formatValidityTime('2026-07-10T10:00:00.000Z', 'Europe/Warsaw')).toBe('2026-07-10T12:00');
  });
  it('rejects nonexistent daylight saving wall times', () => {
    expect(parseValidityTime('2026-03-29T02:30', 'Europe/Warsaw')).toBeUndefined();
  });
});
