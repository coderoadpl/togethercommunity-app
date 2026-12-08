import { userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { meOutputSchema, orderDetailOutputSchema, publicOfferOutputSchema, tenantSettingsOutputSchema } from '#core/contract/index.js';
import { renderFa3Invoice, summarizeFa3Invoice, validateFa3Structure, type Fa3InvoiceInput } from '#core/domain/index.js';
import fixture from '../fixtures/panel-order-detail.json';
import { withPage } from '../page-decorators.js';

const meta = { title: 'Pages/PanelOrderDetail', id: 'panel-order-detail', render: () => <></>, decorators: [withPage], parameters: { locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { fixture, __id: 'panel-order-detail--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { fixture, __id: 'panel-order-detail--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };

const copiesStory = (colorScheme: 'light' | 'dark', viewport: 'desktop' | 'mobile'): Story => ({
  parameters: { colorScheme, fixture: { ...fixture, calls: { ...fixture.calls,
    'listDownloadCopies:[{"orderId":"order-studio-active-js"}]': { ok: true, value: { copies: [{
      id: 'copy-demo', tenantId: 'tenant-studio', memberId: 'member-studio-active',
      orderId: 'order-studio-active-js', productId: 'product-download-workbook', assetId: 'asset-workbook',
      lineageId: 'asset-workbook', versionNumber: 2, fileName: 'workbook.pdf',
      copyIdentifier: 'copy_AAAAAAAAAAAAAAAAAAAAAAAAAA', personalised: true,
      contentHash: 'a'.repeat(64), bytes: 4096, createdAt: '1998-07-12T12:00:00.000Z',
    }] } },
  } } }, globals: { viewport: { value: viewport } },
});
export const CopiesLightDesktop: Story = copiesStory('light', 'desktop');
export const CopiesLightMobile: Story = copiesStory('light', 'mobile');
export const CopiesDarkDesktop: Story = copiesStory('dark', 'desktop');
export const CopiesDarkMobile: Story = copiesStory('dark', 'mobile');

const personalisedStory = (viewport: 'desktop' | 'mobile'): Story => ({
  parameters: { fixture: { ...fixture, calls: { ...fixture.calls,
    'getOrder:["order-studio-active-js"]': { ok: true, value: { ...fixture.calls['getOrder:["order-studio-active-js"]'].value, order: {
      ...fixture.calls['getOrder:["order-studio-active-js"]'].value.order,
      lines: fixture.calls['getOrder:["order-studio-active-js"]'].value.order.lines.map((line) => ({ ...line, personalization: {
        text: 'For Alexa, with love', originalText: 'For Alex, with love', label: 'Add an engraving', description: '', inputLabel: 'Engraving text',
        condition: 'I understand a personalised item is made to my order.', maxLength: 60,
        requestedAt: '2026-06-01T12:00:00.000Z', conditionAcceptedAt: '2026-06-01T12:00:00.000Z', editedAt: '2026-06-02T09:15:00.000Z', editedBy: 'staff-studio-owner',
      } })),
    } } },
  } } }, globals: { viewport: { value: viewport } },
});
export const PersonalisedDesktop: Story = personalisedStory('desktop');
export const PersonalisedMobile: Story = personalisedStory('mobile');

const deliveryStory = (state: 'to_pack' | 'label_ready' | 'shipped'): Story => {
  const recorded = fixture.calls['getOrder:["order-studio-active-js"]'].value;
  const label = { carrier: 'inpost', trackingNumber: '520000011395200025754311' };
  const shipment = state === 'to_pack' ? null : {
    shipxShipmentId: '1001', status: 'confirmed', trackingNumber: label.trackingNumber, environment: 'production',
    createAttemptedAt: null, boughtAt: '2026-06-02T09:00:00.000Z', labelFetchedAt: null,
    createdAt: '2026-06-02T09:00:00.000Z', updatedAt: '2026-06-02T09:00:00.000Z',
  };
  const shipx = { available: state !== 'shipped', reason: state === 'shipped' ? 'not_to_pack' : null, environment: 'production', service: 'inpost_locker_standard', sendingMethod: shipment === null ? 'parcel_locker' : null, parcelTemplate: 'medium', shipment };
  return {
    parameters: { fixture: { ...fixture, calls: { ...fixture.calls,
      'getOrder:["order-studio-active-js"]': { ok: true, value: { ...recorded, order: {
        ...recorded.order,
        memberName: 'Alex Example', memberEmail: 'buyer@example.org', productTitle: 'Printed workbook',
        lines: [{ ...recorded.order.lines[0], productId: 'product-workbook', name: 'Printed workbook', productType: 'physical' }],
        fulfilmentStatus: state === 'shipped' ? 'shipped' : 'to_pack',
        label: state === 'to_pack' ? null : label,
        shipment: state === 'shipped' ? { ...label, shippedAt: '2026-06-02T10:00:00.000Z', shippedBy: 'staff-demo', shippedByDisplayName: 'Demo Staff' } : null,
        shipping: {
          rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
          pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
          address: { name: 'Alex Example', line1: 'Sample Street 1', line2: null, postalCode: '00-001', city: 'Warsaw', country: 'PL' }, phone: '+48500000000',
        },
      } } },
      'shipxRefresh:[{"orderId":"order-studio-active-js"}]': { ok: true, value: shipx },
      'shipxShipment:[{"orderId":"order-studio-active-js"}]': { ok: true, value: shipx },
    } } },
  };
};

export const DeliveryToPack: Story = deliveryStory('to_pack');
export const DeliveryLabelReady: Story = deliveryStory('label_ready');
export const DeliveryShipped: Story = deliveryStory('shipped');
export const CreateLabelConfirmation: Story = {
  ...deliveryStory('to_pack'),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByTestId('order-shipx-create'));
  },
};
export const DispatchLabelConfirmation: Story = {
  ...deliveryStory('label_ready'),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByTestId('order-ship'));
  },
};

