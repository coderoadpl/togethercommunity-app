import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { FurgonetkaSettingsCard } from './FurgonetkaSettingsCard.js';

const renderCard = () =>
  renderWithProviders(
    <LanguageProvider>
      <FurgonetkaSettingsCard canEdit />
    </LanguageProvider>,
  );

describe('FurgonetkaSettingsCard inheritance UI', () => {
  it('shows inherited notice, disables credential/OAuth/webhook/defaults controls, and keeps map key form active', async () => {
    server.use(
      http.get('*/api/integrations/furgonetka', () =>
        HttpResponse.json({
          ok: true,
          data: {
            source: 'organization',
            organizationStatus: 'active',
            redirectUri: `${window.location.origin}/api/integrations/furgonetka/oauth/callback`,
            slots: {
              sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
              production: {
                status: 'connected',
                clientId: '••••1234',
                clientSecret: '••••5678',
                companyId: 4201,
                defaults: {
                  sender: {
                    name: 'Org Warehouse',
                    email: 'dispatch@example.test',
                    phone: '+48600111222',
                    street: 'Harbour 4',
                    city: 'Gdansk',
                    postcode: '80-001',
                  },
                  sendingPoints: { dpd: 'any_parcel_shop' },
                  parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1.2 },
                  labelMode: 'printed',
                  printFormat: 'pdf_a6',
                },
                map: null,
              },
            },
          },
        })),
    );

    renderCard();

    expect(await screen.findByTestId('furgonetka-inherited-notice')).toBeInTheDocument();
    expect(screen.getByTestId('furgonetka-production-company-id')).toHaveTextContent('4201');
    expect(screen.getByRole('button', { name: 'Save app credentials' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save defaults' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Connect to Furgonetka' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
    expect(screen.queryByText('Tracking notifications')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save map key' })).toBeEnabled();
  });

  it('shows suspended warning and disables map key form when organization is suspended', async () => {
    server.use(
      http.get('*/api/integrations/furgonetka', () =>
        HttpResponse.json({
          ok: true,
          data: {
            source: 'organization',
            organizationStatus: 'suspended',
            redirectUri: `${window.location.origin}/api/integrations/furgonetka/oauth/callback`,
            slots: {
              sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
              production: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
            },
          },
        })),
    );

    renderCard();

    const alert = await screen.findByTestId('furgonetka-inherited-notice');
    expect(alert).toHaveTextContent(/suspended/i);
    expect(screen.getByRole('button', { name: 'Save map key' })).toBeDisabled();
  });
});

describe('FurgonetkaSettingsCard surface origins', () => {
  it('asks for a new registration after Studio moved and saves the map key for the Checkout origin', async () => {
    let savedOrigin: unknown = null;
    server.use(
      http.get('*/api/integrations/furgonetka', () =>
        HttpResponse.json({
          ok: true,
          data: {
            source: 'workspace',
            redirectUri: 'https://studio.example.org/api/integrations/furgonetka/oauth/callback',
            checkoutOrigin: 'https://checkout.example.org',
            slots: {
              sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
              production: {
                status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null,
                registration: 'renew_required',
                map: { origin: 'https://shop.example.org', status: 'origin_changed', managed: false },
              },
            },
          },
        })),
      http.post('*/api/integrations/furgonetka/configure', async ({ request }) => {
        const body: unknown = await request.json();
        savedOrigin = typeof body === 'object' && body !== null && 'map' in body
          && typeof body.map === 'object' && body.map !== null && 'origin' in body.map ? body.map.origin : null;
        return HttpResponse.json({
          ok: true,
          data: { status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null, map: null },
        });
      }),
    );

    renderCard();

    expect(await screen.findByTestId('furgonetka-production-registration')).toHaveTextContent('Studio moved to a new address');
    expect(screen.getByText(/checkout moved to a new address/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/map key/i), 'example-map-key');
    await userEvent.click(screen.getByRole('button', { name: 'Save map key' }));
    await vi.waitFor(() => expect(savedOrigin).toBe('https://checkout.example.org'));
  });
});

describe('FurgonetkaSettingsCard tracking webhook', () => {
  it.each([
    { stored: 'the first link', before: null, action: 'Generate webhook URL', confirm: false },
    { stored: 'a replacement', before: 'https://studio.example.org/api/webhooks/furgonetka/previous', action: 'Replace webhook URL', confirm: true },
  ])('shows the link another rotation stored when $stored loses to it', async ({ before, action, confirm }) => {
    const saved = 'https://studio.example.org/api/webhooks/furgonetka/saved-by-another-owner';
    let stored: string | null = before;
    server.use(
      http.get('*/api/integrations/furgonetka', () =>
        HttpResponse.json({
          ok: true,
          data: {
            source: 'workspace',
            redirectUri: `${window.location.origin}/api/integrations/furgonetka/oauth/callback`,
            slots: {
              sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
              production: { status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null, map: null },
            },
          },
        })),
      http.get('*/api/integrations/furgonetka/webhook', () => HttpResponse.json({ ok: true, data: { url: stored } })),
      http.post('*/api/integrations/furgonetka/webhook', () => {
        stored = saved;
        return HttpResponse.json(
          { ok: false, error: { code: 'conflict', message: 'The Furgonetka connection changed. Try again.' } },
          { status: 409 },
        );
      }),
    );

    renderCard();

    await userEvent.click(await screen.findByRole('button', { name: action }));
    if (confirm) await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: action }));

    expect(await screen.findByDisplayValue(saved)).toBeInTheDocument();
    expect(await screen.findByText('Someone changed this in the meantime. Refresh and try again.')).toBeInTheDocument();
  });
});
