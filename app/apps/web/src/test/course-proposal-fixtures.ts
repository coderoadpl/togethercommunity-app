const proposer = {
  keyId: 'shop-key-course-assistant',
  keyName: 'Course assistant',
  keyState: 'active',
  issuerUserId: 'fixture-user-studio-owner',
  issuerEmail: 'creator@together.dev',
  issuerIsVerifiedOwner: true,
  issuerIsFormerTeamMember: false,
} as const;

const undecided = {
  targetPrice: null,
  status: 'pending',
  proposedBy: proposer,
  decidedByUserId: null,
  decidedByEmail: null,
  decidedByIsFormerTeamMember: false,
  decidedAt: null,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
} as const;

export const single = <F extends object>(id: string, createdAt: string, fields: F) => ({
  id,
  groupId: null,
  groupTitle: null,
  groupPosition: null,
  ...undecided,
  createdAt,
  expiresAt: '2026-12-26T09:00:00.000Z',
  ...fields,
});

const newCourseEffect = (name: string) => ({
  exists: { before: false, after: true },
  name: { before: null, after: name },
  description: { before: null, after: '' },
  publiclyVisible: { before: null, after: false },
  archived: { before: null, after: false },
  moduleOrder: { before: null, after: [] },
});

const renameEffect = (before: string, after: string, publiclyVisible: boolean) => ({
  name: { before, after },
  publiclyVisible: { before: publiclyVisible, after: publiclyVisible },
  archived: { before: false, after: false },
});

export const courseCreateProposal = single('proposal-course-create', '2026-11-26T09:00:00.000Z', {
  operation: 'course.create',
  target: { kind: 'course' as const, id: null },
  targetLabel: null,
  input: { name: 'Watercolour basics' },
  effect: newCourseEffect('Watercolour basics'),
});

export const courseRenameProposal = single('proposal-course-rename', '2026-11-26T09:05:00.000Z', {
  operation: 'course.update',
  target: { kind: 'course' as const, id: 'course-studio-drafts' },
  targetLabel: 'Ink drafts',
  input: { id: 'course-studio-drafts', name: 'Ink drawing drafts' },
  effect: renameEffect('Ink drafts', 'Ink drawing drafts', false),
  targetCourse: { publiclyVisible: false, archived: false },
});

export const coursePublicRenameProposal = single('proposal-course-rename-public', '2026-11-26T09:10:00.000Z', {
  operation: 'course.update',
  target: { kind: 'course' as const, id: 'course-studio-sketching' },
  targetLabel: 'Sketching from life',
  input: { id: 'course-studio-sketching', name: 'Sketching from life, second edition' },
  effect: renameEffect('Sketching from life', 'Sketching from life, second edition', true),
  targetCourse: { publiclyVisible: true, archived: false },
});

export const COURSE_GROUP_ID = 'proposal-group-ink-course';

const GROUP_TITLE = 'Launch the ink course';

const createdCourse = '$proposal:proposal-ink-course';

const groupItem = <F extends object>(position: number, id: string, createdAt: string, fields: F) => ({
  id,
  groupId: COURSE_GROUP_ID,
  groupTitle: GROUP_TITLE,
  groupPosition: position,
  ...undecided,
  createdAt,
  expiresAt: '2026-12-27T10:00:00.000Z',
  ...fields,
});

export const courseGroupProposals = [
  groupItem(1, 'proposal-ink-course', '2026-11-27T10:00:00.000Z', {
    operation: 'course.create',
    target: { kind: 'course' as const, id: null },
    targetLabel: null,
    input: { name: 'Ink and wash' },
    effect: newCourseEffect('Ink and wash'),
  }),
  groupItem(2, 'proposal-ink-course-pack', '2026-11-27T10:00:05.000Z', {
    operation: 'product.create',
    target: { kind: 'product' as const, id: null },
    targetLabel: null,
    input: {
      title: 'Ink and wash pack', slug: 'ink-and-wash-pack', type: 'digital_download', priceCents: 5900, currency: 'PLN',
      accessItems: [{ level: 'course', courseId: createdCourse }],
    },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Ink and wash pack' },
      slug: { before: null, after: 'ink-and-wash-pack' },
      type: { before: null, after: 'digital_download' },
      priceCents: { before: null, after: 5900 },
      currency: { before: null, after: 'PLN' },
      published: { before: null, after: false },
      accessItems: { before: null, after: [{ level: 'course', courseId: createdCourse }] },
    },
  }),
];

export const RENAMED_COURSE_GROUP_ID = 'proposal-group-renamed-ink-course';

const renamedGroupItem = <F extends object>(position: number, id: string, fields: F) => ({
  ...groupItem(position, id, `2026-11-28T10:00:0${String(position)}.000Z`, fields),
  groupId: RENAMED_COURSE_GROUP_ID,
  groupTitle: 'Launch the renamed ink course',
});

