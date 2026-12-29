import { describe, expect, it } from 'vitest';

import {
  CONFIG_GROUP_POLICY,
  CONFIG_GROUPS,
  configGroupSchema,
  NEVER_INHERIT_SECRET_KEYS,
  ORGANIZATION_SECRET_GROUP,
  organizationAuditEventSchema,
  organizationMemberSchema,
  organizationSchema,
  organizationSecretKeySchema,
  setOrganizationSecretInputSchema,
  updateOrganizationInputSchema,
  workspaceConfigSourcesOf,
} from './organization.js';
import { tenantSecretKeySchema } from './tenant-secret.js';

const organization = {
  id: 'org-1', slug: 'holding', name: 'Holding', status: 'active', maxWorkspaces: 2,
  createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:00.000Z',
};

describe('organization schemas', () => {
  it('applies the tenant slug rules to organization slugs', () => {
    expect(organizationSchema.parse({ ...organization, slug: ' Holding-Group ' }).slug).toBe('holding-group');
    expect(organizationSchema.safeParse({ ...organization, slug: 'www' }).success).toBe(false);
    expect(organizationSchema.safeParse({ ...organization, slug: '-holding' }).success).toBe(false);
    expect(organizationSchema.safeParse({ ...organization, slug: 'ab' }).success).toBe(false);
  });

  it('refuses a negative workspace limit and an unknown member role', () => {
    expect(organizationSchema.safeParse({ ...organization, maxWorkspaces: -1 }).success).toBe(false);
    expect(organizationMemberSchema.safeParse({
      id: 'member-1', organizationId: 'org-1', userId: 'user-1', role: 'member',
      createdAt: '2026-11-15T10:00:00.000Z', createdByUserId: 'operator',
    }).success).toBe(false);
  });

  it('refuses an audit kind outside the organization audit vocabulary', () => {
    const event = {
      id: 'audit-1', organizationId: 'org-1', kind: 'workspace.linked', actorUserId: 'user-1',
      actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: 'acme', subjectUserId: null,
      data: {}, at: '2026-11-15T10:00:00.000Z',
    };
    expect(organizationAuditEventSchema.safeParse(event).success).toBe(true);
    expect(organizationAuditEventSchema.safeParse({ ...event, kind: 'tenant_provisioned' }).success).toBe(false);
  });
});

