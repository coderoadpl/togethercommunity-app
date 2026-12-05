import { z } from 'zod';

export const SHOP_COURSE_CATALOG_LIMITS = {
  defaultPageSize: 50,
  maxPageSize: 100,
  pageBytes: 1_048_576,
  cursorMaxLength: 4096,
  idMaxLength: 200,
} as const;

const SHOP_LESSON_BLOCK_TYPES = ['video', 'embed', 'pdf', 'link', 'html'] as const;

const shopLessonBlockTypeSchema = z.enum(SHOP_LESSON_BLOCK_TYPES);

export const shopCourseSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  publiclyVisible: z.boolean(),
  archived: z.boolean(),
  createdAt: z.string(),
  moduleIds: z.array(z.string().min(1)),
}).strict();

export type ShopCourse = z.output<typeof shopCourseSchema>;

const shopModuleChapterSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  lessonIds: z.array(z.string().min(1)),
}).strict();

export const shopModuleSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  prefix: z.string().nullable(),
  name: z.string(),
  courseIds: z.array(z.string().min(1)),
  chapters: z.array(shopModuleChapterSchema),
  createdAt: z.string(),
}).strict();

export type ShopModule = z.output<typeof shopModuleSchema>;

export const shopLessonSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isPreview: z.boolean(),
  durationMinutes: z.number().int().positive().nullable(),
  createdAt: z.string(),
  blocks: z.array(shopLessonBlockTypeSchema),
  attachmentCount: z.number().int().nonnegative(),
}).strict();

export type ShopLesson = z.output<typeof shopLessonSchema>;

const SHOP_COURSE_CATALOG_LISTS = ['courses', 'modules', 'lessons', 'coupons'] as const;

export type ShopCourseCatalogList = (typeof SHOP_COURSE_CATALOG_LISTS)[number];

export const shopCourseCatalogListQuerySchema = z.object({
  cursor: z.string().min(1).max(SHOP_COURSE_CATALOG_LIMITS.cursorMaxLength).optional(),
  limit: z.coerce.number().int().min(1).max(SHOP_COURSE_CATALOG_LIMITS.maxPageSize).optional(),
}).strict();

export type ShopCourseCatalogListQuery = z.input<typeof shopCourseCatalogListQuerySchema>;

const UNPAIRED_SURROGATE_PATTERN = /\p{Cs}/u;

export const shopCourseCatalogIdSchema = z
  .string()
  .min(1)
  .max(SHOP_COURSE_CATALOG_LIMITS.idMaxLength)
  .refine((id) => !id.includes('\u0000'), 'An id holds no NUL character')
  .refine((id) => !UNPAIRED_SURROGATE_PATTERN.test(id), 'An id is well-formed Unicode');

const CANONICAL_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;

const isCanonicalInstant = (value: string): boolean => {
  if (!CANONICAL_INSTANT_PATTERN.test(value) || value.startsWith('0000')) return false;
  const milliseconds = Date.parse(`${value.slice(0, 23)}Z`);
  return !Number.isNaN(milliseconds) && new Date(milliseconds).toISOString().slice(0, 23) === value.slice(0, 23);
};

export interface ShopCourseCatalogPosition {
  instant: string;
  id: string;
}

export const shopCourseCatalogPositionSchema = z.object({
  instant: z.string().refine(isCanonicalInstant),
  id: shopCourseCatalogIdSchema,
});

const storedCursorSchema = z.object({
  l: z.enum(SHOP_COURSE_CATALOG_LISTS),
  w: z.string().min(1),
  c: shopCourseCatalogPositionSchema.shape.instant,
  i: shopCourseCatalogPositionSchema.shape.id,
}).strict();

const base64UrlPattern = /^[A-Za-z0-9_-]+$/u;

const toBase64Url = (text: string): string =>
  btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');

const fromBase64Url = (encoded: string): string | null => {
  if (!base64UrlPattern.test(encoded)) return null;
  try {
    const binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  } catch {
    return null;
  }
};

export const encodeShopCourseCatalogCursor = (
  list: ShopCourseCatalogList,
  binding: string,
  position: ShopCourseCatalogPosition,
): string => toBase64Url(JSON.stringify({ l: list, w: binding, c: position.instant, i: position.id }));

export const decodeShopCourseCatalogCursor = (
  cursor: string,
  list: ShopCourseCatalogList,
  binding: string,
): ShopCourseCatalogPosition | null => {
  const text = fromBase64Url(cursor);
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = storedCursorSchema.safeParse(raw);
  if (!parsed.success || parsed.data.l !== list || parsed.data.w !== binding) return null;
  return { instant: parsed.data.c, id: parsed.data.i };
};

export const storedShopModuleChaptersSchema = z.array(z.object({
  id: z.string().min(1),
  name: z.string(),
  contents: z.array(z.object({ lessonId: z.string().min(1) })),
}));

export const storedShopCatalogIdsSchema = z.array(z.string().min(1));

export const shopCoursesPageSchema = z.object({
  courses: z.array(shopCourseSchema),
  nextCursor: z.string().nullable(),
}).strict();

export const shopCourseAnswerSchema = z.object({ course: shopCourseSchema }).strict();

export const shopModulesPageSchema = z.object({
  modules: z.array(shopModuleSchema),
  nextCursor: z.string().nullable(),
}).strict();

export const shopLessonsPageSchema = z.object({
  lessons: z.array(shopLessonSchema),
  nextCursor: z.string().nullable(),
}).strict();

export const shopLessonAnswerSchema = z.object({ lesson: shopLessonSchema }).strict();
