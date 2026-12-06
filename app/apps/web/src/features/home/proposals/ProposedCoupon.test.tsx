import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { visibleUntrustedText, type ChangeProposalOwnerView } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { pl } from '../../../i18n/pl.js';
import {
  amountCouponProposal,
  appliedArchiveProposal,
  goneProductCouponProposal,
  offMinuteCouponProposal,
  oneTimeArchiveProposal,
  percentCouponProposal,
  staleArchiveProposal,
  subscriptionArchiveProposal,
  subscriptionCouponProposal,
  unreadableArchiveProposal,
  unreadableCouponProposal,
  windowCouponProposal,
} from '../../../test/coupon-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { ProposalFieldRows, TargetLine } from './ProposalChanges.js';

const LANGUAGES = [['en', en.changeProposals], ['pl', pl.changeProposals]] as const;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const renderCard = (proposal: ChangeProposalOwnerView, pending = true) => renderWithProviders(
  <LanguageProvider>
    <ProposalFieldRows proposal={proposal} pendingProposalId={pending ? proposal.id : null} />
  </LanguageProvider>,
);

const kindsIn = (container: HTMLElement, prefix: string): string[] =>
  within(container).getAllByTestId(new RegExp(`^${prefix}-(?!warnings$)`, 'u')).map((element) => String(element.dataset['testid']).replace(`${prefix}-`, ''));

const sentence = (kind: string): string => normalized(screen.getByTestId(`proposal-coupon-${kind}`).textContent);

afterEach(() => languagePreference.save('en'));

describe('a proposed coupon on the card', () => {
  it.each(LANGUAGES)('states what approving a percent coupon does, with the free-order warning above the list (%s)', (language, t) => {
    languagePreference.save(language);
    const { container } = renderCard(percentCouponProposal);
    expect(kindsIn(container, 'proposal-coupon')).toEqual([
      'free-rounding', 'free-shipped',
      'coupon-created', 'percent-off', 'products-total', 'purchase-kinds', 'scope-all', 'coupon-where', 'window', 'total-limit', 'buyer-limit',
    ]);
    const warnings = screen.getByTestId('proposal-coupon-warnings');
    expect(within(warnings).getByTestId('proposal-coupon-free-shipped')).toBeTruthy();
    expect(normalized(screen.getByTestId('proposal-coupon').firstElementChild?.textContent ?? null)).toBe(t.courseReachOnceApproved);
    expect(sentence('coupon-created')).toBe(normalized(t.couponCreated({ code: 'SPRING60' })));
    expect(sentence('percent-off')).toBe(normalized(t.couponPercentOff({ percent: 60 })));
    expect(sentence('free-shipped')).toBe(normalized(t.couponFreeShipped));
    expect(sentence('window')).toBe(normalized(t.couponWindow({ start: null, end: null })));
    expect(screen.queryByTestId('proposal-stored-field')).toBeNull();
  });

  it('names both products of one title by their ids, and keeps every value of an amount coupon', () => {
    const { container } = renderCard(amountCouponProposal);
    expect(kindsIn(container, 'proposal-coupon')).toEqual([
      'free-amount', 'free-shipped',
      'coupon-created', 'amount-off', 'products-total', 'purchase-kinds', 'subscription-invoices', 'subscription-created', 'scope-products', 'coupon-where', 'window',
      'total-limit', 'buyer-limit', 'buyer-limit-email', 'uses-kept', 'renewals-not-counted', 'page-opened',
    ]);
    expect(sentence('page-opened')).toBe(en.changeProposals.couponPageOpenedLimit);
    expect(sentence('scope-products')).toBe('It works only on orders whose products are all among these 2 products (names as they are now): '
      + '“Glazed bowl” (id product-studio-bowl), “Glazed bowl” (id product-studio-mug).');
    expect(sentence('subscription-invoices')).toBe(en.changeProposals.couponEveryInvoice);
    expect(sentence('amount-off')).toMatch(/^The discount is PLN\s?50\.00, or the products' total when that is lower; it applies only to prices in PLN\.$/u);
    expect(sentence('buyer-limit')).toBe(en.changeProposals.couponBuyerLimit({ count: 1 }));
    expect(sentence('buyer-limit-email')).toBe(en.changeProposals.couponBuyerLimitEmail);
    const titles = within(screen.getByTestId('proposal-coupon-scope-products')).getAllByText('Glazed bowl');
    expect(titles.map((element) => element.tagName)).toEqual(['BDI', 'BDI']);
  });

  it('says a scope product that no longer exists is gone, by its id, and that a page opened before the limit can still be paid', () => {
    renderCard(goneProductCouponProposal);
    expect(sentence('page-opened')).toBe(en.changeProposals.couponPageOpenedLimit);
    expect(screen.queryByTestId('proposal-coupon-never-works')).toBeNull();
    expect(sentence('scope-products')).toBe('It works only on orders whose products are all among these 2 products (names as they are now): '
      + '“Starter kit, renamed” (id product-acme-kit), a product that no longer exists (id product-acme-old).');
    expect(sentence('free-amount')).toMatch(/^An order whose products' total is €5\.00 or less is fully discounted/u);
  });

  it('shows the window in UTC beside the viewer zone, and heads a decided coupon as what the review stated', () => {
    renderCard(windowCouponProposal, false);
    expect(normalized(screen.getByTestId('proposal-coupon').firstElementChild?.textContent ?? null)).toBe(en.changeProposals.courseReachStated);
    expect(sentence('window')).toMatch(/^New checkouts accept the code from .*08:00.*UTC.*, or from approval if that is later, until .*22:00.*UTC.*\.$/u);
    expect(sentence('page-opened')).toMatch(/^A payment page opened before .*22:00.*UTC.* and before a limit is reached can still be paid with the discount; if one is reached in the meantime, the collected payment keeps the discount and no use is recorded\.$/u);
    expect(sentence('never-works')).toMatch(/22:00.*UTC/u);
    expect(sentence('total-limit')).toBe(en.changeProposals.couponTotalLimit({ count: 22 }));
  });

  it.each(LANGUAGES)('names an applied coupon by its stored code as created, never as gone, and with no name when its stored change cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(
      <LanguageProvider>
        <TargetLine proposal={windowCouponProposal} />
        <TargetLine proposal={{ ...windowCouponProposal, effect: unreadableCouponProposal.effect }} />
      </LanguageProvider>,
    );
    expect(screen.getAllByTestId('proposal-target').map((target) => normalized(target.textContent))).toEqual([
      normalized(t.targetCreated({ kind: t.targetKind.coupon, name: 'AKADEMIA10' })),
      normalized(t.targetCreatedUnnamed({ kind: t.targetKind.coupon })),
    ]);
  });

  it.each(LANGUAGES)('leaves the sales link out of a subscription-only coupon, on the card and in the confirmation (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(subscriptionCouponProposal);
    expect(sentence('coupon-where')).toBe(t.couponWhereNoSalesLink);
    expect(sentence('renewals-not-counted')).toBe(t.couponRenewalsNotCounted);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={subscriptionCouponProposal} /></LanguageProvider>);
    expect(normalized(screen.getByTestId('proposal-approve-coupon-coupon-where').textContent)).toBe(t.couponWhereNoSalesLink);
  });

  it('lists the stored fields and no sentence when the stored end is off the whole minute', () => {
    renderCard(offMinuteCouponProposal);
    expect(screen.queryByTestId('proposal-coupon')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(en.changeProposals.couponUnreadable);
    expect(screen.getAllByTestId('proposal-stored-field').length).toBeGreaterThan(0);
  });

  it.each(LANGUAGES)('lists the stored fields and no sentence when the stored change cannot be read as a coupon (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(unreadableCouponProposal);
    expect(screen.queryByTestId('proposal-coupon')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(t.couponUnreadable);
    expect(screen.getAllByTestId('proposal-stored-field').length).toBeGreaterThan(0);
  });
});

