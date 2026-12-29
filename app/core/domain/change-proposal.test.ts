import { describe, expect, it } from 'vitest';

import { capabilitiesForPrincipal, PRINCIPALS, requiresVerifiedEmail } from './authorization.js';
import {
  CHANGE_PROPOSAL_EVENT_KIND_BY_STATUS,
  CHANGE_PROPOSAL_FAMILY_CAPABILITIES,
  CHANGE_PROPOSAL_LIMITS,
  changeProposalApplicable,
  changeProposalCapExceeded,
  changeProposalDisplayStatus,
  changeProposalEffectWithinLimit,
  changeProposalEventSchema,
  changeProposalExpiresAt,
  changeProposalFamily,
  changeProposalKeyReceiptSchema,
  changeProposalKeyState,
  changeProposalNeedsGroup,
  changeProposalNotApplicableNote,
  changeProposalOperationSchema,
  changeProposalOwnerDetailSchema,
  changeProposalOwnerPageSchema,
  changeProposalSchema,
  changeProposalStatusSchema,
  changeProposalSubmitCapability,
  changeProposalTargetKind,
  knownChangeProposalTargetKind,
  registeredChangeProposalOperation,
  registeredChangeProposalOperationSchema,
  storedChangeProposalSchema,
  toChangeProposalKeyReceipt,
  toChangeProposalOwnerDetail,
  toChangeProposalOwnerView,
  type ChangeProposal,
} from './change-proposal.js';
import { accessItemIds, CHANGE_PROPOSAL_INPUT_SCHEMAS, changeProposalAccessChange } from './change-proposal-inputs.js';
import { changeProposalCourseReview, courseCreateProposalInputSchema, courseUpdateProposalInputSchema } from './course-proposal.js';
import { updateTenantSettingsInputSchema } from './tenant.js';

const CREATED = '2026-01-01T00:00:00.000Z';
const NOW = '2026-01-02T00:00:00.000Z';

const proposal = (overrides: Partial<ChangeProposal> = {}): ChangeProposal => changeProposalSchema.parse({
  id: 'proposal-1',
  tenantId: 'tenant-1',
  groupId: null,
  groupPosition: null,
  operation: 'product.update',
  input: { id: 'product-1', title: 'After' },
  effect: { title: { before: 'Before', after: 'After' } },
  target: { kind: 'product', id: 'product-1' },
  status: 'pending',
  proposedByKeyId: 'key-1',
  proposedByKeyName: 'Catalogue agent',
  proposedByIssuerUserId: 'owner-1',
  createdAt: CREATED,
  expiresAt: changeProposalExpiresAt(CREATED),
  decidedByUserId: null,
  decidedAt: null,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
  ...overrides,
});

