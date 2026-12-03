import { z } from 'zod';

import {
  changeProposalIdInputSchema,
  changeProposalProductIdInputSchema,
  type ChangeProposal,
  type ChangeProposalAccessLabels,
  type RegisteredChangeProposalOperation,
} from './change-proposal.js';
import { isChangeProposalReference } from './change-proposal-group.js';
import { keyDownloadAddInputSchema, keyDownloadRemoveInputSchema, keyDownloadReplaceInputSchema } from './change-proposal-download.js';
import { newProductPriceSchema } from './commerce.js';
import { couponArchiveProposalInputSchema, couponCreateProposalInputSchema } from './coupon-proposal.js';
import {
  courseArchiveProposalInputSchema,
  courseCreateProposalInputSchema,
  courseRestoreProposalInputSchema,
  courseUpdateVariantsInputSchema,
} from './course-proposal.js';
import { lessonUpdateProposalInputSchema, moduleUpdateProposalInputSchema } from './course-rename.js';
import { lessonCreateProposalInputSchema, moduleCreateProposalInputSchema } from './course-structure.js';
import { lessonContentProposalInputSchema } from './lesson-content-proposal.js';
import { lessonDurationProposalInputSchema, lessonPreviewProposalInputSchema } from './lesson-flags-proposal.js';
import {
  accessItemSchema,
  newProductSchema,
  setProductAccessInputSchema,
  uniqueAccessItemsSchema,
  updateProductInputSchema,
  type AccessItem,
} from './product.js';
import { salesLinkDeleteInputSchema, salesLinkInputSchema, salesLinkUpdateSchema } from './sales-link.js';
import { shipxSetSenderInputSchema } from './shipx-sender-proposal.js';
import { shopSettingsPatchSchema } from './shop-settings.js';
import { adjustStockInputSchema, enableStockTrackingInputSchema, stockThresholdInputSchema } from './stock.js';
import { strictInput } from './strict-input.js';

export const strictNewProductInputSchema = strictInput(newProductSchema);
export const strictUpdateProductInputSchema = strictInput(updateProductInputSchema);
export const strictSetProductAccessInputSchema = strictInput(setProductAccessInputSchema);
export const strictNewProductPriceInputSchema = strictInput(newProductPriceSchema);
export const strictEnableStockTrackingInputSchema = strictInput(enableStockTrackingInputSchema);
export const strictAdjustStockInputSchema = strictInput(adjustStockInputSchema);
export const strictStockThresholdInputSchema = strictInput(stockThresholdInputSchema);
export const strictSalesLinkInputSchema = strictInput(salesLinkInputSchema);
export const strictSalesLinkUpdateInputSchema = strictInput(salesLinkUpdateSchema);
export const strictShopSettingsPatchInputSchema = strictInput(shopSettingsPatchSchema);

export const CHANGE_PROPOSAL_INPUT_SCHEMAS = {
  'product.create': strictInput(newProductSchema.extend({ accessItems: uniqueAccessItemsSchema.default([]) })),
  'product.update': strictUpdateProductInputSchema,
  'product.publish': strictInput(changeProposalIdInputSchema),
  'product.unpublish': strictInput(changeProposalIdInputSchema),
  'product.delete-draft': strictInput(changeProposalProductIdInputSchema),
  'price.create': strictNewProductPriceInputSchema,
  'price.deactivate': strictInput(changeProposalIdInputSchema),
  'stock.enable': strictEnableStockTrackingInputSchema,
  'stock.adjust': strictAdjustStockInputSchema,
  'stock.set-threshold': strictStockThresholdInputSchema,
  'sales-link.create': strictSalesLinkInputSchema,
  'sales-link.update': strictSalesLinkUpdateInputSchema,
  'sales-link.delete': strictInput(salesLinkDeleteInputSchema),
  'settings.update': strictShopSettingsPatchInputSchema,
  'product.set-access': strictSetProductAccessInputSchema,
  'shipx.set-sender': shipxSetSenderInputSchema,
  'download.add': strictInput(keyDownloadAddInputSchema),
  'download.replace': strictInput(keyDownloadReplaceInputSchema),
  'download.remove': strictInput(keyDownloadRemoveInputSchema),
  'course.create': courseCreateProposalInputSchema,
  'course.update': courseUpdateVariantsInputSchema,
  'course.archive': courseArchiveProposalInputSchema,
  'course.restore': courseRestoreProposalInputSchema,
  'lesson.create': lessonCreateProposalInputSchema,
  'module.create': moduleCreateProposalInputSchema,
  'lesson.update': lessonUpdateProposalInputSchema,
  'lesson.update-content': lessonContentProposalInputSchema,
  'lesson.set-duration': lessonDurationProposalInputSchema,
  'lesson.set-preview': lessonPreviewProposalInputSchema,
  'module.update': moduleUpdateProposalInputSchema,
  'coupon.create': couponCreateProposalInputSchema,
  'coupon.archive': couponArchiveProposalInputSchema,
} as const satisfies Record<RegisteredChangeProposalOperation, z.ZodTypeAny>;

