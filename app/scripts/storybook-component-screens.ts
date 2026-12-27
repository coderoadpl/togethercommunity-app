import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { en } from '../apps/web/src/i18n/en.js';
import { repaintLocator, repaintPanelSidebarOnDesktop, visible, type ScreenSpec } from './visual-screen-inventory.js';

const storyByScreen: ReadonlyMap<string, string> = new Map([
  ['refund-running-subscription', 'panel-order-refund--running-subscription'],
  ['refund-unverified-subscription', 'panel-order-refund--unverified-subscription'],
  ['anon-home-builtin-storefront', 'anon-home-tiles--builtin-storefront'],
  ['oauth-consent', 'sign-in-oauth-provider--consent'],
  ['oauth-error', 'sign-in-oauth-provider--authorization-error'],
  ['sign-in-client-activation', 'sign-in-oauth-provider--activation'],
  ['platform-sign-in-clients', 'sign-in-oauth-provider--approval-queue'],
  ['meta-capi-consent', 'checkout-meta-capi--default'],
  ['meta-capi-expanded', 'checkout-meta-capi--expanded-fields'],
  ['meta-capi-decided', 'checkout-meta-capi--decided'],
  ['meta-capi-settings', 'checkout-meta-capi--settings'],
  ['order-verification-dark-mobile', 'saleslinks-bundle--verification-dark-mobile'],
  ['order-verification-dark-desktop', 'saleslinks-bundle--verification-dark-desktop'],
  ['order-verification-light-mobile', 'saleslinks-bundle--verification-light-mobile'],
  ['order-verification-light-desktop', 'saleslinks-bundle--verification-light-desktop'],
  ['sales-link-offer-light-desktop', 'pages-together-checkout--sales-link-offer-light-desktop'],
  ['sales-link-offer-light-mobile', 'pages-together-checkout--sales-link-offer-light-mobile'],
  ['sales-link-offer-dark-desktop', 'pages-together-checkout--sales-link-offer-dark-desktop'],
  ['sales-link-offer-dark-mobile', 'pages-together-checkout--sales-link-offer-dark-mobile'],
  ['storefront-catalogue-light-desktop', 'pages-storefrontshell--catalogue-light-desktop'],
  ['storefront-catalogue-dark-mobile', 'pages-storefrontshell--catalogue-dark-mobile'],
  ['storefront-catalogue-products-light-desktop', 'pages-storefrontshell--catalogue-products-light-desktop'],
  ['storefront-catalogue-products-dark-mobile', 'pages-storefrontshell--catalogue-products-dark-mobile'],
  ['storefront-sales-link-light-desktop', 'pages-storefrontshell--sales-link-light-desktop'],
  ['storefront-sales-link-sold-out-dark-mobile', 'pages-storefrontshell--sales-link-sold-out-dark-mobile'],
  ['storefront-product-light-desktop', 'pages-storefrontshell--product-light-desktop'],
  ['storefront-product-dark-mobile', 'pages-storefrontshell--product-dark-mobile'],
  ['storefront-product-sold-out-light-mobile', 'pages-storefrontshell--product-sold-out-light-mobile'],
  ['storefront-product-sold-out-polish-dark-desktop', 'pages-storefrontshell--product-sold-out-polish-dark-desktop'],
  ['storefront-cart-light-desktop', 'pages-storefrontshell--cart-light-desktop'],
  ['storefront-cart-blocked-dark-mobile', 'pages-storefrontshell--cart-blocked-dark-mobile'],
  ['storefront-cart-empty-light-mobile', 'pages-storefrontshell--cart-empty-light-mobile'],
  ['storefront-cart-empty-polish-dark-desktop', 'pages-storefrontshell--cart-empty-polish-dark-desktop'],
  ['storefront-not-found-light-mobile', 'pages-storefrontshell--not-found-light-mobile'],
  ['storefront-not-found-polish-dark-desktop', 'pages-storefrontshell--not-found-polish-dark-desktop'],
  ['sales-link-editor-light-desktop', 'saleslinks-bundle--editor-light-desktop'],
  ['sales-link-editor-light-mobile', 'saleslinks-bundle--editor-light-mobile'],
  ['sales-link-editor-dark-desktop', 'saleslinks-bundle--editor-dark-desktop'],
  ['sales-link-editor-dark-mobile', 'saleslinks-bundle--editor-dark-mobile'],
  ['survey-nps-form-light-desktop', 'surveys-nativesurvey--nps-form-light-desktop'],
  ['survey-nps-form-light-mobile', 'surveys-nativesurvey--nps-form-light-mobile'],
  ['survey-nps-form-dark-desktop', 'surveys-nativesurvey--nps-form-dark-desktop'],
  ['survey-nps-form-dark-mobile', 'surveys-nativesurvey--nps-form-dark-mobile'],
  ['survey-stars-form-light-desktop', 'surveys-nativesurvey--stars-form-light-desktop'],
  ['survey-stars-form-light-mobile', 'surveys-nativesurvey--stars-form-light-mobile'],
  ['survey-stars-form-dark-desktop', 'surveys-nativesurvey--stars-form-dark-desktop'],
  ['survey-stars-form-dark-mobile', 'surveys-nativesurvey--stars-form-dark-mobile'],
  ['survey-nps-ending-1-light-desktop', 'surveys-nativesurvey--nps-ending-1-light-desktop'],
  ['survey-nps-ending-1-light-mobile', 'surveys-nativesurvey--nps-ending-1-light-mobile'],
  ['survey-nps-ending-1-dark-desktop', 'surveys-nativesurvey--nps-ending-1-dark-desktop'],
  ['survey-nps-ending-1-dark-mobile', 'surveys-nativesurvey--nps-ending-1-dark-mobile'],
  ['survey-nps-ending-2-light-desktop', 'surveys-nativesurvey--nps-ending-2-light-desktop'],
  ['survey-nps-ending-2-light-mobile', 'surveys-nativesurvey--nps-ending-2-light-mobile'],
  ['survey-nps-ending-2-dark-desktop', 'surveys-nativesurvey--nps-ending-2-dark-desktop'],
  ['survey-nps-ending-2-dark-mobile', 'surveys-nativesurvey--nps-ending-2-dark-mobile'],
  ['survey-nps-ending-3-light-desktop', 'surveys-nativesurvey--nps-ending-3-light-desktop'],
  ['survey-nps-ending-3-light-mobile', 'surveys-nativesurvey--nps-ending-3-light-mobile'],
  ['survey-nps-ending-3-dark-desktop', 'surveys-nativesurvey--nps-ending-3-dark-desktop'],
  ['survey-nps-ending-3-dark-mobile', 'surveys-nativesurvey--nps-ending-3-dark-mobile'],
  ['survey-stars-ending-1-light-desktop', 'surveys-nativesurvey--stars-ending-1-light-desktop'],
  ['survey-stars-ending-1-light-mobile', 'surveys-nativesurvey--stars-ending-1-light-mobile'],
  ['survey-stars-ending-1-dark-desktop', 'surveys-nativesurvey--stars-ending-1-dark-desktop'],
  ['survey-stars-ending-1-dark-mobile', 'surveys-nativesurvey--stars-ending-1-dark-mobile'],
  ['survey-stars-ending-2-light-desktop', 'surveys-nativesurvey--stars-ending-2-light-desktop'],
  ['survey-stars-ending-2-light-mobile', 'surveys-nativesurvey--stars-ending-2-light-mobile'],
  ['survey-stars-ending-2-dark-desktop', 'surveys-nativesurvey--stars-ending-2-dark-desktop'],
  ['survey-stars-ending-2-dark-mobile', 'surveys-nativesurvey--stars-ending-2-dark-mobile'],
  ['survey-stars-ending-3-light-desktop', 'surveys-nativesurvey--stars-ending-3-light-desktop'],
  ['survey-stars-ending-3-light-mobile', 'surveys-nativesurvey--stars-ending-3-light-mobile'],
  ['survey-stars-ending-3-dark-desktop', 'surveys-nativesurvey--stars-ending-3-dark-desktop'],
  ['survey-stars-ending-3-dark-mobile', 'surveys-nativesurvey--stars-ending-3-dark-mobile'],
  ['survey-list-light-desktop', 'surveys-nativesurvey--list-light-desktop'],
  ['survey-list-light-mobile', 'surveys-nativesurvey--list-light-mobile'],
  ['survey-list-dark-desktop', 'surveys-nativesurvey--list-dark-desktop'],
  ['survey-list-dark-mobile', 'surveys-nativesurvey--list-dark-mobile'],
  ['survey-editor-light-desktop', 'surveys-nativesurvey--editor-light-desktop'],
  ['survey-editor-light-mobile', 'surveys-nativesurvey--editor-light-mobile'],
  ['survey-editor-dark-desktop', 'surveys-nativesurvey--editor-dark-desktop'],
  ['survey-editor-dark-mobile', 'surveys-nativesurvey--editor-dark-mobile'],
  ['survey-results-light-desktop', 'surveys-nativesurvey--results-light-desktop'],
  ['survey-results-light-mobile', 'surveys-nativesurvey--results-light-mobile'],
  ['survey-results-dark-desktop', 'surveys-nativesurvey--results-dark-desktop'],
  ['survey-results-dark-mobile', 'surveys-nativesurvey--results-dark-mobile'],

  ['lesson-editions-light-desktop', 'member-lessoneditions--light-desktop'],
  ['lesson-editions-light-mobile', 'member-lessoneditions--light-mobile'],
  ['lesson-editions-dark-desktop', 'member-lessoneditions--dark-desktop'],
  ['lesson-editions-dark-mobile', 'member-lessoneditions--dark-mobile'],
  ['lesson-editions-menu-light-desktop', 'member-lessoneditions--menu-light-desktop'],
  ['lesson-editions-menu-light-mobile', 'member-lessoneditions--menu-light-mobile'],
  ['lesson-editions-menu-dark-desktop', 'member-lessoneditions--menu-dark-desktop'],
  ['lesson-editions-menu-dark-mobile', 'member-lessoneditions--menu-dark-mobile'],
  ['telemetry-overview', 'integrations-telemetrystore--overview'],
  ['surface-settings-change-light', 'settings-surfaces--change-light'],
  ['surface-settings-change-dark', 'settings-surfaces--change-dark'],
  ['surface-settings-states-light', 'settings-surfaces--states-light'],
  ['surface-settings-states-dark', 'settings-surfaces--states-dark'],
  ['studio-recovery-banner-light', 'panel-studio-recovery-banner--light'],
  ['studio-recovery-banner-dark', 'panel-studio-recovery-banner--dark'],
  ['panel-sales-grid', 'panel-sales-list--grid-capture'],
  ['personalisation-unticked', 'checkout-personalisation--unticked'],
  ['personalisation-error', 'checkout-personalisation--error-missing-text'],
  ['personalisation-condition', 'checkout-personalisation--with-condition'],
  ['personalisation-polish', 'checkout-personalisation--with-condition-polish'],
  ['personalisation-studio-editor', 'checkout-personalisation--studio-editor'],
  ['personalisation-studio-order', 'checkout-personalisation--studio-order'],
  ['personalisation-studio-order-corrected', 'checkout-personalisation--studio-order-corrected'],
  ['markdown-editor-empty', 'forms-markdowneditor--empty'],
  ['markdown-editor-long-content', 'forms-markdowneditor--long-content'],
  ['markdown-editor-code', 'forms-markdowneditor--code'],
  ['markdown-editor-links', 'forms-markdowneditor--links'],
  ['markdown-editor-disabled', 'forms-markdowneditor--disabled'],
  ['markdown-editor-source', 'forms-markdowneditor--markdown-tab'],
  ['markdown-editor-compact-empty-light', 'forms-markdowneditor--compact-empty-light-mobile-390'],
  ['markdown-editor-compact-content-light', 'forms-markdowneditor--compact-content-light-mobile-390'],
  ['markdown-editor-compact-empty-dark', 'forms-markdowneditor--compact-empty-dark-mobile-390'],
  ['markdown-editor-compact-content-dark', 'forms-markdowneditor--compact-content-dark-mobile-390'],
]);

