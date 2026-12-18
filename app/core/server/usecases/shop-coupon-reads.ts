import {
  decodeShopCourseCatalogCursor,
  encodeShopCourseCatalogCursor,
  err,
  forbidden,
  internal,
  notFound,
  ok,
  SHOP_COURSE_CATALOG_LIMITS,
  shopCouponListQuerySchema,
  shopCouponSchema,
  shopCourseCatalogIdSchema,
  shopCourseCatalogPositionSchema,
  storedShopCouponScopeSchema,
  validation,
  type AppError,
  type Result,
  type ShopCoupon,
  type ShopCouponStatus,
  type ShopCourseCatalogPosition,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ContentHash } from '../ports.js';
import type { ShopCouponCatalogReader, StoredShopCoupon } from '../shop-coupon-catalog-ports.js';

export interface ShopCouponReadDeps {
  shopCouponCatalog: ShopCouponCatalogReader;
  contentHash: ContentHash;
}

const ENVELOPE_RESERVE_BYTES = 256 + SHOP_COURSE_CATALOG_LIMITS.cursorMaxLength;

const PLAIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;

const keyOnlyRefusal = (ctx: Ctx): AppError | null =>
  ctx.machineActor?.kind === 'shop_management_key' && ctx.capabilities !== undefined && ctx.impersonation === undefined
    ? null
    : forbidden('Coupons are read here only with a shop management key');

const cursorBinding = (deps: Pick<ShopCouponReadDeps, 'contentHash'>, tenantId: string, status: ShopCouponStatus | null): string =>
  deps.contentHash.sha256(`shop-coupon-catalog:${status ?? 'any'}:${tenantId}`).slice(0, 32);

const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

const unreadable = (id: string): AppError =>
  internal(PLAIN_ID_PATTERN.test(id) ? `The stored coupon ${id} does not fit the coupon answer` : 'A stored coupon does not fit the coupon answer');

const projected = (row: StoredShopCoupon): Result<{ coupon: ShopCoupon; position: ShopCourseCatalogPosition }, AppError> => {
  const position = shopCourseCatalogPositionSchema.safeParse({ instant: row.instant, id: row.id });
  const scope = storedShopCouponScopeSchema.safeParse(row.storedScope);
  if (!position.success || !scope.success) return err(unreadable(row.id));
  const coupon = shopCouponSchema.safeParse({
    id: row.id,
    code: row.code,
    kind: row.kind,
    value: row.value,
    currency: row.currency,
    scope: scope.data.kind === 'all'
      ? { kind: 'all', ...(scope.data.mode === undefined ? {} : { mode: scope.data.mode }) }
      : { kind: 'products', productIds: scope.data.productIds, ...(scope.data.mode === undefined ? {} : { mode: scope.data.mode }) },
    appliesTo: row.appliesTo,
    recurringDuration: row.recurringDuration,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    maxRedemptions: row.maxRedemptions,
    maxRedemptionsPerMember: row.maxRedemptionsPerMember,
    status: row.status,
    createdAt: row.createdAt,
  });
  return coupon.success ? ok({ coupon: coupon.data, position: position.data }) : err(unreadable(row.id));
};

export const listShopCoupons = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCouponReadDeps,
): Promise<Result<{ coupons: ShopCoupon[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'coupon:catalog:read');
  if (!tenant.ok) return tenant;
  const query = shopCouponListQuerySchema.safeParse(input);
  if (!query.success) return err(validation('Invalid coupons list query', query.error.flatten()));
  const status = query.data.status ?? null;
  const binding = cursorBinding(deps, tenant.value, status);
  const limit = query.data.limit ?? SHOP_COURSE_CATALOG_LIMITS.defaultPageSize;
  const after = query.data.cursor === undefined ? null : decodeShopCourseCatalogCursor(query.data.cursor, 'coupons', binding);
  if (query.data.cursor !== undefined && after === null) {
    return err(validation('Invalid coupons cursor: it is malformed or belongs to another list, workspace or status filter'));
  }
  const rows = await deps.shopCouponCatalog.listCoupons(tenant.value, { after, limit: limit + 1, status });
  const answerable = rows.slice(0, limit);
  const budget = SHOP_COURSE_CATALOG_LIMITS.pageBytes - ENVELOPE_RESERVE_BYTES;
  const coupons: ShopCoupon[] = [];
  let used = 0;
  let last: ShopCourseCatalogPosition | null = null;
  for (const row of answerable) {
    if (coupons.length > 0 && used >= budget) break;
    const next = projected(row);
    if (!next.ok) return next;
    const bytes = byteLength(next.value.coupon) + (coupons.length === 0 ? 0 : 1);
    if (coupons.length > 0 && used + bytes > budget) break;
    coupons.push(next.value.coupon);
    used += bytes;
    last = next.value.position;
  }
  const nextCursor = coupons.length < rows.length && last !== null ? encodeShopCourseCatalogCursor('coupons', binding, last) : null;
  return ok({ coupons, nextCursor });
};

export const getShopCoupon = async (
  ctx: Ctx,
  id: string,
  deps: ShopCouponReadDeps,
): Promise<Result<{ coupon: ShopCoupon }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'coupon:catalog:read');
  if (!tenant.ok) return tenant;
  const couponId = shopCourseCatalogIdSchema.safeParse(id);
  if (!couponId.success) return err(validation('Invalid coupon id', couponId.error.flatten()));
  const row = await deps.shopCouponCatalog.findCoupon(tenant.value, couponId.data);
  if (row === null) return err(notFound('Coupon not found'));
  const coupon = projected(row);
  return coupon.ok ? ok({ coupon: coupon.value.coupon }) : coupon;
};