const billingCorrectionStory = (viewport: 'desktop' | 'mobile'): Story => {
  const recorded = fixture.calls['getOrder:["order-studio-active-js"]'].value;
  return {
    parameters: { fixture: { ...fixture, calls: { ...fixture.calls,
      'getOrder:["order-studio-active-js"]': { ok: true, value: { ...recorded, order: { ...recorded.order,
        billing: { nip: '5555555555', companyName: 'Example Company', address: '', postalCode: '', city: '', country: 'PL' },
      } } },
    } } },
    globals: { viewport: { value: viewport } },
    play: async ({ canvasElement }) => {
      await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Complete invoice data' }));
    },
  };
};

export const BillingCorrectionDesktop: Story = billingCorrectionStory('desktop');
export const BillingCorrectionMobile: Story = billingCorrectionStory('mobile');

const previewInput: Fa3InvoiceInput = {
  invoiceNumber: 'PREVIEW/2026/000000', issueDate: '2026-12-08', saleDate: '2026-12-06', generatedAt: '2026-12-08T10:00:00Z',
  seller: { nip: '5555555555', name: 'Example Seller', addressLine: '2 Example Street, 00-001 Warsaw' },
  buyer: { nip: '1111111111', name: 'Example Buyer', addressLine: '1 Example Street, 00-001 Warsaw' },
  productName: 'Download', grossAmountCents: 12300, discountCents: 0, vat: { kind: 'rate', percent: 23 },
};
const previewXml = renderFa3Invoice(previewInput);
const previewTenant = { id: 'preview-tenant', slug: 'studio', name: 'Example Workspace' };
const previewPrincipal = 'staff@example.test';
const previewOrderId = 'preview-order';
const previewOrderDetail = orderDetailOutputSchema.parse({
  order: {
    id: previewOrderId, tenantId: previewTenant.id, memberId: 'example-buyer', productId: 'example-download', priceId: null,
    kind: 'one_time', status: 'paid', amountCents: 12300, currency: 'PLN', provider: 'simulated', providerObjectIds: {},
    couponId: null, couponCode: null, discountCents: 0, createdAt: '2026-12-06T09:00:00Z', paidAt: '2026-12-06T09:00:00Z',
    memberEmail: 'buyer@example.test', memberName: 'Example Buyer', productTitle: 'Download',
    billing: { companyName: 'Example Buyer', nip: '1111111111', address: '1 Example Street', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
    lines: [{ productId: 'example-download', name: 'Download', productType: 'digital_download', quantity: 1, netCents: 10000, vatCents: 2300, grossCents: 12300, vatRate: 23, vatExemptionBasis: null, issuedCount: null }],
  },
  invoice: null, refundJob: null,
});

export const KsefInvoicePreview: Story = {
  parameters: { fixture: {
    route: `/panel/sales/${previewOrderId}`, scenario: 'ksef-invoice-preview', principal: previewPrincipal, tenant: previewTenant.slug,
    calls: {
      'me:[]': { ok: true, value: meOutputSchema.parse({
        tenantAccess: 'staff', userId: 'example-staff', email: previewPrincipal, name: 'Example Staff', emailVerified: true,
        tenant: { ...previewTenant, staffRole: 'owner', memberId: 'example-staff-member', banned: false },
      }) },
      'publicOffer:[]': { ok: true, value: publicOfferOutputSchema.parse({ tenant: previewTenant, contentVersion: 1, products: [] }) },
      'getTenantSettings:[]': { ok: true, value: tenantSettingsOutputSchema.parse({
        settings: { name: previewTenant.name, invoicingProvider: 'ksef', billingPortalUrl: null, bunnyStreamLibraryId: null },
      }) },
      'getChangeProposalSummary:[]': { ok: true, value: { hasProposals: false, pending: 0, pendingGroups: 0 } },
      'unreadNotificationCount:[]': { ok: true, value: { unread: 0 } },
      'listDmReports:[{"limit":1,"status":"open"}]': { ok: true, value: { nextCursor: null, openCount: 0, reports: [] } },
      'listReports:[{"limit":1,"status":"open"}]': { ok: true, value: { nextCursor: null, openCount: 0, items: [] } },
      'getOrder:["preview-order"]': { ok: true, value: previewOrderDetail },
      'getOrderTimeline:["preview-order",{}]': { ok: true, value: { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) } },
      'listDownloadCopies:[{"orderId":"preview-order"}]': { ok: true, value: { copies: [] } },
      'previewKsefInvoice:["preview-order"]': { ok: true, value: {
        summary: summarizeFa3Invoice(previewInput), xml: previewXml, structural: validateFa3Structure(previewXml), xsdValid: true, xsdErrors: [],
      } },
    },
  } },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Preview KSeF invoice' }));
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Preview KSeF invoice' }));
    await dialog.findByText('FA(3) schema: PASS');
  },
};
