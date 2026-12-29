import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import { MEMBER_ROUTE_PATHS } from '#core/contract/index.js';
import { EMAIL_CHANGE_CONFIRM_PATH, HOSTED_CART_PATH } from '#core/domain/index.js';

import { BrandLoader } from './components/layout/BrandLoader.js';
import { LanguageSwitcher } from './components/ui/LanguageSwitcher.js';
import { validateOrdersSearch } from './features/home/sales/order-filters.js';
import { validateContactImportSearch, validateSendDetailSearch, validateSendsSearch } from './features/home/marketing/marketing-search.js';
import { validateLessonSearch } from './features/member/lesson-search.js';
import { hostRootRedirect, servedRoutes, type HostSurfaces } from './host-surfaces.js';
import { useTranslations } from './i18n/index.js';
import { OAUTH2_CONSENT_PATH, OAUTH2_ERROR_PATH, PLATFORM_SIGN_IN_CLIENTS_PATH, validateLoginSearch } from './lib/auth-return.js';
import { RouteErrorFallback } from './RouteErrorFallback.js';
import { RouteNotFound } from './features/tenant-not-found/RouteNotFound.js';
import { validateAccountSearch } from './routes/member-search.js';

const home = () => import('./routes/home.js');
const login = () => import('./routes/login.js');
const register = () => import('./routes/register.js');
const forgotPassword = () => import('./routes/forgot-password.js');
const resetPassword = () => import('./routes/reset-password.js');
const confirmEmailChange = () => import('./routes/confirm-email-change.js');
const checkout = () => import('./routes/checkout.js');
const survey = () => import('./routes/survey.js');
const member = () => import('./routes/member.js');
const panel = () => import('./routes/panel.js');
const panelMarketing = () => import('./routes/panel-marketing.js');

const RoutePending = () => <BrandLoader caption={useTranslations().common.loading} />;

const validateNotificationsSearch = (search: Record<string, unknown>): { filter?: 'unread' } =>
  search['filter'] === 'unread' ? { filter: 'unread' } : {};