const renamedCourse = '$proposal:proposal-renamed-course';

export const renamedCourseGroupProposals = [
  renamedGroupItem(1, 'proposal-renamed-course', {
    operation: 'course.create',
    target: { kind: 'course' as const, id: null },
    targetLabel: null,
    input: { name: 'Ink and wash' },
    effect: newCourseEffect('Ink and wash'),
  }),
  renamedGroupItem(2, 'proposal-renamed-course-draft', {
    operation: 'course.update',
    target: { kind: 'course' as const, id: renamedCourse },
    targetLabel: null,
    input: { id: renamedCourse, name: 'Ink and wash, draft' },
    effect: renameEffect('Ink and wash', 'Ink and wash, draft', false),
  }),
  renamedGroupItem(3, 'proposal-renamed-course-final', {
    operation: 'course.update',
    target: { kind: 'course' as const, id: renamedCourse },
    targetLabel: null,
    input: { id: renamedCourse, name: 'Ink and wash, final' },
    effect: renameEffect('Ink and wash, draft', 'Ink and wash, final', false),
  }),
  renamedGroupItem(4, 'proposal-renamed-course-pack', {
    operation: 'product.create',
    target: { kind: 'product' as const, id: null },
    targetLabel: null,
    input: {
      title: 'Ink and wash pack', slug: 'renamed-ink-pack', type: 'digital_download', priceCents: 5900, currency: 'PLN',
      accessItems: [{ level: 'course', courseId: renamedCourse }],
    },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Ink and wash pack' },
      slug: { before: null, after: 'renamed-ink-pack' },
      type: { before: null, after: 'digital_download' },
      priceCents: { before: null, after: 5900 },
      currency: { before: null, after: 'PLN' },
      published: { before: null, after: false },
      accessItems: { before: null, after: [{ level: 'course', courseId: renamedCourse }] },
    },
  }),
];

export const renamedCourseChangeProposalGroup = {
  id: RENAMED_COURSE_GROUP_ID,
  title: 'Launch the renamed ink course',
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-28T09:59:00.000Z',
  expiresAt: '2026-12-27T10:00:00.000Z',
  items: renamedCourseGroupProposals.map((item) => ({
    ...item,
    events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
  })),
};

export const courseChangeProposalGroup = {
  id: COURSE_GROUP_ID,
  title: GROUP_TITLE,
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-27T09:59:00.000Z',
  expiresAt: '2026-12-27T10:00:00.000Z',
  items: courseGroupProposals.map((item) => ({
    ...item,
    events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
  })),
};

export const pendingCourseChangeProposals = [
  ...courseGroupProposals.toReversed(),
  courseCreateProposal,
  courseRenameProposal,
  coursePublicRenameProposal,
];

export const LIVE_RENAME_GROUP_ID = 'proposal-group-live-sketching';

const liveCourse = 'course-studio-sketching';

const liveReach = { publiclyVisible: true, archived: false };

const liveRenameItem = <F extends object>(position: number, id: string, fields: F) => ({
  ...groupItem(position, id, `2026-11-28T11:00:0${String(position)}.000Z`, fields),
  groupId: LIVE_RENAME_GROUP_ID,
  groupTitle: 'Rename the sketching course',
});

const liveGrant = [{ level: 'course', courseId: liveCourse }];

const liveAccessLabels = { courses: [{ id: liveCourse, title: 'Sketching from life' }], modules: [], lessons: [] };

export const liveRenameGroupProposals = [
  liveRenameItem(1, 'proposal-live-sketching-draft', {
    operation: 'course.update',
    target: { kind: 'course' as const, id: liveCourse },
    targetLabel: 'Sketching from life',
    input: { id: liveCourse, name: 'Sketching, draft' },
    effect: renameEffect('Sketching from life', 'Sketching, draft', true),
    targetCourse: liveReach,
  }),
  liveRenameItem(2, 'proposal-live-sketching-final', {
    operation: 'course.update',
    target: { kind: 'course' as const, id: liveCourse },
    targetLabel: 'Sketching from life',
    input: { id: liveCourse, name: 'Sketching, final' },
    effect: renameEffect('Sketching, draft', 'Sketching, final', true),
    targetCourse: liveReach,
  }),
  liveRenameItem(3, 'proposal-live-sketching-access', {
    operation: 'product.set-access',
    target: { kind: 'product' as const, id: 'product-studio-sketchbook' },
    targetLabel: 'Sketchbook',
    input: { id: 'product-studio-sketchbook', accessItems: liveGrant },
    effect: { accessItems: { before: [], after: liveGrant } },
    accessLabels: liveAccessLabels,
  }),
  liveRenameItem(4, 'proposal-live-sketching-pack', {
    operation: 'product.create',
    target: { kind: 'product' as const, id: null },
    targetLabel: null,
    input: { title: 'Sketching pack', slug: 'sketching-pack', type: 'digital_download', priceCents: 3900, currency: 'PLN', accessItems: liveGrant },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Sketching pack' },
      slug: { before: null, after: 'sketching-pack' },
      type: { before: null, after: 'digital_download' },
      priceCents: { before: null, after: 3900 },
      currency: { before: null, after: 'PLN' },
      published: { before: null, after: false },
      accessItems: { before: null, after: liveGrant },
    },
  }),
];

