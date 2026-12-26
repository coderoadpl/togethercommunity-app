import { z } from 'zod';

const requiredNameSchema = z.string().trim().min(1);

const chapterContentSchema = z
  .object({
    id: z.string().min(1),
    name: requiredNameSchema,
    lessonId: z.string().min(1),
  })
  .strict();

export const chapterSchema = z
  .object({
    id: z.string().min(1),
    name: requiredNameSchema,
    contents: z.array(chapterContentSchema),
  })
  .strict();

export type Chapter = z.infer<typeof chapterSchema>;

const videoLessonBlockSchema = z
  .object({
    type: z.literal('video'),
    storageKey: z.string().min(1),
    streamVideoId: z.string().min(1),
    streamLibraryId: z.string().min(1).optional(),
    streamCollectionId: z.string().min(1).optional(),
  })
  .strict();

type VideoEmbedProvider = 'youtube' | 'vimeo' | 'bunny';

export const VIDEO_EMBED_URL_MESSAGE = {
  url: 'Must be an absolute http(s) video or embed URL',
  unsupportedHost: 'Must be a YouTube, Vimeo or Bunny Stream URL',
  youtube: 'Must be a YouTube watch, youtu.be, Shorts, live or embed URL with an 11-character video id',
  vimeo: 'Must be a Vimeo video, channel, group or player URL with a numeric video id',
  bunny: 'Must be a Bunny Stream embed URL with a numeric library id and a video GUID',
} as const;

export type VideoEmbedUrlInspection =
  | { kind: 'supported'; provider: VideoEmbedProvider; embedUrl: string }
  | { kind: 'invalid-provider'; provider: VideoEmbedProvider }
  | { kind: 'unsupported' }
  | { kind: 'invalid-url' };

const youtubeHosts = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const vimeoHosts = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
const BUNNY_EMBED_HOST = 'iframe.mediadelivery.net';
const bunnyHosts = new Set([BUNNY_EMBED_HOST]);
const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const vimeoVideoIdSchema = z.string().regex(/^\d+$/);
const vimeoPrivacyHashSchema = z.string().regex(/^[A-Fa-f0-9]{6,16}$/);
const bunnyLibraryIdSchema = z.string().regex(/^\d+$/);
const bunnyVideoIdSchema = z
  .string()
  .regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i);

const youtubeVideoId = (url: URL): string | null => {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (url.hostname === 'youtu.be') return segments.length === 1 ? segments[0] ?? null : null;
  if (segments.length === 0) return null;
  if (segments[0] === 'watch') return segments.length === 1 ? url.searchParams.get('v') : null;
  if (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') {
    const videoId = segments.length === 2 ? segments[1] ?? null : null;
    return videoId === 'videoseries' ? null : videoId;
  }
  return null;
};

const inspectYoutubeUrl = (url: URL): VideoEmbedUrlInspection => {
  const videoId = youtubeVideoId(url);
  if (!youtubeVideoIdSchema.safeParse(videoId).success) {
    return { kind: 'invalid-provider', provider: 'youtube' };
  }
  return {
    kind: 'supported',
    provider: 'youtube',
    embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
  };
};

const inspectVimeoUrl = (url: URL): VideoEmbedUrlInspection => {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const playerUrl = url.hostname === 'player.vimeo.com';
  const channelUrl = segments[0] === 'channels' && segments.length === 3;
  const groupUrl = segments[0] === 'groups' && segments[2] === 'videos' && segments.length === 4;
  const videoId = playerUrl
    ? segments[0] === 'video' && segments.length === 2
      ? segments[1]
      : undefined
    : channelUrl
      ? segments[2]
      : groupUrl
        ? segments[3]
        : segments.length === 1 || segments.length === 2
          ? segments[0]
          : undefined;
  const pathPrivacyHash = !playerUrl && segments.length === 2 ? segments[1] : undefined;
  const privacyHash = url.searchParams.get('h') ?? pathPrivacyHash;
  const validPrivacyHash =
    privacyHash === null || privacyHash === undefined || vimeoPrivacyHashSchema.safeParse(privacyHash).success;
  if (!vimeoVideoIdSchema.safeParse(videoId).success || !validPrivacyHash) {
    return { kind: 'invalid-provider', provider: 'vimeo' };
  }
  const embedUrl = new URL(`https://player.vimeo.com/video/${videoId}`);
  if (privacyHash !== null && privacyHash !== undefined) embedUrl.searchParams.set('h', privacyHash);
  return { kind: 'supported', provider: 'vimeo', embedUrl: embedUrl.toString() };
};

