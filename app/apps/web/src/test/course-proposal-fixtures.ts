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
