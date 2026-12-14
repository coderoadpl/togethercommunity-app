import type { Messages } from '../../i18n/index.js';

export interface StudioDestination {
  id: string;
  label: string;
  to: string;
}

type StudioSection = 'dashboard' | 'products' | 'sales' | 'courses' | 'members' | 'spaces' | 'marketingCampaigns' | 'integrations' | 'settings';

export const studioSection = (pathname: string): StudioSection | null => {
  if (/^\/panel\/?$/.test(pathname)) return 'dashboard';
  if (/^\/panel\/(products|sales\/coupons)(\/|$)/.test(pathname)) return 'products';
  if (/^\/panel\/sales(\/|$)/.test(pathname)) return 'sales';
  if (/^\/panel\/(courses|lessons)(\/|$)/.test(pathname)) return 'courses';
  if (/^\/panel\/members(\/|$)/.test(pathname)) return 'members';
  if (/^\/panel\/(spaces|reports)(\/|$)/.test(pathname)) return 'spaces';
  if (/^\/panel\/marketing(\/|$)/.test(pathname)) return 'marketingCampaigns';
  if (/^\/panel\/integrations(\/|$)/.test(pathname)) return 'integrations';
  if (/^\/panel\/settings(\/|$)/.test(pathname)) return 'settings';
  return null;
};

export const studioDestinations = (t: Messages): (StudioDestination & { id: StudioSection })[] => [
  { id: 'dashboard', label: t.sections.dashboard, to: '/panel' },
  { id: 'products', label: t.navigationGroups.offer, to: '/panel/products' },
  { id: 'sales', label: t.sections.sales, to: '/panel/sales' },
  { id: 'courses', label: t.sections.courses, to: '/panel/courses' },
  { id: 'members', label: t.sections.members, to: '/panel/members' },
  { id: 'spaces', label: t.navigationGroups.community, to: '/panel/spaces' },
  { id: 'marketingCampaigns', label: t.navigationGroups.marketing, to: '/panel/marketing/campaigns' },
  { id: 'integrations', label: t.sections.integrations, to: '/panel/integrations' },
  { id: 'settings', label: t.sections.settings, to: '/panel/settings' },
];

export const studioSubsections = (t: Messages): Record<string, StudioDestination[]> => ({
  products: [
    { id: 'product-list', label: t.sections.products, to: '/panel/products' },
    { id: 'sales-links', label: t.salesLinks.heading, to: '/panel/products/sales-links' },
    { id: 'coupons', label: t.sections.coupons, to: '/panel/sales/coupons' },
  ],
  courses: [
    { id: 'course-list', label: t.sections.courses, to: '/panel/courses' },
    { id: 'lessons', label: t.sections.lessons, to: '/panel/lessons' },
  ],
  spaces: [
    { id: 'space-list', label: t.sections.spaces, to: '/panel/spaces' },
    { id: 'reports', label: t.sections.reports, to: '/panel/reports' },
  ],
  marketingCampaigns: [
    { id: 'campaigns', label: t.sections.marketingCampaigns, to: '/panel/marketing/campaigns' },
    { id: 'layouts', label: t.sections.marketingLayouts, to: '/panel/marketing/layouts' },
    { id: 'activity', label: t.sections.marketingActivity, to: '/panel/marketing/activity' },
    { id: 'contacts', label: t.sections.marketingContacts, to: '/panel/marketing/contacts' },
    { id: 'lists', label: t.sections.marketingLists, to: '/panel/marketing/lists' },
    { id: 'forms', label: t.sections.marketingForms, to: '/panel/marketing/forms' },
    { id: 'surveys', label: t.sections.surveys, to: '/panel/marketing/surveys' },
    { id: 'sends', label: t.sections.marketingSends, to: '/panel/marketing/sends' },
    { id: 'consents', label: t.sections.marketingConsents, to: '/panel/marketing/consents' },
    { id: 'documents', label: t.sections.marketingDocuments, to: '/panel/marketing/documents' },
  ],
});

export const activeSubsection = (pathname: string, destinations: StudioDestination[]): string | false =>
  destinations.toSorted((a, b) => b.to.length - a.to.length)
    .find(({ to }) => pathname === to || pathname.startsWith(`${to}/`))?.to ?? false;
