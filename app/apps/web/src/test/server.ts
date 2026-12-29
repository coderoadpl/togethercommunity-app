import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import pkg from '../../../../package.json' with { type: 'json' };

const emptyTimeline = () => HttpResponse.json({ ok: true, data: { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) } });

export const server = setupServer(
  http.get('*/api/orders/:orderId/timeline', emptyTimeline),
  http.get('*/api/orders/:orderId/vat-decision', () => HttpResponse.json({ ok: true, data: null })),
  http.get('*/api/tenant/settings', () => HttpResponse.json({ ok: true, data: {
    settings: { name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: null },
  } })),
  http.get('*/api/marketing/contacts/:contactId/timeline', emptyTimeline),
  http.get('*/api/panel/list-layouts/:listId', () => HttpResponse.json({ ok: true, data: { layout: null } })),
  http.put('*/api/panel/list-layouts/:listId', async ({ request }) => HttpResponse.json({ ok: true, data: await request.json() })),
  http.delete('*/api/panel/list-layouts/:listId', () => HttpResponse.json({ ok: true, data: { reset: true } })),
  http.get('*/api/me/meta-capi/consents', () => HttpResponse.json({ ok: true, data: { consents: [] } })),
  http.get('*/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
  http.get('*/api/tenant/config-sources/storage', () => HttpResponse.json({ ok: true, data: { source: 'workspace', subfolder: null, organization: null, configured: false } })),
  http.get('*/api/my/products', () =>
    HttpResponse.json({ ok: true, data: { products: [] } }),
  ),
  http.get('*/api/courses/history', () =>
    HttpResponse.json({ ok: true, data: { versions: [] } }),
  ),
  http.get('*/api/student/lessons/:lessonId/editions', () =>
    HttpResponse.json({ ok: true, data: { editions: [], currentEdition: null } }),
  ),
  http.get('*/api/public/surfaces', () => {
    const origin = window.location.origin;
    return HttpResponse.json({ ok: true, data: {
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: origin, member: origin, storefront: origin, checkout: origin },
    } });
  }),
  http.get('*/api/tenant/surfaces', () => {
    const origin = window.location.origin;
    return HttpResponse.json({ ok: true, data: { surfaces: {
      assignments: ['main', 'studio', 'member', 'storefront', 'checkout'].map((role) => ({ role, domain: null })),
      origins: ['studio', 'member', 'storefront', 'checkout'].map((surface) => ({ surface, origin })),
    } } });
  }),
  http.get('*/api/change-proposals/summary', () =>
    HttpResponse.json({ ok: true, data: { pending: 0, pendingGroups: 0, hasProposals: false } }),
  ),
  http.get('*/api/messages/unread-count', () =>
    HttpResponse.json({ ok: true, data: { unread: 0 } }),
  ),
  http.get('*/api/member/navigation', () =>
    HttpResponse.json({ ok: true, data: { navigation: { spaces: [], courses: [], lockedSpaces: [] } } }),
  ),
  http.get('*/api/marketing/ses-onboarding/identities', () =>
    HttpResponse.json({ ok: true, data: { identities: [], accessDeniedAction: null } }),
  ),
  http.get('*/api/member/upcoming-events', () =>
    HttpResponse.json({ ok: true, data: { events: [] } }),
  ),
  http.get('*/api/spaces/:spaceId/events', () =>
    HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } }),
  ),
  http.get('*/api/public/spaces/:spaceId/events', () =>
    HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } }),
  ),
  http.get('*/api/integrations/furgonetka', () =>
    HttpResponse.json({ ok: false, error: { code: 'integration_not_configured', message: 'Furgonetka is not enabled.' } }, { status: 412 }),
  ),
  http.get('*/api/integrations/shipx', () =>
    HttpResponse.json({ ok: true, data: {
      source: 'workspace',
      sender: null,
      lockerSendingMethod: 'parcel_locker',
      courierSendingMethod: 'pop',
      sandbox: { organizationId: null, token: null, configured: false },
      production: { organizationId: null, token: null, configured: false },
    } }),
  ),
  http.get('*/api/orders/rejected-payments', () =>
    HttpResponse.json({ ok: true, data: { rejections: [] } }),
  ),
  http.get('*/api/orders/:orderId/shipment-tracking', () =>
    HttpResponse.json({ ok: true, data: { events: [] } }),
  ),
  http.get('*/api/orders/:orderId/shipx', () =>
    HttpResponse.json({ ok: true, data: { available: false, reason: 'not_inpost', environment: 'production', service: null, sendingMethod: null, parcelTemplate: 'medium', shipment: null } }),
  ),
  http.post('*/api/orders/:orderId/shipx/refresh', () =>
    HttpResponse.json({ ok: true, data: { available: false, reason: 'not_inpost', environment: 'production', service: null, sendingMethod: null, parcelTemplate: 'medium', shipment: null } }),
  ),
  http.get('*/api/public/parcel-lockers/:code', () =>
    HttpResponse.json({ ok: true, data: { status: 'unavailable' } }),
  ),
  http.get('*/api/public/payment-config', () =>
    HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: false } }),
  ),
  http.get('*/api/health', () =>
    HttpResponse.json({
      ok: true,
      data: {
        status: 'ok',
        database: 'up',
        version: pkg.version,
        sha: 'unknown',
        environment: 'test',
        production: false,
        commit: null,
        databaseFingerprint: null,
        expectedMigrations: 82,
        appliedMigrations: 82,
        schemaCurrent: true,
        schemaFingerprint: 'c087b16a6bb6',
        schemaFingerprintMatch: true,
        ksefValidator: 'ok',
      },
    }),
  ),
);

export const publicOffer = (data: unknown) =>
  http.get('*/api/public/offer', () => HttpResponse.json({ ok: true, data }));

export const anonymousMe = () =>
  http.get('*/api/me', () =>
    HttpResponse.json({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }));

export const memberMe = () =>
  http.get('*/api/me', () =>
    HttpResponse.json({
      ok: true,
      data: {
        userId: 'u1',
        email: 'member@example.com',
        emailVerified: true,
        name: 'Member',
        tenant: {
          id: 't1',
          slug: 'acme',
          name: 'Acme',
          staffRole: null,
          memberId: 'm1',
          displayName: null,
          banned: false,
        },
        impersonation: null,
      },
    }));

export const staffMe = () =>
  http.get('*/api/me', () =>
    HttpResponse.json({
      ok: true,
      data: {
        userId: 'u1',
        email: 'creator@together.dev',
        emailVerified: true,
        name: 'Demo',
        tenant: {
          id: 't1',
          slug: 'acme',
          name: 'Acme',
          staffRole: 'owner',
          memberId: null,
          displayName: null,
          banned: false,
        },
        impersonation: null,
      },
    }));

export const tenantlessMe = () =>
  http.get('*/api/me', () =>
    HttpResponse.json({
      ok: true,
      data: {
        userId: 'u1',
        email: 'member@example.com',
        emailVerified: true,
        name: 'Member',
        tenant: null,
        impersonation: null,
      },
    }));
