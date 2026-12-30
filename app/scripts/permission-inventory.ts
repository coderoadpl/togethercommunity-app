import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';
import {
  CAPABILITIES,
  PRINCIPALS,
  ROLE_CAPABILITIES,
  SHOP_CATALOG_ROUTES,
  SHOP_COUPON_ROUTES,
  SHOP_COURSE_ROUTES,
  PURCHASE_SMOKE_ROUTES,
  SHOP_DOWNLOAD_ROUTES,
  SHOP_INTEGRATION_ROUTES,
} from '#core/contract/index.js';
import {
  CHANGE_PROPOSAL_FAMILY_CAPABILITIES,
  ORGANIZATION_PRINCIPALS,
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE,
  applicationKeyCapabilities,
  applicationKeyScopeSchema,
  changeProposalSubmitCapability,
  shopManagementCapabilities,
  shopManagementScopeSchema,
  type Capability,
  type Principal,
  type RegisteredChangeProposalOperation,
  type ShopManagementKeyMode,
  type ShopManagementScope,
} from '#core/domain/index.js';

import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';
import { publicRouteManifestEntry } from '../apps/server/src/public-route-manifest.js';
import { selfAuthenticatingRouteManifestEntry } from '../apps/server/src/self-authenticating-route-manifest.js';
import { collectRuntimeRoutes } from './generate-route-table.mjs';

export const SHOP_MANAGEMENT_KEY_PRINCIPAL = 'shop-management-key (scope intersect issuing owner)';

export const SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL = 'shop-management-key in propose mode (read scopes and proposal submission intersect issuing owner)';

export const APPLICATION_KEY_PRINCIPAL = 'application-key (scope intersect issuing owner)';

type InventoryPrincipal = Principal | 'oauth-client-credential' | 'oauth-access-token' | typeof SHOP_MANAGEMENT_KEY_PRINCIPAL | typeof SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL | typeof APPLICATION_KEY_PRINCIPAL;

export interface PermissionModeRow {
  principal: InventoryPrincipal;
  capability: Capability | null;
  capabilities: readonly Capability[];
  before: readonly InventoryPrincipal[];
  after: readonly InventoryPrincipal[];
  evidence: string;
  effect?: string;
}

export interface PermissionRow {
  subject: string;
  capability: Capability | null;
  before: readonly InventoryPrincipal[];
  after: readonly InventoryPrincipal[];
  derivable: boolean;
  evidence: string;
  modes?: Readonly<Record<ShopManagementKeyMode, PermissionModeRow>>;
}

export interface SuspiciousPermission {
  subject: string;
  behavior: string;
}

export interface PermissionInventory {
  routes: PermissionRow[];
  useCases: PermissionRow[];
  sourceEvidence: AuthorizationEvidence[];
  suspicious: SuspiciousPermission[];
}

export interface AuthorizationEvidence {
  kind: 'staff-role' | 'api-key' | 'member-scope';
  location: string;
  expression: string;
}

const appRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const useCasesRoot = join(appRoot, 'core', 'server', 'usecases');
const allHumans = ['owner', 'admin', 'member', 'authenticated'] as const;
const tenantActors = ['owner', 'admin', 'member'] as const;
const staff = ['owner', 'admin'] as const;
const owner = ['owner'] as const;
const publicPrincipal = ['public'] as const;
const apiKey = ['api-key'] as const;
const reportApiKey = ['report-api-key'] as const;
const transactionalApiKey = ['transactional-api-key'] as const;
const importContentApiKey = ['import-content-api-key'] as const;
const importUsersApiKey = ['import-users-api-key'] as const;
const importApiKeys = ['import-content-api-key', 'import-users-api-key'] as const;
const operatorSecret = ['operator-secret'] as const;
const secretFingerprintReader = ['secret-fingerprint-reader'] as const;
const webhook = ['webhook'] as const;
const token = ['token'] as const;
const authenticated = ['authenticated'] as const;
const platformOwner = ['platform-owner'] as const;
const shopManagementKey = [SHOP_MANAGEMENT_KEY_PRINCIPAL, SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL] as const;
const directShopManagementKey = [SHOP_MANAGEMENT_KEY_PRINCIPAL] as const;
const purchaseSmokeKey = ['purchase-smoke-key'] as const;
const proposeShopManagementKey = [SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL] as const;
const applicationKey = [APPLICATION_KEY_PRINCIPAL] as const;

const principalsForCapability = (capability: Capability): readonly Principal[] =>
  PRINCIPALS.filter((principal) => ROLE_CAPABILITIES[principal].includes(capability));

const grantableShopManagementScopes = (mode: ShopManagementKeyMode): readonly ShopManagementScope[] =>
  mode === 'direct'
    ? shopManagementScopeSchema.options
    : shopManagementScopeSchema.options.filter((scope) =>
      !SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE.some((refused) => refused === scope));

const shopManagementKeyHolds = (capability: Capability, mode: ShopManagementKeyMode): boolean =>
  shopManagementCapabilities(grantableShopManagementScopes(mode), mode).includes(capability)
  && ROLE_CAPABILITIES.owner.includes(capability);

const applicationKeyHolds = (capability: Capability): boolean =>
  applicationKeyCapabilities(applicationKeyScopeSchema.options).includes(capability)
  && ROLE_CAPABILITIES.owner.includes(capability);

const effectiveAfter = (
  before: readonly InventoryPrincipal[],
  capability: Capability,
): readonly InventoryPrincipal[] => {
  const holders: readonly InventoryPrincipal[] = [
    ...principalsForCapability(capability),
    ...(shopManagementKeyHolds(capability, 'direct') ? directShopManagementKey : []),
    ...(shopManagementKeyHolds(capability, 'propose') ? proposeShopManagementKey : []),
    ...(applicationKeyHolds(capability) ? applicationKey : []),
  ];
  return before.filter((principal) => holders.includes(principal));
};

