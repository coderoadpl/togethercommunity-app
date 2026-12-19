import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { appError, integrationUnavailable } from './errors.js';
import { tenantSesSettingsSchema } from './marketing-email.js';
import {
  EMAIL_TRANSPORT_KEYS,
  emailTransportResendKey,
  emailTransportSecret,
  emailTransportSesCredentials,
  emailTransportSesRegion,
  emailTransportSmtpSettings,
  emailTransportStatus,
  isValidSenderFromName,
  organizationEmailTransportUsable,
  parseSnsTopicArn,
  sanitizeSesProviderError,
  sesIdentitiesOverlap,
  sesSenderCoveredByIdentity,
  sesSenderOwnedByWorkspace,
  sesTenantResourceName,
  sesTenantResourcesOwned,
  sesVerificationContextMatches,
  type EmailTransportBundle,
} from './workspace-email-source.js';

const bundle = (source: EmailTransportBundle['source']): EmailTransportBundle => ({
  source, settings: null, secrets: Object.fromEntries(EMAIL_TRANSPORT_KEYS.map((key) => [key, ok(key)])),
});

const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', webhookToken: 'example-webhook-token-123456', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });

describe('email transport bundle', () => {
  it('withholds organization SMTP and Resend while preserving workspace presence flags', () => {
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    for (const invalid of [
      { 'smtp.password': err(integrationUnavailable('Unreadable')) },
      { 'smtp.port': err(integrationUnavailable('Unreadable')) },
      { 'smtp.secure': err(integrationUnavailable('Unreadable')) },
      ...['0', '65536', '1.5', 'invalid'].map((value) => ({ 'smtp.port': ok(value) })),
      { 'smtp.secure': ok('TRUE') }, { 'smtp.password': ok(' ') },
    ]) {
      expect(emailTransportStatus({ source: 'workspace', settings, secrets: { ...smtp, ...invalid } }))
        .toMatchObject({ smtpConfigured: true, emailSendingConfigured: true });
      expect(emailTransportStatus({ source: 'organization', settings, secrets: { ...smtp, ...invalid }, verifiedWorkspaceDomains: ['example.test'] }))
        .toMatchObject({ smtpConfigured: false, emailSendingConfigured: false });
    }
    expect(emailTransportStatus({ source: 'workspace', settings, secrets: smtp })).toMatchObject({ smtpConfigured: true, emailSendingConfigured: true });
    expect(emailTransportStatus({ source: 'organization', settings, secrets: smtp, verifiedWorkspaceDomains: ['example.test'] }))
      .toMatchObject({ smtpConfigured: false, resendConfigured: false, emailSendingConfigured: false });
    expect(emailTransportSmtpSettings({ source: 'organization', settings, secrets: smtp, verifiedWorkspaceDomains: ['example.test'] })).toBeNull();
    expect(emailTransportResendKey({ source: 'organization', settings, secrets: { 'resend.apiKey': ok('example-key') }, verifiedWorkspaceDomains: ['example.test'] })).toBeNull();
    expect(emailTransportStatus({ source: 'organization', settings, secrets: { 'resend.apiKey': ok('example-key') }, verifiedWorkspaceDomains: ['example.test'] }))
      .toMatchObject({ smtpConfigured: false, resendConfigured: false, emailSendingConfigured: false });
    expect(emailTransportStatus({ source: 'workspace', settings, secrets: {} })).toMatchObject({ smtpConfigured: false, resendConfigured: false, emailSendingConfigured: false });
    expect(emailTransportStatus({ source: 'workspace', settings, secrets: { 'resend.apiKey': ok('example-key') } })).toMatchObject({ resendConfigured: true, emailSendingConfigured: true });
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

  it('lets inherited SES send only for a verified, owned, covered and unclaimed workspace sender', () => {
    const ses = { 'ses.accessKeyId': ok('access'), 'ses.secretAccessKey': ok('secret'), 'ses.region': ok('eu-central-1') };
    const verified = { ...settings, identityVerifiedAt: '2026-12-01T10:00:00.000Z' };
    const inherited: EmailTransportBundle = {
      source: 'organization',
      settings: verified,
      secrets: ses,
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['example.test'],
    };
    expect(emailTransportSesCredentials(inherited)).toEqual(ok({ accessKeyId: 'access', secretAccessKey: 'secret', region: 'eu-central-1' }));
    expect(emailTransportStatus(inherited)).toMatchObject({ inheritedSesAvailable: true, credentialsConfigured: true, emailSendingConfigured: true });
    expect(emailTransportStatus({ ...inherited, settings })).toMatchObject({ credentialsConfigured: true, emailSendingConfigured: false });
    for (const blocked of [
      { ...inherited, verifiedWorkspaceDomains: [] },
      { ...inherited, verifiedWorkspaceDomains: ['other.example.test'] },
      { ...inherited, verifiedWorkspaceDomains: ['sub.example.test'] },
      { ...inherited, claimedSenderIdentities: ['example.test'] },
      { ...inherited, claimedSenderIdentities: ['news@example.test'] },
      { ...inherited, claimedSenderIdentities: ['mail.example.test'] },
      { ...inherited, settings: { ...verified, fromName: 'Example <ceo@holding.example.test>' } },
      { ...inherited, settings: { ...verified, fromName: 'Example\r\nBcc: evil@example.test' } },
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
    expect(emailTransportSesCredentials({ ...inherited, settings: { ...verified, identity: 'mail.example.test', fromAddress: 'sender@mail.example.test' } }).ok).toBe(true);
    expect(emailTransportSesCredentials({ ...inherited, source: 'workspace', claimedSenderIdentities: ['example.test'], verifiedWorkspaceDomains: [] }).ok).toBe(true);
    expect(emailTransportSesCredentials({ ...inherited, secrets: {} })).toEqual(err(appError('ses_not_configured', 'Tenant SES access key is not configured')));
  });

  it('validates sender display names, workspace domain ownership and sanitized provider errors', () => {
    expect(isValidSenderFromName('Acme Studio')).toBe(true);
    expect(isValidSenderFromName('  Acme Studio  ')).toBe(true);
    expect(isValidSenderFromName('A'.repeat(120))).toBe(true);
    for (const invalid of [
      '',
      '   ',
      'A'.repeat(121),
      'Acme\r\nBcc: other@example.test',
      'Acme\nStudio',
      'Acme\tStudio',
      'Acme\u0000Studio',
      'Acme\u007FStudio',
      'Acme <sender@example.test>',
      'Acme > Studio',
      'ceo@holding.example.test',
    ]) {
      expect(isValidSenderFromName(invalid), invalid).toBe(false);
    }
    expect(sesSenderOwnedByWorkspace({ identity: 'studio.example.test', fromAddress: 'news@studio.example.test' }, ['studio.example.test'])).toBe(true);
    expect(sesSenderOwnedByWorkspace({ identity: 'mail.studio.example.test', fromAddress: 'news@mail.studio.example.test' }, ['studio.example.test'])).toBe(true);
    expect(sesSenderOwnedByWorkspace({ identity: 'example.test', fromAddress: 'news@studio.example.test' }, ['studio.example.test'])).toBe(false);
    expect(sesSenderOwnedByWorkspace({ identity: 'studio.example.test', fromAddress: 'news@studio.example.test' }, [])).toBe(false);
    expect(sanitizeSesProviderError('SES identity lookup failed')).toBe('SES identity lookup failed');
    expect(sanitizeSesProviderError('Could not read identity. AWS: AccessDenied: arn:aws:iam::123456789012:user/org-ses')).toBe('SES provider request failed');
    expect(sanitizeSesProviderError('Account 123456789012 failed')).toBe('SES provider request failed');
    expect(sanitizeSesProviderError('Transactional SES configuration requires repair: AccessDenied for arn:aws:sns:eu-central-1:123456789012:together-t1'))
      .toBe('Transactional SES configuration requires repair: Provider request failed');
    expect(sanitizeSesProviderError('Transactional SES configuration requires repair: SES event destination could not be created'))
      .toBe('Transactional SES configuration requires repair: SES event destination could not be created');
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

  it('requires an organization source with usable organization AWS SES and refuses SMTP or Resend alone', () => {
    const ses = { 'ses.accessKeyId': ok('AKIAORG'), 'ses.secretAccessKey': ok('org-secret'), 'ses.region': ok('eu-central-1') };
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: ses, verifiedWorkspaceDomains: ['example.test'] })).toBe(true);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: ses, verifiedWorkspaceDomains: [] })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: smtp, verifiedWorkspaceDomains: ['example.test'] })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: { 'resend.apiKey': ok('example-key') }, verifiedWorkspaceDomains: ['example.test'] })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'organization', settings, secrets: {}, verifiedWorkspaceDomains: ['example.test'] })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'organization', settings: null, secrets: ses, verifiedWorkspaceDomains: ['example.test'] })).toBe(false);
    expect(organizationEmailTransportUsable({ source: 'workspace', settings, secrets: ses, verifiedWorkspaceDomains: ['example.test'] })).toBe(false);
  });

  it('always withholds inherited SMTP and Resend under an organization source while keeping workspace SMTP and Resend working', () => {
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    const secrets = { ...smtp, 'resend.apiKey': ok('re_org_key') };
    const orgBundle: EmailTransportBundle = {
      source: 'organization',
      settings,
      secrets,
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['example.test'],
    };
    expect(emailTransportSmtpSettings(orgBundle)).toBeNull();
    expect(emailTransportResendKey(orgBundle)).toBeNull();
    expect(emailTransportStatus(orgBundle)).toMatchObject({ smtpConfigured: false, resendConfigured: false, emailSendingConfigured: false });
    const workspaceBundle: EmailTransportBundle = {
      ...orgBundle,
      source: 'workspace',
      claimedSenderIdentities: ['example.test'],
      verifiedWorkspaceDomains: [],
    };
    expect(emailTransportSmtpSettings(workspaceBundle)).not.toBeNull();
    expect(emailTransportResendKey(workspaceBundle)).toBe('re_org_key');
  });

  it('matches SES verification context only while source, fingerprint, credentials, domain ownership and sender stay intact', () => {
    const ses = { 'ses.accessKeyId': ok('access'), 'ses.secretAccessKey': ok('secret'), 'ses.region': ok('eu-central-1') };
    const before: EmailTransportBundle = {
      source: 'organization',
      settings,
      secrets: ses,
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['example.test'],
      sesStateFingerprint: 'fp-1',
    };
    expect(sesVerificationContextMatches(before, { ...before })).toBe(true);
    expect(sesVerificationContextMatches(before, { ...before, source: 'workspace' })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, sesStateFingerprint: 'fp-2' })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, secrets: { ...ses, 'ses.secretAccessKey': ok('rotated') } })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, settings: { ...settings, identity: 'other.example' } })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, settings: { ...settings, fromAddress: 'other@example.test' } })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, claimedSenderIdentities: ['example.test'] })).toBe(false);
    expect(sesVerificationContextMatches(before, { ...before, verifiedWorkspaceDomains: [] })).toBe(false);
  });

  it('accepts only the SES resources named for the workspace', () => {
    const name = sesTenantResourceName('tenant-1');
    expect(name).toBe('together-tenant-1');
    expect(parseSnsTopicArn(`arn:aws:sns:eu-central-1:123456789012:${name}`)).toEqual({
      region: 'eu-central-1', accountId: '123456789012', topicName: name,
    });
    expect(parseSnsTopicArn(`arn:aws-evil:sns:eu-central-1:123456789012:${name}`)).toBeNull();
    expect(parseSnsTopicArn(`arn:aws:sns:---:123456789012:${name}`)).toBeNull();
    expect(parseSnsTopicArn(`arn:aws:sns:eu-central-1:12345678901:${name}`)).toBeNull();
    expect(parseSnsTopicArn(`arn:aws:sns:eu-central-1:1234567890123:${name}`)).toBeNull();
    expect(parseSnsTopicArn(`arn:aws:sns:eu-central-1:12345678901a:${name}`)).toBeNull();
    expect(parseSnsTopicArn(`arn:aws:sns:eu-central-1:123456789012:${name}:extra`)).toBeNull();
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: null }, { region: 'eu-central-1' })).toBe(true);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: name, snsTopicArn: `arn:aws:sns:eu-central-1:123456789012:${name}` }, { region: 'eu-central-1', accountId: '123456789012' })).toBe(true);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: 'together-tenant-2', snsTopicArn: null }, { region: 'eu-central-1' })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-2' }, { region: 'eu-central-1' })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: `arn:aws:sns:us-east-1:123456789012:${name}` }, { region: 'eu-central-1' })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: `arn:aws:sns:eu-central-1:123456789012:${name}` }, { region: null })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: `arn:aws:sns:eu-central-1:999999999999:${name}` }, { region: 'eu-central-1', accountId: '123456789012' })).toBe(false);
    expect(sesTenantResourcesOwned('tenant-1', { configurationSet: null, snsTopicArn: `arn:aws:sns:eu-central-1:12345:${name}` }, { region: 'eu-central-1' })).toBe(false);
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
    expect(emailTransportSesRegion({ source: 'organization', settings: null, secrets: { 'ses.region': ok(' eu-central-1 ') } })).toBe('eu-central-1');
    expect(emailTransportSesRegion({ source: 'organization', settings: null, secrets: { 'ses.region': ok('  ') } })).toBeNull();
    expect(emailTransportSesRegion({ source: 'organization', settings: null, secrets: {} })).toBeNull();
  });
});
