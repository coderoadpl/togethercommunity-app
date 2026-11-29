import type { ShopCourseCatalogPosition } from '#core/domain/index.js';

export interface ShopCourseCatalogPage {
  after: ShopCourseCatalogPosition | null;
  limit: number;
}

export interface StoredShopCourse {
  id: string;
  name: string;
  publiclyVisible: boolean;
  archived: boolean;
  createdAt: string;
  instant: string | null;
  storedModuleOrder: unknown;
}

export interface StoredShopCourseModule {
  id: string;
  instant: string | null;
  storedCourseIds: unknown;
}

export interface StoredShopModule {
  id: string;
  title: string;
  prefix: string | null;
  storedCourseIds: unknown;
  storedChapters: unknown;
  createdAt: string;
  instant: string | null;
}

export interface StoredShopLesson {
  id: string;
  name: string;
  isPreview: boolean;
  durationMinutes: number | null;
  createdAt: string;
  instant: string | null;
  storedBlockTypes: unknown;
  attachmentCount: number;
}

export interface ShopCourseCatalogReader {
  listCourses(tenantId: string, page: ShopCourseCatalogPage): Promise<StoredShopCourse[]>;
  findCourse(tenantId: string, id: string): Promise<StoredShopCourse | null>;
  modulesOfCourses(tenantId: string, courseIds: readonly string[]): Promise<StoredShopCourseModule[]>;
  listModules(tenantId: string, page: ShopCourseCatalogPage): Promise<StoredShopModule[]>;
  listLessons(tenantId: string, page: ShopCourseCatalogPage): Promise<StoredShopLesson[]>;
  findLesson(tenantId: string, id: string): Promise<StoredShopLesson | null>;
  existingCourseIds(tenantId: string, ids: readonly string[]): Promise<string[]>;
  existingLessonIds(tenantId: string, ids: readonly string[]): Promise<string[]>;
}
