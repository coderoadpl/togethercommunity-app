import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { tenantSettingsSchema } from '#core/domain/index.js';
import { waitFor, within } from 'storybook/test';
import { actions } from '../api.js';
import { en } from '../i18n/en.js';
import { OrderVerification, OrderVerificationLookup } from '../features/home/sales/OrderVerification.js';
import { Box, Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { SalesLinkEditor } from '../features/home/sales-links/SalesLinkEditor.js';
import { sampleBundleProducts, sampleSalesLink, sampleBundleOrder } from '../test/sales-link-fixtures.js';
import { withSurveyPreview } from './page-decorators.js';

const VerificationPreview = () => <Box sx={{ maxWidth: '60rem', mx: 'auto', py: { xs: 1, sm: 4 } }}><Stack spacing={3}><OrderVerificationLookup onFind={() => undefined} /><OrderVerification order={sampleBundleOrder} canIssue onIssue={() => undefined} /></Stack></Box>;
const EditorPreview = () => {
  const cache = useQueryClient();
  useState(() => {
    cache.setQueryDefaults(actions.tenantSettings.queryKey, { staleTime: Infinity });
    cache.setQueryData(actions.tenantSettings.queryKey, { settings: tenantSettingsSchema.parse({ name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null }) });
    for (const product of sampleBundleProducts) {
      cache.setQueryDefaults(actions.productPrices(product.id).queryKey, { staleTime: Infinity });
      cache.setQueryData(actions.productPrices(product.id).queryKey, { prices: [{ id: `price-${product.id}`, tenantId: product.tenantId, productId: product.id, kind: 'one_time', interval: null, amountCents: product.priceCents, currency: product.currency, active: true, createdAt: product.createdAt }] });
    }
  });
  return <SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={() => undefined} onCancel={() => undefined} />;
};
const meta = { title: 'SalesLinks/Bundle', decorators: [withSurveyPreview], parameters: { locale: 'en', colorScheme: 'light', layout: 'fullscreen' }, render: () => <EditorPreview />, play: async ({ canvasElement }) => { await document.fonts.ready; const editor = within(canvasElement).queryByTestId('sales-link-editor'); if (editor !== null) await waitFor(() => { if (within(editor).getByRole('button', { name: en.salesLinks.save }).hasAttribute('disabled') || within(editor).queryByRole('status') !== null) throw new Error('Sales link editor prerequisites are not ready'); }); } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const EditorLightDesktop: Story = { render: () => <EditorPreview />, parameters: { colorScheme: 'light' }, globals: { viewport: { value: 'desktop' } } };
export const EditorLightMobile: Story = { render: () => <EditorPreview />, parameters: { colorScheme: 'light' }, globals: { viewport: { value: 'mobile' } } };
export const EditorDarkDesktop: Story = { render: () => <EditorPreview />, parameters: { colorScheme: 'dark' }, globals: { viewport: { value: 'desktop' } } };
export const EditorDarkMobile: Story = { render: () => <EditorPreview />, parameters: { colorScheme: 'dark' }, globals: { viewport: { value: 'mobile' } } };
export const VerificationLightDesktop: Story = { render: () => <VerificationPreview />, parameters: { colorScheme: 'light' }, globals: { viewport: { value: 'desktop' } } };
export const VerificationLightMobile: Story = { render: () => <VerificationPreview />, parameters: { colorScheme: 'light' }, globals: { viewport: { value: 'mobile' } } };
export const VerificationDarkDesktop: Story = { render: () => <VerificationPreview />, parameters: { colorScheme: 'dark' }, globals: { viewport: { value: 'desktop' } } };
export const VerificationDarkMobile: Story = { render: () => <VerificationPreview />, parameters: { colorScheme: 'dark' }, globals: { viewport: { value: 'mobile' } } };
