import { createHmac, timingSafeEqual } from 'node:crypto';

const digest = (secret: string, host: string, nonce: string): Buffer =>
  createHmac('sha256', secret).update(`${host}|${nonce}`, 'utf8').digest();

export const signDomainRouting = (secret: string, host: string, nonce: string): string =>
  digest(secret, host, nonce).toString('hex');

export const verifyDomainRouting = (secret: string, host: string, nonce: string, signature: Buffer): boolean => {
  if (signature.length !== 64 || signature.some((byte) => !(byte >= 48 && byte <= 57) && !(byte >= 97 && byte <= 102))) {
    return false;
  }
  return timingSafeEqual(digest(secret, host, nonce), Buffer.from(signature.toString('ascii'), 'hex'));
};