describe('change proposal operations', () => {
  it('lists the catalogue, sales-link, settings, product access, integration and course operations', () => {
    expect(changeProposalOperationSchema.options).toEqual([
      'product.create',
      'product.update',
      'product.publish',
      'product.unpublish',
      'product.delete-draft',
      'price.create',
      'price.deactivate',
      'stock.enable',
      'stock.adjust',
      'stock.set-threshold',
      'sales-link.create',
      'sales-link.update',
      'sales-link.delete',
      'settings.update',
      'product.set-access',
      'shipx.set-sender',
      'course.create',
      'course.update',
      'course.archive',
      'course.restore',
      'lesson.create',
      'lesson.update',
      'lesson.update-content',
      'lesson.set-duration',
      'lesson.set-preview',
      'module.update',
      'coupon.create',
      'coupon.archive',
    ]);
    expect(registeredChangeProposalOperationSchema.options.filter((operation) => changeProposalNeedsGroup(operation))).toEqual(['module.create']);
  });

  it('submits every operation under its family\'s proposal capability', () => {
    const familyOf = (operation: string) => {
      if (operation === 'settings.update') return 'settings';
      if (operation.startsWith('coupon.')) return 'coupons';
      if (['course.', 'lesson.', 'module.'].some((prefix) => operation.startsWith(prefix))) return 'courses';
      return operation === 'shipx.set-sender' ? 'integrations' : 'catalog';
    };
    for (const operation of [...changeProposalOperationSchema.options, 'module.create' as const]) {
      expect(changeProposalFamily(operation)).toBe(familyOf(operation));
      expect(changeProposalSubmitCapability(operation)).toBe(`proposal:submit:${familyOf(operation)}`);
    }
  });

  it('pairs every family with its submission capability and the read of that family, held by the owner alone', () => {
    expect(CHANGE_PROPOSAL_FAMILY_CAPABILITIES).toEqual({
      catalog: { submit: 'proposal:submit:catalog', read: 'product:read' },
      settings: { submit: 'proposal:submit:settings', read: 'tenant:settings:read' },
      integrations: { submit: 'proposal:submit:integrations', read: 'integration:settings:read' },
      courses: { submit: 'proposal:submit:courses', read: 'course:catalog:read' },
      coupons: { submit: 'proposal:submit:coupons', read: 'coupon:catalog:read' },
    });
    const keyOnly = ['proposal:submit:integrations', 'integration:settings:read', 'proposal:submit:courses', 'course:catalog:read', 'proposal:submit:coupons', 'coupon:catalog:read'] as const;
    for (const capability of keyOnly) {
      expect(PRINCIPALS.filter((principal) => capabilitiesForPrincipal(principal).includes(capability))).toEqual(['owner']);
    }
    expect(changeProposalTargetKind('shipx.set-sender')).toBe('settings');
    expect(changeProposalTargetKind('course.create')).toBe('course');
    expect(changeProposalTargetKind('course.update')).toBe('course');
    expect(changeProposalTargetKind('lesson.create')).toBe('lesson');
    expect(changeProposalTargetKind('module.create')).toBe('module');
    expect(changeProposalTargetKind('coupon.create')).toBe('coupon');
  });

  it('targets the price only when deactivating it, and the sales link or the settings for their operations', () => {
    expect(changeProposalTargetKind('price.deactivate')).toBe('price');
    expect(changeProposalTargetKind('price.create')).toBe('product');
    expect(changeProposalTargetKind('stock.adjust')).toBe('product');
    expect(changeProposalTargetKind('sales-link.delete')).toBe('sales-link');
    expect(changeProposalTargetKind('settings.update')).toBe('settings');
    expect(changeProposalTargetKind('product.set-access')).toBe('product');
  });

  it('rejects an operation outside the release', () => {
    expect(changeProposalOperationSchema.safeParse('settings.secret.update').success).toBe(false);
    expect(changeProposalOperationSchema.safeParse('image.upload').success).toBe(false);
  });
});

describe('settings proposal input', () => {
  it('leaves out storefront, because approval saves settings inside its own transaction where the storefront and domain check cannot choose read committed', () => {
    const input = { storefront: { mode: 'external', externalOrigin: null } };

    expect(updateTenantSettingsInputSchema.safeParse(input).success).toBe(true);
    expect(CHANGE_PROPOSAL_INPUT_SCHEMAS['settings.update'].safeParse(input).error?.issues)
      .toContainEqual(expect.objectContaining({ code: 'unrecognized_keys', keys: ['storefront'] }));
  });
});

describe('change proposal capabilities', () => {
  const holders = (capability: Parameters<typeof requiresVerifiedEmail>[0]) =>
    PRINCIPALS.filter((principal) => capabilitiesForPrincipal(principal).includes(capability));

  it('keeps reading and deciding proposals with the owner alone', () => {
    expect(holders('proposal:read')).toEqual(['owner']);
    expect(holders('proposal:decide')).toEqual(['owner']);
  });

  it('holds the submission capabilities only on the owner, so a key intersection can keep them', () => {
    expect(holders('proposal:submit:catalog')).toEqual(['owner']);
    expect(holders('proposal:submit:settings')).toEqual(['owner']);
    expect(holders('proposal:asset:upload')).toEqual(['owner']);
  });

  it('requires a verified e-mail address to decide', () => {
    expect(requiresVerifiedEmail('proposal:decide')).toBe(true);
    expect(requiresVerifiedEmail('proposal:read')).toBe(false);
  });
});