export const liveRenameChangeProposalGroup = {
  id: LIVE_RENAME_GROUP_ID,
  title: 'Rename the sketching course',
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-28T10:59:00.000Z',
  expiresAt: '2026-12-27T10:00:00.000Z',
  items: liveRenameGroupProposals.map((item) => ({
    ...item,
    events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
  })),
};

export const courseRenameMovedProposal = single('proposal-course-rename-moved', '2026-11-26T09:15:00.000Z', {
  operation: 'course.update',
  target: { kind: 'course' as const, id: 'course-studio-sketching' },
  targetLabel: 'Sketching from life',
  input: { id: 'course-studio-sketching', name: 'Sketching from life, archived' },
  effect: renameEffect('Sketching from life', 'Sketching from life, archived', true),
  targetCourse: { publiclyVisible: true, archived: true },
});

const keep = <T>(value: T) => ({ before: value, after: value });

const flag = (before: boolean, after: boolean) => ({ before, after });

const MODULE_TITLES: Readonly<Partial<Record<string, string>>> = {
  'module-studio-lines': 'First lines',
  'module-studio-wash': 'Washes',
};

const LESSON_TITLES: Readonly<Partial<Record<string, string>>> = {
  'lesson-studio-first-lines': 'Holding the pen',
  'lesson-studio-wash-taster': 'A first wash',
  'lesson-studio-warm-up': 'Warm-up drills',
};

interface ReachItem {
  effect: object;
}

const recordedIds = (effect: object, field: string): string[] | null => {
  const entry: unknown = Object.entries(effect).find(([key]) => key === field)?.[1];
  if (typeof entry !== 'object' || entry === null || !('before' in entry) || !Array.isArray(entry.before)) return null;
  return entry.before.filter((id): id is string => typeof id === 'string');
};

const recordedLabels = ({ effect }: ReachItem) => {
  const previews = recordedIds(effect, 'previewLessonIds');
  return previews === null ? {} : {
    accessLabels: {
      courses: [],
      modules: (recordedIds(effect, 'placedModuleIds') ?? []).map((id) => ({ id, title: MODULE_TITLES[id] ?? null })),
      lessons: previews.map((id) => ({ id, title: LESSON_TITLES[id] ?? null })),
    },
  };
};

const placementOf = (modules: string[], previews: string[], elsewhere: string[] = []) => ({
  placedModuleIds: keep(modules),
  previewLessonIds: keep(previews),
  previewsOpenElsewhere: keep(elsewhere),
});

const reachSingle = <F extends ReachItem>(id: string, minute: number, fields: F) =>
  single(id, `2026-11-29T09:${String(minute).padStart(2, '0')}:00.000Z`, { ...recordedLabels(fields), ...fields });

const drafts = { target: { kind: 'course' as const, id: 'course-studio-drafts' }, targetLabel: 'Ink drafts' };

const sketching = { target: { kind: 'course' as const, id: 'course-studio-sketching' }, targetLabel: 'Sketching from life' };

export const reachMakePublicProposal = reachSingle('proposal-reach-public', 0, {
  ...drafts,
  operation: 'course.update',
  input: { id: 'course-studio-drafts', publiclyVisible: true },
  effect: {
    publiclyVisible: flag(false, true),
    archived: keep(false),
    salesUrl: keep(null),
    ...placementOf(
      ['module-studio-lines', 'module-studio-wash'],
      ['lesson-studio-first-lines', 'lesson-studio-wash-taster'],
      ['lesson-studio-wash-taster'],
    ),
  },
});

export const reachMakePublicNoPreviewsProposal = reachSingle('proposal-reach-public-plain', 1, {
  ...drafts,
  operation: 'course.update',
  input: { id: 'course-studio-drafts', publiclyVisible: true },
  effect: { publiclyVisible: flag(false, true), archived: keep(false), salesUrl: keep(null), ...placementOf(['module-studio-lines'], []) },
});

