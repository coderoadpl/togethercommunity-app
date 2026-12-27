import { not } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, it } from 'vitest';

import * as schema from './schema.js';
import { signInClientHostExclusion } from './sign-in-client-host-exclusion.js';

it('uses a bound, platform-wide verified custom-domain exclusion in the reservation statement', () => {
  const db = drizzle.mock({ schema });
  const host = 'return.example.org';
  const exclusions = { baseDomain: 'platform.example.org', additionalPlatformHosts: ['app.example.org'] };
  expect(signInClientHostExclusion(db, 'app.example.org', exclusions)).toBe(true);
  const predicate = signInClientHostExclusion(db, host, exclusions);
  if (predicate === true) throw new Error('Expected a database predicate for the return host');
  const query = db.select({ id: schema.tenants.id }).from(schema.tenants).where(not(predicate)).toSQL();
  expect(query.sql).toContain('not exists');
  expect(query.sql).toContain('"tenant_domains"."domain" = $1');
  expect(query.sql).toContain('"tenant_domains"."kind" = $2');
  expect(query.sql).toContain('"tenant_domains"."verified" = $3');
  expect(query.sql).not.toContain('"tenant_domains"."tenant_id"');
  expect(query.params).toEqual([host, 'custom', true]);
});