describe('change proposal statuses', () => {
  it('stores six statuses and derives expiry', () => {
    expect(changeProposalStatusSchema.options).toEqual(['pending', 'applied', 'rejected', 'stale', 'withdrawn', 'failed']);
    expect(changeProposalDisplayStatus(proposal(), NOW)).toBe('pending');
    expect(changeProposalDisplayStatus(proposal(), proposal().expiresAt)).toBe('expired');
    expect(changeProposalDisplayStatus(proposal({ status: 'rejected', decidedAt: NOW, decidedByUserId: 'owner-1' }), '2027-01-01T00:00:00.000Z')).toBe('rejected');
  });

  it('expires thirty days after creation', () => {
    expect(changeProposalExpiresAt(CREATED)).toBe('2026-01-31T00:00:00.000Z');
  });

  it('records a failed apply as an apply_failed event', () => {
    expect(CHANGE_PROPOSAL_EVENT_KIND_BY_STATUS.failed).toBe('apply_failed');
    expect(CHANGE_PROPOSAL_EVENT_KIND_BY_STATUS.withdrawn).toBe('withdrawn');
  });
});

describe('change proposal shape', () => {
  it('rejects a target kind the operation does not change', () => {
    expect(changeProposalSchema.safeParse({ ...proposal(), target: { kind: 'price', id: 'price-1' } }).success).toBe(false);
  });

  it('rejects a group without a position', () => {
    expect(changeProposalSchema.safeParse({ ...proposal(), groupId: 'group-1' }).success).toBe(false);
    expect(changeProposalSchema.safeParse({ ...proposal(), groupId: 'group-1', groupPosition: 1 }).success).toBe(true);
  });

  it('accepts a delta effect for a stock adjustment', () => {
    expect(changeProposalSchema.safeParse({
      ...proposal(),
      operation: 'stock.adjust',
      input: { productId: 'product-1', delta: 5, reason: 'restock' },
      effect: { onHand: { delta: 5 } },
    }).success).toBe(true);
  });

  it('rejects a decision note over the limit', () => {
    expect(changeProposalSchema.safeParse({
      ...proposal(),
      status: 'rejected',
      decidedAt: NOW,
      decidedByUserId: 'owner-1',
      decisionNote: 'x'.repeat(CHANGE_PROPOSAL_LIMITS.decisionNoteMaxLength + 1),
    }).success).toBe(false);
  });

  it('reads a stored operation this release does not know, of the stored shape, and refuses any other text', () => {
    const later = storedChangeProposalSchema.parse({ ...proposal(), operation: 'image.attach-cover', target: { kind: 'product', id: 'product-1' } });
    expect(later.operation).toBe('image.attach-cover');
    expect(registeredChangeProposalOperation(later.operation)).toBeNull();
    expect(registeredChangeProposalOperation('product.update')).toBe('product.update');
    expect(registeredChangeProposalOperation('download.remove')).toBe('download.remove');
    expect(changeProposalKeyReceiptSchema.safeParse(toChangeProposalKeyReceipt(later, NOW)).success).toBe(true);
    for (const operation of ['Image.attach', 'image', 'image.attach.cover', 'image.attach-', '-image.attach', `image.${'a'.repeat(60)}`]) {
      expect(storedChangeProposalSchema.safeParse({ ...proposal(), operation }).success, operation).toBe(false);
    }
  });

  it('writes only an operation of the registry, on the target kind that operation changes', () => {
    expect(changeProposalSchema.safeParse({ ...proposal(), operation: 'image.attach-cover' }).success).toBe(false);
    expect(changeProposalSchema.safeParse({ ...proposal(), operation: 'download.remove' }).success).toBe(true);
    expect(changeProposalSchema.safeParse({ ...proposal(), target: { kind: 'space', id: 'space-1' } }).success).toBe(false);
    expect(changeProposalSchema.safeParse({ ...proposal(), operation: 'price.deactivate' }).success).toBe(false);
  });

  it('reads a stored target kind of any length the database may allow', () => {
    const kind = '\u{1D49E}'.repeat(40);
    expect(kind.length).toBeGreaterThan(64);
    expect(storedChangeProposalSchema.parse({ ...proposal(), operation: 'space.update', target: { kind, id: null } }).target.kind).toBe(kind);
  });

  it('reads a stored target kind this release does not know, and a known operation stored with another kind, but never writes either', () => {
    const later = storedChangeProposalSchema.parse({ ...proposal(), operation: 'space.update', target: { kind: 'space', id: 'space-1' } });
    expect(later.target).toEqual({ kind: 'space', id: 'space-1' });
    expect(knownChangeProposalTargetKind('space')).toBeNull();
    expect(knownChangeProposalTargetKind('sales-link')).toBe('sales-link');
    const foreign = storedChangeProposalSchema.parse({ ...proposal(), target: { kind: 'space', id: 'space-1' } });
    const misfiled = storedChangeProposalSchema.parse({ ...proposal(), target: { kind: 'price', id: 'price-1' } });
    for (const row of [later, foreign, misfiled]) {
      expect(changeProposalSchema.safeParse(row).success).toBe(false);
      expect(changeProposalApplicable(row)).toBe(false);
      expect(changeProposalKeyReceiptSchema.safeParse(toChangeProposalKeyReceipt(row, NOW)).success).toBe(true);
    }
    expect(storedChangeProposalSchema.safeParse({ ...proposal(), target: { kind: '', id: null } }).success).toBe(false);
    expect(storedChangeProposalSchema.safeParse({ ...proposal(), target: { kind: 'space', id: null, extra: true } }).success).toBe(false);
    expect(storedChangeProposalSchema.safeParse({ ...proposal(), groupId: 'group-1' }).success).toBe(false);
  });

  it('names why this release cannot apply a stored proposal, and says nothing of one it can apply', () => {
    expect(changeProposalNotApplicableNote(proposal())).toBeNull();
    expect(changeProposalApplicable(proposal())).toBe(true);
    expect(changeProposalNotApplicableNote({ operation: 'image.attach-cover', target: { kind: 'product' } }))
      .toBe('This release does not know the operation "image.attach-cover", so the proposal cannot be applied; nothing was changed');
    expect(changeProposalNotApplicableNote({ operation: 'space.update', target: { kind: 'space' } }))
      .toBe('This release does not know the operation "space.update", so the proposal cannot be applied; nothing was changed');
    expect(changeProposalNotApplicableNote({ operation: 'product.update', target: { kind: 'space' } }))
      .toBe('This release applies the operation "product.update" only to a product target, not to a "space" target, so the proposal cannot be applied; nothing was changed');
    expect(changeProposalNotApplicableNote({ operation: 'price.deactivate', target: { kind: 'product' } }))
      .toBe('This release applies the operation "price.deactivate" only to a price target, not to a "product" target, so the proposal cannot be applied; nothing was changed');
  });

  it('requires an acting account or key on every event', () => {
    const event = { id: 'event-1', tenantId: 'tenant-1', proposalId: 'proposal-1', sequence: 1, kind: 'proposed', note: null, at: NOW };
    expect(changeProposalEventSchema.safeParse({ ...event, actorUserId: null, apiKeyId: null }).success).toBe(false);
    expect(changeProposalEventSchema.safeParse({ ...event, actorUserId: null, apiKeyId: 'key-1' }).success).toBe(true);
    expect(changeProposalEventSchema.safeParse({ ...event, sequence: 0, actorUserId: null, apiKeyId: 'key-1' }).success).toBe(false);
  });
});