export const reachMakePrivateProposal = reachSingle('proposal-reach-private', 2, {
  ...sketching,
  operation: 'course.update',
  input: { id: 'course-studio-sketching', publiclyVisible: false },
  effect: {
    publiclyVisible: flag(true, false),
    archived: keep(false),
    salesUrl: keep('https://studio.example.test/offer/sketching'),
    ...placementOf(
      ['module-studio-lines'],
      ['lesson-studio-warm-up', 'lesson-studio-wash-taster'],
      ['lesson-studio-wash-taster'],
    ),
  },
});

export const SALES_ADDRESS = 'https://studio.example.test/offer/sketching';

export const reachSalesSetProposal = reachSingle('proposal-reach-sales-set', 3, {
  ...sketching,
  operation: 'course.update',
  input: { id: 'course-studio-sketching', salesUrl: SALES_ADDRESS },
  effect: { publiclyVisible: keep(true), archived: keep(false), salesUrl: { before: null, after: SALES_ADDRESS }, previewLessonIds: keep(['lesson-studio-warm-up']) },
});

export const reachSalesChangedProposal = reachSingle('proposal-reach-sales-changed', 4, {
  ...sketching,
  operation: 'course.update',
  input: { id: 'course-studio-sketching', salesUrl: `${SALES_ADDRESS}-2027` },
  effect: { publiclyVisible: keep(true), archived: keep(false), salesUrl: { before: SALES_ADDRESS, after: `${SALES_ADDRESS}-2027` }, previewLessonIds: keep(['lesson-studio-warm-up']) },
});

export const reachSalesClearedProposal = reachSingle('proposal-reach-sales-cleared', 5, {
  ...sketching,
  operation: 'course.update',
  input: { id: 'course-studio-sketching', salesUrl: null },
  effect: { publiclyVisible: keep(true), archived: keep(false), salesUrl: { before: SALES_ADDRESS, after: null }, previewLessonIds: keep(['lesson-studio-warm-up']) },
});

export const NON_ASCII_ADDRESS = 'https://bücher.example/kurs/skizzen';

export const reachSalesNonAsciiProposal = reachSingle('proposal-reach-sales-idn', 6, {
  ...drafts,
  operation: 'course.update',
  input: { id: 'course-studio-drafts', salesUrl: NON_ASCII_ADDRESS },
  effect: { publiclyVisible: keep(false), archived: keep(false), salesUrl: { before: null, after: NON_ASCII_ADDRESS }, previewLessonIds: keep([]) },
});

export const reachArchiveProposal = reachSingle('proposal-reach-archive', 7, {
  ...sketching,
  operation: 'course.archive',
  input: { courseId: 'course-studio-sketching' },
  effect: { archived: flag(false, true), publiclyVisible: keep(true), previewLessonIds: keep(['lesson-studio-warm-up']), previewsOpenElsewhere: keep([]) },
});

export const reachRestorePublicProposal = reachSingle('proposal-reach-restore-public', 8, {
  ...sketching,
  operation: 'course.restore',
  input: { courseId: 'course-studio-sketching' },
  effect: { archived: flag(true, false), publiclyVisible: keep(true), salesUrl: keep(SALES_ADDRESS), ...placementOf(['module-studio-lines'], ['lesson-studio-warm-up']) },
});

export const reachRestorePrivateProposal = reachSingle('proposal-reach-restore-private', 9, {
  ...drafts,
  operation: 'course.restore',
  input: { courseId: 'course-studio-drafts' },
  effect: { archived: flag(true, false), publiclyVisible: keep(false), salesUrl: keep(null), ...placementOf(['module-studio-lines'], []) },
});

export const reachArchivedVisibilityProposal = reachSingle('proposal-reach-archived-public', 10, {
  ...drafts,
  operation: 'course.update',
  input: { id: 'course-studio-drafts', publiclyVisible: true },
  effect: { publiclyVisible: flag(false, true), archived: keep(true), salesUrl: keep(null), ...placementOf(['module-studio-lines'], ['lesson-studio-first-lines']) },
});

export const reachUnknownShapeProposal = reachSingle('proposal-reach-unknown', 11, {
  ...sketching,
  operation: 'course.archive',
  input: { courseId: 'course-studio-sketching' },
  effect: { archived: flag(false, true) },
});

export const REACH_GROUP_ID = 'proposal-group-close-sketching';

const reachGroupItem = <F extends ReachItem>(position: number, id: string, fields: F) => ({
  ...groupItem(position, id, `2026-11-29T10:00:0${String(position)}.000Z`, { ...recordedLabels(fields), ...fields }),
  groupId: REACH_GROUP_ID,
  groupTitle: 'Close the sketching courses',
});

