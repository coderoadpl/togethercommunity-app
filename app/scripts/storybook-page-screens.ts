import { SCREENS, type ScreenSpec } from './visual-screen-inventory.js';

const pageScreenNames = new Set([
  'login',
  'login-resolve-error',
  'login-tenant',
  'forgot-password',
  'reset-password',
  'reset-password-invalid',
  'checkout',
  'boot-splash',
  'lesson-locked',
  'course-not-found',
  'route-not-found',
  'anon-home-branded',
  'anon-home-tiles',
  'anon-course',
  'anon-space',
  'start',
  'start-menu-sheet',
  'search',
  'my-courses',
  'course',
  'course-long-curriculum',
  'my-products',
  'product-stub',
  'account',
  'lesson',
  'lesson-lightbox-light',
  'lesson-lightbox-dark',
  'lesson-long-module',
  'community',
  'space-feed',
  'panel-spaces',
  'panel-dashboard',
  'panel-settings-security',
  'panel-settings-team',
  'panel-settings-security-unusable-passkey',
  'panel-settings-domains',
  'panel-settings-storefront',
  'panel-settings-redirects',
  'panel-settings-redirects-edit',
  'panel-storage-wizard',
  'panel-storage-wizard-connection',
  'panel-lesson-attachments',
  'panel-products',
  'panel-product-downloads',
  'panel-coupons',
  'panel-coupon-create',
  'panel-coupon-detail',
  'panel-order-detail',
  'panel-order-billing-correction',
  'panel-order-ksef-invoice-preview',
  'panel-marketing-contacts',
  'panel-marketing-contact-detail',
  'panel-marketing-lists',
  'panel-marketing-contact-import',
  'panel-marketing-campaigns',
  'panel-marketing-activity',
  'panel-marketing-activity-detail',
  'panel-marketing-sends',
  'panel-marketing-send-detail',
  'panel-marketing-send-detail-auth',
  'panel-marketing-consents',
  'panel-marketing-documents',
  'panel-marketing-layouts',
  'panel-marketing-forms',
  'panel-integrations-email',
  'panel-courses',
  'panel-members',
  'panel-course',
  'member-detail',
  'member-email-timeline',
]);

export const pageScreens: readonly ScreenSpec[] = [...pageScreenNames].map((name) => {
  const screen = SCREENS.find((entry) => entry.name === name);
  if (!screen) throw new Error(`Missing page screen ${name}`);
  return screen;
});

export const serverHtmlScreenNames = new Set([
  'hosted-legal-document',
  'marketing-preferences',
  'marketing-confirmation-success',
  'marketing-confirmation-expired',
  'marketing-signup-form',
  'marketing-signup-thanks',
]);

export const pageStoryId = (screen: string, viewport: string): string => {
  if (screen === 'panel-order-billing-correction') return `panel-order-detail--billing-correction-${viewport}`;
  if (screen === 'panel-order-ksef-invoice-preview') return `panel-order-detail--ksef-invoice-preview-${viewport}`;
  if (screen === 'lesson-lightbox-light' || screen === 'lesson-lightbox-dark') {
    return `pages-lessonplayer--lightbox-${screen.endsWith('dark') ? 'dark' : 'light'}-${viewport}`;
  }
  if (screen === 'lesson-long-module') return `pages-lessonplayer--long-module-${viewport}`;
  const title = { lesson: 'lessonplayer', start: 'start', 'space-feed': 'spacefeed', 'hosted-legal-document': 'hostedlegaldocument' }[screen];
  return title ? `pages-${title}--light-${viewport === 'desktop' ? 'desktop' : 'mobile'}` : `${screen}--shadcn--${viewport}`;
};
