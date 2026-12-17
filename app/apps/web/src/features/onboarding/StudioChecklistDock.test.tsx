import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { computeCreatorOnboarding, computeTenantSetupReadiness } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { StudioChecklistPanel } from './StudioChecklistDock.js';

const renderPanel = async () => {
  let dismissed = false;
  server.use(
    http.get('/api/onboarding', () => HttpResponse.json({ ok: true, data: { onboarding: computeCreatorOnboarding({ hasCourseWithLesson: true, hasProductWithActivePrice: false, hasPublishedProduct: false, hasMember: false, paymentsConfigured: false }, dismissed) } })),
    http.post('/api/onboarding/dismiss', () => { dismissed = true; return HttpResponse.json({ ok: true, data: { onboarding: computeCreatorOnboarding({ hasCourseWithLesson: true, hasProductWithActivePrice: false, hasPublishedProduct: false, hasMember: false, paymentsConfigured: false }, true) } }); }),
    http.get('/api/onboarding/setup', () => HttpResponse.json({ ok: true, data: { setup: computeTenantSetupReadiness({ stripeConfigured: false, emailSendingConfigured: false, storageConfigured: false, legalTermsConfigured: false, publicHomeConfigured: false, billingPortalConfigured: false, videoConfigured: false, brandingConfigured: false, invoicingConfigured: false }) } })),
  );
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: '/panel', component: () => <StudioChecklistPanel scope="t1:creator@example.test" /> });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel'] }) });
  await router.load();
  return renderWithProviders(<RouterProvider router={router} />);
};

describe('Studio readiness composition', () => {
  it('renders platform setup and first steps in document flow without a fixed dock', async () => {
    await renderPanel();
    expect(await screen.findByTestId('tenant-setup-checklist')).toBeInTheDocument();
    expect(await screen.findByTestId('onboarding-checklist')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-checklist-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('studio-checklist-launcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('studio-checklist-close')).not.toBeInTheDocument();
    expect(getComputedStyle(screen.getByTestId('studio-checklist-panel')).position).not.toBe('fixed');
  });

  it('keeps required setup visible after first steps are dismissed', async () => {
    await renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: en.onboarding.dismiss }));
    await waitFor(() => expect(screen.queryByTestId('onboarding-checklist')).not.toBeInTheDocument());
    expect(screen.getByTestId('tenant-setup-checklist')).toBeInTheDocument();
    expect(screen.queryByTestId('tenant-setup-toggle')).not.toBeInTheDocument();
    expect(screen.getByTestId('tenant-setup-item-stripe')).toBeVisible();
    expect(screen.queryByTestId('tenant-setup-dismiss')).not.toBeInTheDocument();
  });
});
