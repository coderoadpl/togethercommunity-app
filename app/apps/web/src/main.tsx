import { SalesLinksPanel } from './features/home/sales-links/SalesLinksPanel.js';
import { SurveysPanel } from './features/home/surveys/SurveysPanel.js';
import { SurveyRoute } from './features/home/surveys/PublicSurveyPage.js';
import '@fontsource/fraunces/latin-400.css';
import '@fontsource/fraunces/latin-500.css';
import '@fontsource/fraunces/latin-600.css';
import '@fontsource/fraunces/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-ext-400.css';
import '@fontsource/inter/latin-ext-500.css';
import '@fontsource/inter/latin-ext-600.css';
import '@fontsource/inter/latin-ext-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/manrope/latin-400.css';
import '@fontsource/manrope/latin-500.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-ext-400.css';
import '@fontsource/manrope/latin-ext-500.css';
import '@fontsource/manrope/latin-ext-600.css';
import '@fontsource/manrope/latin-ext-700.css';
import '@fontsource/poppins/600.css';
import '@fontsource/poppins/700.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-600.css';
import '@fontsource/space-grotesk/latin-700.css';

import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { OAUTH2_CONSENT_PATH, OAUTH2_ERROR_PATH } from '#core/contract/oauth2.js';
import { MEMBER_ROUTE_PATHS } from '#core/contract/index.js';
import { HOSTED_CART_PATH } from '#core/domain/index.js';

import { TenantBrandingBoundary } from './branding.js';
import { AppChromeProvider } from './components/ui/app-chrome.js';
import { ErrorBoundary } from './components/ui/ErrorBoundary.js';
import { LanguageSwitcher } from './components/ui/LanguageSwitcher.js';
import { ToastProvider } from './components/ui/Toast.js';
import { LanguageProvider } from './i18n/index.js';
import { NotificationsTransportProvider } from './notifications-transport.js';
import { initWebObservability, reportError } from './observability.js';
import { queryClient } from './query-client.js';
import { RefreshSnackbar } from './RefreshSnackbar.js';
import { renderRootErrorFallback } from './RootErrorFallback.js';
import { TenantGate } from './features/tenant-not-found/TenantNotFoundPage.js';
import { CartCheckoutRoute, CheckoutRoute, SalesLinkOfferRoute } from './routes/checkout.js';
import { HomeRoute } from './routes/home.js';
import { LoginRoute, validateLoginSearch } from './routes/login.js';
import { OAuthConsentRoute } from './routes/oauth.consent.js';
import { OAuthErrorRoute } from './routes/oauth.error.js';
import { PlatformSignInClients } from './routes/platform.sign-in-clients.js';
import { PLATFORM_SIGN_IN_CLIENTS_PATH } from './lib/auth-return.js';
import {
  ContactsPanel,
  ContactDetailPanel,
  ContactImportWizard,
  validateContactImportSearch,
  ListsPanel,
  SignupFormsPanel,
  ListCreatePanel,
  ListDetailPanel,
  CampaignCreatePage,
  CampaignDetailPage,
  CampaignsPanel,
  ConsentCreatePage,
  ConsentDetailPage,
  ConsentsPanel,
  DocumentCreatePage,
  DocumentDetailPage,
  DocumentsPanel,
  LayoutCreatePage,
  LayoutDetailPage,
  LayoutsPanel,
  SchedulerActivityDetailPage,
  SchedulerActivityPanel,
  SendDetailPage,
  SendsPanel,
  validateSendDetailSearch,
  validateSendsSearch,
  validateOrdersSearch,
  PanelCourseDetailRoute,
  PanelCourseCreateRoute,
  PanelModuleCreateRoute,
  PanelCoursesRoute,
  PanelIndexRoute,
  PanelIntegrationsRoute,
  PanelNotificationsRoute,
  PanelLayout,
  PanelLessonsRoute,
  PanelLessonCreateRoute,
  PanelLessonEditRoute,
  PanelMarketingSettingsRedirectRoute,
  PanelMemberDetailRoute,
  PanelMembersRoute,
  PanelReportsRoute,
  PanelProductsRoute,
  PanelProductCreateRoute,
  PanelProductDetailRoute,
  PanelProposalsRoute,
  PanelSalesRoute,
  PanelOrderDetailRoute,
  PanelOrderVerificationRoute,
  PanelCouponsRoute,
  PanelCouponCreateRoute,
  PanelCouponDetailRoute,
  PanelRedirectsRoute,
  PanelSettingsRoute,
  PanelSpacesRoute,
  PanelSpaceCreateRoute,
  PanelSpaceDetailRoute,
  PanelSpaceEventsRoute,
  PanelEventCreateRoute,
  PanelEventEditRoute,
} from './routes/panel.js';
import {
  CommunityEventRoute,
  CommunityRoute,
  ConversationRoute,
  CourseRoute,
  CourseStructureRoute,
  LessonPlayerRoute,
  MemberAccountRoute,
  MemberShellRoute,
  MyCoursesRoute,
  MessagesRoute,
  MyProductsRoute,
  NotificationsRoute,
  SearchRoute,
  SpaceFeedRoute,
  SpaceThreadRoute,
  StartRoute,
  validateLessonSearch,
  validateAccountSearch,
} from './routes/member.js';
import { RegisterRoute } from './routes/register.js';
import { ForgotPasswordRoute } from './routes/forgot-password.js';
import { ResetPasswordRoute } from './routes/reset-password.js';
import { ThemeModeProvider } from './theme-mode.js';

