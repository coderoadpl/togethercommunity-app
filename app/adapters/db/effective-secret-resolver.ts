import type { SecretCrypto, TenantSecretResolver } from '#core/server/index.js';

import { createEffectiveTenantSecretResolver } from '../crypto/effective-tenant-secret-resolver.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import type { Db } from './client.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createTenantSecretRepository } from './repositories.js';

export const effectiveSecretResolverOver = (secretCrypto: SecretCrypto) => (connection: Db): TenantSecretResolver =>
  createEffectiveTenantSecretResolver(
    createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto),
    createEffectiveTenantConfigReader(connection),
    secretCrypto,
  );