export const reachGroupProposals = [
  reachGroupItem(1, 'proposal-reach-group-private', {
    ...sketching,
    operation: 'course.update',
    input: { id: 'course-studio-sketching', publiclyVisible: false },
    effect: {
      publiclyVisible: flag(true, false),
      archived: keep(false),
      salesUrl: keep(null),
      ...placementOf(['module-studio-lines'], ['lesson-studio-warm-up', 'lesson-studio-wash-taster'], ['lesson-studio-wash-taster']),
    },
  }),
  reachGroupItem(2, 'proposal-reach-group-archive', {
    target: { kind: 'course' as const, id: 'course-studio-colour' },
    targetLabel: 'Colour basics',
    operation: 'course.archive',
    input: { courseId: 'course-studio-colour' },
    effect: {
      archived: flag(false, true),
      publiclyVisible: keep(true),
      previewLessonIds: keep([]),
      previewsOpenElsewhere: keep([]),
    },
  }),
];

export const reachChangeProposalGroup = {
  id: REACH_GROUP_ID,
  title: 'Close the sketching courses',
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-29T09:59:00.000Z',
  expiresAt: '2026-12-28T10:00:00.000Z',
  items: reachGroupProposals.map((item) => ({
    ...item,
    events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
  })),
};

export const pendingReachProposals = [
  ...reachGroupProposals.toReversed(),
  reachMakePublicProposal,
  reachMakePublicNoPreviewsProposal,
  reachMakePrivateProposal,
  reachSalesSetProposal,
  reachSalesChangedProposal,
  reachSalesClearedProposal,
  reachSalesNonAsciiProposal,
  reachArchiveProposal,
  reachRestorePublicProposal,
  reachRestorePrivateProposal,
  reachArchivedVisibilityProposal,
  reachUnknownShapeProposal,
];

export const STRUCTURE_GROUP_ID = 'proposal-group-ceramics';

const structureGroupItem = <F extends object>(position: number, id: string, fields: F) => ({
  ...groupItem(position, id, `2026-11-30T10:00:0${String(position)}.000Z`, fields),
  groupId: STRUCTURE_GROUP_ID,
  groupTitle: 'Build the ceramics course',
});

const structureRef = (id: string): string => `$proposal:${id}`;

const newLessonEffect = (name: string) => ({
  exists: { before: false, after: true },
  name: { before: null, after: name },
  isPreview: { before: null, after: false },
  contentBlocks: { before: null, after: 0 },
});

const structureLesson = (position: number, id: string, name: string) => structureGroupItem(position, id, {
  operation: 'lesson.create',
  target: { kind: 'lesson' as const, id: null },
  targetLabel: null,
  input: { name },
  effect: newLessonEffect(name),
});

const CERAMICS = structureRef('proposal-ceramics-course');

const CLAY = structureRef('proposal-ceramics-clay');

const GLAZE = structureRef('proposal-ceramics-glaze');

const KILN = structureRef('proposal-ceramics-kiln');

export const structureGroupProposals = [
  structureGroupItem(1, 'proposal-ceramics-course', {
    operation: 'course.create',
    target: { kind: 'course' as const, id: null },
    targetLabel: null,
    input: { name: 'Ceramics' },
    effect: newCourseEffect('Ceramics'),
  }),
  structureLesson(2, 'proposal-ceramics-clay', 'Clay'),
  structureLesson(3, 'proposal-ceramics-glaze', 'Glaze'),
  structureLesson(4, 'proposal-ceramics-kiln', 'Kiln'),
  structureGroupItem(5, 'proposal-ceramics-basics', {
    operation: 'module.create',
    target: { kind: 'module' as const, id: null },
    targetLabel: null,
    input: { courseId: CERAMICS, title: 'Basics', prefix: 'Part 1', chapters: [{ name: 'Start', lessons: [GLAZE, CLAY] }, { name: 'Empty', lessons: [] }] },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Basics' },
      prefix: { before: null, after: 'Part 1' },
      name: { before: null, after: 'Part 1 - Basics' },
      courseIds: { before: null, after: [CERAMICS] },
      chapters: {
        before: null,
        after: [
          { id: 'proposal-ceramics-basics.c1', name: 'Start', contents: [
            { id: 'proposal-ceramics-basics.c1.e1', name: 'Glaze', lessonId: GLAZE },
            { id: 'proposal-ceramics-basics.c1.e2', name: 'Clay', lessonId: CLAY },
          ] },
          { id: 'proposal-ceramics-basics.c2', name: 'Empty', contents: [] },
        ],
      },
      courseModuleOrder: { before: [], after: [structureRef('proposal-ceramics-basics')] },
    },
  }),
  structureGroupItem(6, 'proposal-ceramics-firing', {
    operation: 'module.create',
    target: { kind: 'module' as const, id: null },
    targetLabel: null,
    input: { courseId: CERAMICS, title: 'Firing', chapters: [{ name: 'Heat', lessons: [KILN] }] },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Firing' },
      name: { before: null, after: 'Firing' },
      courseIds: { before: null, after: [CERAMICS] },
      chapters: {
        before: null,
        after: [{ id: 'proposal-ceramics-firing.c1', name: 'Heat', contents: [{ id: 'proposal-ceramics-firing.c1.e1', name: 'Kiln', lessonId: KILN }] }],
      },
      courseModuleOrder: { before: [structureRef('proposal-ceramics-basics')], after: [structureRef('proposal-ceramics-basics'), structureRef('proposal-ceramics-firing')] },
    },
  }),
  structureGroupItem(7, 'proposal-ceramics-pack', {
    operation: 'product.create',
    target: { kind: 'product' as const, id: null },
    targetLabel: null,
    input: {
      title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 4900, currency: 'PLN',
      accessItems: [{ level: 'course', courseId: CERAMICS }],
    },
    effect: {
      exists: { before: false, after: true },
      title: { before: null, after: 'Ceramics pack' },
      slug: { before: null, after: 'ceramics-pack' },
      type: { before: null, after: 'digital_download' },
      priceCents: { before: null, after: 4900 },
      currency: { before: null, after: 'PLN' },
      published: { before: null, after: false },
      accessItems: { before: null, after: [{ level: 'course', courseId: CERAMICS }] },
    },
  }),
];