const capabilityForRoute = (method: string, path: string): Capability | null => {
  const declared = selfAuthenticatingRouteManifestEntry({ method, path })?.capability;
  if (declared !== undefined) return declared;
  if (path === '/api/organizations') return 'tenant:list-own';
  if (path === '/api/organizations/:organizationId') return 'organization:read';
  if (path === '/api/organizations/:organizationId/update') return 'organization:settings:write';
  if (path === '/api/organizations/:organizationId/secrets') {
    return method === 'GET' ? 'organization:secret:read' : 'organization:secret:write';
  }
  if (path === '/api/organizations/:organizationId/secrets/:key') return 'organization:secret:write';
  if (path === '/api/organizations/:organizationId/stripe') return method === 'GET' ? 'organization:secret:read' : 'organization:secret:write';
  if (path === '/api/organizations/:organizationId/stripe/:mode') return 'organization:secret:write';
  if (path === '/api/organizations/:organizationId/furgonetka' || path === '/api/organizations/:organizationId/furgonetka/services') return 'organization:secret:read';
  if (path.startsWith('/api/organizations/:organizationId/furgonetka/')) return 'organization:secret:write';
  if (path === '/api/organizations/:organizationId/storage') return 'organization:secret:read';
  if (path.startsWith('/api/organizations/:organizationId/storage/')) return 'organization:secret:write';
  if (path === '/api/organizations/:organizationId/workspaces/:tenantId/sources') return method === 'GET' ? 'organization:read' : 'organization:config-source:write';
  if (path === '/api/organizations/:organizationId/workspaces/:tenantId/email-source') return 'organization:config-source:write';
  if (path === '/api/organizations/:organizationId/workspaces/:tenantId/sources/invoicing') return 'organization:config-source:write';
  if (path === '/api/organizations/:organizationId/members') {
    return method === 'GET' ? 'organization:member:read' : 'organization:member:write';
  }
  if (path === '/api/organizations/:organizationId/members/role' || path === '/api/organizations/:organizationId/members/remove') {
    return 'organization:member:write';
  }
  if (path === '/api/organizations/:organizationId/audit-events') return 'organization:audit:read';
  if (path === '/api/organizations/:organizationId/workspaces') return 'organization:read';
  if (path === '/api/organizations/:organizationId/workspaces/link' || path === '/api/organizations/:organizationId/workspaces/unlink') {
    return 'organization:workspace:link';
  }
  if (path === '/api/tenant/organization/unlink') return 'tenant:organization:unlink';
  if (path === '/api/tenant/config-sources' || path === '/api/tenant/config-sources/invoicing' || path === '/api/tenant/config-sources/storage' || path === '/api/tenant/email-source') return method === 'GET' ? 'tenant:secret:read' : 'tenant:config-source:write';
  if (path === '*' || path === '/*') return 'offer:read';
  if (path === '/manifest.webmanifest') return 'offer:read';
  if (path === '/robots.txt' || path === '/sitemap.xml') return 'offer:read';
  if (path === '/api/download-copies') return 'order:read';
  if (path === '/api/change-proposals' || path.startsWith('/api/change-proposals/')) return method === 'GET' ? 'proposal:read' : 'proposal:decide';
  if (path === DOMAIN_ROUTING_CHECK_PATH || path.startsWith('/api/health')) return 'health:read';
  if (publicRouteManifestEntry({ method, path })?.why.toLowerCase().includes('authentication') === true) return 'auth:use';
  if (path === '/api/public/offer' || path === '/offer/:slug') return 'offer:read';
  if (path === '/api/public/orders/qr/:token') return 'offer:read';
  if (path === '/api/public/navigation') return 'offer:read';
  if (path === '/api/public/surfaces') return 'offer:read';
  if (path === '/api/public/courses/:courseId/structure') return 'offer:read';
  if (path === '/api/public/spaces/:spaceId/feed') return 'offer:read';
  if (path === '/api/public/spaces/:spaceId/posts/:postId') return 'offer:read';
  if (path.startsWith('/api/public/spaces/') && path.includes('/events')) return 'offer:read';
  if (path === '/api/public/assets/:kind/:file') return 'offer:read';
  if (path === '/api/image-assets/course-cover/upload' || path === '/api/image-assets/course-cover/complete') return 'course:write';
  if (path === '/api/image-assets/product-cover/upload' || path === '/api/image-assets/product-cover/complete') return 'product:write';
  if (path === '/api/image-assets/product-image/upload' || path === '/api/image-assets/product-image/complete') return 'product:write';
  if (path === '/api/image-assets/branding/upload' || path === '/api/image-assets/branding/complete') return 'tenant:settings:write';
  if (path === '/api/public/payment-config' || path === '/api/public/checkout/session-status' || path === '/api/public/checkout/coupon' || path === '/api/public/checkout/billing-lookup' || path === '/api/public/parcel-lockers/:code') return 'checkout:read';
  if (path === '/api/public/checkout/session' || path === '/api/public/checkout/inline-retire' || path === '/api/public/checkout/test-purchase' || path === '/api/public/sales-links/:slug/checkout') return 'checkout:start';
  if (path === '/api/public/auth-config' || path === '/api/public/auth-resolve' || path === '/api/public/account/email-change/confirm') return 'auth:use';
  if (path.startsWith('/api/webhooks/')) return 'webhook:process';
  if (path === '/api/public/meta-capi/consent') return 'marketing:consent:write';
  if (path.startsWith('/u/')) return method === 'GET' ? 'marketing:consent:read' : 'marketing:consent:write';
  if (path.startsWith('/marketing/confirm/')) return method === 'GET' ? 'marketing:consent:read' : 'marketing:consent:write';
  if (path.startsWith('/marketing/forms/')) return 'offer:read';
  if (path.startsWith('/api/public/marketing/forms/')) return method === 'POST' ? 'marketing:consent:write' : 'offer:read';
  if (path.startsWith('/api/marketing/forms')) return method === 'GET' ? 'marketing:list:read' : 'marketing:list:write';
  if (path.startsWith('/api/public/sales-links/')) return 'offer:read';
  if (path === '/api/sales-links' || path.startsWith('/api/sales-links/')) return method === 'GET' ? 'product:read' : 'product:write';
  if (path.startsWith('/api/public/surveys/')) return 'offer:read';
  if (path === '/api/surveys' || path.startsWith('/api/surveys/')) return method === 'GET' ? 'survey:read' : 'survey:write';
  if (path === '/api/panel/list-layouts/:listId') return 'order:read';
  if (path === '/api/push/devices') return 'order:read';
  if (path === '/api/push/devices/remove') return 'tenant:list-own';
  if (path.startsWith('/legal/')) return 'legal:read';
  if (path.startsWith('/courses/')) return 'offer:read';
  if (
    path === '/api/internal/dispatch-email'
    || path === '/api/internal/dispatch-auto-invoices'
    || path === '/api/internal/dispatch-ksef'
    || path === '/api/internal/domain-check'
    || path === '/api/internal/reseed-acme'
    || path === '/api/internal/sanitize-staging-secrets'
  ) return 'scheduler:dispatch';
  if (path.startsWith('/api/internal/scheduler-runs')) return 'scheduler:read';
  if (path === '/api/public/terms-consent') return 'terms:accept';
  if (path === '/api/tenants' && method === 'POST') return 'tenant:create';
  if (path.startsWith('/api/dev/')) return method === 'GET' ? 'development:inspect' : 'development:mutate';
  if (path === '/api/subscriptions/:subscriptionId/cancel-preview') return 'order:refund';
  if (path === '/api/subscriptions/:subscriptionId/cancellations') return method === 'GET' ? 'member:commerce:read' : 'order:refund';
  if (path === '/api/m2m/subscriptions/adopt' || path === '/api/subscriptions/adopt') return 'subscriptions:adopt';
  if (path === '/api/m2m/subscriptions/stripe' || path === '/api/subscriptions/stripe') return 'subscriptions:read';
  if (path === '/api/m2m/enroll') return 'enrollment:create';
  if (path.startsWith('/api/m2m/transactional/messages')) return method === 'GET' ? 'transactional:message:read' : 'transactional:message:send';
  if (
    path === '/api/m2m/import/members'
    || path === '/api/m2m/import/grants'
    || path === '/api/m2m/import/progress'
  ) return 'import:users-write';
  if (path.startsWith('/api/m2m/import/')) return 'import:content-write';
  const directoryPath = path.replace('/api/m2m/marketing/', '/api/marketing/');
  if (path === '/api/internal/marketing/imports/tick' || (directoryPath.startsWith('/api/marketing/') && (directoryPath.endsWith('/contacts/sync') || directoryPath.endsWith('/process')))) return 'scheduler:dispatch';
  if (path === '/api/marketing/contacts/:contactId/timeline/notes') return 'order:write';
  if (directoryPath.startsWith('/api/marketing/contacts')) return method === 'GET' ? 'marketing:contact:read' : 'marketing:contact:write';
  if (directoryPath.startsWith('/api/marketing/lists')) return method === 'GET' || directoryPath.endsWith('/preview') ? 'marketing:list:read' : 'marketing:list:write';
  if (directoryPath.startsWith('/api/marketing/contact-imports') || directoryPath === '/api/marketing/suppressions/import') return 'marketing:import:write';
  if (path.startsWith('/api/m2m/marketing/messages')) return method === 'GET' ? 'marketing:message:read' : 'marketing:message:send';
  if (path === '/api/m2m/marketing/eligibility') return 'marketing:consent:read';
  if (path === '/api/m2m/marketing/consents') return 'marketing:consent:write';
  if (path.startsWith('/api/m2m/marketing/suppressions')) return method === 'GET' ? 'marketing:suppression:read' : 'marketing:suppression:write';
  if (path === '/api/m2m/marketing/consent-definitions') return 'marketing:consent:read';
  if (path === '/api/m2m/marketing/templates') return 'marketing:layout:read';
  if (path === '/api/internal/marketing/tick') return 'scheduler:dispatch';
  if (path.startsWith('/api/marketing/consent-definitions')) return method === 'GET' ? 'marketing:consent-definition:read' : 'marketing:consent-definition:write';
  if (path.startsWith('/api/marketing/scheduler-runs')) return 'scheduler:read';
  if (path.startsWith('/api/marketing/campaigns')) {
    if (method === 'GET') return 'marketing:campaign:read';
    return path.endsWith('/schedule') || path.endsWith('/action') || path.endsWith('/test') || path.endsWith('/uncertain/retry')
      ? 'marketing:campaign:send'
      : 'marketing:campaign:write';
  }
  if (path === '/api/marketing/audience-preview') return 'marketing:campaign:read';
  if (path.startsWith('/api/marketing/documents')) return method === 'GET' ? 'marketing:document:read' : 'marketing:document:write';
  if (path.startsWith('/api/marketing/layouts')) return method === 'GET' ? 'marketing:layout:read' : 'marketing:layout:write';
  if (path === '/api/marketing/ses-onboarding/identities') return 'marketing:ses:write';
  if (path.startsWith('/api/marketing/sns-inbox') || path.startsWith('/api/marketing/ses-') || path === '/api/marketing/smtp/test') return method === 'GET' ? 'marketing:ses:read' : 'marketing:ses:write';
  if (path === '/api/marketing/reputation') return 'marketing:reputation:read';
  if (path === '/api/marketing/suppressions') return method === 'GET' ? 'marketing:suppression:read' : 'marketing:suppression:write';
  if (path.startsWith('/api/marketing/sends') || /^\/api\/members\/:id\/emails$/.test(path)) return 'marketing:delivery:read';
  if (path === '/api/me' || path === '/api/tenants') return 'tenant:list-own';
  if (path === '/api/meta-capi/events') return 'tenant:settings:write';
  if (path === '/api/me/meta-capi/consents') return 'member:billing:read';
  if (path === '/api/me/meta-capi/withdraw') return 'member:profile:self-write';
  if (path === '/api/me/billing-orders') return 'member:billing:read';
  if (path === '/api/me/data-export') return 'member:data-export:self-read';
  if (path === '/api/me/erasure-request') return 'member:erasure:self-request';
  if (path === '/api/me/profile') return 'member:profile:self-write';
  if (path.startsWith('/api/me/avatar/')) return 'member:profile:self-write';
  if (path === '/api/me/sessions' || path === '/api/me/sign-in-mail/latest') return 'account:session:self-read';
  if (path.startsWith('/api/me/sessions/')) return 'account:session:self-revoke';
  if (path === '/api/me/email-change') return 'account:email:self-change';
  if (path === '/api/member/navigation') return 'space:read';
  if (path === '/api/member/home-feed') return 'space:read';
  if (path === '/api/member/upcoming-events') return 'event:read';
  if (path === '/api/events/rsvp') return 'event:rsvp';
  if (path === '/api/spaces/:spaceId/events' || path.startsWith('/api/events')) {
    return method === 'GET' ? 'event:read' : 'event:write';
  }
  if (path === '/api/my/products') return 'member:product:read';
  if (path.startsWith('/api/my/products/')) return 'member:product:read';
  if (path === '/api/members/ban') return 'member:ban';
  if (path === '/api/members/email-change' || path === '/api/members/access-transfer') return 'member:email:reassign';
  if (path.startsWith('/api/impersonation/') || path === '/api/tenant/audit-events') return 'member:impersonate';
  if (path === '/api/members') return method === 'POST' ? 'member:create' : 'member:read';
  if (path === '/api/members/erasure-requests') return 'member:erasure:read';
  if (/^\/api\/members\/erasure-requests\/:requestId\/reject$/.test(path)) return 'member:remove';
  if (path === '/api/members/export') return 'member:export';
  if (path.endsWith('/commerce') && path.startsWith('/api/members/')) return 'member:commerce:read';
  if (path.endsWith('/grants') && path.startsWith('/api/members/')) return 'member:grant:read';
  if (path.endsWith('/timeline') && path.startsWith('/api/members/')) return 'member:timeline:read';
  if (path.endsWith('/learning-summary')) return 'member:learning:read';
  if (path.endsWith('/progress-reset')) return 'member:progress:manage';
  if (path.startsWith('/api/members/') && method === 'DELETE') return 'member:remove';
  if (path === '/api/grants' || path.startsWith('/api/grants/')) return 'member:grant:write';
  if (path === '/api/sign-in-clients' || path.startsWith('/api/sign-in-clients/')) {
    return method === 'GET' ? 'sign-in-client:read' : 'sign-in-client:write';
  }
  if (path === '/api/api-keys') return method === 'GET' ? 'api-key:read' : 'api-key:write';
  if (path.startsWith('/api/api-keys/')) return 'api-key:write';
  if (path === '/api/tenant-secrets') return method === 'GET' ? 'tenant:secret:read' : 'tenant:secret:write';
  if (path.startsWith('/api/tenant-secrets/')) return 'tenant:secret:write';
  if (path.startsWith('/api/tenant/team')) return 'tenant:settings:write';
  if (path === '/api/member/settings') return 'member:settings:read';
  if (path === '/api/tenant/settings') return method === 'GET' ? 'tenant:settings:read' : 'tenant:settings:write';
  if (path === '/api/tenant/routing') return 'tenant:domain:read';
  if (path.startsWith('/api/tenant/redirects')) {
    return method === 'GET' ? 'tenant:domain:read' : 'tenant:settings:write';
  }
  if (path === '/api/tenant/domains/storage-cors/check') return 'integration:test';
  if (path.startsWith('/api/tenant/domains')) return 'tenant:settings:write';
  if (path.startsWith('/api/tenant/surfaces')) return method === 'GET' ? 'tenant:domain:read' : 'tenant:settings:write';
  if (path === '/api/support/message') return 'support:request';
  if (path.startsWith('/api/platform/sign-in-clients/')) return 'platform:sign-in-client:activate';
  if (path === '/api/platform/data-reset') return 'platform:data:reset';
  if (path.startsWith('/api/onboarding')) return method === 'GET' ? 'tenant:onboarding:read' : 'tenant:onboarding:write';
  if (path === '/api/checkout/stripe-test-session') return 'product:write';
  if (path === '/api/checkout/test-purchase-token') return 'product:write';
  if (path === '/api/integrations/stripe/test-mode/remove') return 'tenant:secret:write';
  if (path === '/api/integrations/stripe/probe') return 'tenant:secret:write';
  if (path === '/api/integrations/stripe/configure') return 'tenant:secret:write';
  if (path === '/api/integrations/shipx') return 'tenant:secret:read';
  if (path === '/api/integrations/shipx/configure') return 'tenant:secret:write';
  if (path === '/api/integrations/shipx/webhook') return 'tenant:secret:write';
  if (path === '/api/integrations/furgonetka' || path === '/api/integrations/furgonetka/services') return 'tenant:secret:read';
  if (path.startsWith('/api/integrations/furgonetka/')) return 'tenant:secret:write';

  if (path === '/api/integrations/bunny/videos') return 'course:read';
  if (path === '/api/integrations/storage/configure') return 'tenant:secret:write';
  if (path.startsWith('/api/integrations/telemetry')) return method === 'GET' ? 'tenant:secret:read' : 'tenant:settings:write';
  if (path.startsWith('/api/integrations/')) return 'integration:test';
  if (path === '/api/products') return method === 'GET' ? 'product:read' : 'product:write';
  if (path === '/api/products/update' || path === '/api/products/delete') return 'product:write';
  if (path === '/api/products/unpublish') return 'product:publish';
  if (path === '/api/products/:productId/stock' || path.startsWith('/api/products/stock/')) return method === 'GET' ? 'product:read' : 'product:write';
  if (path.startsWith('/api/products/') && path.includes('/downloads')) {
    return method === 'GET' ? 'product:read' : 'product:write';
  }
  if (path.endsWith('/publish')) return 'product:publish';
  if (path.endsWith('/access-items')) return 'product:access:write';
  if (path.endsWith('/access-issues')) return 'product:access:read';
  if (path.includes('/prices')) return method === 'GET' ? 'product:price:read' : 'product:price:write';
  if (path === '/api/orders/verify/:reference') return 'order:read';
  if (path === '/api/orders/:orderId/lines/:productId/issue') return 'order:write';
  if (path === '/api/orders/:orderId/ship') return 'order:write';
  if (path === '/api/orders/:orderId/personalization') return 'order:write';
  if (path === '/api/orders/:orderId/delivery-details') return 'order:write';
  if (method === 'POST' && ['/api/orders/:orderId/billing-details', '/api/orders/:orderId/billing-details/lookup'].includes(path)) return 'invoice:write';
  if (path === '/api/orders/packing-list') return 'order:export';
  if (['/api/orders/:orderId/refund-preview', '/api/orders/:orderId/refunds', '/api/orders/:orderId/packing-list'].includes(path)) return 'order:refund';
  if (path === '/api/orders/:orderId/timeline/notes') return 'order:write';
  if (path === '/api/orders/:orderId/timeline') return 'order:read';
  if (path === '/api/orders/changes') return 'order:read';
  if (path === '/api/orders/:orderId/furgonetka/regulations/accept') return 'tenant:secret:write';
  if (path.startsWith('/api/orders/:orderId/furgonetka')) return method === 'GET' ? 'order:read' : 'order:write';
  if (path === '/api/orders/:orderId/shipx') return method === 'GET' ? 'order:read' : 'order:write';
  if (path === '/api/orders/:orderId/shipment-tracking') return 'order:read';
  if (['/api/orders/:orderId/shipx/refresh', '/api/orders/:orderId/shipx/label', '/api/orders/:orderId/shipx/discard'].includes(path)) return 'order:write';
  if (path === '/api/orders/reconciliation' || path === '/api/orders/rejected-payments') return 'order:reconcile';
  if (path === '/api/orders' || /^\/api\/orders\/:[^/]+$/.test(path)) return 'order:read';
  if (path === '/api/orders/consumer-sales-summary') return 'order:export';
  if (path === '/api/orders/export') return 'order:export';
  if (path === '/api/sales/summary') return 'sales:read';
  if (path === '/api/sales/oss-threshold') return 'tenant:settings:read';
  if (path === '/api/orders/:orderId/vat-decision') return 'order:read';
  if (path === '/api/orders/:orderId/invoice/preview' || path === '/api/orders/:orderId/invoice/preview/pdf') return 'invoice:write';
  if (path.includes('/invoice') || path.includes('/invoices/')) {
    if (path.startsWith('/api/me/')) return 'invoice:member-read';
    return method === 'GET' ? 'invoice:read' : 'invoice:write';
  }
  if (path.startsWith('/api/coupons')) {
    if (method === 'GET' && (path === '/api/coupons' || path === '/api/coupons/export' || path.includes('/stats'))) return 'coupon:report';
    return method === 'GET' ? 'coupon:read' : 'coupon:write';
  }
  if (path.startsWith('/api/courses/history') && method === 'GET') return 'course:history:read';
  if (path === '/api/courses' || path.startsWith('/api/courses/')) return method === 'GET' ? 'course:read' : 'course:write';
  if (path.startsWith('/api/modules') || path.startsWith('/api/lessons')) return method === 'GET' ? 'course:read' : 'course:write';
  if (path.startsWith('/api/student/')) {
    if (path.includes('/progress') || path.includes('/last-viewed') || path.includes('/complete') || path.includes('/uncomplete')) {
      return method === 'GET' ? 'member:progress:read' : 'member:progress:self-write';
    }
    return 'lesson:play';
  }
  if (path === '/api/posts/:postId/permanent') return 'community:moderate';
  if (path === '/api/posts/pin') return 'community:pin';
  if (path === '/api/posts/report') return 'community:report';
  if (path === '/api/reports') return 'community:report:read';
  if (path === '/api/reports/resolve') return 'community:moderate';
  if (path === '/api/dm-reports') return 'community:report:read';
  if (path === '/api/dm-reports/resolve') return 'community:moderate';
  if (path === '/api/messages/report') return 'community:report';
  if (path.startsWith('/api/posts') || path.startsWith('/api/discussion') || path.startsWith('/api/threads')) {
    return method === 'GET' ? 'community:read' : 'community:write';
  }
  if (path.includes('/follow') || path.includes('/react') || path === '/api/spaces/:spaceId/seen') return 'space:interact';
  if (path === '/api/spaces/staff') return 'space:write';
  if (path.startsWith('/api/spaces')) return method === 'GET' ? 'space:read' : 'space:write';
  if (path.startsWith('/api/notifications')) return method === 'GET' ? 'notification:read' : 'notification:write';
  if (path.startsWith('/api/messages')) return method === 'GET' ? 'dm:read' : 'dm:write';
  if (path === '/api/bunny/videos') return 'course:read';
  if (path === '/api/bunny/test') return 'integration:test';
  return null;
};

