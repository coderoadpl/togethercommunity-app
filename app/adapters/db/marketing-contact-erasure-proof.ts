import { and, eq, exists, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import type { Db } from './client.js';
import { marketingContacts, marketingDirectoryEvents } from './schema.js';

export const erasurePlaceholder = (recipient: SQLWrapper) =>
  sql<boolean>`coalesce(lower(btrim(${recipient})) ~ '^deleted-.+@anonymized[.]invalid$', false)`;

export const marketingContactErasureProof = (db: Db, legacy = false): SQL<boolean> => {
  const event = exists(db.select({ id: marketingDirectoryEvents.id }).from(marketingDirectoryEvents).where(and(
    eq(marketingDirectoryEvents.tenantId, marketingContacts.tenantId), eq(marketingDirectoryEvents.subjectKind, 'contact'),
    eq(marketingDirectoryEvents.subjectId, marketingContacts.id), eq(marketingDirectoryEvents.type, 'contact_erased'),
  )));
  return sql<boolean>`${or(event, legacy ? erasurePlaceholder(marketingContacts.email) : undefined)}`;
};