export const structureChangeProposalGroup = {
  id: STRUCTURE_GROUP_ID,
  title: 'Build the ceramics course',
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-30T09:59:00.000Z',
  expiresAt: '2026-12-27T10:00:00.000Z',
  items: structureGroupProposals.map((item) => ({
    ...item,
    events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
  })),
};

export const unreadableModuleStepProposals = structureGroupProposals.map((item) => (item.id === 'proposal-ceramics-basics'
  ? {
    ...item,
    effect: {
      ...item.effect,
      title: { before: 'Basics draft', after: 'Basics' },
      chapters: { before: null, after: [{ id: 'proposal-ceramics-basics.c1', name: '2026-11-30T10:00:00.000Z', contents: [] }] },
      lessonCount: { delta: 2 },
    },
  }
  : item));

const APPLIED_TARGET_LABELS: Partial<Record<string, string>> = { 'course.create': 'Ceramics', 'product.create': 'Ceramics pack' };

export const appliedStructureGroupProposals = structureGroupProposals.map((item, index) => ({
  ...item,
  targetLabel: APPLIED_TARGET_LABELS[item.operation] ?? item.targetLabel,
  status: 'applied' as const,
  decidedByUserId: 'fixture-user-studio-owner',
  decidedByEmail: 'creator@together.dev',
  decidedAt: '2026-11-30T11:00:00.000Z',
  appliedResourceId: `resource-ceramics-${String(index + 1)}`,
}));

export const lessonCreateProposal = single('proposal-lesson-single', '2026-11-30T09:00:00.000Z', {
  operation: 'lesson.create',
  target: { kind: 'lesson' as const, id: null },
  targetLabel: null,
  input: { name: 'Wheel throwing' },
  effect: newLessonEffect('Wheel throwing'),
});

const lessonRename = (before: string, after: string, id = 'lesson-studio-clay') => ({
  operation: 'lesson.update',
  target: { kind: 'lesson' as const, id },
  targetLabel: before,
  input: { id, name: after },
  effect: { name: { before, after } },
});

const moduleRename = {
  operation: 'module.update',
  target: { kind: 'module' as const, id: 'module-studio-basics' },
  targetLabel: 'Part 1 - Basics',
  input: { id: 'module-studio-basics', title: 'Foundations', prefix: null },
  effect: { title: { before: 'Basics', after: 'Foundations' }, prefix: { before: 'Part 1', after: null } },
};

export const lessonRenameProposal = single('proposal-lesson-rename', '2026-11-30T12:00:00.000Z', lessonRename('Clay', 'Clay and glaze'));

export const moduleRenameProposal = single('proposal-module-rename', '2026-11-30T12:05:00.000Z', moduleRename);

export const hiddenCharacterRenameProposal = single('proposal-lesson-rename-hidden', '2026-11-30T12:10:00.000Z', lessonRename('Clay\n\u202Eyalc', 'Clay'));

export const goneLessonRenameProposal = { ...lessonRenameProposal, targetLabel: null };

export const appliedLessonRenameProposal = {
  ...lessonRenameProposal,
  status: 'applied' as const,
  decidedByUserId: 'fixture-user-studio-owner',
  decidedByEmail: 'creator@together.dev',
  decidedAt: '2026-11-30T13:00:00.000Z',
  appliedResourceId: 'lesson-studio-clay',
};