describe('change proposal limits', () => {
  it('caps the stored effect at 64 KiB', () => {
    expect(changeProposalEffectWithinLimit({ description: { before: '', after: 'x'.repeat(60_000) } })).toBe(true);
    expect(changeProposalEffectWithinLimit({ description: { before: '', after: 'x'.repeat(CHANGE_PROPOSAL_LIMITS.effectMaxBytes) } })).toBe(false);
  });

  it('answers a cap with a conflict that names the cap', () => {
    expect(changeProposalCapExceeded('key_pending')).toMatchObject({ code: 'conflict', details: { changeProposalCap: 'key_pending' } });
    expect(changeProposalCapExceeded('key_coupons')).toMatchObject({
      code: 'conflict',
      message: 'This key already has 50 pending coupon proposals',
      details: { changeProposalCap: 'key_coupons' },
    });
    expect(CHANGE_PROPOSAL_LIMITS).toMatchObject({
      pendingPerKey: 200,
      pendingCouponsPerKey: 50,
      pendingPerWorkspace: 1_000,
      createdPerKeyPerWindow: 500,
      creationWindowMs: 86_400_000,
      effectMaxBytes: 1_310_720,
      decisionNoteMaxLength: 500,
      groupTitleMaxLength: 500,
    });
  });
});

