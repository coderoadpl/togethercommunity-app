import { useSearch } from '@tanstack/react-router';

import { DashboardPanel } from '../features/home/DashboardPanel.js';
import { usePanelContext } from '../features/home/panel-context.js';
import { NotificationsPage } from '../features/member/NotificationsPage.js';
import { OnboardingChecklist, TenantSetupChecklist } from '../features/onboarding/index.js';

export { PanelLayout } from '../features/home/PanelLayout.js';
export {
  PanelCourseDetailRoute,
  PanelCourseCreateRoute,
  PanelModuleCreateRoute,
  PanelCoursesRoute,
  PanelIntegrationsRoute,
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
} from '../features/home/panel-routes.js';
export { SalesLinksPanel } from '../features/home/sales-links/SalesLinksPanel.js';
export { SurveysPanel } from '../features/home/surveys/SurveysPanel.js';

/**
 * The onboarding checklists are composed here, not inside the home feature:
 * features are import-islands, and this route is the feature's only mount —
 * delete `features/onboarding/` and this import to drop it wholesale.
 */
export const PanelIndexRoute = () => {
  const { tenant, email } = usePanelContext();
  const scope = `${tenant.id}:${email}`;
  return <DashboardPanel setup={<TenantSetupChecklist key={scope} />} gettingStarted={<OnboardingChecklist key={scope} />} />;
};

export const PanelNotificationsRoute = () => {
  const { filter } = useSearch({ strict: false });
  return (
    <NotificationsPage
      filter={filter === 'unread' ? 'unread' : 'all'}
      basePath="/panel/notifications"
    />
  );
};
