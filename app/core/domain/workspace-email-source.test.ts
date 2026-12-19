import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { appError, integrationUnavailable } from './errors.js';
import { tenantSesSettingsSchema } from './marketing-email.js';
import {
  EMAIL_TRANSPORT_KEYS,
  emailTransportSecret,
  emailTransportSesCredentials,
  emailTransportStatus,
  organizationEmailTransportUsable,
  sesIdentitiesOverlap,
  sesSenderCoveredByIdentity,
  sesTenantResourceName,
  sesTenantResourcesOwned,
  type EmailTransportBundle,
} from './workspace-email-source.js';

const bundle = (source: EmailTransportBundle['source']): EmailTransportBundle => ({
  source, settings: null, secrets: Object.fromEntries(EMAIL_TRANSPORT_KEYS.map((key) => [key, ok(key)])),
});

const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', webhookToken: 'example-webhook-token-123456', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });

describe('email transport bundle', () => {
  it.each(['workspace', 'organization'] as const)('reports only usable inherited keys while preserving %s presence flags', (source) => {
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    for (const invalid of [
      { 'smtp.password': err(integrationUnavailable('Unreadable')) },
      { 'smtp.port': err(integrationUnavailable('Unreadable')) },
      { 'smtp.secure': err(integrationUnavailable('Unreadable')) },
      ...['0', '65536', '1.5', 'invalid'].map((value) => ({ 'smtp.port': ok(value) })),
      { 'smtp.secure': ok('TRUE') }, { 'smtp.password': ok(' ') },
    ]) {
      expect(emailTransportStatus({ source, settings, secrets: { ...smtp, ...invalid } }))
        .toMatchObject({ smtpConfigured: source === 'workspace', emailSendingConfigured: source === 'workspace' });
    }
    expect(emailTransportStatus({ source, settings, secrets: smtp })).toMatchObject({ smtpConfigured: true, emailSendingConfigured: true });
    for (const value of ['0x1d1', '5e2']) {
      expect(emailTransportStatus({ source, settings, secrets: { ...smtp, 'smtp.port': ok(value) } }))
        .toMatchObject({ smtpConfigured: source === 'workspace', emailSendingConfigured: source === 'workspace' });
    }
    for (const value of [err(integrationUnavailable('Unreadable')), ok(' ')]) {
      expect(emailTransportStatus({ source, settings, secrets: { 'resend.apiKey': value } }))
        .toMatchObject({ resendConfigured: source === 'workspace', emailSendingConfigured: source === 'workspace' });
    }
    expect(emailTransportStatus({ source, settings, secrets: {} })).toMatchObject({ smtpConfigured: false, resendConfigured: false, emailSendingConfigured: false });
    expect(emailTransportStatus({ source, settings, secrets: { 'resend.apiKey': ok('example-key') } })).toMatchObject({ resendConfigured: true, emailSendingConfigured: true });
  });

  it('keeps every local credential result without normalizing values', () => {
    const local = bundle('workspace');
    for (const key of EMAIL_TRANSPORT_KEYS) expect(emailTransportSecret(local, key)).toEqual(ok(key));
    expect(emailTransportSecret({ ...local, secrets: { 'smtp.password': ok('  secret  ') } }, 'smtp.password')).toEqual(ok('  secret  '));
  });

  it('yields inherited SES keys from the organization snapshot', () => {
    const inherited = bundle('organization');
    for (const key of EMAIL_TRANSPORT_KEYS) expect(emailTransportSecret(inherited, key)).toEqual(ok(key));
    expect(emailTransportStatus(inherited)).toMatchObject({ source: 'organization', inheritedSesAvailable: true, credentialsConfigured: false, emailSendingConfigured: false });
  });

  it('lets inherited SES send only for a verified, covered and unclaimed workspace sender', () => {
    const ses = { 'ses.accessKeyId': ok('access'), 'ses.secretAccessKey': ok('secret'), 'ses.region': ok('eu-central-1') };
    const verified = { ...settings, identityVerifiedAt: '2026-12-01T10:00:00.000Z' };
    const inherited: EmailTransportBundle = { source: 'organization', settings: verified, secrets: ses, claimedSenderIdentities: [] };
    expect(emailTransportSesCredentials(inherited)).toEqual(ok({ accessKeyId: 'access', secretAccessKey: 'secret', region: 'eu-central-1' }));
    expect(emailTransportStatus(inherited)).toMatchObject({ inheritedSesAvailable: true, credentialsConfigured: true, emailSendingConfigured: true });
    expect(emailTransportStatus({ ...inherited, settings })).toMatchObject({ credentialsConfigured: true, emailSendingConfigured: false });
    for (const blocked of [
      { ...inherited, claimedSenderIdentities: ['example.test'] },
      { ...inherited, claimedSenderIdentities: ['news@example.test'] },
      { ...inherited, claimedSenderIdentities: ['mail.example.test'] },
      { ...inherited, settings: { ...verified, fromAddress: 'sender@other.example' } },
      { ...inherited, settings: { ...verified, identity: 'news@example.test' } },
      { ...inherited, secrets: { ...ses, 'ses.region': ok(' ') } },
      { ...inherited, settings: null },
    ]) {
      expect(emailTransportSesCredentials(blocked)).toMatchObject({ ok: false, error: { code: 'ses_not_configured' } });
      expect(emailTransportStatus(blocked)).toMatchObject({ credentialsConfigured: false, emailSendingConfigured: false });
    }
    expect(emailTransportSesCredentials({ ...inherited, claimedSenderIdentities: ['other.example', 'news@elsewhere.example'] }).ok).toBe(true);
    expect(emailTransportSesCredentials({ ...inherited, settings: { ...verified, fromAddress: 'sender@mail.example.test' } }).ok).toBe(true);
    expect(emailTransportSesCredentials({ ...inherited, source: 'workspace', claimedSenderIdentities: ['example.test'] }).ok).toBe(true);
    expect(emailTransportSesCredentials({ ...inherited, secrets: {} })).toEqual(err(appError('ses_not_configured', 'Tenant SES access key is not configured')));
  });

  it('separates email identities while overlapping domain identities', () => {
    expect(sesIdentitiesOverlap('a@example.test', 'b@example.test')).toBe(false);
    expect(sesIdentitiesOverlap('A@Example.test', 'a@example.test')).toBe(true);
    expect(sesIdentitiesOverlap('example.test', 'b@example.test')).toBe(true);
    expect(sesIdentitiesOverlap('mail.example.test', 'example.test')).toBe(true);
    expect(sesIdentitiesOverlap('badexample.test', 'example.test')).toBe(false);
    expect(sesIdentitiesOverlap('', '')).toBe(false);
    expect(sesIdentitiesOverlap('example.test', '')).toBe(false);
    expect(sesSenderCoveredByIdentity({ fromAddress: 'sender@badexample.test', identity: 'example.test' })).toBe(false);
    expect(sesSenderCoveredByIdentity({ fromAddress: 'example.test', identity: 'example.test' })).toBe(false);
  });

  it('requires an organization source with a transport this workspace can use', () => {
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: smtp })).toBe(true);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: { 'resend.apiKey': ok('example-key') } })).toBe(true);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: {} })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'organization', settings: null, secrets: smtp })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'workspace', settings, secrets: smtp })).toBe(false);
  });

  it('accepts only the SES resources named for the workspace', () => {
    const name = sesTenantResourceName('tenant-1');
    expect(name).toBe('together-tenant-1');
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: null })).toBe(true);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: name, snsTopicArn: `arn:aws:sns:eu-central-1:123456789012:${name}` })).toBe(true);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: 'together-tenant-2', snsTopicArn: null })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-2' })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: name })).toBe(false);
  });

  it('preserves local presence-based readiness independently of decryption and sender availability', () => {
    const unreadable = { ...bundle('workspace'), secrets: { 'ses.accessKeyId': err(integrationUnavailable('Unreadable')), 'ses.secretAccessKey': ok(''), 'ses.region': ok(' ') } };
    expect(emailTransportStatus(unreadable)).toMatchObject({ credentialsConfigured: true, emailSendingConfigured: false });
    expect(emailTransportSecret(unreadable, 'ses.accessKeyId')).toEqual(err(integrationUnavailable('Unreadable')));
    expect(emailTransportStatus({ ...unreadable, secrets: { 'ses.accessKeyId': ok('key') } }).credentialsConfigured).toBe(false);
  });

  it('does not replace a missing selected key with any other transport', () => {
    expect(emailTransportSecret({ source: 'organization', settings: null, secrets: { 'smtp.host': ok('relay.example.test') } }, 'smtp.password'))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