describe('change proposal views', () => {
  it('gives a key a receipt without the effect, before values or the deciding account', () => {
    const decided = proposal({ status: 'rejected', decidedAt: NOW, decidedByUserId: 'owner-1', decisionNote: 'Not now' });
    const receipt = toChangeProposalKeyReceipt(decided, NOW);

    expect(Object.keys(receipt).toSorted()).toEqual([
      'appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target',
    ]);
    expect(JSON.stringify(receipt)).not.toContain('Before');
    expect(JSON.stringify(receipt)).not.toContain('owner-1');
    expect(changeProposalKeyReceiptSchema.safeParse(receipt).success).toBe(true);
  });

  const facts = {
    keyState: 'revoked' as const,
    groupTitle: 'Ignored without a group',
    issuer: { issuerEmail: 'former-owner@example.test', issuerIsVerifiedOwner: false, issuerIsFormerTeamMember: false },
    decidedBy: { email: 'owner@example.test', formerTeamMember: false },
    targetLabel: 'Live title',
    targetPrice: { kind: 'recurring' as const, interval: 'month' as const, intervalCount: 1, amountCents: 1900, currency: 'EUR' },
    proposedFiles: [],
    accessLabels: null,
    targetCourse: null,
    scopeProducts: null,
  };

  it('adds whether the target course is publicly visible only to a view that reads one, so other views keep their shape', () => {
    expect(toChangeProposalOwnerDetail(proposal(), facts, [], NOW)).not.toHaveProperty('targetCourse');
    const rename = changeProposalSchema.parse({
      ...proposal(), operation: 'course.update', input: { id: 'course-1', name: 'Basics' },
      effect: { name: { before: 'Intro', after: 'Basics' } }, target: { kind: 'course', id: 'course-1' },
    });
    const view = toChangeProposalOwnerDetail(rename, { ...facts, targetCourse: { publiclyVisible: true, archived: false } }, [], NOW);
    expect(view.targetCourse).toEqual({ publiclyVisible: true, archived: false });
    expect(changeProposalOwnerDetailSchema.safeParse(view).success).toBe(true);
    expect(changeProposalCourseReview(view)).toEqual({ operation: 'course.update', nameBefore: 'Intro', nameAfter: 'Basics', publiclyVisible: true });
    expect(changeProposalCourseReview({ ...view, targetCourse: undefined })).toMatchObject({ publiclyVisible: null });
    const create = { ...view, operation: 'course.create', effect: { exists: { before: false, after: true }, name: { before: null, after: 'Intro' } } };
    expect(changeProposalCourseReview(create)).toEqual({ operation: 'course.create', name: 'Intro' });
    expect(changeProposalCourseReview({ ...view, effect: {} })).toBeNull();
    expect(changeProposalCourseReview(proposal())).toBeNull();
  });

  it('adds the proposed files only to a view of a proposal that attaches one, so other views keep their shape', () => {
    expect(toChangeProposalOwnerDetail(proposal(), facts, [], NOW)).not.toHaveProperty('proposedFiles');
    const file = { id: 'staged-1', available: true, copiedFrom: { productId: 'guide', productTitle: 'Field Guide', versionNumber: 2 } };
    const withFile = toChangeProposalOwnerDetail(proposal(), { ...facts, proposedFiles: [file] }, [], NOW);
    expect(withFile.proposedFiles).toEqual([file]);
    expect(changeProposalOwnerDetailSchema.safeParse(withFile).success).toBe(true);
  });

  it('adds the access labels only to a view that carries them, so other views keep their shape', () => {
    expect(toChangeProposalOwnerDetail(proposal(), facts, [], NOW)).not.toHaveProperty('accessLabels');
    const accessLabels = { courses: [{ id: 'course-1', title: 'Intro course' }], modules: [], lessons: [{ id: 'lesson-1', title: null }] };
    const labelled = toChangeProposalOwnerDetail(proposal(), { ...facts, accessLabels }, [], NOW);
    expect(labelled.accessLabels).toEqual(accessLabels);
    expect(changeProposalOwnerDetailSchema.safeParse(labelled).success).toBe(true);
  });

  it('adds the text views only to a view that carries them, so other views keep their shape', () => {
    expect(toChangeProposalOwnerDetail(proposal(), facts, [], NOW)).not.toHaveProperty('lessonHtmlTexts');
    const lessonHtmlTexts = [
      { entry: 1, text: { available: true as const, lines: [[{ kind: 'text' as const, text: 'Clay' }]], addresses: [] } },
      { entry: 3, text: { available: false as const } },
    ];
    const viewed = toChangeProposalOwnerDetail(proposal(), { ...facts, lessonHtmlTexts }, [], NOW);
    expect(viewed.lessonHtmlTexts).toEqual(lessonHtmlTexts);
    expect(changeProposalOwnerDetailSchema.safeParse(viewed).success).toBe(true);
    expect(toChangeProposalOwnerDetail(proposal(), { ...facts, lessonHtmlTexts: [] }, [], NOW).lessonHtmlTexts).toEqual([]);
  });

  it('reads what a product grants before and after only from a product access proposal', () => {
    const after = [{ level: 'lessons', courseId: 'course-1', lessonIds: ['lesson-1'] }];
    expect(changeProposalAccessChange({ operation: 'product.set-access', effect: { accessItems: { before: [], after } } })).toEqual({ before: [], after });
    expect(changeProposalAccessChange({ operation: 'product.update', effect: { accessItems: { before: [], after } } })).toBeNull();
    expect(changeProposalAccessChange({ operation: 'product.set-access', effect: { accessItems: { before: [], after: [{ level: 'chapter' }] } } })).toBeNull();
    expect(accessItemIds([
      { level: 'course', courseId: 'course-1', excludedModuleIds: ['module-2'] },
      { level: 'modules', courseId: 'course-1', moduleIds: ['module-1'] },
      { level: 'lessons', courseId: 'course-2', lessonIds: ['lesson-1'] },
    ])).toEqual({ courseIds: ['course-1', 'course-2'], moduleIds: ['module-2', 'module-1'], lessonIds: ['lesson-1'] });
  });

  it('gives the owner the full effect, the key and issuer state, the live label and the ordered events', () => {
    const detail = toChangeProposalOwnerDetail(proposal(), facts, [
      { id: 'event-1', tenantId: 'tenant-1', proposalId: 'proposal-1', sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'key-1', note: null, at: CREATED },
    ], NOW);

    expect(detail.effect).toEqual({ title: { before: 'Before', after: 'After' } });
    expect(detail.proposedBy).toEqual({
      keyId: 'key-1', keyName: 'Catalogue agent', keyState: 'revoked', issuerUserId: 'owner-1', issuerEmail: 'former-owner@example.test', issuerIsVerifiedOwner: false,
      issuerIsFormerTeamMember: false,
    });
    expect(detail).toMatchObject({
      targetLabel: 'Live title', targetPrice: facts.targetPrice, groupTitle: null, decidedByEmail: null, decidedByIsFormerTeamMember: false,
    });
    expect(detail.events).toEqual([{ sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'key-1', note: null, at: CREATED }]);
  });

  it('answers the owner a page and a detail that hold a target kind this release does not know', () => {
    const later = storedChangeProposalSchema.parse({ ...proposal(), operation: 'space.update', target: { kind: 'space', id: 'space-1' } });
    const detail = toChangeProposalOwnerDetail(later, { ...facts, targetLabel: null, targetPrice: null }, [], NOW);
    expect(changeProposalOwnerDetailSchema.parse(detail).target).toEqual({ kind: 'space', id: 'space-1' });
    const view = toChangeProposalOwnerView(later, { ...facts, targetLabel: null, targetPrice: null }, NOW);
    expect(changeProposalOwnerPageSchema.safeParse({ proposals: [view], nextCursor: null, hasMore: false }).success).toBe(true);
  });

  it('names the deciding account only on a decided proposal', () => {
    const decided = toChangeProposalOwnerDetail({ ...proposal(), status: 'rejected', decidedByUserId: 'owner-2', decidedAt: NOW }, facts, [], NOW);
    expect(decided).toMatchObject({ decidedByUserId: 'owner-2', decidedByEmail: 'owner@example.test', decidedByIsFormerTeamMember: false });
    const byFormer = toChangeProposalOwnerDetail(
      { ...proposal(), status: 'rejected', decidedByUserId: 'owner-3', decidedAt: NOW },
      { ...facts, decidedBy: { email: null, formerTeamMember: true } },
      [],
      NOW,
    );
    expect(byFormer).toMatchObject({ decidedByUserId: 'owner-3', decidedByEmail: null, decidedByIsFormerTeamMember: true });
  });

  it('derives the key state from the stored key', () => {
    expect(changeProposalKeyState(null, NOW)).toBe('purged');
    expect(changeProposalKeyState({ revokedAt: CREATED, expiresAt: '2027-01-01T00:00:00.000Z' }, NOW)).toBe('revoked');
    expect(changeProposalKeyState({ revokedAt: null, expiresAt: CREATED }, NOW)).toBe('expired');
    expect(changeProposalKeyState({ revokedAt: null, expiresAt: '2027-01-01T00:00:00.000Z' }, NOW)).toBe('active');
  });
});