const beforeForRoute = (
  method: string,
  path: string,
): readonly InventoryPrincipal[] => {
  if (/^\/api\/(?:m2m\/)?marketing\//.test(path) && (path.endsWith('/process') || path.endsWith('/contacts/sync'))) return path.startsWith('/api/m2m/') ? [] : staff;
  const route = { method, path };
  const publicEntry = publicRouteManifestEntry(route);
  if (publicEntry !== undefined) {
    if (path === OAUTH2_ROUTES.token.path) return ['oauth-client-credential'];
    if (path === OAUTH2_ROUTES.userinfo.path) return ['oauth-access-token'];
    if (path === '/api/public/meta-capi/consent') return token;
    if (path.startsWith('/api/webhooks/')) return webhook;
    if (path.startsWith('/u/') || path.startsWith('/marketing/confirm/')) return token;
    return publicPrincipal;
  }
  const selfAuthenticatingEntry = selfAuthenticatingRouteManifestEntry(route);
  if (selfAuthenticatingEntry !== undefined) {
    if (selfAuthenticatingEntry.mechanism === 'Tenant API key') {
      if (path === '/api/m2m/subscriptions/adopt') return ['subscriptions-adopt-api-key'];
      if (path === '/api/m2m/subscriptions/stripe') return ['subscriptions-read-api-key'];
      if (selfAuthenticatingEntry.capability !== undefined) return principalsForCapability(selfAuthenticatingEntry.capability);
      if (path === '/api/m2m/import/validate') return importApiKeys;
      if (
        path === '/api/m2m/import/members'
        || path === '/api/m2m/import/grants'
        || path === '/api/m2m/import/progress'
      ) return importUsersApiKey;
      if (path.startsWith('/api/m2m/import/')) return importContentApiKey;
      return path.startsWith('/api/m2m/transactional/messages') ? transactionalApiKey : apiKey;
    }
    if (selfAuthenticatingEntry.mechanism === 'Shop management key') {
      if (path === '/api/m2m/shop/proposals' || path.startsWith('/api/m2m/shop/proposals/')) return proposeShopManagementKey;
      return method === 'GET' ? shopManagementKey : directShopManagementKey;
    }
    if (selfAuthenticatingEntry.mechanism === 'Secret fingerprint read secret') return secretFingerprintReader;
    if (selfAuthenticatingEntry.mechanism === 'Application key') return applicationKey;
    if (selfAuthenticatingEntry.mechanism.includes('secret')) return operatorSecret;
    if (selfAuthenticatingEntry.mechanism.includes('session')) return authenticated;
    return publicPrincipal;
  }
  if (path === '/api/me' || path === '/api/tenants' || path === '/api/organizations' || path === '/api/push/devices/remove') return allHumans;
  if (path.startsWith('/api/organizations/')) {
    const capability = capabilityForRoute(method, path);
    return capability === null ? [] : principalsForCapability(capability);
  }
  if (path === '/api/meta-capi/events') return owner;
  if (path.startsWith('/api/me/meta-capi/')) return tenantActors;
  if (path.startsWith('/api/me/sessions') || path === '/api/me/sign-in-mail/latest' || path === '/api/me/email-change') return tenantActors;
  if (path === '/api/me/billing-orders' || path === '/api/me/data-export' || path === '/api/me/erasure-request' || path === '/api/me/profile' || path.startsWith('/api/me/avatar/') || path.startsWith('/api/my/products') || path.startsWith('/api/me/invoices/')) return tenantActors;
  if (path === '/api/member/settings') return tenantActors;
  if (path === '/api/member/navigation') return tenantActors;
  if (path === '/api/member/home-feed') return tenantActors;
  if (path === '/api/member/upcoming-events') return tenantActors;
  if (path === '/api/spaces/:spaceId/events' || path.startsWith('/api/events')) {
    return method === 'GET' || path === '/api/events/rsvp' ? tenantActors : staff;
  }
  if (path.startsWith('/api/student/')) {
    return tenantActors;
  }
  if (path === '/api/integrations/telemetry' && method === 'GET') return staff;
  if (path === '/api/orders/:orderId/furgonetka/regulations/accept') return owner;
  if (path === '/api/integrations/shipx' && method === 'GET') return staff;
  if (path === '/api/integrations/shipx/webhook') return owner;
  if (path === '/api/integrations/furgonetka/webhook') return owner;
  if (path === '/api/integrations/furgonetka' || path === '/api/integrations/furgonetka/services') return staff;

  if (path === '/api/tenant/settings' && method === 'GET') return staff;
  if (path.startsWith('/api/tenant/team')) return owner;
  if (path === '/api/tenant/organization/unlink') return owner;
  if (path === '/api/tenant/config-sources' || path === '/api/tenant/config-sources/invoicing' || path === '/api/tenant/config-sources/storage' || path === '/api/tenant/email-source') return method === 'GET' ? staff : owner;
  if (path === '/api/tenant/routing') return staff;
  if (path.startsWith('/api/tenant/redirects')) return method === 'GET' ? staff : owner;
  if (path.startsWith('/api/tenant/surfaces')) return method === 'GET' ? staff : owner;
  if (path === '/api/support/message') return tenantActors;
  if (path === '/api/platform/data-reset' || path.startsWith('/api/platform/sign-in-clients/')) return platformOwner;
  if (path === '/api/api-keys/:id/import-audit') return owner;
  if (path === '/api/sign-in-clients' || path.startsWith('/api/sign-in-clients/')) return owner;
  if (path === '/api/api-keys/shop-management' || path.startsWith('/api/api-keys/shop-management/')) return owner;
  if (path === '/api/api-keys/application' || path.startsWith('/api/api-keys/application/')) return owner;
  if (path === '/api/change-proposals' || path.startsWith('/api/change-proposals/')) return owner;
  if (path === '/api/posts/:postId/permanent') return staff;
  if (path === '/api/posts/pin') return staff;
  if (path.startsWith('/api/posts') || path.startsWith('/api/discussion') || path.startsWith('/api/threads') || path.startsWith('/api/notifications') || path.startsWith('/api/messages')) return tenantActors;
  if (path.startsWith('/api/spaces') && path !== '/api/spaces/staff' && method === 'GET') return tenantActors;
  if (path.includes('/follow') || path.includes('/react') || path === '/api/spaces/:spaceId/seen') return tenantActors;
  if (
    (path === '/api/tenant/settings' && method !== 'GET')
    || (path.startsWith('/api/tenant-secrets') && method !== 'GET')
    || (path.startsWith('/api/api-keys') && method !== 'GET')
    || (path.startsWith('/api/integrations/') && path !== '/api/integrations/bunny/videos')
    || path === '/api/bunny/test'
    || path.startsWith('/api/image-assets/branding/')
    || path.startsWith('/api/tenant/domains')
  ) return owner;
  return staff;
};

const reachableForRoute = (
  method: string,
  path: string,
): readonly InventoryPrincipal[] => {
  const route = { method, path };
  const publicEntry = publicRouteManifestEntry(route);
  if (publicEntry !== undefined) return beforeForRoute(method, path);
  const selfAuthenticatingEntry = selfAuthenticatingRouteManifestEntry(route);
  if (selfAuthenticatingEntry !== undefined) return beforeForRoute(method, path);
  if (path === '/api/me' || path === '/api/tenants' || path === '/api/organizations' || path === '/api/push/devices/remove') return allHumans;
  if (path.startsWith('/api/organizations/')) return ORGANIZATION_PRINCIPALS;
  if (path === '/api/platform/data-reset' || path.startsWith('/api/platform/sign-in-clients/')) return platformOwner;
  return tenantActors;
};

interface KeyModeRouteBranch {
  capabilities: readonly Capability[];
  effect: string;
}

interface KeyModeRouteRefusal {
  refusedByMode: string;
}

export interface KeyModeRoute {
  direct: KeyModeRouteBranch | KeyModeRouteRefusal;
  propose: KeyModeRouteBranch;
}

const KEY_MODE_SUBJECT_SUFFIX = { direct: ' (direct-mode key)', propose: ' (propose-mode key)' } as const;

const stagedFileBranches = (effect: string, extra: readonly Capability[] = []): KeyModeRoute => ({
  direct: { capabilities: ['product:write', ...extra], effect: `${effect}; the key attaches a staged file live` },
  propose: {
    capabilities: ['proposal:asset:upload', 'proposal:submit:catalog', ...extra],
    effect: `${effect}; a staged file reaches buyers only through an approved proposal`,
  },
});

const imageBranches = (live: Capability, submission: Capability): KeyModeRoute => ({
  direct: { capabilities: [live], effect: 'uploads an image that the key publishes live' },
  propose: {
    capabilities: ['proposal:asset:upload', submission],
    effect: 'uploads into the private quarantine of the key; only the approval of a proposal that attaches the image publishes it',
  },
});

const fileProposalBranches = (operation: RegisteredChangeProposalOperation, live: string): KeyModeRoute => ({
  direct: { capabilities: ['product:write'], effect: live },
  propose: {
    capabilities: [changeProposalSubmitCapability(operation), 'product:read'],
    effect: `stores a ${operation} proposal, which only an owner approval applies`,
  },
});

const courseProposalBranches = (operation: RegisteredChangeProposalOperation): KeyModeRoute => ({
  direct: {
    refusedByMode: 'shop:courses:write cannot be granted to a direct-mode key, and the route refuses a direct-mode key before any handler',
  },
  propose: {
    capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.read],
    effect: `stores a ${operation} proposal, which only an owner approval applies`,
  },
});

