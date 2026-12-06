import type { StorageProvider, TenantSecretResolver } from '../ports.js';
import { resolveStorageConfiguration } from './storage-assets.js';

export const deleteBuyerAttachments = async (
  tenantId: string,
  keys: string[],
  deps: { secretResolver: TenantSecretResolver; storage: StorageProvider; logger: { error(message: string): void } },
): Promise<void> => {
  if (keys.length === 0) return;
  const configuration = await resolveStorageConfiguration(tenantId, deps.secretResolver);
  if (!configuration.ok) {
    deps.logger.error(`[buyer-attachments] storage unavailable tenant=${tenantId} error=${configuration.error.code}`);
    return;
  }
  for (const key of keys) {
    if (!key.startsWith(`${tenantId}/buyer-attachments/`) || key.split('/').some((part) => part === '.' || part === '..')) {
      deps.logger.error(`[buyer-attachments] rejected object key tenant=${tenantId}`);
      continue;
    }
    try {
      const removed = await deps.storage.delete({
        url: deps.storage.objectUrl(configuration.value, key).toString(),
        accessKeyId: configuration.value.accessKeyId,
        secretAccessKey: configuration.value.secretAccessKey,
        region: configuration.value.region,
      });
      if (!removed.ok) deps.logger.error(`[buyer-attachments] object delete failed tenant=${tenantId} key=${key} error=${removed.error.code}`);
    } catch {
      deps.logger.error(`[buyer-attachments] object delete failed tenant=${tenantId} key=${key}`);
    }
  }
};