type ComponentScreenName =
  | 'markdown-editor-empty'
  | 'markdown-editor-long-content'
  | 'markdown-editor-code'
  | 'markdown-editor-links'
  | 'markdown-editor-disabled'
  | 'markdown-editor-source'
  | 'markdown-editor-compact-empty-light'
  | 'markdown-editor-compact-content-light'
  | 'markdown-editor-compact-empty-dark'
  | 'markdown-editor-compact-content-dark';

const screen = (
  name: ComponentScreenName,
  viewport: 'desktop' | 'mobile',
  source = false,
): ScreenSpec => ({
  name,
  auth: 'creator',
  path: '',
  viewports: [viewport],
  minBytes: 4 * 1024,
  ready: async (page) => {
    await page.getByTestId(source ? 'story-markdown-editor-markdown' : 'story-markdown-editor-wysiwyg').waitFor(visible);
  },
});

const telemetryScreens: ScreenSpec[] = [{
  name: 'telemetry-overview', auth: 'creator', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true,
  ready: async (page) => { await page.getByTestId('telemetry-overview').waitFor(visible); },
  settled: (page) => repaintLocator(page, page.getByTestId('telemetry-overview')),
}];

const salesGridScreens: ScreenSpec[] = [{
  name: 'panel-sales-grid', auth: 'creator', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true,
  ready: async (page) => {
    const phone = (page.viewportSize()?.width ?? 0) < 600;
    await page.getByTestId(phone ? 'sales-cards' : 'sales-grid').waitFor(visible);
    await page.getByTestId('studio-grid-count').filter({ hasText: /\d/u }).waitFor(visible);
    if (!phone) {
      await page.getByTestId('sales-grid').locator('.MuiDataGrid-row').first().waitFor(visible);
      await page.getByTestId('sales-grid').getByRole('progressbar').first().waitFor({ state: 'detached' });
    }
  },
  beforeShot: repaintPanelSidebarOnDesktop,
}];