const couponProposalBranches = (operation: RegisteredChangeProposalOperation): KeyModeRoute => ({
  direct: {
    refusedByMode: 'shop:coupons:write cannot be granted to a direct-mode key, and the route refuses a direct-mode key before any handler',
  },
  propose: {
    capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.coupons.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.coupons.read],
    effect: `stores a ${operation} proposal, which only an owner approval applies`,
  },
});

export const KEY_MODE_ROUTES: Readonly<Record<string, KeyModeRoute>> = {
  'POST /api/m2m/shop/downloads/upload': stagedFileBranches('starts a private upload of the key'),
  'POST /api/m2m/shop/downloads/complete': stagedFileBranches('stages the uploaded file as a private file of the key'),
  'POST /api/m2m/shop/downloads/copy': stagedFileBranches('stages a private copy of a product file for the key', ['product:read']),
  'GET /api/m2m/shop/downloads/staged': stagedFileBranches('lists the files the key staged'),
  'DELETE /api/m2m/shop/downloads/staged/:id': stagedFileBranches('discards a file the key staged'),
  'POST /api/m2m/shop/image-assets/product-cover/upload': imageBranches('product:write', 'proposal:submit:catalog'),
  'POST /api/m2m/shop/image-assets/product-cover/complete': imageBranches('product:write', 'proposal:submit:catalog'),
  'POST /api/m2m/shop/image-assets/branding/upload': imageBranches('tenant:settings:write', 'proposal:submit:settings'),
  'POST /api/m2m/shop/image-assets/branding/complete': imageBranches('tenant:settings:write', 'proposal:submit:settings'),
  [`POST ${SHOP_CATALOG_ROUTES.setProductAccess.path}`]: {
    direct: { capabilities: ['product:access:write'], effect: 'reaches the owner\'s access editor, whose capability no key scope grants, and is refused' },
    propose: { capabilities: ['proposal:submit:catalog', 'product:read'], effect: 'stores a product.set-access proposal, which only an owner approval applies' },
  },
  [`POST ${SHOP_DOWNLOAD_ROUTES.addProductDownload.path}`]: fileProposalBranches('download.add', 'attaches a file the key staged to the product live'),
  [`POST ${SHOP_DOWNLOAD_ROUTES.replaceProductDownload.path}`]: fileProposalBranches('download.replace', 'replaces a product file live with a file the key staged'),
  [`POST ${SHOP_DOWNLOAD_ROUTES.removeProductDownload.path}`]: fileProposalBranches('download.remove', 'removes a product file live'),
  [`GET ${SHOP_INTEGRATION_ROUTES.shipxSender.path}`]: {
    direct: { capabilities: ['integration:settings:read'], effect: 'reaches the narrow sender read, whose capability no direct-mode scope grants, and is refused; a direct-mode key reads the sender on GET /api/m2m/shop/integrations/shipx' },
    propose: { capabilities: ['integration:settings:read'], effect: 'reads the sender and whether each connection is configured, never a credential, a masked preview or a secret name' },
  },
  [`POST ${SHOP_COURSE_ROUTES.createCourse.path}`]: courseProposalBranches('course.create'),
  [`POST ${SHOP_COURSE_ROUTES.renameCourse.path}`]: courseProposalBranches('course.update'),
  [`POST ${SHOP_COURSE_ROUTES.updateCourse.path}`]: courseProposalBranches('course.update'),
  [`POST ${SHOP_COURSE_ROUTES.archiveCourse.path}`]: courseProposalBranches('course.archive'),
  [`POST ${SHOP_COURSE_ROUTES.restoreCourse.path}`]: courseProposalBranches('course.restore'),
  [`POST ${SHOP_COURSE_ROUTES.createLesson.path}`]: courseProposalBranches('lesson.create'),
  [`POST ${SHOP_COURSE_ROUTES.createModule.path}`]: courseProposalBranches('module.create'),
  [`POST ${SHOP_COURSE_ROUTES.renameLesson.path}`]: courseProposalBranches('lesson.update'),
  [`POST ${SHOP_COURSE_ROUTES.renameModule.path}`]: courseProposalBranches('module.update'),
  [`POST ${SHOP_COURSE_ROUTES.setLessonContent.path}`]: {
    direct: courseProposalBranches('lesson.update-content').direct,
    propose: {
      capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.read],
      effect: 'stores a lesson.update-content proposal, which only an owner approval applies; a content rule refusal names only the block number and the rule it breaks, and an HTML element or attribute refusal also carries the refused name cut at 64 code points, a size, entry count or group refusal names no block number and no rule, the submission receipt does not state whether the recorded content change can be applied, and a missing lesson and a lesson of another workspace get the same 404',
    },
  },
  [`POST ${SHOP_COURSE_ROUTES.setLessonDuration.path}`]: {
    direct: courseProposalBranches('lesson.set-duration').direct,
    propose: {
      capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.read],
      effect: 'stores a lesson.set-duration proposal, which only an owner approval applies; a duration equal to the stored one is refused as a change of nothing, which the lesson read already shows, and a missing lesson and a lesson of another workspace get the same 404',
    },
  },
  [`POST ${SHOP_COURSE_ROUTES.setLessonPreview.path}`]: {
    direct: courseProposalBranches('lesson.set-preview').direct,
    propose: {
      capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.courses.read],
      effect: 'stores a lesson.set-preview proposal, which only an owner approval applies; turning the flag on is refused when no publicly visible course contains the lesson and a flag equal to the stored one is refused as a change of nothing, both of which the course, module and lesson reads already show, and a missing lesson and a lesson of another workspace get the same 404',
    },
  },
  [`POST ${SHOP_COUPON_ROUTES.createCoupon.path}`]: couponProposalBranches('coupon.create'),
  [`POST ${SHOP_COUPON_ROUTES.archiveCoupon.path}`]: couponProposalBranches('coupon.archive'),
  [`POST ${SHOP_INTEGRATION_ROUTES.shipxSetSender.path}`]: {
    direct: { capabilities: ['tenant:secret:write'], effect: 'saves the sender live and nothing else, with the grant of the ShipX configuration' },
    propose: {
      capabilities: [CHANGE_PROPOSAL_FAMILY_CAPABILITIES.integrations.submit, CHANGE_PROPOSAL_FAMILY_CAPABILITIES.integrations.read],
      effect: 'stores a shipx.set-sender proposal, which only an owner approval applies',
    },
  },
};

const keyModeRow = (
  subject: string,
  branches: Readonly<Record<ShopManagementKeyMode, { capabilities: readonly Capability[]; effect?: string } | KeyModeRouteRefusal>>,
  source: string,
): PermissionRow => {
  const modeRow = (mode: ShopManagementKeyMode): PermissionModeRow => {
    const branch = branches[mode];
    const principal = mode === 'direct' ? SHOP_MANAGEMENT_KEY_PRINCIPAL : SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL;
    if ('refusedByMode' in branch) {
      return {
        principal,
        capability: null,
        capabilities: [],
        before: [],
        after: [],
        evidence: `${source}, ${mode} mode: refused by mode; ${branch.refusedByMode}`,
        effect: branch.refusedByMode,
      };
    }
    const { capabilities, effect } = branch;
    const capability = capabilities[0];
    if (capability === undefined) throw new Error(`${subject} has no ${mode}-mode capability`);
    return {
      principal,
      capability,
      capabilities,
      before: capabilities.every((held) => shopManagementKeyHolds(held, mode)) ? [principal] : [],
      after: effectiveAfter([principal], capability),
      evidence: `${source}, ${mode} mode: ${capabilities.join(' + ')}${effect === undefined ? '' : `; ${effect}`}`,
      ...(effect === undefined ? {} : { effect }),
    };
  };
  const modes = { direct: modeRow('direct'), propose: modeRow('propose') };
  const listed = modes.direct.before.length > 0 ? modes.direct : modes.propose;
  return {
    subject,
    capability: listed.capability,
    before: listed.before,
    after: listed.after,
    derivable: true,
    evidence: listed.evidence,
    modes,
  };
};

const routeRows = (): PermissionRow[] =>
  collectRuntimeRoutes()
    .map((route): PermissionRow => {
      if (Object.values(PURCHASE_SMOKE_ROUTES).some((allowed) => allowed.method === route.method && allowed.path === route.path)) {
        return {
          subject: `${route.method} ${route.path}`, capability: 'purchase-smoke:run',
          before: purchaseSmokeKey, after: effectiveAfter(purchaseSmokeKey, 'purchase-smoke:run'), derivable: true,
          evidence: 'Exact registrar allow-list + purchase-smoke key principal + fixed test fixture + own-key checkout binding',
        };
      }
      const keyModes = KEY_MODE_ROUTES[`${route.method} ${route.path}`];
      if (keyModes !== undefined) {
        return keyModeRow(`${route.method} ${route.path}`, keyModes, 'Shop management key');
      }
      const before = beforeForRoute(route.method, route.path);
      if (Object.values(OAUTH2_ROUTES).some((entry) => entry.method === route.method && entry.path === route.path)) {
        const mechanism = selfAuthenticatingRouteManifestEntry(route)?.mechanism;
        return {
          subject: `${route.method} ${route.path}`, capability: 'auth:use', before,
          after: mechanism === undefined ? effectiveAfter(before, 'auth:use') : before, derivable: mechanism === undefined, evidence: mechanism ?? 'public route manifest',
        };
      }
      const capability = capabilityForRoute(route.method, route.path);
      const contactTimeline = route.path === '/api/marketing/contacts/:contactId/timeline';
      const reachable = contactTimeline ? staff.filter((actor) => effectiveAfter([actor], 'order:read').length > 0) : reachableForRoute(route.method, route.path);
      return {
        subject: `${route.method} ${route.path}`,
        capability,
        before,
        after: capability === null
          ? []
          : route.path === '/api/m2m/import/validate'
            ? before
            : effectiveAfter(reachable, capability),
        derivable: capability !== null && route.path !== '/api/m2m/import/validate',
        evidence: contactTimeline ? 'staff session + marketing:contact:read and order:read' : route.path === '/api/m2m/import/validate'
          ? 'Tenant API key + either import scope'
          : selfAuthenticatingRouteManifestEntry(route)?.mechanism
            ?? (publicRouteManifestEntry(route) !== undefined ? 'public route manifest' : 'identity middleware + use-case guard'),
      };
    });

export interface KeyModeCapabilities {
  direct: readonly Capability[];
  propose: readonly Capability[];
}

export interface CollectedUseCase {
  name: string;
  file: string;
  capability: Capability;
  organizationContext?: true;
  keyModes?: KeyModeCapabilities;
}

const AUTHORIZATION_UTILITIES = new Set([
  'community-access.ts#requireActor',
  'community-access.ts#requireMemberOrStaff',
  'community-access.ts#requireUnbannedMember',
  'community-access.ts#requireTenant',
]);

const authorizationCallNames = new Set([
  'authorize',
  'authorizeRequiredTenant',
  'authorizeTenant',
  'authorizeOrganization',
  'requireActor',
  'requireMember',
  'requireMemberOrStaff',
  'requireUnbannedMember',
  'requireStaff',
  'requireStaffTenant',
  'requireTenant',
  'staffTenantIdFrom',
  'tenantIdFrom',
]);

const capabilityArgumentIndex = (callName: string): number => callName === 'authorizeOrganization' ? 2 : 1;

