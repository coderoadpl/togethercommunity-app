import type { ShopCourseCatalogPosition } from '#core/domain/index.js';

export interface ShopCourseCatalogPage {
  after: ShopCourseCatalogPosition | null;
  limit: number;
}

export interface ShopCourseCatalogAttachedModule {
  id: string;
  courseIds: string[];
  createdAt: string;
}

export interface StoredShopCourse {
  id: string;
  name: string;
  publiclyVisible: boolean;
  archived: boolean;
  createdAt: string;
  storedModuleOrder: unknown;
  attachedModules: ShopCourseCatalogAttachedModule[];
}

export interface StoredShopModule {
  id: string;
  title: string;
  prefix: string | null;
  storedCourseIds: unknown;
  storedChapters: unknown;
  createdAt: string;
}

export interface StoredShopLesson {
  id: string;
  name: string;
  isPreview: boolean;
  durationMinutes: number | null;
  createdAt: string;
  storedBlockTypes: unknown;
  attachmentCount: number;
}

export interface ShopCourseCatalogReader {
  listCoursePositions(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogPosition[]>;
  findCourse(tenantId: string, id: string): Promise<StoredShopCourse | null>;
  listModulePositions(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogPosition[]>;
  findModule(tenantId: string, id: string): Promise<StoredShopModule | null>;
  listLessonPositions(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogPosition[]>;
  findLesson(tenantId: string, id: string): Promise<StoredShopLesson | null>;
  existingCourseIds(tenantId: string, ids: readonly string[]): Promise<string[]>;
  existingLessonIds(tenantId: string, ids: readonly string[]): Promise<string[]>;
}
