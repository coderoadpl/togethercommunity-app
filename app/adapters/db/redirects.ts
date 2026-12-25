import { and, count, eq, ilike, or, sql, type SQL } from 'drizzle-orm';

import {
  tenantRedirectSchema,
  type TenantRedirect,
} from '#core/domain/index.js';
import type { ImportRedirectRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { uniqueViolation } from './pg-errors.js';
import { insertImportAuditEvent } from './import-audit.js';
import { tenantRedirects } from './schema.js';

const FROM_PATH_CONSTRAINT = 'tenant_redirects_tenant_from_path_uidx';

type RedirectRow = typeof tenantRedirects.$inferSelect;

const NOT_ALLOWED_IN_PATH = /[\s?#]/gu;

const encodeForPath = (value: string): string => value.replace(NOT_ALLOWED_IN_PATH, encodeURIComponent);

const CHARACTERS_NOT_ALLOWED_IN_PATH =
  Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).join('').match(NOT_ALLOWED_IN_PATH) ?? [];

const encodedTargetPath = CHARACTERS_NOT_ALLOWED_IN_PATH.reduce<SQL>(
  (expression, character) => sql`replace(${expression}, ${character}, ${encodeURIComponent(character)})`,
  sql`${tenantRedirects.targetPath}`,
);

const redirectFields = (row: RedirectRow) => ({
  ...row,
  targetPath: encodeForPath(row.targetPath),
  createdAt: new Date(row.createdAt).toISOString(),
  lastHitAt: row.lastHitAt === null ? null : new Date(row.lastHitAt).toISOString(),
});

const toRedirect = (row: RedirectRow): TenantRedirect => tenantRedirectSchema.parse(redirectFields(row));

const toUsableRedirect = (row: RedirectRow): TenantRedirect | null =>
  tenantRedirectSchema.safeParse(redirectFields(row)).data ?? null;

const containsPattern = (value: string): string => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

const listFilter = (tenantId: string, search: string | undefined): SQL | undefined => {
  const scope = eq(tenantRedirects.tenantId, tenantId);
  if (search === undefined) return scope;
  const pattern = containsPattern(encodeForPath(search));
  return and(
    scope,
    or(ilike(tenantRedirects.fromPath, pattern), ilike(encodedTargetPath, pattern)),
  );
};

export const createTenantRedirectRepository = (db: Db): ImportRedirectRepository => {
  const findById = async (tenantId: string, redirectId: string): Promise<TenantRedirect | null> => {
    const [row] = await db
      .select()
      .from(tenantRedirects)
      .where(and(eq(tenantRedirects.tenantId, tenantId), eq(tenantRedirects.id, redirectId)))
      .limit(1);
    return row === undefined ? null : toRedirect(row);
  };

  return {
    findById,
    findByFromPath: async (tenantId, fromPath) => {
      const [row] = await db
        .select()
        .from(tenantRedirects)
        .where(and(eq(tenantRedirects.tenantId, tenantId), eq(tenantRedirects.fromPath, fromPath)))
        .limit(1);
      return row === undefined ? null : toUsableRedirect(row);
    },
    listPage: async (tenantId, query) => {
      const filter = listFilter(tenantId, query.search);
      const rows = await db
        .select()
        .from(tenantRedirects)
        .where(filter)
        .orderBy(tenantRedirects.fromPath)
        .limit(query.limit)
        .offset(query.offset);
      const [totals] = await db
        .select({ total: count() })
        .from(tenantRedirects)
        .where(filter);
      return {
        redirects: rows.map(toUsableRedirect).filter((redirect) => redirect !== null),
        total: totals?.total ?? 0,
      };
    },
    create: async (tenantId, redirect) => {
      try {
        await db.insert(tenantRedirects).values({ ...redirect, tenantId });
        return 'saved';
      } catch (cause) {
        if (uniqueViolation(cause, FROM_PATH_CONSTRAINT)) return 'path_taken';
        throw cause;
      }
    },
    update: async (tenantId, redirect) => {
      const [row] = await db
        .update(tenantRedirects)
        .set({
          targetKind: redirect.targetKind,
          targetId: redirect.targetId,
          targetPath: redirect.targetPath,
          targetAnchor: redirect.targetAnchor,
          permanent: redirect.permanent,
          locked: redirect.locked,
        })
        .where(and(eq(tenantRedirects.tenantId, tenantId), eq(tenantRedirects.id, redirect.id)))
        .returning();
      return row === undefined ? null : toRedirect(row);
    },
    deleteById: async (tenantId, redirectId) => {
      const rows = await db
        .delete(tenantRedirects)
        .where(and(
          eq(tenantRedirects.tenantId, tenantId),
          eq(tenantRedirects.id, redirectId),
          eq(tenantRedirects.locked, false),
        ))
        .returning({ id: tenantRedirects.id });
      return rows.length === 1;
    },
    incrementHit: async (tenantId, redirectId) => {
      await db
        .update(tenantRedirects)
        .set({
          hitCount: sql`${tenantRedirects.hitCount} + 1`,
          lastHitAt: sql`now()`,
        })
        .where(and(eq(tenantRedirects.tenantId, tenantId), eq(tenantRedirects.id, redirectId)));
    },
    commit: async (tenantId, mutation) => {
      const redirect = tenantRedirectSchema.parse(mutation.resource);
      try {
        return await db.transaction(async (tx) => {
          if (mutation.action === 'created') {
            await tx.insert(tenantRedirects).values({ ...redirect, tenantId });
          }
          if (mutation.action === 'updated') {
            const rows = await tx
              .update(tenantRedirects)
              .set({
                fromPath: redirect.fromPath,
                targetKind: redirect.targetKind,
                targetId: redirect.targetId,
                targetPath: redirect.targetPath,
                targetAnchor: redirect.targetAnchor,
                permanent: redirect.permanent,
                createdAt: redirect.createdAt,
              })
              .where(and(
                eq(tenantRedirects.tenantId, tenantId),
                eq(tenantRedirects.id, redirect.id),
                eq(tenantRedirects.origin, 'import'),
                eq(tenantRedirects.locked, false),
              ))
              .returning({ id: tenantRedirects.id });
            if (rows.length !== 1) return 'conflict';
          }
          await insertImportAuditEvent(tx, tenantId, mutation.event);
          return 'saved';
        });
      } catch (cause) {
        if (uniqueViolation(cause, FROM_PATH_CONSTRAINT)) return 'path_taken';
        throw cause;
      }
    },
  };
};
