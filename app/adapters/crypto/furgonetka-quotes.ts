import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FurgonetkaQuoteSigner } from '#core/server/furgonetka-ports.js';

export const createFurgonetkaQuoteSigner = (masterKeyBase64: string): FurgonetkaQuoteSigner => {
  const key = Buffer.from(masterKeyBase64, 'base64');
  if (key.length !== 32) throw new Error('Furgonetka requires a 32-byte signing key');
  const mac = (domain: string, text: string) => createHmac('sha256', key).update(domain).update('\0').update(text).digest('hex');
  const sign = (value: string) => mac('furgonetka:shipment-quote:v1', value);
  return {
    fingerprint: (value) => mac('furgonetka:shipment-payload:v1', value),
    sign,
    verify: (value, signature) => /^[a-f0-9]{64}$/.test(signature)
      && timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(value), 'hex')),
  };
};
