import type { ShopCourseCatalogPosition } from '#core/domain/index.js';

export interface ShopCourseCatalogPage {
  after: ShopCourseCatalogPosition | null;
  limit: number;
}

export interface ShopCourseCatalogModuleRef {
  id: string;
  courseIds: string[];
  createdAt: string;
}

export interface ShopCourseCatalogCourseRow {
  id: string;
  name: string;
  description: string;
  publiclyVisible: boolean;
  archived: boolean;
  createdAt: string;
  moduleOrder: string[];
  modules: ShopCourseCatalogModuleRef[];
}

export interface ShopCourseCatalogChapterRow {
  id: string;
  name: string;
  lessonIds: string[];
}

export interface ShopCourseCatalogModuleRow {
  id: string;
  title: string;
  prefix: string | null;
  courseIds: string[];
  chapters: ShopCourseCatalogChapterRow[];
  createdAt: string;
}

export interface ShopCourseCatalogLessonRow {
  id: string;
  name: string;
  isPreview: boolean;
  durationMinutes: number | null;
  createdAt: string;
  blocks: string[];
  attachmentCount: number;
}

/**
 * Every row and every id inside a row belongs to the workspace; a list reads only the rows of its page, and a
 * lesson's stored blocks only to name their types.
 */
export interface ShopCourseCatalogReader {
  listCourses(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogCourseRow[]>;
  findCourse(tenantId: string, id: string): Promise<ShopCourseCatalogCourseRow | null>;
  listModules(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogModuleRow[]>;
  listLessons(tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogLessonRow[]>;
  findLesson(tenantId: string, id: string): Promise<ShopCourseCatalogLessonRow | null>;
}
