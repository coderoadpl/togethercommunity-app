import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import {
  changeProposalFileMissingNote,
  changeProposalImageMissingNote,
  changeProposalOwnerViewSchema,
  changeProposalReference,
  type ChangeProposalOwnerDetail,
  type ChangeProposalGroupOwnerView,
  type ChangeProposalOwnerView,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { formatFileSize, formatPrice } from '../../../lib/format.js';
import {
  ACCESS_GROUP_ID,
  accessChangeProposal,
  accessChangeProposalGroup,
  accessClearProposal,
  accessExclusionLiftedProposal,
  accessGoneProposal,
  CHANGE_PROPOSAL_GROUP_ID,
  changeProposalGroup,
  FILE_GROUP_ID,
  fileAddProposal,
  fileChangeProposalGroup,
  fileHistoryDetail,
  fileLastRemoveProposal,
  fileRemoveProposal,
  fileUnavailableHistoryProposal,
  pendingAccessChangeProposals,
  pendingChangeProposals,
  pendingFileChangeProposals,
  settingsProposal,
  STOCK_PRODUCT_ID,
  stockAdjustmentProposal,
} from '../../../test/change-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import {
  SENDER_GROUP_ID,
  senderChangeProposalGroup,
  senderGroupProposals,
  senderPhoneProposal,
  senderUnreadableProposal,
} from '../../../test/sender-proposal-fixtures.js';
import {
  appliedStructureGroupProposals,
  COURSE_GROUP_ID,
  courseChangeProposalGroup,
  courseCreateProposal,
  courseGroupProposals,
  coursePublicRenameProposal,
  courseRenameMovedProposal,
  courseRenameProposal,
  lessonContentGroupProposals,
  lessonCreateProposal,
  LIVE_RENAME_GROUP_ID,
  liveRenameChangeProposalGroup,
  liveRenameGroupProposals,
  REACH_GROUP_ID,
  reachChangeProposalGroup,
  reachGroupProposals,
  reachMakePublicProposal,
  RENAMED_COURSE_GROUP_ID,
  renamedCourseChangeProposalGroup,
  renamedCourseGroupProposals,
  renameGroupProposals,
  STRUCTURE_GROUP_ID,
  structureChangeProposalGroup,
  structureGroupProposals,
} from '../../../test/course-proposal-fixtures.js';
import { server } from '../../../test/server.js';
import { languagePreference } from '../../../theme-mode.js';
import { PanelContextProvider } from '../panel-context.js';
import { ProposalFieldRows } from './ProposalChanges.js';
import { ProposalsPanel } from './ProposalsPanel.js';

const t = en.changeProposals;

const normalized = (text: string): string => text.replace(/\s+/gu, ' ');

const renderPanel = (
  staffRole: 'owner' | 'admin' = 'owner',
  { emailVerified = true, impersonating = false }: { emailVerified?: boolean; impersonating?: boolean } = {},
  localized = false,
) => {
  const rootRoute = createRootRoute();
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/proposals',
    component: () => (
      <PanelContextProvider
        value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole, memberId: null }, email: 'owner@example.org', emailVerified, impersonating }}
      >
        <ProposalsPanel />
      </PanelContextProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/panel/proposals'] }),
  });
  const page = <ToastProvider><RouterProvider router={router} /></ToastProvider>;
  return renderWithProviders(localized ? <LanguageProvider>{page}</LanguageProvider> : page);
};

const stockLevel = {
  productId: STOCK_PRODUCT_ID,
  onHand: 12,
  reserved: 2,
  available: 10,
  lowStockThreshold: null,
  lowStockNotifiedAt: null,
  low: false,
  soldOut: false,
  updatedAt: '2026-11-19T15:00:00.000Z',
};

const usePending = (proposals: ChangeProposalOwnerView[], group: ChangeProposalGroupOwnerView = changeProposalGroup) => {
  server.use(
    http.get('/api/change-proposals', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      return HttpResponse.json({ ok: true, data: { proposals: status === 'pending' ? proposals : [], nextCursor: null, hasMore: false } });
    }),
    http.get('/api/change-proposals/groups/:id', () => HttpResponse.json({ ok: true, data: { group } })),
    http.get('/api/products/:productId/stock', () => HttpResponse.json({ ok: true, data: { stock: stockLevel } })),
  );
};

const proposalListItem = (detail: ChangeProposalOwnerDetail): ChangeProposalOwnerView => changeProposalOwnerViewSchema.strip().parse(detail);

const groupDetails = (
  group: Pick<ChangeProposalGroupOwnerView, 'id' | 'title' | 'createdAt' | 'expiresAt'> & Pick<ChangeProposalOwnerView, 'proposedBy'>,
  items: readonly ChangeProposalOwnerView[],
): ChangeProposalOwnerDetail[] => items.map((item, index) => {
  const createdAt = new Date(Date.parse(group.createdAt) + (index + 1) * 1_000).toISOString();
  return {
    ...item,
    groupId: group.id,
    groupTitle: group.title,
    groupPosition: index + 1,
    proposedBy: group.proposedBy,
    createdAt,
    expiresAt: group.expiresAt,
    events: [{ sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: group.proposedBy.keyId, note: null, at: createdAt }],
  };
});

const settledView = (proposal: ChangeProposalOwnerView, fields: Partial<ChangeProposalOwnerView>): ChangeProposalOwnerView => ({
  ...proposal,
  decidedByUserId: 'owner',
  decidedByEmail: 'owner@example.org',
  decidedAt: '2026-11-20T12:00:00.000Z',
  ...fields,
});

