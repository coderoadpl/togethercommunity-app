import { Resolver } from 'node:dns/promises';

import type { HostControlResolver } from '#core/server/sign-in-client-activation-ports.js';

const timeoutMs = 5000;
const maxTxtRecords = 20;
const maxTxtBytes = 255;

export const createHostControlDns = (): HostControlResolver => ({
  resolveTxt: async (name) => {
    if (name.length > 253) return [];
    const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
    const timer = setTimeout(() => resolver.cancel(), timeoutMs);
    try {
      const records = await resolver.resolveTxt(name);
      if (records.length > maxTxtRecords) return [];
      return records.map((chunks) => chunks.join('')).filter((value) => Buffer.byteLength(value, 'utf8') <= maxTxtBytes);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  },
});