describe('organization secret allow-list', () => {
  it('rejects per-workspace callback identities, storage, video and analytics keys', () => {
    const refused = tenantSecretKeySchema.options.filter((key) => !organizationSecretKeySchema.safeParse(key).success);
    expect(refused.toSorted()).toEqual([
      'analyticsMetaCapiAccessToken',
      'bunny.apiKey',
      'bunny.securityKey',
      's3.accessKeyId',
      's3.secretAccessKey',
      'stripe.publishableKey',
      'stripe.testLastEventAt',
      'stripe.testPublishableKey',
      'stripe.testWebhookEndpointId',
      'stripe.testWebhookSecret',
      'stripe.webhookEndpointId',
      'stripe.webhookSecret',
    ]);
  });

  it('maps every allowed key to the configuration group it feeds', () => {
    expect(Object.keys(ORGANIZATION_SECRET_GROUP).toSorted()).toEqual([...organizationSecretKeySchema.options].toSorted());
    expect(new Set(Object.values(ORGANIZATION_SECRET_GROUP))).toEqual(new Set(CONFIG_GROUPS));
    expect(ORGANIZATION_SECRET_GROUP['ksef.test.token']).toBe('invoicing');
    expect(ORGANIZATION_SECRET_GROUP['resend.apiKey']).toBe('email_transport');
  });

  it('keeps the dedicated-flow keys out of the generic setter', () => {
    for (const key of [
      'stripe.restrictedKey',
      'stripe.testRestrictedKey',
      'telemetry.mongodb',
      'shipx.organizationId',
      'shipx.token',
      'shipx.webhookSecret',
      'furgonetka.sandbox.clientId',
      'furgonetka.sandbox.clientSecret',
      'furgonetka.production.clientId',
      'furgonetka.production.clientSecret',
      'stripe.webhookSecret',
      's3.accessKeyId',
    ]) {
      expect(setOrganizationSecretInputSchema.safeParse({ key, value: 'value-1234' }).success, key).toBe(false);
    }
    expect(setOrganizationSecretInputSchema.parse({ key: 'smtp.password', value: ' value-1234 ' })).toEqual({ key: 'smtp.password', value: 'value-1234' });
    expect(setOrganizationSecretInputSchema.parse({ key: 'shipx.production.token', value: ' token-1234 ' })).toEqual({ key: 'shipx.production.token', value: 'token-1234' });
  });

  it('validates organization ShipX organization ids as digits and ShipX tokens up to 4000 characters', () => {
    for (const key of ['shipx.sandbox.organizationId', 'shipx.production.organizationId'] as const) {
      expect(setOrganizationSecretInputSchema.parse({ key, value: ' 12345 ' })).toEqual({ key, value: '12345' });
      expect(setOrganizationSecretInputSchema.safeParse({ key, value: '1'.repeat(20) }).success, key).toBe(true);
      for (const bad of ['abc', '123abc', '12 34', '1'.repeat(21)]) {
        expect(setOrganizationSecretInputSchema.safeParse({ key, value: bad }).success, `${key}:${bad}`).toBe(false);
      }
    }
    for (const key of ['shipx.sandbox.token', 'shipx.production.token', 'shipx.sandbox.webhookSecret', 'shipx.production.webhookSecret'] as const) {
      expect(setOrganizationSecretInputSchema.safeParse({ key, value: 't'.repeat(4000) }).success, key).toBe(true);
      expect(setOrganizationSecretInputSchema.safeParse({ key, value: 't'.repeat(4001) }).success, key).toBe(false);
    }
  });
});

describe('organization settings input', () => {
  it('needs at least one known field and validates enumerations', () => {
    expect(updateOrganizationInputSchema.safeParse({}).success).toBe(false);
    expect(updateOrganizationInputSchema.safeParse({ slug: 'renamed' }).success).toBe(false);
    expect(updateOrganizationInputSchema.safeParse({ invoicingProvider: 'other' }).success).toBe(false);
    expect(updateOrganizationInputSchema.safeParse({ legalName: '  ' }).success).toBe(false);
    expect(updateOrganizationInputSchema.parse({ invoicingProvider: null, shipxEnvironment: 'production' }))
      .toEqual({ invoicingProvider: null, shipxEnvironment: 'production' });
  });

  it('knows exactly the eight inheritable configuration groups', () => {
    expect(configGroupSchema.options).toEqual(['payments_live', 'payments_test', 'invoicing', 'email_transport', 'telemetry', 'shipping_carrier', 'shipping_furgonetka', 'storage']);
    for (const group of ['branding', 'vat', 'video', 'analytics']) expect(configGroupSchema.safeParse(group).success, group).toBe(false);
  });

  it('reports every group, defaulting to the workspace source', () => {
    expect(workspaceConfigSourcesOf([
      { tenantId: 'acme', group: 'invoicing', source: 'organization', subfolder: null, updatedAt: '2026-11-15T10:00:00.000Z', updatedByUserId: 'owner-1' },
    ])).toEqual(CONFIG_GROUPS.map((group) => group === 'invoicing'
      ? { group, source: 'organization', updatedAt: '2026-11-15T10:00:00.000Z', updatedByUserId: 'owner-1' }
      : { group, source: 'workspace', updatedAt: null, updatedByUserId: null }));
  });
});

