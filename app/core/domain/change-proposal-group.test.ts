import { describe, expect, it } from 'vitest';

import { changeProposalExpiresAt } from './change-proposal.js';
import {
  changeProposalCreatedKind,
  changeProposalGroupExpiresAt,
  changeProposalGroupStatus,
  changeProposalReference,
  CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS,
  checkChangeProposalReferences,
  checkUngroupedChangeProposalReferences,
  mapChangeProposalReferencePaths,
  resolveChangeProposalReferences,
} from './change-proposal-group.js';

const CREATED = '2026-03-01T10:00:00.000Z';
const earlier = [
  { id: 'item-product', operation: 'product.create' },
  { id: 'item-price', operation: 'price.create' },
  { id: 'item-link', operation: 'sales-link.create' },
  { id: 'item-update', operation: 'product.update' },
  { id: 'item-course', operation: 'course.create' },
  { id: 'item-rename', operation: 'course.update' },
];

describe('proposal references', () => {
  it('names the creating proposal', () => {
    expect(changeProposalReference('item-product')).toBe('$proposal:item-product');
    expect(changeProposalCreatedKind('product.create')).toBe('product');
    expect(changeProposalCreatedKind('price.create')).toBe('price');
    expect(changeProposalCreatedKind('sales-link.create')).toBe('sales-link');
    expect(changeProposalCreatedKind('course.create')).toBe('course');
    expect(changeProposalCreatedKind('course.update')).toBeNull();
    expect(changeProposalCreatedKind('product.update')).toBeNull();
    expect(changeProposalCreatedKind('image.attach-cover')).toBeNull();
  });

  it.each([
    ['price.create', { productId: '$proposal:item-product' }],
    ['price.deactivate', { id: '$proposal:item-price' }],
    ['sales-link.update', { id: '$proposal:item-link', productIds: ['live', '$proposal:item-product'] }],
    ['stock.enable', { productId: 'live-product' }],
    ['product.create', { title: 'Guide', accessItems: [{ level: 'course', courseId: 'live' }, { level: 'course', courseId: '$proposal:item-course' }] }],
    ['product.set-access', { id: '$proposal:item-product', accessItems: [{ level: 'course', courseId: '$proposal:item-course' }] }],
    ['product.set-access', { id: 'live', accessItems: [{ level: 'course', courseId: '$proposal:item-course', excludedModuleIds: [] }] }],
    ['product.create', { accessItems: [{ level: 'modules', courseId: 'live', moduleIds: ['m'] }, { level: 'course', courseId: '$proposal:item-course' }] }],
    ['course.update', { id: '$proposal:item-course', name: 'Basics' }],
  ] as const)('accepts %s with references in its id positions only', (operation, input) => {
    expect(checkChangeProposalReferences(operation, input, earlier)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ['a reference in a text field', 'product.update', { id: 'live', title: '$proposal:item-product' }, /"title" cannot hold/u],
    ['a reference nested in a list of objects', 'product.create', { accessItems: [{ id: '$proposal:item-product' }] }, /"accessItems.0.id" cannot hold/u],
    ['a key shaped like a list position', 'sales-link.create', { 'productIds.0': '$proposal:item-product', productIds: ['live'] }, /cannot hold/u],
    ['a reference in an operation without id positions', 'settings.update', { name: '$proposal:item-product' }, /cannot hold/u],
    ['a malformed reference', 'product.publish', { id: '$proposal:' }, /not a valid proposal reference/u],
    ['a reference-like prefix', 'product.publish', { id: '$proposalitem-product' }, /not a valid proposal reference/u],
    ['a reference to an unknown item', 'product.publish', { id: '$proposal:item-later' }, /names no earlier proposal/u],
    ['a reference to an item that creates nothing', 'product.publish', { id: '$proposal:item-update' }, /does not create a product/u],
    ['a product reference to a price', 'stock.adjust', { productId: '$proposal:item-price' }, /does not create a product/u],
    ['a price reference to a product', 'price.deactivate', { id: '$proposal:item-product' }, /does not create a price/u],
    ['a course reference to a product', 'product.set-access', { id: 'live', accessItems: [{ level: 'course', courseId: '$proposal:item-product' }] }, /does not create a course/u],
    ['a product reference to a course', 'product.set-access', { id: '$proposal:item-course', accessItems: [] }, /does not create a product/u],
    ['a course reference to a rename', 'course.update', { id: '$proposal:item-rename', name: 'Basics' }, /does not create a course/u],
    ['a reference in a course name', 'course.create', { name: '$proposal:item-course' }, /"name" cannot hold/u],
    ['a reference in a renamed course name', 'course.update', { id: 'live', name: '$proposal:item-course' }, /"name" cannot hold/u],
    ['a course reference in a module list', 'product.create', { accessItems: [{ level: 'modules', courseId: 'live', moduleIds: ['$proposal:item-course'] }] }, /"accessItems.0.moduleIds.0" cannot hold/u],
    ['a course reference outside the group', 'course.update', { id: '$proposal:item-elsewhere', name: 'Basics' }, /names no earlier proposal/u],
    ['modules of a course created in the group', 'product.create', { accessItems: [{ level: 'modules', courseId: '$proposal:item-course', moduleIds: ['m'] }] }, /"accessItems.0" names a course an earlier item of this group creates.*only grant the whole course/u],
    ['lessons of a course created in the group', 'product.set-access', { id: 'live', accessItems: [{ level: 'course', courseId: 'live' }, { level: 'lessons', courseId: '$proposal:item-course', lessonIds: ['l'] }] }, /"accessItems.1" names a course an earlier item of this group creates/u],
    ['excluded modules of a course created in the group', 'product.set-access', { id: 'live', accessItems: [{ level: 'course', courseId: '$proposal:item-course', excludedModuleIds: ['m'] }] }, /only grant the whole course, without modules, lessons or excluded modules/u],
  ] as const)('refuses %s', (_label, operation, input, message) => {
    const checked = checkChangeProposalReferences(operation, input, earlier);
    expect(checked).toMatchObject({ ok: false, error: { code: 'validation' } });
    if (checked.ok) throw new Error('expected a refusal');
    expect(checked.error.message).toMatch(message);
  });

  it('resolves references only in id positions and fails on one it cannot resolve', () => {
    const created = new Map([['item-product', 'product-7']]);
    const idOf = (proposalId: string) => created.get(proposalId) ?? null;

    expect(resolveChangeProposalReferences('sales-link.create', { title: '$proposal:item-product', productIds: ['live', '$proposal:item-product'] }, idOf))
      .toEqual({ title: '$proposal:item-product', productIds: ['live', 'product-7'] });
    expect(resolveChangeProposalReferences('price.create', { productId: '$proposal:item-other' }, idOf)).toBeNull();
  });

  it('resolves a course reference in every access item that names it, and in a rename', () => {
    const created = new Map([['item-course', 'course-9'], ['item-product', 'product-7']]);
    const idOf = (proposalId: string) => created.get(proposalId) ?? null;
    expect(resolveChangeProposalReferences('product.set-access', {
      id: '$proposal:item-product',
      accessItems: [{ level: 'course', courseId: '$proposal:item-course' }, { level: 'lessons', courseId: 'live', lessonIds: ['$proposal:item-course'] }],
    }, idOf)).toEqual({
      id: 'product-7',
      accessItems: [{ level: 'course', courseId: 'course-9' }, { level: 'lessons', courseId: 'live', lessonIds: ['$proposal:item-course'] }],
    });
    expect(resolveChangeProposalReferences('course.update', { id: '$proposal:item-course', name: '$proposal:item-course' }, idOf))
      .toEqual({ id: 'course-9', name: '$proposal:item-course' });
    expect(resolveChangeProposalReferences('product.create', { accessItems: [{ level: 'course', courseId: '$proposal:item-gone' }] }, idOf)).toBeNull();
  });

  it('maps only the strings at the typed paths of a snapshot, and only to the kind each path expects', () => {
    const reference = new Map([['course-9', { kind: 'course', reference: '$proposal:item-course' }], ['price-3', { kind: 'price', reference: '$proposal:item-price' }]]);
    const replace = (text: string, kind: string) => {
      const found = reference.get(text);
      return found?.kind === kind ? found.reference : text;
    };
    expect(mapChangeProposalReferencePaths({
      title: 'course-9',
      accessItems: [{ level: 'course', courseId: 'course-9' }, { level: 'course', courseId: 'price-3' }],
      prices: [{ id: 'price-3', currency: 'course-9' }],
    }, CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.productDeletion, replace)).toEqual({
      title: 'course-9',
      accessItems: [{ level: 'course', courseId: '$proposal:item-course' }, { level: 'course', courseId: 'price-3' }],
      prices: [{ id: '$proposal:item-price', currency: 'course-9' }],
    });
    expect(mapChangeProposalReferencePaths({ exists: false }, CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product, replace)).toEqual({ exists: false });
  });

  it('refuses a value in the reference namespace, well-formed or not, in a proposal outside a group, and nothing else', () => {
    for (const input of [{ id: 'live', name: 'Basics' }, { title: '$proposal-based pricing' }, { name: '$proposal' }, { title: 'see $proposal:item-course' }]) {
      expect(checkUngroupedChangeProposalReferences(input), JSON.stringify(input)).toEqual({ ok: true, value: undefined });
    }
    for (const input of [
      { id: '$proposal:item-course', name: 'Basics' },
      { name: '$proposal:' },
      { title: '$proposal:not a valid id' },
      { accessItems: [{ level: 'course', courseId: '$proposal:item-course' }] },
    ]) {
      expect(checkUngroupedChangeProposalReferences(input), JSON.stringify(input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
  });

  it('maps a long access list in one pass and keeps an unchanged snapshot as it is', () => {
    let copies = 0;
    class CountedArray<T> extends Array<T> {
      override map<U>(callback: (value: T, index: number, array: T[]) => U, thisArg?: unknown): U[] {
        copies += 1;
        return super.map(callback, thisArg);
      }
    }
    const accessItems = new CountedArray<{ level: string; courseId: string }>();
    for (let index = 0; index < 2000; index += 1) accessItems.push({ level: 'course', courseId: index % 2 === 0 ? 'course-9' : `live-${String(index)}` });
    const replace = (text: string) => text === 'course-9' ? '$proposal:item-course' : text;
    const mapped = mapChangeProposalReferencePaths({ title: 'course-9', accessItems }, CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product, replace);
    expect(copies).toBe(1);
    expect(mapped['title']).toBe('course-9');
    const mappedItems = mapped['accessItems'];
    expect(Array.isArray(mappedItems) ? [...mappedItems] : mappedItems).toEqual(Array.from({ length: 2000 }, (_entry, index) => ({
      level: 'course',
      courseId: index % 2 === 0 ? '$proposal:item-course' : `live-${String(index)}`,
    })));
    copies = 0;
    const unchanged = { title: 'Guide', accessItems };
    expect(mapChangeProposalReferencePaths(unchanged, CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product, (text) => text)).toBe(unchanged);
    expect(copies).toBe(1);
  });
});

describe('group status and expiry', () => {
  const group = { createdAt: CREATED };
  const item = (status: 'pending' | 'applied' | 'stale' | 'failed' | 'rejected' | 'withdrawn', expiresAt = '2026-03-31T10:00:00.000Z') => ({ status, expiresAt });

  it('expires an empty group 30 days after creation and a filled one with its first item', () => {
    expect(changeProposalGroupExpiresAt(group, [])).toBe(changeProposalExpiresAt(CREATED));
    expect(changeProposalGroupExpiresAt(group, [item('pending', '2026-04-15T10:00:00.000Z'), item('pending', '2026-04-20T10:00:00.000Z')])).toBe('2026-04-15T10:00:00.000Z');
  });

  it.each([
    [[], CREATED, 'open'],
    [[], changeProposalExpiresAt(CREATED), 'expired'],
    [[item('pending'), item('pending')], '2026-03-30T10:00:00.000Z', 'open'],
    [[item('pending'), item('pending')], '2026-03-31T10:00:00.000Z', 'expired'],
    [[item('applied'), item('applied')], '2026-04-30T10:00:00.000Z', 'applied'],
    [[item('stale'), item('failed')], CREATED, 'failed'],
    [[item('stale'), item('stale')], CREATED, 'stale'],
    [[item('rejected')], CREATED, 'rejected'],
    [[item('withdrawn'), item('pending')], CREATED, 'withdrawn'],
  ] as const)('derives the status of %j at %s as %s', (items, now, status) => {
    expect(changeProposalGroupStatus(group, items, now)).toBe(status);
  });
});
