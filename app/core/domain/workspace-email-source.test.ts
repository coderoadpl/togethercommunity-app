import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { integrationUnavailable } from './errors.js';
import { EMAIL_TRANSPORT_KEYS, emailTransportSecret, emailTransportStatus, type EmailTransportBundle } from './workspace-email-source.js';

const bundle = (source: EmailTransportBundle['source']): EmailTransportBundle => ({
  source, settings: null, secrets: Object.fromEntries(EMAIL_TRANSPORT_KEYS.map((key) => [key, ok(key)])),
});

describe('email transport bundle', () => {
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
