import type { ShipxSender, ShipxStoredSender } from '#core/domain/index.js';

/** The InPost sender column of the workspace row, read without any credential. */
export interface ShipxSenderStore {
  read(tenantId: string): Promise<ShipxStoredSender>;
  save(tenantId: string, sender: ShipxSender | null): Promise<void>;
}
