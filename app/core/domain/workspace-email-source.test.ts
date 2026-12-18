import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { integrationUnavailable } from './errors.js';
import { tenantSesSettingsSchema } from './marketing-email.js';
import { EMAIL_TRANSPORT_KEYS, emailTransportSecret, emailTransportStatus, type EmailTransportBundle } from './workspace-email-source.js';

const bundle = (source: EmailTransportBundle['source']): EmailTransportBundle => ({
  source, settings: null, secrets: Object.fromEntries(EMAIL_TRANSPORT_KEYS.map((key) => [key, ok(key)])),
});

describe('email transport bundle', () => {
  it.each(['workspace', 'organization'] as const)('reports only usable inherited keys while preserving %s presence flags', (source) => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', webhookToken: 'example-webhook-token-123456', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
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

  it('never yields inherited SES even if a snapshot supplies it', () => {
    const inherited = bundle('organization');
    for (const key of EMAIL_TRANSPORT_KEYS.filter((key) => key.startsWith('ses.'))) {
      expect(emailTransportSecret(inherited, key)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    expect(emailTransportStatus(inherited)).toMatchObject({ source: 'organization', inheritedSesAvailable: false, credentialsConfigured: false });
    expect(emailTransportSecret(inherited, 'smtp.host')).toEqual(ok('smtp.host'));
    expect(emailTransportSecret(inherited, 'resend.apiKey')).toEqual(ok('resend.apiKey'));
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
