import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { LanguageProvider } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { FurgonetkaSettingsCard } from './FurgonetkaSettingsCard.js';

const renderCard = () =>
  renderWithProviders(
    <LanguageProvider language="en">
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
