import { ok } from '#core/domain/index.js';
import type { VatRegister } from '#core/server/index.js';

export const createFakeVatRegister = (): VatRegister => ({
  lookup: async (nip) => ok(nip === '0000000000' ? { name: 'Example Company', workingAddress: 'Example Street 12, 00-916 Warsaw' } : null),
});