/** Dev-only, lazy so the devtools chunk never reaches the production bundle. */
const ReactQueryDevtools = lazy(() =>
  import('@tanstack/react-query-devtools').then((module) => ({
    default: module.ReactQueryDevtools,
  })),
);

const devtoolsEnabled =
  import.meta.env.DEV && new URLSearchParams(window.location.search).get('devtools') !== '0';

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
  component: HomeRoute,
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: validateLoginSearch,
  component: LoginRoute,
});
const oauthConsentRoute = createRoute({ getParentRoute: () => rootRoute, path: OAUTH2_CONSENT_PATH, component: OAuthConsentRoute });
const oauthErrorRoute = createRoute({ getParentRoute: () => rootRoute, path: OAUTH2_ERROR_PATH, component: OAuthErrorRoute });
const platformSignInClientsRoute = createRoute({ getParentRoute: () => rootRoute, path: PLATFORM_SIGN_IN_CLIENTS_PATH, component: PlatformSignInClients });
const salesLinkOfferRoute = createRoute({ getParentRoute: () => rootRoute, path: '/offer/$slug', component: SalesLinkOfferRoute });
const cartCheckoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: HOSTED_CART_PATH,
  component: CartCheckoutRoute,
});
const checkoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/checkout/$productRef',
  component: CheckoutRoute,
});
const memberShellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'member-shell',
  component: MemberShellRoute,
});
const startRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/start',
  component: StartRoute,
});
const searchRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/search',
  component: SearchRoute,
});
const myCoursesRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.courseList,
  component: MyCoursesRoute,
});
const myProductsRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/my/products',
  component: MyProductsRoute,
});
const courseRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/my/course/$productId',
  component: CourseRoute,
});
const courseStructureRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.course,
  component: CourseStructureRoute,
});
const lessonPlayerRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.lesson,
  validateSearch: validateLessonSearch,
  component: LessonPlayerRoute,
});
const lessonEditionRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/my/courses/$courseId/lessons/$lessonId/editions/$number',
  validateSearch: validateLessonSearch,
  component: LessonPlayerRoute,
});
const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/register',
  component: RegisterRoute,
});
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordRoute,
});
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  component: ResetPasswordRoute,
});
const accountRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/account',
  validateSearch: validateAccountSearch,
  component: MemberAccountRoute,
});
const validateNotificationsSearch = (search: Record<string, unknown>): { filter?: 'unread' } =>
  search['filter'] === 'unread' ? { filter: 'unread' } : {};
const notificationsRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/notifications',
  validateSearch: validateNotificationsSearch,
  component: NotificationsRoute,
});
const messagesRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/messages',
  component: MessagesRoute,
});
const conversationRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.conversation,
  component: ConversationRoute,
});
const communityRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: '/community',
  component: CommunityRoute,
});
const spaceFeedRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.communitySpace,
  component: SpaceFeedRoute,
});
const spaceThreadRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.communityPost,
  component: SpaceThreadRoute,
});
const communityEventRoute = createRoute({
  getParentRoute: () => memberShellRoute,
  path: MEMBER_ROUTE_PATHS.communityEvent,
  component: CommunityEventRoute,
});

const panelLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/panel',
  component: PanelLayout,
});
const panelIndexRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: '/',
  component: PanelIndexRoute,
});
const panelNotificationsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'notifications',
  validateSearch: validateNotificationsSearch,
  component: PanelNotificationsRoute,
});
const panelSalesLinksRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'products/sales-links', component: SalesLinksPanel });
const panelProductsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'products',
  component: PanelProductsRoute,
});
const panelProductCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'products/new',
  component: PanelProductCreateRoute,
});
const panelProductDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'products/$productId',
  component: PanelProductDetailRoute,
});
const panelProposalsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'proposals',
  component: PanelProposalsRoute,
});
const panelCoursesRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'courses',
  component: PanelCoursesRoute,
});
const panelCourseCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'courses/new',
  component: PanelCourseCreateRoute,
});
const panelModuleCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'courses/$courseId/modules/new',
  component: PanelModuleCreateRoute,
});
const panelCourseDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'courses/$courseId',
  component: PanelCourseDetailRoute,
});
const panelLessonsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'lessons',
  component: PanelLessonsRoute,
});
const panelLessonCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'lessons/new',
  component: PanelLessonCreateRoute,
});
const panelLessonEditRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'lessons/$lessonId',
  component: PanelLessonEditRoute,
});
const panelMembersRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'members',
  component: PanelMembersRoute,
});
const panelReportsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'reports',
  component: PanelReportsRoute,
});
const panelMemberDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'members/$memberId',
  component: PanelMemberDetailRoute,
});
const panelSpacesRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces',
  component: PanelSpacesRoute,
});
const panelSpaceCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces/new',
  component: PanelSpaceCreateRoute,
});
const panelSpaceDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces/$spaceId',
  component: PanelSpaceDetailRoute,
});
const panelSpaceEventsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces/$spaceId/events',
  component: PanelSpaceEventsRoute,
});
const panelEventCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces/$spaceId/events/new',
  component: PanelEventCreateRoute,
});
const panelEventEditRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'spaces/$spaceId/events/$eventId',
  component: PanelEventEditRoute,
});
const panelSalesRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'sales',
  validateSearch: validateOrdersSearch,
  component: PanelSalesRoute,
});
const panelOrderVerificationRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'orders/verify/$token',
  component: PanelOrderVerificationRoute,
});
const panelOrderLookupRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'orders/verify',
  component: PanelOrderVerificationRoute,
});
const panelOrderDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'sales/$orderId',
  component: PanelOrderDetailRoute,
});
const panelCouponsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'sales/coupons',
  component: PanelCouponsRoute,
});
const panelCouponCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'sales/coupons/new',
  component: PanelCouponCreateRoute,
});
const panelCouponDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'sales/coupons/$couponId',
  component: PanelCouponDetailRoute,
});
const panelIntegrationsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'integrations',
  component: PanelIntegrationsRoute,
});
const panelSettingsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'settings',
  component: PanelSettingsRoute,
});
const panelRedirectsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'settings/redirects',
  component: PanelRedirectsRoute,
});
const panelMarketingContactsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts', component: ContactsPanel });
const panelMarketingContactImportRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts/import', component: ContactImportWizard, validateSearch: validateContactImportSearch });
const panelMarketingContactDetailRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/contacts/$contactId', component: ContactDetailPanel });
const publicSurveyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/survey/$slug', component: SurveyRoute });
const panelSurveysRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/surveys', component: SurveysPanel });
const panelMarketingFormsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/forms', component: SignupFormsPanel });
const panelMarketingListsRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists', component: ListsPanel });
const panelMarketingListCreateRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists/new', component: ListCreatePanel });
const panelMarketingListDetailRoute = createRoute({ getParentRoute: () => panelLayoutRoute, path: 'marketing/lists/$listId', component: ListDetailPanel });
const panelMarketingCampaignsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/campaigns',
  component: CampaignsPanel,
});
const panelMarketingSendsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/sends',
  validateSearch: validateSendsSearch,
  component: SendsPanel,
});
const panelMarketingActivityRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/activity',
  component: SchedulerActivityPanel,
});
const panelMarketingActivityDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/activity/$runId',
  component: SchedulerActivityDetailPage,
});
const panelMarketingSendDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/sends/$kind/$sendId',
  validateSearch: validateSendDetailSearch,
  component: SendDetailPage,
});
const panelMarketingCampaignCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/campaigns/new',
  component: CampaignCreatePage,
});
const panelMarketingCampaignDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/campaigns/$campaignId',
  component: CampaignDetailPage,
});
const panelMarketingConsentsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/consents',
  component: ConsentsPanel,
});
const panelMarketingConsentCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/consents/new',
  component: ConsentCreatePage,
});
const panelMarketingConsentDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/consents/$consentId',
  component: ConsentDetailPage,
});
const panelMarketingDocumentsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/documents',
  component: DocumentsPanel,
});
const panelMarketingDocumentCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/documents/new',
  component: DocumentCreatePage,
});
const panelMarketingDocumentDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/documents/$documentId',
  component: DocumentDetailPage,
});
const panelMarketingLayoutsRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/layouts',
  component: LayoutsPanel,
});
const panelMarketingLayoutCreateRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/layouts/new',
  component: LayoutCreatePage,
});
const panelMarketingLayoutDetailRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/layouts/$layoutId',
  component: LayoutDetailPage,
});
const panelMarketingSettingsRedirectRoute = createRoute({
  getParentRoute: () => panelLayoutRoute,
  path: 'marketing/settings',
  component: PanelMarketingSettingsRedirectRoute,
});

const router = createRouter({
  routeTree: rootRoute.addChildren([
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
    memberShellRoute.addChildren([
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
    ]),
    panelLayoutRoute.addChildren([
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
    ]),
  ]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

initWebObservability();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <ThemeModeProvider>
      <LanguageProvider>
        <AppChromeProvider>
          <CssBaseline />
          <ErrorBoundary fallback={renderRootErrorFallback} onError={reportError}>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <RefreshSnackbar />
                <NotificationsTransportProvider>
                  <TenantBrandingBoundary>
                    <TenantGate>
                      <RouterProvider router={router} />
                    </TenantGate>
                  </TenantBrandingBoundary>
                </NotificationsTransportProvider>
              </ToastProvider>
              {devtoolsEnabled ? (
                <Suspense fallback={null}>
                  <ReactQueryDevtools />
                </Suspense>
              ) : null}
            </QueryClientProvider>
          </ErrorBoundary>
        </AppChromeProvider>
      </LanguageProvider>
    </ThemeModeProvider>
  </StrictMode>,
);