const RENAME_GROUP_ID = 'proposal-group-rename-drafts';

const renameGroupItem = <F extends object>(position: number, id: string, fields: F) => ({
  ...groupItem(position, id, `2026-11-30T14:00:0${String(position)}.000Z`, fields),
  groupId: RENAME_GROUP_ID,
  groupTitle: 'Rename the drafts course outline',
});

export const renameGroupProposals = [
  renameGroupItem(1, 'proposal-rename-drafts-course', {
    operation: 'course.update',
    target: { kind: 'course' as const, id: 'course-studio-drafts' },
    targetLabel: 'Ink drafts',
    input: { id: 'course-studio-drafts', name: 'Ink drawing drafts' },
    effect: renameEffect('Ink drafts', 'Ink drawing drafts', false),
    targetCourse: { publiclyVisible: false, archived: false },
  }),
  renameGroupItem(2, 'proposal-rename-drafts-lesson', lessonRename('Clay', 'Clay and glaze')),
  renameGroupItem(3, 'proposal-rename-drafts-module', moduleRename),
];

export const sameNameRenameGroupProposals = [
  renameGroupItem(1, 'proposal-rename-clay-morning', lessonRename('Clay', 'Clay and glaze')),
  renameGroupItem(2, 'proposal-rename-clay-evening', lessonRename('Clay', 'Clay and glaze', 'lesson-studio-clay-evening')),
];

const CLAY_VIDEO = { type: 'video', storageKey: 'studio/clay-intro.mp4' };
const OLD_NOTES = { type: 'html', html: '<p>Old notes</p>' };
const GLAZE_CHART = { type: 'pdf', name: 'Glaze chart', pdfUrl: 'https://files.studio.example/glaze.pdf' };
const OLD_KILN = { type: 'link', url: 'https://studio.example/old-kiln' };
const WEDGING = {
  type: 'html',
  html: '<h2>Wedging</h2>\n<p>Wedge the clay for <strong>ten minutes</strong>, then read <a href="https://studio.example/wedging?step=1&amp;lang=en">the wedging notes</a>.</p>',
};
const KILN_SCHEDULE = { type: 'link', url: 'https://studio.example/kiln', description: 'Kiln firing schedule' };
const WEDGING_TEXT = [{
  entry: 1,
  text: {
    available: true as const,
    lines: [
      [{ kind: 'text' as const, text: 'Wedging' }],
      [
        { kind: 'text' as const, text: 'Wedge the clay for ten minutes, then read the wedging notes' },
        { kind: 'address' as const, number: 1 },
        { kind: 'text' as const, text: '.' },
      ],
    ],
    addresses: ['https://studio.example/wedging?step=1&lang=en'],
  },
}];

const lessonContent = (isPreview: boolean, publicCourseIds: string[]) => ({
  operation: 'lesson.update-content',
  target: { kind: 'lesson' as const, id: 'lesson-studio-clay' },
  targetLabel: 'Clay',
  input: {
    id: 'lesson-studio-clay',
    contents: [WEDGING, { kept: 0 }, KILN_SCHEDULE, { type: 'embed', embedUrl: 'https://www.youtube.com/watch?v=abc123DEF45', collapsed: true }, { kept: 2 }],
  },
  effect: {
    contents: {
      before: [CLAY_VIDEO, OLD_NOTES, GLAZE_CHART, OLD_KILN],
      after: [WEDGING, CLAY_VIDEO, KILN_SCHEDULE, { type: 'embed', embedUrl: 'https://www.youtube-nocookie.com/embed/abc123DEF45', collapsed: true }, GLAZE_CHART],
    },
    isPreview: { before: isPreview, after: isPreview },
    publicCourseIds: { before: publicCourseIds, after: publicCourseIds },
  },
  lessonHtmlTexts: WEDGING_TEXT,
});

export const lessonContentProposal = single('proposal-lesson-content', '2026-11-30T12:20:00.000Z', lessonContent(false, []));

export const publicPreviewLessonContentProposal = single('proposal-lesson-content-preview', '2026-11-30T12:25:00.000Z', lessonContent(true, ['course-studio-pottery']));

export const lessonContentGroupProposals = [
  { ...groupItem(1, 'proposal-clay-rename', '2026-11-30T15:00:01.000Z', lessonRename('Clay', 'Clay and glaze')), groupId: 'proposal-group-clay', groupTitle: 'Rewrite the clay lesson' },
  { ...groupItem(2, 'proposal-clay-content', '2026-11-30T15:00:02.000Z', lessonContent(false, [])), groupId: 'proposal-group-clay', groupTitle: 'Rewrite the clay lesson' },
];

