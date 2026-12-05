import type { ShipxSender, ShipxStoredSender } from '#core/domain/index.js';

export interface ShipxSenderStore {
  read(tenantId: string): Promise<ShipxStoredSender>;
  save(tenantId: string, sender: ShipxSender | null): Promise<void>;
}