export const createAppRouter = (surfaces: HostSurfaces, options: { history?: RouterHistory } = {}) => {
  const served = servedRoutes(surfaces);
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <LanguageSwitcher />
        <Outlet />
      </>
    ),
  });

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: lazyRouteComponent(home, 'HomeRoute'),
  });
  const rootRedirect = hostRootRedirect(surfaces);
  const rootRedirectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    beforeLoad: () => {
      if (rootRedirect !== null) throw redirect({ href: rootRedirect, replace: true });
    },
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    validateSearch: validateLoginSearch,
    component: lazyRouteComponent(login, 'LoginRoute'),
  });
  const oauthConsentRoute = createRoute({ getParentRoute: () => rootRoute, path: OAUTH2_CONSENT_PATH, component: lazyRouteComponent(() => import('./routes/oauth.consent.js'), 'OAuthConsentRoute') });
  const oauthErrorRoute = createRoute({ getParentRoute: () => rootRoute, path: OAUTH2_ERROR_PATH, component: lazyRouteComponent(() => import('./routes/oauth.error.js'), 'OAuthErrorRoute') });
  const platformSignInClientsRoute = createRoute({ getParentRoute: () => rootRoute, path: PLATFORM_SIGN_IN_CLIENTS_PATH, component: lazyRouteComponent(() => import('./routes/platform.sign-in-clients.js'), 'PlatformSignInClients') });
  const salesLinkOfferRoute = createRoute({ getParentRoute: () => rootRoute, path: '/offer/$slug', component: lazyRouteComponent(checkout, 'SalesLinkOfferRoute') });
  const cartCheckoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: HOSTED_CART_PATH,
    component: lazyRouteComponent(() => import('./features/checkout/CartCheckoutPage.js'), 'CartCheckoutPage'),
  });
  const checkoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/checkout/$productRef',
    component: lazyRouteComponent(checkout, 'CheckoutRoute'),
  });
  const memberShellRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: 'member-shell',
    component: lazyRouteComponent(member, 'MemberShellRoute'),
  });
  const startRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/start',
    component: lazyRouteComponent(member, 'StartRoute'),
  });
  const searchRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/search',
    component: lazyRouteComponent(member, 'SearchRoute'),
  });
  const myCoursesRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.courseList,
    component: lazyRouteComponent(member, 'MyCoursesRoute'),
  });
  const myProductsRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/my/products',
    component: lazyRouteComponent(member, 'MyProductsRoute'),
  });
  const courseRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/my/course/$productId',
    component: lazyRouteComponent(member, 'CourseRoute'),
  });
  const courseStructureRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.course,
    component: lazyRouteComponent(member, 'CourseStructureRoute'),
  });
  const lessonPlayerRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.lesson,
    validateSearch: validateLessonSearch,
    component: lazyRouteComponent(member, 'LessonPlayerRoute'),
  });
  const lessonEditionRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/my/courses/$courseId/lessons/$lessonId/editions/$number',
    validateSearch: validateLessonSearch,
    component: lazyRouteComponent(member, 'LessonPlayerRoute'),
  });
  const registerRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/register',
    component: lazyRouteComponent(register, 'RegisterRoute'),
  });
  const forgotPasswordRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/forgot-password',
    component: lazyRouteComponent(forgotPassword, 'ForgotPasswordRoute'),
  });
  const resetPasswordRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/reset-password',
    component: lazyRouteComponent(resetPassword, 'ResetPasswordRoute'),
  });
  const confirmEmailChangeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: EMAIL_CHANGE_CONFIRM_PATH,
    component: lazyRouteComponent(confirmEmailChange, 'ConfirmEmailChangeRoute'),
  });
  const accountRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/account',
    validateSearch: validateAccountSearch,
    component: lazyRouteComponent(member, 'MemberAccountRoute'),
  });
  const notificationsRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/notifications',
    validateSearch: validateNotificationsSearch,
    component: lazyRouteComponent(member, 'NotificationsRoute'),
  });
  const messagesRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/messages',
    component: lazyRouteComponent(member, 'MessagesRoute'),
  });
  const conversationRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.conversation,
    component: lazyRouteComponent(member, 'ConversationRoute'),
  });
  const communityRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: '/community',
    component: lazyRouteComponent(member, 'CommunityRoute'),
  });
  const spaceFeedRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.communitySpace,
    component: lazyRouteComponent(member, 'SpaceFeedRoute'),
  });
  const spaceThreadRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.communityPost,
    component: lazyRouteComponent(member, 'SpaceThreadRoute'),
  });
  const communityEventRoute = createRoute({
    getParentRoute: () => memberShellRoute,
    path: MEMBER_ROUTE_PATHS.communityEvent,
    component: lazyRouteComponent(member, 'CommunityEventRoute'),
  });

  const panelLayoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel',
    component: lazyRouteComponent(panel, 'PanelLayout'),
    notFoundComponent: RouteNotFound,
  });
  const panelIndexRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: '/',
    component: lazyRouteComponent(panel, 'PanelIndexRoute'),
  });
  const panelNotificationsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'notifications',
    validateSearch: validateNotificationsSearch,
    component: lazyRouteComponent(panel, 'PanelNotificationsRoute'),
  });
  const panelSalesLinksRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'products/sales-links', component: lazyRouteComponent(panel, 'SalesLinksPanel') });
  const panelProductsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'products',
    component: lazyRouteComponent(panel, 'PanelProductsRoute'),
  });
  const panelProductCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'products/new',
    component: lazyRouteComponent(panel, 'PanelProductCreateRoute'),
  });
  const panelProductDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'products/$productId',
    component: lazyRouteComponent(panel, 'PanelProductDetailRoute'),
  });
  const panelProposalsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'proposals',
    component: lazyRouteComponent(panel, 'PanelProposalsRoute'),
  });
  const panelCoursesRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'courses',
    component: lazyRouteComponent(panel, 'PanelCoursesRoute'),
  });
  const panelCourseCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'courses/new',
    component: lazyRouteComponent(panel, 'PanelCourseCreateRoute'),
  });
  const panelModuleCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'courses/$courseId/modules/new',
    component: lazyRouteComponent(panel, 'PanelModuleCreateRoute'),
  });
  const panelCourseDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'courses/$courseId',
    component: lazyRouteComponent(panel, 'PanelCourseDetailRoute'),
  });
  const panelLessonsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'lessons',
    component: lazyRouteComponent(panel, 'PanelLessonsRoute'),
  });
  const panelLessonCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'lessons/new',
    component: lazyRouteComponent(panel, 'PanelLessonCreateRoute'),
  });
  const panelLessonEditRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'lessons/$lessonId',
    component: lazyRouteComponent(panel, 'PanelLessonEditRoute'),
  });
  const panelMembersRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'members',
    component: lazyRouteComponent(panel, 'PanelMembersRoute'),
  });
  const panelReportsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'reports',
    component: lazyRouteComponent(panel, 'PanelReportsRoute'),
  });
  const panelMemberDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'members/$memberId',
    component: lazyRouteComponent(panel, 'PanelMemberDetailRoute'),
  });
  const panelSpacesRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces',
    component: lazyRouteComponent(panel, 'PanelSpacesRoute'),
  });
  const panelSpaceCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces/new',
    component: lazyRouteComponent(panel, 'PanelSpaceCreateRoute'),
  });
  const panelSpaceDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces/$spaceId',
    component: lazyRouteComponent(panel, 'PanelSpaceDetailRoute'),
  });
  const panelSpaceEventsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces/$spaceId/events',
    component: lazyRouteComponent(panel, 'PanelSpaceEventsRoute'),
  });
  const panelEventCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces/$spaceId/events/new',
    component: lazyRouteComponent(panel, 'PanelEventCreateRoute'),
  });
  const panelEventEditRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'spaces/$spaceId/events/$eventId',
    component: lazyRouteComponent(panel, 'PanelEventEditRoute'),
  });
  const panelSalesRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'sales',
    validateSearch: validateOrdersSearch,
    component: lazyRouteComponent(panel, 'PanelSalesRoute'),
  });
  const panelOrderVerificationRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'orders/verify/$token',
    component: lazyRouteComponent(panel, 'PanelOrderVerificationRoute'),
  });
  const panelOrderLookupRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'orders/verify',
    component: lazyRouteComponent(panel, 'PanelOrderVerificationRoute'),
  });
  const panelOrderDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'sales/$orderId',
    component: lazyRouteComponent(panel, 'PanelOrderDetailRoute'),
  });
  const panelCouponsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'sales/coupons',
    component: lazyRouteComponent(panel, 'PanelCouponsRoute'),
  });
  const panelCouponCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'sales/coupons/new',
    component: lazyRouteComponent(panel, 'PanelCouponCreateRoute'),
  });
  const panelCouponDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'sales/coupons/$couponId',
    component: lazyRouteComponent(panel, 'PanelCouponDetailRoute'),
  });
  const panelIntegrationsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'integrations',
    component: lazyRouteComponent(panel, 'PanelIntegrationsRoute'),
  });
  const panelSettingsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'settings',
    component: lazyRouteComponent(panel, 'PanelSettingsRoute'),
  });
  const panelRedirectsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'settings/redirects',
    component: lazyRouteComponent(panel, 'PanelRedirectsRoute'),
  });
  const panelMarketingContactsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts', component: lazyRouteComponent(panelMarketing, 'ContactsPanel') });
  const panelMarketingContactImportRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts/import', component: lazyRouteComponent(panelMarketing, 'ContactImportWizard'), validateSearch: validateContactImportSearch });
  const panelMarketingContactDetailRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts/$contactId', component: lazyRouteComponent(panelMarketing, 'ContactDetailPanel') });
  const publicSurveyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/survey/$slug', component: lazyRouteComponent(survey, 'SurveyRoute') });
  const panelSurveysRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/surveys', component: lazyRouteComponent(panel, 'SurveysPanel') });
  const panelMarketingFormsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/forms', component: lazyRouteComponent(panelMarketing, 'SignupFormsPanel') });
  const panelMarketingListsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists', component: lazyRouteComponent(panelMarketing, 'ListsPanel') });
  const panelMarketingListCreateRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists/new', component: lazyRouteComponent(panelMarketing, 'ListCreatePanel') });
  const panelMarketingListDetailRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists/$listId', component: lazyRouteComponent(panelMarketing, 'ListDetailPanel') });
  const panelMarketingCampaignsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/campaigns',
    component: lazyRouteComponent(panelMarketing, 'CampaignsPanel'),
  });
  const panelMarketingSendsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/sends',
    validateSearch: validateSendsSearch,
    component: lazyRouteComponent(panelMarketing, 'SendsPanel'),
  });
  const panelMarketingActivityRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/activity',
    component: lazyRouteComponent(panelMarketing, 'SchedulerActivityPanel'),
  });
  const panelMarketingActivityDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/activity/$runId',
    component: lazyRouteComponent(panelMarketing, 'SchedulerActivityDetailPage'),
  });
  const panelMarketingSendDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/sends/$kind/$sendId',
    validateSearch: validateSendDetailSearch,
    component: lazyRouteComponent(panelMarketing, 'SendDetailPage'),
  });
  const panelMarketingCampaignCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/campaigns/new',
    component: lazyRouteComponent(panelMarketing, 'CampaignCreatePage'),
  });
  const panelMarketingCampaignDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/campaigns/$campaignId',
    component: lazyRouteComponent(panelMarketing, 'CampaignDetailPage'),
  });
  const panelMarketingConsentsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/consents',
    component: lazyRouteComponent(panelMarketing, 'ConsentsPanel'),
  });
  const panelMarketingConsentCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/consents/new',
    component: lazyRouteComponent(panelMarketing, 'ConsentCreatePage'),
  });
  const panelMarketingConsentDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/consents/$consentId',
    component: lazyRouteComponent(panelMarketing, 'ConsentDetailPage'),
  });
  const panelMarketingDocumentsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/documents',
    component: lazyRouteComponent(panelMarketing, 'DocumentsPanel'),
  });
  const panelMarketingDocumentCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/documents/new',
    component: lazyRouteComponent(panelMarketing, 'DocumentCreatePage'),
  });
  const panelMarketingDocumentDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/documents/$documentId',
    component: lazyRouteComponent(panelMarketing, 'DocumentDetailPage'),
  });
  const panelMarketingLayoutsRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/layouts',
    component: lazyRouteComponent(panelMarketing, 'LayoutsPanel'),
  });
  const panelMarketingLayoutCreateRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/layouts/new',
    component: lazyRouteComponent(panelMarketing, 'LayoutCreatePage'),
  });
  const panelMarketingLayoutDetailRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/layouts/$layoutId',
    component: lazyRouteComponent(panelMarketing, 'LayoutDetailPage'),
  });
  const panelMarketingSettingsRedirectRoute = createRoute({
    getParentRoute: () => panelLayoutRoute,
    path: 'marketing/settings',
    component: lazyRouteComponent(panel, 'PanelMarketingSettingsRedirectRoute'),
  });

  const memberRoutes = served('', [
    startRoute,
    searchRoute,
    myCoursesRoute,
    myProductsRoute,
    courseRoute,
    courseStructureRoute,
    lessonPlayerRoute,
    lessonEditionRoute,
    accountRoute,
    notificationsRoute,
    messagesRoute,
    conversationRoute,
    communityRoute,
    spaceFeedRoute,
    spaceThreadRoute,
    communityEventRoute,
  ]);
  const panelRoutes = served('/panel/', [
    panelIndexRoute,
    panelNotificationsRoute,
    panelProductsRoute,
    panelSalesLinksRoute,
    panelProductCreateRoute,
    panelProductDetailRoute,
    panelProposalsRoute,
    panelCoursesRoute,
    panelCourseCreateRoute,
    panelModuleCreateRoute,
    panelCourseDetailRoute,
    panelLessonsRoute,
    panelLessonCreateRoute,
    panelLessonEditRoute,
    panelMembersRoute,
    panelReportsRoute,
    panelMemberDetailRoute,
    panelSpacesRoute,
    panelSpaceCreateRoute,
    panelSpaceDetailRoute,
    panelSpaceEventsRoute,
    panelEventCreateRoute,
    panelEventEditRoute,
    panelSalesRoute,
    panelOrderDetailRoute,
    panelOrderVerificationRoute,
    panelOrderLookupRoute,
    panelCouponsRoute,
    panelCouponCreateRoute,
    panelCouponDetailRoute,
    panelIntegrationsRoute,
    panelSettingsRoute,
    panelRedirectsRoute,
    panelMarketingActivityRoute,
    panelMarketingActivityDetailRoute,
    panelMarketingSendsRoute,
    panelMarketingSendDetailRoute,
    panelMarketingContactsRoute,
    panelMarketingContactImportRoute,
    panelMarketingContactDetailRoute,
    panelMarketingListsRoute,
    panelMarketingFormsRoute,
    panelSurveysRoute,
    panelMarketingListCreateRoute,
    panelMarketingListDetailRoute,
    panelMarketingCampaignsRoute,
    panelMarketingCampaignCreateRoute,
    panelMarketingCampaignDetailRoute,
    panelMarketingConsentsRoute,
    panelMarketingConsentCreateRoute,
    panelMarketingConsentDetailRoute,
    panelMarketingDocumentsRoute,
    panelMarketingDocumentCreateRoute,
    panelMarketingDocumentDetailRoute,
    panelMarketingLayoutsRoute,
    panelMarketingLayoutCreateRoute,
    panelMarketingLayoutDetailRoute,
    panelMarketingSettingsRedirectRoute,
  ]);
  return createRouter({
    ...options,
    defaultPreload: 'intent',
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: RouteErrorFallback,
    defaultNotFoundComponent: RouteNotFound,
    routeTree: rootRoute.addChildren([
      ...(rootRedirect === null ? [] : [rootRedirectRoute]),
      ...served('', [
        indexRoute,
        publicSurveyRoute,
        loginRoute,
        oauthConsentRoute,
        oauthErrorRoute,
        platformSignInClientsRoute,
        cartCheckoutRoute,
        checkoutRoute,
        salesLinkOfferRoute,
        registerRoute,
        forgotPasswordRoute,
        resetPasswordRoute,
        confirmEmailChangeRoute,
      ]),
      ...(memberRoutes.length === 0 ? [] : [memberShellRoute.addChildren(memberRoutes)]),
      ...(panelRoutes.length === 0 ? [] : [panelLayoutRoute.addChildren(panelRoutes)]),
    ]),
  });
};

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