const sameFileKeyModeGuards: Readonly<Record<string, KeyModeCapabilities>> = {
  stagingKey: { direct: ['product:write'], propose: ['proposal:asset:upload', 'proposal:submit:catalog'] },
};

const authorizationCapabilities = (node: ts.Node, subject: string): Capability[] => {
  const capabilities: Capability[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && authorizationCallNames.has(child.expression.text)) {
      const argument = child.arguments[capabilityArgumentIndex(child.expression.text)];
      if (argument !== undefined && ts.isStringLiteral(argument)) {
        const capability = CAPABILITIES.find((candidate) => candidate === argument.text);
        if (capability === undefined) {
          throw new Error(`${subject} declares unknown capability ${argument.text}`);
        }
        capabilities.push(capability);
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return capabilities;
};

const isKeyModeTest = (node: ts.Expression): boolean =>
  ts.isBinaryExpression(node)
  && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
  && ts.isPropertyAccessExpression(node.left)
  && node.left.name.text === 'mode'
  && ts.isStringLiteral(node.right)
  && node.right.text === 'direct';

const keyModeBranches = (body: ts.Node): ts.ConditionalExpression[] => {
  const found: ts.ConditionalExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isConditionalExpression(node) && isKeyModeTest(node.condition)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
};

const sameCapabilities = (left: readonly Capability[], right: readonly Capability[]): boolean => left.join(',') === right.join(',');

const keyModeGuardOf = (
  name: string,
  helpers: ReadonlyMap<string, ts.ConciseBody>,
  subject: string,
): KeyModeCapabilities => {
  const expected = sameFileKeyModeGuards[name];
  if (expected === undefined) throw new Error(`${subject} calls the unknown key mode guard ${name}`);
  const body = helpers.get(name);
  if (body === undefined) throw new Error(`${subject} calls ${name}, which its own file must declare`);
  const branches = keyModeBranches(body);
  const branch = branches[0];
  const found = branches.length === 1 && branch !== undefined
    ? { direct: authorizationCapabilities(branch.whenTrue, subject), propose: authorizationCapabilities(branch.whenFalse, subject) }
    : null;
  if (found === null || !sameCapabilities(found.direct, expected.direct) || !sameCapabilities(found.propose, expected.propose)) {
    throw new Error(
      `${subject}: ${name} must branch once on the key mode and authorize ${expected.direct.join(' + ')} for a direct-mode key `
      + `and ${expected.propose.join(' + ')} for a propose-mode key; found ${found === null ? 'no single key mode branch' : `${found.direct.join(' + ') || 'none'} and ${found.propose.join(' + ') || 'none'}`}`,
    );
  }
  return expected;
};

const PROPOSAL_FAMILY_GUARD = 'authorizeProposalFamily';

const callsFunction = (body: ts.Node, name: string): boolean => {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) found = true;
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
};

interface BodyAuthorization {
  capability: Capability;
  keyModes?: KeyModeCapabilities;
}

const capabilityFromBody = (
  body: ts.ConciseBody,
  subject: string,
  helpers: ReadonlyMap<string, ts.ConciseBody> = new Map(),
): BodyAuthorization => {
  const guards: KeyModeCapabilities[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text in sameFileKeyModeGuards)) {
      guards.push(keyModeGuardOf(node.expression.text, helpers, subject));
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  const capabilities = authorizationCapabilities(body, subject);
  const guard = guards[0];
  if (guard !== undefined) {
    const extra = subject === 'key-download-files.ts#copyKeyDownloadFile' && sameCapabilities(capabilities, ['product:read']) ? capabilities : [];
    if (guards.length !== 1 || capabilities.length !== extra.length) {
      throw new Error(`${subject} must authorize through exactly one key mode guard; found ${String(guards.length)} guards and ${capabilities.join(', ') || 'no other capability'}`);
    }
    const keyModes = { direct: [...guard.direct, ...extra], propose: [...guard.propose, ...extra] };
    const capability = keyModes.direct[0];
    if (capability === undefined) throw new Error(`${subject} has no authorization capability`);
    return { capability, keyModes };
  }
  if (subject === 'create-member.ts#createMember') {
    if (!sameCapabilities(capabilities, ['member:create', 'member:grant:write'])) {
      throw new Error(`${subject} must authorize member:create and conditionally require member:grant:write`);
    }
    return { capability: 'member:create' };
  }
  const inheritedEmailOrganizationUseCases = new Set([
    'marketing-management.ts#updateTenantSesMarketingSettings',
    'marketing-ses-onboarding.ts#startSesIdentityVerification',
    'marketing-ses-onboarding.ts#provisionSesInfrastructure',
    'marketing-ses-onboarding.ts#pollSesOnboarding',
    'marketing-ses-onboarding.ts#sendSesSimulatorTest',
  ]);
  if (inheritedEmailOrganizationUseCases.has(subject)) {
    if (!sameCapabilities(capabilities, ['marketing:ses:write', 'organization:config-source:write'])) {
      throw new Error(`${subject} must authorize marketing:ses:write and conditionally require organization:config-source:write`);
    }
    return { capability: 'marketing:ses:write' };
  }
  const buyerTimelineConjunction = subject === 'buyer-timeline.ts#getContactTimeline';
  if (buyerTimelineConjunction && !sameCapabilities(capabilities, ['marketing:contact:read', 'order:read'])) {
    throw new Error(`${subject} must authorize marketing:contact:read + order:read`);
  }
  const directoryConjunction = (subject === 'marketing-lists.ts#previewMarketingList' && capabilities.join(',') === 'marketing:list:read,marketing:contact:read') || (subject === 'marketing-contact-audience.ts#previewMarketingContactAudience' && capabilities.join(',') === 'marketing:campaign:read,marketing:contact:read');
  const proposalFamilyChoice = ['change-proposals.ts#submitChangeProposal', 'change-proposal-groups.ts#submitGroupedChangeProposal'].includes(subject)
    && capabilities.length === 0 && callsFunction(body, PROPOSAL_FAMILY_GUARD);
  if (proposalFamilyChoice) return { capability: CHANGE_PROPOSAL_FAMILY_CAPABILITIES.catalog.submit };
  const imageFamily = /^change-proposal-images\.ts#(?:begin|complete)Proposed(ProductCover|BrandingAsset)Upload$/u.exec(subject)?.[1];
  if (imageFamily !== undefined) {
    const pair = `proposal:asset:upload,${imageFamily === 'ProductCover' ? 'proposal:submit:catalog' : 'proposal:submit:settings'}`;
    if (capabilities.join(',') !== pair) {
      throw new Error(`${subject} must authorize ${pair.replace(',', ' + ')}; found ${capabilities.join(', ') || 'none'}`);
    }
    return { capability: 'proposal:asset:upload' };
  }
  if (capabilities.length !== 1 && !buyerTimelineConjunction && !directoryConjunction) {
    throw new Error(
      `${subject} must declare exactly one authorization capability; found ${capabilities.join(', ') || 'none'}`,
    );
  }
  const capability = capabilities[0];
  if (capability === undefined) throw new Error(`${subject} has no authorization capability`);
  return { capability };
};

const sameFileHelpers = (sourceFile: ts.SourceFile): Map<string, ts.ConciseBody> => {
  const helpers = new Map<string, ts.ConciseBody>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement) || hasExportModifier(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const initializer = declaration.initializer;
      if (ts.isIdentifier(declaration.name) && initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
        helpers.set(declaration.name.text, initializer.body);
      }
    }
  }
  return helpers;
};

const hasExportModifier = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node)
  && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;

const isCtxShapedParameter = (
  parameter: ts.ParameterDeclaration | undefined,
  sourceFile: ts.SourceFile,
): boolean =>
  parameter !== undefined
  && (
    (ts.isIdentifier(parameter.name) && parameter.name.text === 'ctx')
    || /\bidentity\s*[?:]/u.test(parameter.type?.getText(sourceFile) ?? '')
  );

const isBareCtxType = (
  parameter: ts.ParameterDeclaration | undefined,
): boolean =>
  parameter?.type !== undefined
  && ts.isTypeReferenceNode(parameter.type)
  && ts.isIdentifier(parameter.type.typeName)
  && parameter.type.typeName.text === 'Ctx'
  && parameter.type.typeArguments === undefined;

const isOrganizationCtxType = (
  parameter: ts.ParameterDeclaration | undefined,
): boolean =>
  parameter?.type !== undefined
  && ts.isTypeReferenceNode(parameter.type)
  && ts.isIdentifier(parameter.type.typeName)
  && parameter.type.typeName.text === 'OrganizationCtx';

const isCtxTypedParameter = (
  parameter: ts.ParameterDeclaration | undefined,
  sourceFile: ts.SourceFile,
): boolean =>
  isBareCtxType(parameter)
  || /\bCtx\b/u.test(parameter?.type?.getText(sourceFile) ?? '');

export const collectUseCasesInSource = (
  file: string,
  source: string,
): CollectedUseCase[] => {
  const found: CollectedUseCase[] = [];
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const helpers = sameFileHelpers(sourceFile);
  sourceFile.statements.forEach((statement) => {
    if (ts.isFunctionDeclaration(statement) && hasExportModifier(statement) && statement.name !== undefined) {
      const subject = `${file}#${statement.name.text}`;
      if (AUTHORIZATION_UTILITIES.has(subject)) return;
      if (
        isCtxShapedParameter(statement.parameters[0], sourceFile)
        || isCtxTypedParameter(statement.parameters[0], sourceFile)
      ) {
        throw new Error(
          `${subject} must be an exported const arrow function; function declarations are not classified`,
        );
      }
      return;
    }
    if (!ts.isVariableStatement(statement) || !hasExportModifier(statement)) return;
    statement.declarationList.declarations.forEach((declaration) => {
      if (!ts.isIdentifier(declaration.name)) return;
      const initializer = declaration.initializer;
      if (initializer === undefined || (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer))) return;
      const subject = `${file}#${declaration.name.text}`;
      if (AUTHORIZATION_UTILITIES.has(subject)) return;
      const firstParameter = initializer.parameters[0];
      if (isOrganizationCtxType(firstParameter)) {
        found.push({
          name: declaration.name.text,
          file,
          capability: capabilityFromBody(initializer.body, subject).capability,
          organizationContext: true,
        });
        return;
      }
      if (!isBareCtxType(firstParameter)) {
        if (
          isCtxShapedParameter(firstParameter, sourceFile)
          || isCtxTypedParameter(firstParameter, sourceFile)
        ) {
          throw new Error(
            `${subject} must type its first parameter as Ctx; inline ctx types are not classified`,
          );
        }
        return;
      }
      const authorization = capabilityFromBody(initializer.body, subject, helpers);
      found.push({
        name: declaration.name.text,
        file,
        capability: authorization.capability,
        ...(authorization.keyModes === undefined ? {} : { keyModes: authorization.keyModes }),
      });
    });
  });
  return found;
};

const collectCtxUseCases = (): CollectedUseCase[] =>
  readdirSync(useCasesRoot)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort()
    .flatMap((file) =>
      collectUseCasesInSource(file, readFileSync(join(useCasesRoot, file), 'utf8')));

const marketingTenantContextUseCases = new Set([
  'claimIdempotencyKey',
  'completeIdempotentRequest',
  'confirmMarketingConsent',
  'getMarketingEligibility',
  'getUnsubscribePreferences',
  'recordCheckoutMarketingConsents',
  'recordMarketingConsent',
  'saveMarketingConsentPreferences',
  'unsubscribeAllMarketing',
  'unsubscribeOneClick',
  'withdrawMarketingConsent',
]);

const ownerSideChangeProposalUseCases = new Set(['approveChangeProposal', 'getChangeProposal', 'getChangeProposalSummary', 'listChangeProposals', 'rejectChangeProposal']);

const ownerSideChangeProposalGroupUseCases = new Set(['approveChangeProposalGroup', 'getChangeProposalGroup', 'rejectChangeProposalGroup']);

