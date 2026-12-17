import { and, eq, exists } from 'drizzle-orm';

import { isSignInClientHostExcluded, type SignInClientHostExclusions } from '#core/domain/sign-in-client.js';

import type { Db } from './client.js';
import { tenantDomains } from './schema.js';

export const signInClientHostExclusion = (db: Db, host: string, exclusions: SignInClientHostExclusions) => {
  if (isSignInClientHostExcluded(host, exclusions)) return true;
  return exists(db.select({ hostname: tenantDomains.domain }).from(tenantDomains).where(and(
    eq(tenantDomains.domain, host), eq(tenantDomains.kind, 'custom'), eq(tenantDomains.verified, true),
  )));
};