/** Bunny bills streamed bytes from the moment the iframe mounts, so playback stays opt-in. */
export const withVideoAutoplay = (embedUrl: string, autoplay: boolean): string => {
  const parsed = z.string().url().safeParse(embedUrl);
  if (!parsed.success) return embedUrl;
  const url = new URL(parsed.data);
  if (url.hostname.toLowerCase() !== BUNNY_EMBED_HOST) return embedUrl;
  url.searchParams.set('autoplay', String(autoplay));
  url.searchParams.set('preload', String(autoplay));
  return url.toString();
};

export const bunnyEmbedUrl = (libraryId: string, videoId: string): URL => {
  const url = new URL(`https://${BUNNY_EMBED_HOST}/embed/${libraryId}/${videoId}`);
  url.searchParams.set('autoplay', 'false');
  url.searchParams.set('preload', 'false');
  return url;
};

/** Bunny signs playback with `token`/`expires` query parameters, so the query survives normalization. */
const inspectBunnyUrl = (url: URL): VideoEmbedUrlInspection => {
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const [prefix, libraryId, videoId] = segments;
  if (
    segments.length !== 3
    || prefix !== 'embed'
    || !bunnyLibraryIdSchema.safeParse(libraryId).success
    || !bunnyVideoIdSchema.safeParse(videoId).success
  ) {
    return { kind: 'invalid-provider', provider: 'bunny' };
  }
  const embedUrl = new URL(`https://${BUNNY_EMBED_HOST}/embed/${libraryId}/${videoId}`);
  embedUrl.search = url.search;
  return { kind: 'supported', provider: 'bunny', embedUrl: embedUrl.toString() };
};

/**
 * `z.string().url()` accepts every parseable scheme, including `javascript:`,
 * and embed URLs land in an iframe `src` — so schemes are pinned to http(s).
 */
export const inspectVideoEmbedUrl = (value: string): VideoEmbedUrlInspection => {
  const parsed = z.string().url().safeParse(value);
  if (!parsed.success) return { kind: 'invalid-url' };
  const url = new URL(parsed.data);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { kind: 'invalid-url' };
  const hostname = url.hostname.toLowerCase();
  if (youtubeHosts.has(hostname)) return inspectYoutubeUrl(url);
  if (vimeoHosts.has(hostname)) return inspectVimeoUrl(url);
  if (bunnyHosts.has(hostname)) return inspectBunnyUrl(url);
  return { kind: 'unsupported' };
};

const videoEmbedUrlSchema = z.string().url().transform((value, ctx) => {
  const inspection = inspectVideoEmbedUrl(value);
  if (inspection.kind === 'supported') return inspection.embedUrl;
  if (inspection.kind === 'unsupported') return value;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message:
      inspection.kind === 'invalid-url'
        ? VIDEO_EMBED_URL_MESSAGE.url
        : VIDEO_EMBED_URL_MESSAGE[inspection.provider],
  });
  return z.NEVER;
});

const embedLessonBlockSchema = z
  .object({
    type: z.literal('embed'),
    embedUrl: videoEmbedUrlSchema,
    collapsed: z.boolean().optional(),
  })
  .strict();

export const DOCUMENT_URL_MESSAGE =
  'Must be an absolute http(s) URL or a same-origin path starting with "/"';

