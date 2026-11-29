import { randomBytes } from 'node:crypto';

const base32 = 'abcdefghijklmnopqrstuvwxyz234567';

export const createBuyerReplyToken = (): string => {
  let pending = 0;
  let bits = 0;
  let token = '';
  for (const byte of randomBytes(32)) {
    pending = (pending << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      token += base32.charAt((pending >>> bits) & 31);
    }
  }
  return `${token}${base32.charAt((pending << (5 - bits)) & 31)}`;
};