const personalisationScreens: ScreenSpec[] = [
  { name: 'personalisation-unticked', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-checkout-preview').waitFor(visible); } },
  { name: 'personalisation-error', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-checkout-preview').locator('.MuiFormHelperText-root.Mui-error').first().waitFor(visible); } },
  { name: 'personalisation-condition', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-checkout-preview').locator('.MuiFormHelperText-root.Mui-error').first().waitFor(visible); } },
  { name: 'personalisation-polish', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-checkout-preview').locator('.MuiFormHelperText-root.Mui-error').first().waitFor(visible); } },
  { name: 'personalisation-studio-editor', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-editor-preview').waitFor(visible); } },
  { name: 'personalisation-studio-order', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-order-preview').waitFor(visible); } },
  { name: 'personalisation-studio-order-corrected', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('personalization-order-preview').waitFor(visible); } },
];

interface DisclosurePage {
  viewportSize(): { width: number } | null;
  getByRole(role: 'dialog'): { getByRole(role: 'button', options: { expanded: boolean }): { click(): Promise<void> } };
}

// The story opens expanded; collapsing first lets the phone capture show the scroll that a real tap on the disclosure produces.
export const retapDisclosureOnPhone = async (page: DisclosurePage): Promise<void> => {
  if ((page.viewportSize()?.width ?? 0) >= 600) return;
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { expanded: true }).click();
  await dialog.getByRole('button', { expanded: false }).click();
};

export interface FocusProbe {
  matches(selector: string): boolean;
  ownerDocument: { activeElement: unknown; body: unknown };
}

interface OfferDetailsPage {
  getByRole(role: 'button', options: { name: string; expanded: boolean }): {
    waitFor(options: typeof visible): Promise<void>;
    blur(): Promise<void>;
    evaluate(check: (element: FocusProbe) => boolean): Promise<boolean>;
  };
  mouse: { move(x: number, y: number): Promise<void> };
}

// The story opens the details with a scripted click, and whether that focus showed a ring differed between CI runs that did not change the page.
export const releaseOfferDetailsToggle = async (page: OfferDetailsPage): Promise<void> => {
  const toggle = page.getByRole('button', { name: en.checkout.summaryDetails, expanded: true });
  await toggle.waitFor(visible);
  await page.mouse.move(0, 0);
  await toggle.blur();
  const engaged = await toggle.evaluate((element) => element.matches(':hover, :focus') || element.ownerDocument.activeElement !== element.ownerDocument.body);
  assert(!engaged, 'The open offer details toggle must not be hovered or focused, and no other element may hold focus, during capture');
};

// The autosized field can measure its height before the web font arrives and stay one wrap short on a phone; a window resize makes it measure again.
const fitAutosizedTextarea = async (page: Page): Promise<void> => {
  const field = page.getByTestId('meta-capi-settings-preview').locator('textarea:not([aria-hidden="true"])').first();
  await field.waitFor(visible);
  await page.evaluate(() => { window.dispatchEvent(new Event('resize')); });
  await page.waitForFunction((element) => element !== null && element.scrollHeight <= element.clientHeight, await field.elementHandle(), { timeout: 5000 });
};

const storefrontScreen = (name: string, viewport: 'desktop' | 'mobile', testId: string): ScreenSpec => ({
  name, auth: 'public', path: '', viewports: [viewport], minBytes: 4 * 1024, fullPage: true,
  ready: async (page) => { await page.frameLocator('iframe').getByTestId(testId).waitFor({ timeout: 20000 }); },
  settled: async (page) => { await page.frameLocator('iframe').locator('body').evaluate(async () => {
    await document.fonts.ready;
    // Once Chrome has painted a lossy WebP before its response ended, it keeps decoding that picture to slightly different colours; a data URL is complete before its first paint.
    await Promise.all([...document.images].map(async (image) => {
      const candidateLists = [image, ...(image.closest('picture')?.querySelectorAll('source') ?? [])].filter((element) => element.srcset !== '');
      if (candidateLists.length > 0) {
        image.loading = 'eager';
        // Chrome leaves currentSrc empty until the file it chose has loaded.
        await image.decode();
      }
      const address = candidateLists.length > 0 ? image.currentSrc : image.src;
      const naturalSize = `${String(image.naturalWidth)}x${String(image.naturalHeight)}`;
      const response = await fetch(address);
      const bytes = new Uint8Array(await response.arrayBuffer());
      image.loading = 'eager';
      const copy = `data:${response.headers.get('content-type') ?? ''};base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`;
      for (const element of candidateLists) {
        const chosen = [...element.srcset.matchAll(/([^\s,](?:\S*[^\s,])?)(\s+[^,]*)?/gu)].find(([, candidate = '']) => new URL(candidate, image.baseURI).href === address);
        // Chrome prefers a denser candidate that is already loaded or is a data URL to the density it needs, so the lists keep no other candidate.
        element.srcset = chosen === undefined ? '' : `${copy.replace(/\s/gu, '')}${chosen[2] ?? ''}`;
      }
      if (image.src === address) image.src = copy;
      await image.decode();
      if (!image.currentSrc.startsWith('data:')) throw new Error(`The capture still shows ${image.currentSrc} instead of its whole copy`);
      const copySize = `${String(image.naturalWidth)}x${String(image.naturalHeight)}`;
      if (candidateLists.length > 0 && copySize !== naturalSize) throw new Error(`The whole copy of ${address} changed the picture from ${naturalSize} to ${copySize}`);
    }));
  }); },
});

export const componentScreens: readonly ScreenSpec[] = [
  ...[
    { name: 'refund-running-subscription', warning: en.sales.staffRefund.consequenceSubscriptionRunning, access: en.sales.staffRefund.consequenceAccessMayContinue },
    { name: 'refund-unverified-subscription', warning: en.sales.staffRefund.consequenceSubscriptionUnverified, access: en.sales.staffRefund.consequenceAccessUnverified },
  ].map(({ name, warning, access }): ScreenSpec => ({
    name, auth: 'creator', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024,
    ready: async (page) => {
      await page.getByRole('button', { name: en.sales.staffRefund.action, exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText(warning, { exact: true }).first().waitFor(visible);
      await dialog.getByText(access, { exact: true }).first().waitFor(visible);
      if ((page.viewportSize()?.width ?? 1440) < 900) await dialog.getByText(warning, { exact: true }).first().scrollIntoViewIfNeeded();
    },
  })),
  { name: 'anon-home-builtin-storefront', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, ready: async (page) => {
    await page.getByTestId('anon-home-feed').waitFor(visible);
    await page.getByTestId('course-cover-course-js').waitFor(visible);
    await page.getByTestId('anon-offer-shop').waitFor(visible);
  }, settled: async (page) => { await page.getByTestId('anon-offer-shop').evaluate((element) => element.scrollIntoView({ block: 'center' })); } },
  { name: 'meta-capi-consent', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByRole('dialog').waitFor(visible); } },
  { name: 'meta-capi-expanded', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, ready: async (page) => {
    await retapDisclosureOnPhone(page);
    await page.getByRole('listitem').first().waitFor(visible);
  } },
  { name: 'meta-capi-decided', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('meta-capi-preview').getByRole('status').waitFor(visible); } },
  { name: 'meta-capi-settings', auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('meta-capi-settings-preview').waitFor(visible); }, settled: fitAutosizedTextarea },
  { name: 'order-verification-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('order-verification').waitFor(visible); } },
  { name: 'order-verification-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('order-verification').waitFor(visible); } },
  { name: 'order-verification-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('order-verification').waitFor(visible); } },
  { name: 'order-verification-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('order-verification').waitFor(visible); } },
  { name: 'sales-link-offer-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('offer-lines').waitFor(visible); }, settled: releaseOfferDetailsToggle },
  { name: 'sales-link-offer-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('offer-lines').waitFor(visible); }, settled: releaseOfferDetailsToggle },
  { name: 'sales-link-offer-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('offer-lines').waitFor(visible); }, settled: releaseOfferDetailsToggle },
  { name: 'sales-link-offer-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('offer-lines').waitFor(visible); }, settled: releaseOfferDetailsToggle },
  storefrontScreen('storefront-catalogue-light-desktop', 'desktop', 'storefront-catalogue-empty'),
  storefrontScreen('storefront-catalogue-dark-mobile', 'mobile', 'storefront-catalogue-empty'),
  storefrontScreen('storefront-catalogue-products-light-desktop', 'desktop', 'storefront-catalogue-list'),
  storefrontScreen('storefront-catalogue-products-dark-mobile', 'mobile', 'storefront-catalogue-list'),
  storefrontScreen('storefront-sales-link-light-desktop', 'desktop', 'storefront-sales-link'),
  storefrontScreen('storefront-sales-link-sold-out-dark-mobile', 'mobile', 'storefront-sales-link'),
  storefrontScreen('storefront-product-light-desktop', 'desktop', 'storefront-product-purchase'),
  storefrontScreen('storefront-product-dark-mobile', 'mobile', 'storefront-product-purchase'),
  storefrontScreen('storefront-product-sold-out-light-mobile', 'mobile', 'storefront-product-sold-out'),
  storefrontScreen('storefront-product-sold-out-polish-dark-desktop', 'desktop', 'storefront-product-sold-out'),
  storefrontScreen('storefront-cart-light-desktop', 'desktop', 'storefront-cart-lines'),
  storefrontScreen('storefront-cart-blocked-dark-mobile', 'mobile', 'storefront-cart-lines'),
  storefrontScreen('storefront-cart-empty-light-mobile', 'mobile', 'storefront-cart-empty'),
  storefrontScreen('storefront-cart-empty-polish-dark-desktop', 'desktop', 'storefront-cart-empty'),
  storefrontScreen('storefront-not-found-light-mobile', 'mobile', 'storefront-not-found'),
  storefrontScreen('storefront-not-found-polish-dark-desktop', 'desktop', 'storefront-not-found'),
  { name: 'sales-link-editor-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('sales-link-editor').waitFor(visible); } },
  { name: 'sales-link-editor-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('sales-link-editor').waitFor(visible); } },
  { name: 'sales-link-editor-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('sales-link-editor').waitFor(visible); } },
  { name: 'sales-link-editor-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('sales-link-editor').waitFor(visible); } },
  { name: 'survey-nps-form-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-form-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-form-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-form-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-form-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); await page.getByRole('button', { name: 'Score 3', pressed: true }).waitFor(visible); } },
  { name: 'survey-stars-form-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); await page.getByRole('button', { name: 'Score 3', pressed: true }).waitFor(visible); } },
  { name: 'survey-stars-form-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); await page.getByRole('button', { name: 'Score 3', pressed: true }).waitFor(visible); } },
  { name: 'survey-stars-form-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); await page.getByRole('button', { name: 'Score 3', pressed: true }).waitFor(visible); } },
  { name: 'survey-nps-ending-1-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-1-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-1-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-1-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-2-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-2-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-2-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-2-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-3-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-3-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-3-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-nps-ending-3-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-1-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-1-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-1-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-1-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-2-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-2-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-2-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-2-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-3-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-3-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-3-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-stars-ending-3-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-list-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-list-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-list-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-list-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-editor-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-editor-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-editor-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-editor-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-results-light-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-results-light-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-results-dark-desktop', auth: 'public', path: '', viewports: ['desktop'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },
  { name: 'survey-results-dark-mobile', auth: 'public', path: '', viewports: ['mobile'], minBytes: 4 * 1024, fullPage: true, ready: async (page) => { await page.getByTestId('story-survey').waitFor(visible); } },

  { name: 'lesson-editions-light-desktop', auth: 'member', path: '', viewports: ['desktop'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('story-lesson-editions').waitFor(visible); } },
  { name: 'lesson-editions-light-mobile', auth: 'member', path: '', viewports: ['mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('story-lesson-editions').waitFor(visible); } },
  { name: 'lesson-editions-dark-desktop', auth: 'member', path: '', viewports: ['desktop'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('story-lesson-editions').waitFor(visible); } },
  { name: 'lesson-editions-dark-mobile', auth: 'member', path: '', viewports: ['mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('story-lesson-editions').waitFor(visible); } },
  { name: 'lesson-editions-menu-light-desktop', auth: 'member', path: '', viewports: ['desktop'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('lesson-editions-list').waitFor(visible); } },
  { name: 'lesson-editions-menu-light-mobile', auth: 'member', path: '', viewports: ['mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('lesson-editions-list').waitFor(visible); } },
  { name: 'lesson-editions-menu-dark-desktop', auth: 'member', path: '', viewports: ['desktop'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('lesson-editions-list').waitFor(visible); } },
  { name: 'lesson-editions-menu-dark-mobile', auth: 'member', path: '', viewports: ['mobile'], minBytes: 4 * 1024, ready: async (page) => { await page.getByTestId('lesson-editions-list').waitFor(visible); } },
  ...[
    { name: 'surface-settings-change-light', testId: 'story-surface-change' },
    { name: 'surface-settings-change-dark', testId: 'story-surface-change' },
    { name: 'surface-settings-states-light', testId: 'story-surface-states' },
    { name: 'surface-settings-states-dark', testId: 'story-surface-states' },
    { name: 'studio-recovery-banner-light', testId: 'story-studio-recovery' },
    { name: 'studio-recovery-banner-dark', testId: 'story-studio-recovery' },
  ].map(({ name, testId }): ScreenSpec => ({
    name, auth: 'creator', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024, fullPage: true,
    ready: async (page) => { await page.getByTestId(testId).waitFor(visible); },
  })),
  ...telemetryScreens,
  ...salesGridScreens,
  ...personalisationScreens,
  screen('markdown-editor-empty', 'desktop'),
  screen('markdown-editor-long-content', 'mobile'),
  screen('markdown-editor-code', 'desktop'),
  screen('markdown-editor-links', 'mobile'),
  screen('markdown-editor-disabled', 'desktop'),
  screen('markdown-editor-source', 'mobile', true),
  screen('markdown-editor-compact-empty-light', 'mobile'),
  screen('markdown-editor-compact-content-light', 'mobile'),
  screen('markdown-editor-compact-empty-dark', 'mobile'),
  screen('markdown-editor-compact-content-dark', 'mobile'),
  ...['oauth-consent', 'oauth-error', 'sign-in-client-activation', 'platform-sign-in-clients'].map((name): ScreenSpec => ({
    name, auth: 'public', path: '', viewports: ['desktop', 'mobile'], minBytes: 4 * 1024,
    ready: async (page) => { await page.getByTestId(name).waitFor(visible); },
  })),
];

export const componentScreenNames = new Set(componentScreens.map((entry) => entry.name));

export const componentStoryId = (name: string): string | null =>
  storyByScreen.get(name) ?? null;
