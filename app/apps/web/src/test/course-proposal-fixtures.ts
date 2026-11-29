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

const single = <F extends object>(id: string, createdAt: string, fields: F) => ({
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