describe('ProposalsPanel', () => {
  it('shows an admin the owner-only state without reading proposals', async () => {
    let listed = false;
    server.use(http.get('/api/change-proposals', () => {
      listed = true;
      return HttpResponse.json({ ok: true, data: { proposals: [], nextCursor: null, hasMore: false } });
    }));

    renderPanel('admin');

    expect(await screen.findByText(t.ownerOnlyTitle)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: t.tabPending })).toBeNull();
    expect(listed).toBe(false);
  });

  it('shows the owner a card per group and per single proposal, oldest first', async () => {
    usePending(pendingChangeProposals);

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${CHANGE_PROPOSAL_GROUP_ID}`);
    expect(await within(group).findByTestId('proposal-group-title')).toHaveTextContent('Launch the printed field guide');
    expect(group).toHaveTextContent(t.groupTitleAttribution({ key: 'Catalogue agent' }));
    expect(within(group).getByText(t.groupStep({ position: 5, operation: t.operation['sales-link.create'] }))).toBeInTheDocument();
    expect(group).toHaveTextContent('the product from step 1 (“Field Guide (print)”)');
    const cards = screen.getAllByTestId(/^proposal-(card|group-card)-/u).map((card) => card.dataset['testid']);
    expect(cards).toEqual([
      `proposal-card-${stockAdjustmentProposal.id}`,
      `proposal-group-card-${CHANGE_PROPOSAL_GROUP_ID}`,
      `proposal-card-${settingsProposal.id}`,
    ]);
    const settings = screen.getByTestId(`proposal-card-${settingsProposal.id}`);
    expect(within(settings).getByText(t.warningKeyExpired)).toBeInTheDocument();
    expect(within(settings).getByText(t.yes)).toBeInTheDocument();
    expect(within(settings).getAllByText(t.operation['settings.update'])).toHaveLength(1);
  });

  it('words a stock adjustment as a delta with its reason and the live balance', async () => {
    usePending([stockAdjustmentProposal]);

    renderPanel();

    const delta = await screen.findByTestId('proposal-stock-delta');
    expect(within(delta).getByText('+50 pieces')).toBeInTheDocument();
    expect(delta).toHaveTextContent(t.stockReason({ reason: 'New delivery from the printer' }));
    expect(await within(delta).findByText(t.stockOnHandNow({ count: 12 }))).toBeInTheDocument();
    expect(within(delta).getByText(t.stockDeltaRule)).toBeInTheDocument();
    expect(within(delta).queryByText(/62/u)).toBeNull();
  });

  it('approves a group with exactly the item ids it shows', async () => {
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null));
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...changeProposalGroup, status: 'applied', items: changeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.approveGroup({ count: 5 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByText(t.approveGroupBody({ count: 5 }))).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Launch the printed field guide');
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: changeProposalGroup.items.map((item) => item.id) }));
    expect(await screen.findByText(t.outcomeGroupApplied({ count: 5 }))).toBeInTheDocument();
  });

  it('reloads a group that changed on the server and says so', async () => {
    const [first] = changeProposalGroup.items;
    if (first === undefined) throw new Error('missing fixture');
    const extra = { ...first, id: 'proposal-field-guide-extra', groupPosition: 6 };
    let groupReads = 0;
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null));
    server.use(
      http.get('/api/change-proposals/groups/:id', () => {
        groupReads += 1;
        const group = groupReads === 1 ? changeProposalGroup : { ...changeProposalGroup, items: [...changeProposalGroup.items, extra] };
        return HttpResponse.json({ ok: true, data: { group } });
      }),
      http.post('/api/change-proposals/groups/:id/approve', () => HttpResponse.json({
        ok: false,
        error: { code: 'conflict', message: 'The group changed', details: { changeProposalGroupItemIds: [...changeProposalGroup.items.map((item) => item.id), extra.id] } },
      }, { status: 409 })),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.approveGroup({ count: 5 }) }));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));

    expect(await screen.findByTestId('proposal-group-changed')).toHaveTextContent(t.groupChanged);
    expect(await screen.findByRole('button', { name: t.approveGroup({ count: 6 }) })).toBeInTheDocument();
  });

  it('rejects with a note that is sent to the server', async () => {
    usePending([settingsProposal]);
    let body: unknown;
    server.use(http.post('/api/change-proposals/:id/reject', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ ok: true, data: { proposal: settledView(settingsProposal, { status: 'rejected', decisionNote: 'Not now' }) } });
    }));

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-reject'));
    const dialog = await screen.findByTestId('proposal-reject-dialog');
    expect(within(dialog).getByText(t.rejectNoteHelp)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByTestId('proposal-reject-note'), 'Not now');
    await userEvent.click(within(dialog).getByTestId('proposal-reject-confirm'));

    await waitFor(() => expect(body).toEqual({ note: 'Not now' }));
    expect(await screen.findByText(t.outcomeRejected)).toBeInTheDocument();
  });

  it.each([
    ['stale', null, t.outcomeStale],
    ['failed', 'Stock cannot go below zero', t.outcomeFailed({ reason: 'Stock cannot go below zero' })],
  ] as const)('explains a %s approval on the card', async (status, failureMessage, explanation) => {
    usePending([stockAdjustmentProposal]);
    server.use(http.post('/api/change-proposals/:id/approve', () => HttpResponse.json({
      ok: true,
      data: { proposal: settledView(stockAdjustmentProposal, { status, failureMessage, failureCode: failureMessage === null ? null : 'conflict' }) },
    })));

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    expect(await screen.findByTestId('proposal-approve-summary'))
      .toHaveTextContent(`${t.approveStockAdded({ target: 'Creator Workbook (print)', count: 50 })} ${t.approveNothingElse}`);
    await userEvent.click(screen.getByTestId('proposal-approve-confirm'));

    const outcome = await screen.findByTestId(`proposal-outcome-${stockAdjustmentProposal.id}`);
    expect(outcome).toHaveTextContent(explanation);
    expect(outcome).toHaveFocus();
  });

  it('tells the owner to retry when the shop is busy and changes nothing', async () => {
    usePending([settingsProposal]);
    server.use(http.post('/api/change-proposals/:id/approve', () => HttpResponse.json(
      { ok: false, error: { code: 'unavailable', message: 'busy', details: { retryAfterSeconds: 5 } } },
      { status: 503 },
    )));

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));

    expect(await screen.findByTestId('proposal-busy')).toHaveTextContent(t.busy);
    expect(screen.getByTestId(`proposal-card-${settingsProposal.id}`)).toBeInTheDocument();
    expect(screen.getByTestId('proposal-approve')).toBeEnabled();
  });

  it('does not let the owner approve an operation the page does not know', async () => {
    usePending([{ ...settingsProposal, id: 'proposal-future', operation: 'coupon.create', target: { kind: 'settings', id: null } }]);

    renderPanel();

    const card = await screen.findByTestId('proposal-card-proposal-future');
    expect(within(card).getByText(t.unknownOperation)).toBeInTheDocument();
    const technical = within(card).getByTestId('proposal-unknown-operation');
    expect(technical).toHaveTextContent(t.unknownOperationName({ operation: 'coupon.create' }));
    expect(technical).toHaveTextContent(t.unknownTargetKindName({ kind: 'settings' }));
    expect(within(technical).getAllByText(/^(coupon\.create|settings)$/u).map((value) => value.tagName)).toEqual(['BDI', 'BDI']);
    expect(within(card).getByText(t.unknownOperationNotApprovable)).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-approve')).toBeDisabled();
    expect(within(card).getByTestId('proposal-reject')).toBeEnabled();
  });

  it('shows a target kind the page does not know as text and offers only reject', async () => {
    usePending([{ ...settingsProposal, id: 'proposal-space', operation: 'space.update', target: { kind: 'space', id: 'space-1' } }]);

    renderPanel();

    const card = await screen.findByTestId('proposal-card-proposal-space');
    expect(within(card).getByText(t.unknownOperation)).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-target')).toHaveTextContent(normalized(t.unknownTargetKind({ kind: 'space' })));
    expect(within(card).getByTestId('proposal-unknown-operation')).toHaveTextContent(t.unknownOperationName({ operation: 'space.update' }));
    expect(within(card).getByTestId('proposal-unknown-operation')).toHaveTextContent(t.unknownTargetKindName({ kind: 'space' }));
    expect(within(card).getByText(t.unknownOperationNotApprovable)).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-approve')).toBeDisabled();
    expect(within(card).getByTestId('proposal-reject')).toBeEnabled();
  });

  it('offers only reject for a known operation stored with a target kind it does not change', async () => {
    usePending([{ ...settingsProposal, id: 'proposal-misfiled', target: { kind: 'product', id: 'product-1' } }]);

    renderPanel();

    const card = await screen.findByTestId('proposal-card-proposal-misfiled');
    expect(within(card).getByText(t.unknownOperation)).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-unknown-operation')).toHaveTextContent(t.unknownOperationName({ operation: settingsProposal.operation }));
    expect(within(card).getByTestId('proposal-unknown-operation')).toHaveTextContent(t.unknownTargetKindName({ kind: 'product' }));
    expect(within(card).getByTestId('proposal-target')).toHaveTextContent(t.targetKind.product);
    expect(within(card).getByTestId('proposal-approve')).toBeDisabled();
    expect(within(card).getByTestId('proposal-reject')).toBeEnabled();
  });

  it('offers only the rejection of a whole group that holds an item it cannot apply, and says so on that item', async () => {
    const archived = <T extends { groupPosition: number | null; operation: string }>(item: T): T =>
      (item.groupPosition === 4 ? { ...item, operation: 'product.archive' } : item);
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null).map(archived), { ...changeProposalGroup, items: changeProposalGroup.items.map(archived) });

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${CHANGE_PROPOSAL_GROUP_ID}`);
    const step = await within(group).findByTestId('proposal-group-item-proposal-field-guide-publish');
    expect(within(step).getByRole('heading', { level: 3 })).toHaveTextContent(t.groupStep({ position: 4, operation: t.unknownOperation }));
    const technical = within(step).getByTestId('proposal-unknown-operation');
    expect(technical).toHaveTextContent(t.unknownOperationName({ operation: 'product.archive' }));
    expect(technical).toHaveTextContent(t.unknownTargetKindName({ kind: 'product' }));
    expect(technical).toHaveTextContent(t.unknownOperationNotApprovableInGroup);
    expect(technical).not.toHaveTextContent(t.unknownOperationNotApprovable);
    expect(within(group).getByTestId('proposal-group-approve')).toBeDisabled();
    expect(within(group).getByTestId('proposal-group-reject')).toBeEnabled();
  });

  it('titles a history row of a known operation stored with another target kind as a change of an unknown kind', async () => {
    usePending([]);
    const misfiled = settledView({ ...settingsProposal, id: 'proposal-history-misfiled', target: { kind: 'product', id: 'product-1' } }, { status: 'rejected' });
    server.use(http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
      ok: true,
      data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [misfiled] : [], nextCursor: null, hasMore: false },
    })));

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${misfiled.id}`);
    expect(row).toHaveTextContent(t.unknownOperation);
    expect(row).not.toHaveTextContent(t.operation['settings.update']);
  });

  it('explains a stale history row this version cannot apply by the version, and the stale rows beside it without blaming the shop', async () => {
    const misfiledNote = 'This release applies the operation "settings.update" only to a settings target, not to a "product" target, so the proposal cannot be applied; nothing was changed';
    const sibling = settledView({ ...settingsProposal, id: 'proposal-history-sibling', groupId: 'group-version', groupPosition: 1 }, { status: 'stale' });
    const misfiled = settledView({
      ...settingsProposal, id: 'proposal-history-misfiled', groupId: 'group-version', groupPosition: 2, target: { kind: 'product', id: 'product-1' },
    }, { status: 'stale' });
    const unrecorded = settledView({ ...settingsProposal, id: 'proposal-history-unrecorded', target: { kind: 'space', id: 'space-1' } }, { status: 'stale' });
    const notes: Record<string, string | null> = {
      [sibling.id]: `Not applied: item 2 (${misfiled.id}) of this group could not be applied, so nothing in the group was changed`,
      [misfiled.id]: misfiledNote,
      [unrecorded.id]: null,
    };
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [sibling, misfiled, unrecorded] : [], nextCursor: null, hasMore: false },
      })),
      http.get('/api/change-proposals/:id', ({ params }) => {
        const proposal = [sibling, misfiled, unrecorded].find((entry) => entry.id === params['id']) ?? unrecorded;
        return HttpResponse.json({
          ok: true,
          data: { proposal: { ...proposal, events: [{ sequence: 1, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: notes[proposal.id] ?? null, at: '2026-11-20T12:00:00.000Z' }] } },
        });
      }),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const misfiledRow = await screen.findByTestId(`proposal-history-${misfiled.id}`);
    expect(await within(misfiledRow).findByText(t.outcomeStaleNotApplicable)).toBeInTheDocument();
    expect(within(misfiledRow).getByTestId('proposal-history-status')).toHaveTextContent(t.statusStaleNotApplicable);
    const siblingRow = screen.getByTestId(`proposal-history-${sibling.id}`);
    expect(within(siblingRow).getByTestId('proposal-history-status')).toHaveTextContent(t.statusStaleUndetermined);
    expect(siblingRow).toHaveTextContent(t.outcomeStaleUndetermined);
    const unrecordedRow = screen.getByTestId(`proposal-history-${unrecorded.id}`);
    await waitFor(() => expect(unrecordedRow).toHaveTextContent(t.outcomeStaleUndetermined));
    expect(within(unrecordedRow).getByTestId('proposal-history-status')).toHaveTextContent(t.statusStaleUndetermined);

    for (const row of [misfiledRow, siblingRow, unrecordedRow]) await userEvent.click(within(row).getByTestId('proposal-history-toggle'));
    expect(await within(misfiledRow).findByTestId('proposal-timeline')).toHaveTextContent(t.eventStaleNotApplicable);
    expect(await within(siblingRow).findByTestId('proposal-timeline')).toHaveTextContent(t.eventStaleUndetermined);
    expect(await within(unrecordedRow).findByTestId('proposal-timeline')).toHaveTextContent(t.eventStaleUndetermined);
    for (const row of [misfiledRow, siblingRow, unrecordedRow]) {
      expect(row).not.toHaveTextContent(t.status.stale);
      expect(row).not.toHaveTextContent(t.event.stale);
      expect(row).not.toHaveTextContent(t.outcomeStale);
      expect(row).not.toHaveTextContent(t.outcomeStaleUnconfirmed);
    }
  });

  it.each(['lesson_image', 'Lesson-Image'])('never loads a content-addressed image whose kind segment is %s', async (kind) => {
    const later = `/api/public/assets/${kind}/${'a'.repeat(64)}.png`;
    usePending([{ ...settingsProposal, id: 'proposal-later-image', input: { logoUrl: later }, effect: { logoUrl: { before: null, after: later } } }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-logoUrl');
    expect(within(row).getByTestId('proposal-image-unavailable')).toHaveTextContent(t.imageUnavailableInThisVersion);
    expect([...container.querySelectorAll('img')].map((image) => image.getAttribute('src'))).not.toContain(later);
  });

  it('says an image of a kind this version does not know is not available, and never loads it', async () => {
    const later = `/api/public/assets/lesson-image/${'a'.repeat(64)}.png`;
    usePending([{ ...settingsProposal, id: 'proposal-later-image', input: { logoUrl: later }, effect: { logoUrl: { before: null, after: later } } }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-logoUrl');
    expect(within(row).getByTestId('proposal-image-unavailable')).toHaveTextContent(t.imageUnavailableInThisVersion);
    expect(within(row).getByText(later)).toBeInTheDocument();
    expect([...container.querySelectorAll('img')].map((image) => image.getAttribute('src'))).not.toContain(later);
  });

  it('shows a foreign image address as text, never as an image', async () => {
    usePending([{
      ...settingsProposal,
      id: 'proposal-logo',
      input: { logoUrl: 'https://images.example.org/logo.png' },
      effect: { logoUrl: { before: '/api/public/assets/logo/current.png', after: 'https://images.example.org/logo.png' } },
    }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-logoUrl');
    expect(within(row).getByText('https://images.example.org/logo.png')).toBeInTheDocument();
    const sources = [...container.querySelectorAll('img')].map((image) => image.getAttribute('src'));
    expect(sources).toEqual(['/api/public/assets/logo/current.png']);
  });

  it('shows an image awaiting approval only through the owner preview, with its loading and failed states', async () => {
    const digest = 'c'.repeat(64);
    const proposed = `/api/public/assets/logo/${digest}.png`;
    usePending([{
      ...settingsProposal,
      id: 'proposal-quarantined-logo',
      input: { logoUrl: proposed },
      effect: { logoUrl: { before: '/api/public/assets/logo/current.png', after: proposed } },
    }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-logoUrl');
    const preview = within(row).getByTestId('proposed-image');
    expect(preview).toHaveAttribute('data-state', 'loading');
    expect(within(preview).getByRole('status')).toHaveTextContent(t.proposedImageLoading);
    expect(within(preview).getByTestId('proposed-image-facts')).toHaveTextContent(t.proposedImageFacts({ format: 'PNG', fingerprint: digest.slice(0, 12) }));
    expect(within(preview).getByText(t.proposedImageOwnerPreview)).toBeInTheDocument();
    const sources = [...container.querySelectorAll('img')].map((image) => image.getAttribute('src'));
    expect(sources).toEqual(['/api/public/assets/logo/current.png', `/api/change-proposals/proposal-quarantined-logo/assets/${digest}`]);

    const image = within(preview).getByRole('img', { name: t.proposedImageAlt });
    fireEvent.load(image);
    expect(preview).toHaveAttribute('data-state', 'loaded');
    expect(within(preview).queryByRole('status')).toBeNull();
    fireEvent.error(image);
    expect(preview).toHaveAttribute('data-state', 'failed');
    expect(within(preview).getByRole('alert')).toHaveTextContent(t.proposedImageFailed);
    expect(within(preview).queryByRole('img')).toBeNull();
    expect(within(preview).queryByText(t.proposedImageOwnerPreview)).toBeNull();
    expect(within(preview).getByText(proposed)).toBeInTheDocument();
    expect(within(preview).getByTestId('content-address')).toHaveAttribute('title', proposed);
    expect(within(preview).getByTestId('content-address-short')).toHaveTextContent(`/api/public/assets/logo/${digest.slice(0, 12)}…${digest.slice(-4)}.png`);
  });

  it('never renders a proposed SVG inline: it offers a download through the owner preview and says why', async () => {
    const digest = 'd'.repeat(64);
    const proposed = `/api/public/assets/logo/${digest}.svg`;
    usePending([{
      ...settingsProposal,
      id: 'proposal-quarantined-svg',
      input: { logoUrl: proposed },
      effect: { logoUrl: { before: null, after: proposed } },
    }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-logoUrl');
    const preview = within(row).getByTestId('proposed-image');
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(within(preview).getByText(t.proposedImageSvgReason)).toBeInTheDocument();
    const link = within(preview).getByRole('link', { name: t.proposedImageSvgDownload });
    expect(link).toHaveAttribute('href', `/api/change-proposals/proposal-quarantined-svg/assets/${digest}`);
    expect(link).toHaveAttribute('download', `${digest}.svg`);
    expect(within(preview).getByTestId('proposed-image-facts')).toHaveTextContent(t.proposedImageFacts({ format: 'SVG', fingerprint: digest.slice(0, 12) }));
  });

  it('loads a proposed address that an earlier approval already published through the owner preview too', async () => {
    const digest = 'e'.repeat(64);
    const published = `/api/public/assets/product-cover/${digest}.png`;
    usePending([{
      ...stockAdjustmentProposal,
      id: 'proposal-reused-cover',
      operation: 'product.update',
      target: { kind: 'product', id: 'product-field-guide' },
      targetLabel: 'Field Guide (print)',
      input: { id: 'product-field-guide', coverUrl: published },
      effect: { coverUrl: { before: null, after: published } },
    }]);

    const { container } = renderPanel();

    const row = await screen.findByTestId('proposal-field-coverUrl');
    const preview = within(row).getByTestId('proposed-image');
    expect([...container.querySelectorAll('img')].map((image) => image.getAttribute('src')))
      .toEqual([`/api/change-proposals/proposal-reused-cover/assets/${digest}`]);
    fireEvent.load(within(preview).getByRole('img', { name: t.proposedImageAlt }));
    expect(preview).toHaveAttribute('data-state', 'loaded');
    expect(within(preview).queryByRole('alert')).toBeNull();
    expect(within(preview).getByText(t.proposedImageOwnerPreview)).toBeInTheDocument();
    expect(t.proposedImageOwnerPreview).toContain('may already be public');
    expect(t.proposedImageOwnerPreview).not.toMatch(/can see this image/u);
  });

  it('says the proposed image is gone, not that the shop changed, when an approval ends stale for a missing image', async () => {
    const digest = 'f'.repeat(64);
    const proposed = `/api/public/assets/logo/${digest}.png`;
    const pending = { ...settingsProposal, id: 'proposal-gone-logo', input: { logoUrl: proposed }, effect: { logoUrl: { before: null, after: proposed } } };
    const decided = settledView(pending, { status: 'stale' });
    usePending([pending]);
    server.use(
      http.post('/api/change-proposals/:id/approve', () => HttpResponse.json({ ok: true, data: { proposal: decided } })),
      http.get('/api/change-proposals/:id', () => HttpResponse.json({
        ok: true,
        data: {
          proposal: {
            ...decided,
            events: [
              { sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'key-1', note: null, at: '2026-11-19T12:00:00.000Z' },
              { sequence: 2, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: changeProposalImageMissingNote({ kind: 'logo', digest, extension: 'png' }), at: '2026-11-20T12:00:00.000Z' },
            ],
          },
        },
      })),
    );

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));
    const outcome = await screen.findByTestId('proposal-outcome-proposal-gone-logo');
    expect(outcome).toHaveTextContent(t.outcomeImageUnavailable);
    expect(outcome).not.toHaveTextContent(t.outcomeStale);
  });

  it('explains a stale proposal of a missing image in the history row and its timeline, and any other stale proposal as before', async () => {
    const digest = 'a'.repeat(64);
    const proposed = `/api/public/assets/logo/${digest}.png`;
    const siblingCover = `/api/public/assets/product-cover/${'b'.repeat(64)}.png`;
    const gone = settledView({ ...settingsProposal, id: 'proposal-history-gone', input: { logoUrl: proposed }, effect: { logoUrl: { before: null, after: proposed } } }, { status: 'stale' });
    const moved = settledView({ ...settingsProposal, id: 'proposal-history-moved' }, { status: 'stale' });
    const sibling = settledView({
      ...stockAdjustmentProposal,
      id: 'proposal-history-sibling',
      groupId: 'group-history',
      groupPosition: 2,
      operation: 'product.update',
      input: { id: 'product-field-guide', coverUrl: siblingCover },
      effect: { coverUrl: { before: null, after: siblingCover } },
    }, { status: 'stale' });
    const detailsRead: string[] = [];
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [gone, moved, sibling] : [], nextCursor: null, hasMore: false },
      })),
      http.get('/api/change-proposals/:id', ({ params }) => {
        detailsRead.push(String(params['id']));
        const proposal = [gone, sibling].find((entry) => entry.id === params['id']) ?? moved;
        const note = params['id'] === gone.id
          ? changeProposalImageMissingNote({ kind: 'logo', digest, extension: 'png' })
          : params['id'] === sibling.id ? 'Not applied because item 1 of the group did not apply' : null;
        return HttpResponse.json({
          ok: true,
          data: { proposal: { ...proposal, events: [{ sequence: 1, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note, at: '2026-11-20T12:00:00.000Z' }] } },
        });
      }),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const goneRow = await screen.findByTestId(`proposal-history-${gone.id}`);
    expect(await within(goneRow).findByText(t.outcomeImageUnavailable)).toBeInTheDocument();
    expect(goneRow).not.toHaveTextContent(t.outcomeStale);
    expect(within(goneRow).getByTestId('proposal-history-status')).toHaveTextContent(t.statusStaleImageUnavailable);
    const movedRow = screen.getByTestId(`proposal-history-${moved.id}`);
    expect(movedRow).toHaveTextContent(t.outcomeStale);
    expect(within(movedRow).getByTestId('proposal-history-status')).toHaveTextContent(t.status.stale);
    const siblingRow = screen.getByTestId(`proposal-history-${sibling.id}`);
    await waitFor(() => expect(detailsRead).toContain(sibling.id));
    expect(within(siblingRow).getByTestId('proposal-history-status')).toHaveTextContent(t.status.stale);
    expect(siblingRow).toHaveTextContent(t.outcomeStale);
    expect(detailsRead.toSorted()).toEqual([gone.id, sibling.id].toSorted());

    await userEvent.click(within(goneRow).getByTestId('proposal-history-toggle'));
    const timeline = await within(goneRow).findByTestId('proposal-timeline');
    expect(timeline).toHaveTextContent(t.eventStaleImageUnavailable);
    expect(timeline).not.toHaveTextContent(t.event.stale);
    expect(timeline).not.toHaveTextContent(t.outcomeImageUnavailable);
    expect(timeline).not.toHaveTextContent('image_unavailable');
    const address = within(within(goneRow).getByTestId('proposal-field-logoUrl')).getByTestId('content-address');
    expect(address).toHaveAttribute('title', proposed);
    expect(address).toHaveTextContent(`/api/public/assets/logo/${digest.slice(0, 12)}…${digest.slice(-4)}.png`);
  });

  it('lists decided proposals in the history tab with their status and note', async () => {
    usePending([]);
    server.use(http.get('/api/change-proposals', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      return HttpResponse.json({
        ok: true,
        data: {
          proposals: status === 'decided' ? [settledView(settingsProposal, { status: 'rejected', decisionNote: 'Keep the old address' })] : [],
          nextCursor: null,
          hasMore: false,
        },
      });
    }));

    renderPanel();

    expect(await screen.findByText(t.pendingEmptyTitle)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${settingsProposal.id}`);
    expect(within(row).getByTestId('proposal-history-status')).toHaveTextContent(t.status.rejected);
    expect(row).toHaveTextContent(t.decisionNote({ note: 'Keep the old address' }));
  });

  it('approves a group with the item ids in position order, whatever order the server serves them in', async () => {
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null), { ...changeProposalGroup, items: changeProposalGroup.items.toReversed() });
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...changeProposalGroup, status: 'applied', items: changeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.approveGroup({ count: 5 }) }));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: changeProposalGroup.items.map((item) => item.id) }));
  });

  it('closes the approval and sends nothing when a refetch changes the group while the dialog is open', async () => {
    const [first] = changeProposalGroup.items;
    if (first === undefined) throw new Error('missing fixture');
    const extra = { ...first, id: 'proposal-field-guide-extra', groupPosition: 6 };
    let grown = false;
    let approved = false;
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null));
    server.use(
      http.get('/api/change-proposals/groups/:id', () => HttpResponse.json({
        ok: true,
        data: { group: grown ? { ...changeProposalGroup, items: [...changeProposalGroup.items, extra] } : changeProposalGroup },
      })),
      http.post('/api/change-proposals/groups/:id/approve', () => {
        approved = true;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unexpected' } }, { status: 500 });
      }),
    );

    const { queryClient } = renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.approveGroup({ count: 5 }) }));
    expect(await screen.findByTestId('proposal-approve-dialog')).toBeInTheDocument();
    grown = true;
    await queryClient.invalidateQueries(actions.changeProposalsInvalidates());

    expect(await screen.findByTestId('proposal-group-changed')).toHaveTextContent(t.groupChanged);
    await waitFor(() => expect(screen.queryByTestId('proposal-approve-dialog')).toBeNull());
    expect(approved).toBe(false);
    expect(await screen.findByRole('button', { name: t.approveGroup({ count: 6 }) })).toBeEnabled();
  });

  it('says the group changed without claiming an attempt when no dialog was open', async () => {
    const [first] = changeProposalGroup.items;
    if (first === undefined) throw new Error('missing fixture');
    let grown = false;
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null));
    server.use(http.get('/api/change-proposals/groups/:id', () => HttpResponse.json({
      ok: true,
      data: { group: grown ? { ...changeProposalGroup, items: [...changeProposalGroup.items, { ...first, id: 'proposal-field-guide-extra', groupPosition: 6 }] } : changeProposalGroup },
    })));

    const { queryClient } = renderPanel();

    expect(await screen.findByRole('button', { name: t.approveGroup({ count: 5 }) })).toBeInTheDocument();
    grown = true;
    await queryClient.invalidateQueries(actions.changeProposalsInvalidates());

    const notice = await screen.findByTestId('proposal-group-changed');
    expect(notice).toHaveTextContent(t.groupChangedWhileReviewing);
    expect(notice).not.toHaveTextContent(t.groupChanged);
    expect(t.groupChangedWhileReviewing).not.toMatch(/applied/u);
  });

  it.each(['expired', 'withdrawn', 'applied'] as const)('closes an open dialog when the group is %s elsewhere', async (status) => {
    let closed = false;
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null));
    server.use(http.get('/api/change-proposals/groups/:id', () => HttpResponse.json({
      ok: true,
      data: { group: closed ? { ...changeProposalGroup, status } : changeProposalGroup },
    })));

    const { queryClient } = renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.rejectGroup }));
    expect(await screen.findByTestId('proposal-reject-dialog')).toBeInTheDocument();
    closed = true;
    await queryClient.invalidateQueries(actions.changeProposalGroup(CHANGE_PROPOSAL_GROUP_ID));

    await waitFor(() => expect(screen.queryByTestId('proposal-reject-dialog')).toBeNull());
    const card = screen.getByTestId(`proposal-group-card-${CHANGE_PROPOSAL_GROUP_ID}`);
    expect(within(card).getByText(t.status[status])).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: t.rejectGroup })).toBeNull();
  });

  it.each(['applied', 'rejected'] as const)('drops the pending previews, file controls and access warnings of a group %s elsewhere', async (status) => {
    const [first] = fileChangeProposalGroup.items;
    if (first === undefined) throw new Error('missing fixture');
    const digest = '9'.repeat(64);
    const proposedCover = `/api/public/assets/product-cover/${digest}.png`;
    const coverItem = {
      ...first,
      id: 'proposal-group-cover',
      groupPosition: 5,
      operation: 'product.update',
      target: { kind: 'product' as const, id: 'product-studio-field-guide-digital' },
      targetLabel: 'Field Guide (digital)',
      input: { id: 'product-studio-field-guide-digital', coverUrl: proposedCover },
      effect: { coverUrl: { before: null, after: proposedCover } },
    };
    const accessItem = { ...accessGoneProposal, groupId: FILE_GROUP_ID, groupTitle: first.groupTitle, groupPosition: 6, events: first.events };
    const open = { ...fileChangeProposalGroup, items: [...fileChangeProposalGroup.items, coverItem, accessItem] };
    let settled = false;
    usePending(pendingFileChangeProposals.filter((proposal) => proposal.groupId !== null), open);
    server.use(http.get('/api/change-proposals/groups/:id', () => HttpResponse.json({
      ok: true,
      data: { group: settled ? { ...open, status, items: open.items.map((item) => ({ ...item, status })) } : open },
    })));

    const { queryClient } = renderPanel();

    const card = await screen.findByTestId(`proposal-group-card-${FILE_GROUP_ID}`);
    expect(await within(card).findByTestId('proposed-image')).toBeInTheDocument();
    expect(within(card).getByTestId('proposed-file-download')).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-access-refused')).toBeInTheDocument();

    settled = true;
    await queryClient.invalidateQueries(actions.changeProposalGroup(FILE_GROUP_ID));

    await waitFor(() => expect(within(card).getByText(t.status[status])).toBeInTheDocument());
    expect(within(card).queryByTestId('proposed-image')).toBeNull();
    expect(within(card).queryByTestId('proposed-file-download')).toBeNull();
    expect(within(card).queryByTestId('proposal-access-refused')).toBeNull();
    expect(within(card).queryByText(t.proposedImageOwnerPreview)).toBeNull();
  });

  it('keeps text written by the key out of the application sentences and isolates it where it is shown', async () => {
    const title = 'Spring” \u202Elaunch';
    const keyName = 'Agent \u202Eone';
    const items = changeProposalGroup.items.map((item) => ({ ...item, groupTitle: title }));
    const group = { ...changeProposalGroup, title, proposedBy: { ...changeProposalGroup.proposedBy, keyName }, items };
    usePending(pendingChangeProposals.filter((proposal) => proposal.groupId !== null).map((proposal) => ({ ...proposal, groupTitle: title })), group);
    server.use(http.post('/api/change-proposals/groups/:id/approve', () => HttpResponse.json({
      ok: true,
      data: { group: { ...group, status: 'stale', items: items.map((item) => ({ ...item, status: 'stale' })) } },
    })));

    renderPanel();

    const titleElement = await screen.findByTestId('proposal-group-title');
    expect(titleElement.querySelector('bdi')).toHaveTextContent(title);
    const card = screen.getByTestId(`proposal-group-card-${CHANGE_PROPOSAL_GROUP_ID}`);
    expect([...card.querySelectorAll('bdi')].map((element) => element.textContent)).toContain(keyName);
    await userEvent.click(screen.getByRole('button', { name: t.approveGroup({ count: 5 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(dialog).not.toHaveTextContent('Spring');
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    const outcome = await screen.findByTestId(`proposal-outcome-${CHANGE_PROPOSAL_GROUP_ID}`);
    expect(outcome).toHaveTextContent(t.groupHeading({ count: 5 }));
    expect(outcome).not.toHaveTextContent('Spring');
  });

  it('confirms a single approval by naming the target and what will happen', async () => {
    usePending([{
      ...stockAdjustmentProposal,
      id: 'proposal-publish',
      operation: 'product.publish',
      target: { kind: 'product', id: 'product-field-guide' },
      targetLabel: 'Field Guide (print)',
      input: { id: 'product-field-guide' },
      effect: { published: { before: false, after: true } },
    }]);

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    expect(await screen.findByTestId('proposal-approve-summary'))
      .toHaveTextContent(`${t.approveProductPublish({ target: 'Field Guide (print)' })} ${t.approveNothingElse}`);
  });

  it('shows a new record as one framed list with readable values and a fallback for an image that fails', async () => {
    const created = pendingChangeProposals.find((proposal) => proposal.id === 'proposal-field-guide-product');
    if (created === undefined) throw new Error('missing fixture');
    usePending([{ ...created, groupId: null, groupTitle: null, groupPosition: null }]);

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${created.id}`);
    const record = within(card).getByTestId('proposal-new-record');
    expect(within(card).getAllByText(t.newRecordCaption)).toHaveLength(1);
    expect(within(card).queryByText(t.columnAfter)).toBeNull();
    expect(within(record).getByText(en.salesLinks.physical)).toBeInTheDocument();
    expect(within(record).queryByText('physical')).toBeNull();
    const image = record.querySelector('img');
    if (image === null) throw new Error('missing image');
    fireEvent.error(image);
    expect(await within(record).findByText(t.imageNotShown)).toBeInTheDocument();
    expect(within(record).getByText('/api/public/assets/product-cover/field-guide.webp')).toBeInTheDocument();
    expect(record.querySelector('img')).toBeNull();
  });

  it('shows a new price as the framed new-record block with its terms on one line, alone and as a group step', async () => {
    const groupPrice = pendingChangeProposals.find((proposal) => proposal.id === 'proposal-field-guide-price');
    if (groupPrice === undefined) throw new Error('missing fixture');
    usePending([...pendingChangeProposals.filter((proposal) => proposal.groupId !== null), {
      ...groupPrice,
      id: 'proposal-club-yearly',
      groupId: null,
      groupTitle: null,
      groupPosition: null,
      target: { kind: 'product', id: 'product-club' },
      targetLabel: 'Studio Club',
      input: { productId: 'product-club', kind: 'recurring', interval: 'year', amountCents: 49000, currency: 'PLN' },
      effect: { activePrices: {
        before: [{ kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN' }],
        after: [{ kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN' }, { kind: 'recurring', interval: 'year', amountCents: 49000, currency: 'PLN' }],
      } },
    }]);

    renderPanel();

    const card = await screen.findByTestId('proposal-card-proposal-club-yearly');
    const record = within(card).getByTestId('proposal-new-record');
    expect(record).toHaveTextContent(t.newRecordCaption);
    expect(within(record).getByTestId('proposal-field-price')).toHaveTextContent(
      normalized(t.priceRecurring({ price: formatPrice(49000, 'PLN', 'en'), interval: t.priceInterval.year })),
    );
    expect(within(card).queryByText(t.columnNow)).toBeNull();
    expect(within(card).queryByText(t.columnAfter)).toBeNull();

    const step = await screen.findByTestId('proposal-group-item-proposal-field-guide-price');
    expect(within(step).getByTestId('proposal-field-price')).toHaveTextContent(normalized(t.priceOneTime({ price: formatPrice(3900, 'PLN', 'en') })));
    expect(within(step).queryByText(t.columnNow)).toBeNull();
  });

  it('names which price a price change touches, on the card and in the confirmation', async () => {
    usePending([{
      ...stockAdjustmentProposal,
      id: 'proposal-club-price-off',
      operation: 'price.deactivate',
      target: { kind: 'price', id: 'price-club-monthly' },
      targetLabel: 'Studio Club',
      targetPrice: { kind: 'recurring', interval: 'month', intervalCount: 1, amountCents: 4900, currency: 'PLN' },
      input: { id: 'price-club-monthly' },
      effect: { active: { before: true, after: false } },
    }]);
    const price = t.priceRecurring({ price: formatPrice(4900, 'PLN', 'en'), interval: t.priceInterval.month });

    renderPanel();

    const card = await screen.findByTestId('proposal-card-proposal-club-price-off');
    expect(within(card).getByTestId('proposal-target')).toHaveTextContent(normalized(t.targetWithPrice({ product: 'Studio Club', price })));
    expect(within(card).getByRole('heading', { level: 3, name: t.fields.activePrice })).toBeInTheDocument();
    await userEvent.click(within(card).getByTestId('proposal-approve'));
    expect(await screen.findByTestId('proposal-approve-summary'))
      .toHaveTextContent(normalized(`${t.approvePriceDeactivate({ target: 'Studio Club', price })} ${t.approveNothingElse}`));
  });

  it('says a target no longer exists instead of showing the proposed title', async () => {
    usePending([{
      ...stockAdjustmentProposal,
      id: 'proposal-gone',
      operation: 'product.update',
      target: { kind: 'product', id: 'product-removed' },
      targetLabel: null,
      input: { id: 'product-removed', title: 'Renamed workbook' },
      effect: { title: { before: 'Old workbook', after: 'Renamed workbook' } },
    }]);

    renderPanel();

    const target = await screen.findByTestId('proposal-target');
    expect(target).toHaveTextContent(`${t.targetKind.product}: ${t.targetGone}`);
    expect(target).not.toHaveTextContent('Renamed workbook');
  });

  it('starts a long text expanded when the collapsed beginnings of both sides are the same', async () => {
    const opening = 'This opening paragraph stays exactly the same in both versions. '.repeat(6);
    usePending([{
      ...stockAdjustmentProposal,
      id: 'proposal-description',
      operation: 'product.update',
      target: { kind: 'product', id: STOCK_PRODUCT_ID },
      input: { id: STOCK_PRODUCT_ID, description: `${opening}New ending.` },
      effect: { description: { before: `${opening}Old ending.`, after: `${opening}New ending.` } },
    }]);

    renderPanel();

    const row = await screen.findByTestId('proposal-field-description');
    expect(within(row).getAllByRole('button', { name: t.showLess })).toHaveLength(2);
    expect(within(row).getByText(/New ending\./u)).toBeInTheDocument();
  });

  it('appends the next page of waiting proposals and moves focus to the first new card', async () => {
    usePending([]);
    server.use(http.get('/api/change-proposals', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      return HttpResponse.json({
        ok: true,
        data: cursor === null
          ? { proposals: [stockAdjustmentProposal], nextCursor: stockAdjustmentProposal.id, hasMore: true }
          : { proposals: [settingsProposal], nextCursor: null, hasMore: false },
      });
    }));

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposals-load-more'));

    const added = await screen.findByTestId(`proposal-card-${settingsProposal.id}`);
    expect(screen.getByTestId(`proposal-card-${stockAdjustmentProposal.id}`)).toBeInTheDocument();
    await waitFor(() => expect(added.parentElement).toHaveFocus());
    expect(screen.queryByTestId('proposals-load-more')).toBeNull();
  });

  it('keeps the list when the next page fails and retries only that page', async () => {
    usePending([]);
    let failNext = true;
    server.use(http.get('/api/change-proposals', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      if (cursor === null) return HttpResponse.json({ ok: true, data: { proposals: [stockAdjustmentProposal], nextCursor: stockAdjustmentProposal.id, hasMore: true } });
      if (failNext) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });
      return HttpResponse.json({ ok: true, data: { proposals: [settingsProposal], nextCursor: null, hasMore: false } });
    }));

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposals-load-more'));
    const failure = await screen.findByTestId('proposals-load-more-error');
    expect(failure).toHaveTextContent(t.loadMoreFailed);
    expect(screen.getByTestId(`proposal-card-${stockAdjustmentProposal.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('proposals-load-more')).toBeNull();

    failNext = false;
    await userEvent.click(within(failure).getByRole('button', { name: en.common.retry }));
    const added = await screen.findByTestId(`proposal-card-${settingsProposal.id}`);
    expect(screen.getByTestId(`proposal-card-${stockAdjustmentProposal.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('proposals-load-more-error')).toBeNull();
    await waitFor(() => expect(added.parentElement).toHaveFocus());
  });

  it('keeps the cards, an open dialog and the settled notices when a background refetch fails', async () => {
    usePending([stockAdjustmentProposal, settingsProposal]);
    server.use(http.post('/api/change-proposals/:id/approve', () => HttpResponse.json({
      ok: true,
      data: { proposal: settledView(stockAdjustmentProposal, { status: 'stale' }) },
    })));

    const { queryClient } = renderPanel();

    const stock = await screen.findByTestId(`proposal-card-${stockAdjustmentProposal.id}`);
    await userEvent.click(within(stock).getByTestId('proposal-approve'));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));
    expect(await screen.findByTestId(`proposal-outcome-${stockAdjustmentProposal.id}`)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('proposal-approve-dialog')).toBeNull());

    let failedReads = 0;
    server.use(http.get('/api/change-proposals', () => {
      failedReads += 1;
      return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });
    }));
    const settings = screen.getByTestId(`proposal-card-${settingsProposal.id}`);
    await userEvent.click(within(settings).getByTestId('proposal-reject'));
    expect(await screen.findByTestId('proposal-reject-dialog')).toBeInTheDocument();
    await queryClient.invalidateQueries(actions.changeProposalsInvalidates());

    await waitFor(() => expect(failedReads).toBeGreaterThan(0));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId(`proposal-card-${settingsProposal.id}`)).toBeInTheDocument();
    expect(screen.getByTestId('proposal-reject-dialog')).toBeInTheDocument();
    expect(screen.getByTestId(`proposal-outcome-${stockAdjustmentProposal.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('proposals-load-more-error')).toBeNull();
  });

  it.each([
    [{ emailVerified: false }, t.unverifiedTitle],
    [{ impersonating: true }, t.impersonatingTitle],
  ] as const)('shows an owner who cannot decide (%o) why, without reading proposals', async (context, title) => {
    let listed = false;
    server.use(http.get('/api/change-proposals', () => {
      listed = true;
      return HttpResponse.json({ ok: true, data: { proposals: [], nextCursor: null, hasMore: false } });
    }));

    renderPanel('owner', context);

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
    expect(listed).toBe(false);
  });

  it('shows a file proposal with its file row and lets the owner approve it with a confirmation built from the same data', async () => {
    usePending([fileAddProposal, fileRemoveProposal, fileLastRemoveProposal]);
    const approved: string[] = [];
    server.use(http.post('/api/change-proposals/:id/approve', ({ params }) => {
      approved.push(String(params['id']));
      return HttpResponse.json({ ok: true, data: { proposal: settledView(fileLastRemoveProposal, { status: 'applied', appliedResourceId: 'product-studio-sketch-pack' }) } });
    }));

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${fileAddProposal.id}`);
    expect(within(card).getByText(t.operation['download.add'])).toBeInTheDocument();
    expect(within(card).queryByTestId('proposal-unknown-operation')).toBeNull();
    expect(within(card).getByTestId('proposed-file')).toHaveTextContent('Added: bonus-chapter.epub');
    expect(within(card).getByTestId('proposed-file-download')).toBeEnabled();
    expect(within(card).getByTestId('proposal-approve')).toBeEnabled();

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? ''))
      .toMatch(/^“bonus-chapter\.epub” \(EPUB, .+, fingerprint 3f6c9a0e12bd.+\) will be added to “Field Guide \(digital\)”\. Everyone who has access to this product, current buyers included, can download it at once\. Nothing else changes\.$/u);
    expect(within(dialog).getByTestId('proposal-approve-files')).toHaveTextContent(t.approveFileMissing);
    await userEvent.click(within(dialog).getByRole('button', { name: en.common.cancel }));

    const removal = screen.getByTestId(`proposal-card-${fileRemoveProposal.id}`);
    expect(within(removal).getByText(t.operation['download.remove'])).toBeInTheDocument();
    expect(within(removal).getByTestId('proposed-file')).toHaveTextContent(t.fileBecomesCurrent({ version: 1 }));
    expect(within(removal).getByTestId('proposed-file')).not.toHaveTextContent(t.fileRemoveOnlyFile);
    await userEvent.click(within(removal).getByTestId('proposal-approve'));
    const removalDialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(removalDialog).getByTestId('proposal-approve-summary')).toHaveTextContent(t.fileBecomesCurrent({ version: 1 }));
    expect(within(removalDialog).queryByTestId('proposal-approve-files')).toBeNull();
    await userEvent.click(within(removalDialog).getByRole('button', { name: en.common.cancel }));

    const lastRemoval = screen.getByTestId(`proposal-card-${fileLastRemoveProposal.id}`);
    expect(within(lastRemoval).getByTestId('proposed-file')).toHaveTextContent(t.fileRemoveOnlyFile);
    await userEvent.click(within(lastRemoval).getByTestId('proposal-approve'));
    const lastRemovalDialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(lastRemovalDialog).getByTestId('proposal-approve-files')).toHaveTextContent(t.fileRemoveOnlyFile);
    await userEvent.click(within(lastRemovalDialog).getByTestId('proposal-approve-confirm'));

    expect(await within(screen.getByTestId('toast-stack')).findByText(t.outcomeApplied)).toBeVisible();
    expect(approved).toEqual([fileLastRemoveProposal.id]);
  });

  it('shows what a product grants now and after approval in words and confirms what buyers will get', async () => {
    usePending([accessChangeProposal]);
    let body: unknown = null;
    server.use(http.post('/api/change-proposals/:id/approve', async ({ request, params }) => {
      body = { id: params['id'], payload: await request.text() };
      return HttpResponse.json({ ok: true, data: { proposal: settledView(accessChangeProposal, { status: 'applied', appliedResourceId: 'product-studio-field-guide-digital' }) } });
    }));

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${accessChangeProposal.id}`);
    expect(within(card).getByText(t.operation['product.set-access'])).toBeInTheDocument();
    const row = within(card).getByTestId('proposal-access-changes');
    expect(row).toHaveTextContent('the module “First lines” in every course that uses it (chosen from “Sketching from life”)');
    expect(row).toHaveTextContent('the course “Sketching from life” without its module “Bonus sketches”');
    expect(row).toHaveTextContent('the module “Mixing colours” in every course that uses it (chosen from “Colour basics”)');
    expect(row).toHaveTextContent('the lessons “Mixing palettes”, “Light and shade”, each in every course that uses it (chosen from “Colour basics”)');
    expect(within(row).queryByTestId('access-gone')).toBeNull();
    expect(within(card).queryByTestId('proposal-access-refused')).toBeNull();
    expect(within(card).queryByTestId('proposal-field-accessItems')).toBeNull();

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? '')).toMatch(
      /^Buyers of “Field Guide \(digital\)” will get access to: the course “Sketching from life” without its module “Bonus sketches”; .+ current buyers included, this product grants what this list names at once .+ Nothing else changes\.$/u,
    );
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    expect(await within(screen.getByTestId('toast-stack')).findByText(t.outcomeApplied)).toBeVisible();
    expect(body).toEqual({ id: accessChangeProposal.id, payload: expect.any(String) });
  });

  it('marks a gone id and an archived course and says that approving a list that does not pass the check now would change nothing unless it passes then', async () => {
    usePending([accessGoneProposal]);

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${accessGoneProposal.id}`);
    const row = within(card).getByTestId('proposal-access-changes');
    expect(row).toHaveTextContent('the whole course “Life drawing 2025” (archived)');
    expect(row).toHaveTextContent('the whole course something that no longer exists (course-studio-retired)');
    expect(row).toHaveTextContent('something that no longer exists (lesson-studio-retired)');
    expect(within(row).getAllByTestId('access-gone')).toHaveLength(2);
    const refused = within(card).getByTestId('proposal-access-refused');
    expect(refused).toHaveTextContent(t.accessListRefused);
    expect(refused).toHaveClass('MuiAlert-colorWarning');

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? ''))
      .toBe(`${t.approveProductSetAccessRefused({ target: 'Field Guide (digital)' })} ${t.approveProductSetAccess({
        target: 'Field Guide (digital)',
        access: 'the whole course “Life drawing 2025” (archived); the whole course something that no longer exists (course-studio-retired); '
          + 'the lessons “Mixing palettes”, something that no longer exists (lesson-studio-retired), each in every course that uses it (chosen from “Colour basics”)',
      })}`);
  });

  it('shows a lifted exclusion as the two lists alone, with no note, and confirms only what the new list grants', async () => {
    usePending([accessExclusionLiftedProposal]);

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${accessExclusionLiftedProposal.id}`);
    const row = within(card).getByTestId('proposal-access-changes');
    expect(row).toHaveTextContent('the course “Sketching from life” without its module “Warm-up drills”');
    expect(row).not.toHaveTextContent('other courses');
    expect(within(card).queryByRole('alert')).toBeNull();

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    expect(normalized(within(await screen.findByTestId('proposal-approve-dialog')).getByTestId('proposal-approve-summary').textContent ?? '')).toBe(
      `${t.approveProductSetAccess({ target: 'Field Guide (digital)', access: 'the whole course “Sketching from life”' })} ${t.approveNothingElse}`,
    );
  });

  it('shows the access items of a group, words the one for a product an earlier item creates without current buyers, and approves the group', async () => {
    usePending(pendingAccessChangeProposals.filter((proposal) => proposal.groupId !== null), accessChangeProposalGroup);
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...accessChangeProposalGroup, status: 'applied', items: accessChangeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${ACCESS_GROUP_ID}`);
    const step = await within(group).findByTestId('proposal-group-item-proposal-starter-pack-access');
    expect(step).toHaveTextContent('the product from step 1 (“Starter Pack”)');
    expect(within(step).getByTestId('proposal-access-changes')).toHaveTextContent('the whole course “Colour basics”');

    await userEvent.click(within(group).getByRole('button', { name: t.approveGroup({ count: 3 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    const created = within(dialog).getByTestId('proposal-approve-access-proposal-starter-pack-access');
    expect(normalized(created.textContent ?? '')).toBe('Everyone who later gets access to the new product “Starter Pack” will get access to: the whole course “Colour basics”.');
    expect(within(dialog).getByTestId('proposal-approve-access-proposal-starter-pack-field-guide-access'))
      .toHaveTextContent('Buyers of “Field Guide (digital)” will get access to: the whole course “Sketching from life”; the lesson “Mixing palettes” in every course that uses it');
    expect(within(dialog).getByTestId('proposal-approve-access-proposal-starter-pack-field-guide-access')).toHaveTextContent('current buyers included');
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: accessChangeProposalGroup.items.map((item) => item.id) }));
  });

  it('shows a sender proposal under its own title without a target line and approves it with a confirmation built from the stored proposal', async () => {
    usePending([senderPhoneProposal, senderUnreadableProposal]);
    let shipxRead = false;
    const approved: string[] = [];
    server.use(
      http.get('/api/integrations/shipx', () => {
        shipxRead = true;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'not expected' } }, { status: 500 });
      }),
      http.post('/api/change-proposals/:id/approve', ({ params }) => {
        approved.push(String(params['id']));
        return HttpResponse.json({ ok: true, data: { proposal: settledView(senderPhoneProposal, { status: 'applied' }) } });
      }),
    );

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${senderPhoneProposal.id}`);
    expect(within(card).getByText(t.operation['shipx.set-sender'])).toBeInTheDocument();
    expect(within(card).queryByTestId('proposal-target')).toBeNull();
    expect(card).not.toHaveTextContent(t.targetKind.settings);
    expect(within(card).queryByTestId('proposal-unknown-operation')).toBeNull();
    expect(within(card).getByTestId('proposal-sender-phone')).toHaveTextContent(t.senderFieldHeading({ field: t.senderField.phone, change: t.senderChange.changed }));
    expect(within(card).getAllByTestId(/^proposal-sender-(?!review)/u)).toHaveLength(8);

    const unreadable = screen.getByTestId(`proposal-card-${senderUnreadableProposal.id}`);
    expect(within(unreadable).getByTestId('proposal-sender-unreadable')).toHaveTextContent(t.senderUnreadablePending);

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? ''))
      .toBe(`${t.approveSenderChange({ fields: t.senderField.phone })} ${t.approveNothingElse}`);
    expect(within(dialog).getByTestId('proposal-approve-sender-note')).toHaveTextContent(t.approveSenderCutover);
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    expect(await within(screen.getByTestId('toast-stack')).findByText(t.outcomeApplied)).toBeVisible();
    expect(approved).toEqual([senderPhoneProposal.id]);
    expect(shipxRead).toBe(false);
  });

  it('shows one sender review inside a mixed group and confirms it once with the group', async () => {
    usePending(senderGroupProposals, senderChangeProposalGroup);
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...senderChangeProposalGroup, status: 'applied', items: senderChangeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${SENDER_GROUP_ID}`);
    const step = await within(group).findByTestId('proposal-group-item-proposal-shipping-sender');
    expect(step).toHaveTextContent(t.groupStep({ position: 2, operation: t.operation['shipx.set-sender'] }));
    expect(within(step).queryByTestId('proposal-target')).toBeNull();
    expect(within(group).getAllByTestId('proposal-sender-review')).toHaveLength(1);

    await userEvent.click(within(group).getByRole('button', { name: t.approveGroup({ count: 3 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getAllByTestId(/^proposal-approve-sender-proposal/u)).toHaveLength(1);
    expect(normalized(within(dialog).getByTestId('proposal-approve-sender-proposal-shipping-sender').textContent ?? ''))
      .toBe(t.approveSenderChange({ fields: t.senderField.phone }));
    expect(within(dialog).getByTestId('proposal-approve-sender-note')).toHaveTextContent(t.approveSenderCutover);
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: senderChangeProposalGroup.items.map((item) => item.id) }));
  });

  it('shows both lists of a decided access proposal in history without the notes of a pending one', async () => {
    const decided = settledView(accessGoneProposal, { status: 'failed', failureCode: 'validation', failureMessage: 'Product access items may only reference existing, active courses' });
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [decided] : [], nextCursor: null, hasMore: false },
      })),
      http.get('/api/change-proposals/:id', () => HttpResponse.json({
        ok: true,
        data: { proposal: { ...decided, events: [{ sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'key-1', note: null, at: decided.createdAt }] } },
      })),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${decided.id}`);
    await userEvent.click(within(row).getByTestId('proposal-history-toggle'));
    const access = await within(row).findByTestId('proposal-access-changes');
    expect(access).toHaveTextContent('the whole course “Sketching from life”');
    expect(access).toHaveTextContent('the whole course “Life drawing 2025” (archived)');
    expect(within(row).queryByTestId('proposal-access-refused')).toBeNull();
    expect(within(row).queryByTestId('proposal-approve')).toBeNull();
  });

  it('explains a refused access or file proposal in the language of the page, never with the server wording', async () => {
    const accessMessage = 'Product access lessonIds must belong to the item courseId through its modules and chapters';
    const unknownMessage = 'An unforeseen refusal';
    const access = settledView(accessGoneProposal, { status: 'failed', failureCode: 'validation', failureMessage: accessMessage });
    const file = settledView(fileAddProposal, { status: 'failed', failureCode: 'validation', failureMessage: unknownMessage });
    const stock = settledView(stockAdjustmentProposal, { status: 'failed', failureCode: 'validation', failureMessage: 'Stock cannot go below zero' });
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [access, file, stock] : [], nextCursor: null, hasMore: false },
      })),
    );
    languagePreference.save('pl');
    const polish = pl.changeProposals;

    renderPanel('owner', {}, true);

    await userEvent.click(await screen.findByRole('tab', { name: polish.tabHistory }));
    const accessRow = await screen.findByTestId(`proposal-history-${access.id}`);
    expect(accessRow).toHaveTextContent(polish.outcomeFailed({ reason: polish.refusal.accessLessonOutsideCourse }));
    expect(accessRow).not.toHaveTextContent(accessMessage);
    const fileRow = screen.getByTestId(`proposal-history-${file.id}`);
    expect(fileRow).toHaveTextContent(polish.outcomeFailedUnknown);
    expect(fileRow).not.toHaveTextContent(unknownMessage);
    expect(screen.getByTestId(`proposal-history-${stock.id}`)).toHaveTextContent(polish.outcomeFailed({ reason: 'Stock cannot go below zero' }));
  });

  it('shows a reordered gallery with translated entry labels, same-origin images as pictures and a foreign address as text', () => {
    const front = { url: '/api/public/assets/product-image/front.webp', alt: 'Front' };
    const back = { url: 'https://images.example.org/back.jpg', alt: 'Back' };
    const galleryProposal: ChangeProposalOwnerView = {
      ...settingsProposal,
      id: 'proposal-gallery-order',
      operation: 'product.update',
      target: { kind: 'product', id: 'product-mug' },
      targetLabel: 'Mug',
      input: { id: 'product-mug', images: [back, front] },
      effect: { images: { before: [front, back], after: [back, front] } },
    };
    languagePreference.save('pl');
    const { container } = renderWithProviders(
      <LanguageProvider><ProposalFieldRows proposal={galleryProposal} targetKind="product" pendingProposalId={galleryProposal.id} /></LanguageProvider>,
    );

    const polish = pl.changeProposals.fields;
    const row = screen.getByTestId('proposal-field-images');
    expect(row).toHaveTextContent(polish.images);
    expect(within(row).getAllByText(`${polish.galleryImage}:`, { exact: false })).toHaveLength(4);
    expect(within(row).getAllByText(`${polish.galleryImageAlt}:`, { exact: false })).toHaveLength(4);
    expect(row).not.toHaveTextContent(/\b(url|alt):/u);
    expect(within(row).getAllByText(back.url)).toHaveLength(2);
    expect([...container.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual([front.url, front.url]);
  });

  it('words an emptied list in Polish in the row', () => {
    languagePreference.save('pl');
    renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={accessClearProposal} pendingProposalId={accessClearProposal.id} /></LanguageProvider>);

    const polish = pl.changeProposals;
    const row = screen.getByTestId('proposal-access-changes');
    expect(row).toHaveTextContent(polish.accessWholeCourse({ course: polish.accessName({ name: 'Sketching from life' }) }));
    expect(row).toHaveTextContent(polish.accessNothing);
    expect(row).not.toHaveTextContent(t.accessNothing);
  });

  it('shows the file row in its group step and approves a group with a file item like any other group', async () => {
    usePending(pendingFileChangeProposals.filter((proposal) => proposal.groupId !== null), fileChangeProposalGroup);
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...fileChangeProposalGroup, status: 'applied', items: fileChangeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${FILE_GROUP_ID}`);
    const step = await within(group).findByTestId('proposal-group-item-proposal-field-guide-digital-file');
    expect(within(step).getByText(t.groupStep({ position: 2, operation: t.operation['download.add'] }))).toBeInTheDocument();
    expect(step).toHaveTextContent('the product from step 1 (“Field Guide (digital)”)');
    expect(within(step).getByTestId('proposed-file')).toHaveTextContent('Added: field-guide.pdf');
    expect(within(group).queryByTestId('proposal-unknown-operation')).toBeNull();

    await userEvent.click(within(group).getByRole('button', { name: t.approveGroup({ count: 4 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByTestId('proposal-approve-file-proposal-field-guide-digital-file'))
      .toHaveTextContent('will be added to “Field Guide (digital)”. Everyone who later gets access to this product can download the file.');
    expect(within(dialog).getByTestId('proposal-approve-files')).toHaveTextContent(t.approveGroupFilesMissing({ count: 1 }));
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: fileChangeProposalGroup.items.map((item) => item.id) }));
  });

  it('says the proposed file is gone, not that the shop changed, when an approval ends stale for a missing file', async () => {
    const decided = settledView(fileAddProposal, { status: 'stale' });
    usePending([fileAddProposal]);
    server.use(
      http.post('/api/change-proposals/:id/approve', () => HttpResponse.json({ ok: true, data: { proposal: decided } })),
      http.get('/api/change-proposals/:id', () => HttpResponse.json({
        ok: true,
        data: {
          proposal: {
            ...decided,
            events: [
              { sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'key-1', note: null, at: '2026-11-21T09:00:00.000Z' },
              { sequence: 2, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: changeProposalFileMissingNote('staged-file-bonus-chapter'), at: '2026-11-21T12:00:00.000Z' },
            ],
          },
        },
      })),
    );

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));
    const outcome = await screen.findByTestId(`proposal-outcome-${fileAddProposal.id}`);
    expect(outcome).toHaveTextContent(t.outcomeFileUnavailable);
    expect(outcome).not.toHaveTextContent(t.outcomeStale);
    expect(t.outcomeFileUnavailable).toContain('staged and proposed again');
  });

  it('explains a stale group approval from the events in its response, even when no proposal can be read afterwards', async () => {
    usePending(pendingFileChangeProposals.filter((proposal) => proposal.groupId !== null), fileChangeProposalGroup);
    let detailReads = 0;
    server.use(
      http.post('/api/change-proposals/groups/:id/approve', () => HttpResponse.json({
        ok: true,
        data: {
          group: {
            ...fileChangeProposalGroup,
            status: 'stale',
            items: fileChangeProposalGroup.items.map((item) => ({
              ...item,
              status: 'stale',
              events: item.id === 'proposal-field-guide-digital-file'
                ? [...item.events, { sequence: 2, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: changeProposalFileMissingNote('staged-file-field-guide'), at: '2026-11-21T12:00:00.000Z' }]
                : [...item.events, { sequence: 2, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: 'Not applied because item 2 of the group did not apply', at: '2026-11-21T12:00:00.000Z' }],
            })),
          },
        },
      })),
      http.get('/api/change-proposals/:id', () => {
        detailReads += 1;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });
      }),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: t.approveGroup({ count: 4 }) }));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));

    const outcome = await screen.findByTestId(`proposal-outcome-${FILE_GROUP_ID}`);
    expect(outcome).toHaveTextContent(t.outcomeFileUnavailable);
    expect(outcome).not.toHaveTextContent(t.outcomeStale);
    expect(detailReads).toBe(0);
  });

  it('gives a neutral explanation of a stale single approval whose proposal cannot be read afterwards', async () => {
    usePending([fileAddProposal]);
    server.use(
      http.post('/api/change-proposals/:id/approve', () => HttpResponse.json({ ok: true, data: { proposal: settledView(fileAddProposal, { status: 'stale' }) } })),
      http.get('/api/change-proposals/:id', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })),
    );

    renderPanel();

    await userEvent.click(await screen.findByTestId('proposal-approve'));
    await userEvent.click(await screen.findByTestId('proposal-approve-confirm'));

    const outcome = await screen.findByTestId(`proposal-outcome-${fileAddProposal.id}`);
    expect(outcome).toHaveTextContent(t.outcomeStaleUnconfirmed);
    expect(outcome).not.toHaveTextContent(t.outcomeStale);
  });

  it('labels a stale proposal of a missing file in history and its timeline, and keeps the generic label on a group sibling', async () => {
    expect(fileHistoryDetail(fileUnavailableHistoryProposal).events.map((event) => event.note))
      .toContain(changeProposalFileMissingNote('staged-file-bonus-chapter'));
    const sibling = settledView({ ...fileAddProposal, id: 'proposal-file-sibling', groupId: 'group-files', groupPosition: 2 }, { status: 'stale' });
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [fileUnavailableHistoryProposal, sibling] : [], nextCursor: null, hasMore: false },
      })),
      http.get('/api/change-proposals/:id', ({ params }) => HttpResponse.json({
        ok: true,
        data: {
          proposal: params['id'] === sibling.id
            ? { ...sibling, events: [{ sequence: 1, kind: 'stale', actorUserId: 'owner', apiKeyId: null, note: 'Not applied because item 1 of the group did not apply', at: '2026-11-21T12:00:00.000Z' }] }
            : fileHistoryDetail(fileUnavailableHistoryProposal),
        },
      })),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${fileUnavailableHistoryProposal.id}`);
    expect(await within(row).findByText(t.outcomeFileUnavailable)).toBeInTheDocument();
    expect(within(row).getByTestId('proposal-history-status')).toHaveTextContent(t.statusStaleFileUnavailable);
    expect(row).not.toHaveTextContent(t.outcomeStale);
    const siblingRow = screen.getByTestId(`proposal-history-${sibling.id}`);
    await waitFor(() => expect(siblingRow).toHaveTextContent(t.outcomeStale));
    expect(within(siblingRow).getByTestId('proposal-history-status')).toHaveTextContent(t.status.stale);

    await userEvent.click(within(row).getByTestId('proposal-history-toggle'));
    const timeline = await within(row).findByTestId('proposal-timeline');
    expect(timeline).toHaveTextContent(t.eventStaleFileUnavailable);
    expect(timeline).not.toHaveTextContent(t.event.stale);
    expect(row).not.toHaveTextContent('file_unavailable');
    expect(within(row).getByTestId('proposed-file')).toHaveTextContent('Added: bonus-chapter.epub');
    expect(within(row).queryByTestId('proposed-file-download')).toBeNull();
    expect(within(row).queryByTestId('proposed-file-unavailable')).toBeNull();
  });

  it('gives a history row of a stale file proposal the neutral explanation when its history cannot be read', async () => {
    usePending([]);
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [fileUnavailableHistoryProposal] : [], nextCursor: null, hasMore: false },
      })),
      http.get('/api/change-proposals/:id', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })),
    );

    renderPanel();

    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${fileUnavailableHistoryProposal.id}`);
    expect(await within(row).findByText(t.outcomeStaleUnconfirmed)).toBeInTheDocument();
    expect(row).not.toHaveTextContent(t.outcomeStale);
    expect(within(row).getByTestId('proposal-history-status')).toHaveTextContent(t.status.stale);
  });
});

describe('ProposalsPanel course proposals', () => {
  it('shows a new course as one framed record with its name, says it is private and empty, and confirms exactly that', async () => {
    usePending([courseCreateProposal]);
    const approved: string[] = [];
    server.use(http.post('/api/change-proposals/:id/approve', ({ params }) => {
      approved.push(String(params['id']));
      return HttpResponse.json({ ok: true, data: { proposal: settledView(courseCreateProposal, { status: 'applied', appliedResourceId: 'course-new' }) } });
    }));

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${courseCreateProposal.id}`);
    expect(within(card).getByText(t.operation['course.create'])).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-target')).toHaveTextContent(`${t.targetKind.course}: Watercolour basics`);
    const record = within(card).getByTestId('proposal-new-record');
    expect(within(record).getByTestId('proposal-field-name')).toHaveTextContent(`${t.fields.courseName}Watercolour basics`);
    expect(within(record).getByTestId('proposal-new-record-note')).toHaveTextContent(t.courseCreatePrivate);
    for (const field of ['description', 'publiclyVisible', 'archived', 'moduleOrder']) expect(within(record).queryByTestId(`proposal-field-${field}`)).toBeNull();
    expect(within(card).queryByTestId('proposal-unknown-operation')).toBeNull();

    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? ''))
      .toBe(`${t.approveCourseCreate({ name: 'Watercolour basics' })} ${t.courseCreatePrivate} ${t.approveNothingElse}`);
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    expect(await within(screen.getByTestId('toast-stack')).findByText(t.outcomeApplied)).toBeVisible();
    expect(approved).toEqual([courseCreateProposal.id]);
  });

  it('shows the name now and after a rename, and says only of a public course that its public page shows the new name', async () => {
    usePending([courseRenameProposal, coursePublicRenameProposal]);

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${courseRenameProposal.id}`);
    expect(within(card).getByText(t.operation['course.update'])).toBeInTheDocument();
    expect(within(card).getByTestId('proposal-target')).toHaveTextContent(`${t.targetKind.course}: Ink drafts`);
    const row = within(card).getByTestId('proposal-course-name');
    expect(row).toHaveTextContent(`${t.columnNow}Ink drafts`);
    expect(row).toHaveTextContent(`${t.columnAfter}Ink drawing drafts`);
    expect(within(card).queryByTestId('proposal-field-name')).toBeNull();
    expect(within(card).getByTestId('proposal-course-seen')).toHaveTextContent(t.courseRenameSeen);
    expect(within(card).queryByTestId('proposal-course-public')).toBeNull();

    const publicCard = screen.getByTestId(`proposal-card-${coursePublicRenameProposal.id}`);
    expect(within(publicCard).getByTestId('proposal-course-public')).toHaveTextContent(t.courseRenamePublic);

    await userEvent.click(within(publicCard).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? '')).toBe([
      t.approveCourseRename({ before: 'Sketching from life', after: 'Sketching from life, second edition' }),
      t.courseRenameSeen, t.courseRenamePublic, t.approveNothingElse,
    ].join(' '));
  });

  it('names a course the group creates by its proposed name in the access of the product that grants it, and confirms both steps', async () => {
    usePending(courseGroupProposals, courseChangeProposalGroup);
    let body: unknown;
    server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        ok: true,
        data: { group: { ...courseChangeProposalGroup, status: 'applied', items: courseChangeProposalGroup.items.map((item) => ({ ...item, status: 'applied' })) } },
      });
    }));

    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${COURSE_GROUP_ID}`);
    const course = await within(group).findByTestId('proposal-group-item-proposal-ink-course');
    expect(course).toHaveTextContent(t.groupStep({ position: 1, operation: t.operation['course.create'] }));
    expect(within(course).getByTestId('proposal-new-record-note')).toHaveTextContent(t.courseCreatePrivate);
    const pack = within(group).getByTestId('proposal-group-item-proposal-ink-course-pack');
    const access = within(pack).getByTestId('proposal-field-accessItems');
    const named = t.accessWholeCourse({ course: t.accessCreatedCourse({ name: 'Ink and wash', position: 1 }) });
    expect(normalized(access.textContent ?? '')).toBe(`${t.fields.accessItems}${named}`);
    expect(pack).not.toHaveTextContent('$proposal:');

    await userEvent.click(within(group).getByRole('button', { name: t.approveGroup({ count: 2 }) }));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(normalized(within(dialog).getByTestId('proposal-approve-course-proposal-ink-course').textContent ?? ''))
      .toBe(`${t.approveCourseCreate({ name: 'Ink and wash' })} ${t.courseCreatePrivate}`);
    expect(normalized(within(dialog).getByTestId('proposal-approve-access-proposal-ink-course-pack').textContent ?? ''))
      .toBe(t.approveProductSetAccessNewProduct({ target: 'Ink and wash pack', access: named }));
    await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

    await waitFor(() => expect(body).toEqual({ itemIds: courseChangeProposalGroup.items.map((item) => item.id) }));
  });

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'reviews a group that creates a course, renames it twice and grants it, with the last name and one audience sentence (%s)',
    async (language, words) => {
      usePending(renamedCourseGroupProposals, renamedCourseChangeProposalGroup);
      let body: unknown;
      server.use(http.post('/api/change-proposals/groups/:id/approve', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ok: true, data: { group: { ...renamedCourseChangeProposalGroup, status: 'applied' } } });
      }));
      languagePreference.save(language);

      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${RENAMED_COURSE_GROUP_ID}`);
      const draft = await within(group).findByTestId('proposal-group-item-proposal-renamed-course-draft');
      const final = within(group).getByTestId('proposal-group-item-proposal-renamed-course-final');
      expect(normalized(within(draft).getByTestId('proposal-course-name').textContent ?? '')).toMatch(/Ink and wash.*Ink and wash, draft/u);
      expect(normalized(within(final).getByTestId('proposal-course-name').textContent ?? '')).toMatch(/Ink and wash, draft.*Ink and wash, final/u);
      expect(within(group).queryByTestId('proposal-course-public')).toBeNull();
      const named = words.accessWholeCourse({ course: words.accessCreatedCourse({ name: 'Ink and wash, final', position: 1 }) });
      const pack = within(group).getByTestId('proposal-group-item-proposal-renamed-course-pack');
      expect(normalized(within(pack).getByTestId('proposal-field-accessItems').textContent ?? '')).toBe(`${words.fields.accessItems}${named}`);

      await userEvent.click(within(group).getByRole('button', { name: words.approveGroup({ count: 4 }) }));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const sentence = (id: string) => normalized(within(dialog).getByTestId(id).textContent ?? '');
      expect(sentence('proposal-approve-course-proposal-renamed-course'))
        .toBe(`${words.approveCourseCreate({ name: 'Ink and wash' })} ${words.courseCreatePrivate}`);
      expect(sentence('proposal-approve-course-proposal-renamed-course-draft'))
        .toBe(words.approveCourseRenameRecorded({ before: 'Ink and wash', after: 'Ink and wash, draft' }));
      expect(sentence('proposal-approve-course-proposal-renamed-course-final'))
        .toBe(`${words.approveCourseRenameRecorded({ before: 'Ink and wash, draft', after: 'Ink and wash, final' })} ${words.courseRenameSeen}`);
      expect(normalized(dialog.textContent ?? '').split(words.courseRenameSeen)).toHaveLength(2);
      expect(sentence('proposal-approve-access-proposal-renamed-course-pack')).toBe(words.approveProductSetAccessNewProduct({ target: 'Ink and wash pack', access: named }));
      expect(dialog).not.toHaveTextContent(words.courseRenamePublic);
      await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));

      await waitFor(() => expect(body).toEqual({ itemIds: renamedCourseGroupProposals.map((item) => item.id) }));
    },
  );

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'gives the audience and public page notes of a live course renamed twice in a group only to the last card, and grants it by its final name (%s)',
    async (language, words) => {
      usePending(liveRenameGroupProposals, liveRenameChangeProposalGroup);
      languagePreference.save(language);

      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${LIVE_RENAME_GROUP_ID}`);
      const draft = await within(group).findByTestId('proposal-group-item-proposal-live-sketching-draft');
      const final = within(group).getByTestId('proposal-group-item-proposal-live-sketching-final');
      expect(normalized(within(draft).getByTestId('proposal-course-name').textContent ?? '')).toMatch(/Sketching from life.*Sketching, draft/u);
      expect(normalized(within(final).getByTestId('proposal-course-name').textContent ?? '')).toMatch(/Sketching, draft.*Sketching, final/u);
      expect(within(draft).queryByTestId('proposal-course-seen')).toBeNull();
      expect(within(draft).queryByTestId('proposal-course-public')).toBeNull();
      expect(within(final).getByTestId('proposal-course-seen')).toHaveTextContent(words.courseRenameSeen);
      expect(within(final).getByTestId('proposal-course-public')).toHaveTextContent(words.courseRenamePublic);
      const named = words.accessWholeCourse({ course: words.accessRenamedCourse({ name: 'Sketching, final', position: 2 }) });
      const access = within(group).getByTestId('proposal-group-item-proposal-live-sketching-access');
      expect(normalized(within(access).getByTestId('proposal-access-changes').textContent ?? '')).toContain(named);
      const pack = within(group).getByTestId('proposal-group-item-proposal-live-sketching-pack');
      expect(normalized(within(pack).getByTestId('proposal-field-accessItems').textContent ?? '')).toBe(`${words.fields.accessItems}${named}`);

      await userEvent.click(within(group).getByRole('button', { name: words.approveGroup({ count: 4 }) }));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const sentence = (id: string) => normalized(within(dialog).getByTestId(id).textContent ?? '');
      expect(sentence('proposal-approve-access-proposal-live-sketching-access')).toBe(words.approveProductSetAccess({ target: 'Sketchbook', access: named }));
      expect(sentence('proposal-approve-access-proposal-live-sketching-pack')).toBe(words.approveProductSetAccessNewProduct({ target: 'Sketching pack', access: named }));
    },
  );

  const unreadableRenameGroup: ChangeProposalOwnerView[] = renameGroupProposals
    .filter((item) => item.operation !== 'course.update')
    .map((item) => (item.operation === 'lesson.update' ? { ...item, effect: {} } : item));

  it.each([
    ['en', 1, en.changeProposals], ['en', 2, en.changeProposals], ['pl', 1, pl.changeProposals], ['pl', 2, pl.changeProposals],
  ] as const)('leads the confirmation of a group holding an unreadable rename with a lead that applies none of its changes (%s, %i items)', async (language, count, words) => {
    const items = unreadableRenameGroup.slice(0, count);
    const groupId = items[0]?.groupId ?? '';
    usePending(items, { ...structureChangeProposalGroup, id: groupId, items: items.map((item) => ({ ...item, events: [] })) });
    languagePreference.save(language);

    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${groupId}`);
    await within(group).findByTestId(`proposal-group-item-${items[0]?.id ?? ''}`);
    await userEvent.click(within(group).getByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByText(words.approveGroupCourseRenameUnreadable({ count }))).toBeInTheDocument();
    expect(within(dialog).queryByText(words.approveGroupBody({ count }))).toBeNull();
    languagePreference.save('en');
  });

  const contentItem = lessonContentGroupProposals.filter((item) => item.operation === 'lesson.update-content');

  it.each([
    ['en', 'a target id other than its input id', en.changeProposals, { target: { kind: 'lesson' as const, id: 'lesson-studio-other' } }],
    ['pl', 'a target id other than its input id', pl.changeProposals, { target: { kind: 'lesson' as const, id: 'lesson-studio-other' } }],
    ['en', 'an effect of another shape', en.changeProposals, { effect: { name: { before: 'Clay', after: 'Glaze' } } }],
    ['pl', 'an effect of another shape', pl.changeProposals, { effect: { name: { before: 'Clay', after: 'Glaze' } } }],
  ] as const)('leads the confirmation of a one-item group whose content change has %2$s with the neutral lead (%1$s)', async (language, _label, words, change) => {
    const items = contentItem.map((item) => ({ ...item, ...change }));
    const groupId = items[0]?.groupId ?? '';
    usePending(items, { ...structureChangeProposalGroup, id: groupId, items: items.map((item) => ({ ...item, events: [] })) });
    languagePreference.save(language);

    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${groupId}`);
    await within(group).findByTestId(`proposal-group-item-${items[0]?.id ?? ''}`);
    await userEvent.click(within(group).getByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByText(words.approveGroupUnreadable({ count: 1 }))).toBeInTheDocument();
    expect(within(dialog).queryByText(words.approveGroupBody({ count: 1 }))).toBeNull();
    expect(within(dialog).queryByText(words.approveGroupCourseRenameUnreadable({ count: 1 }))).toBeNull();
    languagePreference.save('en');
  });

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'leads the confirmation of a one-item group with a readable content change with the usual lead (%s)',
    async (language, words) => {
      const groupId = contentItem[0]?.groupId ?? '';
      usePending(contentItem, { ...structureChangeProposalGroup, id: groupId, items: contentItem.map((item) => ({ ...item, events: [] })) });
      languagePreference.save(language);

      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${groupId}`);
      await within(group).findByTestId(`proposal-group-item-${contentItem[0]?.id ?? ''}`);
      await userEvent.click(within(group).getByTestId('proposal-group-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      expect(within(dialog).getByText(words.approveGroupBody({ count: 1 }))).toBeInTheDocument();
      expect(within(dialog).queryByText(words.approveGroupUnreadable({ count: 1 }))).toBeNull();
      languagePreference.save('en');
    },
  );

  const otherLessonTarget = { target: { kind: 'lesson' as const, id: 'lesson-studio-other' } };
  const twoContentItems = (first: Partial<ChangeProposalOwnerView>, second: Partial<ChangeProposalOwnerView>): ChangeProposalOwnerView[] =>
    contentItem.flatMap((item) => [
      { ...item, ...first },
      { ...item, ...second, id: 'proposal-clay-content-second', groupPosition: 3, createdAt: '2026-11-30T15:00:03.000Z' },
    ]);

  it.each([
    ['en', 'one readable and one unreadable content change', en.changeProposals, twoContentItems({}, otherLessonTarget)],
    ['pl', 'one readable and one unreadable content change', pl.changeProposals, twoContentItems({}, otherLessonTarget)],
    ['en', 'only unreadable content changes', en.changeProposals, twoContentItems(otherLessonTarget, { effect: { name: { before: 'Clay', after: 'Glaze' } } })],
    ['pl', 'only unreadable content changes', pl.changeProposals, twoContentItems(otherLessonTarget, { effect: { name: { before: 'Clay', after: 'Glaze' } } })],
  ] as const)('offers to approve a group holding %2$s as a whole, led by the sentence that its effect is not shown (%1$s)', async (language, _label, words, items) => {
    const groupId = items[0]?.groupId ?? '';
    usePending(items, { ...structureChangeProposalGroup, id: groupId, items: items.map((item) => ({ ...item, events: [] })) });
    languagePreference.save(language);

    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${groupId}`);
    await within(group).findByTestId('proposal-group-item-proposal-clay-content-second');
    const approve = within(group).getByTestId('proposal-group-approve');
    expect(approve).toBeEnabled();
    expect(approve).toHaveAccessibleName(words.approveGroup({ count: 2 }));
    await userEvent.click(approve);
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByText(words.approveGroupUnreadable({ count: 2 }))).toBeInTheDocument();
    expect(within(dialog).queryByText(words.approveGroupBody({ count: 2 }))).toBeNull();
    expect(within(dialog).queryByText(words.approveGroupCourseRenameUnreadable({ count: 2 }))).toBeNull();
    expect(within(dialog).getByTestId('proposal-approve-confirm')).toBeEnabled();
    expect(within(dialog).getByTestId('proposal-approve-confirm')).toHaveAccessibleName(words.approveConfirm);
    languagePreference.save('en');
  });

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'claims no public page for a rename recorded on a public course that is archived now, and says approving changes nothing (%s)',
    async (language, words) => {
      usePending([courseRenameMovedProposal]);
      languagePreference.save(language);

      renderPanel('owner', {}, true);

      const card = await screen.findByTestId(`proposal-card-${courseRenameMovedProposal.id}`);
      expect(within(card).getByTestId('proposal-course-changed')).toHaveTextContent(words.courseRenameReachChanged);
      expect(within(card).queryByTestId('proposal-course-public')).toBeNull();
      expect(within(card).queryByTestId('proposal-course-seen')).toBeNull();

      await userEvent.click(within(card).getByTestId('proposal-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const summary = normalized(within(dialog).getByTestId('proposal-approve-summary').textContent ?? '');
      expect(summary).toBe([
        words.approveCourseRenameRecorded({ before: 'Sketching from life', after: 'Sketching from life, archived' }), words.courseRenameReachChanged, words.approveNothingElse,
      ].join(' '));
      expect(summary).not.toContain(words.courseRenamePublic);
    },
  );

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'shows the recorded and proposed names rather than promising a public rename when the live name has changed (%s)',
    async (language, words) => {
      const proposal = { ...coursePublicRenameProposal, targetLabel: 'Live name C' };
      usePending([proposal]);
      languagePreference.save(language);
      renderPanel('owner', {}, true);

      const card = await screen.findByTestId(`proposal-card-${proposal.id}`);
      const row = within(card).getByTestId('proposal-course-name');
      expect(row).toHaveTextContent(words.courseRenameRecordedBefore);
      expect(row).toHaveTextContent(words.courseRenameProposed);
      expect(row).not.toHaveTextContent(words.columnAfter);
      expect([...row.querySelectorAll('bdi')].map((element) => element.textContent))
        .toEqual(['Sketching from life', 'Sketching from life, second edition']);
      const warning = words.courseRenameNameChanged({ name: 'Live name C' });
      expect(within(card).getByTestId('proposal-course-changed')).toHaveTextContent(warning);
      expect(within(card).queryByTestId('proposal-course-public')).toBeNull();
      expect(within(card).queryByTestId('proposal-course-seen')).toBeNull();

      await userEvent.click(within(card).getByTestId('proposal-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      expect(dialog).toHaveTextContent(words.approveCourseRenameRecorded({ before: 'Sketching from life', after: 'Sketching from life, second edition' }));
      expect(dialog).toHaveTextContent(warning);
      expect(dialog).not.toHaveTextContent(words.courseRenamePublic);
      expect(dialog).not.toHaveTextContent(words.courseRenameSeen);
    },
  );

  it('does not promise a final public name or use it to identify grants when the first rename of a live course in a group has drifted', async () => {
    const words = en.changeProposals;
    const items = liveRenameChangeProposalGroup.items.map((item) => item.operation === 'course.update' ? { ...item, targetLabel: 'Other live name' }
      : { ...item, accessLabels: { courses: [{ id: 'course-studio-sketching', title: 'Other live name' }], modules: [], lessons: [] } });
    usePending(liveRenameGroupProposals.filter((item) => items.some((candidate) => candidate.id === item.id)), { ...liveRenameChangeProposalGroup, items });
    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${LIVE_RENAME_GROUP_ID}`);
    const warning = words.courseRenameNameChanged({ name: 'Other live name' });
    expect(await within(group).findAllByTestId('proposal-course-changed')).toHaveLength(2);
    expect(within(group).queryByTestId('proposal-course-public')).toBeNull();
    expect(within(group).queryByTestId('access-renamed-course')).toBeNull();
    await userEvent.click(within(group).getByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    const final = within(dialog).getByTestId('proposal-approve-course-proposal-live-sketching-final');
    expect(final).toHaveTextContent(words.approveCourseRenameRecorded({ before: 'Sketching, draft', after: 'Sketching, final' }));
    expect(final).toHaveTextContent(warning);
    expect(dialog).toHaveTextContent(words.approveGroupCourseChanged);
    expect(dialog).not.toHaveTextContent(words.approveGroupBody({ count: items.length }));
    expect(within(dialog).getByTestId('proposal-approve-access-proposal-live-sketching-pack'))
      .toHaveTextContent(words.approveProposedAccess({ target: 'Sketching pack', access: 'the whole course “Other live name”' }));
    expect(dialog).not.toHaveTextContent(words.courseRenamePublic);
    expect(dialog).not.toHaveTextContent(words.courseRenameSeen);
  });


  it('keeps a refused initial creation grant in the group dialog and names a different later grant only as proposed', async () => {
    const words = en.changeProposals;
    const source = liveRenameChangeProposalGroup.items;
    const newProduct = source.find((item) => item.operation === 'product.create');
    const laterAccess = source.find((item) => item.operation === 'product.set-access');
    if (newProduct === undefined || laterAccess === undefined) throw new Error('Missing product steps');
    const original = 'course-studio-sketching';
    const ref = changeProposalReference(newProduct.id);
    const grants = [{ level: 'course', courseId: 'course-botanical' }];
    const items = [
      { ...newProduct, groupPosition: 1, accessLabels: { courses: [{ id: original, title: null }], modules: [], lessons: [] } },
      {
        ...laterAccess, groupPosition: 2, target: { kind: 'product' as const, id: ref }, targetLabel: null, input: { id: ref, accessItems: grants },
        effect: { accessItems: { before: [{ level: 'course', courseId: original }], after: grants } },
        accessLabels: { courses: [{ id: original, title: null }, { id: 'course-botanical', title: 'Botanical drawing' }], modules: [], lessons: [] },
      },
    ];
    usePending(liveRenameGroupProposals.filter((item) => items.some((candidate) => candidate.id === item.id)), { ...liveRenameChangeProposalGroup, items });
    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${LIVE_RENAME_GROUP_ID}`);
    expect(await within(group).findByTestId('proposal-access-refused')).toHaveTextContent(words.accessListRefused);
    await userEvent.click(within(group).getByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    const initial = within(dialog).getByTestId(`proposal-approve-access-${newProduct.id}`);
    expect(initial).toHaveTextContent(words.approveGroupProductCreateAccessRefused({ target: 'Sketching pack' }));
    expect(initial).toHaveTextContent(words.accessGone({ id: original }));
    const later = within(dialog).getByTestId(`proposal-approve-access-${laterAccess.id}`);
    expect(later).toHaveTextContent(words.approveProposedAccess({ target: 'Sketching pack', access: 'the whole course “Botanical drawing”' }));
    expect(dialog).not.toHaveTextContent('will get access');
    expect(dialog).not.toHaveTextContent(words.approveGroupBody({ count: 2 }));
  });

  it.each((['live name', 'live reach', 'initial grant'] as const).flatMap((cause) => ([
    [cause, 'en', en.changeProposals],
    [cause, 'pl', pl.changeProposals],
  ] as const)))(
    'keeps each consequence conditional when the group would not apply due to its %s (%s)',
    async (cause, language, words) => {
      const pack = liveRenameGroupProposals.find((item) => item.operation === 'product.create');
      if (pack === undefined) throw new Error('Missing product step');
      const caution = cause === 'initial grant'
        ? { ...pack, accessLabels: { courses: [{ id: 'course-studio-sketching', title: null }], modules: [], lessons: [] } }
        : { ...coursePublicRenameProposal, ...(cause === 'live name'
          ? { targetLabel: 'Different live name' }
          : { targetCourse: { publiclyVisible: false, archived: false } }) };
      const coverUrl = `/api/public/assets/product-cover/${'b'.repeat(64)}.png`;
      const coverItem: ChangeProposalOwnerView = {
        ...fileAddProposal,
        id: 'proposal-digital-guide-cover',
        operation: 'product.update',
        input: { id: fileAddProposal.target.id, coverUrl },
        effect: { coverUrl: { before: null, after: coverUrl } },
      };
      const base = liveRenameChangeProposalGroup;
      const items = groupDetails(base, [caution, courseCreateProposal, senderPhoneProposal, fileAddProposal, fileLastRemoveProposal, coverItem]);
      usePending(items.map(proposalListItem), { ...base, items });
      let body: unknown;
      server.use(http.post(`/api/change-proposals/groups/${base.id}/approve`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ok: true, data: { group: { ...base, status: 'stale', items: items.map((item) => ({ ...item, status: 'stale' })) } } });
      }));
      languagePreference.save(language);
      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${base.id}`);
      await userEvent.click(await within(group).findByTestId('proposal-group-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const conditional = within(within(dialog).getByRole('group', { name: words.approveGroupConditional }));
      const course = conditional.getByTestId(`proposal-approve-course-${courseCreateProposal.id}`);
      const courseName = { name: 'Watercolour basics' };
      expect(course).toHaveTextContent(words.approveCourseCreate({ ...courseName, conditional: true }));
      expect(course).not.toHaveTextContent(words.approveCourseCreate(courseName));
      expect(course).toHaveTextContent(words.courseCreateGroupPrivate);
      expect(course).not.toHaveTextContent(words.courseCreatePrivate);
      expect(course.querySelector('bdi')).toHaveTextContent(courseName.name);
      const sender = conditional.getByTestId(`proposal-approve-sender-${senderPhoneProposal.id}`);
      const fields = { fields: words.senderField.phone };
      expect(sender).toHaveTextContent(words.approveSenderChange({ ...fields, conditional: true }));
      expect(sender).not.toHaveTextContent(words.approveSenderChange(fields));
      const cutover = conditional.getByTestId('proposal-approve-sender-note');
      expect(cutover).toHaveTextContent(words.approveGroupSenderCutover({ removal: false }));
      expect(cutover).not.toHaveTextContent(words.approveSenderCutover);
      const addition = conditional.getByTestId(`proposal-approve-file-${fileAddProposal.id}`);
      const file = 'bonus-chapter.epub';
      const target = 'Field Guide (digital)';
      const digest = '3f6c9a0e12bd7a41c0e95b2d8f6a13c4e7b09d25f8a61c3e4b7d0f92a5c8e1b6';
      expect(within(addition).getByTestId('file-fingerprint')).toHaveAttribute('title', digest);
      const facts = words.fileFactsWithFingerprint({ type: 'EPUB', size: formatFileSize(2_431_119, language), fingerprint: `3f6c9a0e12bd${digest}` });
      expect(addition).toHaveTextContent(words.approveFileAdd({ file, facts, target, conditional: true }));
      expect(addition).not.toHaveTextContent(words.approveFileAdd({ file, facts, target }));
      expect([...addition.querySelectorAll('bdi')].map((node) => node.textContent)).toEqual([target, file]);
      const removal = conditional.getByTestId(`proposal-approve-file-${fileLastRemoveProposal.id}`);
      const removedFile = { file: 'sketch-pack.zip', version: 1, target: 'Sketch Pack (digital)' };
      expect(removal).toHaveTextContent(words.approveFileRemove({ ...removedFile, conditional: true }));
      expect(removal).not.toHaveTextContent(words.approveFileRemove(removedFile));
      expect(removal).toHaveTextContent(words.groupFileNoVersionLeft);
      expect(removal).not.toHaveTextContent(words.fileNoVersionLeft);
      const files = conditional.getByTestId('proposal-approve-files');
      expect(files).toHaveTextContent(words.groupFileRemoveOnlyFile);
      expect(files).not.toHaveTextContent(words.fileRemoveOnlyFile);
      expect(files).toHaveTextContent(words.approveGroupFilesMissing({ count: 1 }));
      const image = conditional.getByTestId('proposal-approve-images');
      expect(image).toHaveTextContent(words.approveGroupImagesPublic({ count: 1, conditional: true }));
      expect(image).not.toHaveTextContent(words.approveGroupImagesPublic({ count: 1 }));
      expect(dialog).not.toHaveTextContent(words.approveGroupBody({ count: items.length }));
      if (cause === 'initial grant') {
        const access = conditional.getByTestId(`proposal-approve-access-${caution.id}`);
        expect(access).toHaveTextContent(words.approveGroupProductCreateAccessRefused({ target: 'Sketching pack' }));
        expect(access).not.toHaveTextContent(words.approveGroupAccessReplacement);
      } else {
        const reason = cause === 'live name' ? words.courseRenameNameChanged({ name: 'Different live name' }) : words.courseRenameReachChanged;
        expect(conditional.getByTestId(`proposal-approve-course-${caution.id}`)).toHaveTextContent(reason);
        expect(dialog).toHaveTextContent(words.approveGroupCourseChanged);
        expect(dialog).not.toHaveTextContent(words.courseRenamePublic);
      }
      await userEvent.click(within(dialog).getByTestId('proposal-approve-confirm'));
      await waitFor(() => expect(body).toEqual({ itemIds: items.map((item) => item.id) }));
    },
  );

  it.each([
    ['removal', accessClearProposal],
    ['replacement', accessChangeProposal],
  ] as const)('explains live product grant %s when only course reach has drifted', async (kind, access) => {
    const base = liveRenameChangeProposalGroup;
    const reachDrift = { ...coursePublicRenameProposal, targetCourse: { publiclyVisible: false, archived: false } };
    const items = groupDetails(base, [reachDrift, access]);
    usePending(items.map(proposalListItem), { ...base, items });
    renderPanel();

    const group = await screen.findByTestId(`proposal-group-card-${base.id}`);
    await userEvent.click(await within(group).findByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(dialog).toHaveTextContent(t.courseRenameReachChanged);
    const conditional = within(within(dialog).getByRole('group', { name: t.approveGroupConditional }));
    const review = conditional.getByTestId(`proposal-approve-access-${access.id}`);
    const target = 'Field Guide (digital)';
    if (kind === 'removal') {
      expect(review).toHaveTextContent(t.approveProposedAccessNothing({ target }));
      expect(review).not.toHaveTextContent(t.approveProductSetAccessNothing({ target }));
      expect(review).toHaveTextContent('immediately lose the access granted by this product');
    } else {
      expect(review).toHaveTextContent(`Proposed access for “${target}”:`);
      expect(review).toHaveTextContent('Mixing colours');
      expect(review).not.toHaveTextContent('will get access');
      expect(review).toHaveTextContent('immediately get access through this product to what the list names and lose access through it to what was removed');
    }
    expect(review).toHaveTextContent('If the whole group is applied successfully, current buyers and everyone else with access to this product');
    expect(review).toHaveTextContent('Access from other sources, such as another product, a free preview lesson or a staff role, stays unchanged.');
  });

  it.each(['applied', 'rejected', 'unavailable'] as const)(
    'reads the complete decided group only on expansion, independently of history page order (%s)',
    async (outcome) => {
      const base = renamedCourseChangeProposalGroup;
      const status = outcome === 'applied' ? 'applied' : 'rejected';
      const items = base.items.map<ChangeProposalOwnerDetail>((item) => ({
        ...item,
        ...settledView(item, {
          status,
          decidedAt: '2026-11-28T11:00:00.000Z',
          appliedResourceId: status === 'applied' ? item.operation === 'product.create' ? 'product-ink-pack' : 'course-ink-wash' : null,
          targetLabel: status === 'applied' && item.operation.startsWith('course.') ? 'Ink and wash, final' : null,
          ...(item.operation === 'product.create' ? { accessLabels: { courses: [{ id: changeProposalReference('proposal-renamed-course'), title: null }], modules: [], lessons: [] } } : {}),
        }),
        events: [...item.events, { sequence: 2, kind: status, actorUserId: 'owner', apiKeyId: null, note: null, at: '2026-11-28T11:00:00.000Z' }],
      }));
      const [created, firstRename, finalRename, pack] = items;
      if (created === undefined || firstRename === undefined || finalRename === undefined || pack === undefined) throw new Error('Missing history fixtures');
      const groupIds: string[] = [];
      let finishRead: () => void = () => undefined;
      const loading = new Promise<void>((resolve) => { finishRead = resolve; });
      usePending([]);
      server.use(
        http.get('/api/change-proposals', ({ request }) => {
          const { searchParams } = new URL(request.url);
          const decided = searchParams.get('status') === 'decided';
          const firstPage = searchParams.get('cursor') === null;
          const page = !decided ? [] : firstPage ? [pack, finalRename, firstRename] : [created];
          const hasMore = decided && firstPage;
          return HttpResponse.json({ ok: true, data: { proposals: page.map(proposalListItem), nextCursor: hasMore ? 'previous-step' : null, hasMore } });
        }),
        http.get('/api/change-proposals/:id', ({ params }) => {
          const proposal = items.find((item) => item.id === params['id']);
          return HttpResponse.json({ ok: true, data: { proposal } });
        }),
        http.get('/api/change-proposals/groups/:id', async ({ params }) => {
          groupIds.push(String(params['id']));
          await loading;
          return outcome === 'unavailable'
            ? HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Unavailable' } }, { status: 404 })
            : HttpResponse.json({ ok: true, data: { group: { ...base, status, items } } });
        }),
      );
      const { queryClient } = renderPanel();
      await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
      const packRow = await screen.findByTestId(`proposal-history-${pack.id}`);
      expect(screen.queryByTestId(`proposal-history-${created.id}`)).not.toBeInTheDocument();
      expect(groupIds).toEqual([]);
      await userEvent.click(within(packRow).getByTestId('proposal-history-toggle'));
      const access = await within(packRow).findByTestId('proposal-field-accessItems');
      expect(access).toHaveTextContent(t.unresolvedGroupReference);
      expect(access).not.toHaveTextContent('no longer exists');
      expect(groupIds).toEqual([base.id]);
      finishRead();
      if (outcome === 'unavailable') {
        await waitFor(() => expect(queryClient.getQueryState(actions.changeProposalGroup(base.id).queryKey)?.status).toBe('error'));
        expect(access).toHaveTextContent(t.unresolvedGroupReference);
      } else {
        await waitFor(() => expect(access).toHaveTextContent(t.accessCreatedCourse({ name: 'Ink and wash, final', position: 1, applied: status === 'applied' })));
        if (status === 'rejected') expect(access).not.toHaveTextContent('created at step');
      }
      for (const [step, before, after] of [
        [firstRename, 'Ink and wash', 'Ink and wash, draft'],
        [finalRename, 'Ink and wash, draft', 'Ink and wash, final'],
      ] as const) {
        const row = screen.getByTestId(`proposal-history-${step.id}`);
        await userEvent.click(within(row).getByTestId('proposal-history-toggle'));
        const name = await within(row).findByTestId('proposal-course-name');
        expect([...name.querySelectorAll('bdi')].map((node) => node.textContent)).toEqual([before, after]);
        expect(name).toHaveTextContent(t.courseRenameRecordedBefore);
        expect(name).toHaveTextContent(status === 'applied' ? t.courseRenameAfter : t.courseRenameProposed);
        expect(name).not.toHaveTextContent(t.columnAfter);
        expect(within(row).getByTestId('proposal-target')).toHaveTextContent(
          outcome === 'unavailable' ? t.unresolvedGroupReference : t.reference({ thing: t.referenceKind.course, position: 1 }),
        );
      }
      if (outcome === 'unavailable') expect(access).toHaveTextContent(t.unresolvedGroupReference);
      await userEvent.click(screen.getByTestId('proposals-history-next'));
      const createRow = await screen.findByTestId(`proposal-history-${created.id}`);
      await userEvent.click(within(createRow).getByTestId('proposal-history-toggle'));
      expect(await within(createRow).findByTestId('proposal-new-record')).toHaveTextContent(status === 'applied' ? t.createdCourseCaption : t.proposedRecordCaption);
    },
  );

  it.each([
    ['applied', 'open', 'applied', 'matching'],
    ['unavailable', 'open', 'applied', 'unavailable'],
    ['failed', 'open', 'failed', 'matching'],
    ['expired', 'open', 'expired', 'matching'],
    ['failed', 'wrong item status', 'failed', 'matching'],
    ['expired', 'wrong item status', 'expired', 'matching'],
    ['failed with a mismatched item', 'open', 'failed', 'mismatched'],
    ['expired with a mismatched item', 'open', 'expired', 'mismatched'],
  ] as const)('checks a fresh %s history read against the %s group snapshot', async (_outcome, cached, status, response) => {
    const group = renamedCourseChangeProposalGroup;
    const expiresAt = status === 'expired' ? '2026-11-29T10:00:00.000Z' : group.expiresAt;
    const base = { ...group, expiresAt, items: group.items.map((item) => ({ ...item, expiresAt })) };
    const items = base.items.map<ChangeProposalOwnerDetail>((item, index) => {
      if (status === 'expired') return { ...item, status };
      return {
        ...item,
        ...settledView(item, {
          status: status === 'failed' && index !== 0 ? 'stale' : status,
          decidedAt: '2026-11-28T10:01:00.000Z',
          appliedResourceId: status === 'applied' ? item.operation === 'product.create' ? 'product-ink-pack' : 'course-ink-wash' : null,
        }),
      };
    });
    const pack = items.find((item) => item.operation === 'product.create');
    if (pack === undefined) throw new Error('Missing product step');
    const settled: ChangeProposalGroupOwnerView = { ...base, status, items };
    const wrongItemStatus: ChangeProposalGroupOwnerView = {
      ...settled,
      items: items.map((item) => item.id === pack.id ? { ...item, status: 'failed' } : item),
    };
    const snapshot = cached === 'open' ? base : wrongItemStatus;
    const fresh = response === 'mismatched' ? wrongItemStatus : settled;
    let finishRead: (value: undefined) => void = () => undefined;
    const loading = new Promise<undefined>((resolve) => { finishRead = resolve; });
    const groupIds: string[] = [];
    server.use(
      http.get('/api/change-proposals', ({ request }) => HttpResponse.json({
        ok: true,
        data: { proposals: new URL(request.url).searchParams.get('status') === 'decided' ? [proposalListItem(pack)] : [], nextCursor: null, hasMore: false },
      })),
      http.get(`/api/change-proposals/${pack.id}`, () => HttpResponse.json({ ok: true, data: { proposal: pack } })),
      http.get('/api/change-proposals/groups/:id', async ({ params }) => {
        groupIds.push(String(params['id']));
        await loading;
        return response === 'unavailable'
          ? HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Unavailable' } }, { status: 404 })
          : HttpResponse.json({ ok: true, data: { group: fresh } });
      }),
    );
    const { queryClient } = renderPanel();
    const { queryKey } = actions.changeProposalGroup(base.id);
    queryClient.setQueryDefaults(queryKey, { gcTime: Infinity, staleTime: 30_000 });
    queryClient.setQueryData(queryKey, { group: snapshot });
    await userEvent.click(await screen.findByRole('tab', { name: t.tabHistory }));
    const row = await screen.findByTestId(`proposal-history-${pack.id}`);
    expect(groupIds).toEqual([]);
    const readAccess = () => within(row).getByTestId('proposal-field-accessItems');
    const name = 'Ink and wash, final';
    try {
      await userEvent.click(within(row).getByTestId('proposal-history-toggle'));
      const loadingAccess = await within(row).findByTestId('proposal-field-accessItems');
      expect(loadingAccess).toHaveTextContent(t.unresolvedGroupReference);
      expect(loadingAccess).not.toHaveTextContent(name);
      await waitFor(() => expect(groupIds).toEqual([base.id]));
      await act(async () => {
        finishRead(undefined);
        await waitFor(() => expect(queryClient.getQueryState(queryKey)).toMatchObject(response === 'unavailable'
          ? { status: 'error' }
          : { status: 'success', fetchStatus: 'idle', data: { group: fresh } }));
      });
    } finally {
      finishRead(undefined);
    }
    if (response === 'matching') {
      const applied = status === 'applied';
      await waitFor(() => expect(readAccess()).toHaveTextContent(t.accessCreatedCourse({ name, position: 1, applied })));
      expect(readAccess()).not.toHaveTextContent(t.accessCreatedCourse({ name, position: 1, applied: !applied }));
      expect(within(readAccess()).getByText(name, { selector: 'bdi' })).toBeInTheDocument();
    } else {
      expect(readAccess()).toHaveTextContent(t.unresolvedGroupReference);
      expect(readAccess()).not.toHaveTextContent(name);
    }
    expect(groupIds).toEqual([base.id]);
  });

  it('keeps the review rows of a decided course proposal without the notes of a pending one', () => {
    const { unmount } = renderWithProviders(<ProposalFieldRows proposal={courseCreateProposal} pendingProposalId={null} />);
    expect(screen.getByTestId('proposal-field-name')).toHaveTextContent('Watercolour basics');
    expect(screen.queryByTestId('proposal-new-record-note')).toBeNull();
    unmount();
    renderWithProviders(<ProposalFieldRows proposal={coursePublicRenameProposal} pendingProposalId={null} />);
    expect(screen.getByTestId('proposal-course-name')).toHaveTextContent('Sketching from life, second edition');
    expect(screen.queryByTestId('proposal-course-seen')).toBeNull();
    expect(screen.queryByTestId('proposal-course-public')).toBeNull();
  });

  it('shows a new course and a public rename in Polish', () => {
    languagePreference.save('pl');
    const polish = pl.changeProposals;
    const { unmount } = renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={courseCreateProposal} pendingProposalId={courseCreateProposal.id} /></LanguageProvider>);
    expect(screen.getByTestId('proposal-field-name')).toHaveTextContent(polish.fields.courseName);
    expect(screen.getByTestId('proposal-new-record-note')).toHaveTextContent(polish.courseCreatePrivate);
    unmount();
    renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={coursePublicRenameProposal} pendingProposalId={coursePublicRenameProposal.id} /></LanguageProvider>);
    expect(screen.getByTestId('proposal-course-public')).toHaveTextContent(polish.courseRenamePublic);
    expect(screen.getByTestId('proposal-course-name')).toHaveTextContent(polish.columnNow);
  });
});

describe('ProposalsPanel course reach proposals', () => {
  const lessonName = (words: typeof t, name: string) => words.accessName({ name });

  it('shows the reach sentences on the card and repeats them in the confirmation of a single proposal', async () => {
    usePending([reachMakePublicProposal]);

    renderPanel();

    const card = await screen.findByTestId(`proposal-card-${reachMakePublicProposal.id}`);
    expect(within(card).getByText(t.courseReachUpdateTitle)).toBeInTheDocument();
    expect(within(card).queryByText(t.operation['course.update'])).toBeNull();
    const opens = within(card).getByTestId('proposal-course-reach-page-opens');
    await userEvent.click(within(card).getByTestId('proposal-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    const summary = within(dialog).getByTestId('proposal-approve-summary');
    expect(normalized(summary.textContent ?? '').startsWith(t.approveCourseReach({ course: 'Ink drafts' }))).toBe(true);
    const listed = within(summary).getAllByRole('listitem').map((item) => normalized(item.textContent ?? ''));
    expect(listed).toContain(normalized(opens.textContent ?? ''));
    expect(listed.at(-1)).toBe(t.courseReachMemberAccessUnchanged);
    expect(normalized(summary.lastElementChild?.textContent ?? '')).toBe(t.approveNothingElse);
  });

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'shows the sentences of each reach item of a group on the card and in the confirmation (%s)',
    async (language, words) => {
      languagePreference.save(language);
      usePending(reachGroupProposals, reachChangeProposalGroup);

      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${REACH_GROUP_ID}`);
      await within(group).findByTestId('proposal-group-item-proposal-reach-group-archive');
      const stays = normalized(words.courseReachPreviewsStayOpen({ names: lessonName(words, 'A first wash'), count: 1 }));
      const closing = within(group).getByTestId('proposal-group-item-proposal-reach-group-private');
      expect(closing).toHaveTextContent(words.groupStep({ position: 1, operation: words.courseReachUpdateTitle }));
      expect(normalized(within(closing).getByTestId('proposal-course-reach-previews-stay-open').textContent ?? '')).toBe(stays);
      const archive = within(group).getByTestId('proposal-group-item-proposal-reach-group-archive');
      expect(normalized(within(archive).getByTestId('proposal-course-reach-page-closes').textContent ?? '')).toBe(normalized(words.courseReachPageCloses({ names: '', count: 0 })));

      await userEvent.click(within(group).getByTestId('proposal-group-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const confirmed = normalized(within(dialog).getByTestId('proposal-approve-course-proposal-reach-group-private').textContent ?? '');
      expect(confirmed).toContain(normalized(words.courseReachPageCloses({ names: lessonName(words, 'Warm-up drills'), count: 1 })));
      expect(confirmed).toContain(stays);
      languagePreference.save('en');
    },
  );
});

