import { endedByConcurrentSession } from '#adapters/db/pg-errors.js';
import { API_ROUTES, SHOP_ASSETS_ROUTES, SHOP_CATALOG_ROUTES, SHOP_COUPON_ROUTES } from '#core/contract/index.js';
import { appError, type AppError } from '#core/domain/index.js';

import { isSafeMethod } from './request-origin-policy.js';
import { routePathMatches } from './route-path-matches.js';

const RETRY_AFTER_SECONDS = 5;

const SEGMENTS_WITH_UNCHANGED_ANSWERS: ReadonlySet<string> = new Set([
  'webhook', 'webhooks', 'furgonetka', 'shipx',
  'stripe', 'checkout', 'payment-config', 'purchase-smoke', 'reconciliation', 'refund-preview', 'rejected-payments',
  'auth', 'auth-config', 'auth-resolve', 'oauth2',
  'internal', 'dev',
]);

export const ALL_OR_NOTHING_WRITES: ReadonlyArray<{ method: string; path: string }> = [
  API_ROUTES.studentLessonComplete, API_ROUTES.studentLessonUncomplete, API_ROUTES.studentLastViewed,
  API_ROUTES.threadSubscribe, API_ROUTES.threadMute,
  API_ROUTES.spaceFollow, API_ROUTES.spaceUnfollow, API_ROUTES.spaceSeen, API_ROUTES.spacesDelete,
  API_ROUTES.eventRsvp, API_ROUTES.eventsUpdate, API_ROUTES.eventsDelete,
  API_ROUTES.postsReact, API_ROUTES.postsUnreact, API_ROUTES.postsReport, API_ROUTES.postsPin, API_ROUTES.postsDelete, API_ROUTES.postsPurge,
  API_ROUTES.notificationRead, API_ROUTES.notificationsReadAll, API_ROUTES.messagesBlock, API_ROUTES.messagesUnblock,
  API_ROUTES.removePushDevice, API_ROUTES.onboardingDismiss, API_ROUTES.saveListLayout, API_ROUTES.resetListLayout,
  API_ROUTES.surfaceAssignmentSet, API_ROUTES.surfaceAssignmentClear, API_ROUTES.memberProgressReset,
  API_ROUTES.modulesCreate, API_ROUTES.modulesUpdate, API_ROUTES.modulesAttach, API_ROUTES.modulesDetach, API_ROUTES.lessonEditionUnmark,
  API_ROUTES.submitSurvey, API_ROUTES.createSurvey, API_ROUTES.updateSurvey, API_ROUTES.deleteSurvey, API_ROUTES.previewSurveyEnding,
  API_ROUTES.productStockEnable, API_ROUTES.productStockAdjust, API_ROUTES.productStockThreshold,
  SHOP_CATALOG_ROUTES.enableProductStock, SHOP_CATALOG_ROUTES.adjustProductStock, SHOP_CATALOG_ROUTES.setProductStockThreshold,
  API_ROUTES.couponsCreate, API_ROUTES.couponArchive, SHOP_COUPON_ROUTES.createCoupon, SHOP_COUPON_ROUTES.archiveCoupon,
  API_ROUTES.createSalesLink, API_ROUTES.updateSalesLink, API_ROUTES.deleteSalesLink,
  SHOP_ASSETS_ROUTES.createSalesLink, SHOP_ASSETS_ROUTES.updateSalesLink, SHOP_ASSETS_ROUTES.deleteSalesLink,
  API_ROUTES.correctOrderPersonalization,
  API_ROUTES.upsertMarketingContact, API_ROUTES.updateMarketingContact, API_ROUTES.archiveMarketingContact, API_ROUTES.restoreMarketingContact,
  API_ROUTES.m2mUpsertMarketingContact, API_ROUTES.m2mUpdateMarketingContact, API_ROUTES.m2mArchiveMarketingContact, API_ROUTES.m2mRestoreMarketingContact,
  API_ROUTES.createMarketingList, API_ROUTES.updateMarketingList, API_ROUTES.archiveMarketingList,
  API_ROUTES.addMarketingListContacts, API_ROUTES.removeMarketingListContacts,
  API_ROUTES.m2mCreateMarketingList, API_ROUTES.m2mUpdateMarketingList, API_ROUTES.m2mArchiveMarketingList,
  API_ROUTES.m2mAddMarketingListContacts, API_ROUTES.m2mRemoveMarketingListContacts,
  API_ROUTES.createMarketingSignupForm, API_ROUTES.updateMarketingSignupForm,
  API_ROUTES.marketingStaffSuppressionsCreate, API_ROUTES.marketingSuppressionsCreate,
  API_ROUTES.marketingConsentDefinitionsCreate, API_ROUTES.marketingConsentDefinitionUpdate,
  API_ROUTES.marketingDocumentsCreate, API_ROUTES.marketingDocumentUpdate, API_ROUTES.marketingCampaignUncertainResolve,
];

const isRepeatableRead = (method: string, path: string): boolean =>
  isSafeMethod(method)
  && path.startsWith('/api/')
  && !path.split('/').some((segment) => SEGMENTS_WITH_UNCHANGED_ANSWERS.has(segment))
  && !routePathMatches(API_ROUTES.memberProductDownload.path, path);

const isAllOrNothingWrite = (method: string, path: string): boolean =>
  ALL_OR_NOTHING_WRITES.some((route) => route.method === method && routePathMatches(route.path, path));

export const lockErrorAnswer = (error: unknown, { method, path }: { method: string; path: string }): AppError | null =>
  endedByConcurrentSession(error) && (isRepeatableRead(method, path) || isAllOrNothingWrite(method, path))
    ? appError('unavailable', 'The service is busy; retry the request', { retryAfterSeconds: RETRY_AFTER_SECONDS })
    : null;
