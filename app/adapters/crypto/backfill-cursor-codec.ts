import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

import type { BackfillCursorCodec } from '#core/server/index.js';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export const createBackfillCursorCodec = (masterKeyBase64: string): BackfillCursorCodec => {
  const masterKey = Buffer.from(masterKeyBase64, 'base64');
  if (masterKey.length !== 32) throw new Error('SECRETS_MASTER_KEY must decode to exactly 32 bytes');
  const key = createHmac('sha256', masterKey).update('erasure-backfill-cursor-v1').digest();
  return {
    seal: (cursor) => {
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(cursor), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
    },
    open: (token) => {
      const sealed = Buffer.from(token, 'base64url');
      if (sealed.length <= IV_LENGTH + TAG_LENGTH || sealed.toString('base64url') !== token) return null;
      const iv = sealed.subarray(0, IV_LENGTH);
      const tag = sealed.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        const raw: unknown = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8'));
        return raw;
      } catch {
        return null;
      }
    },
  };
};