const lessonDuration = (before: number | null, after: number | null) => ({
  operation: 'lesson.set-duration',
  target: { kind: 'lesson' as const, id: 'lesson-studio-clay' },
  targetLabel: 'Clay',
  input: { id: 'lesson-studio-clay', durationMinutes: after },
  effect: { durationMinutes: { before, after } },
});

const POTTERY_PLACEMENTS = [
  { id: 'course-studio-pottery', publiclyVisible: true, archived: false },
  { id: 'course-studio-drafts', publiclyVisible: false, archived: false },
];

const lessonPreviewOn = (placing: Array<{ id: string; publiclyVisible: boolean; archived: boolean }>, titles: ReadonlyArray<{ id: string; title: string | null }>) => ({
  operation: 'lesson.set-preview',
  target: { kind: 'lesson' as const, id: 'lesson-studio-clay' },
  targetLabel: 'Clay',
  input: { id: 'lesson-studio-clay', isPreview: true },
  effect: { isPreview: { before: false, after: true }, placingCourses: { before: [...placing], after: [...placing] } },
  accessLabels: { courses: [...titles], modules: [], lessons: [] },
});

export const lessonDurationProposal = single('proposal-lesson-duration', '2026-11-30T12:30:00.000Z', lessonDuration(30, 45));

export const lessonPreviewOnProposal = single(
  'proposal-lesson-preview-on',
  '2026-11-30T12:35:00.000Z',
  lessonPreviewOn(POTTERY_PLACEMENTS, [{ id: 'course-studio-pottery', title: 'Studio pottery' }]),
);

export const archivedLessonPreviewOnProposal = single(
  'proposal-lesson-preview-archived',
  '2026-11-30T12:40:00.000Z',
  lessonPreviewOn([{ id: 'course-studio-pottery', publiclyVisible: true, archived: true }], [{ id: 'course-studio-pottery', title: 'Studio pottery' }]),
);

export const lessonPreviewOffProposal = single('proposal-lesson-preview-off', '2026-11-30T12:45:00.000Z', {
  operation: 'lesson.set-preview',
  target: { kind: 'lesson' as const, id: 'lesson-studio-clay' },
  targetLabel: 'Clay',
  input: { id: 'lesson-studio-clay', isPreview: false },
  effect: { isPreview: { before: true, after: false } },
});

export const lessonFlagsGroupProposals = [
  { ...groupItem(1, 'proposal-clay-duration', '2026-11-30T16:00:01.000Z', lessonDuration(null, 20)), groupId: 'proposal-group-clay-flags', groupTitle: 'Open the clay lesson' },
  {
    ...groupItem(2, 'proposal-clay-preview', '2026-11-30T16:00:02.000Z', lessonPreviewOn(POTTERY_PLACEMENTS, [{ id: 'course-studio-pottery', title: 'Studio pottery' }])),
    groupId: 'proposal-group-clay-flags',
    groupTitle: 'Open the clay lesson',
  },
];

const courseDescription = (before: string, after: string, publiclyVisible: boolean, archived: boolean) => ({
  operation: 'course.update',
  target: { kind: 'course' as const, id: 'course-studio-sketching' },
  targetLabel: 'Sketching from life',
  input: { id: 'course-studio-sketching', description: after },
  effect: {
    description: { before, after },
    publiclyVisible: { before: publiclyVisible, after: publiclyVisible },
    archived: { before: archived, after: archived },
  },
  targetCourse: { publiclyVisible, archived },
});

export const courseDescriptionProposal = single(
  'proposal-course-description',
  '2026-12-01T09:00:00.000Z',
  courseDescription('Draw people from life.', 'Draw people from life.\nBring a pencil & a <b>sketchbook</b>.', true, false),
);

export const courseDescriptionClearedProposal = single(
  'proposal-course-description-cleared',
  '2026-12-01T09:05:00.000Z',
  courseDescription('Draw people from life.', '', false, true),
);

export const courseDescriptionGroupProposals = [
  { ...groupItem(1, 'proposal-sketching-description', '2026-12-01T10:00:01.000Z', courseDescription('', 'Weekly studio sessions.', true, false)), groupTitle: 'Refresh the sketching course' },
  {
    ...groupItem(2, 'proposal-sketching-rename', '2026-12-01T10:00:02.000Z', {
      operation: 'course.update',
      target: { kind: 'course' as const, id: 'course-studio-sketching' },
      targetLabel: 'Sketching from life',
      input: { id: 'course-studio-sketching', name: 'Sketching from life, second edition' },
      effect: renameEffect('Sketching from life', 'Sketching from life, second edition', true),
      targetCourse: { publiclyVisible: true, archived: false },
    }),
    groupTitle: 'Refresh the sketching course',
  },
];