const beforeForUseCase = (
  file: string,
  name: string,
  capability: Capability,
): readonly InventoryPrincipal[] => {
  if (file === 'change-proposals.ts') return ownerSideChangeProposalUseCases.has(name) ? owner : proposeShopManagementKey;
  if (file === 'change-proposal-groups.ts') return ownerSideChangeProposalGroupUseCases.has(name) ? owner : proposeShopManagementKey;
  if (file === 'change-proposal-images.ts') return name === 'getChangeProposalImage' ? owner : proposeShopManagementKey;
  if (file === 'change-proposal-files.ts') return owner;
  if (file === 'product-download-files.ts') return directShopManagementKey;
  if (file === 'shop-course-reads.ts' || file === 'shop-coupon-reads.ts') return shopManagementKey;
  if (['marketing-contact-audience.ts', 'marketing-contact-campaigns.ts', 'marketing-outbox.ts', 'marketing-dispatch.ts', 'marketing-sns-inbox.ts', 'marketing-contacts.ts', 'marketing-lists.ts', 'marketing-contact-imports.ts', 'marketing-member-contacts.ts'].includes(file)) return principalsForCapability(capability);
  if (file === 'activity-reports.ts') return reportApiKey;
  if (file === 'purchase-smoke.ts') return purchaseSmokeKey;
  if (file === 'marketing-email.ts') {
    return marketingTenantContextUseCases.has(name) ? allHumans : staff;
  }
  if (file === 'm2m-transactional-email.ts') return transactionalApiKey;
  if (file === 'm2m-import.ts' || file === 'm2m-import-users.ts' || file === 'm2m-import-redirects.ts') {
    return capability === 'import:users-write' ? importUsersApiKey : importContentApiKey;
  }
  if (file === 'provision-tenant.ts' || file === 'operator-tenant-readiness.ts' || file === 'operator-organizations.ts' || file === 'erasure-backfill.ts') return operatorSecret;
  if (file === 'create-tenant.ts') return allHumans;
  if (file === 'account-sessions.ts' || file === 'sign-in-mail-evidence.ts' || file === 'account-email-change.ts') return tenantActors;
  if (file === 'member-billing-orders.ts' || file === 'member-data-export.ts' || file === 'member-erasure-requests.ts' || file === 'member-profile.ts' || file === 'my-products.ts' || capability === 'invoice:member-read') return tenantActors;
  if (file === 'entitlements.ts') {
    return tenantActors;
  }
  if (file === 'lesson-media.ts') return tenantActors;
  if (file === 'lesson-editions.ts') return capability === 'lesson:play' ? tenantActors : staff;
  if (file === 'lesson-attachments.ts') return capability === 'lesson:play' ? tenantActors : staff;
  if (file === 'image-assets.ts') {
    if (capability === 'member:profile:self-write') return tenantActors;
    return capability === 'tenant:settings:write' ? owner : staff;
  }
  if (file === 'product-downloads.ts') return capability === 'member:product:read' ? tenantActors : staff;
  if (file === 'progress.ts') return name === 'resetMemberCourseProgress' ? staff : tenantActors;
  if (file === 'lesson-playback.ts') return tenantActors;
  if (file === 'tenant-domains.ts' || file === 'tenant-redirects.ts' || file === 'surface-assignments.ts') {
    return capability === 'tenant:domain:read' ? staff : owner;
  }
  if (file === 'telemetry-store.ts') return name.endsWith('Hidden') || name === 'getTelemetryStore' ? staff : owner;
  if (file === 'meta-capi.ts') return name === 'listMetaCapiEvents' ? owner : tenantActors;
  if (file === 'tenant-team.ts') return owner;
  if (file === 'organization-workspaces.ts' && name === 'unlinkWorkspaceFromOrganization') return owner;
  if (file === 'workspace-payment-source.ts') return name === 'getWorkspacePaymentSources' ? staff : owner;
  if (file === 'workspace-email-source.ts') return name === 'getWorkspaceEmailSource' ? staff : owner;
  if (file === 'workspace-invoicing-source.ts') return name === 'getWorkspaceInvoicingSource' ? staff : owner;
  if (file === 'workspace-shipping-source.ts') return owner;
  if (file === 'workspace-storage-source.ts') return name === 'getWorkspaceStorageSource' ? staff : owner;
  if (file === 'workspace-furgonetka-source.ts') return owner;
  if (file === 'tenant-settings.ts' && name === 'getMemberSettings') return tenantActors;
  if (file === 'tenant-settings.ts') return name === 'getTenantSettings' ? staff : owner;
  if (file === 'shop-settings.ts') return name === 'getShopSettings' ? staff : owner;
  if (file === 'shop-integrations.ts') return name === 'getShopIntegrationSecrets' ? staff : owner;
  if (file === 'api-keys.ts') return name === 'listTenantApiKeys' ? staff : owner;
  if (file === 'shop-management-keys.ts' || file === 'sign-in-clients.ts') return owner;
  if (file === 'application-keys.ts') return owner;
  if (file === 'entitlement-check.ts') return applicationKey;
  if (file === 'tenant-secrets.ts') return name === 'getTenantSecretsMasked' ? staff : owner;
  if (file === 'storage-configuration.ts') return owner;
  if (file === 'configure-stripe.ts' || file === 'probe-stripe-permissions.ts') return owner;
  if (file === 'shipx.ts' && (name === 'configureShipx' || name === 'readShipxWebhook' || name === 'rotateShipxWebhook')) return owner;
  if (file === 'furgonetka-purchase.ts' && name === 'acceptFurgonetkaRegulations') return owner;
  if (file === 'furgonetka-webhook.ts') return owner;
  if (file === 'furgonetka-settings.ts') return capability === 'tenant:secret:write' ? owner : staff;

  if (file === 'shipx-sender.ts') {
    if (name === 'getShipxSenderSettings') return proposeShopManagementKey;
    return name === 'saveShipxSender' ? directShopManagementKey : owner;
  }
  if (file === 'stripe-test-session.ts') return staff;
  if (file === 'checkout-test-purchase.ts') return staff;
  if (capability === 'integration:test') return owner;
  if (file === 'community.ts' && name === 'purgePost') return staff;
  if (
    file === 'community-access.ts'
    || file === 'community.ts'
    || file === 'direct-messages.ts'
    || file === 'member-home-feed.ts'
    || file === 'member-navigation.ts'
  ) return tenantActors;
  if (file === 'events.ts') return capability === 'event:write' ? staff : tenantActors;
  if (file === 'moderation.ts') return capability === 'community:report' ? tenantActors : staff;
  if (file === 'support.ts') return tenantActors;
  if (file === 'platform-data-reset.ts' || file === 'platform-sign-in-clients.ts') return platformOwner;
  if (file === 'spaces.ts') {
    return name === 'listSpacesForStaff' || capability === 'space:write' || capability === 'community:pin'
      ? staff
      : tenantActors;
  }
  if (capability === 'tenant:list-own') return allHumans;
  return staff;
};

const useCaseRows = (): PermissionRow[] =>
  collectCtxUseCases().map(({ file, name, capability, organizationContext, keyModes }): PermissionRow => {
    if (keyModes !== undefined) {
      const guarded = { direct: { capabilities: keyModes.direct }, propose: { capabilities: keyModes.propose } };
      return keyModeRow(`${file}#${name}`, guarded, `${relative(appRoot, join(useCasesRoot, file))} key mode guard`);
    }
    if (organizationContext === true) {
      const before = principalsForCapability(capability);
      return {
        subject: `${file}#${name}`,
        capability,
        before,
        after: effectiveAfter(ORGANIZATION_PRINCIPALS, capability),
        derivable: true,
        evidence: `${relative(appRoot, join(useCasesRoot, file))} organization authorization call`,
      };
    }
    const before = beforeForUseCase(file, name, capability);
    const directory = ['marketing-contact-audience.ts', 'marketing-contact-campaigns.ts', 'marketing-outbox.ts', 'marketing-dispatch.ts', 'marketing-sns-inbox.ts', 'marketing-contacts.ts', 'marketing-lists.ts', 'marketing-contact-imports.ts', 'marketing-member-contacts.ts'].includes(file);
    const reachable = directory || before === reportApiKey || before === purchaseSmokeKey || before === operatorSecret || before === proposeShopManagementKey || before === directShopManagementKey || before === shopManagementKey || before === applicationKey ? before : before === allHumans
      ? allHumans
      : before === platformOwner
        ? platformOwner
        : before === transactionalApiKey
          ? transactionalApiKey
          : before === importContentApiKey
            ? importContentApiKey
            : before === importUsersApiKey
              ? importUsersApiKey
              : tenantActors;
    const contactTimeline = file === 'buyer-timeline.ts' && name === 'getContactTimeline';
    const actors = contactTimeline ? effectiveAfter(staff, 'order:read') : file === 'buyer-timeline.ts' ? staff : reachable;
    return {
      subject: `${file}#${name}`,
      capability,
      before,
      after: effectiveAfter(actors, capability),
      derivable: true,
      evidence: contactTimeline ? 'staff session + marketing:contact:read and order:read' : `${relative(appRoot, join(useCasesRoot, file))} authorization call`,
    };
  });

const collectSourceEvidence = (): AuthorizationEvidence[] => {
  const roots = [
    ...readdirSync(useCasesRoot)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => join(useCasesRoot, name)),
    ...readdirSync(join(appRoot, 'apps', 'server', 'src'))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => join(appRoot, 'apps', 'server', 'src', name)),
  ];
  const found: AuthorizationEvidence[] = [];
  for (const file of roots.sort()) {
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      const expression = line.trim();
      const location = `${relative(appRoot, file)}:${String(index + 1)}`;
      if (expression.includes('staffRole') && /if\s*\(|\?|&&|\|\||includes\(/.test(expression)) {
        found.push({ kind: 'staff-role', location, expression });
      }
      if (/API_KEY_HEADER|authenticateApiKey|apiIdentity/.test(expression)) {
        found.push({ kind: 'api-key', location, expression });
      }
      if (
        /identity\.memberId|memberScope\(ctx\)/.test(expression)
        && /if\s*\(|\?|&&|\|\||return/.test(expression)
      ) {
        found.push({ kind: 'member-scope', location, expression });
      }
    });
  }
  return found;
};

const suspicious: SuspiciousPermission[] = [
  {
    subject: 'development-only routes',
    behavior: 'When the composition flag is enabled, these routes have no session or secret check; the flag alone is the current control (`apps/server/src/internal-app.ts`).',
  },
  {
    subject: 'marketing synthetic identities',
    behavior: 'API-key, worker, checkout, unsubscribe, and webhook handlers synthesize Identity values; several marketing use-cases check only tenant context rather than the originating credential type (`apps/server/src/marketing-routes.ts`, `apps/server/src/internal-app.ts`, `core/server/usecases/marketing-email.ts`).',
  },
  {
    subject: 'tenant creation mode',
    behavior: 'The route supplies a tenantless authenticated identity, while direct use-case callers may also carry a staff or member grant; the deployment mode separately denies all creation when closed (`apps/server/src/internal-app.ts`, `core/server/usecases/create-tenant.ts`).',
  },
  {
    subject: 'staff with simultaneous membership',
    behavior: 'Identity resolution can carry both staffRole and memberId; staff checks take precedence in some use-cases while member-scoped use-cases accept the same identity through memberId (`core/server/usecases/resolve-identity.ts`, `core/server/authorize.ts`, `core/server/usecases/member-billing-orders.ts`).',
  },
  {
    subject: 'staff lesson access',
    behavior: 'Staff identities can use the student lesson, playback, and course-structure use-cases without a member row or product grant (`core/server/usecases/entitlements.ts`, `core/server/usecases/lesson-media.ts`, `core/server/usecases/lesson-playback.ts`).',
  },
];

export const collectPermissionInventory = (): PermissionInventory => ({
  routes: routeRows(),
  useCases: useCaseRows(),
  sourceEvidence: collectSourceEvidence(),
  suspicious,
});

const principals = (values: readonly InventoryPrincipal[]): string =>
  values.length === 0 ? 'none' : values.join(', ');

type PermissionLine = Omit<PermissionRow, 'modes'> & { refusedByMode?: true };

const tableModeOrder: readonly ShopManagementKeyMode[] = ['direct', 'propose'];

const modeLines = ({ subject, derivable, modes }: PermissionRow): PermissionLine[] =>
  modes === undefined
    ? []
    : tableModeOrder.map((mode) => ({
      subject: `${subject}${KEY_MODE_SUBJECT_SUFFIX[mode]}`,
      capability: modes[mode].capability,
      before: modes[mode].before,
      after: modes[mode].after,
      derivable,
      evidence: modes[mode].evidence,
      ...(modes[mode].capability === null ? { refusedByMode: true } : {}),
    }));