const absoluteHttpUrlSchema = z.string().url().regex(/^https?:\/\//iu);

/** Browsers normalize `\` to `/` in http(s) URLs, so a path holding one can resolve cross-origin. */
const sameOriginPathPattern = /^\/(?![/\\])[^\s\\]+$/u;

const documentUrlSchema = z
  .string()
  .trim()
  .refine(
    (value) => absoluteHttpUrlSchema.safeParse(value).success || sameOriginPathPattern.test(value),
    DOCUMENT_URL_MESSAGE,
  );

const pdfLessonBlockSchema = z
  .object({
    type: z.literal('pdf'),
    pdfUrl: documentUrlSchema,
    name: z.string().min(1).optional(),
  })
  .strict();

const linkLessonBlockSchema = z
  .object({
    type: z.literal('link'),
    url: z
      .string()
      .trim()
      .url()
      .regex(/^(?:https?:\/\/|mailto:)/iu, 'Link URL must use HTTP, HTTPS or mailto'),
    description: z.string().min(1).optional(),
  })
  .strict();

const htmlLessonBlockSchema = z
  .object({
    type: z.literal('html'),
    html: z.string().min(1),
  })
  .strict();

export const lessonBlockSchema = z.discriminatedUnion('type', [
  videoLessonBlockSchema,
  embedLessonBlockSchema,
  pdfLessonBlockSchema,
  linkLessonBlockSchema,
  htmlLessonBlockSchema,
]);

export type LessonBlock = z.infer<typeof lessonBlockSchema>;

const salesUrlSchema = z.string().trim().url().regex(/^https:\/\//iu, 'Sales URL must use HTTPS');

export const archiveCourseInputSchema = z.object({ courseId: z.string().min(1) });

export const restoreCourseInputSchema = z.object({ courseId: z.string().min(1) });

export const courseSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: requiredNameSchema,
  description: z.string(),
  imageUrl: z.union([z.string().url(), z.string().regex(/^\/\S+$/)]).nullable(),
  salesUrl: salesUrlSchema.nullable().optional(),
  moduleOrder: z.array(z.string()),
  publiclyVisible: z.boolean().default(false),
  archivedAt: z.string().datetime().nullable().optional(),
  legacyId: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export type Course = z.infer<typeof courseSchema>;

export const computeCourseModuleName = (prefix: string | null, title: string): string =>
  prefix && prefix.trim().length > 0 ? `${prefix} - ${title}` : title;

export const courseModuleSchema = z
  .object({
    id: z.string(),
    tenantId: z.string(),
    courseIds: z.array(z.string()),
    title: requiredNameSchema,
    prefix: z.string().nullable(),
    name: requiredNameSchema,
    chapters: z.array(chapterSchema),
    legacyId: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .refine((module) => module.name === computeCourseModuleName(module.prefix, module.title), {
    message: 'Module name must be computed from prefix and title',
    path: ['name'],
  });

export type CourseModule = z.infer<typeof courseModuleSchema>;

const lessonDurationSchema = z.number().int().positive();

export const courseLessonSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: requiredNameSchema,
  isPreview: z.boolean().default(false),
  contents: z.array(lessonBlockSchema),
  durationMinutes: lessonDurationSchema.optional(),
  legacyId: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export type CourseLesson = z.infer<typeof courseLessonSchema>;

export type CourseLessonOutline = Omit<CourseLesson, 'contents'>;

const playableVideoLessonBlockSchema = videoLessonBlockSchema.extend({
  embedUrl: z.string().url().optional(),
});

const playableLessonBlockSchema = z.discriminatedUnion('type', [
  playableVideoLessonBlockSchema,
  embedLessonBlockSchema,
  pdfLessonBlockSchema,
  linkLessonBlockSchema,
  htmlLessonBlockSchema,
]);

export type PlayableLessonBlock = z.infer<typeof playableLessonBlockSchema>;

export const playableCourseLessonSchema = courseLessonSchema.extend({
  contents: z.array(playableLessonBlockSchema),
});

export type PlayableCourseLesson = z.infer<typeof playableCourseLessonSchema>;

export const memberCourseProgressSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  memberId: z.string(),
  courseId: z.string(),
  lastViewedLessonId: z.string().optional(),
  lastViewedModuleId: z.string().optional(),
  lastViewedChapterId: z.string().optional(),
  completedLessonIds: z.array(z.string()),
  updatedAt: z.string().datetime(),
});

export type MemberCourseProgress = z.infer<typeof memberCourseProgressSchema>;

const memberCourseLearningSummarySchema = z.object({
  courseId: z.string(),
  courseName: z.string(),
  completedLessonCount: z.number().int().nonnegative(),
  accessibleLessonCount: z.number().int().nonnegative(),
  lastActivityAt: z.string().datetime().nullable(),
  latestCompletedLesson: z.object({ lessonId: z.string(), name: z.string() }).nullable(),
});

export type MemberCourseLearningSummary = z.infer<typeof memberCourseLearningSummarySchema>;

export const memberLearningSummarySchema = z.object({
  lastActivityAt: z.string().datetime().nullable(),
  courses: z.array(memberCourseLearningSummarySchema),
});

export type MemberLearningSummary = z.infer<typeof memberLearningSummarySchema>;

const accessStatusSchema = z.enum([
  'not-accessible',
  'partially-accessible',
  'fully-accessible',
]);

export type AccessStatus = z.infer<typeof accessStatusSchema>;

const completionStatusSchema = z.enum([
  'not-completed',
  'partially-completed',
  'fully-completed',
]);

export type CompletionStatus = z.infer<typeof completionStatusSchema>;

const courseStructureLessonSchema = z.object({
  contentId: z.string(),
  lessonId: z.string(),
  name: z.string(),
  accessStatus: accessStatusSchema,
  completionStatus: completionStatusSchema,
  durationMinutes: lessonDurationSchema.optional(),
  unlockProductId: z.string().optional(),
  isPreview: z.boolean().optional(),
});

export type CourseStructureLesson = z.infer<typeof courseStructureLessonSchema>;

const lessonCountSchema = z.number().int().nonnegative();

export const previewLessonCounts = (lessons: readonly Pick<CourseStructureLesson, 'lessonId' | 'isPreview'>[]) => ({
  lessonCount: lessons.length,
  previewLessonCount: lessons.filter((lesson) => lesson.isPreview === true).length,
});

const courseStructureChapterSchema = z.object({
  id: z.string(),
  name: z.string(),
  accessStatus: accessStatusSchema,
  completionStatus: completionStatusSchema,
  lessonCount: lessonCountSchema.optional(),
  previewLessonCount: lessonCountSchema.optional(),
  lessons: z.array(courseStructureLessonSchema),
});

export type CourseStructureChapter = z.infer<typeof courseStructureChapterSchema>;

const courseStructureModuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  accessStatus: accessStatusSchema,
  completionStatus: completionStatusSchema,
  lessonCount: lessonCountSchema.optional(),
  previewLessonCount: lessonCountSchema.optional(),
  chapters: z.array(courseStructureChapterSchema),
});