describe('course proposal inputs', () => {
  it('takes only a single-line name for a new course and refuses every other field', () => {
    expect(courseCreateProposalInputSchema.parse({ name: '  Intro course ' })).toEqual({ name: 'Intro course' });
    for (const input of [
      { name: 'Intro', publiclyVisible: true },
      { name: 'Intro', description: 'Text' },
      { name: 'Intro', salesUrl: 'https://acme.example.test' },
      { name: 'Intro', imageUrl: '/image.png' },
      { name: '' },
      { name: '   ' },
      { name: 'Intro\ncourse' },
      { name: 'Intro\u202ecourse' },
      { name: 'Intro\u2028course' },
      { name: 'Intro\u0007' },
      { name: 'Intro\ud800' },
      {},
    ]) {
      expect(courseCreateProposalInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it('takes the id and at least one of a new name, a visibility and a sales address of a course update', () => {
    expect(courseUpdateProposalInputSchema.parse({ id: 'course-1', name: ' Basics ' })).toEqual({ id: 'course-1', name: 'Basics' });
    expect(courseUpdateProposalInputSchema.parse({ id: 'course-1', name: 'Basics', publiclyVisible: false }))
      .toEqual({ id: 'course-1', name: 'Basics', publiclyVisible: false });
    expect(courseUpdateProposalInputSchema.parse({ id: 'course-1', salesUrl: null })).toEqual({ id: 'course-1', salesUrl: null });
    for (const input of [
      { id: 'course-1' },
      { name: 'Basics' },
      { id: '', name: 'Basics' },
      { id: 'course-1', name: 'Basics', description: 'About' },
      { id: 'course-1', publiclyVisible: 'yes' },
      { id: 'course-1', salesUrl: 'http://acme.example.test/' },
      { id: 'course-1', name: 'Basics', moduleOrder: [] },
      { id: 'course-1', name: 'Basics\r' },
    ]) {
      expect(courseUpdateProposalInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });
});