const tableLines = (rows: readonly PermissionRow[]): PermissionLine[] =>
  rows.flatMap((row) => row.modes === undefined ? [row] : modeLines(row));

const renderRows = (rows: readonly PermissionLine[]): string[] =>
  rows.map((row) =>
    `| \`${row.subject}\` | ${row.refusedByMode === true ? 'none (refused in this mode)' : row.capability ?? 'UNCLASSIFIED'} | ${principals(row.before)} | ${principals(row.after)} | ${row.derivable ? 'yes' : 'review'} | ${row.evidence} |`,
  );

export const renderPermissionTable = (inventory: PermissionInventory): string => {
  const routeLines = tableLines(inventory.routes);
  const useCaseLines = tableLines(inventory.useCases);
  const changes = [...inventory.routes, ...inventory.useCases]
    .flatMap((row): PermissionLine[] => [row, ...modeLines(row)])
    .filter((row) => row.derivable)
    .filter((row) => row.before.join(',') !== row.after.join(','));
  if (changes.length > 0) {
    throw new Error(`Permission changes detected: ${changes.map((row) => row.subject).join(', ')}`);
  }
  const unclassified = [...inventory.routes, ...inventory.useCases].filter((row) => row.capability === null);
  if (unclassified.length > 0) {
    throw new Error(`Unclassified authorization surfaces: ${unclassified.map((row) => row.subject).join(', ')}`);
  }
  return [
    '# Permission table',
    '',
    'Generated by `pnpm run permissions:generate`. Do not edit by hand.',
    '',
    'BEFORE records the current edge middleware, inline checks, same-file guard helpers, API-key checks, token checks, webhook verification, and public manifests. AFTER records the effective principal set after the capability is applied at the same edge. The generator fails when a derivable row differs.',
    '',
    'Equivalence here compares principal **sets**, not capability identity. A capability renamed consistently across `CAPABILITIES`, `ROLE_CAPABILITIES` and its call sites produces the same BEFORE and AFTER principal sets, so this table reports "no changes" for it. The table proves that no principal gained or lost access; it does not prove that the capability vocabulary is unchanged. Reviewing a rename requires reading the diff of `core/domain/authorization.ts`.',
    '',
    'The `operator-secret` principal requires both `marketing:campaign:dispatch` and `marketing:message:send`. `campaignTickExecution` calls `sendMarketingMessages`, whose independent authorization check requires `marketing:message:send`; the original capability audit table listed only the outer campaign-dispatch requirement. This additional nested requirement is necessary for the marketing worker and does not change any effective principal set in the rows below.',
    '',
    'The `member` and `authenticated` matrix rows carried historically derived edge capabilities (`scheduler:dispatch`, `webhook:process`, `marketing:campaign:dispatch`, and `marketing:message:send`) that were not reachable through any session route (verified 2026-07-29). Narrowed 2026-07-29, owner-approved O-08. `marketing:message:read` stays on both rows: `claimIdempotencyKey` and `completeIdempotentRequest` remain classified as session-reachable use-cases and still require it.',
    '',
    'Directory imports additionally require the relevant contact, list, consent or suppression writes; previews and row results require corresponding reads. List previews require both `marketing:list:read` and `marketing:contact:read`. The table lists the primary capability, while use-case guards enforce these conjunctions. Marketing API keys cannot invoke scheduler operations.',
    '',
    '`POST /api/members` requires `member:create` and additionally requires `member:grant:write` when the request includes one or more products.',
    '',
    'Staff acting on their own account share all member capabilities. Tenant identity resolution ensures their member row, while impersonation retains its separate read allowlist and mutation guard.',
    '',
    'SPEC D5 deliberately delegates report resolution to `community:moderate`; a future owner review may retain that binding or replace it with a report-specific capability.',
    '',
    '`member:timeline:read` is the union capability for the consolidated member timeline: order, grant, learning-progress, sign-in, and transactional or marketing delivery events. Any future role split must grant it only when that role may read every included slice.',
    '',
    '`member:commerce:read` is the union capability for the member commerce card: member profile, order, and subscription data. Any future role split must grant it only when that role may read every included slice.',
    '',
    'The `organization-owner` and `organization-admin` principals come from an organization membership read on each request, never from a workspace grant, and no workspace principal holds an `organization:*` capability. A non-member receives `not_found` for an organization ID. `GET /api/organizations` lists only the caller\'s own memberships and is classified under `tenant:list-own`; the operator organization routes are classified under `tenant:provision`, like operator workspace provisioning. `tenant:organization:unlink` is listed for `owner`, and the use-case and the repository additionally require that owner role to come from a direct workspace grant: an owner derived from the organization is refused. The same direct-grant requirement applies to `api-keys.ts#createTenantApiKey`, `tenant-team.ts#addTenantAdmin`, `tenant-team.ts#removeTenantAdmin`, `workspace-payment-source.ts#restoreWorkspacePaymentSource`, `workspace-shipping-source.ts#restoreWorkspaceShippingSource` (`POST /api/tenant/config-sources`), `workspace-furgonetka-source.ts#restoreWorkspaceFurgonetkaSource` (`POST /api/tenant/config-sources`), `workspace-storage-source.ts#restoreWorkspaceStorageSource` (`POST /api/tenant/config-sources`), `workspace-invoicing-source.ts#restoreWorkspaceInvoicingSource` (`POST /api/tenant/config-sources/invoicing`) and `workspace-email-source.ts#restoreWorkspaceEmailSource` (`POST /api/tenant/email-source`). Shop management keys stay open to a derived owner because the key issuer\'s grant is re-read on every request. When a workspace inherits `email_transport` from its organization, `marketing-management.ts#updateTenantSesMarketingSettings` (`POST /api/marketing/ses-settings`, on changes to `fromAddress`, `identity`, `configurationSet`, or `snsTopicArn`) and the AWS control-plane use-cases `marketing-ses-onboarding.ts#startSesIdentityVerification` (`POST /api/marketing/ses-onboarding/identity`), `marketing-ses-onboarding.ts#provisionSesInfrastructure` (`POST /api/marketing/ses-onboarding/infrastructure`), `marketing-ses-onboarding.ts#pollSesOnboarding` (`POST /api/marketing/ses-onboarding/poll`), and `marketing-ses-onboarding.ts#sendSesSimulatorTest` (`POST /api/marketing/ses-onboarding/simulator`) additionally require `organization:config-source:write` through `authorizeOrganization` (active organization, organization owner with a verified e-mail address, no impersonation, no machine key), with protected-field updates in `POST /api/marketing/ses-settings` also re-checking active organization status and organization ownership inside the CAS transaction. When a workspace inherits `shipping_furgonetka` from its organization, `furgonetka-settings.ts#createFurgonetkaMapClient` (`POST /api/integrations/furgonetka/map-client`) and `furgonetka-purchase.ts#acceptFurgonetkaRegulations` (`POST /api/orders/:orderId/furgonetka/regulations/accept`) additionally require `organization:config-source:write` through `authorizeOrganization` because both mutate the shared organization Furgonetka account.',
    '',
    'The workspace `owner` and `admin` principals in the rows below include organization-derived roles. In a workspace linked to an active organization, an organization `owner` holds the workspace `owner` principal and an organization `admin` the workspace `admin` principal; `findStaffGrant` returns the higher of the direct and the derived role with its source (`direct` or `organization`, a tie keeps `direct`), read on every request. A suspended organization derives no workspace role, and `authorizeOrganization` refuses every `organization:*` capability outside the read allow-list in `core/domain/authorization.ts` while the organization is suspended. Staff notification recipients and the team list\'s members come from direct grants only.',
    '',
    'OIDC exchanges and userinfo are limited to their protocol credentials, not Together roles. Consent requires a verified workspace participant in their own cookie session.',
    '',
    'The `/api/sign-in-clients` routes require a verified owner in their own session with a direct workspace grant. Organization-derived grants, machine keys and impersonated views do not qualify. The `/api/platform/sign-in-clients` routes require a verified platform owner in their own recently authenticated session. Approval also checks workspace membership and blocks self-approval unless the client has a configured waiver.',
    '',
    `\`${SHOP_MANAGEMENT_KEY_PRINCIPAL}\` is the principal of every \`/api/m2m/shop\` route except the two \`/api/m2m/shop/purchase-smoke\` routes. Owner sessions are refused there; the caller is a shop management key acting as the owner who issued it, with the capabilities of its scopes (\`core/domain/shop-management-key.ts\`) intersected with that owner's capabilities, re-read on every request.`,
    '',
    `\`${APPLICATION_KEY_PRINCIPAL}\` is the principal of \`POST /api/m2m/entitlements/check\`. It is a separate key kind (\`core/domain/application-key.ts\`, table \`application_keys\`) whose scopes grant only \`entitlement:check\` and \`entitlement:member:read\`, intersected with the issuing owner's capabilities and re-read on every request; the use-case also refuses any caller that is not an application key. Application keys are created, listed and revoked only by a verified owner in their own session with a direct workspace grant, and the issuer must still hold a direct owner grant when the key is used.`,
    '',
    '`purchase-smoke-key` is the only principal of the two `/api/m2m/shop/purchase-smoke` routes and of `purchase-smoke.ts#startPurchaseSmokeCheckout` and `purchase-smoke.ts#getPurchaseSmokeResult`. It is a shop management key created with the `purchase-smoke` purpose in the fixed test workspace, in direct mode and with no scopes; `shopManagementKeyCapabilities` gives such a key exactly the capabilities of this principal, `purchase-smoke:run`, without intersecting them with its issuing owner, and gives every other key, purpose or not, no capability that this principal holds. No role, session or other key principal lists `purchase-smoke:run`, so these rows are derived like the others: BEFORE is the principal, AFTER is the matrix holders of the capability, and the generator fails when they differ. The registrar refuses this key on every other route and refuses every other key on these two routes; both use-cases authorize `purchase-smoke:run` in the fixed test workspace, re-read the key under the fixture lock before a checkout starts, and read a result only for the key that started the checkout.',
    '',
    `\`${SHOP_MANAGEMENT_PROPOSE_KEY_PRINCIPAL}\` is a shop management key created in propose mode. Its read scopes grant the same read capabilities, so it is listed on the \`GET /api/m2m/shop\` routes; its \`shop:catalog:write\` and \`shop:settings:write\` scopes grant only \`proposal:submit:catalog\` and \`proposal:submit:settings\`, each with \`proposal:asset:upload\`, instead of the live write capabilities; its \`shop:integrations:write\` scope grants only \`proposal:submit:integrations\` and \`integration:settings:read\`, never \`tenant:secret:read\` or \`tenant:secret:write\`, and cannot be held together with \`shop:integrations:read\`; its \`shop:courses:write\` scope grants only \`proposal:submit:courses\` and needs \`shop:courses:read\`; its \`shop:coupons:write\` scope grants only \`proposal:submit:coupons\` and needs \`shop:coupons:read\` and \`shop:catalog:read\`; and \`shop:fulfilment:write\` cannot be granted to it. It is therefore never listed with a live write such as \`product:write\`, \`tenant:settings:write\` or \`tenant:secret:write\`. A propose-mode key that calls a catalogue, sales-link or settings write route reaches the route but never its live handler: the request becomes a stored change proposal (\`docs/change-proposals.md\`) that only the owner can approve, so these rows list only the direct-mode key, whose live handler runs. On the four \`/api/m2m/shop/image-assets\` routes and the five \`/api/m2m/shop/downloads\` routes it reaches the handler, and \`POST /api/m2m/shop/products/access\`, the three product file routes (\`POST /api/m2m/shop/products/downloads\` and its \`replace\` and \`remove\` routes), \`POST /api/m2m/shop/integrations/shipx/sender\` and the twelve course write routes \`POST /api/m2m/shop/courses\`, \`POST /api/m2m/shop/courses/:id\` and its \`update\`, \`archive\` and \`restore\` routes, \`POST /api/m2m/shop/lessons\`, \`POST /api/m2m/shop/modules\`, \`POST /api/m2m/shop/lessons/:id\`, \`POST /api/m2m/shop/lessons/:id/content\`, \`POST /api/m2m/shop/lessons/:id/duration\`, \`POST /api/m2m/shop/lessons/:id/preview\` and \`POST /api/m2m/shop/modules/:id\`, and \`POST /api/m2m/shop/coupons\` and \`POST /api/m2m/shop/coupons/:id/archive\` it reaches only as a proposal; each of these routes, and \`GET /api/m2m/shop/integrations/shipx/sender\`, has one row per key mode, its subject ending in \`(direct-mode key)\` or \`(propose-mode key)\`, whose evidence names every capability that mode needs and what the request does. Only a propose-mode key succeeds on the \`/api/m2m/shop/proposals\` routes, which refuse a direct-mode key, and on \`POST /api/m2m/shop/products/access\`, \`GET /api/m2m/shop/integrations/shipx/sender\`, the twelve course write routes and the two coupon write routes, whose direct-mode rows list no principal.`,
    '',
    '`change-proposals.ts#submitChangeProposal` and `change-proposal-groups.ts#submitGroupedChangeProposal` authorize through one function, `authorizeProposalFamily` in `core/server/change-proposal-access.ts`, which takes `proposal:submit:catalog` with `product:read`, `proposal:submit:settings` with `tenant:settings:read`, `proposal:submit:integrations` with `integration:settings:read`, `proposal:submit:courses` with `course:catalog:read`, or `proposal:submit:coupons` with `coupon:catalog:read`, by the family of the proposed operation; the table lists the first. A propose-mode key\'s catalogue, settings, course and coupon write scopes therefore need their read scope, which the key creation schema and a database check also enforce, and its integrations write scope carries its own narrow read. A submission outcome can still let a course-scoped key infer three facts it cannot read, and returns none of the values: the refusal of a change of nothing tells whether a proposed sales address equals the stored one or whether one is stored, the refusal of an archive tells that at least one product names the course, and the refusal of an opening tells that the stored sales address fails the rule for a proposed one; none returns the address, a product id, title or count. The refusals that `lesson.create` and `module.create` bring (the input of such a proposal, a module outside a group, the references of a module to earlier items of its own group, the order of a group\'s items around a module, and the number of modules and lesson placements of the course that group creates) depend only on what the key submitted and let it infer nothing about data it did not submit. A receipt of a `lesson.update` or `module.update` proposal carries the key\'s own input, the status, a generic failure code and the note the owner writes when rejecting it. The outcomes of such a proposal return no stored value and let the key learn that a lesson or module id exists in its workspace (a missing one is refused as not found), that a proposed name, title or prefix equals the stored one (a change of nothing is refused), and, through the `effect_size` refusal, that the stored effect of the rename is over the size cap; that effect records the earlier and the new values and, for a module, also the title or prefix the rename keeps. A key that also holds `shop:catalog:write` can learn from the refusal of a group that a product access list names the lesson or module. When a rename follows a product item, that list is the one recorded in the earlier item, the list it proposes or the one it replaces or deletes, and can differ from the product\'s current list when staff changed it since. When a product item follows a rename, that list is the one the item would set, or the one it would replace or delete as read when it is submitted, and nothing of the refused item is stored. The key\'s `shop:catalog:read` scope returns the current list on `GET /api/m2m/shop/products`. The key\'s read, append and withdrawal of a group answer a group that holds an item another key proposed as a group that does not exist; the key\'s list of its own proposals and the read of its own single item still return its own items with their group id. As for every proposal, a submission can also be refused by the count limits, the pending proposals of the whole workspace included, a coupon one also once its key holds 50 pending coupon proposals, and a grouped one when an earlier item of its group no longer applies in the replay. Every propose-mode key also holds `proposal:own:manage`, which reaches only the proposals that key made. The `/api/change-proposals` session routes need `proposal:read` or `proposal:decide`, held only by the owner, and their use-cases apply the owner-session guard of shop management key creation: they refuse an impersonating owner, a key and an unverified e-mail, and, like key creation, accept an owner derived from the organization. Approval runs the stored command with the session of the approving owner, never with the scopes of the proposing key. The four upload use-cases of `change-proposal-images.ts` authorize `proposal:asset:upload` with the submission capability of their family, `proposal:submit:catalog` for a product cover and `proposal:submit:settings` for a branding image; the table lists the first. They write only a private quarantined copy, which an owner approval publishes. `change-proposal-images.ts#getChangeProposalImage` needs `proposal:read` and applies the same owner-session guard, and so does `change-proposal-files.ts#getChangeProposalFileLink`, which answers a short-lived signed download of a file a pending proposal attaches.',
    '',
    'The staging use-cases of `key-download-files.ts` authorize through the same-file guard `stagingKey`, which accepts only a shop management key and refuses a session and an impersonation: a direct-mode key needs `product:write`, and a propose-mode key needs `proposal:asset:upload` with `proposal:submit:catalog`. The table lists each mode in its own row. `key-download-files.ts#copyKeyDownloadFile` also needs `product:read` in both modes. The attach and removal use-cases of `product-download-files.ts` need `product:write`; they are reached through the direct-mode shop routes and through a `download.add`, `download.replace` or `download.remove` proposal, which runs them in the rolled-back dry run of its submission with the identity of the owner who issued the proposing key, and at its approval with the session of the approving owner. Their rows list the shop management key, the only caller that reaches them from a route; the owner session of an approval passes the same `product:write` guard. The attach refuses a caller that is not a shop management key unless the calling code names the key that staged the file, which only those two runs of a proposal do, naming the key that made it; a removal of a proposal removes only a ready file.',
    '',
    'The direct-mode row of `GET /api/m2m/shop/integrations/shipx/sender` lists no principal. Its handler runs `shipx-sender.ts#getShipxSenderSettings`, which needs `integration:settings:read`. Among shop management key scopes only the `shop:integrations:write` scope of a propose-mode key puts that capability on a key; the owner role lists it so that the key\'s intersection with its issuing owner keeps it, and no owner-session route uses the narrow read. A direct-mode key is therefore refused with `403`; it reads the sender on `GET /api/m2m/shop/integrations/shipx` with `shop:integrations:read`. On `POST /api/m2m/shop/integrations/shipx/sender` a direct-mode key runs `shipx-sender.ts#saveShipxSender`, which needs `tenant:secret:write` with the grant of the ShipX configuration and saves the sender alone; a propose-mode key reaches it only as a `shipx.set-sender` proposal, which runs `shipx-sender.ts#applyShipxSender` in the rolled-back dry run of its submission with the identity of the owner who issued the proposing key, and at its approval with the session of the approving owner. That use-case reaches only the sender column of the workspace row.',
    '',
    'The direct-mode row of `POST /api/m2m/shop/products/access` lists no principal. Its live handler runs `course-management.ts#updateProductAccessItems`, which needs `product:access:write`, and no scope of a shop management key grants that capability, so a direct-mode key reaches the handler and is refused with `403`. A propose-mode key reaches the route only as a `product.set-access` proposal, which runs the same use-case in the rolled-back dry run of its submission with the identity of the owner who issued the proposing key but without the course, module and lesson checks of the list, and at its approval, checks included, with the session of the approving owner.',
    '',
    '`course:catalog:read` is listed for `owner` only so that the intersection of a shop management key with its issuing owner keeps it. The five use-cases of `shop-course-reads.ts` refuse every caller that is not a shop management key, an owner session included, so their rows and the five `/api/m2m/shop/courses`, `/api/m2m/shop/modules` and `/api/m2m/shop/lessons` routes list only the key, in either mode. `course:read`, which the staff course routes need, is never granted to a key.',
    '',
    '`proposal:submit:courses` is listed for `owner` only so that the intersection of a propose-mode shop management key with its issuing owner keeps it; no owner-session route uses it. The direct-mode rows of `POST /api/m2m/shop/courses`, `POST /api/m2m/shop/courses/:id` and its `update`, `archive` and `restore` routes, `POST /api/m2m/shop/lessons`, `POST /api/m2m/shop/modules`, `POST /api/m2m/shop/lessons/:id` and its `content`, `duration` and `preview` routes, and `POST /api/m2m/shop/modules/:id` list no capability, their capability cell reading `none (refused in this mode)`, and no principal: `shop:courses:write` cannot be granted to a direct-mode key, which key creation and a database check refuse, and each of these routes refuses a direct-mode key before any handler runs. A propose-mode key reaches them only as a `course.create`, `course.update`, `course.archive`, `course.restore`, `lesson.create`, `module.create`, `lesson.update`, `lesson.update-content`, `lesson.set-duration`, `lesson.set-preview` or `module.update` proposal, which runs `course-management.ts#createCourse`, `course-management.ts#renameCourse` (a name alone), `course-management.ts#updateCourseReach` (a visibility or sales address, with or without a name), `course-management.ts#changeCourseArchiveInScope`, `course-management.ts#createLessonShell`, `course-management.ts#createModuleInCourse`, `course-management.ts#renameLessonInScope` (a lesson name), `course-management.ts#replaceLessonContentsInScope` (a lesson\'s whole content), `course-management.ts#setLessonDurationInScope` (a lesson duration), `course-management.ts#setLessonPreviewInScope` (a lesson preview flag) or `course-management.ts#renameModuleInScope` (a module title, prefix or both) in the rolled-back dry run of its submission with the identity of the owner who issued the proposing key, and at its approval with the session of the approving owner; those use-cases need `course:write`, which the owner holds.',
    '',
    '`coupon:catalog:read` is listed for `owner` only so that the intersection of a shop management key with its issuing owner keeps it. The two use-cases of `shop-coupon-reads.ts` refuse every caller that is not a shop management key, an owner session included, so their rows and the two `GET /api/m2m/shop/coupons` routes list only the key, in either mode. Their answer carries the id, code, discount, products, subscription rule, validity window, limits, status and creation time of a coupon, never its partner label, payment-provider identifiers or redemptions. `coupon:read`, `coupon:report` and `coupon:write`, which the staff coupon routes need, are never granted to a key.',
    '',
    '`proposal:submit:coupons` is listed for `owner` only so that the intersection of a propose-mode shop management key with its issuing owner keeps it; no owner-session route uses it. The direct-mode rows of `POST /api/m2m/shop/coupons` and `POST /api/m2m/shop/coupons/:id/archive` list no capability, their capability cell reading `none (refused in this mode)`, and no principal: `shop:coupons:write` cannot be granted to a direct-mode key, which key creation and a database check refuse, and both routes refuse a direct-mode key before any handler runs. A propose-mode key reaches them only as a `coupon.create` or `coupon.archive` proposal, neither of which can be part of a group. Each operation runs in the rolled-back dry run of its submission with the identity of the owner who issued the proposing key, and at its approval with the session of the approving owner, and needs `coupon:write`, which the owner holds: `coupon.create` inserts the coupon and `coupon.archive` changes only the status of an active coupon to archived.',
    '',
    `Closed capability count: ${CAPABILITIES.length}. Route rows: ${routeLines.length}. Exported \`Ctx\` use-case rows: ${useCaseLines.length}.`,
    '',
    '## Human-readable diff',
    '',
    'no changes',
    '',
    '## Routes',
    '',
    '| Route | Required capability | BEFORE | AFTER | Machine-equivalent | Evidence |',
    '|---|---|---|---|---|---|',
    ...renderRows(routeLines),
    '',
    '## Use-cases',
    '',
    '| Use-case | Required capability | BEFORE | AFTER | Machine-equivalent | Evidence |',
    '|---|---|---|---|---|---|',
    ...renderRows(useCaseLines),
    '',
    '## Authorization source evidence',
    '',
    'This mechanical scan keeps every current staff-role predicate, API-key path, and member-scope predicate visible beside the route and use-case classification above.',
    '',
    '| Kind | Location | Expression |',
    '|---|---|---|',
    ...inventory.sourceEvidence.map((row) =>
      `| ${row.kind} | \`${row.location}\` | \`${row.expression.replaceAll('|', '\\|').replaceAll('`', '\\`')}\` |`,
    ),
    '',
    '## Suspicious but preserved',
    '',
    ...inventory.suspicious.flatMap((item) => [
      `### ${item.subject}`,
      '',
      item.behavior,
      '',
    ]),
  ].join('\n');
};

const output = join(appRoot, 'docs', 'permission-table.md');

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const document = renderPermissionTable(collectPermissionInventory());
  if (process.argv.includes('--check')) {
    if (readFileSync(output, 'utf8') !== document) {
      throw new Error('docs/permission-table.md is stale; run pnpm run permissions:generate');
    }
  } else {
    writeFileSync(output, document);
  }
}
