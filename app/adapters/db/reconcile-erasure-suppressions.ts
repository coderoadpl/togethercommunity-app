import { and, eq, exists, gt, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { isTransactionalSuppressionReason } from '#core/domain/index.js';
import type { EmailHmac } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { preserveErasureSuppressions } from './email-suppression-erasure.js';
import { erasedMemberImports, marketingContacts, members, suppressions, tenants } from './schema.js';

const PAGE_SIZE = 500;

const selectErasedAddresses = (db: Db, tenantId: string, after: string) => {
  const erased = db.$with('erased_addresses').as(
    db.select({ emailHmac: erasedMemberImports.emailHmac, erasedAt: erasedMemberImports.erasedAt })
      .from(erasedMemberImports).where(and(eq(erasedMemberImports.tenantId, tenantId), gt(erasedMemberImports.emailHmac, after)))
      .unionAll(db.select({ emailHmac: marketingContacts.emailHmac, erasedAt: sql<string>`coalesce(${marketingContacts.archivedAt}, ${marketingContacts.updatedAt})`.as('erased_at') })
        .from(marketingContacts).where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.source, 'erasure'), gt(marketingContacts.emailHmac, after)))),
  );
  const latest = db.select({
    emailHmac: erased.emailHmac,
    erasedAt: sql<string>`max(${erased.erasedAt}::timestamptz)`.as('erased_at'),
  }).from(erased).groupBy(erased.emailHmac).as('latest_erasure');
  const past = alias(suppressions, 'past_suppression');
  const lifted = exists(db.select({ id: past.id }).from(past).where(and(
    eq(past.tenantId, tenantId), eq(past.emailHmac, latest.emailHmac), eq(past.reason, 'erasure'),
    isNotNull(past.liftedBy), gte(past.liftedAt, latest.erasedAt),
  )));
  return db.with(erased).select({ emailHmac: latest.emailHmac, activeReason: suppressions.reason, lifted: sql<boolean>`${lifted}` })
    .from(latest).leftJoin(suppressions, and(eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, latest.emailHmac), isNull(suppressions.liftedAt)))
    .orderBy(latest.emailHmac).limit(PAGE_SIZE);
};

export const reconcileErasureSuppressions = async (db: Db, options: { tenantId?: string; apply: boolean; hmac: EmailHmac }) => {
  const scope = await db.select({ id: tenants.id }).from(tenants)
    .where(options.tenantId === undefined ? undefined : eq(tenants.id, options.tenantId)).orderBy(tenants.id);
  if (options.tenantId !== undefined && scope.length === 0) throw new Error('Tenant id was not found');
  const counts = { tenants: scope.length, candidates: 0, liveMember: 0, protected: 0, liftsHonored: 0, toCreate: 0, toReplace: 0, written: 0 };
  for (const { id: tenantId } of scope) {
    let after = '';
    for (;;) {
      const cursor = after;
      const next = await db.transaction(async (tx) => {
        if (options.apply) await lockEmailEventErasure(tx, tenantId);
        const candidates = await selectErasedAddresses(tx, tenantId, cursor);
        if (candidates.length === 0) return undefined;
        const liveMembers = tx.select({ email: members.email }).from(members).where(and(
          eq(members.tenantId, tenantId), isNull(members.deletedAt),
        ));
        const liveRows = await (options.apply ? liveMembers.for('share') : liveMembers);
        const liveHmacs = new Set(liveRows.map(({ email }) => options.hmac.compute(tenantId, email)));
        const changes: string[] = [];
        for (const { emailHmac, activeReason, lifted } of candidates) {
          counts.candidates += 1;
          if (liveHmacs.has(emailHmac)) counts.liveMember += 1;
          else if (activeReason !== null && isTransactionalSuppressionReason(activeReason)) counts.protected += 1;
          else if (lifted) counts.liftsHonored += 1;
          else {
            if (activeReason === null) counts.toCreate += 1;
            else counts.toReplace += 1;
            changes.push(emailHmac);
          }
        }
        if (options.apply && changes.length > 0) {
          await preserveErasureSuppressions(tx, tenantId, { memberId: null, emailHmacs: changes, deletedAt: new Date().toISOString() });
          counts.written += changes.length;
        }
        return candidates.length < PAGE_SIZE ? undefined : candidates.at(-1)?.emailHmac;
      });
      if (next === undefined) break;
      after = next;
    }
  }
  return counts;
};
