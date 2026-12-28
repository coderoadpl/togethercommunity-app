import type { Messages } from '../../i18n/index.js';

export interface StudioDestination {
  id: string;
  label: string;
  to: string;
  group?: string;
}

type StudioSection = 'dashboard' | 'products' | 'sales' | 'courses' | 'members' | 'spaces' | 'marketingCampaigns' | 'integrations' | 'settings';

export const studioSection = (pathname: string): StudioSection | null => {
  if (/^\/panel\/?$/.test(pathname)) return 'dashboard';
  if (/^\/panel\/(products|sales\/coupons)(\/|$)/.test(pathname)) return 'products';
  if (/^\/panel\/(sales|orders)(\/|$)/.test(pathname)) return 'sales';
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
    { id: 'campaigns', label: t.sections.marketingCampaigns, to: '/panel/marketing/campaigns', group: 'campaigns' },
    { id: 'layouts', label: t.sections.marketingLayouts, to: '/panel/marketing/layouts', group: 'campaigns' },
    { id: 'activity', label: t.sections.marketingActivity, to: '/panel/marketing/activity', group: 'campaigns' },
    { id: 'contacts', label: t.sections.marketingContacts, to: '/panel/marketing/contacts', group: 'contacts' },
    { id: 'lists', label: t.sections.marketingLists, to: '/panel/marketing/lists', group: 'contacts' },
    { id: 'forms', label: t.sections.marketingForms, to: '/panel/marketing/forms', group: 'forms' },
    { id: 'surveys', label: t.sections.surveys, to: '/panel/marketing/surveys', group: 'forms' },
    { id: 'sends', label: t.sections.marketingSends, to: '/panel/marketing/sends', group: 'sends' },
    { id: 'consents', label: t.sections.marketingConsents, to: '/panel/marketing/consents', group: 'consents' },
    { id: 'documents', label: t.sections.marketingDocuments, to: '/panel/marketing/documents', group: 'consents' },
  ],
});

export const groupedSubsections = (destinations: StudioDestination[]): StudioDestination[][] => {
  const groups: StudioDestination[][] = [];
  const byKey = new Map<string, StudioDestination[]>();
  for (const destination of destinations) {
    const key = destination.group ?? destination.id;
    const existing = byKey.get(key);
    if (existing === undefined) {
      const bucket = [destination];
      byKey.set(key, bucket);
      groups.push(bucket);
    } else {
      existing.push(destination);
    }
  }
  return groups;
};

export const activeSubsection = (pathname: string, destinations: StudioDestination[]): string | false =>
  [...destinations].sort((a, b) => b.to.length - a.to.length)
    .find(({ to }) => pathname === to || pathname.startsWith(`${to}/`))?.to ?? false;