describe('configuration group policy', () => {
  const expectedPolicy = {
    analyticsMetaCapiAccessToken: 'workspace',
    'stripe.publishableKey': 'workspace',
    'stripe.restrictedKey': 'payments_live',
    'stripe.webhookSecret': 'workspace',
    'stripe.webhookEndpointId': 'workspace',
    'stripe.testRestrictedKey': 'payments_test',
    'stripe.testPublishableKey': 'workspace',
    'stripe.testWebhookSecret': 'workspace',
    'stripe.testWebhookEndpointId': 'workspace',
    'stripe.testLastEventAt': 'workspace',
    'bunny.apiKey': 'workspace',
    'bunny.securityKey': 'workspace',
    's3.accessKeyId': 'workspace',
    's3.secretAccessKey': 'workspace',
    's3.configuration': 'storage',
    'shipx.sandbox.organizationId': 'shipping_carrier',
    'shipx.sandbox.token': 'shipping_carrier',
    'shipx.production.organizationId': 'shipping_carrier',
    'shipx.production.token': 'shipping_carrier',
    'shipx.sandbox.webhookSecret': 'shipping_carrier',
    'shipx.production.webhookSecret': 'shipping_carrier',
    'furgonetka.production.clientId': 'shipping_furgonetka',
    'furgonetka.production.clientSecret': 'shipping_furgonetka',
    'furgonetka.sandbox.clientId': 'shipping_furgonetka',
    'furgonetka.sandbox.clientSecret': 'shipping_furgonetka',

    'telemetry.mongodb': 'telemetry',
    'ses.accessKeyId': 'email_transport',
    'ses.secretAccessKey': 'email_transport',
    'ses.region': 'email_transport',
    'smtp.host': 'email_transport',
    'smtp.port': 'email_transport',
    'smtp.user': 'email_transport',
    'smtp.password': 'email_transport',
    'smtp.secure': 'email_transport',
    'resend.apiKey': 'email_transport',
    'ifirma.invoiceApiKey': 'invoicing',
    'ifirma.username': 'invoicing',
    'ksef.token': 'invoicing',
    'ksef.contextNip': 'invoicing',
    'ksef.test.token': 'invoicing',
    'ksef.test.contextNip': 'invoicing',
    'shipx.organizationId': 'shipping_carrier',
    'shipx.token': 'shipping_carrier',
  };

  it('classifies every workspace secret key, so a new key fails until it is classified', () => {
    expect(Object.keys(CONFIG_GROUP_POLICY).toSorted()).toEqual([...tenantSecretKeySchema.options].toSorted());
    expect(Object.keys(expectedPolicy).toSorted()).toEqual([...tenantSecretKeySchema.options].toSorted());
    expect(CONFIG_GROUP_POLICY).toEqual(expectedPolicy);
  });

  it('keeps payment webhook secrets, endpoint IDs and delivery evidence at the workspace', () => {
    expect(NEVER_INHERIT_SECRET_KEYS).toEqual(expect.arrayContaining([
      'stripe.webhookSecret',
      'stripe.webhookEndpointId',
      'stripe.testWebhookSecret',
      'stripe.testWebhookEndpointId',
      'stripe.testLastEventAt',
    ]));
    expect([...NEVER_INHERIT_SECRET_KEYS].toSorted()).toEqual(
      tenantSecretKeySchema.options.filter((key) => expectedPolicy[key] === 'workspace').toSorted(),
    );
  });

  it('inherits exactly the organization allow-list, each key through its group', () => {
    const inheritable = tenantSecretKeySchema.options.filter((key) => CONFIG_GROUP_POLICY[key] !== 'workspace');
    expect(inheritable.toSorted()).toEqual([...organizationSecretKeySchema.options].toSorted());
    for (const key of organizationSecretKeySchema.options) {
      expect(CONFIG_GROUP_POLICY[key]).toBe(ORGANIZATION_SECRET_GROUP[key]);
    }
    expect(NEVER_INHERIT_SECRET_KEYS.filter((key) => organizationSecretKeySchema.safeParse(key).success)).toEqual([]);
  });
});