describe('ProposalsPanel course structure proposals', () => {
  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'shows the sentences of each new lesson and module on the group card and repeats them in the confirmation (%s)',
    async (language, words) => {
      languagePreference.save(language);
      usePending(structureGroupProposals, structureChangeProposalGroup);

      renderPanel('owner', {}, true);

      const group = await screen.findByTestId(`proposal-group-card-${STRUCTURE_GROUP_ID}`);
      const module = await within(group).findByTestId('proposal-group-item-proposal-ceramics-basics');
      const chapter = normalized(words.courseStructureChapter({ position: 1, name: 'Start', lessons: ([['Glaze', 3], ['Clay', 2]] as const).map(([name, step]) => words.courseStructureChapterLessonInStep({ name, step })).join(', ') }));
      expect(module).toHaveTextContent(words.groupStep({ position: 5, operation: words.operation['module.create'] }));
      expect(within(module).getAllByTestId('proposal-course-reach-module-chapter').map((item) => normalized(item.textContent ?? ''))[0]).toBe(chapter);
      const lesson = within(group).getByTestId('proposal-group-item-proposal-ceramics-clay');
      expect(within(lesson).getByTestId('proposal-course-reach-lesson-placed-later')).toHaveTextContent(words.courseStructureLessonPlacedLater);
      expect(within(lesson).getByTestId('proposal-course-reach-staff-open-new-lessons')).toHaveTextContent(words.courseStructureStaffOpen);

      await userEvent.click(within(group).getByTestId('proposal-group-approve'));
      const dialog = await screen.findByTestId('proposal-approve-dialog');
      const confirmed = within(dialog).getByTestId('proposal-approve-course-proposal-ceramics-basics');
      expect(within(confirmed).getAllByTestId('proposal-approve-course-reach-module-chapter').map((item) => normalized(item.textContent ?? ''))[0]).toBe(chapter);
      expect(within(dialog).getByTestId('proposal-approve-course-proposal-ceramics-course')).toHaveTextContent(words.courseLaterStepAddsModules);
      languagePreference.save('en');
    },
  );

  it('labels each hidden character of a created course, a reference to it, its access line and a new lesson once, on the group card and in the confirmation', async () => {
    const course = '$proposal:proposal-ceramics-course';
    const named = (item: ChangeProposalOwnerView, name: string): ChangeProposalOwnerView =>
      ({ ...item, input: { ...item.input, name }, effect: { ...item.effect, name: { before: null, after: name } } });
    const shown: ChangeProposalOwnerView[] = structureGroupProposals.map((item) =>
      item.id === 'proposal-ceramics-course' ? named(item, 'Cera\u00ADmics') : item.id === 'proposal-ceramics-clay' ? named(item, 'Cl\u200Bay') : item);
    const [created] = shown;
    if (created === undefined) throw new Error('fixture');
    shown.push({
      ...created,
      id: 'proposal-ceramics-rename',
      groupPosition: 8,
      operation: 'course.update',
      target: { kind: 'course', id: course },
      input: { id: course, name: 'Pottery\u2060' },
      effect: { name: { before: 'Cera\u00ADmics', after: 'Pottery\u2060' } },
    });
    usePending(shown, { ...structureChangeProposalGroup, items: shown.map((item) => ({ ...item, events: [] })) });

    renderPanel('owner', {}, true);

    const group = await screen.findByTestId(`proposal-group-card-${STRUCTURE_GROUP_ID}`);
    const step = (id: string) => within(group).getByTestId(`proposal-group-item-${id}`);
    const rename = await within(group).findByTestId('proposal-group-item-proposal-ceramics-rename');
    expect(within(rename).getByTestId('proposal-target')).toHaveTextContent(
      `${t.targetKind.course}: ${t.reference({ thing: t.referenceKind.course, position: 1 })}`,
    );
    expect([...within(rename).getByTestId('proposal-course-name').querySelectorAll('bdi')].map((node) => node.textContent))
      .toEqual(['Cera[U+00AD]mics', 'Pottery[U+2060]']);
    expect(within(step('proposal-ceramics-course')).getByTestId('proposal-field-name')).toHaveTextContent('Cera[U+00AD]mics');
    expect(within(step('proposal-ceramics-pack')).getByTestId('access-created-course')).toHaveTextContent(t.accessCreatedCourse({ name: 'Pottery[U+2060]', position: 1 }));
    expect(within(step('proposal-ceramics-clay')).getByTestId('proposal-course-reach-lesson-created')).toHaveTextContent(t.courseStructureLessonCreated({ name: 'Cl[U+200B]ay' }));

    await userEvent.click(within(group).getByTestId('proposal-group-approve'));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).getByTestId('proposal-approve-course-proposal-ceramics-course')).toHaveTextContent(t.approveCourseCreate({ name: 'Cera[U+00AD]mics' }));
    expect(within(dialog).getByTestId('proposal-approve-course-proposal-ceramics-clay')).toHaveTextContent(t.courseStructureLessonCreated({ name: 'Cl[U+200B]ay' }));
    expect(dialog).toHaveTextContent(t.accessCreatedCourse({ name: 'Pottery[U+2060]', position: 1 }));
    for (const scope of [group, dialog]) {
      expect(scope.textContent).not.toMatch(/[\u00AD\u200B\u2060]/u);
      expect(scope.textContent).not.toContain('[U+005B]');
    }
  });

  it.each([['en', en.changeProposals], ['pl', pl.changeProposals]] as const)(
    'opens a decided step of a group split across two history pages with the whole group, and names what was created (%s)',
    async (language, words) => {
      languagePreference.save(language);
      const applied: readonly ChangeProposalOwnerView[] = appliedStructureGroupProposals;
      const events = [{ sequence: 1, kind: 'applied' as const, actorUserId: 'owner', apiKeyId: null, note: null, at: '2026-11-30T11:00:00.000Z' }];
      const groupReads: string[] = [];
      usePending([]);
      server.use(
        http.get('/api/change-proposals', ({ request }) => {
          const url = new URL(request.url);
          if (url.searchParams.get('status') !== 'decided') return HttpResponse.json({ ok: true, data: { proposals: [], nextCursor: null, hasMore: false } });
          const later = url.searchParams.get('cursor') !== null;
          return HttpResponse.json({ ok: true, data: { proposals: later ? applied.slice(0, 4).toReversed() : applied.slice(4).toReversed(), nextCursor: later ? null : 'page-2', hasMore: !later } });
        }),
        http.get('/api/change-proposals/groups/:id', ({ params }) => {
          groupReads.push(String(params['id']));
          return HttpResponse.json({ ok: true, data: { group: { ...structureChangeProposalGroup, status: 'applied', items: applied.map((item) => ({ ...item, events })) } } });
        }),
        http.get('/api/change-proposals/:id', ({ params }) => {
          const proposal = applied.find((entry) => entry.id === params['id']) ?? applied[0];
          return HttpResponse.json({ ok: true, data: { proposal: { ...proposal, events } } });
        }),
      );

      renderPanel('owner', {}, true);

      await userEvent.click(await screen.findByRole('tab', { name: words.tabHistory }));
      const module = await screen.findByTestId('proposal-history-proposal-ceramics-basics');
      expect(screen.queryByTestId('proposal-history-proposal-ceramics-clay')).toBeNull();
      const [moduleTarget] = within(module).getAllByTestId('proposal-target');
      expect(normalized(moduleTarget?.textContent ?? '')).toBe(normalized(words.targetCreated({ kind: words.targetKind.module, name: 'Basics' })));
      expect(module).not.toHaveTextContent(words.targetGone);
      await userEvent.click(within(module).getByTestId('proposal-history-toggle'));
      const stated = await within(module).findByTestId('proposal-course-reach');
      expect(normalized(within(stated).getByTestId('proposal-course-reach-module-created').textContent ?? '')).toBe(normalized(words.courseStructureModuleCreated({ name: 'Part 1 - Basics', step: 1 })));
      const lessons = ([['Glaze', 3], ['Clay', 2]] as const).map(([name, step]) => words.courseStructureChapterLessonInStep({ name, step })).join(', ');
      expect(normalized(within(stated).getAllByTestId('proposal-course-reach-module-chapter')[0]?.textContent ?? '')).toBe(normalized(words.courseStructureChapter({ position: 1, name: 'Start', lessons })));
      expect(groupReads).toEqual([STRUCTURE_GROUP_ID]);
      expect(document.body.textContent).not.toContain('$proposal:');

      await userEvent.click(screen.getByTestId('proposals-history-next'));
      const lesson = await screen.findByTestId('proposal-history-proposal-ceramics-clay');
      const [lessonTarget] = within(lesson).getAllByTestId('proposal-target');
      expect(normalized(lessonTarget?.textContent ?? '')).toBe(normalized(words.targetCreated({ kind: words.targetKind.lesson, name: 'Clay' })));
      expect(lesson).not.toHaveTextContent(words.targetGone);
      await userEvent.click(within(lesson).getByTestId('proposal-history-toggle'));
      expect(await within(lesson).findByTestId('proposal-course-reach-lesson-placed-later')).toHaveTextContent(words.courseStructureLessonPlacedLater);
      languagePreference.save('en');
    },
  );

  const strayCover = `/api/public/assets/product-cover/${'c'.repeat(64)}.png`;
  const withStrayCover = (proposal: ChangeProposalOwnerView): ChangeProposalOwnerView => ({ ...proposal, effect: { ...proposal.effect, coverUrl: { before: null, after: strayCover } } });
  const strayGroup = structureGroupProposals.map((item) => (item.operation === 'lesson.create' || item.operation === 'module.create' ? withStrayCover(item) : item));

  it.each([
    ['a single lesson', [withStrayCover(lessonCreateProposal)], changeProposalGroup, `proposal-card-${lessonCreateProposal.id}`, 'proposal-approve'],
    ['the lessons and modules of a group', strayGroup, { ...structureChangeProposalGroup, items: strayGroup.map((item) => ({ ...item, events: [] })) }, `proposal-group-card-${STRUCTURE_GROUP_ID}`, 'proposal-group-approve'],
  ] as const)('shows an image path stored on %s literally and never says approving publishes an image', async (_name, proposals, group, card, approve) => {
    usePending([...proposals], group);

    renderPanel();

    const shown = await screen.findByTestId(card);
    expect((await within(shown).findAllByTestId('proposal-stored-field')).some((row) => row.textContent?.includes(`"${strayCover}"`))).toBe(true);
    await userEvent.click(within(shown).getByTestId(approve));
    const dialog = await screen.findByTestId('proposal-approve-dialog');
    expect(within(dialog).queryByTestId('proposal-approve-images')).toBeNull();
  });
});