export type CourseStructureModule = z.infer<typeof courseStructureModuleSchema>;

const completeLessonCounts = <T extends { lessonCount?: number | undefined; previewLessonCount?: number | undefined }>(row: T, lessons: readonly CourseStructureLesson[]) => ({
  ...row,
  lessonCount: row.lessonCount ?? lessons.length,
  previewLessonCount: row.previewLessonCount ?? (lessons.every((lesson) => lesson.isPreview !== undefined) ? previewLessonCounts(lessons).previewLessonCount : undefined),
});

export const courseStructureWithAccessSchema = z.object({
  offer: z.object({
    description: z.string(),
    imageUrl: courseSchema.shape.imageUrl,
    salesUrl: salesUrlSchema.nullable(),
    supportUrl: z.string().url().nullable(),
    product: z.object({
      id: z.string(),
      priceCents: z.number().int().nonnegative(),
      currency: z.string(),
      interval: z.enum(['month', 'year']).nullable(),
    }).nullable(),
  }).optional(),
  courseId: z.string(),
  name: z.string(),
  accessStatus: accessStatusSchema,
  completionStatus: completionStatusSchema,
  modules: z.array(courseStructureModuleSchema),
}).transform((structure) => structure.offer === undefined ? {
  ...structure,
  modules: structure.modules.map((module) => completeLessonCounts({
    ...module,
    chapters: module.chapters.map((chapter) => completeLessonCounts(chapter, chapter.lessons)),
  }, module.chapters.flatMap((chapter) => chapter.lessons))),
} : structure);

export type CourseStructureWithAccess = z.infer<typeof courseStructureWithAccessSchema>;

export const nextLessonSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .nullable();

export type NextLesson = z.infer<typeof nextLessonSchema>;

const courseResumeSchema = z.object({
  target: nextLessonSchema,
  firstIncomplete: nextLessonSchema,
  isReview: z.boolean(),
});