const storedAccessItemsSchema = z.array(accessItemSchema).nullable().transform((items) => items ?? []);

export interface ChangeProposalAccessChange {
  before: AccessItem[];
  after: AccessItem[];
}

export const changeProposalAccessChange = (proposal: Pick<ChangeProposal, 'operation' | 'effect'>): ChangeProposalAccessChange | null => {
  if (proposal.operation !== 'product.set-access') return null;
  const change = proposal.effect['accessItems'];
  if (change === undefined || !('before' in change)) return null;
  const before = storedAccessItemsSchema.safeParse(change.before);
  const after = storedAccessItemsSchema.safeParse(change.after);
  return before.success && after.success ? { before: before.data, after: after.data } : null;
};

export const changeProposalCreatedProductAccess = (proposal: Pick<ChangeProposal, 'operation' | 'effect'>): AccessItem[] | null => {
  if (proposal.operation !== 'product.create') return null;
  const change = proposal.effect['accessItems'];
  if (change === undefined || !('before' in change) || change.before !== null) return null;
  const after = z.array(accessItemSchema).min(1).safeParse(change.after);
  return after.success ? after.data : null;
};

export const changeProposalGroupStepAccess = (
  labels: ChangeProposalAccessLabels | undefined,
  earlier: readonly Pick<ChangeProposal, 'operation' | 'target'>[],
) => {
  const archived = new Set(labels?.archivedCourses);
  for (const { operation, target } of earlier) {
    if (target.kind !== 'course' || target.id === null) continue;
    if (operation === 'course.archive') archived.add(target.id);
    if (operation === 'course.restore') archived.delete(target.id);
  }
  const archivedCourses = [...archived];
  return { labels: labels === undefined ? undefined : { ...labels, archivedCourses }, archivedCourses };
};

export const changeProposalAccessUnavailable = (
  items: readonly AccessItem[],
  labels?: ChangeProposalAccessLabels,
  archivedCourses: readonly string[] = labels?.archivedCourses ?? [],
): boolean => {
  const ids = accessItemIds(items);
  if (ids.courseIds.some((id) => archivedCourses.includes(id))) return true;
  if (labels === undefined) return false;
  const missing = (kind: 'courses' | 'modules' | 'lessons', values: readonly string[]) =>
    values.some((id) => !isChangeProposalReference(id) && (labels[kind].find((entry) => entry.id === id)?.title ?? null) === null);
  return missing('courses', ids.courseIds) || missing('modules', ids.moduleIds) || missing('lessons', ids.lessonIds);
};

export interface AccessItemIds {
  courseIds: string[];
  moduleIds: string[];
  lessonIds: string[];
}

export const accessItemIds = (items: readonly AccessItem[]): AccessItemIds => ({
  courseIds: [...new Set(items.map((item) => item.courseId))],
  moduleIds: [...new Set(items.flatMap((item) => item.level === 'modules' ? item.moduleIds : item.level === 'course' ? item.excludedModuleIds ?? [] : []))],
  lessonIds: [...new Set(items.flatMap((item) => item.level === 'lessons' ? item.lessonIds : []))],
});