describe('the approval confirmation of a proposed coupon', () => {
  it.each(LANGUAGES)('repeats every sentence of the card under the approval lead, with no closing sentence (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={amountCouponProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(summary.firstElementChild?.textContent ?? null)).toBe(t.approveCourseStructure);
    expect(kindsIn(summary, 'proposal-approve-coupon')).toContain('scope-products');
    expect(normalized(summary.textContent)).not.toContain(t.approveNothingElse);
    expect(normalized(summary.textContent)).not.toContain(t.approveFallback({ operation: t.operation['coupon.create'] }));
  });

  it.each(LANGUAGES)('repeats the unreadable sentence and the stored fields, never that the change will be applied or how many fields change, when the stored change cannot be read as a coupon (%s)', (language, t) => {
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={unreadableCouponProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    const stored = Object.keys(unreadableCouponProposal.effect).length;
    expect(normalized(within(summary).getByTestId('proposal-structure-unreadable').textContent)).toBe(t.couponUnreadable);
    expect(within(summary).getAllByTestId('proposal-stored-field')).toHaveLength(stored);
    expect(normalized(summary.textContent)).not.toContain(normalized(t.approveFallback({ operation: t.operation['coupon.create'] })));
    expect(normalized(summary.textContent)).not.toContain(normalized(t.approveFieldCount({ count: stored })));
    expect(normalized(summary.textContent)).not.toContain(normalized(t.approveNothingElse));
    expect(screen.queryByTestId(/^proposal-approve-coupon-/u)).toBeNull();
    expect(normalized(screen.getByTestId('proposal-target').textContent)).toBe(normalized(`${t.targetKind.coupon}: ${t.targetPending}`));
  });

  const strayCover = `/api/public/assets/product-cover/${'c'.repeat(64)}.png`;

  it.each([
    ['coupon.create', percentCouponProposal, `${en.changeProposals.targetKind.coupon}: ${en.changeProposals.targetPending}`],
    ['coupon.archive', oneTimeArchiveProposal, `${en.changeProposals.targetKind.coupon}: coupon-acme-5`],
  ] as const)('lists a stored image path of a %s literally beside its target and never says approving publishes an image', (_operation, proposal, target) => {
    const stray = { ...proposal, effect: { ...proposal.effect, coverUrl: { before: null, after: strayCover } } };
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={stray} /></LanguageProvider>);
    expect(normalized(screen.getByTestId('proposal-target').textContent)).toBe(normalized(target));
    const fields = within(screen.getByTestId('proposal-approve-summary')).getAllByTestId('proposal-stored-field');
    expect(fields).toHaveLength(Object.keys(stray.effect).length);
    expect(fields.some((row) => row.textContent?.includes(`"${strayCover}"`))).toBe(true);
    expect(screen.queryByTestId('proposal-approve-images')).toBeNull();
  });
});

