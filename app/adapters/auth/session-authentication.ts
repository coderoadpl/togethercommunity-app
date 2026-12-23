import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import {
  isRecentSessionAuthentication, qualifiesAsRecentAuthentication, SESSION_AUTHENTICATION_FACTORS,
} from '#core/server/session-authentication.js';

export const SESSION_AUTHENTICATION_COOKIE = 'recent_authentication';

const proofSchema = z.object({
  sessionId: z.string().min(1),
  at: z.string().datetime(),
  factor: z.enum(SESSION_AUTHENTICATION_FACTORS),
}).strict();

type SessionProof = z.infer<typeof proofSchema>;

const signature = (payload: string, secret: string): Buffer =>
  createHmac('sha256', secret).update(`together:session-authentication\0${payload}`).digest();

export const encodeSessionAuthentication = (proof: SessionProof, secret: string): string => {
  const payload = Buffer.from(JSON.stringify(proof)).toString('base64url');
  return `${payload}.${signature(payload, secret).toString('base64url')}`;
};

const decodeProof = (cookie: string | undefined, secret: string): SessionProof | null => {
  if (cookie === undefined) return null;
  const match = /^([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})$/u.exec(cookie);
  const [, payload, mac] = match ?? [];
  if (payload === undefined || mac === undefined) return null;
  const digest = Buffer.from(mac, 'base64url');
  if (!timingSafeEqual(digest, signature(payload, secret))) return null;
  try {
    const parsed = proofSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const readSessionAuthentication = (session: {
  id: string; createdAt: Date; twoFactorEnabled: boolean;
}, cookie: string | undefined, secret: string, now: string): string | null => {
  const proof = decodeProof(cookie, secret);
  return proof !== null && proof.sessionId === session.id && qualifiesAsRecentAuthentication(proof.factor, session.twoFactorEnabled)
    && isRecentSessionAuthentication(proof.at, now) && Date.parse(proof.at) >= session.createdAt.getTime() ? proof.at : null;
};
