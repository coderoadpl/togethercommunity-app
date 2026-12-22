import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const digest = (secret: string, value: string): Buffer => createHmac('sha256', secret).update(value).digest();

const equalBase64 = (expected: Buffer, presented: string): boolean => {
  const value = Buffer.from(presented, 'base64');
  return value.length === expected.length && timingSafeEqual(expected, value);
};

export const createShipxWebhookSecurity = (masterKeyBase64: string) => {
  const masterKey = Buffer.from(masterKeyBase64, 'base64');
  if (masterKey.length !== 32) throw new Error('ShipX requires a 32-byte signing key');
  const fingerprint = (value: string): string => createHmac('sha256', masterKey).update('shipx:tracking-webhook:v1').update('\0').update(value).digest('hex');
  return {
    fingerprint,
    hashCapability: (capability: string): string => createHash('sha256').update(capability).digest('hex'),
    verifySignature: (input: { body: string; timestamp: string; signature: string; secret: string }): boolean => {
      return equalBase64(digest(input.secret, `${input.timestamp}.${input.body}`), input.signature);
    },
  };
};
