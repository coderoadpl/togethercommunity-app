import { describe, expect, it, vi } from 'vitest';
import { EMAIL_TRANSPORT_KEYS, emailTransportSecret, ok } from '#core/domain/index.js';
import type { EmailTransportSnapshot } from '#core/server/index.js';
import { createEffectiveEmailTransport } from './effective-email-transport.js';
import { createSecretCrypto } from './secret-crypto.js';

const crypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));
const snapshot = (source: EmailTransportSnapshot['source']): EmailTransportSnapshot => ({
  source, settings: null, secrets: Object.fromEntries(EMAIL_TRANSPORT_KEYS.map((key) => [key, crypto.encrypt(`selected:${key}`)])),
  claimedSenderIdentities: [],
  verifiedWorkspaceDomains: [],
});

describe('effective email transport', () => {
  it('reads one snapshot and decrypts every selected organization envelope, including SES', async () => {
    const readEmailTransport = vi.fn(async () => ({
      ...snapshot('organization'),
      claimedSenderIdentities: ['example.test'],
      verifiedWorkspaceDomains: ['studio.example.test'],
    }));
    const decrypt = vi.fn(crypto.decrypt);
    const transport = createEffectiveEmailTransport({ readEmailTransport }, { ...crypto, decrypt });
    const bundle = await transport.read('workspace-1');
    expect(readEmailTransport).toHaveBeenCalledExactlyOnceWith('workspace-1');
    expect(decrypt).toHaveBeenCalledTimes(EMAIL_TRANSPORT_KEYS.length);
    expect(emailTransportSecret(bundle, 'ses.accessKeyId')).toEqual(ok('selected:ses.accessKeyId'));
    expect(emailTransportSecret(bundle, 'smtp.password')).toEqual(ok('selected:smtp.password'));
    expect(emailTransportSecret(bundle, 'resend.apiKey')).toEqual(ok('selected:resend.apiKey'));
    expect(bundle.claimedSenderIdentities).toEqual(['example.test']);
    expect(bundle.verifiedWorkspaceDomains).toEqual(['studio.example.test']);
    expect(await transport.status('workspace-1')).toMatchObject({ inheritedSesAvailable: true, credentialsConfigured: false });
  });

  it('preserves local results and per-key decryption errors without falling back', async () => {
    const selected = snapshot('workspace');
    const otherCrypto = createSecretCrypto(Buffer.alloc(32, 8).toString('base64'));
    selected.secrets['smtp.password'] = otherCrypto.encrypt('unreadable');
    delete selected.secrets['smtp.user'];
    const bundle = await createEffectiveEmailTransport({ readEmailTransport: async () => selected }, crypto).read('workspace-1');
    expect(emailTransportSecret(bundle, 'ses.region')).toEqual(ok('selected:ses.region'));
    expect(emailTransportSecret(bundle, 'smtp.password')).toEqual(crypto.decrypt(selected.secrets['smtp.password']));
    expect(emailTransportSecret(bundle, 'smtp.user')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