export type CourseResume = z.infer<typeof courseResumeSchema>;

export const progressViewSchema = z.object({
  resume: courseResumeSchema.optional(),
  courseId: z.string(),
  completedLessonIds: z.array(z.string()),
  lastViewedLessonId: z.string().optional(),
  lastViewedModuleId: z.string().optional(),
  lastViewedChapterId: z.string().optional(),
});

export type ProgressView = z.infer<typeof progressViewSchema>;

export const updateLastViewedInputSchema = z.object({
  courseId: z.string().min(1),
  lessonId: z.string().min(1).optional(),
  moduleId: z.string().min(1).optional(),
  chapterId: z.string().min(1).optional(),
});

export type UpdateLastViewedInput = z.input<typeof updateLastViewedInputSchema>;

export const newCourseSchema = z.object({
  salesUrl: salesUrlSchema.nullable().optional(),
  name: requiredNameSchema,
  description: z.string().default(''),
  imageUrl: z.union([z.string().url(), z.string().regex(/^\/\S+$/)]).nullable().default(null),
  publiclyVisible: z.boolean().default(false),
  legacyId: z.string().nullable().default(null),
});

export const updateCourseInputSchema = z.object({
  salesUrl: salesUrlSchema.nullable().optional(),
  id: z.string().min(1),
  name: requiredNameSchema.optional(),
  description: z.string().optional(),
  imageUrl: z.union([z.string().url(), z.string().regex(/^\/\S+$/)]).nullable().optional(),
  moduleOrder: z.array(z.string().min(1)).optional(),
  publiclyVisible: z.boolean().optional(),
});

export const newCourseModuleSchema = z.object({
  courseIds: z.array(z.string().min(1)).default([]),
  title: requiredNameSchema,
  prefix: z.string().nullable().default(null),
  chapters: z.array(chapterSchema).default([]),
  legacyId: z.string().nullable().default(null),
});

export const updateCourseModuleInputSchema = z.object({
  id: z.string().min(1),
  title: requiredNameSchema.optional(),
  prefix: z.string().nullable().optional(),
  chapters: z.array(chapterSchema).optional(),
});

export const newCourseLessonSchema = z.object({
  name: requiredNameSchema,
  isPreview: z.boolean().default(false),
  contents: z.array(lessonBlockSchema).default([]),
  durationMinutes: lessonDurationSchema.optional(),
  legacyId: z.string().nullable().default(null),
});

export const updateCourseLessonInputSchema = z.object({
  id: z.string().min(1),
  name: requiredNameSchema.optional(),
  isPreview: z.boolean().optional(),
  contents: z.array(lessonBlockSchema).optional(),
  durationMinutes: lessonDurationSchema.nullable().optional(),
});

export const attachModuleToCourseInputSchema = z.object({
  courseId: z.string().min(1),
  moduleId: z.string().min(1),
});

export const detachModuleFromCourseInputSchema = z.object({
  courseId: z.string().min(1),
  moduleId: z.string().min(1),
});

export const deleteCourseLessonInputSchema = z.object({
  id: z.string().min(1),
});

const lessonReferenceChapterSchema = z.object({
  moduleId: z.string(),
  moduleName: z.string(),
  chapterId: z.string(),
  chapterName: z.string(),
  contentId: z.string(),
  contentName: z.string(),
});

export type LessonReferenceChapter = z.infer<typeof lessonReferenceChapterSchema>;

const lessonReferenceProductSchema = z.object({
  productId: z.string(),
  productTitle: z.string(),
});

export type LessonReferenceProduct = z.infer<typeof lessonReferenceProductSchema>;

const lessonReferenceCourseSchema = z.object({
  courseId: z.string(),
  courseName: z.string(),
  publiclyVisible: z.boolean(),
});

export type LessonReferenceCourse = z.infer<typeof lessonReferenceCourseSchema>;

export const lessonReferencesSchema = z.object({
  lessonId: z.string(),
  lessonName: z.string(),
  chapters: z.array(lessonReferenceChapterSchema),
  courses: z.array(lessonReferenceCourseSchema),
  products: z.array(lessonReferenceProductSchema),
  progressCount: z.number().int().nonnegative(),
});

export type LessonReferences = z.infer<typeof lessonReferencesSchema>;