describe('a proposed coupon archive', () => {
  it.each(LANGUAGES)('states what archiving a forever subscription coupon does, and leaves renewals out for a one-time coupon (%s)', (language, t) => {
    languagePreference.save(language);
    const { container, unmount } = renderCard(subscriptionArchiveProposal);
    expect(kindsIn(container, 'proposal-coupon')).toEqual(['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-subscription-started', 'archive-renewals', 'archive-final']);
    expect(normalized(screen.getByTestId('proposal-coupon').firstElementChild?.textContent ?? null)).toBe(t.courseReachOnceApproved);
    expect(sentence('archive-code')).toBe(normalized(t.couponArchive({ code: 'STUDIO-SUB' })));
    expect(sentence('archive-page-opened')).toBe(t.couponArchivePageOpened);
    expect(sentence('archive-free-first-invoice')).toBe(t.couponArchiveFreeFirstInvoice);
    expect(sentence('archive-subscription-started')).toBe(t.couponArchiveSubscriptionStarted);
    expect(sentence('archive-renewals')).toBe(t.couponArchiveRenewals);
    expect(sentence('archive-final')).toBe(t.couponArchiveFinal);
    unmount();
    const oneTime = renderCard(oneTimeArchiveProposal);
    expect(kindsIn(oneTime.container, 'proposal-coupon')).toEqual(['archive-code', 'archive-page-opened', 'archive-final']);
  });

  it('heads an applied archive as what the review stated', () => {
    renderCard(appliedArchiveProposal, false);
    expect(normalized(screen.getByTestId('proposal-coupon').firstElementChild?.textContent ?? null)).toBe(en.changeProposals.courseReachStated);
  });

  it.each(LANGUAGES)('names the coupon by its stored code when pending, applied or stale, never as gone, and by its id when the change cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    const hidden = { ...oneTimeArchiveProposal, effect: { ...oneTimeArchiveProposal.effect, code: { before: 'ACME\u202e5', after: 'ACME\u202e5' } } };
    renderWithProviders(
      <LanguageProvider>
        <TargetLine proposal={subscriptionArchiveProposal} />
        <TargetLine proposal={appliedArchiveProposal} />
        <TargetLine proposal={staleArchiveProposal} />
        <TargetLine proposal={unreadableArchiveProposal} />
        <TargetLine proposal={hidden} />
      </LanguageProvider>,
    );
    const kind = t.targetKind.coupon;
    expect(screen.getAllByTestId('proposal-target').map((target) => normalized(target.textContent))).toEqual([
      `${kind}: STUDIO-SUB${t.targetId({ id: 'coupon-studio-sub' })}`,
      `${kind}: ACME-5${t.targetId({ id: 'coupon-acme-5' })}`,
      `${kind}: STUDIO-SUB${t.targetId({ id: 'coupon-studio-sub' })}`,
      `${kind}: coupon-acme-5`,
      `${kind}: ${visibleUntrustedText('ACME\u202e5')}${t.targetId({ id: 'coupon-acme-5' })}`,
    ]);
    expect(visibleUntrustedText('ACME\u202e5')).not.toContain('\u202e');
  });

  it('shows a coupon id holding a direction control character as visible text, after the stored code and alone when the change cannot be read', () => {
    const id = 'coupon-\u202eacme';
    const withId = (proposal: ChangeProposalOwnerView) => ({ ...proposal, target: { kind: 'coupon' as const, id }, input: { couponId: id } });
    renderWithProviders(
      <LanguageProvider>
        <TargetLine proposal={withId(oneTimeArchiveProposal)} />
        <TargetLine proposal={withId(unreadableArchiveProposal)} />
      </LanguageProvider>,
    );
    const t = en.changeProposals;
    const shown = visibleUntrustedText(id);
    expect(shown).not.toContain('\u202e');
    expect(screen.getAllByTestId('proposal-target').map((target) => normalized(target.textContent))).toEqual([
      `${t.targetKind.coupon}: ACME-5${t.targetId({ id: shown })}`,
      `${t.targetKind.coupon}: ${shown}`,
    ]);
  });

  it.each(LANGUAGES)('lists the stored fields and no sentence when the stored change cannot be read as a coupon archive (%s)', (language, t) => {
    languagePreference.save(language);
    renderCard(unreadableArchiveProposal);
    expect(screen.queryByTestId('proposal-coupon')).toBeNull();
    expect(normalized(screen.getByTestId('proposal-structure-unreadable').textContent)).toBe(t.couponArchiveUnreadable);
    expect(screen.getAllByTestId('proposal-stored-field').length).toBeGreaterThan(0);
  });

  it.each(LANGUAGES)('repeats the archive sentences in the approval confirmation, and falls back when they cannot be read (%s)', (language, t) => {
    languagePreference.save(language);
    const { unmount } = renderWithProviders(<LanguageProvider><ApprovalSummary proposal={subscriptionArchiveProposal} /></LanguageProvider>);
    const summary = screen.getByTestId('proposal-approve-summary');
    expect(normalized(summary.firstElementChild?.textContent ?? null)).toBe(t.approveCourseStructure);
    expect(kindsIn(summary, 'proposal-approve-coupon')).toEqual(['archive-code', 'archive-page-opened', 'archive-free-first-invoice', 'archive-subscription-started', 'archive-renewals', 'archive-final']);
    expect(normalized(summary.textContent)).not.toContain(t.approveNothingElse);
    unmount();
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={unreadableArchiveProposal} /></LanguageProvider>);
    const unreadable = screen.getByTestId('proposal-approve-summary');
    const stored = Object.keys(unreadableArchiveProposal.effect).length;
    expect(normalized(screen.getByTestId('proposal-target').textContent)).toBe(`${t.targetKind.coupon}: coupon-acme-5`);
    expect(normalized(within(unreadable).getByTestId('proposal-structure-unreadable').textContent)).toBe(t.couponArchiveUnreadable);
    expect(within(unreadable).getAllByTestId('proposal-stored-field')).toHaveLength(stored);
    expect(normalized(unreadable.textContent)).not.toContain(normalized(t.approveFallback({ operation: t.operation['coupon.archive'] })));
    expect(normalized(unreadable.textContent)).not.toContain(normalized(t.approveFieldCount({ count: stored })));
    expect(screen.queryByTestId(/^proposal-approve-coupon-/u)).toBeNull();
  });

  it('tells two archived codes that differ only by inner spaces apart, by their whitespace and their ids, on the card and in the confirmation', () => {
    const spaced = (id: string, proposalId: string, code: string) => ({
      ...oneTimeArchiveProposal, id: proposalId, target: { kind: 'coupon' as const, id }, input: { couponId: id },
      effect: { ...oneTimeArchiveProposal.effect, code: { before: code, after: code } },
    });
    const one = spaced('coupon-acme-one', 'proposal-coupon-archive-one', 'ACME 5');
    const two = spaced('coupon-acme-two', 'proposal-coupon-archive-two', 'ACME  5');
    renderWithProviders(
      <LanguageProvider>
        <TargetLine proposal={one} />
        <TargetLine proposal={two} />
      </LanguageProvider>,
    );
    const t = en.changeProposals;
    expect(screen.getAllByTestId('proposal-target').map((target) => target.textContent)).toEqual([
      `${t.targetKind.coupon}: ACME 5${t.targetId({ id: 'coupon-acme-one' })}`,
      `${t.targetKind.coupon}: ACME  5${t.targetId({ id: 'coupon-acme-two' })}`,
    ]);
    expect(screen.getAllByTestId('proposal-target-code').map((code) => [code.tagName, getComputedStyle(code).whiteSpace])).toEqual([['BDI', 'pre-wrap'], ['BDI', 'pre-wrap']]);
    renderWithProviders(<LanguageProvider><ApprovalSummary proposal={two} /></LanguageProvider>);
    const confirmed = screen.getAllByTestId('proposal-target').at(-1);
    expect(confirmed?.textContent).toBe(`${t.targetKind.coupon}: ACME  5${t.targetId({ id: 'coupon-acme-two' })}`);
    const code = within(screen.getByTestId('proposal-approve-coupon-archive-code')).getByText('ACME  5', { normalizer: (text) => text });
    expect([code.tagName, getComputedStyle(code).whiteSpace]).toEqual(['BDI', 'pre-wrap']);
  });
});
