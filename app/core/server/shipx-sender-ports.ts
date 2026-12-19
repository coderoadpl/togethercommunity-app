import type { ShipxSender, ShipxStoredSender } from '#core/domain/index.js';

export type ShipxSenderSaveResult = { status: 'saved' } | { status: 'config_inherited' };

export interface ShipxSenderStore {
  read(tenantId: string): Promise<ShipxStoredSender>;
  save(tenantId: string, sender: ShipxSender | null): Promise<void>;
  saveIfNotInherited(tenantId: string, sender: ShipxSender | null): Promise<ShipxSenderSaveResult>;
}
