import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from './client.js';
import { lockEmailSuppression } from './email-suppression-lock.js';
import { suppressions } from './schema.js';

export const preserveErasureSuppressions = async (
  tx: Db,
  tenantId: string,
  input: { memberId: string; emailHmacs: string[]; deletedAt: string },
): Promise<void> => {
  const emailHmacs = [...new Set(input.emailHmacs)].sort();
  if (emailHmacs.length === 0) return;
  for (const emailHmac of emailHmacs) await lockEmailSuppression(tx, tenantId, emailHmac);
  const existing = await tx.update(suppressions).set({
    email: null,
    meta: null,
    liftedAt: sql`case when ${suppressions.liftedAt} is null and ${suppressions.reason} not in ('complaint', 'erasure')
      then ${input.deletedAt}::timestamptz else ${suppressions.liftedAt} end`,
  }).where(and(eq(suppressions.tenantId, tenantId), inArray(suppressions.emailHmac, emailHmacs)))
    .returning({ emailHmac: suppressions.emailHmac, liftedAt: suppressions.liftedAt });
  const stillActive = new Set(existing.filter((row) => row.liftedAt === null).map((row) => row.emailHmac));
  const replacements = emailHmacs.filter((emailHmac) => !stillActive.has(emailHmac));
  if (replacements.length === 0) return;
  await tx.insert(suppressions).values(replacements.map((emailHmac) => ({
    id: sql`gen_random_uuid()::text`, tenantId, email: null, emailHmac, reason: 'erasure' as const,
    sourceRef: input.memberId, createdAt: input.deletedAt,
  })));
};
