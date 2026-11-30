import type { ShopCouponStatus, ShopCourseCatalogPosition } from '#core/domain/index.js';

export interface ShopCouponCatalogPage {
  after: ShopCourseCatalogPosition | null;
  limit: number;
  status: ShopCouponStatus | null;
}

export interface StoredShopCoupon {
  id: string;
  code: string;
  kind: string;
  value: number;
  currency: string | null;
  storedScope: unknown;
  appliesTo: string;
  recurringDuration: string;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxRedemptionsPerMember: number | null;
  status: string;
  createdAt: string;
  instant: string | null;
}

export interface ShopCouponCatalogReader {
  listCoupons(tenantId: string, page: ShopCouponCatalogPage): Promise<StoredShopCoupon[]>;
  findCoupon(tenantId: string, id: string): Promise<StoredShopCoupon | null>;
}
