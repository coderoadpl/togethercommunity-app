import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as ClientModule from '#core/client/index.js';
import { REDACTED_OPERATOR_SECRET, REDACTED_SECRET_FINGERPRINT_READ_SECRET } from '#core/client/index.js';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { API_PATHS, EXIT_CODE_BY_ERROR_CODE, SECRET_FINGERPRINT_READ_SECRET_HEADER, TENANT_HEADER, type SecretFingerprint } from '#core/contract/index.js';
import { appError, changeProposalGroupItemsDigest, err, ok, PASSWORD_MIN_LENGTH, salesLinkUpdateSchema, SHOP_COUPONS_READ_DISCLOSURE, SHOP_COUPONS_WRITE_DISCLOSURE, SHOP_COURSES_READ_DISCLOSURE, SHOP_COURSES_WRITE_DISCLOSURE, type AppError, type Result, type ShipxOrderView } from '#core/domain/index.js';

import pkg from '../../../package.json' with { type: 'json' };

import type { CliConfig, CliProfile, ResolveCliConfigInput } from './config.js';

const OLD_PASSWORD = 'old-password'.padEnd(PASSWORD_MIN_LENGTH, 'x');
const NEW_PASSWORD = 'new-password'.padEnd(PASSWORD_MIN_LENGTH, 'x');

interface Hoisted {
  listOrders: ReturnType<typeof vi.fn>;
  orderChanges: ReturnType<typeof vi.fn>;
  exportOrders: ReturnType<typeof vi.fn>;
  publicCheckoutSessionStatus: ReturnType<typeof vi.fn>;
  createCheckoutSession: ReturnType<typeof vi.fn>;
  simulatePurchase: ReturnType<typeof vi.fn>;
  createCartCheckoutSession: ReturnType<typeof vi.fn>;
  directSalesLinkCheckout: ReturnType<typeof vi.fn>;
  getSalesLink: ReturnType<typeof vi.fn>;
  updateSalesLink: ReturnType<typeof vi.fn>;
  sendInvoice: ReturnType<typeof vi.fn>;
  consumerSalesSummary: ReturnType<typeof vi.fn>;
  exportConsumerSales: ReturnType<typeof vi.fn>;
  verifyOrder: ReturnType<typeof vi.fn>;
  orderVatDecision: ReturnType<typeof vi.fn>;
  issueOrderLine: ReturnType<typeof vi.fn>;
  shipOrder: ReturnType<typeof vi.fn>;
  orderRefundPreview: ReturnType<typeof vi.fn>;
  createOrderRefund: ReturnType<typeof vi.fn>;
  shipOrderAnyway: ReturnType<typeof vi.fn>;
  correctOrderPersonalization: ReturnType<typeof vi.fn>;
  getOrder: ReturnType<typeof vi.fn>;
  addContactBuyerNote: ReturnType<typeof vi.fn>;
  addOrderBuyerNote: ReturnType<typeof vi.fn>;
  correctOrderDelivery: ReturnType<typeof vi.fn>;
  ordersPackingList: ReturnType<typeof vi.fn>;
  listPaymentEventRejections: ReturnType<typeof vi.fn>;
  shipxShipment: ReturnType<typeof vi.fn>;
  shipmentTrackingHistory: ReturnType<typeof vi.fn>;
  shipxRefresh: ReturnType<typeof vi.fn>;
  shipxCreate: ReturnType<typeof vi.fn>;
  shipxDiscard: ReturnType<typeof vi.fn>;
  shipxLabel: ReturnType<typeof vi.fn>;
  shipxSettings: ReturnType<typeof vi.fn>;
  shipxConfigure: ReturnType<typeof vi.fn>;
  provisionOperatorTenant: ReturnType<typeof vi.fn>;
  backfillRequestHeaders: ReturnType<typeof vi.fn<(headers: Record<string, string>) => void>>;
  operatorErasureBackfillChunk: ReturnType<typeof vi.fn<ClientModule.ApiClient['operatorErasureBackfillChunk']>>;
  getOperatorTenantReadiness: ReturnType<typeof vi.fn>;
  getSecretFingerprints: ReturnType<typeof vi.fn<ClientModule.ApiClient['getSecretFingerprints']>>;
  fingerprintClientOptions: ReturnType<typeof vi.fn<(options: ClientModule.ApiClientOptions) => void>>;
  activitySummary: ReturnType<typeof vi.fn>;
  memberActivity: ReturnType<typeof vi.fn>;
  createMember: ReturnType<typeof vi.fn<ClientModule.ApiClient['createMember']>>;
  createApiKey: ReturnType<typeof vi.fn>;
  createSignInClient: ReturnType<typeof vi.fn>;
  listSignInClients: ReturnType<typeof vi.fn>;
  rotateSignInClientSecret: ReturnType<typeof vi.fn>;
  disableSignInClient: ReturnType<typeof vi.fn>;
  createShopManagementKey: ReturnType<typeof vi.fn>;
  listShopManagementKeys: ReturnType<typeof vi.fn>;
  listApplicationKeys: ReturnType<typeof vi.fn>;
  revokeShopManagementKey: ReturnType<typeof vi.fn>;
  purgeShopManagementKeys: ReturnType<typeof vi.fn>;
  listShopManagementKeyEvents: ReturnType<typeof vi.fn>;
  listChangeProposals: ReturnType<typeof vi.fn>;
  getChangeProposal: ReturnType<typeof vi.fn>;
  getChangeProposalFileLink: ReturnType<typeof vi.fn>;
  rejectChangeProposal: ReturnType<typeof vi.fn>;
  approveChangeProposal: ReturnType<typeof vi.fn>;
  getChangeProposalGroup: ReturnType<typeof vi.fn>;
  approveChangeProposalGroup: ReturnType<typeof vi.fn>;
  rejectChangeProposalGroup: ReturnType<typeof vi.fn>;
  listSurveys: ReturnType<typeof vi.fn>;
  createSurvey: ReturnType<typeof vi.fn>;
  deleteSurvey: ReturnType<typeof vi.fn>;
  listMarketingSignupForms: ReturnType<typeof vi.fn>;
  getMarketingSignupForm: ReturnType<typeof vi.fn>;
  createMarketingSignupForm: ReturnType<typeof vi.fn>;
  config: CliConfig;
  loadError: Error | null;
  saved: CliConfig[];
  createProduct: ReturnType<typeof vi.fn>;
  createCoupon: ReturnType<typeof vi.fn>;
  updateProduct: ReturnType<typeof vi.fn>;
  uploadProductImage: ReturnType<typeof vi.fn>;
  archiveCourse: ReturnType<typeof vi.fn>;
  restoreCourse: ReturnType<typeof vi.fn>;
  restoreContentVersion: ReturnType<typeof vi.fn>;
  deleteProductDraft: ReturnType<typeof vi.fn>;
  listProducts: ReturnType<typeof vi.fn>;
  getProductStock: ReturnType<typeof vi.fn>;
  getSurfaceAssignments: ReturnType<typeof vi.fn>;
  setSurfaceAssignment: ReturnType<typeof vi.fn>;
  clearSurfaceAssignment: ReturnType<typeof vi.fn>;
  publicOffer: ReturnType<typeof vi.fn>;
  publicSurfaces: ReturnType<typeof vi.fn>;
  enableProductStock: ReturnType<typeof vi.fn>;
  adjustProductStock: ReturnType<typeof vi.fn>;
  setProductStockThreshold: ReturnType<typeof vi.fn>;
  listCourses: ReturnType<typeof vi.fn>;
  listModules: ReturnType<typeof vi.fn>;
  listLessons: ReturnType<typeof vi.fn>;
  updateLesson: ReturnType<typeof vi.fn<
    (input: { id: string; isPreview?: boolean }) => Promise<Result<{ lesson: unknown }, AppError>>
  >>;
  health: ReturnType<typeof vi.fn>;
  updateCourse: ReturnType<typeof vi.fn>;
  configureStorage: ReturnType<typeof vi.fn>;
  requestAccountEmailChange: ReturnType<typeof vi.fn>;
  changeMemberEmail: ReturnType<typeof vi.fn>;
  transferMemberAccess: ReturnType<typeof vi.fn>;
  confirmAccountEmailChange: ReturnType<typeof vi.fn>;
  changePassword: ReturnType<typeof vi.fn>;
  requestPasswordReset: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
  signIn: ReturnType<typeof vi.fn>;
  verifyTotp: ReturnType<typeof vi.fn>;
  verifyBackupCode: ReturnType<typeof vi.fn>;
  configureStripe: ReturnType<typeof vi.fn>;
  getWorkspacePaymentSources: ReturnType<typeof vi.fn>;
  probeStripePermissions: ReturnType<typeof vi.fn>;
  listTenantTeam: ReturnType<typeof vi.fn>;
  addTenantAdmin: ReturnType<typeof vi.fn>;
  removeTenantAdmin: ReturnType<typeof vi.fn>;
  listOrganizations: ReturnType<typeof vi.fn>;
  addOrganizationMember: ReturnType<typeof vi.fn>;
  setOrganizationMemberRole: ReturnType<typeof vi.fn>;
  removeOrganizationMember: ReturnType<typeof vi.fn>;
  updateOrganization: ReturnType<typeof vi.fn>;
  listOrganizationSecrets: ReturnType<typeof vi.fn>;
  setOrganizationSecret: ReturnType<typeof vi.fn>;
  deleteOrganizationSecret: ReturnType<typeof vi.fn>;
  listOrganizationWorkspaces: ReturnType<typeof vi.fn>;
  getWorkspaceConfigSources: ReturnType<typeof vi.fn>;
  switchOrganizationWorkspaceShippingSource: ReturnType<typeof vi.fn>;
  restoreWorkspaceShippingSource: ReturnType<typeof vi.fn>;
  unlinkTenantFromOrganization: ReturnType<typeof vi.fn>;
  getTenantSettings: ReturnType<typeof vi.fn>;
  updateTenantSettings: ReturnType<typeof vi.fn>;
  getTenantRouting: ReturnType<typeof vi.fn>;
  getTenantRedirects: ReturnType<typeof vi.fn>;
  createTenantRedirect: ReturnType<typeof vi.fn>;
  updateTenantRedirect: ReturnType<typeof vi.fn>;
  purgePost: ReturnType<typeof vi.fn>;
  deleteTenantRedirect: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(
  (): Hoisted => ({
    listOrders: vi.fn(),
    orderChanges: vi.fn(),
    exportOrders: vi.fn(),
    publicCheckoutSessionStatus: vi.fn(),
    createCheckoutSession: vi.fn(),
    simulatePurchase: vi.fn(),
    createCartCheckoutSession: vi.fn(),
    directSalesLinkCheckout: vi.fn(),
    getSalesLink: vi.fn(),
    updateSalesLink: vi.fn(),
    sendInvoice: vi.fn(),
    consumerSalesSummary: vi.fn(),
    exportConsumerSales: vi.fn(),
    verifyOrder: vi.fn(),
    orderVatDecision: vi.fn(),
    issueOrderLine: vi.fn(),
    shipOrder: vi.fn(),
    orderRefundPreview: vi.fn(),
    createOrderRefund: vi.fn(),
    shipOrderAnyway: vi.fn(),
    correctOrderPersonalization: vi.fn(),
    getOrder: vi.fn(),
    addContactBuyerNote: vi.fn(),
    addOrderBuyerNote: vi.fn(),
    correctOrderDelivery: vi.fn(),
    ordersPackingList: vi.fn(),
    listPaymentEventRejections: vi.fn(),
    shipxShipment: vi.fn(),
    shipmentTrackingHistory: vi.fn(),
    shipxRefresh: vi.fn(),
    shipxCreate: vi.fn(),
    shipxDiscard: vi.fn(),
    shipxLabel: vi.fn(),
    shipxSettings: vi.fn(),
    shipxConfigure: vi.fn(),
    provisionOperatorTenant: vi.fn(),
    backfillRequestHeaders: vi.fn<(headers: Record<string, string>) => void>(),
    operatorErasureBackfillChunk: vi.fn<ClientModule.ApiClient['operatorErasureBackfillChunk']>(),
    getOperatorTenantReadiness: vi.fn(),
    getSecretFingerprints: vi.fn<ClientModule.ApiClient['getSecretFingerprints']>(),
    fingerprintClientOptions: vi.fn<(options: ClientModule.ApiClientOptions) => void>(),
    activitySummary: vi.fn(),
    memberActivity: vi.fn(),
    createMember: vi.fn<ClientModule.ApiClient['createMember']>(),
    createApiKey: vi.fn(),
    createSignInClient: vi.fn(),
    listSignInClients: vi.fn(),
    rotateSignInClientSecret: vi.fn(),
    disableSignInClient: vi.fn(),
    createShopManagementKey: vi.fn(),
    listShopManagementKeys: vi.fn(),
    listApplicationKeys: vi.fn(),
    revokeShopManagementKey: vi.fn(),
    purgeShopManagementKeys: vi.fn(),
    listShopManagementKeyEvents: vi.fn(),
    listChangeProposals: vi.fn(),
    getChangeProposal: vi.fn(),
    getChangeProposalFileLink: vi.fn(),
    rejectChangeProposal: vi.fn(),
    approveChangeProposal: vi.fn(),
    getChangeProposalGroup: vi.fn(),
    approveChangeProposalGroup: vi.fn(),
    rejectChangeProposalGroup: vi.fn(),
    listSurveys: vi.fn(),
    createSurvey: vi.fn(),
    deleteSurvey: vi.fn(),
    listMarketingSignupForms: vi.fn(),
    getMarketingSignupForm: vi.fn(),
    createMarketingSignupForm: vi.fn(),
    config: {
      version: 2,
      currentOrigin: 'https://one.example',
      profiles: {
        'https://one.example': { token: 'secret-one', tenant: 'one' },
        'https://two.example': { token: null, tenant: null },
      },
    },
    loadError: null,
    saved: [],
    createProduct: vi.fn(),
    createCoupon: vi.fn(),
    uploadProductImage: vi.fn(),
    updateProduct: vi.fn(),
    archiveCourse: vi.fn(),
    restoreCourse: vi.fn(),
    restoreContentVersion: vi.fn(),
    deleteProductDraft: vi.fn(),
    listProducts: vi.fn(),
    getProductStock: vi.fn(),
    getSurfaceAssignments: vi.fn(),
    setSurfaceAssignment: vi.fn(),
    clearSurfaceAssignment: vi.fn(),
    publicOffer: vi.fn(),
    publicSurfaces: vi.fn(),
    enableProductStock: vi.fn(),
    adjustProductStock: vi.fn(),
    setProductStockThreshold: vi.fn(),
    listCourses: vi.fn(),
    listModules: vi.fn(),
    listLessons: vi.fn(),
    updateLesson: vi.fn<
      (input: { id: string; isPreview?: boolean }) => Promise<Result<{ lesson: unknown }, AppError>>
    >(),
    health: vi.fn(),
    updateCourse: vi.fn(),
    configureStorage: vi.fn(),
    requestAccountEmailChange: vi.fn(),
    changeMemberEmail: vi.fn(),
    transferMemberAccess: vi.fn(),
    confirmAccountEmailChange: vi.fn(),
    changePassword: vi.fn(),
    requestPasswordReset: vi.fn(),
    signOut: vi.fn(),
    signIn: vi.fn(),
    verifyTotp: vi.fn(),
    verifyBackupCode: vi.fn(),
    configureStripe: vi.fn(),
    getWorkspacePaymentSources: vi.fn(),
    probeStripePermissions: vi.fn(),
    listTenantTeam: vi.fn(),
    addTenantAdmin: vi.fn(),
    removeTenantAdmin: vi.fn(),
    listOrganizations: vi.fn(),
    addOrganizationMember: vi.fn(),
    setOrganizationMemberRole: vi.fn(),
    removeOrganizationMember: vi.fn(),
    updateOrganization: vi.fn(),
    listOrganizationSecrets: vi.fn(),
    setOrganizationSecret: vi.fn(),
    deleteOrganizationSecret: vi.fn(),
    listOrganizationWorkspaces: vi.fn(),
    getWorkspaceConfigSources: vi.fn(),
    switchOrganizationWorkspaceShippingSource: vi.fn(),
    restoreWorkspaceShippingSource: vi.fn(),
    unlinkTenantFromOrganization: vi.fn(),
    getTenantSettings: vi.fn(),
    updateTenantSettings: vi.fn(),
    getTenantRouting: vi.fn(),
    getTenantRedirects: vi.fn(),
    createTenantRedirect: vi.fn(),
    updateTenantRedirect: vi.fn(),
    deleteTenantRedirect: vi.fn(),
    purgePost: vi.fn(),
  }),
);

vi.mock('./config.js', () => ({
  apiOrigin: (apiUrl: string): string => new URL(apiUrl).origin,
  loadConfig: (): CliConfig => {
    if (h.loadError !== null) throw h.loadError;
    return h.config;
  },
  resolveCliConfig: (input: ResolveCliConfigInput) => {
    const apiUrl = input.apiUrl ?? input.env.TOGETHER_CLI_API_URL ?? input.config.currentOrigin;
    const origin = new URL(apiUrl).origin;
    const profile = input.config.profiles[origin] ?? { token: null, tenant: null };
    return {
      apiUrl,
      origin,
      originSource: input.apiUrl === undefined ? 'stored' as const : 'flag' as const,
      profile,
      tenant: input.tenant ?? input.env.TOGETHER_CLI_TENANT ?? profile.tenant,
    };
  },
  saveConfig: (config: CliConfig): void => {
    h.saved.push(config);
  },
  updateOriginProfile: (
    config: CliConfig,
    origin: string,
    patch: Partial<CliProfile>,
    setCurrent: boolean,
  ): CliConfig => ({
    ...config,
    currentOrigin: setCurrent ? origin : config.currentOrigin,
    profiles: {
      ...config.profiles,
      [origin]: {
        ...(config.profiles[origin] ?? { token: null, tenant: null }),
        ...patch,
      },
    },
  }),
}));

vi.mock('#core/client/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof ClientModule>(),
  createApiClient: (options: ClientModule.ApiClientOptions) => ({
    listOrders: h.listOrders,
    orderChanges: h.orderChanges,
    exportOrders: h.exportOrders,
    publicCheckoutSessionStatus: h.publicCheckoutSessionStatus,
    createCheckoutSession: h.createCheckoutSession,
    simulatePurchase: h.simulatePurchase,
    createCartCheckoutSession: h.createCartCheckoutSession,
    directSalesLinkCheckout: h.directSalesLinkCheckout,
    getSalesLink: h.getSalesLink,
    updateSalesLink: h.updateSalesLink,
    sendInvoice: h.sendInvoice,
    consumerSalesSummary: h.consumerSalesSummary,
    exportConsumerSales: h.exportConsumerSales,
    verifyOrder: h.verifyOrder,
    orderVatDecision: h.orderVatDecision,
    issueOrderLine: h.issueOrderLine,
    shipOrder: h.shipOrder,
    orderRefundPreview: h.orderRefundPreview,
    createOrderRefund: h.createOrderRefund,
    shipOrderAnyway: h.shipOrderAnyway,
    correctOrderPersonalization: h.correctOrderPersonalization,
    getOrder: h.getOrder,
    addContactBuyerNote: h.addContactBuyerNote,
    addOrderBuyerNote: h.addOrderBuyerNote,
    correctOrderDelivery: h.correctOrderDelivery,
    ordersPackingList: h.ordersPackingList,
    listPaymentEventRejections: h.listPaymentEventRejections,
    shipxShipment: h.shipxShipment,
    shipmentTrackingHistory: h.shipmentTrackingHistory,
    shipxRefresh: h.shipxRefresh,
    shipxCreate: h.shipxCreate,
    shipxDiscard: h.shipxDiscard,
    shipxLabel: h.shipxLabel,
    shipxSettings: h.shipxSettings,
    shipxConfigure: h.shipxConfigure,
    provisionOperatorTenant: h.provisionOperatorTenant,
    operatorErasureBackfillChunk: (...args: Parameters<ClientModule.ApiClient['operatorErasureBackfillChunk']>) => {
      h.backfillRequestHeaders(options.headers?.() ?? {});
      return h.operatorErasureBackfillChunk(...args);
    },
    getOperatorTenantReadiness: h.getOperatorTenantReadiness,
    getSecretFingerprints: (secret: string) => {
      h.fingerprintClientOptions(options);
      return h.getSecretFingerprints(secret);
    },
    activitySummary: h.activitySummary,
    memberActivity: h.memberActivity,
    createMember: h.createMember,
    createApiKey: h.createApiKey,
    createSignInClient: h.createSignInClient,
    listSignInClients: h.listSignInClients,
    rotateSignInClientSecret: h.rotateSignInClientSecret,
    disableSignInClient: h.disableSignInClient,
    createShopManagementKey: h.createShopManagementKey,
    listShopManagementKeys: h.listShopManagementKeys,
    listApplicationKeys: h.listApplicationKeys,
    revokeShopManagementKey: h.revokeShopManagementKey,
    purgeShopManagementKeys: h.purgeShopManagementKeys,
    listShopManagementKeyEvents: h.listShopManagementKeyEvents,
    listChangeProposals: h.listChangeProposals,
    getChangeProposal: h.getChangeProposal,
    getChangeProposalFileLink: h.getChangeProposalFileLink,
    rejectChangeProposal: h.rejectChangeProposal,
    approveChangeProposal: h.approveChangeProposal,
    getChangeProposalGroup: h.getChangeProposalGroup,
    approveChangeProposalGroup: h.approveChangeProposalGroup,
    rejectChangeProposalGroup: h.rejectChangeProposalGroup,
    listSurveys: h.listSurveys,
    createSurvey: h.createSurvey,
    deleteSurvey: h.deleteSurvey,
    listMarketingSignupForms: h.listMarketingSignupForms,
    getMarketingSignupForm: h.getMarketingSignupForm,
    createMarketingSignupForm: h.createMarketingSignupForm,
    createProduct: h.createProduct,
    createCoupon: h.createCoupon,
    uploadProductImage: h.uploadProductImage,
    updateProduct: h.updateProduct,
    archiveCourse: h.archiveCourse,
    restoreCourse: h.restoreCourse,
    restoreContentVersion: h.restoreContentVersion,
    deleteProductDraft: h.deleteProductDraft,
    listProducts: h.listProducts,
    getProductStock: h.getProductStock,
    getSurfaceAssignments: h.getSurfaceAssignments,
    setSurfaceAssignment: h.setSurfaceAssignment,
    clearSurfaceAssignment: h.clearSurfaceAssignment,
    publicOffer: h.publicOffer,
    publicSurfaces: h.publicSurfaces,
    enableProductStock: h.enableProductStock,
    adjustProductStock: h.adjustProductStock,
    setProductStockThreshold: h.setProductStockThreshold,
    listCourses: h.listCourses,
    listModules: h.listModules,
    listLessons: h.listLessons,
    updateLesson: h.updateLesson,
    listTenantTeam: h.listTenantTeam,
    addTenantAdmin: h.addTenantAdmin,
    removeTenantAdmin: h.removeTenantAdmin,
    listOrganizations: h.listOrganizations,
    addOrganizationMember: h.addOrganizationMember,
    setOrganizationMemberRole: h.setOrganizationMemberRole,
    removeOrganizationMember: h.removeOrganizationMember,
    updateOrganization: h.updateOrganization,
    listOrganizationSecrets: h.listOrganizationSecrets,
    setOrganizationSecret: h.setOrganizationSecret,
    deleteOrganizationSecret: h.deleteOrganizationSecret,
    listOrganizationWorkspaces: h.listOrganizationWorkspaces,
    getWorkspaceConfigSources: h.getWorkspaceConfigSources,
    switchOrganizationWorkspaceShippingSource: h.switchOrganizationWorkspaceShippingSource,
    restoreWorkspaceShippingSource: h.restoreWorkspaceShippingSource,
    unlinkTenantFromOrganization: h.unlinkTenantFromOrganization,
    getTenantSettings: h.getTenantSettings,
    updateTenantSettings: h.updateTenantSettings,
    health: h.health,
    updateCourse: h.updateCourse,
    configureStorage: h.configureStorage,
    requestAccountEmailChange: h.requestAccountEmailChange,
    changeMemberEmail: h.changeMemberEmail,
    transferMemberAccess: h.transferMemberAccess,
    confirmAccountEmailChange: h.confirmAccountEmailChange,
    configureStripe: h.configureStripe,
    getWorkspacePaymentSources: h.getWorkspacePaymentSources,
    probeStripePermissions: h.probeStripePermissions,
    getTenantRouting: h.getTenantRouting,
    getTenantRedirects: h.getTenantRedirects,
    createTenantRedirect: h.createTenantRedirect,
    updateTenantRedirect: h.updateTenantRedirect,
    deleteTenantRedirect: h.deleteTenantRedirect,
    purgePost: h.purgePost,
  }),
}));

vi.mock('#adapters/auth/client-adapter.js', () => ({
  createCliAuthAdapter: () => ({
    changePassword: h.changePassword,
    requestPasswordReset: h.requestPasswordReset,
    signOut: h.signOut,
    signIn: h.signIn,
    verifyTotp: h.verifyTotp,
    verifyBackupCode: h.verifyBackupCode,
  }),
}));

const redirectFixture = {
  id: 'redirect-legacy',
  tenantId: 'tenant-one',
  fromPath: '/legacy/one',
  targetKind: 'course' as const,
  targetId: 'course-js',
  targetPath: '/my/courses/course-js',
  targetAnchor: null,
  permanent: true,
  locked: false,
  hitCount: 0,
  lastHitAt: null,
  origin: 'import' as const,
  createdBy: null,
  createdAt: '1998-08-14T10:00:00.000Z',
};

const shipxOrderView: ShipxOrderView = {
  available: true, reason: null, environment: 'sandbox', service: 'inpost_locker_standard', sendingMethod: 'parcel_locker', parcelTemplate: 'medium', shipment: null,
};

const originalArgv = process.argv;
let logSpy: MockInstance<typeof console.log>;
let errorSpy: MockInstance<typeof console.error>;

const run = async (...args: string[]): Promise<void> => {
  process.argv = ['node', 'together', ...args];
  vi.resetModules();
  await import('./main.js');
};

const soleJson = (): unknown => {
  expect(logSpy).toHaveBeenCalledTimes(1);
  return JSON.parse(String(logSpy.mock.calls[0]?.[0]));
};

beforeEach(() => {
  h.listOrders.mockReset().mockResolvedValue(ok({ orders: [], total: 0, page: 1, pageSize: 20, sources: [] }));
  h.publicCheckoutSessionStatus.mockReset().mockResolvedValue(ok({ status: 'pending' }));
  h.createCheckoutSession.mockReset().mockResolvedValue(ok({ url: 'https://checkout.stripe.test/session' }));
  h.simulatePurchase.mockReset().mockResolvedValue(ok({
    memberId: 'member-1',
    productId: 'product-1',
    alreadyOwned: false,
    subscriptionId: null,
    orderId: 'order-1',
    magicLink: null,
  }));
  h.createCartCheckoutSession.mockReset().mockResolvedValue(ok({ url: 'https://checkout.stripe.test/cart' }));
  h.directSalesLinkCheckout.mockReset().mockResolvedValue(ok({ url: 'https://checkout.stripe.test/session' }));
  h.getSalesLink.mockReset();
  h.updateSalesLink.mockReset().mockResolvedValue(ok({ salesLink: { id: 'link-1' } }));
  h.sendInvoice.mockReset();
  h.updateTenantSettings.mockReset();
  h.getTenantSettings.mockReset();
  h.consumerSalesSummary.mockReset().mockResolvedValue(ok({ totals: { grossCents: 105 } }));
  h.exportConsumerSales.mockReset().mockResolvedValue(ok({ filename: 'consumer-sales.csv', mimeType: 'text/csv', content: 'rate,gross_cents\n5,105' }));
  h.orderVatDecision.mockReset().mockResolvedValue(ok(null));
  h.verifyOrder.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', status: 'paid' } }));
  h.issueOrderLine.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', lines: [{ productId: 'physical', issuedCount: 1 }] } }));
  h.shipOrder.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', fulfilmentStatus: 'shipped', shipment: { carrier: 'inpost', trackingNumber: 'ABCD1234' } } }));
  h.orderRefundPreview.mockReset().mockResolvedValue(ok({
    orderId: 'order-number', refundable: true, blockedReason: null, paidCents: 4099, refundedCents: 0, remainderCents: 4099, currency: 'PLN',
    mode: 'live', remainderSource: 'provider', refundedAmountUnknown: false, grantsAccess: false, returnableStock: [], onPackingList: true, hasShipment: false, hasInvoice: false, cancelsSubscription: false,
    fullRefundOptions: { restockOffered: true, restockDefault: true, removeFromPackingListOffered: true, removeFromPackingListDefault: true },
    waitingRefundId: null,
  }));
  h.createOrderRefund.mockReset().mockResolvedValue(ok({ created: true, refund: { id: 'refund-1', kind: 'amount', status: 'pending', amountCents: 1250, currency: 'PLN', restocked: false, removedFromPackingList: false } }));
  h.shipOrderAnyway.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', fulfilmentStatus: 'to_pack' } }));
  h.getOrder.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', shipping: { phone: null, pickupPoint: { code: 'ABC02M' }, address: { name: 'Original Buyer', line1: 'Street 1', line2: 'Apartment 2', postalCode: '00-001', city: 'City' } } } }));
  h.correctOrderDelivery.mockReset().mockResolvedValue(ok({ order: { id: 'order-number' } }));
  h.correctOrderPersonalization.mockReset().mockResolvedValue(ok({ order: { id: 'order-number' } }));
  h.listPaymentEventRejections.mockReset().mockResolvedValue(ok({ rejections: [] }));
  h.ordersPackingList.mockReset().mockResolvedValue(ok({ filename: 'packing-list-acme.csv', mimeType: 'text/csv; charset=utf-8', content: 'order_number,paid_at' }));
  h.shipxShipment.mockReset().mockResolvedValue(ok(shipxOrderView));
  h.shipmentTrackingHistory.mockReset().mockResolvedValue(ok({ events: [] }));
  h.shipxRefresh.mockReset().mockResolvedValue(ok(shipxOrderView));
  h.shipxCreate.mockReset().mockResolvedValue(ok({ order: { id: 'order-number', fulfilmentStatus: 'to_pack', label: { carrier: 'inpost', trackingNumber: '520000011395200025754311' } }, shipment: { shipxShipmentId: '1001', status: 'confirmed', trackingNumber: '520000011395200025754311' } }));
  h.shipxDiscard.mockReset().mockResolvedValue(ok({ discarded: true }));
  h.shipxLabel.mockReset().mockResolvedValue(ok({ filename: 'inpost-520000011395200025754311.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4') }));
  const unconnected = { organizationId: null, token: null, configured: false };
  h.shipxSettings.mockReset().mockResolvedValue(ok({ source: 'workspace', sender: null, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', sandbox: unconnected, production: unconnected }));
  h.shipxConfigure.mockReset().mockResolvedValue(ok({
    source: 'workspace',
    sender: null,
    lockerSendingMethod: 'parcel_locker',
    courierSendingMethod: 'pop',
    sandbox: unconnected,
    production: { organizationId: { maskedPreview: '••••1234', updatedAt: '2026-11-08T10:00:00.000Z' }, token: { maskedPreview: '••••5678', updatedAt: '2026-11-08T10:00:00.000Z' }, configured: true },
  }));
  h.listSurveys.mockReset().mockResolvedValue(ok({ surveys: [] }));
  h.createSurvey.mockReset();
  h.deleteSurvey.mockReset().mockResolvedValue(ok({ deleted: true }));
  h.listMarketingSignupForms.mockReset().mockResolvedValue(ok({ forms: [] }));
  h.getMarketingSignupForm.mockReset().mockResolvedValue(err(appError('not_found', 'Signup form was not found')));
  h.createMarketingSignupForm.mockReset().mockResolvedValue(ok({ form: { id: 'form-newsletter' } }));
  h.createProduct.mockReset().mockResolvedValue(ok({ product: { id: 'product-1', title: 'Course' } }));
  h.createCoupon.mockReset().mockResolvedValue(ok({ coupon: { id: 'coupon-1', code: 'PERUNIT' } }));
  h.updateProduct.mockReset().mockResolvedValue(ok({ product: { id: 'product-1', title: 'Course' } }));
  h.uploadProductImage.mockReset().mockResolvedValue(ok({ url: '/api/public/assets/product-image/1.png' }));
  h.archiveCourse.mockReset().mockResolvedValue(ok({ course: { id: 'course-1', name: 'Course' } }));
  h.restoreCourse.mockReset().mockResolvedValue(ok({ course: { id: 'course-1', name: 'Course' } }));
  h.restoreContentVersion.mockReset().mockResolvedValue(ok({ restored: { entityKind: 'course', entityId: 'course-1', restoredFromOrdinal: 2 } }));
  h.deleteProductDraft.mockReset().mockResolvedValue(ok({ deleted: true }));
  h.listCourses.mockReset();
  h.listModules.mockReset();
  h.listLessons.mockReset();
  h.updateLesson.mockReset();
  h.loadError = null;
  h.saved = [];
  h.health.mockReset();
  h.updateCourse.mockReset();
  h.health.mockResolvedValue(ok({
    status: 'ok',
    database: 'up',
    version: '0.1.0',
    sha: 'cafe1234',
    environment: 'test',
    production: false,
    commit: 'cafe1234',
    databaseFingerprint: null,
    expectedMigrations: 82,
    appliedMigrations: 82,
    schemaCurrent: true,
    schemaFingerprint: 'c087b16a6bb6',
    schemaFingerprintMatch: true,
    ksefValidator: 'ok',
  }));
  h.configureStorage.mockReset();
  h.configureStorage.mockResolvedValue(ok({
    diagnostic: { code: 'storage.available', message: 'Storage completed the probe.' },
    secret: { key: 's3.configuration', maskedPreview: '••••', updatedAt: '2026-08-03T12:00:00.000Z' },
  }));
  h.requestAccountEmailChange.mockReset();
  h.requestAccountEmailChange.mockResolvedValue(ok({ requested: true }));
  h.changeMemberEmail.mockReset();
  h.changeMemberEmail.mockResolvedValue(ok({ memberId: 'member-a' }));
  h.transferMemberAccess.mockReset();
  h.transferMemberAccess.mockResolvedValue(ok({ fromMemberId: 'member-a', toMemberId: 'member-b', createdMember: false, movedGrants: 2 }));
  h.confirmAccountEmailChange.mockReset();
  h.confirmAccountEmailChange.mockResolvedValue(ok({ changed: true, signInRequired: true }));
  h.signOut.mockReset();
  h.signOut.mockResolvedValue(ok(undefined));
  h.signIn.mockReset();
  h.signIn.mockResolvedValue(ok({ token: 'session-token', twoFactorRedirect: false }));
  h.verifyTotp.mockReset();
  h.verifyTotp.mockResolvedValue(ok({ token: 'two-factor-token', twoFactorRedirect: false }));
  h.verifyBackupCode.mockReset();
  h.verifyBackupCode.mockResolvedValue(ok({ token: 'backup-token', twoFactorRedirect: false }));
  h.changePassword.mockReset();
  h.changePassword.mockResolvedValue(ok(undefined));
  h.requestPasswordReset.mockReset();
  h.requestPasswordReset.mockResolvedValue(ok(undefined));
  h.configureStripe.mockReset();
  h.configureStripe.mockResolvedValue(ok({
    mode: 'test',
    webhookUrl: 'https://app.example.test/base/api/webhooks/stripe/tenant-1',
  }));
  h.getWorkspacePaymentSources.mockReset();
  h.getWorkspacePaymentSources.mockResolvedValue(ok({ organization: null, payments: [] }));
  h.getTenantRedirects.mockReset();
  h.getTenantRedirects.mockResolvedValue(ok({ redirects: [redirectFixture], total: 1 }));
  h.createTenantRedirect.mockReset();
  h.createTenantRedirect.mockResolvedValue(ok({ redirect: redirectFixture }));
  h.updateTenantRedirect.mockReset();
  h.updateTenantRedirect.mockResolvedValue(ok({ redirect: redirectFixture }));
  h.purgePost.mockReset().mockResolvedValue(ok({ id: 'post-1' }));
  h.deleteTenantRedirect.mockReset();
  h.deleteTenantRedirect.mockResolvedValue(ok({ id: redirectFixture.id }));
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

afterAll(() => {
  process.argv = originalArgv;
});

describe('fixed-amount coupon creation CLI', () => {
  it('sends the currency and nested per-unit mode with a one-time default', async () => {
    await run('--tenant', 'studio', '--json', 'coupons', 'create', '--code', 'EACH10', '--kind', 'amount', '--value', '1000', '--currency', 'PLN', '--mode', 'per_unit');
    expect(h.createCoupon).toHaveBeenCalledWith(expect.objectContaining({ code: 'EACH10', kind: 'amount', value: 1000, currency: 'PLN', scope: { kind: 'all', mode: 'per_unit' }, appliesTo: 'one_time' }));
    expect(soleJson()).toMatchObject({ ok: true, data: { coupon: { code: 'PERUNIT' } } });
  });

  it('refuses an unknown coupon mode before sending a request', async () => {
    await run('--json', 'coupons', 'create', '--code', 'EACH10', '--kind', 'amount', '--value', '1000', '--currency', 'PLN', '--mode', 'unknown');
    expect(process.exitCode).toBe(2);
    expect(h.createCoupon).not.toHaveBeenCalled();
  });

  it('keeps an omitted mode absent from the legacy payload', async () => {
    await run('--json', 'coupons', 'create', '--code', 'PERUNIT', '--kind', 'amount', '--value', '1000', '--currency', 'PLN');
    expect(h.createCoupon).toHaveBeenCalledWith(expect.objectContaining({ currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'both' }));
  });
});

describe('checkout session-status CLI', () => {
  it.each(['pending', 'paid'] as const)('prints the %s status envelope for the requested session', async (status) => {
    h.publicCheckoutSessionStatus.mockResolvedValue(ok({ status }));

    await run('--json', 'checkout', 'session-status', '--session-id', 'cs_test_one');

    expect(h.publicCheckoutSessionStatus).toHaveBeenCalledExactlyOnceWith('cs_test_one');
    expect(soleJson()).toEqual({ ok: true, data: { status } });
    expect(process.exitCode).toBe(0);
  });

  it('preserves the validation envelope and exit code for a malformed session', async () => {
    const failure = err(appError('validation', 'Invalid checkout session id'));
    h.publicCheckoutSessionStatus.mockResolvedValue(failure);

    await run('--json', 'checkout', 'session-status', '--session-id', 'invalid');

    expect(h.publicCheckoutSessionStatus).toHaveBeenCalledExactlyOnceWith('invalid');
    expect(soleJson()).toEqual(failure);
    expect(process.exitCode).toBe(2);
  });
});

describe('terms acceptance flag', () => {
  it('starts a checkout session with termsAccepted only when --accept-terms is given', async () => {
    await run('--json', 'checkout', 'session', '--product', 'product-1', '--email', 'buyer@example.test');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({ productId: 'product-1', email: 'buyer@example.test' });

    h.createCheckoutSession.mockClear();
    logSpy.mockClear();
    await run('--json', 'checkout', 'session', '--product', 'product-1', '--email', 'buyer@example.test', '--accept-terms');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({
      productId: 'product-1',
      email: 'buyer@example.test',
      termsAccepted: true,
    });
    expect(soleJson()).toEqual({ ok: true, data: { url: 'https://checkout.stripe.test/session' } });
    expect(process.exitCode).toBe(0);
  });

  it('starts a cart checkout session with termsAccepted only when --accept-terms is given', async () => {
    const paperback = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    await run('--json', 'checkout', 'session', '--line', `${paperback}:2`, '--email', 'buyer@example.test');
    expect(h.createCartCheckoutSession).toHaveBeenCalledExactlyOnceWith({ lines: [{ productId: paperback, quantity: 2 }], email: 'buyer@example.test' });

    h.createCartCheckoutSession.mockClear();
    logSpy.mockClear();
    await run('--json', 'checkout', 'session', '--line', `${paperback}:2`, '--email', 'buyer@example.test', '--accept-terms');
    expect(h.createCartCheckoutSession).toHaveBeenCalledExactlyOnceWith({
      lines: [{ productId: paperback, quantity: 2 }],
      email: 'buyer@example.test',
      termsAccepted: true,
    });
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect(soleJson()).toEqual({ ok: true, data: { url: 'https://checkout.stripe.test/cart' } });
    expect(process.exitCode).toBe(0);
  });

  it.each(['checkout', 'simulate-purchase'])('passes the delivery phone through %s', async (command) => {
    await run('--json', command, ...(command === 'checkout' ? ['session'] : []), '--product', 'product-1', '--email', 'buyer@example.test', '--shipping-rate', 'locker', '--pickup-point', 'ABC01M', '--shipping-phone', '+48 500 000 000');
    expect(command === 'checkout' ? h.createCheckoutSession : h.simulatePurchase).toHaveBeenCalledWith(expect.objectContaining({ shipping: { rateId: 'locker', phone: '+48 500 000 000', pickupPoint: { provider: 'inpost', code: 'ABC01M' } } }));
  });
  it('simulates a purchase with termsAccepted only when --accept-terms is given', async () => {
    await run('--json', 'simulate-purchase', '--product', 'product-1', '--email', 'buyer@example.test');
    expect(h.simulatePurchase).toHaveBeenCalledExactlyOnceWith({ productId: 'product-1', email: 'buyer@example.test' });

    h.simulatePurchase.mockClear();
    logSpy.mockClear();
    await run('--json', 'simulate-purchase', '--product', 'product-1', '--email', 'buyer@example.test', '--accept-terms');
    expect(h.simulatePurchase).toHaveBeenCalledExactlyOnceWith({
      productId: 'product-1',
      email: 'buyer@example.test',
      termsAccepted: true,
    });
    expect(soleJson()).toMatchObject({ ok: true, data: { orderId: 'order-1' } });
    expect(process.exitCode).toBe(0);
  });

  it('passes an explicit currency through single, cart and simulated checkout', async () => {
    await run('--json', 'checkout', 'session', '--product', 'product-1', '--currency', 'EUR');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({ productId: 'product-1', currency: 'EUR' });

    h.createCartCheckoutSession.mockClear();
    const cartProduct = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    await run('--json', 'checkout', 'session', '--line', `${cartProduct}:1`, '--currency', 'USD');
    expect(h.createCartCheckoutSession).toHaveBeenCalledExactlyOnceWith({ lines: [{ productId: cartProduct, quantity: 1 }], currency: 'USD' });

    h.simulatePurchase.mockClear();
    await run('--json', 'simulate-purchase', '--product', 'product-1', '--email', 'buyer@example.test', '--currency', 'EUR');
    expect(h.simulatePurchase).toHaveBeenCalledExactlyOnceWith({ productId: 'product-1', email: 'buyer@example.test', currency: 'EUR' });
  });
});

describe('cart checkout CLI', () => {
  const paperback = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
  const poster = '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c';

  it('posts the cart form built from repeated --line options', async () => {
    await run('--json', 'checkout', 'session', '--line', `${paperback}:2`, '--line', `${poster}:1`, '--shipping-rate', 'courier', '--language', 'en');
    expect(h.createCartCheckoutSession).toHaveBeenCalledExactlyOnceWith({
      lines: [{ productId: paperback, quantity: 2 }, { productId: poster, quantity: 1 }],
      language: 'en',
      shipping: { rateId: 'courier' },
    });
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect(soleJson()).toEqual({ ok: true, data: { url: 'https://checkout.stripe.test/cart' } });
  });

  it('sends --client-reference with both request forms', async () => {
    await run('--json', 'checkout', 'session', '--line', `${paperback}:1`, '--client-reference', 'shop-cart-8812');
    expect(h.createCartCheckoutSession).toHaveBeenCalledExactlyOnceWith({ lines: [{ productId: paperback, quantity: 1 }], clientReference: 'shop-cart-8812' });
    await run('--json', 'checkout', 'session', '--product', paperback, '--client-reference', 'shop-order-17');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({ productId: paperback, clientReference: 'shop-order-17' });
  });

  it('keeps the single-product request of --product unchanged', async () => {
    await run('--json', 'checkout', 'session', '--product', paperback, '--email', 'buyer@example.com');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({ productId: paperback, email: 'buyer@example.com' });
    expect(h.createCartCheckoutSession).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'a line without a quantity', args: ['--line', paperback] },
    { label: 'a zero quantity', args: ['--line', `${paperback}:0`] },
    { label: 'a fractional quantity', args: ['--line', `${paperback}:1.5`] },
    { label: 'a product id that is not a UUID', args: ['--line', 'paperback:2'] },
    { label: 'the same product twice', args: ['--line', `${paperback}:1`, '--line', `${paperback}:2`] },
    { label: '--line together with --product', args: ['--line', `${paperback}:1`, '--product', poster] },
    { label: 'neither --line nor --product', args: [] },
  ])('rejects $label before calling the API', async ({ args }) => {
    await run('--json', 'checkout', 'session', ...args);
    expect(h.createCartCheckoutSession).not.toHaveBeenCalled();
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });
});

describe('sales-link checkout CLI', () => {
  it.each([{ options: [] }, { options: ['--mode', 'live'] }])('starts live checkout with options $options', async ({ options }) => {
    await run('--json', 'sales-link', 'checkout', 'offer-one', ...options);
    expect(h.directSalesLinkCheckout).toHaveBeenCalledExactlyOnceWith({ slug: 'offer-one' });
    expect(soleJson()).toEqual({ ok: true, data: { url: 'https://checkout.stripe.test/session' } });
    expect(process.exitCode).toBe(0);
  });

  it('rejects test mode before starting checkout', async () => {
    await run('--json', 'sales-link', 'checkout', 'offer-one', '--mode', 'test');
    expect(h.directSalesLinkCheckout).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });
});

it.each([
  {},
  { variantGroup: 'volumes', variantLabel: 'Volume 1', coverUrl: 'https://images.example.test/volume-1.png' },
  { variantGroup: null, variantLabel: null, coverUrl: null },
])('updates a sales link with a cancel return address and optional variant metadata from JSON: %j', async (presentation) => {
  const input = {
    id: 'link-1', expectedRevision: 1, slug: 'offer-one', title: 'Offer',
    heading: 'One offer', description: '', productIds: ['product-1'], active: false,
    listed: false, validFrom: null, validTo: null,
    cancelReturnUrl: 'https://sales.example.test/offer#details', ...presentation,
  };
  await run('--json', 'sales-link', 'update', 'link-1', '--input', JSON.stringify(input));
  expect(h.updateSalesLink).toHaveBeenCalledExactlyOnceWith(input);
  expect(soleJson()).toEqual({ ok: true, data: { salesLink: { id: 'link-1' } } });
  expect(process.exitCode).toBe(0);
});

it.each([['activate', true], ['deactivate', false]] as const)('%s resends every editable field of the stored sales link', async (command, active) => {
  const editable = {
    id: 'link-1', slug: 'offer-one', title: 'Offer', heading: 'One offer', description: '<p>Two products</p>',
    productIds: ['product-1', 'product-2'], listed: true, validFrom: '2026-11-01T10:00:00.000Z', validTo: '2026-12-01T10:00:00.000Z',
    cancelReturnUrl: 'https://example.com/offer',
    variantGroup: 'volumes', variantLabel: 'Volume 1', coverUrl: '/api/public/assets/product-cover/volume-1.png',
  };
  h.getSalesLink.mockResolvedValue(ok({ salesLink: {
    ...editable, active: !active, tenantId: 't1', revision: 4, createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-02T10:00:00.000Z',
  } }));
  await run('--json', 'sales-link', command, 'link-1');
  const expected = { ...editable, expectedRevision: 4, active };
  expect(h.updateSalesLink).toHaveBeenCalledExactlyOnceWith(expected);
  expect(Object.keys(salesLinkUpdateSchema.innerType().shape).sort()).toEqual(Object.keys(expected).sort());
});

describe('one-envelope discipline', () => {
  it('emits one validation envelope for an unknown command', async () => {
    await run('--json', 'bogus-command');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('emits one internal envelope for a fatal config error', async () => {
    h.loadError = new Error('together: invalid ~/.config/together/config.json: malformed JSON');

    await run('--json', 'health');

    expect(h.health).not.toHaveBeenCalled();
    expect(soleJson()).toEqual({
      ok: false,
      error: {
        code: 'internal',
        message: 'together: invalid ~/.config/together/config.json: malformed JSON',
      },
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(10);
  });

  it('validates global options before constructing transport', async () => {
    await run('--json', '--api-url', 'not-a-url', 'health');

    expect(h.health).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });
});

describe('version identity', () => {
  it('emits the manifest version without calling health', async () => {
    await run('--json', 'version');

    expect(soleJson()).toEqual({
      ok: true,
      data: { name: 'together', version: pkg.version },
    });
    expect(h.health).not.toHaveBeenCalled();
  });

  it('prints the manifest version for the version command without calling health', async () => {
    await run('version');

    expect(logSpy).toHaveBeenCalledExactlyOnceWith(pkg.version);
    expect(h.health).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('prints the manifest version for --version without calling health', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await run('--version');

    expect(stdoutSpy).toHaveBeenCalledWith(`${pkg.version}\n`);
    expect(h.health).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('emits the manifest version envelope for --json --version without calling health', async () => {
    await run('--json', '--version');

    expect(soleJson()).toEqual({
      ok: true,
      data: { name: 'together', version: pkg.version },
    });
    expect(h.health).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });
});

describe('origin profiles', () => {
  it('lists origins without exposing token values', async () => {
    await run('--json', 'origin', 'list');

    const output = soleJson();
    expect(output).toMatchObject({
      ok: true,
      data: {
        origins: [
          { origin: 'https://one.example', current: true, hasToken: true, tenant: 'one' },
          { origin: 'https://two.example', current: false, hasToken: false, tenant: null },
        ],
      },
    });
    expect(JSON.stringify(output)).not.toContain('secret-one');
  });

  it('selects a canonical origin without a network call', async () => {
    await run('origin', 'use', 'HTTPS://TWO.example:443/path');

    expect(h.health).not.toHaveBeenCalled();
    expect(h.saved.at(-1)?.currentOrigin).toBe('https://two.example');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('active origin: https://two.example');
  });

  it('revokes the server session before clearing the active token', async () => {
    await run('logout');

    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(h.saved.at(-1)?.profiles['https://one.example']).toEqual({
      token: null,
      tenant: 'one',
    });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('signed out');
  });

  it('preserves a failed sign-out result while clearing the local token', async () => {
    h.signOut.mockResolvedValue(err(appError('internal', 'sign-out failed')));

    await run('--json', 'logout');

    expect(soleJson()).toMatchObject({
      ok: false,
      error: { code: 'internal', message: 'sign-out failed' },
    });
    expect(h.saved.at(-1)?.profiles['https://one.example']?.token).toBeNull();
    expect(process.exitCode).toBe(10);
  });
});

describe('storage configure', () => {
  it('sends the whole connection to the probing endpoint and prints its diagnostic', async () => {
    await run(
      'storage',
      'configure',
      '--provider',
      'minio',
      '--endpoint',
      'http://localhost:9000',
      '--region',
      'us-east-1',
      '--bucket',
      'studio-files',
      '--access-key-id',
      'minio-access',
      '--secret-access-key',
      'minio-secret',
    );

    expect(h.configureStorage).toHaveBeenCalledExactlyOnceWith({
      provider: 'minio',
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'studio-files',
      accessKeyId: 'minio-access',
      secretAccessKey: 'minio-secret',
    });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('Storage completed the probe.');
    expect(process.exitCode).toBe(0);
  });

  it('rejects an unknown provider before calling the API', async () => {
    await run(
      'storage',
      'configure',
      '--provider',
      'dropbox',
      '--endpoint',
      'http://localhost:9000',
      '--region',
      'us-east-1',
      '--bucket',
      'studio-files',
      '--access-key-id',
      'minio-access',
      '--secret-access-key',
      'minio-secret',
    );

    expect(h.configureStorage).not.toHaveBeenCalled();
    expect(process.exitCode).not.toBe(0);
  });
});

describe('change-password', () => {
  it('emits the documented JSON result without exposing transport state', async () => {
    await run(
      '--json',
      'change-password',
      '--current-password',
      OLD_PASSWORD,
      '--new-password',
      NEW_PASSWORD,
      '--sign-out-other-sessions',
    );

    expect(h.changePassword).toHaveBeenCalledExactlyOnceWith({
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      revokeOtherSessions: true,
    });
    const output = soleJson();
    expect(output).toEqual({
      ok: true,
      data: { changed: true, revokedOtherSessions: true },
    });
    expect(JSON.stringify(output)).not.toContain('secret-one');
    expect(process.exitCode).toBe(0);
  });

  it('returns exit 2 when the current password is rejected', async () => {
    h.changePassword.mockResolvedValue(err(appError('validation', 'Invalid password')));

    await run(
      '--json',
      'change-password',
      '--current-password',
      'wrong-password',
      '--new-password',
      NEW_PASSWORD,
    );

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });

  it('returns exit 3 when there is no authenticated session', async () => {
    h.changePassword.mockResolvedValue(err(appError('unauthorized', 'Authentication required')));

    await run(
      '--json',
      'change-password',
      '--current-password',
      OLD_PASSWORD,
      '--new-password',
      NEW_PASSWORD,
    );

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(process.exitCode).toBe(3);
  });

  it('rejects a new password below the shared minimum before calling the adapter', async () => {
    await run(
      '--json',
      'change-password',
      '--current-password',
      OLD_PASSWORD,
      '--new-password',
      'short',
    );

    expect(h.changePassword).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });
});

describe('change-email', () => {
  it('sends the new address with the current password and prints the neutral result', async () => {
    await run('--json', 'change-email', '--new-email', 'next@example.test', '--current-password', OLD_PASSWORD);

    expect(h.requestAccountEmailChange).toHaveBeenCalledExactlyOnceWith({ newEmail: 'next@example.test', password: OLD_PASSWORD });
    const output = soleJson();
    expect(output).toEqual({ ok: true, data: { requested: true } });
    expect(JSON.stringify(output)).not.toContain(OLD_PASSWORD);
    expect(process.exitCode).toBe(0);
  });

  it('maps a rejected current password to the invalid credentials exit code', async () => {
    h.requestAccountEmailChange.mockResolvedValue(err(appError('invalid_credentials', 'The password is incorrect')));

    await run('--json', 'change-email', '--new-email', 'next@example.test', '--current-password', 'wrong-password');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'invalid_credentials' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.invalid_credentials);
  });
});

describe('member change-email and transfer-access', () => {
  it('changes the member address with the reason and prints the member id', async () => {
    await run('member', 'change-email', '--member', 'member-a', '--email', 'next@example.test', '--reason', 'Typo in the address');

    expect(h.changeMemberEmail).toHaveBeenCalledExactlyOnceWith({ memberId: 'member-a', email: 'next@example.test', reason: 'Typo in the address' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('changed the email of member member-a');
    expect(process.exitCode).toBe(0);
  });

  it('transfers access without a reason and reports the moved grants', async () => {
    await run('--json', 'member', 'transfer-access', '--member', 'member-a', '--email', 'next@example.test');

    expect(h.transferMemberAccess).toHaveBeenCalledExactlyOnceWith({ memberId: 'member-a', email: 'next@example.test' });
    expect(soleJson()).toEqual({ ok: true, data: { fromMemberId: 'member-a', toMemberId: 'member-b', createdMember: false, movedGrants: 2 } });
  });

  it('keeps the refusal reason of a taken address in the envelope', async () => {
    h.changeMemberEmail.mockResolvedValue(err(appError('member_email_exists', 'A member with this email already exists in this tenant')));

    await run('--json', 'member', 'change-email', '--member', 'member-a', '--email', 'taken@example.test');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'member_email_exists' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.member_email_exists);
  });

  it('keeps the refusal reason of a receiving member that already holds the access', async () => {
    h.transferMemberAccess.mockResolvedValue(err(appError('conflict', 'The receiving member already holds access to a moved product', { reason: 'recipient_access' })));

    await run('--json', 'member', 'transfer-access', '--member', 'member-a', '--email', 'holder@example.test');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'recipient_access' } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });
});

describe('confirm-email-change', () => {
  it('confirms with the token and tells the caller to sign in again', async () => {
    await run('confirm-email-change', '--token', 'opaque-token');

    expect(h.confirmAccountEmailChange).toHaveBeenCalledExactlyOnceWith({ token: 'opaque-token' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('address changed; sign in again with the new address');
    expect(process.exitCode).toBe(0);
  });

  it('reports a used or expired link with the not found exit code', async () => {
    h.confirmAccountEmailChange.mockResolvedValue(err(appError('not_found', 'This confirmation link has expired', { reason: 'expired' })));

    await run('--json', 'confirm-email-change', '--token', 'opaque-token');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'expired' } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.not_found);
  });
});

describe('request-password-reset', () => {
  it('derives redirectTo from the API URL origin', async () => {
    await run(
      '--json',
      '--api-url',
      'https://studio.example/api-prefix',
      'request-password-reset',
      '--email',
      'member@example.com',
      '--language',
      'en',
    );

    expect(h.requestPasswordReset).toHaveBeenCalledExactlyOnceWith({
      email: 'member@example.com',
      redirectTo: 'https://studio.example/reset-password',
      language: 'en',
    });
    expect(soleJson()).toEqual({ ok: true });
    expect(process.exitCode).toBe(0);
  });
});

describe('login two-factor challenge', () => {
  it('completes a password challenge with a TOTP code before storing the session', async () => {
    h.signIn.mockResolvedValue(ok({ token: null, twoFactorRedirect: true }));

    await run(
      'login',
      '--email',
      'member@example.com',
      '--password',
      'secret12',
      '--totp-code',
      '123456',
    );

    expect(h.verifyTotp).toHaveBeenCalledExactlyOnceWith('123456');
    expect(h.saved.at(-1)?.profiles['https://one.example']?.token).toBe('two-factor-token');
  });

  it('supports a backup code and refuses to persist the provisional result', async () => {
    h.signIn.mockResolvedValue(ok({ token: null, twoFactorRedirect: true }));

    await run(
      'login',
      '--email',
      'member@example.com',
      '--password',
      'secret12',
      '--backup-code',
      'backup-once',
    );

    expect(h.verifyBackupCode).toHaveBeenCalledExactlyOnceWith('backup-once');
    expect(h.saved.at(-1)?.profiles['https://one.example']?.token).toBe('backup-token');
  });

  it('requires a second-factor option when the provider returns a challenge', async () => {
    h.signIn.mockResolvedValue(ok({ token: null, twoFactorRedirect: true }));

    await run(
      '--json',
      'login',
      '--email',
      'member@example.com',
      '--password',
      'secret12',
    );

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.saved).toHaveLength(0);
  });
});

describe('stripe configure', () => {
  it('registers the webhook through the same API used by the integrations panel', async () => {
    h.configureStripe.mockResolvedValue(ok({
      mode: 'live',
      webhookUrl: 'https://app.example.test/base/api/webhooks/stripe/tenant-1',
    }));

    await run('stripe', 'configure', 'rk_live_private');

    expect(h.configureStripe).toHaveBeenCalledExactlyOnceWith({ restrictedKey: 'rk_live_private' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(
      'configured Stripe in live mode\nwebhook https://app.example.test/base/api/webhooks/stripe/tenant-1',
    );
  });
});

describe('redirect commands', () => {
  it('emits one list envelope carrying the page total', async () => {
    await run('--json', 'redirect', 'list', '--search', 'legacy', '--limit', '2', '--offset', '4');

    expect(h.getTenantRedirects).toHaveBeenCalledExactlyOnceWith({
      search: 'legacy',
      limit: 2,
      offset: 4,
    });
    expect(soleJson()).toMatchObject({
      ok: true,
      data: { total: 1, redirects: [{ fromPath: '/legacy/one', origin: 'import' }] },
    });
  });

  it('sends a lesson target and defaults to a permanent redirect', async () => {
    await run('redirect', 'create', '--from', '/legacy/one', '--course', 'course-js', '--lesson', 'lesson-1');

    expect(h.createTenantRedirect).toHaveBeenCalledExactlyOnceWith({
      fromPath: '/legacy/one',
      target: { kind: 'lesson', courseId: 'course-js', lessonId: 'lesson-1' },
      permanent: true,
      locked: false,
    });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith(
      'created redirect /legacy/one -> /my/courses/course-js (redirect-legacy)',
    );
  });

  it('sends a path target as temporary when asked', async () => {
    await run('--json', 'redirect', 'create', '--from', '/legacy/two', '--path', '/my', '--temporary');

    expect(h.createTenantRedirect).toHaveBeenCalledExactlyOnceWith({
      fromPath: '/legacy/two',
      target: { kind: 'path', path: '/my' },
      permanent: false,
      locked: false,
    });
    expect(soleJson()).toMatchObject({ ok: true, data: { redirect: { id: 'redirect-legacy' } } });
  });

  it('retargets a locked redirect to a lesson anchor', async () => {
    await run(
      '--json', 'redirect', 'update', 'redirect-legacy',
      '--course', 'course-js', '--lesson', 'lesson-1', '--anchor', 'wiring', '--permanent', '--locked',
    );

    expect(h.updateTenantRedirect).toHaveBeenCalledExactlyOnceWith({
      id: 'redirect-legacy',
      target: {
        kind: 'lesson',
        courseId: 'course-js',
        lessonId: 'lesson-1',
        anchor: 'wiring',
      },
      permanent: true,
      locked: true,
    });
    expect(soleJson()).toMatchObject({ ok: true, data: { redirect: { id: 'redirect-legacy' } } });
  });

  it('requires an explicit redirect status when updating a target', async () => {
    await run('--json', 'redirect', 'update', 'redirect-legacy', '--path', '/my', '--locked');

    expect(h.updateTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects both redirect status flags on update', async () => {
    await run(
      '--json', 'redirect', 'update', 'redirect-legacy', '--path', '/my',
      '--permanent', '--temporary', '--locked',
    );

    expect(h.updateTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects both redirect lock flags on update', async () => {
    await run(
      '--json', 'redirect', 'update', 'redirect-legacy', '--path', '/my',
      '--temporary', '--locked', '--unlocked',
    );

    expect(h.updateTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('emits one validation envelope when no target is given', async () => {
    await run('--json', 'redirect', 'create', '--from', '/legacy/three');

    expect(h.createTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });

  it('emits one validation envelope for a lesson without its course', async () => {
    await run('--json', 'redirect', 'create', '--from', '/legacy/four', '--lesson', 'lesson-1');

    expect(h.createTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('emits one validation envelope when a path and a course target are combined', async () => {
    await run(
      '--json', 'redirect', 'create',
      '--from', '/legacy/five', '--path', '/offer', '--course', 'course-js',
    );

    expect(h.createTenantRedirect).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('emits one delete envelope', async () => {
    await run('--json', 'redirect', 'delete', 'redirect-legacy');

    expect(h.deleteTenantRedirect).toHaveBeenCalledExactlyOnceWith({ id: 'redirect-legacy' });
    expect(soleJson()).toEqual({ ok: true, data: { id: 'redirect-legacy' } });
  });

  it('reports an upstream conflict with the taxonomy exit code', async () => {
    h.createTenantRedirect.mockResolvedValue(err(appError('conflict', 'Another redirect already answers "/legacy/one"')));

    await run('--json', 'redirect', 'create', '--from', '/legacy/one', '--path', '/my');

    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(process.exitCode).toBe(6);
  });
});

describe('domain show', () => {
  const routing = {
    tenantHost: 'workspace.example.org',
    customDomainTarget: 'routing.example.org',
    apexDomainsSupported: false,
    canAddCustomDomain: true,
    customDomains: [{
      domain: 'courses.example.org', verified: false, status: 'pending-dns',
      lastCheckedAt: null, lastError: null,
      records: [
        { type: 'CNAME', name: 'courses.example.org', value: 'routing.example.org', purpose: 'routing', status: 'pending' },
        { type: 'TXT', name: '_vercel.courses.example.org', value: 'challenge', purpose: 'ownership', status: 'verified' },
      ],
    }],
  };

  it('preserves records and statuses in the JSON envelope', async () => {
    h.getTenantRouting.mockResolvedValue(ok({ routing }));
    await run('--json', 'domain', 'show');
    expect(soleJson()).toEqual({ ok: true, data: { routing } });
  });

  it('prints reservation deadlines and recovery for expired names', async () => {
    h.getTenantRouting.mockResolvedValue(ok({ routing: {
      ...routing,
      customDomains: routing.customDomains.map((entry) => ({ ...entry, heldUntil: '2026-09-15T00:00:00.000Z' })),
      expiredCustomDomains: ['expired.example.net'],
    } }));
    await run('domain', 'show');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Held until: 2026-09-15T00:00:00.000Z'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Expired: expired.example.net — ownership was not verified; add it again for a new check.'));
  });

  it('prints every record and its status', async () => {
    h.getTenantRouting.mockResolvedValue(ok({ routing }));
    await run('domain', 'show');
    expect(logSpy).toHaveBeenCalledWith([
      'workspace.example.org',
      'courses.example.org\tpending-dns',
      'CNAME\tcourses.example.org\trouting.example.org\tpending',
      'TXT\t_vercel.courses.example.org\tchallenge\tverified',
    ].join('\n'));
  });
});

describe('course sales URL commands', () => {
  it('includes the sales URL in course show', async () => {
    const course = { id: 'course-1', name: 'Course', description: 'Learn the basics', salesUrl: 'https://courses.example.org/offer' };
    h.listCourses.mockResolvedValue(ok({ courses: [course] }));
    await run('--json', 'course', 'show', 'course-1');
    expect(soleJson()).toEqual({ ok: true, data: { course } });
  });

  it.each([
    ['https://courses.example.org/offer', 'https://courses.example.org/offer'],
    ['', null],
  ])('updates or clears the sales URL using %s', async (input, salesUrl) => {
    h.updateCourse.mockResolvedValue(ok({ course: { id: 'course-1', name: 'Course', salesUrl } }));
    await run('--json', 'course', 'update', 'course-1', '--sales-url', input ?? '');
    expect(h.updateCourse).toHaveBeenCalledExactlyOnceWith({ id: 'course-1', salesUrl });
    expect(soleJson()).toMatchObject({ ok: true, data: { course: { salesUrl } } });
  });

  it('rejects a non-HTTPS sales URL before calling the API', async () => {
    await run('--json', 'course', 'update', 'course-1', '--sales-url', 'http://courses.example.org/offer');
    expect(h.updateCourse).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('lesson preview commands', () => {
  const previewLesson = (id: string, isPreview = false) => ({
    id, name: `Lesson ${id}`, isPreview, contents: [],
  });
  const previewModule = (id: string, chapters: string[][], courseIds = ['course-1']) => ({
    id, name: `Module ${id}`, courseIds, createdAt: '2026-09-01T00:00:00.000Z',
    chapters: chapters.map((ids, index) => ({ id: `chapter-${index}`, name: `Chapter ${index}`,
      contents: ids.map((lessonId) => ({ id: lessonId, name: lessonId, lessonId })),
    })),
  });
  const select = (...args: string[]) => run('--json', 'lesson', 'preview', 'set', '--course', 'course-1', ...args);

  beforeEach(() => {
    h.listCourses.mockResolvedValue(ok({ courses: [{ id: 'course-1', moduleOrder: ['module-2', 'module-1'] }] }));
    h.listModules.mockResolvedValue(ok({ modules: [
      previewModule('module-1', [[], ['one', 'two'], ['three']]),
      previewModule('module-2', [['two', 'four', 'two']]),
      previewModule('empty', [[]]),
      previewModule('unrelated', [['outside']], ['course-2']),
    ] }));
    h.listLessons.mockResolvedValue(ok({ lessons: [
      previewLesson('one'), previewLesson('two', true), previewLesson('three', true),
      previewLesson('four'), previewLesson('outside', true),
    ] }));
    h.updateLesson.mockImplementation((input: { id: string; isPreview?: boolean }) =>
      Promise.resolve(ok({ lesson: previewLesson(input.id, input.isPreview) })));
  });

  it.each([
    { flags: ['--preview'], payload: { id: 'one', isPreview: false }, expected: { id: 'one', isPreview: true } },
    { flags: ['--no-preview'], payload: { id: 'one', isPreview: true }, expected: { id: 'one', isPreview: false } },
    { flags: [], payload: { id: 'one', name: 'Renamed' }, expected: { id: 'one', name: 'Renamed' } },
    { flags: [], payload: { id: 'one', isPreview: true }, expected: { id: 'one', isPreview: true } },
  ])('updates a lesson with $flags and preserves omitted preview state', async ({ flags, payload, expected }) => {
    await run('--json', 'lesson', 'update', '--data', JSON.stringify(payload), ...flags);
    expect(h.updateLesson).toHaveBeenCalledExactlyOnceWith(expected);
    expect(soleJson()).toMatchObject({ ok: true, data: { lesson: { id: 'one' } } });
    expect(process.exitCode).toBe(0);
  });

  it('rejects an invalid update before calling the client', async () => {
    await run('--json', 'lesson', 'update', '--data', '{}', '--preview');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.updateLesson).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('preserves update error taxonomy', async () => {
    h.updateLesson.mockResolvedValue(err(appError('forbidden', 'Staff only')));
    await run('--json', 'lesson', 'update', '--data', '{"id":"one"}', '--preview');
    expect(soleJson()).toEqual({ ok: false, error: { code: 'forbidden', message: 'Staff only' } });
    expect(process.exitCode).toBe(4);
  });

  it('selects the first lesson across chapters per module and disables other previews', async () => {
    await select('--first-per-module');
    expect(h.updateLesson.mock.calls).toEqual([[{ id: 'one', isPreview: true }], [{ id: 'three', isPreview: false }]]);
    expect(soleJson()).toMatchObject({ ok: true, data: {
      changedLessonCount: 2, updatedLessonIds: ['one', 'three'],
      lessons: [
        { moduleId: 'module-2', lessonId: 'two', isPreview: true },
        { moduleId: 'module-2', lessonId: 'four', isPreview: false },
        { moduleId: 'module-1', lessonId: 'one', isPreview: true },
        { moduleId: 'module-1', lessonId: 'two', isPreview: true },
        { moduleId: 'module-1', lessonId: 'three', isPreview: false },
      ],
    } });
  });

  it('replaces the selection with trimmed and deduplicated explicit IDs', async () => {
    await select('--lessons', ' four, four ');
    expect(h.updateLesson.mock.calls).toEqual([
      [{ id: 'two', isPreview: false }], [{ id: 'four', isPreview: true }], [{ id: 'three', isPreview: false }],
    ]);
    expect(soleJson()).toMatchObject({ ok: true, data: { changedLessonCount: 3 } });
  });

  it.each([
    { mode: '--all', updates: [{ id: 'four', isPreview: true }, { id: 'one', isPreview: true }] },
    { mode: '--none', updates: [{ id: 'two', isPreview: false }, { id: 'three', isPreview: false }] },
  ])('applies $mode once per changed lesson', async ({ mode, updates }) => {
    await select(mode);
    expect(h.updateLesson.mock.calls).toEqual(updates.map((update) => [update]));
    expect(soleJson()).toMatchObject({ ok: true, data: { changedLessonCount: 2 } });
  });

  it('does not write during a dry run and emits one JSON plan', async () => {
    await select('--all', '--dry-run');
    expect(h.updateLesson).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: true, data: { dryRun: true, changedLessonCount: 2, updatedLessonIds: [] } });
  });

  it('prints the human table before writing', async () => {
    h.updateLesson.mockImplementation((input: { id: string; isPreview?: boolean }) => {
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Module\tLesson\tCurrent -> new'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Lesson four (four)\tfalse -> true'));
      return Promise.resolve(ok({ lesson: previewLesson(input.id, input.isPreview) }));
    });
    await run('lesson', 'preview', 'set', '--course', 'course-1', '--all');
    expect(logSpy).toHaveBeenLastCalledWith('updated 2 lesson(s)');
    expect(h.updateLesson).toHaveBeenCalledTimes(2);
  });

  it('is idempotent when the command is repeated', async () => {
    const lessons = [previewLesson('one'), previewLesson('two'), previewLesson('three'), previewLesson('four')];
    h.listLessons.mockResolvedValue(ok({ lessons }));
    h.updateLesson.mockImplementation((input: { id: string; isPreview?: boolean }) => {
      const lesson = lessons.find((item) => item.id === input.id);
      if (lesson === undefined) throw new Error('Unexpected lesson');
      lesson.isPreview = input.isPreview ?? false;
      return Promise.resolve(ok({ lesson }));
    });
    await select('--all');
    expect(h.updateLesson).toHaveBeenCalledTimes(4);
    h.updateLesson.mockClear();
    logSpy.mockClear();
    await select('--all');
    expect(h.updateLesson).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: true, data: { changedLessonCount: 0, updatedLessonIds: [] } });
  });

  it.each([[], ['--all', '--none'], ['--first-per-module', '--lessons', 'one'], ['--lessons', 'one,,two']])(
    'rejects invalid selection %j before fetching', async (...args) => {
      await select(...args);
      expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(h.listCourses).not.toHaveBeenCalled();
      expect(h.updateLesson).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
    },
  );

  it('rejects an ID outside the course before making changes', async () => {
    await select('--lessons', 'one,outside');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('outside') } });
    expect(h.updateLesson).not.toHaveBeenCalled();
  });

  it('rejects broken lesson references before making changes', async () => {
    h.listLessons.mockResolvedValue(ok({ lessons: [] }));
    await select('--all');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.updateLesson).not.toHaveBeenCalled();
  });

  it('handles empty courses without writes', async () => {
    h.listModules.mockResolvedValue(ok({ modules: [] }));
    await select('--first-per-module');
    expect(soleJson()).toMatchObject({ ok: true, data: { lessons: [], changedLessonCount: 0 } });
    expect(h.updateLesson).not.toHaveBeenCalled();
  });

  it('reports a missing course', async () => {
    h.listCourses.mockResolvedValue(ok({ courses: [] }));
    await select('--none');
    expect(soleJson()).toEqual({ ok: false, error: { code: 'not_found', message: 'Course not found' } });
    expect(process.exitCode).toBe(5);
    expect(h.listModules).not.toHaveBeenCalled();
  });

  it.each(['listCourses', 'listModules', 'listLessons'] as const)('propagates %s failures without writes', async (method) => {
    h[method].mockResolvedValue(err(appError('unauthorized', 'Sign in')));
    await select('--all');
    expect(soleJson()).toEqual({ ok: false, error: { code: 'unauthorized', message: 'Sign in' } });
    expect(process.exitCode).toBe(3);
    expect(h.updateLesson).not.toHaveBeenCalled();
  });

  it('stops after a write failure and reports completed updates in one error envelope', async () => {
    h.updateLesson.mockResolvedValueOnce(ok({ lesson: previewLesson('two') }))
      .mockResolvedValueOnce(err(appError('conflict', 'Concurrent update')));
    await select('--lessons', 'four');
    expect(h.updateLesson).toHaveBeenCalledTimes(2);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict',
      details: { failedLessonId: 'four', updatedLessonIds: ['two'] },
    } });
    expect(process.exitCode).toBe(6);
  });
});

describe('tenant organization unlink', () => {
  it('unlinks the active tenant', async () => {
    h.unlinkTenantFromOrganization.mockReset().mockResolvedValue(ok({
      workspace: { id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }, changed: true,
    }));
    await run('tenant', 'organization', 'unlink');
    expect(h.unlinkTenantFromOrganization).toHaveBeenCalledExactlyOnceWith();
    expect(logSpy).toHaveBeenCalledWith('unlinked: Acme (acme)');
  });

  it('reports a refusal with the forbidden exit code', async () => {
    h.unlinkTenantFromOrganization.mockReset().mockResolvedValue(err(appError('forbidden', 'Direct owner required')));
    await run('--json', 'tenant', 'organization', 'unlink');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });
});

describe('tenant accent settings', () => {
  it('returns the forbidden exit code when a member reads staff settings', async () => {
    h.getTenantSettings.mockResolvedValue(err(appError('forbidden', 'Staff role is required')));
    await run('--json', 'tenant', 'settings');
    expect(h.getTenantSettings).toHaveBeenCalledExactlyOnceWith();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });

  it('sends both accents and clears only the light override', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { accentColor: '#F5C842', accentLight: '#786000' } }));
    await run('--json', 'tenant', 'settings-set', '--accent-color', '#F5C842', '--accent-light', '#786000');
    expect(h.updateTenantSettings).toHaveBeenLastCalledWith({ accentColor: '#F5C842', accentLight: '#786000' });
    await run('--json', 'tenant', 'settings-set', '--clear-accent-light');
    expect(h.updateTenantSettings).toHaveBeenLastCalledWith({ accentLight: null });
  });

  it('shows both accents in settings output', async () => {
    h.getTenantSettings.mockResolvedValue(ok({ settings: { accentColor: '#F5C842', accentLight: '#786000' } }));
    await run('tenant', 'settings');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('dark accent: #F5C842'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('light accent: #786000'));
  });
});


it('passes visibility through product create and update', async () => {
  await run('--json', 'product', 'create', '--title', 'Course', '--price-cents', '0', '--visibility', 'unlisted');
  expect(h.createProduct).toHaveBeenCalledWith(expect.objectContaining({ priceCents: 0, visibility: 'unlisted' }));
  await run('--json', 'product', 'update', 'product-1', '--visibility', 'listed');
  expect(h.updateProduct).toHaveBeenCalledWith({ id: 'product-1', visibility: 'listed' });
});

it('passes the sales channel through product create and update and names a limited product in text output', async () => {
  const limited = { id: 'product-1', title: 'Course', salesChannel: 'sales_links_only' };
  h.createProduct.mockResolvedValue(ok({ product: limited }));
  h.updateProduct.mockResolvedValue(ok({ product: { ...limited, salesChannel: 'any' } }));
  await run('product', 'create', '--title', 'Course', '--price-cents', '0', '--sales-channel', 'sales_links_only');
  expect(h.createProduct).toHaveBeenCalledWith(expect.objectContaining({ salesChannel: 'sales_links_only' }));
  expect(logSpy).toHaveBeenCalledWith('created: Course  [sales links only] (product-)');
  await run('product', 'update', 'product-1', '--sales-channel', 'any');
  expect(h.updateProduct).toHaveBeenCalledWith({ id: 'product-1', salesChannel: 'any' });
  expect(logSpy).toHaveBeenCalledWith('updated: Course (product-)');
});

it('rejects an unknown sales channel before invoking the product client', async () => {
  await run('--json', 'product', 'update', 'product-1', '--sales-channel', 'links');
  expect(h.updateProduct).not.toHaveBeenCalled();
});

it('rejects invalid visibility before invoking the product client', async () => {
  await run('--json', 'product', 'update', 'product-1', '--visibility', 'private');
  expect(h.updateProduct).not.toHaveBeenCalled();
});

describe('post purge', () => {
  it('emits one purge envelope', async () => {
    await run('--json', 'post', 'purge', '--id', 'post-1');
    expect(h.purgePost).toHaveBeenCalledExactlyOnceWith({ id: 'post-1' });
    expect(soleJson()).toEqual({ ok: true, data: { id: 'post-1' } });
    expect(process.exitCode).toBe(0);
  });

  it('maps author denial to the forbidden exit code', async () => {
    h.purgePost.mockResolvedValue(err(appError('forbidden', 'Staff only')));
    await run('--json', 'post', 'purge', '--id', 'post-1');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });

  it('requires a post id', async () => {
    await run('--json', 'post', 'purge');
    expect(h.purgePost).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});


describe('sign-in client CLI commands', () => {
  it('creates a dormant sign-in client with repeated return addresses and prints the secret once', async () => {
    const client = { id: 'client-1', name: 'External application', credentialVersion: 1 };
    const redirectUris = ['https://callback.example.test/return', 'https://callback.example.test/alternate'];
    h.createSignInClient.mockReset().mockResolvedValue(ok({ client, secret: 'new-client-test-secret' }));
    await run('sign-in-clients', 'create', client.name, '--redirect-uri', redirectUris[0] ?? '', '--redirect-uri', redirectUris[1] ?? '');
    expect(h.createSignInClient).toHaveBeenCalledExactlyOnceWith({ name: client.name, redirectUris });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('created sign-in client External application (client-1)\nsecret (shown once): new-client-test-secret');
  });
  it('rotates a sign-in client secret only with an expected integer version', async () => {
    const client = { id: 'client-1', credentialVersion: 2 };
    h.rotateSignInClientSecret.mockReset().mockResolvedValue(ok({ client, secret: 'replacement-test-secret' }));
    await run('sign-in-clients', 'rotate-secret', client.id, '--if-version', '1', '--json');
    expect(h.rotateSignInClientSecret).toHaveBeenCalledExactlyOnceWith({ id: client.id, expectedCredentialVersion: 1 });
    expect(soleJson()).toEqual({ ok: true, data: { client, secret: 'replacement-test-secret' } });
  });
  it('refuses an invalid version before rotating a sign-in client secret', async () => {
    h.rotateSignInClientSecret.mockReset();
    await run('sign-in-clients', 'rotate-secret', 'client-1', '--if-version', '1.5', '--json');
    expect(h.rotateSignInClientSecret).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('lists sign-in clients with a bounded page request and prints the next cursor', async () => {
    h.listSignInClients.mockReset().mockResolvedValue(ok({ clients: [], nextCursor: 'cursor-1' }));
    await run('sign-in-clients', 'list', '--limit', '20', '--cursor', 'cursor-0');
    expect(h.listSignInClients).toHaveBeenCalledExactlyOnceWith({ limit: 20, cursor: 'cursor-0' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no sign-in clients\nnext cursor: cursor-1');
  });
  it('disables a sign-in client by ID and prints only its confirmation', async () => {
    h.disableSignInClient.mockReset().mockResolvedValue(ok({ client: { id: 'client-1', state: 'retired' } }));
    await run('sign-in-clients', 'disable', 'client-1');
    expect(h.disableSignInClient).toHaveBeenCalledExactlyOnceWith({ id: 'client-1' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('disabled sign-in client client-1');
  });
});

describe('member add', () => {
  it('passes the name and product IDs and returns the new member ID', async () => {
    h.createMember.mockReset().mockResolvedValue(ok({ memberId: 'new-member' }));
    await run('member', 'add', '--email', 'member@example.test', '--name', 'New Member', '--product', 'guide', 'course', '--json');
    expect(h.createMember).toHaveBeenCalledExactlyOnceWith({ email: 'member@example.test', displayName: 'New Member', productIds: ['guide', 'course'] });
    expect(soleJson()).toMatchObject({ ok: true, data: { memberId: 'new-member' } });
  });

  it('returns the duplicate email error and its exit code', async () => {
    h.createMember.mockReset().mockResolvedValue(err(appError('member_email_exists', 'A member with this email already exists')));
    await run('member', 'add', '--email', 'member@example.test', '--json');
    expect(h.createMember).toHaveBeenCalledExactlyOnceWith({ email: 'member@example.test' });
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'member_email_exists' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.member_email_exists);
  });
});

describe('activity report CLI parsing', () => {
  const range = ['--from', '1998-08-01T00:00:00Z', '--to', '1998-09-01T00:00:00Z'];
  afterEach(() => vi.unstubAllEnvs());
  it('passes the API key and normalized summary range', async () => {
    vi.stubEnv('TOGETHER_API_KEY', 'report-secret');
    h.activitySummary.mockReset().mockResolvedValue(ok({ days: [], totals: { membersTotal: 0, membersActive: 0 } }));
    await run('reports', 'activity-summary', ...range, '--json');
    expect(h.activitySummary).toHaveBeenCalledWith({ from: '1998-08-01T00:00:00.000Z', to: '1998-09-01T00:00:00.000Z' }, { apiKey: 'report-secret' });
    expect(soleJson()).toMatchObject({ ok: true, data: { days: [] } });
  });
  it('collects repeated exclusions and follows pagination for CSV', async () => {
    vi.stubEnv('TOGETHER_API_KEY', 'report-secret');
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    h.memberActivity.mockReset().mockResolvedValueOnce(ok({ members: [], nextCursor: 'one' })).mockResolvedValueOnce(ok({ members: [], nextCursor: null }));
    await run('reports', 'member-activity', ...range, '--pivot', '1998-08-15T00:00:00Z', '--exclude', '%@example.test', '--exclude', 'test_%', '--csv');
    expect(h.memberActivity).toHaveBeenCalledTimes(2);
    expect(h.memberActivity).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'one', excludeEmailPatterns: '%@example.test,test_%', limit: 500 }), { apiKey: 'report-secret' });
    expect(output).toHaveBeenCalledWith(expect.stringContaining('"memberId","displayName","email"'));
    output.mockRestore();
  });
  it('rejects invalid dates and conflicting output modes', async () => {
    vi.stubEnv('TOGETHER_API_KEY', 'report-secret');
    h.memberActivity.mockReset();
    await run('reports', 'member-activity', ...range, '--pivot', 'invalid', '--json');
    expect(h.memberActivity).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('rejects simultaneous CSV and JSON output', async () => {
    vi.stubEnv('TOGETHER_API_KEY', 'report-secret');
    h.memberActivity.mockReset();
    await run('reports', 'member-activity', ...range, '--pivot', range[1] ?? '', '--json', '--csv');
    expect(h.memberActivity).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('accepts api-keys create --scope report:read without expiry', async () => {
    h.createApiKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Reporting' }, secret: 'secret' }));
    await run('api-keys', 'create', 'Reporting', '--scope', 'report:read', '--json');
    expect(h.createApiKey).toHaveBeenCalledWith({ name: 'Reporting', scopes: ['report:read'] });
  });
  it('creates a shop management key under the shop-management group with scopes and expiry', async () => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Shop', scopes: ['shop:catalog:read', 'shop:orders:read'] }, secret: 'shop-secret' }));
    await run(
      'api-keys', 'shop-management', 'create', 'Shop', '--scope', 'shop:catalog:read', 'shop:orders:read',
      '--expires-at', '1998-08-08T00:00:00.000Z', '--json',
    );
    expect(h.createShopManagementKey).toHaveBeenCalledWith({
      name: 'Shop', scopes: ['shop:catalog:read', 'shop:orders:read'], expiresAt: '1998-08-08T00:00:00.000Z',
    });
    expect(h.createApiKey).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'Shop' }));
  });
  it.each([
    ['without scopes', ['--expires-at', '1998-08-08T00:00:00.000Z']],
    ['without an expiry', ['--scope', 'shop:catalog:read']],
    ['with a legacy scope', ['--scope', 'marketing', '--expires-at', '1998-08-08T00:00:00.000Z']],
  ])('refuses a shop management key %s before calling the API', async (_label, options) => {
    h.createShopManagementKey.mockReset();
    await run('--json', 'api-key', 'shop-management', 'create', 'Shop', ...options);
    expect(h.createShopManagementKey).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('lists and revokes shop management keys through the shop-management group', async () => {
    h.listShopManagementKeys.mockReset().mockResolvedValue(ok({ apiKeys: [{
      id: 'shop-key', tenantId: 'acme', name: 'Shop', scopes: ['shop:catalog:read'], mode: 'direct', issuedByUserId: 'owner-1',
      createdAt: '1998-08-01T00:00:00.000Z', expiresAt: '1998-08-08T00:00:00.000Z', revokedAt: null,
    }] }));
    await run('api-key', 'shop-management', 'list');
    expect(logSpy).toHaveBeenCalledWith('Shop\tactive\texpires 1998-08-08T00:00:00.000Z\tshop:catalog:read\t(shop-key)\tdirect');
    h.revokeShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'shop-key', name: 'Shop' } }));
    await run('--json', 'api-key', 'shop-management', 'revoke', 'shop-key');
    expect(h.revokeShopManagementKey).toHaveBeenCalledWith({ id: 'shop-key' });
  });
  it('prints a stored scope with control and direction characters as visible escapes, and keeps it in JSON', async () => {
    const scope = 'shop:x\u001b]0;\u009b\u202e\u2028\\';
    h.listShopManagementKeys.mockReset().mockResolvedValue(ok({ apiKeys: [{
      id: 'later-key', tenantId: 'acme', name: 'Later', scopes: [scope], mode: 'direct', issuedByUserId: 'owner-1',
      createdAt: '1998-08-01T00:00:00.000Z', expiresAt: '1998-08-08T00:00:00.000Z', revokedAt: null,
    }] }));
    await run('api-key', 'shop-management', 'list');
    expect(logSpy).toHaveBeenCalledWith(
      `Later\tactive\texpires 1998-08-08T00:00:00.000Z\t${String.raw`shop:x\u001b]0;\u009b\u202e\u2028\\`} (unknown to this version, grants nothing)\t(later-key)\tdirect`,
    );
    logSpy.mockClear();
    await run('--json', 'api-key', 'shop-management', 'list');
    expect(soleJson()).toMatchObject({ ok: true, data: { apiKeys: [{ scopes: [scope] }] } });
  });
  it('lists a scope this version does not know as stored, saying it grants nothing', async () => {
    h.listShopManagementKeys.mockReset().mockResolvedValue(ok({ apiKeys: [{
      id: 'later-key', tenantId: 'acme', name: 'Later', scopes: ['shop:catalog:read', 'shop:spaces:write'], mode: 'propose', issuedByUserId: 'owner-1',
      createdAt: '1998-08-01T00:00:00.000Z', expiresAt: '1998-08-08T00:00:00.000Z', revokedAt: null,
    }] }));
    await run('api-key', 'shop-management', 'list');
    expect(logSpy).toHaveBeenCalledWith(
      'Later\tactive\texpires 1998-08-08T00:00:00.000Z\tshop:catalog:read,shop:spaces:write (unknown to this version, grants nothing)\t(later-key)\tpropose',
    );
  });
  it('refuses to create a key with a scope this version does not know before calling the API', async () => {
    h.createShopManagementKey.mockReset();
    await run('--json', 'api-key', 'shop-management', 'create', 'Later', '--scope', 'shop:spaces:write', '--expires-at', '1998-08-08T00:00:00.000Z');
    expect(h.createShopManagementKey).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('refuses api-key shop-management purge without --yes before calling the API', async () => {
    h.purgeShopManagementKeys.mockReset();
    await run('--json', 'api-key', 'shop-management', 'purge');
    expect(h.purgeShopManagementKeys).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Purging shop management keys and application keys requires --yes' } });
    expect(process.exitCode).toBe(2);
  });
  it('passes application key list paging options and prints the continuation', async () => {
    h.listApplicationKeys.mockReset().mockResolvedValue(ok({ apiKeys: [], nextCursor: 'nextPage' }));
    await run('api-key', 'application', 'list', '--limit', '2', '--cursor', 'previousPage');
    expect(h.listApplicationKeys).toHaveBeenCalledExactlyOnceWith(undefined, { limit: 2, cursor: 'previousPage' });
    expect(logSpy).toHaveBeenCalledWith('no application keys\nnext: --cursor nextPage');
  });

  it('purges the shop management keys and application keys with --yes and reports the count', async () => {
    h.purgeShopManagementKeys.mockReset().mockResolvedValue(ok({ purged: 3 }));
    await run('--json', 'api-key', 'shop-management', 'purge', '--yes');
    expect(h.purgeShopManagementKeys).toHaveBeenCalledOnce();
    expect(soleJson()).toEqual({ ok: true, data: { purged: 3 } });
    await run('api-key', 'shop-management', 'purge', '--yes');
    expect(logSpy).toHaveBeenCalledWith('purged 3 shop management keys and application keys');
  });
  it('lists the shop management key history for one key with paging options', async () => {
    const event = {
      id: 'event-1', tenantId: 'acme', apiKeyId: 'shop-key', kind: 'request', actorUserId: 'owner-1', method: 'POST',
      route: '/api/m2m/shop/products/update', resourceId: 'product-1', at: '1998-08-08T00:00:00.000Z',
    };
    h.listShopManagementKeyEvents.mockReset().mockResolvedValue(ok({ events: [event], nextCursor: 'event-1' }));
    await run('api-key', 'shop-management', 'events', '--key', 'shop-key', '--limit', '1', '--cursor', 'event-0');
    expect(h.listShopManagementKeyEvents).toHaveBeenCalledWith({ keyId: 'shop-key', cursor: 'event-0', limit: 1 });
    expect(logSpy).toHaveBeenCalledWith(
      '1998-08-08T00:00:00.000Z\trequest\tshop-key\towner-1\tPOST /api/m2m/shop/products/update\tproduct-1\nnext: --cursor event-1',
    );
  });
  it('lists the whole workspace shop management key history without a key filter', async () => {
    h.listShopManagementKeyEvents.mockReset().mockResolvedValue(ok({ events: [], nextCursor: null }));
    await run('--json', 'api-key', 'shop-management', 'events');
    expect(h.listShopManagementKeyEvents).toHaveBeenCalledWith({});
    expect(soleJson()).toEqual({ ok: true, data: { events: [], nextCursor: null } });
  });
  it('creates a propose-mode shop management key with --mode propose and refuses an unknown mode', async () => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Agent', mode: 'propose', scopes: ['shop:catalog:read', 'shop:catalog:write'] }, secret: 'shop-secret' }));
    await run('api-key', 'shop-management', 'create', 'Agent', '--scope', 'shop:catalog:read', 'shop:catalog:write', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', 'propose');
    expect(h.createShopManagementKey).toHaveBeenCalledWith({
      name: 'Agent', scopes: ['shop:catalog:read', 'shop:catalog:write'], expiresAt: '1998-08-08T00:00:00.000Z', mode: 'propose',
    });
    expect(logSpy).toHaveBeenCalledWith('created propose-mode shop management key Agent (key)\nsecret (shown once): shop-secret');
    h.createShopManagementKey.mockReset();
    logSpy.mockClear();
    await run('--json', 'api-key', 'shop-management', 'create', 'Agent', '--scope', 'shop:catalog:write', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', 'draft');
    expect(h.createShopManagementKey).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('creates a purchase-smoke key with --purpose and no scopes', async () => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Purchase smoke', mode: 'direct', scopes: [] }, secret: 'shop-secret' }));
    await run('--json', 'api-key', 'shop-management', 'create', 'Purchase', 'smoke', '--purpose', 'purchase-smoke', '--expires-at', '1998-08-08T00:00:00.000Z');
    expect(h.createShopManagementKey).toHaveBeenCalledWith({
      name: 'Purchase smoke', scopes: [], purpose: 'purchase-smoke', expiresAt: '1998-08-08T00:00:00.000Z',
    });
  });
  it.each([
    ['with a scope', ['--purpose', 'purchase-smoke', '--scope', 'shop:catalog:read', '--expires-at', '1998-08-08T00:00:00.000Z']],
    ['with a mode', ['--purpose', 'purchase-smoke', '--mode', 'direct', '--expires-at', '1998-08-08T00:00:00.000Z']],
    ['with an unknown purpose', ['--purpose', 'checkout', '--expires-at', '1998-08-08T00:00:00.000Z']],
    ['without an expiry', ['--purpose', 'purchase-smoke']],
  ])('refuses a purchase-smoke key %s before calling the API', async (_label, options) => {
    h.createShopManagementKey.mockReset();
    await run('--json', 'api-key', 'shop-management', 'create', 'Shop', ...options);
    expect(h.createShopManagementKey).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('keeps the direct-mode create confirmation line unchanged', async () => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Backend', mode: 'direct', scopes: ['shop:catalog:write'] }, secret: 'shop-secret' }));
    await run('api-key', 'shop-management', 'create', 'Backend', '--scope', 'shop:catalog:write', '--expires-at', '1998-08-08T00:00:00.000Z');
    expect(h.createShopManagementKey).toHaveBeenCalledWith({ name: 'Backend', scopes: ['shop:catalog:write'], expiresAt: '1998-08-08T00:00:00.000Z' });
    expect(logSpy).toHaveBeenCalledWith('created shop management key Backend (key)\nsecret (shown once): shop-secret');
  });
  it.each(['direct', 'propose'] as const)('creates a %s-mode key with shop:courses:read and states what the scope shows', async (mode) => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Courses', mode, scopes: ['shop:courses:read'] }, secret: 'shop-secret' }));
    await run('api-key', 'shop-management', 'create', 'Courses', '--scope', 'shop:courses:read', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', mode);
    expect(h.createShopManagementKey).toHaveBeenCalledWith({ name: 'Courses', scopes: ['shop:courses:read'], expiresAt: '1998-08-08T00:00:00.000Z', mode });
    expect(logSpy).toHaveBeenCalledWith([
      `created ${mode === 'propose' ? 'propose-mode ' : ''}shop management key Courses (key)`,
      'secret (shown once): shop-secret',
      `note: ${SHOP_COURSES_READ_DISCLOSURE}`,
    ].join('\n'));
  });
  it.each(['direct', 'propose'] as const)('creates a %s-mode key with shop:courses:read in --json mode with one unchanged envelope on stdout and the note on stderr', async (mode) => {
    const created = { apiKey: { id: 'key', name: 'Courses', mode, scopes: ['shop:catalog:read', 'shop:courses:read'] }, secret: 'shop-secret' };
    h.createShopManagementKey.mockReset().mockResolvedValue(ok(created));
    await run('--json', 'api-key', 'shop-management', 'create', 'Courses', '--scope', 'shop:catalog:read', 'shop:courses:read', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', mode);
    expect(soleJson()).toEqual({ ok: true, data: created });
    expect(errorSpy.mock.calls).toEqual([[`note: ${SHOP_COURSES_READ_DISCLOSURE}`]]);
  });
  it('prints no note in --json mode for a key without shop:courses:read or when the creation fails', async () => {
    h.createShopManagementKey.mockReset().mockResolvedValue(ok({ apiKey: { id: 'key', name: 'Backend', mode: 'direct', scopes: ['shop:catalog:read'] }, secret: 'shop-secret' }));
    await run('--json', 'api-key', 'shop-management', 'create', 'Backend', '--scope', 'shop:catalog:read', '--expires-at', '1998-08-08T00:00:00.000Z');
    expect(soleJson()).toMatchObject({ ok: true });
    h.createShopManagementKey.mockReset().mockResolvedValue(err(appError('forbidden', 'Only a verified owner may create a shop management key')));
    logSpy.mockClear();
    await run('--json', 'api-key', 'shop-management', 'create', 'Courses', '--scope', 'shop:courses:read', '--expires-at', '1998-08-08T00:00:00.000Z');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(errorSpy).not.toHaveBeenCalled();
  });
  it('states what shop:courses:read shows in the key creation help', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run('api-key', 'shop-management', 'create', '--help');
    const help = output.mock.calls.map((call) => String(call[0])).join('').replace(/\s+/gu, ' ');
    output.mockRestore();
    expect(help).toContain('shop:integrations:write, shop:courses:read, shop:courses:write, shop:coupons:read, shop:coupons:write.');
    for (const disclosure of [SHOP_COURSES_READ_DISCLOSURE, SHOP_COURSES_WRITE_DISCLOSURE, SHOP_COUPONS_READ_DISCLOSURE, SHOP_COUPONS_WRITE_DISCLOSURE]) expect(help).toContain(disclosure.replace(/\s+/gu, ' '));
    for (const statement of [
      'shop:courses:write lets a propose-mode key that also holds shop:courses:read propose a new course',
      'new lessons, by name and without content',
      'in a group, new modules that place lessons proposed earlier in the same group in a course proposed earlier in the same group',
      'Nothing changes until the owner approves',
    ]) expect(help).toContain(statement);
  });
  it('states what shop:courses:write lets a propose-mode key propose, after the read note, in text and on stderr in --json mode', async () => {
    const created = { apiKey: { id: 'key', name: 'Courses', mode: 'propose', scopes: ['shop:courses:read', 'shop:courses:write'] }, secret: 'shop-secret' };
    h.createShopManagementKey.mockReset().mockResolvedValue(ok(created));
    await run('api-key', 'shop-management', 'create', 'Courses', '--scope', 'shop:courses:read', 'shop:courses:write', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', 'propose');
    expect(logSpy).toHaveBeenCalledWith([
      'created propose-mode shop management key Courses (key)',
      'secret (shown once): shop-secret',
      `note: ${SHOP_COURSES_READ_DISCLOSURE}`,
      `note: ${SHOP_COURSES_WRITE_DISCLOSURE}`,
    ].join('\n'));
    errorSpy.mockClear();
    await run('--json', 'api-key', 'shop-management', 'create', 'Courses', '--scope', 'shop:courses:read', 'shop:courses:write', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', 'propose');
    expect(errorSpy.mock.calls).toEqual([[`note: ${SHOP_COURSES_READ_DISCLOSURE}`], [`note: ${SHOP_COURSES_WRITE_DISCLOSURE}`]]);
  });
  it('states what the coupon scopes show and let a key propose, in text and on stderr in --json mode', async () => {
    const created = { apiKey: { id: 'key', name: 'Coupons', mode: 'propose', scopes: ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'] }, secret: 'shop-secret' };
    h.createShopManagementKey.mockReset().mockResolvedValue(ok(created));
    const args = ['api-key', 'shop-management', 'create', 'Coupons', '--scope', 'shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write', '--expires-at', '1998-08-08T00:00:00.000Z', '--mode', 'propose'];
    await run(...args);
    expect(logSpy).toHaveBeenCalledWith([
      'created propose-mode shop management key Coupons (key)',
      'secret (shown once): shop-secret',
      `note: ${SHOP_COUPONS_READ_DISCLOSURE}`,
      `note: ${SHOP_COUPONS_WRITE_DISCLOSURE}`,
    ].join('\n'));
    errorSpy.mockClear();
    await run('--json', ...args);
    expect(errorSpy.mock.calls).toEqual([[`note: ${SHOP_COUPONS_READ_DISCLOSURE}`], [`note: ${SHOP_COUPONS_WRITE_DISCLOSURE}`]]);
  });
  it('keeps the legacy api-key create free of shop options', async () => {
    h.createApiKey.mockReset();
    await run('api-keys', 'create', 'Shop', '--kind', 'shop_management', '--json');
    expect(h.createApiKey).not.toHaveBeenCalled();
  });
});

describe('marketing signup form commands', () => {
  it('lists forms in one JSON envelope', async () => {
    await run('--json', 'marketing', 'forms', 'list');
    expect(h.listMarketingSignupForms).toHaveBeenCalledExactlyOnceWith({});
    expect(soleJson()).toEqual({ ok: true, data: { forms: [] } });
  });
  it('passes the slug to show and preserves the not-found exit code', async () => {
    await run('--json', 'marketing', 'forms', 'show', 'newsletter');
    expect(h.getMarketingSignupForm).toHaveBeenCalledExactlyOnceWith({ slug: 'newsletter' });
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(process.exitCode).toBe(5);
  });
  it('validates form JSON and sends the parsed creation input', async () => {
    const input = { slug: 'newsletter', name: 'Newsletter', consentDefinitionId: 'updates', successText: { en: 'Thank you', pl: 'Thank you' } };
    await run('--json', 'marketing', 'forms', 'create', '--input', JSON.stringify(input));
    expect(h.createMarketingSignupForm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(input));
    expect(soleJson()).toMatchObject({ ok: true, data: { form: { id: 'form-newsletter' } } });
  });
  it('rejects malformed JSON without sending it or echoing its content', async () => {
    await run('--json', 'marketing', 'forms', 'create', '--input', '{private-input');
    expect(h.createMarketingSignupForm).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(logSpy.mock.calls[0]?.[0]).not.toContain('private-input');
    expect(process.exitCode).toBe(2);
  });
});


const operatorReadiness = {
  tenantExists: true, ownerGrantPresent: true, storageConfigured: false, lastProbeOk: false,
  lastProbeAt: null, stripeConfigured: false, mode: null, webhookEndpointRegistered: false,
  legalUrlsSet: false, publishedProducts: 0,
};
const operatorProvisionArgs = ['operator', 'tenant', 'provision', '--slug', 'acme', '--name', 'Acme', '--owner-email', 'owner@example.test'];

describe('operator tenant commands', () => {
  beforeEach(() => {
    h.provisionOperatorTenant.mockReset().mockResolvedValue(ok({
      tenant: { id: 'tenant-1', slug: 'acme', name: 'Acme' }, created: true, ownerUserId: 'owner-1', readiness: operatorReadiness,
    }));
    h.getOperatorTenantReadiness.mockReset().mockResolvedValue(ok(operatorReadiness));
    vi.stubEnv('OPERATOR_SECRET', 'hidden-operator-secret');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('takes its secret from the environment and emits one JSON envelope', async () => {
    await run('--json', ...operatorProvisionArgs, '--language', 'pl');
    expect(h.provisionOperatorTenant).toHaveBeenCalledExactlyOnceWith({
      slug: 'acme', name: 'Acme', ownerEmail: 'owner@example.test', defaultLanguage: 'pl',
    }, 'hidden-operator-secret');
    expect(soleJson()).toMatchObject({ ok: true, data: { created: true, readiness: operatorReadiness } });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-operator-secret');
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it('prints the readiness checklist', async () => {
    await run('operator', 'tenant', 'readiness', '--slug', 'acme');
    expect(h.getOperatorTenantReadiness).toHaveBeenCalledExactlyOnceWith('acme', 'hidden-operator-secret');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('ownerGrantPresent=true\nstorageConfigured=false'));
  });

  it('refuses missing credentials before calling the client', async () => {
    vi.stubEnv('OPERATOR_SECRET', '');
    await run('--json', ...operatorProvisionArgs);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'OPERATOR_SECRET is required' } });
    expect(h.provisionOperatorTenant).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('rejects a secret flag', async () => {
    await run('--json', ...operatorProvisionArgs, '--secret', 'hidden-operator-secret');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.provisionOperatorTenant).not.toHaveBeenCalled();
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-operator-secret');
  });

  it('preserves unauthorized exit code 3', async () => {
    h.provisionOperatorTenant.mockResolvedValue(err(appError('unauthorized', 'Invalid operator secret')));
    await run('--json', ...operatorProvisionArgs);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(process.exitCode).toBe(3);
  });

  it('redacts unexpected exception details', async () => {
    h.provisionOperatorTenant.mockRejectedValue(new Error('hidden-operator-secret'));
    await run('--json', ...operatorProvisionArgs);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'internal', message: 'Operator request failed' } });
    expect(process.exitCode).toBe(10);
  });

  it('reports redirect refusal as a clear operator request failure', async () => {
    h.provisionOperatorTenant.mockResolvedValue(err(appError(
      'internal',
      'Operator request refused a redirect',
    )));
    await run('--json', ...operatorProvisionArgs);
    expect(soleJson()).toMatchObject({
      ok: false,
      error: { code: 'internal', message: 'Operator request refused a redirect' },
    });
    expect(process.exitCode).toBe(10);
  });
});


describe('operator secret fingerprint command', () => {
  const secrets: SecretFingerprint[] = [
    { name: 'CRON_SECRET', set: true, fingerprint: '0123456789abcdef' },
    { name: 'SMTP_PASSWORD', set: false, fingerprint: null },
  ];
  beforeEach(() => {
    h.getSecretFingerprints.mockReset().mockResolvedValue(ok({ secrets }));
    h.fingerprintClientOptions.mockClear();
    vi.stubEnv('SECRET_FINGERPRINT_BASE_URL', h.config.currentOrigin);
    vi.stubEnv('SECRET_FINGERPRINT_READ_SECRET', 'hidden-read-secret');
    vi.stubEnv('OPERATOR_SECRET', 'hidden-operator-secret');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('prints one fingerprint line per secret, authenticating with the read secret only', async () => {
    await run('operator', 'secrets', 'fingerprints');
    expect(h.getSecretFingerprints).toHaveBeenCalledExactlyOnceWith('hidden-read-secret');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-read-secret');
    expect(logSpy).toHaveBeenCalledWith('CRON_SECRET=0123456789abcdef\nSMTP_PASSWORD=not-set');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-operator-secret');
  });

  it('normalizes the URL and sends no saved session or tenant headers', async () => {
    const baseUrl = 'https://one.example/edge';
    vi.stubEnv('SECRET_FINGERPRINT_BASE_URL', baseUrl);
    const { createApiClient } = await vi.importActual<typeof ClientModule>('#core/client/index.js');
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: true, data: { secrets } }));
    h.getSecretFingerprints.mockImplementation((secret: string) => {
      const options = h.fingerprintClientOptions.mock.lastCall?.[0];
      if (options === undefined) throw new Error('No fingerprint client options');
      return createApiClient({ ...options, fetchImpl }).getSecretFingerprints(secret);
    });
    await run('--json', '--api-url', baseUrl + '/', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toEqual({ ok: true, data: { secrets } });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(baseUrl + API_PATHS.secretFingerprints, expect.anything());
    const headers = new Headers(fetchImpl.mock.lastCall?.[1]?.headers);
    expect(headers.get(SECRET_FINGERPRINT_READ_SECRET_HEADER)).toBe('hidden-read-secret');
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has(TENANT_HEADER)).toBe(false);
  });

  it('refuses another origin before sending the read credential', async () => {
    await run('--json', '--api-url', 'https://two.example', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'The API URL must match SECRET_FINGERPRINT_BASE_URL' } });
    expect(h.getSecretFingerprints).not.toHaveBeenCalled();
  });

  it('emits the list as one JSON envelope', async () => {
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toEqual({ ok: true, data: { secrets } });
  });

  it('refuses a missing read secret before calling the client, even with OPERATOR_SECRET set', async () => {
    vi.stubEnv('SECRET_FINGERPRINT_READ_SECRET', '');
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'SECRET_FINGERPRINT_READ_SECRET is required' } });
    expect(h.getSecretFingerprints).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('preserves unauthorized exit code 3 and redacts unexpected exceptions', async () => {
    h.getSecretFingerprints.mockResolvedValueOnce(err(appError('unauthorized', 'Invalid operator secret')));
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(process.exitCode).toBe(3);
    logSpy.mockClear();
    h.getSecretFingerprints.mockRejectedValueOnce(new Error('hidden-read-secret'));
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'internal', message: 'Operator request failed' } });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-read-secret');
  });

  it('prints a server error envelope that reflects the read secret with the secret replaced', async () => {
    const { createApiClient, REDACTED_SECRET_FINGERPRINT_READ_SECRET } = await vi.importActual<typeof ClientModule>('#core/client/index.js');
    const reflecting = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async (_url, init) => {
      const sent = new Headers(init?.headers).get(SECRET_FINGERPRINT_READ_SECRET_HEADER) ?? '';
      return Response.json({ ok: false, error: { code: 'unauthorized', message: `Rejected ${sent}`, details: { sent } } }, { status: 401 });
    } });
    h.getSecretFingerprints.mockResolvedValueOnce(await reflecting.getSecretFingerprints('hidden-read-secret'));
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(h.getSecretFingerprints).toHaveBeenCalledExactlyOnceWith('hidden-read-secret');
    expect(soleJson()).toEqual({
      ok: false,
      error: {
        code: 'unauthorized',
        message: `Rejected ${REDACTED_SECRET_FINGERPRINT_READ_SECRET}`,
        details: { sent: REDACTED_SECRET_FINGERPRINT_READ_SECRET },
      },
    });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('hidden-read-secret');
    expect(process.exitCode).toBe(3);
  });

  describe('argument errors carrying a credential', () => {
    const printed = (): string => JSON.stringify([logSpy.mock.calls, errorSpy.mock.calls]);
    const unsupportedOption = ['operator', 'secrets', 'fingerprints', '--auth-with=hidden-read-secret'];
    const unexpectedArgument = ['operator', 'secrets', 'hidden-read-secret'];
    const unsupportedOptionMessage = 'Unknown option';
    const unexpectedArgumentMessage = `unknown command '${REDACTED_SECRET_FINGERPRINT_READ_SECRET}'`;
    const excessArgument = ['operator', 'secrets', 'fingerprints', 'hidden-read-secret'];
    const excessArgumentMessage = "too many arguments for 'fingerprints'. Expected 0 arguments but got 1.";

    it.each([
      [unsupportedOption, unsupportedOptionMessage],
      [unexpectedArgument, unexpectedArgumentMessage],
      [excessArgument, excessArgumentMessage],
    ])('replaces the read secret in the JSON argument error of %j', async (args, message) => {
      await run('--json', ...args);
      expect(soleJson()).toEqual({ ok: false, error: { code: 'validation', message } });
      expect(printed()).not.toContain('hidden-read-secret');
      expect(h.getSecretFingerprints).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
    });

    it.each([
      [unsupportedOption, unsupportedOptionMessage],
      [unexpectedArgument, unexpectedArgumentMessage],
      [excessArgument, excessArgumentMessage],
    ])('replaces the read secret in the text argument error of %j', async (args, message) => {
      await run(...args);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(`error(validation): ${message}`);
      expect(logSpy).not.toHaveBeenCalled();
      expect(printed()).not.toContain('hidden-read-secret');
      expect(process.exitCode).toBe(2);
    });

    it('replaces the operator secret and the trimmed form of a read secret set with surrounding whitespace', async () => {
      vi.stubEnv('SECRET_FINGERPRINT_READ_SECRET', ' hidden-read-secret\n');
      await run('--json', 'operator', 'secrets', 'fingerprints', '--auth-with=hidden-read-secret');
      expect(soleJson()).toEqual({ ok: false, error: { code: 'validation', message: unsupportedOptionMessage } });
      await run('--json', 'operator', 'secrets', 'hidden-operator-secret');
      expect(JSON.parse(String(logSpy.mock.calls[1]?.[0]))).toEqual({
        ok: false, error: { code: 'validation', message: `unknown command '${REDACTED_OPERATOR_SECRET}'` },
      });
      expect(printed()).not.toContain('hidden-read-secret');
      expect(printed()).not.toContain('hidden-operator-secret');
    });

    it('does not echo ordinary unknown options', async () => {
      await run('--json', 'operator', 'secrets', 'fingerprints', '--auth-with=something-else');
      expect(soleJson()).toEqual({ ok: false, error: { code: 'validation', message: unsupportedOptionMessage } });
      expect(process.exitCode).toBe(2);
    });
  });
});


describe('operator API URL check', () => {
  const fetchSpy = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
    h.getSecretFingerprints.mockReset().mockResolvedValue(ok({ secrets: [] }));
    h.getOperatorTenantReadiness.mockReset().mockResolvedValue(ok(operatorReadiness));
    h.provisionOperatorTenant.mockReset();
    vi.stubEnv('OPERATOR_SECRET', 'hidden-operator-secret');
    vi.stubEnv('SECRET_FINGERPRINT_READ_SECRET', 'hidden-read-secret');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const refused = {
    ok: false,
    error: { code: 'validation', message: 'Operator commands need an https API URL, or http on a local host' },
  };

  it.each([
    ['operator', 'secrets', 'fingerprints'],
    ['operator', 'tenant', 'readiness', '--slug', 'acme'],
    operatorProvisionArgs,
  ])('refuses a plain http --api-url on a non-local host before sending the secret: %j', async (...args) => {
    await run('--json', '--api-url', 'http://platform.example.test', ...args);
    expect(soleJson()).toMatchObject(refused);
    expect(process.exitCode).toBe(2);
    expect(h.getSecretFingerprints).not.toHaveBeenCalled();
    expect(h.getOperatorTenantReadiness).not.toHaveBeenCalled();
    expect(h.provisionOperatorTenant).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('applies the check to TOGETHER_CLI_API_URL and before reading the secret', async () => {
    vi.stubEnv('TOGETHER_CLI_API_URL', 'http://10.0.0.5:48730');
    vi.stubEnv('SECRET_FINGERPRINT_READ_SECRET', '');
    await run('--json', 'operator', 'secrets', 'fingerprints');
    expect(soleJson()).toMatchObject(refused);
    expect(h.getSecretFingerprints).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['https://platform.example.test', 'http://localhost:48730', 'http://127.0.0.1:48730'])(
    'accepts %s', async (apiUrl) => {
      vi.stubEnv('SECRET_FINGERPRINT_BASE_URL', apiUrl);
      await run('--json', '--api-url', apiUrl, 'operator', 'secrets', 'fingerprints');
      expect(soleJson()).toEqual({ ok: true, data: { secrets: [] } });
      expect(h.getSecretFingerprints).toHaveBeenCalledExactlyOnceWith('hidden-read-secret');
    },
  );
});


describe('survey commands', () => {
  it('lists surveys using one standard JSON envelope', async () => {
    await run('--json', 'survey', 'list');
    expect(h.listSurveys).toHaveBeenCalledExactlyOnceWith({});
    expect(soleJson()).toEqual({ ok: true, data: { surveys: [] } });
  });

  it('deletes the identified survey after confirmation', async () => {
    await run('--json', 'survey', 'delete', 'survey-one', '--confirm');
    expect(h.deleteSurvey).toHaveBeenCalledExactlyOnceWith({ id: 'survey-one' });
    expect(soleJson()).toEqual({ ok: true, data: { deleted: true } });
  });

  it('rejects malformed create input before transport', async () => {
    await run('--json', 'survey', 'create', '--input', '{private-input');
    expect(h.createSurvey).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(logSpy.mock.calls[0]?.[0]).not.toContain('private-input');
    expect(process.exitCode).toBe(2);
  });
});

describe('order verification commands', () => {
  it('verifies a pasted token or order number in one JSON envelope', async () => {
    await run('--json', 'orders', 'verify', 'order-number');
    expect(h.verifyOrder).toHaveBeenCalledExactlyOnceWith({ reference: 'order-number' });
    expect(soleJson()).toEqual({ ok: true, data: { order: { id: 'order-number', status: 'paid' } } });
  });
  it('records collection of the identified physical line', async () => {
    await run('--json', 'orders', 'issue', 'order-number', 'physical');
    expect(h.issueOrderLine).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', productId: 'physical' });
    expect(soleJson()).toEqual({ ok: true, data: { order: { id: 'order-number', lines: [{ productId: 'physical', issuedCount: 1 }] } } });
  });
  it('hands over several units of a line with --count', async () => {
    await run('--json', 'orders', 'issue', 'order-number', 'physical', '--count', '2');
    expect(h.issueOrderLine).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', productId: 'physical', count: 2 });
  });
  it('rejects a count that is not a positive integer before calling the API', async () => {
    await run('--json', 'orders', 'issue', 'order-number', 'physical', '--count', '0');
    expect(h.issueOrderLine).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('preserves the forbidden exit code for an unauthorized issue', async () => {
    h.issueOrderLine.mockResolvedValue(err(appError('forbidden', 'order:write is not permitted')));
    await run('--json', 'orders', 'issue', 'order-number', 'physical');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });
});

describe('orders vat-decision command', () => {
  const laterOrderIds = Array.from({ length: 21 }, (_, index) => `later-${String(index).padStart(2, '0')}`);
  const reason = { reason: 'later_sale_decided_first', lineIndex: null, country: null };
  const decision = { orderId: 'order-number', status: 'manual', manualReasons: [{ reason: 'currency_unsupported', lineIndex: null, country: null }, { ...reason, laterOrderIds }] };

  it('returns every later sale in the JSON envelope', async () => {
    h.orderVatDecision.mockResolvedValue(ok(decision));
    await run('--json', 'orders', 'vat-decision', 'order-number');
    expect(h.orderVatDecision).toHaveBeenCalledExactlyOnceWith('order-number');
    expect(soleJson()).toEqual({ ok: true, data: decision });
  });

  it('prints a bounded list of later sales with their full count for people', async () => {
    h.orderVatDecision.mockResolvedValue(ok(decision));
    await run('orders', 'vat-decision', 'order-number');
    expect(soleJson()).toEqual({ ...decision, manualReasons: [decision.manualReasons[0], { ...reason, laterOrderIds: laterOrderIds.slice(0, 20), laterOrderCount: 21 }] });
  });

  it('prints an order without a decision and an older notice without names unchanged', async () => {
    await run('orders', 'vat-decision', 'order-number');
    expect(soleJson()).toBeNull();
    logSpy.mockClear();
    const older = { ...decision, manualReasons: [reason] };
    h.orderVatDecision.mockResolvedValue(ok(older));
    await run('orders', 'vat-decision', 'order-number');
    expect(soleJson()).toEqual(older);
  });
});

describe('orders rejected-payments command', () => {
  const rejection = {
    tenantId: 'workspace', eventId: 'evt_1', eventType: 'checkout.session.completed', checkoutSessionId: 'cs_1',
    reasonCode: 'validation', reasonMessage: 'Checkout snapshot not found', firstSeenAt: '2026-11-20T10:00:00.000Z',
    lastSeenAt: '2026-11-20T12:00:00.000Z', attempts: 3, resolvedAt: null,
  };

  it('emits the unresolved records in one JSON envelope', async () => {
    h.listPaymentEventRejections.mockResolvedValue(ok({ rejections: [rejection] }));
    await run('--json', 'orders', 'rejected-payments');
    expect(h.listPaymentEventRejections).toHaveBeenCalledExactlyOnceWith({});
    expect(soleJson()).toEqual({ ok: true, data: { rejections: [rejection] } });
  });

  it('prints one line per record with its reason, sightings and ids', async () => {
    h.listPaymentEventRejections.mockResolvedValue(ok({ rejections: [rejection] }));
    await run('orders', 'rejected-payments', '--limit', '5');
    expect(h.listPaymentEventRejections).toHaveBeenCalledExactlyOnceWith({ limit: 5 });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('2026-11-20T10:00:00.000Z\t2026-11-20T12:00:00.000Z\t3 attempts\tvalidation: Checkout snapshot not found\tevt_1\tcs_1');
  });

  it('labels source refusals by mode without describing them as paid orders', async () => {
    h.listPaymentEventRejections.mockResolvedValue(ok({ rejections: [{ ...rejection, reasonCode: 'conflict',
      reasonMessage: 'Payment event in test mode arrived on a route that is not the active payment source' }] }));
    await run('orders', 'rejected-payments');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('2026-11-20T10:00:00.000Z\t2026-11-20T12:00:00.000Z\t3 attempts\tEvent received at an inactive payment source (test mode)\tevt_1\tcs_1');
  });

  it('prints control-bearing event and session identifiers on exactly one terminal-safe line', async () => {
    h.listPaymentEventRejections.mockResolvedValue(ok({ rejections: [{ ...rejection, eventId: 'evt_line\nbreak', checkoutSessionId: 'cs_control\u001b' }] }));
    await run('orders', 'rejected-payments');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('2026-11-20T10:00:00.000Z\t2026-11-20T12:00:00.000Z\t3 attempts\tvalidation: Checkout snapshot not found\tevt_line\\u000abreak\tcs_control\\u001b');
  });

  it('prints control-bearing rejection reasons on exactly one terminal-safe line', async () => {
    h.listPaymentEventRejections.mockResolvedValue(ok({ rejections: [{ ...rejection, reasonCode: 'validation\n', reasonMessage: 'Invalid\u001b checkout' }] }));
    await run('orders', 'rejected-payments');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('2026-11-20T10:00:00.000Z\t2026-11-20T12:00:00.000Z\t3 attempts\tvalidation\\u000a: Invalid\\u001b checkout\tevt_1\tcs_1');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')).toHaveLength(1);
  });

  it('says so when no rejected event remains open', async () => {
    await run('orders', 'rejected-payments');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('no rejected payment events');
  });

  it('rejects a limit that is not a positive integer before calling the API', async () => {
    await run('--json', 'orders', 'rejected-payments', '--limit', '0');
    expect(h.listPaymentEventRejections).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('preserves the forbidden exit code for a member', async () => {
    h.listPaymentEventRejections.mockResolvedValue(err(appError('forbidden', 'order:reconcile is not permitted')));
    await run('--json', 'orders', 'rejected-payments');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });
});

describe('consumer sales CLI parity', () => {
  it('emits one summary envelope and forwards the calendar range', async () => {
    await run('--json', 'orders', 'consumer-sales-summary', '--from', '2026-09-01', '--to', '2026-09-30');
    expect(h.consumerSalesSummary).toHaveBeenCalledExactlyOnceWith({ from: '2026-09-01', to: '2026-09-30' });
    expect(soleJson()).toEqual({ ok: true, data: { totals: { grossCents: 105 } } });
  });
  it('exports CSV through the matching client method', async () => {
    await run('orders', 'consumer-sales-summary', '--from', '2026-09-01', '--to', '2026-09-30', '--format', 'csv');
    expect(h.exportConsumerSales).toHaveBeenCalledExactlyOnceWith({ from: '2026-09-01', to: '2026-09-30' });
    expect(logSpy).toHaveBeenCalledWith('rate,gross_cents\n5,105');
  });
  it('rejects reversed dates before calling either transport', async () => {
    await run('--json', 'orders', 'consumer-sales-summary', '--from', '2026-09-30', '--to', '2026-09-01');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid consumer sales query', details: { formErrors: ['Date range is reversed'], fieldErrors: {} } } });
    expect(h.consumerSalesSummary).not.toHaveBeenCalled();
    expect(h.exportConsumerSales).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
  it('includes flattened field issues for an invalid calendar day', async () => {
    await run('--json', 'orders', 'consumer-sales-summary', '--from', '2026-09-31', '--to', '2026-10-01');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid consumer sales query', details: { formErrors: [], fieldErrors: { from: ['Invalid calendar day'] } } } });
    expect(h.consumerSalesSummary).not.toHaveBeenCalled();
    expect(h.exportConsumerSales).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
  it('preserves forbidden taxonomy for the export', async () => {
    h.exportConsumerSales.mockResolvedValue(err(appError('forbidden', 'Export is not permitted')));
    await run('--json', 'orders', 'consumer-sales-summary', '--from', '2026-09-01', '--to', '2026-09-30', '--format', 'csv');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });
});

it.each(['live', 'test'] as const)('emits the %s Stripe permission check envelope', async (mode) => {
  h.probeStripePermissions.mockReset();
  const result = { mode, allOk: false, checkedAt: '2026-10-10T12:00:00.000Z', checks: [
    { resource: 'Coupons', permission: 'write', status: 'missing', detail: 'Coupon write denied' },
  ] };
  h.probeStripePermissions.mockResolvedValue(ok(result));
  await run('--json', 'stripe', 'probe-permissions', '--mode', mode);
  expect(h.probeStripePermissions).toHaveBeenCalledExactlyOnceWith({ mode });
  expect(soleJson()).toEqual({ ok: true, data: result });
});

it('prints a missing refund permission with its detail and exits successfully', async () => {
  h.probeStripePermissions.mockReset();
  const detail = 'This key needs more permissions';
  h.probeStripePermissions.mockResolvedValue(ok({ mode: 'live', allOk: false, checkedAt: '2026-10-10T12:00:00.000Z', checks: [
    { resource: 'Checkout Sessions', permission: 'write', status: 'ok' },
    { resource: 'Charges and Refunds', permission: 'write', status: 'missing', detail },
  ] }));
  await run('stripe', 'probe-permissions', '--mode', 'live');
  expect(logSpy).toHaveBeenCalledExactlyOnceWith(`Checkout Sessions (write): ok\nCharges and Refunds (write): missing — ${detail}`);
  expect(process.exitCode).toBe(0);
});


describe('KSeF controlled submission', () => {
  it('submits an invoice by order ID and prints one result envelope', async () => {
    const invoice = { id: 'invoice-1', status: 'queued', invoiceNumber: 'FV/2026/000001' };
    h.sendInvoice.mockResolvedValue(ok({ invoice }));
    await run('--json', 'invoice', 'send', '--order-id', 'order-1');
    expect(h.sendInvoice).toHaveBeenCalledWith('order-1');
    expect(soleJson()).toEqual({ ok: true, data: { invoice } });
  });

  it('preserves the forbidden exit code when a member tries to send', async () => {
    h.sendInvoice.mockResolvedValue(err(appError('forbidden', 'Forbidden')));
    await run('--json', 'invoice', 'send', '--order-id', 'order-1');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });

  it.each(['manual', 'automatic'])('updates the KSeF submission mode to %s', async (mode) => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { ksefSubmissionMode: mode } }));
    await run('--json', 'tenant', 'settings-set', '--ksef-submission-mode', mode);
    expect(h.updateTenantSettings).toHaveBeenCalledWith({ ksefSubmissionMode: mode });
  });

  it('rejects an invalid KSeF submission mode before calling the server', async () => {
    await run('--json', 'tenant', 'settings-set', '--ksef-submission-mode', 'later');
    expect(h.updateTenantSettings).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});


describe('catalog cleanup commands', () => {
  it.each(['archive', 'restore'] as const)('runs course %s with the course ID', async (action) => {
    await run('--json', 'course', action, 'course-1');
    expect(action === 'archive' ? h.archiveCourse : h.restoreCourse).toHaveBeenCalledExactlyOnceWith({ courseId: 'course-1' });
    expect(soleJson()).toMatchObject({ ok: true, data: { course: { id: 'course-1' } } });
  });

  it('restores a content snapshot through its explicit command', async () => {
    await run('--json', 'course', 'restore-version', 'version-1');
    expect(h.restoreContentVersion).toHaveBeenCalledExactlyOnceWith({ versionId: 'version-1' });
    expect(h.restoreCourse).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: true, data: { restored: { entityId: 'course-1' } } });
  });

  it('lists archived courses', async () => {
    h.listCourses.mockResolvedValue(ok({ courses: [] }));
    await run('--json', 'course', 'list', '--archived');
    expect(h.listCourses).toHaveBeenCalledExactlyOnceWith(undefined, { archived: true });
    expect(soleJson()).toEqual({ ok: true, data: { courses: [] } });
  });

  it('requires confirmation before deleting a product draft', async () => {
    await run('--json', 'product', 'delete', 'draft-1');
    expect(h.deleteProductDraft).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Product deletion requires --confirm' } });
    expect(process.exitCode).toBe(2);
  });

  it('deletes a product draft after explicit confirmation', async () => {
    await run('--json', 'product', 'delete', 'draft-1', '--confirm');
    expect(h.deleteProductDraft).toHaveBeenCalledExactlyOnceWith({ productId: 'draft-1' });
    expect(soleJson()).toEqual({ ok: true, data: { deleted: true } });
  });
});

describe('product stock CLI', () => {
  const stock = { productId: 'poster', onHand: 3, reserved: 1, available: 2, lowStockThreshold: 2, lowStockNotifiedAt: null, low: true, soldOut: false, updatedAt: '2026-11-05T10:00:00.000Z' };

  beforeEach(() => {
    h.getProductStock.mockReset().mockResolvedValue(ok({ stock }));
    h.enableProductStock.mockReset().mockResolvedValue(ok({ stock }));
    h.adjustProductStock.mockReset().mockResolvedValue(ok({ stock }));
    h.setProductStockThreshold.mockReset().mockResolvedValue(ok({ stock }));
    h.listProducts.mockReset().mockResolvedValue(ok({
      products: [
        { id: 'poster', title: 'Poster', priceCents: 4900, currency: 'PLN', published: true },
        { id: 'course', title: 'Course', priceCents: 9900, currency: 'PLN', published: true },
      ],
      stock: [stock],
    }));
  });

  it('shows stock in the JSON envelope', async () => {
    await run('--json', 'product', 'stock', 'show', 'poster');
    expect(h.getProductStock).toHaveBeenCalledExactlyOnceWith('poster');
    expect(soleJson()).toEqual({ ok: true, data: { stock } });
  });

  it('enables tracking with an optional threshold', async () => {
    await run('--json', 'product', 'stock', 'enable', 'poster', '--on-hand', '3', '--threshold', '2');
    await run('--json', 'product', 'stock', 'enable', 'poster', '--on-hand', '0');
    expect(h.enableProductStock.mock.calls).toEqual([
      [{ productId: 'poster', onHand: 3, lowStockThreshold: 2 }],
      [{ productId: 'poster', onHand: 0, lowStockThreshold: null }],
    ]);
  });

  it('adjusts by a signed delta with a reason and rejects a zero delta before calling the API', async () => {
    await run('--json', 'product', 'stock', 'adjust', 'poster', '--delta', '-1', '--reason', 'damaged');
    expect(h.adjustProductStock).toHaveBeenCalledExactlyOnceWith({ productId: 'poster', delta: -1, reason: 'damaged' });
    logSpy.mockClear();
    await run('--json', 'product', 'stock', 'adjust', 'poster', '--delta', '0', '--reason', 'count');
    expect(h.adjustProductStock).toHaveBeenCalledTimes(1);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });

  it('sets or clears the low-stock threshold', async () => {
    await run('--json', 'product', 'stock', 'threshold', 'poster', '--value', '4');
    await run('--json', 'product', 'stock', 'threshold', 'poster', '--value', 'none');
    expect(h.setProductStockThreshold.mock.calls).toEqual([
      [{ productId: 'poster', lowStockThreshold: 4 }],
      [{ productId: 'poster', lowStockThreshold: null }],
    ]);
  });

  it('maps a sold-out refusal to its own exit code', async () => {
    h.adjustProductStock.mockResolvedValue(err(appError('sold_out', '"Poster" is sold out')));
    await run('--json', 'product', 'stock', 'adjust', 'poster', '--delta', '1', '--reason', 'count');
    expect(process.exitCode).toBe(26);
  });

  it('shows stock next to tracked products in the product list', async () => {
    await run('product', 'list');
    const output = String(logSpy.mock.calls[0]?.[0]);
    expect(output).toContain('- Poster  4900 PLN  [published]  {2 available · 3 on hand · 1 reserved · low}  (poster)');
    expect(output).toContain('- Course  9900 PLN  [published]  (course)');
  });
});

describe('tenant surfaces CLI', () => {
  const platform = 'https://acme.example.org';
  const view = (assigned: Partial<Record<'main' | 'studio' | 'member' | 'storefront' | 'checkout', string>>) => ({
    surfaces: {
      assignments: (['main', 'studio', 'member', 'storefront', 'checkout'] as const).map((role) => ({ role, domain: assigned[role] ?? null })),
      origins: (['studio', 'member', 'storefront', 'checkout'] as const).map((surface) => {
        const host = assigned[surface] ?? assigned.main;
        return { surface, origin: host === undefined ? platform : `https://${host}` };
      }),
    },
  });
  const unavailableDomain = appError('validation', 'Surface assignments require a verified custom domain of this workspace');
  const missingCapability = appError('forbidden', 'Missing capability');

  beforeEach(() => {
    h.getSurfaceAssignments.mockReset().mockResolvedValue(ok(view({})));
    h.setSurfaceAssignment.mockReset().mockResolvedValue(ok(view({})));
    h.clearSurfaceAssignment.mockReset().mockResolvedValue(ok(view({})));
  });

  it('shows every role and every resolved origin in one envelope', async () => {
    h.getSurfaceAssignments.mockResolvedValueOnce(ok(view({ main: 'example.net', checkout: 'shop.example.net' })));
    await run('--json', 'tenant', 'surfaces', 'show');
    expect(h.getSurfaceAssignments).toHaveBeenCalledTimes(1);
    expect(soleJson()).toEqual({ ok: true, data: view({ main: 'example.net', checkout: 'shop.example.net' }) });
    expect(process.exitCode).toBe(0);
  });

  it('prints one line per role and per surface without --json', async () => {
    h.getSurfaceAssignments.mockResolvedValueOnce(ok(view({ main: 'example.net', checkout: 'shop.example.net' })));
    await run('tenant', 'surfaces', 'show');
    expect(logSpy).toHaveBeenCalledExactlyOnceWith([
      'main\texample.net', 'studio\t-', 'member\t-', 'storefront\t-', 'checkout\tshop.example.net',
      'studio\thttps://example.net', 'member\thttps://example.net', 'storefront\thttps://example.net', 'checkout\thttps://shop.example.net',
    ].join('\n'));
  });

  it.each([
    ['a caller outside the workspace', appError('forbidden', 'Missing capability'), 'forbidden'],
    ['a caller without a session', appError('unauthorized', 'Authentication required'), 'unauthorized'],
  ] as const)('show returns the taxonomy exit code for %s', async (_case, error, code) => {
    h.getSurfaceAssignments.mockResolvedValueOnce(err(error));
    await run('--json', 'tenant', 'surfaces', 'show');
    expect(soleJson()).toMatchObject({ ok: false, error: { code } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE[code]);
  });

  it('show refuses extra arguments before calling the server', async () => {
    await run('--json', 'tenant', 'surfaces', 'show', 'main');
    expect(h.getSurfaceAssignments).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });

  it('set sends the role and the domain and prints the new map', async () => {
    h.setSurfaceAssignment.mockResolvedValueOnce(ok(view({ checkout: 'shop.example.net' })));
    await run('--json', 'tenant', 'surfaces', 'set', 'checkout', 'shop.example.net');
    expect(h.setSurfaceAssignment).toHaveBeenCalledExactlyOnceWith({ role: 'checkout', domain: 'shop.example.net' });
    expect(soleJson()).toEqual({ ok: true, data: view({ checkout: 'shop.example.net' }) });
    expect(process.exitCode).toBe(0);
  });

  it.each([
    ['set', ['set', 'everything', 'shop.example.net']],
    ['clear', ['clear', 'panel']],
  ] as const)('%s returns exit 2 for an unknown role without calling the server', async (_command, args) => {
    await run('--json', 'tenant', 'surfaces', ...args);
    expect(h.setSurfaceAssignment).not.toHaveBeenCalled();
    expect(h.clearSurfaceAssignment).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('main, studio, member, storefront, checkout') } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });

  it.each([
    ['a domain that is not a verified custom domain of the workspace', 'pending.example.net', unavailableDomain],
    ['a domain of another workspace', 'other.example.org', unavailableDomain],
    ['a caller without the capability', 'shop.example.net', missingCapability],
  ] as const)('set returns the taxonomy exit code for %s', async (_case, domain, error) => {
    h.setSurfaceAssignment.mockResolvedValueOnce(err(error));
    await run('--json', 'tenant', 'surfaces', 'set', 'storefront', domain);
    expect(h.setSurfaceAssignment).toHaveBeenCalledExactlyOnceWith({ role: 'storefront', domain });
    expect(soleJson()).toEqual({ ok: false, error: { code: error.code, message: error.message } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE[error.code]);
  });

  it('set writes the refusal to stderr without --json', async () => {
    h.setSurfaceAssignment.mockResolvedValueOnce(err(unavailableDomain));
    await run('tenant', 'surfaces', 'set', 'storefront', 'pending.example.net');
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });

  it('clear sends the role and prints the map after the fallback', async () => {
    h.clearSurfaceAssignment.mockResolvedValueOnce(ok(view({ main: 'example.net' })));
    await run('--json', 'tenant', 'surfaces', 'clear', 'checkout');
    expect(h.clearSurfaceAssignment).toHaveBeenCalledExactlyOnceWith({ role: 'checkout' });
    expect(soleJson()).toEqual({ ok: true, data: view({ main: 'example.net' }) });
    expect(process.exitCode).toBe(0);
  });

  it('clear returns exit 0 and the unchanged map for a role that has no assignment', async () => {
    await run('--json', 'tenant', 'surfaces', 'clear', 'studio');
    expect(h.clearSurfaceAssignment).toHaveBeenCalledExactlyOnceWith({ role: 'studio' });
    expect(soleJson()).toEqual({ ok: true, data: view({}) });
    expect(process.exitCode).toBe(0);
  });

  it('clear returns exit 4 for a caller without the capability', async () => {
    h.clearSurfaceAssignment.mockResolvedValueOnce(err(missingCapability));
    await run('--json', 'tenant', 'surfaces', 'clear', 'main');
    expect(soleJson()).toEqual({ ok: false, error: { code: 'forbidden', message: 'Missing capability' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.forbidden);
  });
});

describe('public offer CLI', () => {
  const offerProduct = (id: string, title: string, stock: { tracked: boolean; soldOut: boolean; low: boolean; available: number | null }, maxQuantity: number) => ({
    id, title, priceCents: 4900, currency: 'PLN', stock, maxQuantity,
  });
  const offer = {
    tenant: { slug: 'acme', name: 'Acme' },
    products: [
      offerProduct('poster', 'Poster', { tracked: true, soldOut: false, low: true, available: 3 }, 3),
      offerProduct('mug', 'Mug', { tracked: true, soldOut: true, low: false, available: 0 }, 0),
      offerProduct('course', 'Course', { tracked: false, soldOut: false, low: false, available: null }, 1),
    ],
  };

  beforeEach(() => {
    h.publicOffer.mockReset().mockResolvedValue(ok(offer));
  });

  it('appends how many units of a tracked product are left', async () => {
    await run('public', 'offer');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')).toEqual([
      '- Poster  4900 PLN  (poster)  3 left',
      '- Mug  4900 PLN  (mug)  sold out',
      '- Course  4900 PLN  (course)',
    ]);
  });

  it('passes the counts through the JSON envelope unchanged', async () => {
    await run('--json', 'public', 'offer');
    expect(soleJson()).toEqual({ ok: true, data: offer });
  });
});

describe('public surfaces CLI', () => {
  const map = {
    surfaces: ['storefront', 'checkout'],
    origins: { member: 'https://example.net', storefront: 'https://shop.example.net', checkout: 'https://shop.example.net' },
  };

  beforeEach(() => {
    h.publicSurfaces.mockReset().mockResolvedValue(ok(map));
  });

  it('prints the surfaces of the host and the origin of each surface', async () => {
    await run('public', 'surfaces');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')).toEqual([
      'surfaces: storefront, checkout',
      '- member  https://example.net',
      '- storefront  https://shop.example.net',
      '- checkout  https://shop.example.net',
    ]);
  });

  it('says none for a host that serves no surface', async () => {
    h.publicSurfaces.mockResolvedValue(ok({ ...map, surfaces: [] }));
    await run('public', 'surfaces');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')[0]).toBe('surfaces: none');
  });

  it('passes the map through the JSON envelope unchanged', async () => {
    await run('--json', 'public', 'surfaces');
    expect(soleJson()).toEqual({ ok: true, data: map });
  });
});

describe('team CLI', () => {
  beforeEach(() => {
    h.listTenantTeam.mockReset().mockResolvedValue(ok({
      members: [{ userId: 'admin-user', email: 'Admin@example.test', name: null, role: 'admin' }],
    }));
    h.addTenantAdmin.mockReset().mockResolvedValue(ok({ status: 'invitation_sent' }));
    h.removeTenantAdmin.mockReset().mockResolvedValue(ok({ userId: 'admin-user' }));
  });

  it('lists staff in the JSON envelope', async () => {
    await run('--json', 'team', 'list');
    expect(h.listTenantTeam).toHaveBeenCalledOnce();
    expect(soleJson()).toMatchObject({ ok: true, data: { members: [{ userId: 'admin-user' }] } });
  });

  it('normalizes an address before adding an administrator', async () => {
    await run('--json', 'team', 'add', ' Admin@Example.test ');
    expect(h.addTenantAdmin).toHaveBeenCalledWith({ email: 'admin@example.test' });
    expect(soleJson()).toEqual({ ok: true, data: { status: 'invitation_sent' } });
  });

  it('resolves an address case-insensitively before removing its user id', async () => {
    await run('--json', 'team', 'remove', ' ADMIN@EXAMPLE.TEST ');
    expect(h.removeTenantAdmin).toHaveBeenCalledWith({ userId: 'admin-user' });
  });

  it('does not remove anything when the email is absent', async () => {
    await run('--json', 'team', 'remove', 'missing@example.test');
    expect(h.removeTenantAdmin).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(process.exitCode).toBe(5);
  });

  it('sends an organization-only address to the server, which answers organization_managed', async () => {
    h.listTenantTeam.mockResolvedValue(ok({
      members: [],
      organization: { id: 'org-1', slug: 'holding', name: 'Holding', members: [{ userId: 'org-user', email: 'org@example.test', name: null, role: 'owner', source: 'organization' }] },
    }));
    h.removeTenantAdmin.mockResolvedValue(err(appError('organization_managed', 'This access comes from the organization')));
    await run('--json', 'team', 'remove', 'org@example.test');
    expect(h.removeTenantAdmin).toHaveBeenCalledWith({ userId: 'org-user' });
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'organization_managed' } });
    expect(process.exitCode).toBe(32);
  });

  it('propagates owner-only authorization failures without attempting a removal', async () => {
    h.listTenantTeam.mockResolvedValue(err(appError('forbidden', 'Owner role required')));
    await run('--json', 'team', 'remove', 'admin@example.test');
    expect(h.removeTenantAdmin).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(4);
  });
});

describe('organization member CLI', () => {
  const member = { userId: 'member-user', email: 'member@example.test', role: 'owner', createdAt: '2026-11-15T12:00:00.000Z' };
  beforeEach(() => {
    h.listOrganizations.mockReset().mockResolvedValue(ok({
      organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', status: 'active', role: 'owner' }],
    }));
    h.addOrganizationMember.mockReset().mockResolvedValue(ok({ member, changed: true }));
    h.setOrganizationMemberRole.mockReset().mockResolvedValue(ok({ member, changed: false }));
    h.removeOrganizationMember.mockReset().mockResolvedValue(ok({ member, changed: true }));
  });

  it('adds a member with a normalised address and role in the selected organization', async () => {
    await run('--json', 'org', 'member', 'add', ' Member@Example.test ', '--role', 'owner', '--org', 'holding');
    expect(h.addOrganizationMember).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', email: 'member@example.test', role: 'owner' });
    expect(soleJson()).toEqual({ ok: true, data: { member, changed: true } });
  });

  it('changes a role and removes a member by address', async () => {
    await run('--json', 'org', 'member', 'role', 'member@example.test', '--role', 'admin', '--org', 'org-1');
    expect(h.setOrganizationMemberRole).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', email: 'member@example.test', role: 'admin' });
    logSpy.mockClear();
    await run('--json', 'org', 'member', 'remove', 'member@example.test', '--org', 'holding');
    expect(h.removeOrganizationMember).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', email: 'member@example.test' });
    expect(soleJson()).toEqual({ ok: true, data: { member, changed: true } });
  });

  it.each([
    ['add', 'member@example.test', '--org', 'holding'],
    ['role', 'member@example.test', '--role', 'member', '--org', 'holding'],
    ['remove', 'not-an-email', '--org', 'holding'],
  ])('refuses %s with a missing role, an unknown role or a malformed address before calling the API', async (...args) => {
    await run('--json', 'org', 'member', ...args);
    expect(h.addOrganizationMember).not.toHaveBeenCalled();
    expect(h.setOrganizationMemberRole).not.toHaveBeenCalled();
    expect(h.removeOrganizationMember).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('propagates the last-owner conflict with its exit code', async () => {
    h.removeOrganizationMember.mockResolvedValue(err(appError('conflict', 'The last owner of an organization cannot be demoted or removed')));
    await run('--json', 'org', 'member', 'remove', 'member@example.test', '--org', 'holding');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(process.exitCode).toBe(6);
  });
});

describe('organization settings, secrets and sources CLI', () => {
  const secret = { key: 'smtp.password', maskedPreview: '••••1234', updatedAt: '2026-11-15T12:00:00.000Z' };
  beforeEach(() => {
    h.listOrganizations.mockReset().mockResolvedValue(ok({
      organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', status: 'active', role: 'owner' }],
    }));
    h.updateOrganization.mockReset().mockResolvedValue(ok({ organization: { id: 'org-1' }, settings: {}, changed: true }));
    h.listOrganizationSecrets.mockReset().mockResolvedValue(ok({ secrets: [secret] }));
    h.setOrganizationSecret.mockReset().mockResolvedValue(ok({ secret }));
    h.deleteOrganizationSecret.mockReset().mockResolvedValue(ok({ key: 'smtp.password' }));
    h.listOrganizationWorkspaces.mockReset().mockResolvedValue(ok({ workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] }));
    h.getWorkspaceConfigSources.mockReset().mockResolvedValue(ok({ workspace: { id: 'tenant-acme' }, sources: [] }));
    h.switchOrganizationWorkspaceShippingSource.mockReset().mockResolvedValue(ok({ changed: true }));
    h.restoreWorkspaceShippingSource.mockReset().mockResolvedValue(ok({ changed: true }));
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('reads a secret value from the named environment variable and never takes it from arguments', async () => {
    vi.stubEnv('ORG_SMTP_PASSWORD', ' smtp-secret-1234 ');
    await run('--json', 'org', 'secret', 'set', 'smtp.password', '--value-env', 'ORG_SMTP_PASSWORD', '--org', 'holding');
    expect(h.setOrganizationSecret).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', key: 'smtp.password', value: 'smtp-secret-1234' });
    expect(soleJson()).toEqual({ ok: true, data: { secret } });
  });

  it.each([
    ['stripe.restrictedKey', '--value-env', 'ORG_SMTP_PASSWORD'],
    ['s3.accessKeyId', '--value-env', 'ORG_SMTP_PASSWORD'],
    ['shipx.organizationId', '--value-env', 'ORG_SMTP_PASSWORD'],
    ['shipx.token', '--value-env', 'ORG_SMTP_PASSWORD'],
    ['smtp.password', '--value-env', 'ORG_UNSET_VARIABLE'],
  ])('refuses secret set %s with %s before calling the API', async (...args) => {
    vi.stubEnv('ORG_SMTP_PASSWORD', 'smtp-secret-1234');
    await run('--json', 'org', 'secret', 'set', ...args, '--org', 'holding');
    expect(h.setOrganizationSecret).not.toHaveBeenCalled();
    const output = soleJson();
    expect(output).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(JSON.stringify(output)).not.toContain('smtp-secret-1234');
  });

  it('lists and deletes secrets, updates settings and shows workspace sources', async () => {
    await run('--json', 'org', 'secret', 'list', '--org', 'holding');
    expect(soleJson()).toEqual({ ok: true, data: { secrets: [secret] } });
    logSpy.mockClear();
    await run('--json', 'org', 'secret', 'delete', 'smtp.password', '--org', 'holding');
    expect(h.deleteOrganizationSecret).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', key: 'smtp.password' });
    logSpy.mockClear();
    await run('--json', 'org', 'update', '--org', 'holding', '--legal-name', 'Holding Ltd', '--legal-address', '', '--invoicing-provider', 'none', '--shipx-environment', 'production');
    expect(h.updateOrganization).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'org-1', update: { legalName: 'Holding Ltd', legalAddress: null, invoicingProvider: null, shipxEnvironment: 'production' },
    });
    logSpy.mockClear();
    await run('--json', 'org', 'workspace', 'sources', 'ACME', '--org', 'holding');
    expect(h.getWorkspaceConfigSources).toHaveBeenCalledExactlyOnceWith({ organizationId: 'org-1', tenantId: 'tenant-acme' });
  });

  it('refuses an update without settings or with an invalid sender before calling the API', async () => {
    await run('--json', 'org', 'update', '--org', 'holding');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    logSpy.mockClear();
    await run('--json', 'org', 'update', '--org', 'holding', '--shipx-sender', '{not json');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.updateOrganization).not.toHaveBeenCalled();
  });

  it('switches and restores shipping_carrier source in JSON and human modes and appends the refusal reason', async () => {
    await run('--json', 'org', 'workspace', 'source', 'set', 'ACME', '--org', 'holding', '--group', 'shipping_carrier', '--source', 'organization');
    expect(h.switchOrganizationWorkspaceShippingSource).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'org-1', tenantId: 'tenant-acme', group: 'shipping_carrier', source: 'organization',
    });
    expect(soleJson()).toEqual({ ok: true, data: { changed: true } });

    logSpy.mockClear();
    h.switchOrganizationWorkspaceShippingSource.mockResolvedValueOnce(ok({ changed: false }));
    await run('org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'shipping_carrier', '--source', 'workspace');
    expect(logSpy).toHaveBeenCalledWith('shipping source already in force');

    errorSpy.mockClear();
    h.switchOrganizationWorkspaceShippingSource.mockResolvedValueOnce(err(appError('conflict', 'Not usable', { reason: 'organization_shipping_unconfigured' })));
    await run('org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'shipping_carrier', '--source', 'organization');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('organization_shipping_unconfigured'));
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);

    logSpy.mockClear();
    process.exitCode = 0;
    await run('tenant', 'config-source', 'set', '--group', 'shipping_carrier', '--source', 'workspace');
    expect(h.restoreWorkspaceShippingSource).toHaveBeenCalledExactlyOnceWith({ group: 'shipping_carrier', source: 'workspace' });
    expect(logSpy).toHaveBeenCalledWith('shipping source switched');

    logSpy.mockClear();
    h.restoreWorkspaceShippingSource.mockClear();
    await run('--json', 'tenant', 'config-source', 'set', '--group', 'shipping_carrier', '--source', 'organization');
    expect(h.restoreWorkspaceShippingSource).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });
});

describe('tenant analytics settings', () => {
  it('passes all five analytics settings through the existing update path', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: {} }));
    await run('--json', 'tenant', 'settings-set',
      '--analytics-tag-id', 'G-ABCD123',
      '--analytics-meta-pixel-id', '12345678',
      '--analytics-consent-cookie-name', 'site_consent',
      '--analytics-consent-cookie-value', 'analytics:true',
      '--analytics-load-without-consent', 'true');
    expect(h.updateTenantSettings).toHaveBeenCalledWith({
      analyticsTagId: 'G-ABCD123',
      analyticsMetaPixelId: '12345678',
      analyticsConsentCookieName: 'site_consent',
      analyticsConsentCookieValue: 'analytics:true',
      analyticsLoadWithoutConsent: true,
    });
  });

  it('accepts empty strings to clear text settings and false to restore consent checks', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: {} }));
    await run('--json', 'tenant', 'settings-set',
      '--analytics-tag-id', '',
      '--analytics-meta-pixel-id', '',
      '--analytics-consent-cookie-name', '',
      '--analytics-consent-cookie-value', '',
      '--analytics-load-without-consent', 'false');
    expect(h.updateTenantSettings).toHaveBeenCalledWith({
      analyticsTagId: '',
      analyticsMetaPixelId: '',
      analyticsConsentCookieName: '',
      analyticsConsentCookieValue: '',
      analyticsLoadWithoutConsent: false,
    });
  });

  it('rejects an invalid consent switch value before calling the client', async () => {
    await run('--json', 'tenant', 'settings-set', '--analytics-load-without-consent', 'yes');
    expect(h.updateTenantSettings).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('prints all five analytics settings', async () => {
    h.getTenantSettings.mockResolvedValue(ok({ settings: {
      analyticsTagId: 'G-ABCDEF1234',
      analyticsMetaPixelId: '12345678',
      analyticsConsentCookieName: 'site_consent',
      analyticsConsentCookieValue: 'analytics:true',
      analyticsLoadWithoutConsent: false,
    } }));
    await run('tenant', 'settings');
    for (const line of [
      'analytics tag ID: G-ABCDEF1234',
      'analytics Meta Pixel ID: 12345678',
      'analytics consent cookie name: site_consent',
      'analytics consent cookie value: analytics:true',
      'analytics load without consent: false',
    ]) {
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(line));
    }
  });
});


describe('orders list CLI text', () => {
  const order = {
    id: 'order-12345678', createdAt: '2026-11-15T10:00:00.000Z', status: 'paid', amountCents: 9400, currency: 'PLN',
    kind: 'one_time', productTitle: 'Paperback', memberEmail: 'buyer@example.com',
  };
  const line = { productType: 'physical', grossCents: 4000, netCents: 3810, vatRate: 5, vatCents: 190, vatExemptionBasis: null, issuedCount: 0 };

  it('names a product line above one unit "2 × Title" and leaves out the delivery line', async () => {
    h.listOrders.mockResolvedValue(ok({ orders: [{ ...order, lines: [
      { ...line, productId: 'paperback', name: 'Paperback', quantity: 2 },
      { ...line, productId: 'poster', name: 'Poster', quantity: 1 },
      { ...line, productId: 'courier', name: 'Courier', productType: 'shipping', quantity: 1, issuedCount: null },
    ] }], total: 1, page: 1, pageSize: 20, sources: [] }));
    await run('orders', 'list');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('\t2 × Paperback; Poster\tbuyer@example.com\t'));
  });

  it('prints label_ready for a to-pack order with a bought label', async () => {
    h.listOrders.mockResolvedValue(ok({ orders: [{ ...order, fulfilmentStatus: 'to_pack', label: { carrier: 'inpost', trackingNumber: 'LABEL1234' } }], total: 1, page: 1, pageSize: 20, sources: [] }));
    await run('orders', 'list', '--fulfilment', 'to_pack');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('\tlabel_ready\t'));
  });

  it('shows the client reference only of an order that has one', async () => {
    h.listOrders.mockResolvedValue(ok({ orders: [{ ...order, clientReference: 'shop-cart-8812' }, { ...order, id: 'order-87654321' }], total: 2, page: 1, pageSize: 20, sources: [] }));
    await run('orders', 'list');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('\tbuyer@example.com\tref shop-cart-8812\t(order-12)\n'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('\tbuyer@example.com\t(order-87)\n'));
  });

  it('keeps the product title for orders of one unit per line', async () => {
    h.listOrders.mockResolvedValue(ok({ orders: [{ ...order, lines: [{ ...line, productId: 'paperback', name: 'Paperback (old title)', quantity: 1 }] }], total: 1, page: 1, pageSize: 20, sources: [] }));
    await run('orders', 'list');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('\tPaperback\tbuyer@example.com\t'));
  });
});

describe('orders changes CLI', () => {
  it('reads the change feed after a cursor and prints each change and the next cursor', async () => {
    h.orderChanges.mockResolvedValue(ok({ changes: [{ cursor: '9.4', order: {
      id: 'order-12345678', tenantId: 'workspace', memberId: 'member', productId: 'paperback', priceId: null, kind: 'one_time',
      status: 'paid', mode: 'live', amountCents: 9400, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null,
      discountCents: 0, createdAt: '2026-11-15T10:00:00.000Z', memberEmail: 'buyer@example.com', memberName: 'Buyer',
      productTitle: 'Paperback', couponCode: null, fulfilmentStatus: 'shipped',
    } }], nextCursor: '9.4' }));
    await run('orders', 'changes', '--after', '8.7', '--limit', '50', '--mode', 'live');
    expect(h.orderChanges).toHaveBeenCalledExactlyOnceWith({ after: '8.7', limit: 50, mode: 'live' });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('9.4\torder-12345678\tpaid\tshipped\nnext cursor: 9.4');
  });
});

describe('order attribution CLI', () => {
  it.each(['meta', 'none'])('passes --source %s and preserves attribution in JSON', async (source) => {
    const attribution = { utmSource: 'meta', utmMedium: 'paid', capturedAt: '2026-10-15T12:00:00.000Z' };
    h.listOrders.mockResolvedValue(ok({ orders: [{ id: 'order', attribution }], total: 1, page: 1, pageSize: 20, sources: ['meta'] }));
    await run('--json', 'orders', 'list', '--source', source);
    expect(h.listOrders).toHaveBeenCalledExactlyOnceWith({ source });
    expect(soleJson()).toMatchObject({ ok: true, data: { orders: [{ attribution }] } });
  });
});

it('distinguishes the campaign source none from missing attribution in CLI lists and exports', async () => {
  h.listOrders.mockResolvedValue(ok({ orders: [], total: 0, page: 1, pageSize: 20, sources: ['none'] }));
  h.exportOrders.mockResolvedValue(ok({ filename: 'orders.json', mimeType: 'application/json', content: '[]' }));
  await run('--json', 'orders', 'list', '--source', 'none', '--source-exact');
  expect(h.listOrders).toHaveBeenCalledExactlyOnceWith({ source: 'none', sourceMatch: 'exact' });
  await run('--json', 'orders', 'export', '--format', 'json', '--source', 'none', '--source-exact');
  expect(h.exportOrders).toHaveBeenCalledExactlyOnceWith({ format: 'json', source: 'none', sourceMatch: 'exact' });
});

it('passes the invoice, billing and sort flags to the order list and the export', async () => {
  h.listOrders.mockReset().mockResolvedValue(ok({ orders: [], total: 0, page: 1, pageSize: 20, sources: [] }));
  h.exportOrders.mockReset().mockResolvedValue(ok({ filename: 'orders.csv', mimeType: 'text/csv', content: '' }));
  const flags = ['--invoice', 'without', '--billing', 'company', '--invoice-requested', 'unknown', '--sort-by', 'amountCents', '--sort-direction', 'asc'];
  const filters = { invoice: 'without', billing: 'company', invoiceRequested: 'unknown', sortBy: 'amountCents', sortDirection: 'asc' };
  await run('--json', 'orders', 'list', ...flags);
  expect(h.listOrders).toHaveBeenCalledExactlyOnceWith(filters);
  await run('--json', 'orders', 'export', '--format', 'csv', ...flags);
  expect(h.exportOrders).toHaveBeenCalledExactlyOnceWith({ format: 'csv', ...filters });
  await run('--json', 'orders', 'list', '--billing', 'business');
  expect(h.listOrders).toHaveBeenCalledTimes(1);
  expect(process.exitCode).toBe(2);
});

it('omits the invoice-requested filter when the flag is not provided', async () => {
  h.listOrders.mockReset().mockResolvedValue(ok({ orders: [], total: 0, page: 1, pageSize: 20, sources: [] }));
  h.exportOrders.mockReset().mockResolvedValue(ok({ filename: 'orders.csv', mimeType: 'text/csv', content: '' }));
  await run('--json', 'orders', 'list');
  await run('--json', 'orders', 'export', '--format', 'csv');
  expect(h.listOrders).toHaveBeenCalledExactlyOnceWith({});
  expect(h.exportOrders).toHaveBeenCalledExactlyOnceWith({ format: 'csv' });
});

describe('shipping CLI', () => {
  it('creates and updates a shipped product with --delivery-method', async () => {
    await run('--json', 'product', 'create', '--title', 'Printed accessory', '--type', 'physical', '--price-cents', '4900', '--delivery-method', 'shipping');
    expect(h.createProduct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'physical', deliveryMethod: 'shipping' }));
    await run('--json', 'product', 'update', 'product-1', '--delivery-method', 'pickup');
    expect(h.updateProduct).toHaveBeenCalledExactlyOnceWith({ id: 'product-1', deliveryMethod: 'pickup' });
  });

  it('rejects an unknown delivery method before calling the server', async () => {
    await run('--json', 'product', 'create', '--title', 'Printed accessory', '--price-cents', '4900', '--delivery-method', 'drone');
    expect(h.createProduct).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('filters and exports orders that still need shipping', async () => {
    h.listOrders.mockReset().mockResolvedValue(ok({ orders: [], total: 0, page: 1, pageSize: 20, sources: [] }));
    h.exportOrders.mockReset().mockResolvedValue(ok({ filename: 'orders.csv', mimeType: 'text/csv', content: '' }));
    await run('--json', 'orders', 'list', '--fulfilment', 'to_pack');
    expect(h.listOrders).toHaveBeenCalledExactlyOnceWith({ fulfilmentStatus: 'to_pack' });
    await run('--json', 'orders', 'export', '--format', 'csv', '--fulfilment', 'to_pack');
    expect(h.exportOrders).toHaveBeenCalledExactlyOnceWith({ format: 'csv', fulfilmentStatus: 'to_pack' });
  });

  it('round-trips coupon gates from settings JSON into a full shipping-rate write', async () => {
    const rates = [{ id: 'invited', label: 'Invited collection', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] }];
    h.getTenantSettings.mockResolvedValue(ok({ settings: { shippingRates: rates } }));
    await run('--json', 'tenant', 'settings');
    const printed = logSpy.mock.calls.at(-1)?.[0];
    if (typeof printed !== 'string') throw new Error('Expected JSON settings');
    const envelope = JSON.parse(printed);
    expect(envelope.data.settings.shippingRates).toEqual(rates);
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { shippingRates: rates } }));
    await run('--json', 'tenant', 'settings-set', '--shipping-rates', JSON.stringify(envelope.data.settings.shippingRates));
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ shippingRates: rates });
  });

  it('sets shipping rates from inline JSON and the parcel locker map token', async () => {
    const rates = [{ id: 'locker', label: 'Parcel locker', amountCents: 1499, freeFromCents: 9900, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true }];
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { shippingRates: [{ ...rates[0], vatRatePercent: 23 }], inpostGeowidgetToken: 'public-token' } }));
    await run('tenant', 'settings-set', '--shipping-rates', JSON.stringify(rates), '--inpost-geowidget-token', 'public-token');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ shippingRates: [{ ...rates[0], vatRatePercent: 23 }], inpostGeowidgetToken: 'public-token' });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('shipping rates: locker Parcel locker 1499 (active)'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('InPost parcel locker map token: (set)'));
  });

  it('sets and clears the checkout return origins from a comma-separated list', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { checkoutReturnOrigins: ['https://shop.example.test', 'https://www.shop.example.test'] } }));
    await run('tenant', 'settings-set', '--checkout-return-origins', ' https://shop.example.test, https://www.shop.example.test ');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ checkoutReturnOrigins: ['https://shop.example.test', 'https://www.shop.example.test'] });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('checkout return origins: https://shop.example.test, https://www.shop.example.test'));
    h.updateTenantSettings.mockClear();
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { checkoutReturnOrigins: [] } }));
    await run('tenant', 'settings-set', '--checkout-return-origins', '');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ checkoutReturnOrigins: [] });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('checkout return origins: (none)'));
  });

  it('reports the refusal to enable cross-border VAT for a VAT-exempt seller with the taxonomy exit code', async () => {
    const crossBorderVat = { enabled: true, destinationTaxationChosen: false, ossRegistered: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: true };
    h.updateTenantSettings.mockResolvedValue(err(appError('validation', 'Cross-border VAT cannot be enabled for a VAT-exempt seller')));
    await run('--json', 'tenant', 'settings-set', '--cross-border-vat', JSON.stringify(crossBorderVat));
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ crossBorderVat });
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Cross-border VAT cannot be enabled for a VAT-exempt seller' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });

  it('sends only the cross-border VAT fields that were given and refuses unknown ones', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: {} }));
    await run('tenant', 'settings-set', '--cross-border-vat', '{"ossRegistered":true}');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ crossBorderVat: { ossRegistered: true } });
    await run('--json', 'tenant', 'settings-set', '--cross-border-vat', '{"enabled":true,"ossRegistred":true}');
    expect(h.updateTenantSettings).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
  });

  it('names the Union OSS scheme in the cross-border VAT line and in the option help', async () => {
    const crossBorderVat = { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true };
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { crossBorderVat } }));
    await run('tenant', 'settings-set', '--cross-border-vat', JSON.stringify(crossBorderVat));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('explicit destination choice false, Union OSS registered true'));
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await run('tenant', 'settings-set', '--help');
    const help = stdout.mock.calls.map(([chunk]) => String(chunk)).join('').replaceAll(/\s+/g, ' ');
    stdout.mockRestore();
    expect(help).toContain('ossRegistered means the Union OSS scheme only, not non-Union OSS or IOSS');
    expect(help).toContain('a field left out keeps its stored value');
  });

  it('sets the external storefront with its address and switches back to built-in', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } } }));
    await run('tenant', 'settings-set', '--storefront-mode', 'external', '--storefront-external-origin', ' https://shop.example.test ');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    expect(h.getTenantSettings).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('storefront: external (https://shop.example.test)'));
    h.updateTenantSettings.mockClear();
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'builtin', externalOrigin: null } } }));
    await run('tenant', 'settings-set', '--storefront-mode', 'builtin');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'builtin', externalOrigin: null } });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('storefront: built-in'));
  });

  it('keeps the stored external storefront address when only the mode is passed', async () => {
    h.getTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } } }));
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } } }));
    await run('tenant', 'settings-set', '--storefront-mode', 'external');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    h.updateTenantSettings.mockClear();
    await run('tenant', 'settings-set', '--storefront-external-origin', '');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'external', externalOrigin: null } });
    h.updateTenantSettings.mockClear();
    h.getTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'builtin', externalOrigin: null } } }));
    await run('tenant', 'settings-set', '--storefront-external-origin', '');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'builtin', externalOrigin: null } });
  });

  it('switches to the external storefront when only its address is passed', async () => {
    h.updateTenantSettings.mockResolvedValue(ok({ settings: { storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } } }));
    await run('tenant', 'settings-set', '--storefront-external-origin', 'https://shop.example.test');
    expect(h.updateTenantSettings).toHaveBeenCalledExactlyOnceWith({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    expect(h.getTenantSettings).not.toHaveBeenCalled();
  });

  it('refuses an external storefront address with the built-in mode or an unknown mode before calling the server', async () => {
    await run('--json', 'tenant', 'settings-set', '--storefront-mode', 'builtin', '--storefront-external-origin', 'https://shop.example.test');
    expect(process.exitCode).toBe(2);
    process.exitCode = undefined;
    await run('--json', 'tenant', 'settings-set', '--storefront-mode', 'hosted');
    expect(process.exitCode).toBe(2);
    expect(h.updateTenantSettings).not.toHaveBeenCalled();
  });

  it('rejects more than five shipping rates before calling the server', async () => {
    const rates = Array.from({ length: 6 }, (_, index) => ({ id: `rate-${index}`, label: 'Rate', amountCents: 100, carrier: 'other', pickupPoint: 'none', active: true }));
    await run('--json', 'tenant', 'settings-set', '--shipping-rates', JSON.stringify(rates));
    expect(h.updateTenantSettings).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
});

describe('staff refund CLI', () => {
  it('parses the refund flags and sends a partial refund with stock and the packing list kept', async () => {
    await run('order', 'refund', 'order-number', '--amount', '12.50', '--remainder', '40.99', '--reason', 'Damaged cover', '--request-key', 'retry-7', '--yes');
    expect(h.orderRefundPreview).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(h.createOrderRefund).toHaveBeenCalledExactlyOnceWith({
      orderId: 'order-number', requestKey: 'retry-7', amountCents: 1250, expectedRemainderCents: 4099, reason: 'Damaged cover', restock: false, removeFromPackingList: false,
      expectedShipmentState: { onPackingList: true, hasShipmentOrLabel: false },
    });
    expect(logSpy).toHaveBeenCalledWith('refund refund-1: 12.50 PLN (partial), pending\nrequest key: retry-7 (repeat with --request-key retry-7 to retry without a second refund)');
  });

  it('leaves the full-refund defaults to the server and refuses without --yes', async () => {
    await run('--json', 'orders', 'refund', 'order-number', '--request-key', 'auto-1');
    expect(h.createOrderRefund).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Refunding 40.99 PLN of order order-number cannot be undone; to confirm, repeat it as: order refund order-number --remainder 40.99 --request-key auto-1 --yes', details: { command: 'order refund order-number --remainder 40.99 --request-key auto-1 --yes' } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
    process.exitCode = 0;
    logSpy.mockClear();
    await run('order', 'refund', 'order-number', '--yes', '--remainder', '40.99');
    expect(h.createOrderRefund).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', requestKey: expect.stringMatching(/^cli-/), expectedAmountCents: 4099, expectedRemainderCents: 4099, expectedShipmentState: { onPackingList: true, hasShipmentOrLabel: false } });
  });

  it('prints the refund preview and puts an order back on the packing list', async () => {
    await run('--json', 'order', 'refund-preview', 'order-number');
    expect(soleJson()).toMatchObject({ ok: true, data: { orderId: 'order-number', remainderCents: 4099 } });
    logSpy.mockClear();
    await run('order', 'ship-anyway', 'order-number');
    expect(h.shipOrderAnyway).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(logSpy).toHaveBeenCalledWith('back on the packing list: order-number');
  });
});

describe('fulfilment CLI', () => {
  it('ships an order with the carrier and tracking number', async () => {
    await run('orders', 'ship', 'order-number', '--carrier', 'inpost', '--tracking', 'ABCD1234');
    expect(h.shipOrder).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', carrier: 'inpost', trackingNumber: 'ABCD1234' });
    expect(logSpy).toHaveBeenCalledWith('shipped: order-number (inpost ABCD1234)');
  });

  it('rejects an unknown carrier before calling the server and maps a second shipment to its exit code', async () => {
    await run('--json', 'orders', 'ship', 'order-number', '--carrier', 'dhl', '--tracking', 'ABCD1234');
    expect(h.shipOrder).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;
    h.shipOrder.mockResolvedValue(err(appError('fulfilment_conflict', 'Order has already been shipped')));
    await run('--json', 'orders', 'ship', 'order-number', '--carrier', 'other', '--tracking', 'RR123456789PL');
    expect(process.exitCode).toBe(27);
  });

  it('lists shipped orders and writes the packing list to a file', async () => {
    await run('--json', 'orders', 'list', '--fulfilment', 'shipped');
    expect(h.listOrders).toHaveBeenCalledExactlyOnceWith({ fulfilmentStatus: 'shipped' });
    await run('orders', 'packing-list', '--format', 'csv');
    expect(h.ordersPackingList).toHaveBeenCalledExactlyOnceWith({ format: 'csv', mode: 'live' });
    expect(logSpy).toHaveBeenCalledWith('order_number,paid_at');
    await run('--json', 'orders', 'packing-list', '--format', 'json');
    expect(h.ordersPackingList).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(2);
  });

  it('sends the requested payment mode with the packing list and rejects an unknown one', async () => {
    await run('--json', 'orders', 'packing-list', '--format', 'csv', '--mode', 'test', '--fulfilment', 'shipped');
    expect(h.ordersPackingList).toHaveBeenCalledExactlyOnceWith({ format: 'csv', mode: 'test', fulfilmentStatus: 'shipped' });
    await run('--json', 'orders', 'packing-list', '--format', 'csv', '--mode', 'live');
    expect(h.ordersPackingList).toHaveBeenLastCalledWith({ format: 'csv', mode: 'live' });
    await run('--json', 'orders', 'packing-list', '--format', 'csv', '--mode', 'staging');
    expect(h.ordersPackingList).toHaveBeenCalledTimes(2);
    expect(process.exitCode).toBe(2);
  });

  it('passes product safety information and variant fields to product create and update', async () => {
    const compliance = { manufacturerName: 'Example Workshop', manufacturerAddress: 'Example Street 1', manufacturerEmail: 'safety@example.com', modelIdentifier: 'STAND-1' };
    await run('--json', 'product', 'create', '--title', 'Printed stand', '--type', 'physical', '--price-cents', '4900',
      '--compliance', JSON.stringify(compliance), '--variant-group', 'printed-stand', '--variant-label', 'Black · ASA', '--variant-position', '3');
    expect(h.createProduct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      compliance: { ...compliance, manufacturerOutsideEu: false, safetyWarnings: '' }, variantGroup: 'printed-stand', variantLabel: 'Black · ASA', variantPosition: 3,
    }));
    await run('--json', 'product', 'update', 'product-1', '--compliance', 'null', '--clear-variant');
    expect(h.updateProduct).toHaveBeenCalledExactlyOnceWith({ id: 'product-1', compliance: null, variantGroup: null, variantLabel: null, variantPosition: null });
  });

  it('passes the responsible person of a manufacturer outside the EU and refuses it missing', async () => {
    const compliance = {
      manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road', manufacturerEmail: 'safety@example.com', modelIdentifier: 'LAMP-2',
      manufacturerOutsideEu: true,
    };
    const responsiblePerson = { responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Example Street 1, Warsaw', responsiblePersonEmail: 'eu-rep@example.com' };
    await run('--json', 'product', 'create', '--title', 'Lamp', '--type', 'physical', '--price-cents', '4900', '--compliance', JSON.stringify(compliance));
    expect(h.createProduct).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;
    await run('--json', 'product', 'update', 'product-1', '--compliance', JSON.stringify({ ...compliance, ...responsiblePerson }));
    expect(h.updateProduct).toHaveBeenCalledExactlyOnceWith({ id: 'product-1', compliance: { ...compliance, ...responsiblePerson, safetyWarnings: '' } });
  });

  it('rejects invalid product safety information before calling the server', async () => {
    await run('--json', 'product', 'create', '--title', 'Printed stand', '--price-cents', '4900', '--compliance', '{"manufacturerName":"Only a name"}');
    expect(h.createProduct).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
});

describe('product image-upload CLI', () => {
  const imageFile = async (name: string): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'product-image-'));
    const path = join(directory, name);
    await writeFile(path, new Uint8Array([137, 80, 78, 71]));
    return path;
  };

  it('uploads a gallery image and prints only its URL', async () => {
    const path = await imageFile('front.PNG');
    await run('product', 'image-upload', path);
    expect(h.uploadProductImage).toHaveBeenCalledExactlyOnceWith({
      kind: 'product-image', fileName: 'front.PNG', contentType: 'image/png', sizeBytes: 4, body: new Uint8Array([137, 80, 78, 71]),
    });
    expect(logSpy).toHaveBeenCalledExactlyOnceWith('/api/public/assets/product-image/1.png');
    expect(h.createProduct).not.toHaveBeenCalled();
    expect(h.updateProduct).not.toHaveBeenCalled();
    await rm(join(path, '..'), { recursive: true, force: true });
  });

  it('prints the upload result as JSON with --json and passes a server refusal through', async () => {
    const path = await imageFile('side.jpeg');
    await run('--json', 'product', 'image-upload', path);
    expect(soleJson()).toEqual({ ok: true, data: { url: '/api/public/assets/product-image/1.png' } });
    expect(h.uploadProductImage).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'side.jpeg', contentType: 'image/jpeg' }));
    logSpy.mockClear();
    h.uploadProductImage.mockResolvedValue(err(appError('forbidden', 'Not allowed')));
    await run('--json', 'product', 'image-upload', path);
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.forbidden);
    await rm(join(path, '..'), { recursive: true, force: true });
  });

  it('refuses a missing file and an unsupported type with the validation exit code before any upload', async () => {
    const gif = await imageFile('front.gif');
    for (const file of [join(gif, '..', 'missing.png'), gif]) {
      process.exitCode = 0;
      logSpy.mockClear();
      await run('--json', 'product', 'image-upload', file);
      expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.validation);
    }
    expect(h.uploadProductImage).not.toHaveBeenCalled();
    await rm(join(gif, '..'), { recursive: true, force: true });
  });
});

describe('personalisation CLI', () => {
  const engraving = { label: 'Add an engraving', inputLabel: 'Engraving text', condition: 'I understand a personalised item is made to my order.' };
  const settingFile = async (content: unknown): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'personalization-'));
    const path = join(directory, 'personalization.json');
    await writeFile(path, JSON.stringify(content));
    return path;
  };

  it('sends the personalisation file with product create and update, null for --no-personalization and nothing when neither is given', async () => {
    const path = await settingFile(engraving);
    await run('--json', 'product', 'create', '--title', 'Printed book', '--type', 'physical', '--price-cents', '4900', '--personalization-file', path);
    expect(h.createProduct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      personalization: { ...engraving, description: '', maxLength: 200 },
    }));
    await run('--json', 'product', 'update', 'product-1', '--personalization-file', path);
    expect(h.updateProduct).toHaveBeenLastCalledWith({ id: 'product-1', personalization: { ...engraving, description: '', maxLength: 200 } });
    await run('--json', 'product', 'update', 'product-1', '--no-personalization');
    expect(h.updateProduct).toHaveBeenLastCalledWith({ id: 'product-1', personalization: null });
    await run('--json', 'product', 'update', 'product-1', '--title', 'Renamed');
    expect(h.updateProduct).toHaveBeenLastCalledWith({ id: 'product-1', title: 'Renamed' });
    await rm(join(path, '..'), { recursive: true, force: true });
  });

  it('refuses an invalid personalisation file and both personalisation flags before calling the server', async () => {
    const invalid = await settingFile({ ...engraving, surchargeCents: 500 });
    await run('--json', 'product', 'create', '--title', 'Printed book', '--price-cents', '4900', '--personalization-file', invalid);
    expect(h.createProduct).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;
    await run('--json', 'product', 'update', 'product-1', '--personalization-file', invalid, '--no-personalization');
    expect(h.updateProduct).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    await rm(join(invalid, '..'), { recursive: true, force: true });
  });

  it.each([['--line1', 'Street 2'], ['--city', 'City'], ['--postal-code', '00-002'], ['--line2', 'Apartment 3']])('refuses incomplete delivery address flags %s', async (...args) => {
    await run('--json', 'order', 'delivery', 'order-number', ...args);
    expect(h.correctOrderDelivery).not.toHaveBeenCalled();
    expect(h.getOrder).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('--line1, --postal-code and --city together') } });
  });
  it('keeps the current second address line when its flag is omitted', async () => {
    await run('--json', 'order', 'delivery', 'order-number', '--line1', 'Street 2', '--postal-code', '00-002', '--city', 'Other City');
    expect(h.correctOrderDelivery).toHaveBeenCalledWith(expect.objectContaining({ address: { line1: 'Street 2', line2: 'Apartment 2', postalCode: '00-002', city: 'Other City' }, expected: { address: { line1: 'Street 1', line2: 'Apartment 2', postalCode: '00-001', city: 'City' } } }));
  });
  it('corrects delivery details through the order alias', async () => {
    await run('--json', 'order', 'delivery', 'order-number', '--phone', '500000000', '--recipient-name', 'Example Buyer', '--locker', 'ABC01M');
    expect(h.correctOrderDelivery).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', expected: { phone: null, recipientName: 'Original Buyer', pickupPoint: 'ABC02M' }, phone: '500000000', recipientName: 'Example Buyer', pickupPoint: { code: 'ABC01M' } });
    expect(soleJson()).toEqual({ ok: true, data: { order: { id: 'order-number' } } });
  });

  it('corrects the personalisation text of an order line through the order alias', async () => {
    await run('order', 'personalization', 'order-number', 'product-1', '--text', 'For Ann: with love');
    expect(h.correctOrderPersonalization).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', productId: 'product-1', text: 'For Ann: with love' });
    expect(logSpy).toHaveBeenCalledWith('corrected personalisation: order-number (product-1)');
    h.correctOrderPersonalization.mockResolvedValue(err(appError('validation', 'This order line has no personalisation')));
    await run('--json', 'orders', 'personalization', 'order-number', 'product-2', '--text', 'For Bo');
    expect(process.exitCode).toBe(2);
  });

  it('sends the requested personalisations with a checkout session and a simulated purchase', async () => {
    await run('--json', 'checkout', 'session', '--sales-link', 'link-1', '--product', 'product-1',
      '--personalization', 'product-1:For Ann: with love', '--personalization', 'product-2:For Bo', '--accept-condition');
    expect(h.createCheckoutSession).toHaveBeenCalledExactlyOnceWith({
      productId: 'product-1',
      salesLinkId: 'link-1',
      personalizations: [
        { productId: 'product-1', text: 'For Ann: with love', conditionAccepted: true },
        { productId: 'product-2', text: 'For Bo', conditionAccepted: true },
      ],
    });
    await run('--json', 'simulate-purchase', '--product', 'product-1', '--email', 'buyer@example.test', '--personalization', 'product-1:For Ann');
    expect(h.simulatePurchase).toHaveBeenCalledExactlyOnceWith({
      productId: 'product-1',
      email: 'buyer@example.test',
      personalizations: [{ productId: 'product-1', text: 'For Ann', conditionAccepted: false }],
    });
  });

  it('refuses a malformed personalisation, a condition acceptance without one and a personalised cart before calling the server', async () => {
    await run('--json', 'checkout', 'session', '--product', 'product-1', '--personalization', 'product-1');
    await run('--json', 'checkout', 'session', '--product', 'product-1', '--accept-condition');
    await run('--json', 'checkout', 'session', '--line', 'product-1:1', '--personalization', 'product-1:For Ann');
    await run('--json', 'simulate-purchase', '--product', 'product-1', '--email', 'buyer@example.test', '--accept-condition');
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect(h.createCartCheckoutSession).not.toHaveBeenCalled();
    expect(h.simulatePurchase).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
});

describe('InPost ShipX CLI', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('creates the shipment through the order alias and maps ShipX failures to their exit codes', async () => {
    await run('order', 'shipx', 'create', 'order-number');
    expect(h.shipxCreate).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', markShipped: false });
    expect(logSpy).toHaveBeenCalledWith('label ready; order still to pack: order-number (inpost 520000011395200025754311)');
    h.shipxCreate.mockResolvedValue(err(appError('shipx_unavailable', 'InPost ShipX is unavailable')));
    await run('--json', 'orders', 'shipx', 'create', 'order-number');
    expect(process.exitCode).toBe(28);
    process.exitCode = 0;
    h.shipxCreate.mockResolvedValue(err(appError('shipx_rejected', 'InPost rejected the shipment data')));
    await run('--json', 'orders', 'shipx', 'create', 'order-number');
    expect(process.exitCode).toBe(29);
  });

  it('treats whitespace around the bought and dispatched tracking numbers as immaterial', async () => {
    h.shipxCreate.mockResolvedValue(ok({
      order: { id: 'order-number', fulfilmentStatus: 'shipped', shipment: { carrier: 'inpost', trackingNumber: ' LABEL1234' } },
      shipment: { trackingNumber: 'LABEL1234 ' },
    }));
    await run('order', 'shipx', 'create', 'order-number');
    expect(logSpy).toHaveBeenCalledWith('shipped: order-number (inpost LABEL1234)');
  });

  it('warns when the bought label has no usable dispatch tracking number', async () => {
    h.shipxCreate.mockResolvedValue(ok({ order: { id: 'order-number', fulfilmentStatus: 'to_pack', label: null }, shipment: { trackingNumber: 'T1' } }));
    await run('order', 'shipx', 'create', 'order-number');
    expect(logSpy).toHaveBeenCalledWith('label bought, but its tracking number cannot be used for dispatch; check Manager Paczek: order-number (inpost T1)');
  });

  it.each([
    ['fulfilment_conflict', 'The order was marked as shipped meanwhile', { state: 'manual_shipped', trackingNumber: 'LABEL1234', shipxShipmentId: '1001' }, 27],
    ['conflict', 'The order left the packing list meanwhile', { trackingNumber: 'LABEL1234', shipxShipmentId: '1001' }, 6],
  ] as const)('reports the bought-label %s on stderr with a non-zero exit', async (code, message, details, exitCode) => {
    h.shipxCreate.mockResolvedValue(err(appError(code, message, details)));
    await run('order', 'shipx', 'create', 'order-number');
    expect(errorSpy).toHaveBeenCalledWith(`error(${code}): ${message}`);
    expect(logSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(exitCode);
  });

  it('passes the chosen parcel template and sending method and rejects unknown values', async () => {
    await run('order', 'shipx', 'create', 'order-number', '--parcel-template', 'large', '--sending-method', 'pop');
    expect(h.shipxCreate).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number', parcelTemplate: 'large', sendingMethod: 'pop', markShipped: false });
    await run('order', 'shipx', 'create', 'order-number', '--mark-shipped');
    expect(h.shipxCreate).toHaveBeenLastCalledWith({ orderId: 'order-number', markShipped: true });
    h.shipxCreate.mockClear();
    await run('--json', 'order', 'shipx', 'create', 'order-number', '--sending-method', 'branch');
    expect(process.exitCode).toBe(2);
    await run('--json', 'order', 'shipx', 'create', 'order-number', '--parcel-template', 'huge');
    expect(h.shipxCreate).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });

  it('discards an unconfirmed attempt and maps a running operation to the fulfilment conflict exit code', async () => {
    await run('order', 'shipx', 'discard', 'order-number');
    expect(h.shipxDiscard).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(logSpy).toHaveBeenCalledWith('discarded the unconfirmed InPost attempt of order-number');
    h.shipxDiscard.mockResolvedValue(err(appError('fulfilment_conflict', 'Another request is working on the InPost shipment')));
    await run('--json', 'order', 'shipx', 'discard', 'order-number');
    expect(process.exitCode).toBe(27);
  });

  it('writes the PDF label to the requested file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'shipx-label-'));
    const out = join(directory, 'label.pdf');
    await run('--json', 'order', 'shipx', 'label', 'order-number', '--out', out);
    expect(h.shipxLabel).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(await readFile(out, 'utf8')).toBe('%PDF-1.4');
    await rm(directory, { recursive: true, force: true });
  });

  it('shows the stored order readiness through the read route and refreshes it only on request', async () => {
    await run('order', 'shipx', 'show', 'order-number');
    expect(h.shipxShipment).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(h.shipxRefresh).not.toHaveBeenCalled();
    await run('--json', 'order', 'shipx', 'refresh', 'order-number');
    expect(h.shipxRefresh).toHaveBeenCalledExactlyOnceWith({ orderId: 'order-number' });
    expect(h.shipxShipment).toHaveBeenCalledTimes(1);
    h.shipxRefresh.mockResolvedValue(err(appError('forbidden', 'order:write is not permitted')));
    await run('--json', 'order', 'shipx', 'refresh', 'order-number');
    expect(process.exitCode).toBe(4);
  });

  it('shows carrier history with the tracking number and automatic dispatch outcome', async () => {
    h.shipmentTrackingHistory.mockResolvedValueOnce(ok({ events: [{
      id: 'event-1', provider: 'inpost_shipx', providerShipmentId: '123',
      source: 'poll', trackingNumber: 'PARCEL123', status: 'dispatched', rawStatus: 'collected_from_sender',
      occurredAt: '2026-11-08T10:00:00.000Z', receivedAt: '2026-11-08T10:10:00.000Z', shipped: true, emailQueued: true, details: {},
    }] }));
    await run('orders', 'tracking', 'order-number');
    expect(h.shipmentTrackingHistory).toHaveBeenCalledWith({ orderId: 'order-number' });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('poll inpost_shipx dispatched (collected_from_sender) PARCEL123 shipped email-queued'));
  });

  it.each(['inpost_shipx', 'furgonetka'] as const)('filters internal %s identifiers from tracking JSON', async (provider) => {
    const { createApiClient } = await vi.importActual<typeof ClientModule>('#core/client/index.js');
    const accountId = provider === 'inpost_shipx' ? '9876543210' : 'company-private';
    const api = createApiClient({
      baseUrl: 'https://api.example.org',
      fetchImpl: async () => Response.json({ ok: true, data: { events: [{
        id: 'event-1', provider, providerShipmentId: '123', providerEventId: JSON.stringify([provider, accountId, '123']),
        source: 'poll', trackingNumber: 'PARCEL123', status: 'in_transit', rawStatus: 'transit',
        occurredAt: '2026-11-08T10:00:00.000Z', receivedAt: '2026-11-08T10:10:00.000Z', shipped: true, emailQueued: true,
        details: { accountId },
      }] } }),
    });
    h.shipmentTrackingHistory.mockResolvedValueOnce(await api.shipmentTrackingHistory({ orderId: 'order-number' }));
    await run('--json', 'orders', 'tracking', 'order-number');
    const output = soleJson();
    expect(output).toMatchObject({ ok: true, data: { events: [{ id: 'event-1', provider, trackingNumber: 'PARCEL123' }] } });
    expect(JSON.stringify(output)).not.toContain('providerEventId');
    expect(JSON.stringify(output)).not.toContain(accountId);
  });

  it('shows the order readiness and configures the integration with a parsed sender', async () => {
    await run('orders', 'shipx', 'show', 'order-number');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('available: true'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('environment: sandbox'));
    const sender = { name: 'Anna Sender', email: 'shop@example.org', phone: '500600700', street: 'Factory Street', buildingNumber: '7', city: 'Warsaw', postCode: '00-001' };
    vi.stubEnv('SHIPX_PRODUCTION_TOKEN', 'token-5678');
    await run('--json', 'tenant', 'shipx-set', '--slot', 'production', '--organization-id', '1234', '--token-env', 'SHIPX_PRODUCTION_TOKEN', '--sender', JSON.stringify(sender));
    expect(h.shipxConfigure).toHaveBeenCalledExactlyOnceWith({
      production: { organizationId: '1234', token: 'token-5678' }, sender: { ...sender, company: null },
    });
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('token-5678');
    await run('--json', 'tenant', 'shipx-set', '--sender', '{"name":"Only a name"}');
    expect(h.shipxConfigure).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(2);
  });

  it('changes one ShipX connection named by --slot and the sender without a slot', async () => {
    await run('--json', 'tenant', 'shipx-set', '--slot', 'sandbox', '--clear-credentials');
    expect(h.shipxConfigure).toHaveBeenLastCalledWith({ sandbox: { clearCredentials: true } });
    await run('--json', 'tenant', 'shipx-set', '--sender', 'null');
    expect(h.shipxConfigure).toHaveBeenLastCalledWith({ sender: null });
    await run('tenant', 'shipx');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('production: not connected, organization id (not set), token (not set)'));
    expect(h.shipxConfigure).toHaveBeenCalledTimes(2);
  });

  it('sets the ShipX methods without a slot, restores point drop-off and shows both values', async () => {
    await run('--json', 'tenant', 'shipx-set', '--locker-sending-method', 'pop', '--courier-sending-method', 'dispatch_order');
    expect(h.shipxConfigure).toHaveBeenCalledExactlyOnceWith({ lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order' });
    await run('--json', 'tenant', 'shipx-set', '--courier-sending-method', 'pop');
    expect(h.shipxConfigure).toHaveBeenLastCalledWith({ courierSendingMethod: 'pop' });
    await run('tenant', 'shipx');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('locker sending method: parcel_locker\ncourier sending method: pop'));
  });

  it.each([
    [['--sending-method', 'pop']],
    [['--locker-sending-method', 'unsupported']],
    [['--locker-sending-method', 'account-default']],
    [['--courier-sending-method', 'parcel_locker']],
    [['--courier-sending-method', 'account-default']],
    [['--organization-id', '1234']],
    [['--clear-credentials']],
    [['--slot', 'production']],
    [['--slot', 'staging', '--organization-id', '1234']],
    [['--environment', 'production', '--organization-id', '1234']],
    [['--slot', 'production', '--token', 'token-5678']],
    [['--slot', 'production', '--token-env', 'SHIPX_TOKEN', '--token-stdin']],
  ])('refuses tenant shipx-set %j without calling the API', async (args) => {
    await run('--json', 'tenant', 'shipx-set', ...args);
    expect(h.shipxConfigure).not.toHaveBeenCalled();
    expect(process.exitCode).not.toBe(0);
  });

  it('passes the parcel template to product create and update', async () => {
    await run('--json', 'product', 'create', '--title', 'Printed stand', '--type', 'physical', '--delivery-method', 'shipping', '--price-cents', '4900', '--parcel-template', 'large');
    expect(h.createProduct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parcelTemplate: 'large' }));
    await run('--json', 'product', 'update', 'product-1', '--parcel-template', 'small');
    expect(h.updateProduct).toHaveBeenCalledExactlyOnceWith({ id: 'product-1', parcelTemplate: 'small' });
    await run('--json', 'product', 'update', 'product-1', '--parcel-template', 'huge');
    expect(h.updateProduct).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(2);
  });
});

const ownerProposal = {
  id: 'proposal-1', groupId: null, groupTitle: null, groupPosition: null, operation: 'product.update', target: { kind: 'product', id: 'product-1' },
  targetLabel: 'Handbook',
  input: { id: 'product-1', title: 'Renamed' }, effect: { title: { before: 'Handbook', after: 'Renamed' }, onHand: { delta: 5 } }, status: 'pending',
  proposedBy: { keyId: 'shop-key', keyName: 'Catalogue agent', keyState: 'active', issuerUserId: 'owner-1', issuerEmail: 'owner@acme.example.test', issuerIsVerifiedOwner: true },
  createdAt: '1998-08-01T00:00:00.000Z', expiresAt: '1998-08-31T00:00:00.000Z', decidedByUserId: null, decidedByEmail: null, decidedAt: null,
  decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
};

describe('owner change proposal commands', () => {
  it('lists the workspace proposals with status and paging options', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [ownerProposal], nextCursor: 'proposal-1' }));
    await run('proposals', 'list', '--status', 'pending', '--limit', '10', '--cursor', 'proposal-0');
    expect(h.listChangeProposals).toHaveBeenCalledWith({ status: 'pending', cursor: 'proposal-0', limit: 10 });
    expect(logSpy).toHaveBeenCalledWith(
      '1998-08-01T00:00:00.000Z\tpending\tproduct.update\tproduct:product-1\tCatalogue agent\t-\t(proposal-1)\nnext: --cursor proposal-1',
    );
  });
  it('shows the group of each listed item and filters by group', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [{ ...ownerProposal, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: 2 }], nextCursor: null }));
    await run('proposals', 'list', '--group', 'group-1');
    expect(h.listChangeProposals).toHaveBeenCalledWith({ groupId: 'group-1' });
    expect(logSpy).toHaveBeenCalledWith(
      '1998-08-01T00:00:00.000Z\tpending\tproduct.update\tproduct:product-1\tCatalogue agent\tgroup Spring launch #2 (group-1)\t(proposal-1)',
    );
  });
  it('lists the decided proposals, the filter the history page uses', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [], nextCursor: null }));
    await run('proposals', 'list', '--status', 'decided');
    expect(h.listChangeProposals).toHaveBeenCalledWith({ status: 'decided' });
    expect(logSpy).toHaveBeenCalledWith('no change proposals');
  });
  it('names the decided filter in the list help', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run('proposals', 'list', '--help');
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/expired,\s+or\s+decided\s+\(every\s+proposal\s+no\s+longer\s+waiting\)/));
    output.mockRestore();
  });
  it('refuses an unknown status before calling the API', async () => {
    h.listChangeProposals.mockReset();
    await run('--json', 'proposals', 'list', '--status', 'approved');
    expect(h.listChangeProposals).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('marks a proposal of an operation or target kind this version cannot apply in the list and the detail', async () => {
    const later = { ...ownerProposal, id: 'proposal-later', operation: 'space.update', target: { kind: 'space', id: 'space-1' } };
    const misfiled = { ...ownerProposal, id: 'proposal-misfiled', target: { kind: 'space', id: 'space-2' } };
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [later, misfiled, ownerProposal], nextCursor: null }));
    await run('proposals', 'list');
    expect(logSpy).toHaveBeenCalledWith([
      '1998-08-01T00:00:00.000Z\tpending\tspace.update (unknown to this version, cannot be applied)\tspace:space-1\tCatalogue agent\t-\t(proposal-later)',
      '1998-08-01T00:00:00.000Z\tpending\tproduct.update (cannot be applied by this version)\tspace:space-2\tCatalogue agent\t-\t(proposal-misfiled)',
      '1998-08-01T00:00:00.000Z\tpending\tproduct.update\tproduct:product-1\tCatalogue agent\t-\t(proposal-1)',
    ].join('\n'));
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...later, events: [] } }));
    await run('proposals', 'show', 'proposal-later');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed[0]).toBe('proposal proposal-later: space.update [pending] (unknown to this version, cannot be applied)');
    expect(printed).toContain('target: space space-1');
  });
  const SPOOFING = 'x\u001b[2J\u009b\u202e\u2028\\y';
  const SPOOFING_SHOWN = 'x\\u001b[2J\\u009b\\u202e\\u2028\\\\y';
  it('prints a stored operation, target kind and event note with control and direction characters as visible escapes, and keeps them in JSON', async () => {
    expect(SPOOFING_SHOWN).toBe(String.raw`x\u001b[2J\u009b\u202e\u2028\\y`);
    const spoofed = { ...ownerProposal, id: 'proposal-spoofed', operation: 'space.update', target: { kind: `course${SPOOFING}`, id: 'space-1' } };
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [spoofed], nextCursor: null }));
    await run('proposals', 'list');
    expect(logSpy).toHaveBeenCalledWith(
      `1998-08-01T00:00:00.000Z\tpending\tspace.update (unknown to this version, cannot be applied)\tcourse${SPOOFING_SHOWN}:space-1\tCatalogue agent\t-\t(proposal-spoofed)`,
    );
    logSpy.mockClear();
    const note = `This release applies the operation "product.update" only to a product target, not to a "course${SPOOFING}" target, so the proposal cannot be applied; nothing was changed`;
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...spoofed, status: 'stale', events: [
      { sequence: 1, kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note, at: '1998-08-02T00:00:00.000Z' },
    ] } }));
    await run('proposals', 'show', 'proposal-spoofed');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toContain(`target: course${SPOOFING_SHOWN} space-1`);
    expect(printed.at(-1)).toBe(`  1998-08-02T00:00:00.000Z\tstale\towner-1\t${note.replace(SPOOFING, SPOOFING_SHOWN)}`);
    expect(['\u001b', '\u009b', '\u202e', '\u2028'].filter((character) => printed.join('\n').includes(character))).toEqual([]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-spoofed');
    expect(soleJson()).toMatchObject({ ok: true, data: { proposal: { target: { kind: `course${SPOOFING}` }, events: [{ note }] } } });
  });
  it('prints a stored target id and a decision note with control and direction characters as visible escapes outside the history, and keeps them in JSON', async () => {
    const opaque = { ...ownerProposal, id: 'proposal-opaque', operation: 'space.update', target: { kind: 'space', id: `lesson${SPOOFING}` }, status: 'rejected', decisionNote: `Later${SPOOFING}` };
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [opaque], nextCursor: null }));
    await run('proposals', 'list');
    expect(logSpy).toHaveBeenCalledWith(
      `1998-08-01T00:00:00.000Z\trejected\tspace.update (unknown to this version, cannot be applied)\tspace:lesson${SPOOFING_SHOWN}\tCatalogue agent\t-\t(proposal-opaque)`,
    );
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...opaque, events: [] } }));
    await run('proposals', 'show', 'proposal-opaque');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toContain(`target: space lesson${SPOOFING_SHOWN}`);
    expect(printed).toContain(`decision note: Later${SPOOFING_SHOWN}`);
    expect(['\u001b', '\u009b', '\u202e', '\u2028'].filter((character) => printed.join('\n').includes(character))).toEqual([]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-opaque');
    expect(soleJson()).toMatchObject({ ok: true, data: { proposal: { target: { id: `lesson${SPOOFING}` }, decisionNote: `Later${SPOOFING}` } } });
  });
  it('says why an approval of a proposal this version cannot apply ended stale, without blaming the live state', async () => {
    const misfiled = { ...ownerProposal, id: 'proposal-misfiled', target: { kind: 'price', id: 'price-1' }, status: 'stale' };
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: misfiled }));
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...misfiled, events: [] } }));
    await run('proposals', 'approve', 'proposal-misfiled');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed[0]).toBe('stale: This release applies the operation "product.update" only to a product target, not to a "price" target, so the proposal cannot be applied; nothing was changed. This version cannot apply this proposal, so the change needs a new proposal.');
    expect(printed.join('\n')).not.toContain('live state');
    expect(printed[0]).not.toMatch(/reject|decide/iu);
    expect(printed[1]).toBe('proposal proposal-misfiled: product.update [stale] (cannot be applied by this version)');
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });
  it('shows one proposal with its before/after effect and history', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, events: [
      { sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'shop-key', note: null, at: '1998-08-01T00:00:00.000Z' },
    ] } }));
    await run('proposals', 'show', 'proposal-1');
    expect(h.getChangeProposal).toHaveBeenCalledWith({ id: 'proposal-1' });
    const printed = String(logSpy.mock.calls[0]?.[0]);
    expect(printed).toContain('  title: "Handbook" -> "Renamed"');
    expect(printed).toContain('  onHand: +5');
    expect(printed).toContain('proposed by key: Catalogue agent (shop-key, active), issued by owner-1');
    expect(printed).toContain('  1998-08-01T00:00:00.000Z\tproposed\tshop-key');
  });
  it('lists the file a proposal attaches, its copy source and, while it is pending, whether it is held and how to download it', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'download.add', events: [], proposedFiles: [
      { id: 'staged-1', available: true, copiedFrom: { productId: 'product-2', productTitle: 'Field guide', versionNumber: 2 } },
    ] } }));
    await run('proposals', 'show', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toContain('files:');
    expect(printed).toContain('  staged-1: held by this proposal; copy of version 2 of Field guide (product-2)');
    expect(printed).toContain('    download it with: together proposals file proposal-1 staged-1 --out <path>');
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'download.add', events: [], proposedFiles: [
      { id: 'staged-1', available: false, copiedFrom: null },
    ] } }));
    await run('proposals', 'show', 'proposal-1');
    const gone = String(logSpy.mock.calls[0]?.[0]);
    expect(gone).toContain('  staged-1: no longer available; approving changes nothing');
    expect(gone).not.toContain('download it with');
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'download.add', status: 'applied', events: [], proposedFiles: [
      { id: 'staged-1', available: false, copiedFrom: null },
    ] } }));
    await run('proposals', 'show', 'proposal-1');
    const applied = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(applied).toContain('  staged-1');
    expect(applied.join('\n')).not.toContain('no longer available');
  });
  it('prints the review of a sender proposal: all eight fields now and after approval, and only the other effect fields generically', async () => {
    const sender = { name: 'Studio Parcels', company: null, email: 'parcels@studio.example.org', phone: '600100300', street: 'Main', buildingNumber: '12/4', city: 'Warsaw', postCode: '00-950' };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'shipx.set-sender', target: { kind: 'settings', id: null }, events: [],
      input: { sender },
      effect: { senderDigest: { before: 'digest-before', after: 'digest-after' }, senderPhone: { before: '600100200', after: '600100300' } },
    } }));
    await run('proposals', 'show', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const start = printed.indexOf('InPost sender (now -> after approval):');
    expect(start).toBeGreaterThan(0);
    expect(printed.slice(start + 1, start + 9)).toEqual([
      '  name: "Studio Parcels" -> "Studio Parcels" (unchanged)',
      '  company: (no company) -> (no company) (unchanged)',
      '  e-mail: "parcels@studio.example.org" -> "parcels@studio.example.org" (unchanged)',
      '  phone: "600100200" -> "600100300" (changed)',
      '  street: "Main" -> "Main" (unchanged)',
      '  building number: "12/4" -> "12/4" (unchanged)',
      '  city: "Warsaw" -> "Warsaw" (unchanged)',
      '  post code: "00-950" -> "00-950" (unchanged)',
    ]);
    expect(printed).not.toContain('effect:');
    expect(printed.join('\n')).not.toContain('digest-before');

    logSpy.mockClear();
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'shipx.set-sender', target: { kind: 'settings', id: null }, input: { sender },
        effect: { senderPhone: { before: '600100200', after: '600100300' }, giftWrap: { before: false, after: true } } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group).toContain('  InPost sender (now -> after approval):');
    expect(group).toContain('    phone: "600100200" -> "600100300" (changed)');
    expect(group).toContain('  giftWrap: false -> true');
    expect(group.join('\n')).not.toContain('senderPhone');
  });
  it('prints a new course and a course rename as text, with hidden characters of stored names labelled and the public page named only for a public course', async () => {
    const created = {
      exists: { before: false, after: true }, name: { before: null, after: 'Field "course"\u202e' }, description: { before: null, after: '' },
      publiclyVisible: { before: null, after: false }, archived: { before: null, after: false }, moduleOrder: { before: null, after: [] },
    };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'course.create', target: { kind: 'course', id: null }, events: [],
      input: { name: 'Field course' }, effect: created } }));
    await run('proposals', 'show', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toEqual(expect.arrayContaining([
      'target: course (new)',
      String.raw`new course: "Field \"course\"[U+202E]"`,
      '  private, not archived, without modules or lessons and not on the public course list; staff see it at once, and a signed-in member of the workspace who has its id can read its name',
    ]));
    expect(printed.join('\n')).not.toContain('nobody');
    expect(printed).not.toContain('effect:');
    expect(printed.join('\n')).not.toContain('\u202e');

    const rename = { ...ownerProposal, operation: 'course.update', target: { kind: 'course', id: 'course-1' }, events: [], targetLabel: 'Intro', input: { id: 'course-1', name: 'Basics' },
      effect: { name: { before: 'Intro', after: 'Basics' } } };
    for (const [targetCourse, line] of [
      [{ publiclyVisible: true, archived: false }, '  the course is public, so its public page shows the new name'],
      [undefined, '  if the course is public and not archived when this is approved, its public page shows the new name'],
      [{ publiclyVisible: true, archived: true }, null],
      [{ publiclyVisible: false, archived: false }, null],
    ] as const) {
      logSpy.mockClear();
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...rename, ...(targetCourse === undefined ? {} : { targetCourse }) } }));
      await run('proposals', 'show', 'proposal-1');
      const shown = String(logSpy.mock.calls[0]?.[0]).split('\n');
      const start = shown.indexOf('course name (now -> after approval): "Intro" -> "Basics"');
      expect(start).toBeGreaterThan(0);
      if (line === null) expect(shown.join('\n')).not.toContain('public page');
      else expect(shown[start + 1]).toBe(line);
    }
  });
  it('prints a course archive with its review sentences and no kept entry as a change', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'course.archive', target: { kind: 'course', id: 'course-1' }, events: [],
      input: { courseId: 'course-1' },
      effect: {
        archived: { before: false, after: true }, publiclyVisible: { before: true, after: true },
        previewLessonIds: { before: ['lesson-1'], after: ['lesson-1'] }, previewsOpenElsewhere: { before: [], after: [] },
      },
      accessLabels: { courses: [], modules: [], lessons: [{ id: 'lesson-1', title: 'Taste \u202e' }] } } }));
    await run('proposals', 'show', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const start = printed.indexOf('course (now -> after approval):');
    expect(printed.slice(start, start + 6)).toEqual([
      'course (now -> after approval):',
      '  archived: no -> yes',
      'once you approve:',
      String.raw`  The course page closes: it leaves the public course list, visitors can no longer open it, and the preview lesson "Taste [U+202E]" stops being open to anyone on the internet.`,
      '  An archived course is not on the course list of any member.',
      '  A signed-in member of this workspace who has its address can still see its name and outline.',
    ]);
    expect(printed).not.toContain('effect:');
    expect(printed.join('\n')).not.toContain('previewsOpenElsewhere');
  });
  it('names a course an earlier item of the group creates as such under names:, not as gone', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Field course' }, effect: { name: { before: null, after: 'Field course' } } }),
      groupItem(2, { operation: 'product.set-access', input: { id: 'product-1', accessItems: [{ level: 'course', courseId: '$proposal:proposal-1' }] },
        effect: { accessItems: { before: [], after: [{ level: 'course', courseId: '$proposal:proposal-1' }] } },
        accessLabels: { courses: [{ id: '$proposal:proposal-1', title: null }], modules: [], lessons: [] } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group).toContain('    course $proposal:proposal-1: "Field course" (proposed in an earlier item of this group)');
    expect(group.join('\n')).not.toContain('no longer exists');
  });
  it('names a granted course by its final name in the group, for a new product and for set-access, labelled in text and as stored in JSON', async () => {
    const live = 'course-live';
    const created = '$proposal:proposal-1';
    const grants = [{ level: 'course', courseId: created }, { level: 'course', courseId: live }];
    const accessLabels = { courses: [{ id: created, title: null }, { id: live, title: 'Live \u202ecourse' }], modules: [], lessons: [] };
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Field course' }, effect: { name: { before: null, after: 'Field course' } } }),
      groupItem(2, { operation: 'course.update', target: { kind: 'course', id: live }, targetLabel: 'Live ‮course', input: { id: live, name: 'Live, renamed' },
        effect: { name: { before: 'Live \u202ecourse', after: 'Live, renamed' } } }),
      groupItem(3, { operation: 'course.update', target: { kind: 'course', id: created }, input: { id: created, name: 'Field "course"\u202e' },
        effect: { name: { before: 'Field course', after: 'Field "course"\u202e' } } }),
      groupItem(4, { operation: 'product.set-access', input: { id: 'product-1', accessItems: grants },
        effect: { accessItems: { before: [], after: grants } }, accessLabels }),
      groupItem(5, { operation: 'product.create', target: { kind: 'product', id: null }, input: { title: 'Pack', accessItems: [...grants, { level: 'course', courseId: 'course-other' }] },
        effect: { exists: { before: false, after: true }, accessItems: { before: null, after: [...grants, { level: 'course', courseId: 'course-other' }] } } }),
      groupItem(6, { operation: 'course.update', target: { kind: 'course', id: live }, targetLabel: 'Live ‮course', input: { id: live, name: 'Live \u001b[2J final' },
        effect: { name: { before: 'Live, renamed', after: 'Live \u001b[2J final' } } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const createdLine = String.raw`    course $proposal:proposal-1: "Field \"course\"[U+202E]" (proposed in an earlier item of this group)`;
    const liveLine = '    course course-live: "Live [U+001B][2J final" (name proposed in this group)';
    expect(group.filter((line) => line === createdLine)).toHaveLength(2);
    expect(group.filter((line) => line === liveLine)).toHaveLength(2);
    expect(['\u001b', '\u202e'].filter((character) => group.join('\n').includes(character))).toEqual([]);
    expect(group.join('\n')).not.toContain('course course-other:');
    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    expect(soleJson()).toMatchObject({ ok: true, data: { group: { items: [{}, {}, {}, { effect: { accessItems: { after: grants } }, accessLabels }, { input: { accessItems: [{ courseId: created }, { courseId: live }, {}] } }, {}] } } });
  });
  it('labels each hidden character of a created course, its later name, a live lesson and a new lesson once, in the whole group view', async () => {
    const created = '$proposal:proposal-1';
    const grants = [{ level: 'course', courseId: created }, { level: 'lessons', courseId: 'course-live', lessonIds: ['lesson-1'] }];
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Cera\u00ADmics' }, effect: { name: { before: null, after: 'Cera\u00ADmics' } } }),
      groupItem(2, { operation: 'course.update', target: { kind: 'course', id: created }, input: { id: created, name: 'Pottery\u2060' },
        effect: { name: { before: 'Cera\u00ADmics', after: 'Pottery\u2060' } } }),
      groupItem(3, { operation: 'lesson.create', target: { kind: 'lesson', id: null }, input: { name: 'Gl\u{E0041}aze' },
        effect: { exists: { before: false, after: true }, name: { before: null, after: 'Gl\u{E0041}aze' }, isPreview: { before: null, after: false }, contentBlocks: { before: null, after: 0 } } }),
      groupItem(4, { operation: 'product.set-access', input: { id: 'product-1', accessItems: grants }, effect: { accessItems: { before: [], after: grants } },
        accessLabels: { courses: [{ id: created, title: null }, { id: 'course-live', title: 'Live' }], modules: [], lessons: [{ id: 'lesson-1', title: 'Cl\u200Bay' }] } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed.slice(printed.indexOf('item 1: course.create [pending] course (new) (proposal-1)'), printed.findIndex((line) => line.startsWith('items digest:')))).toEqual([
      'item 1: course.create [pending] course (new) (proposal-1)',
      '  new course: "Cera[U+00AD]mics"',
      'item 2: course.update [pending] course $proposal:proposal-1 (proposal-2)',
      '  course name (recorded before -> proposed): "Cera[U+00AD]mics" -> "Pottery[U+2060]"',
      'item 3: lesson.create [pending] lesson (new) (proposal-3)',
      '  lesson (now -> after approval):',
      '    name: (none) -> "Gl[U+E0041]aze"',
      '  once you approve:',
      '    A new lesson "Gl[U+E0041]aze" is created.',
      '    It has no content and is not a preview lesson; this step places it in no module.',
      '    No member\'s grants change; staff can open the new lessons.',
      'item 4: product.set-access [pending] product product-1 (proposal-4)',
      `  accessItems: [] -> ${JSON.stringify(grants)}`,
      '  names:',
      '    course $proposal:proposal-1: "Pottery[U+2060]" (proposed in an earlier item of this group)',
      '    course course-live: Live',
      '    lesson lesson-1: Cl[U+200B]ay',
    ]);
  });
  it('prints a live course title under names: with control and direction characters labelled', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'product.set-access', events: [],
      effect: { accessItems: { before: [], after: [{ level: 'course', courseId: 'course-1' }] } },
      accessLabels: { courses: [{ id: 'course-1', title: 'Intro \u202ecourse' }], modules: [], lessons: [] } } }));
    await run('proposals', 'show', 'proposal-1');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')).toContain('  course course-1: Intro [U+202E]course');
  });
  it('claims no public page for a rename recorded on a public course that is archived now, and says approving changes nothing', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: {
      ...ownerProposal, operation: 'course.update', target: { kind: 'course', id: 'course-1' }, events: [], targetLabel: 'Intro', input: { id: 'course-1', name: 'Basics' },
      effect: { name: { before: 'Intro', after: 'Basics' }, publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } },
      targetCourse: { publiclyVisible: true, archived: true },
    } }));
    await run('proposals', 'show', 'proposal-1');
    const shown = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const start = shown.indexOf('course name (recorded before -> proposed): "Intro" -> "Basics"');
    expect(shown[start + 1]).toBe('  the course was made public or private, or archived or restored, after this was proposed; in its current state, approving would not apply this rename');
    expect(shown.join('\n')).not.toContain('public page');
  });
  it('keeps the stored names of a single course proposal unescaped in JSON', async () => {
    const effect = { name: { before: 'Intro \u202e"course"', after: 'Basics \u001b[2J' }, publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } };
    const rename = { ...ownerProposal, operation: 'course.update', target: { kind: 'course', id: 'course-1' }, events: [], input: { id: 'course-1', name: 'Basics \u001b[2J' }, effect };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: rename }));
    await run('--json', 'proposals', 'show', 'proposal-1');
    expect(soleJson()).toEqual({ ok: true, data: { proposal: rename } });
    const created = { ...ownerProposal, operation: 'course.create', target: { kind: 'course', id: null }, events: [], input: { name: 'Field \u202ecourse' },
      effect: { exists: { before: false, after: true }, name: { before: null, after: 'Field \u202ecourse' } } };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: created }));
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-1');
    expect(soleJson()).toEqual({ ok: true, data: { proposal: created } });
  });
  it('says created by an earlier item only for a creation earlier in the shown group, and names any other reference for what it is', async () => {
    const grant = (position: number, courseId: string) => groupItem(position, {
      operation: 'product.set-access', input: { id: 'product-1', accessItems: [{ level: 'course', courseId }] },
      effect: { accessItems: { before: [], after: [{ level: 'course', courseId }] } },
      accessLabels: { courses: [{ id: courseId, title: null }], modules: [], lessons: [] },
    });
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      grant(1, '$proposal:proposal-2'),
      groupItem(2, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Field course' }, effect: { name: { before: null, after: 'Field course' } } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group).toContain('    course $proposal:proposal-2: a reference to an item of its group');
    expect(group.join('\n')).not.toContain('created by an earlier item');
    logSpy.mockClear();
    const ungrouped = { ...grant(1, '$proposal:proposal-9'), groupId: null, groupTitle: null, groupPosition: null };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: ungrouped }));
    await run('proposals', 'show', 'proposal-1');
    const shown = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(shown).toContain('  course $proposal:proposal-9: no longer exists');
    expect(shown.join('\n')).not.toContain('created by an earlier item');
  });
  it.each(['course.archive', 'course.restore'] as const)('checks both grant previews at their own steps around %s', async (operation) => {
    const startsArchived = operation === 'course.restore';
    const accessItems = [{ level: 'course', courseId: 'course-1' }];
    const course = {
      operation, target: { kind: 'course', id: 'course-1' }, input: { courseId: 'course-1' },
      effect: { archived: { before: startsArchived, after: !startsArchived } },
    };
    for (const grantOperation of ['product.create', 'product.set-access']) {
      const grant = {
        operation: grantOperation,
        target: { kind: 'product', id: grantOperation === 'product.create' ? null : 'product-1' },
        input: { title: 'Pack', accessItems },
        effect: { accessItems: { before: grantOperation === 'product.create' ? null : [], after: accessItems } },
        accessLabels: { courses: [{ id: 'course-1', title: 'Intro' }], archivedCourses: startsArchived ? ['course-1'] : [], modules: [], lessons: [] },
      };
      const warning = 'warning: the ' + (grantOperation === 'product.create' ? 'initial' : 'requested') + ' access grant does not pass';
      for (const [steps, refused] of [[[course, grant], !startsArchived], [[grant, course], startsArchived]] as const) {
        logSpy.mockClear();
        h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', steps.map((step, index) => groupItem(index + 1, step))) }));
        await run('proposals', 'group', 'show', 'group-1');
        const output = String(logSpy.mock.calls[0]?.[0]).split('\n');
        expect(output.some((line) => line.trimStart().startsWith(warning))).toBe(refused);
        expect(output).toContain(`    course course-1: Intro${refused ? ' (archived)' : ''}`);
      }
    }
  });

  it('keeps the initial grant warning and marks a later list as proposed in the group', async () => {
    const original = [{ level: 'course', courseId: 'course-old' }];
    const later = [{ level: 'course', courseId: 'course-new' }];
    const items = [
      groupItem(1, { operation: 'product.create', target: { kind: 'product', id: null }, input: { title: 'Pack' },
        effect: { accessItems: { before: null, after: original } },
        accessLabels: { courses: [{ id: 'course-old', title: 'Old course' }], archivedCourses: ['course-old'], modules: [], lessons: [] } }),
      groupItem(2, { operation: 'product.set-access', target: { kind: 'product', id: '$proposal:proposal-1' },
        input: { id: '$proposal:proposal-1', accessItems: later }, effect: { accessItems: { before: original, after: later } },
        accessLabels: { courses: [{ id: 'course-new', title: 'New course' }], modules: [], lessons: [] } }),
    ];
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', items) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group).toContain('  warning: the initial access grant does not pass the shop’s check; as things stand, approving would apply no changes');
    expect(group).toContain('    course course-old: Old course (archived)');
    expect(group).toContain('  the access list is proposed only; it applies only if the whole group succeeds');
    expect(group).toContain('    course course-new: New course');
  });

  it('gives the audience line of a course renamed twice in a group only to its last rename, and keeps the raw names in JSON', async () => {
    const reach = { publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } };
    const items = [
      groupItem(1, { operation: 'course.update', target: { kind: 'course', id: 'course-1' }, targetLabel: 'Intro', input: { id: 'course-1', name: 'Middle' }, effect: { name: { before: 'Intro', after: 'Middle' }, ...reach } }),
      groupItem(2, { operation: 'course.update', target: { kind: 'course', id: 'course-1' }, targetLabel: 'Intro', input: { id: 'course-1', name: 'Final \u202e' }, effect: { name: { before: 'Middle', after: 'Final \u202e' }, ...reach } }),
    ];
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', items) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group.filter((line) => line.includes('public page'))).toEqual(['    the course is public, so its public page shows the new name']);
    expect(group.indexOf('    the course is public, so its public page shows the new name')).toBe(group.indexOf('  course name (recorded before -> proposed): "Middle" -> "Final [U+202E]"') + 1);
    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    expect(soleJson()).toMatchObject({ ok: true, data: { group: { items: [{ effect: { name: { after: 'Middle' } } }, { effect: { name: { after: 'Final \u202e' } } }] } } });
  });
  it('keeps the audience line of a rename that only a later address change of the same course follows, also one repeating the new name, and drops it before a later item that changes the name', async () => {
    const reach = { publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } };
    const rename = groupItem(1, { operation: 'course.update', target: { kind: 'course', id: 'course-1' }, targetLabel: 'Intro', input: { id: 'course-1', name: 'Middle' }, effect: { name: { before: 'Intro', after: 'Middle' }, ...reach } });
    const address = (input: Record<string, unknown>, effect: Record<string, unknown>) => groupItem(2, {
      operation: 'course.update', target: { kind: 'course', id: 'course-1' }, input: { id: 'course-1', ...input },
      effect: { ...effect, ...reach, salesUrl: { before: null, after: 'https://acme.example.test/buy' } },
    });
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [rename, address({ salesUrl: 'https://acme.example.test/buy' }, {})]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const kept = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(kept.indexOf('    the course is public, so its public page shows the new name')).toBe(kept.indexOf('  course name (recorded before -> proposed): "Intro" -> "Middle"') + 1);
    logSpy.mockClear();
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [rename, address({ name: 'Middle', salesUrl: 'https://acme.example.test/buy' }, {})]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const repeated = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(repeated.indexOf('    the course is public, so its public page shows the new name')).toBe(repeated.indexOf('  course name (recorded before -> proposed): "Intro" -> "Middle"') + 1);
    logSpy.mockClear();
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [rename, address({ name: 'Final', salesUrl: 'https://acme.example.test/buy' }, { name: { before: 'Middle', after: 'Final' } })]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const dropped = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(dropped).toContain('  course name (recorded before -> proposed): "Intro" -> "Middle"');
    expect(dropped).not.toContain('    the course is public, so its public page shows the new name');
  });
  it.each([
    ['closes', { operation: 'course.update', input: { id: 'course-1', publiclyVisible: false }, effect: {
      publiclyVisible: { before: true, after: false }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
      placedModuleIds: { before: [], after: [] }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
    } }],
    ['archives', { operation: 'course.archive', input: { courseId: 'course-1' }, effect: {
      archived: { before: false, after: true }, publiclyVisible: { before: true, after: true }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
    } }],
  ])('says only that a later item changes who can see the course for a rename whose public page a later item %s', async (_label, later) => {
    const reach = { publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } };
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'course.update', target: { kind: 'course', id: 'course-1' }, targetLabel: 'Intro', input: { id: 'course-1', name: 'Middle' }, effect: { name: { before: 'Intro', after: 'Middle' }, ...reach } }),
      groupItem(2, { target: { kind: 'course', id: 'course-1' }, ...later }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const rename = group.indexOf('  course name (recorded before -> proposed): "Intro" -> "Middle"');
    expect(group[rename + 1]).toBe('    a later item of this group changes who can see this course');
    expect(group).not.toContain('    the course is public, so its public page shows the new name');
  });
  it('shows a pending grouped rename or creation on its own without an audience prediction, pointing to the group, and keeps decided and ungrouped ones', async () => {
    const reach = { publiclyVisible: { before: true, after: true }, archived: { before: false, after: false } };
    const rename = groupItem(1, { operation: 'course.update', target: { kind: 'course', id: 'course-1' }, targetLabel: 'Intro', input: { id: 'course-1', name: 'Middle' },
      effect: { name: { before: 'Intro', after: 'Middle' }, ...reach }, targetCourse: { publiclyVisible: true, archived: false } });
    const pointer = '  who can see this course after approval can depend on later items of its group; read them with: together proposals group show group-1';
    const shownAlone = async (proposal: Record<string, unknown>) => {
      logSpy.mockClear();
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal }));
      await run('proposals', 'show', String(proposal['id']));
      return String(logSpy.mock.calls[0]?.[0]).split('\n');
    };
    const pending = await shownAlone(rename);
    const start = pending.indexOf('course name (recorded before -> proposed): "Intro" -> "Middle"');
    expect(pending.slice(start, start + 2)).toEqual(['course name (recorded before -> proposed): "Intro" -> "Middle"', pointer]);
    expect(pending.join('\n')).not.toContain('public page');
    expect(pending).toContain('in group Spring launch #1 (group-1); decide it with the whole group');

    const created = await shownAlone(groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Field course' },
      effect: { exists: { before: false, after: true }, name: { before: null, after: 'Field course' }, publiclyVisible: { before: null, after: false },
        archived: { before: null, after: false }, moduleOrder: { before: null, after: [] } } }));
    expect(created.slice(created.indexOf('new course: "Field course"'), created.indexOf('new course: "Field course"') + 2)).toEqual(['new course: "Field course"', pointer]);
    expect(created.join('\n')).not.toContain('signed-in member');

    const decided = await shownAlone({ ...rename, status: 'applied' });
    expect(decided.join('\n')).not.toContain('can depend on later items');
    const ungrouped = await shownAlone({ ...rename, groupId: null, groupTitle: null, groupPosition: null });
    expect(ungrouped[ungrouped.indexOf('course name (now -> after approval): "Intro" -> "Middle"') + 1]).toBe('  the course is public, so its public page shows the new name');

    logSpy.mockClear();
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [rename, groupItem(2, {
      operation: 'course.update', target: { kind: 'course', id: 'course-1' }, input: { id: 'course-1', publiclyVisible: false }, effect: {
        publiclyVisible: { before: true, after: false }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
        placedModuleIds: { before: [], after: [] }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
      } })]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group[group.indexOf('  course name (recorded before -> proposed): "Intro" -> "Middle"') + 1]).toBe('    a later item of this group changes who can see this course');
    expect(group.join('\n')).not.toContain('can depend on later items');
  });
  it('prints the course steps of a group indented, a visible new course without the private line, and a rename of the new course without a public page line', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Field course' },
        effect: { exists: { before: false, after: true }, name: { before: null, after: 'Field course' }, publiclyVisible: { before: null, after: true } } }),
      groupItem(2, { operation: 'course.update', target: { kind: 'course', id: '$proposal:proposal-1' }, input: { id: '$proposal:proposal-1', name: 'Renamed' },
        effect: { name: { before: 'Field course', after: 'Renamed' } } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(group).toContain('  new course: "Field course"');
    expect(group).toContain('  publiclyVisible: null -> true');
    expect(group).not.toContain('    private, not archived and without modules: nobody sees it until it is made public or a product grants it');
    expect(group).toContain('  course name (recorded before -> proposed): "Field course" -> "Renamed"');
    expect(group.join('\n')).not.toContain('public page');
  });
  it('names the courses, modules and lessons of a proposed access change and says which no longer exist', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, operation: 'product.set-access', events: [],
      effect: { accessItems: { before: [{ level: 'course', courseId: 'course-1' }], after: [{ level: 'lessons', courseId: 'course-1', lessonIds: ['lesson-1', 'lesson-2'] }] } },
      accessLabels: { courses: [{ id: 'course-1', title: 'Intro course' }], modules: [], lessons: [{ id: 'lesson-1', title: 'Welcome' }, { id: 'lesson-2', title: null }] },
    } }));
    await run('proposals', 'show', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toEqual(expect.arrayContaining([
      'names:', '  course course-1: Intro course', '  lesson lesson-1: Welcome', '  lesson lesson-2: no longer exists',
    ]));
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, events: [] } }));
    await run('proposals', 'show', 'proposal-1');
    expect(String(logSpy.mock.calls[0]?.[0])).not.toContain('names:');
  });
  it('downloads a proposed file through the short-lived link to --out, never printing the link, and refuses to overwrite without --force', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'proposal-file-cli-'));
    const bytes = new TextEncoder().encode('%PDF-1.7\nreviewed\n');
    const url = 'https://storage.example.test/acme/file?X-Amz-Signature=secret-signature';
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response(bytes));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const out = join(directory, 'review.pdf');
      h.getChangeProposalFileLink.mockReset().mockResolvedValue(ok({ download: { url, expiresAt: '1998-08-01T00:01:00.000Z', fileName: 'workbook.pdf', sizeBytes: bytes.byteLength } }));
      await run('proposals', 'file', 'proposal-1', 'staged-1', '--out', out);
      expect(h.getChangeProposalFileLink).toHaveBeenCalledWith({ id: 'proposal-1', fileId: 'staged-1' });
      expect(fetchSpy).toHaveBeenCalledWith(url, { redirect: 'error', credentials: 'omit' });
      expect(new Uint8Array(await readFile(out))).toEqual(bytes);
      expect(logSpy).toHaveBeenCalledWith(`wrote workbook.pdf (${String(bytes.byteLength)} bytes) to ${out}`);
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain('secret-signature');
      await writeFile(out, 'kept');
      logSpy.mockClear();
      fetchSpy.mockClear();
      await run('--json', 'proposals', 'file', 'proposal-1', 'staged-1', '--out', out);
      expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await readFile(out, 'utf8')).toBe('kept');
      logSpy.mockClear();
      await run('--json', 'proposals', 'file', 'proposal-1', 'staged-1', '--out', out, '--force');
      expect(soleJson()).toEqual({ ok: true, data: { fileName: 'workbook.pdf', sizeBytes: bytes.byteLength, out } });
      expect(new Uint8Array(await readFile(out))).toEqual(bytes);
    } finally {
      vi.unstubAllGlobals();
      await rm(directory, { recursive: true });
    }
  });
  it('writes nothing when the proposed file is gone or the storage sends a different size', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'proposal-file-cli-'));
    try {
      const out = join(directory, 'review.pdf');
      h.getChangeProposalFileLink.mockReset().mockResolvedValue(err(appError('not_found', 'No proposed file awaiting approval under this address')));
      await run('--json', 'proposals', 'file', 'proposal-1', 'staged-1', '--out', out);
      expect(soleJson()).toMatchObject({ ok: false, error: { code: 'not_found' } });
      logSpy.mockClear();
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(new Uint8Array(3))));
      h.getChangeProposalFileLink.mockReset().mockResolvedValue(ok({ download: { url: 'https://storage.example.test/f', expiresAt: '1998-08-01T00:01:00.000Z', fileName: 'workbook.pdf', sizeBytes: 9 } }));
      await run('--json', 'proposals', 'file', 'proposal-1', 'staged-1', '--out', out);
      expect(soleJson()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      await expect(readFile(out)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
      await rm(directory, { recursive: true });
    }
  });
  it('rejects a proposal with an optional note', async () => {
    h.rejectChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, status: 'rejected', decisionNote: 'Not now' } }));
    await run('--json', 'proposals', 'reject', 'proposal-1', '--note', 'Not now');
    expect(h.rejectChangeProposal).toHaveBeenCalledWith({ id: 'proposal-1', note: 'Not now' });
    expect(soleJson()).toMatchObject({ ok: true, data: { proposal: { status: 'rejected', decisionNote: 'Not now' } } });
    h.rejectChangeProposal.mockClear();
    await run('--json', 'proposals', 'reject', 'proposal-1');
    expect(h.rejectChangeProposal).toHaveBeenCalledWith({ id: 'proposal-1' });
  });
  it('prints a coupon archive in the list, the detail, an applied approval and a stale one', async () => {
    const kept = (value: string) => ({ before: value, after: value });
    const archive = {
      ...ownerProposal, id: 'proposal-archive', operation: 'coupon.archive', target: { kind: 'coupon', id: 'coupon-acme-5' }, targetLabel: null, input: { couponId: 'coupon-acme-5' },
      effect: { status: { before: 'active', after: 'archived' }, code: kept('ACME\u001b5'), appliesTo: kept('one_time'), recurringDuration: kept('first_invoice') },
    };
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [archive], nextCursor: null }));
    await run('proposals', 'list');
    expect(logSpy).toHaveBeenCalledWith('1998-08-01T00:00:00.000Z\tpending\tcoupon.archive\tcoupon:coupon-acme-5\tCatalogue agent\t-\t(proposal-archive)');
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...archive, events: [] } }));
    await run('proposals', 'show', 'proposal-archive');
    const shown = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(shown.slice(1, 2)).toEqual(['target: coupon "ACME[U+001B]5", id coupon-acme-5']);
    expect(shown).toContain('  Approving archives the coupon with the code "ACME[U+001B]5": new checkouts no longer accept it.');
    logSpy.mockClear();
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...archive, status: 'applied', appliedResourceId: 'coupon-acme-5' } }));
    await run('proposals', 'approve', 'proposal-archive');
    const applied = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(applied.slice(0, 1)).toEqual(['applied: coupon coupon-acme-5']);
    expect(applied).toContain('what the review stated:');
    logSpy.mockClear();
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...archive, status: 'stale' } }));
    await run('proposals', 'approve', 'proposal-archive');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n').slice(0, 1))
      .toEqual(['stale: the live state changed since this change was proposed; nothing was applied. The key can propose the change again from the current state.']);
    expect(String(logSpy.mock.calls[0]?.[0])).not.toContain('\u001b');
    process.exitCode = 0;
  });
  it('approves a proposal and exits 0 when it was applied', async () => {
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, status: 'applied', appliedResourceId: 'product-1' } }));
    await run('proposals', 'approve', 'proposal-1');
    expect(h.approveChangeProposal).toHaveBeenCalledWith({ id: 'proposal-1' });
    const printed = String(logSpy.mock.calls[0]?.[0]);
    expect(printed.split('\n')[0]).toBe('applied: product product-1');
    expect(printed).toContain('  title: "Handbook" -> "Renamed"');
    expect(process.exitCode ?? 0).toBe(0);
  });
  it.each([
    ['stale', { status: 'stale' }, 'stale: the live state changed since this change was proposed; nothing was applied. The key can propose the change again from the current state.'],
    ['failed', { status: 'failed', failureCode: 'conflict', failureMessage: 'Stock cannot go below zero' }, 'failed: conflict: Stock cannot go below zero; nothing was applied'],
  ] as const)('prints a %s approval with its reason and exits with the conflict code', async (_status, fields, line) => {
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, ...fields } }));
    await run('proposals', 'approve', 'proposal-1');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')[0]).toBe(line);
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
    logSpy.mockClear();
    process.exitCode = 0;
    await run('--json', 'proposals', 'approve', 'proposal-1');
    expect(soleJson()).toMatchObject({ ok: true, data: { proposal: fields } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });
  it.each([
    ['file', 'file_unavailable: The proposed file staged-1 is no longer available, so the proposal cannot be applied; nothing was changed'],
    ['image', 'image_unavailable: The proposed image /proposal-images/logo.png is no longer available, so the proposal cannot be applied; nothing was changed'],
  ] as const)('prints why an approval ended stale when its %s is gone, without the note code', async (_kind, note) => {
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, status: 'stale' } }));
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...ownerProposal, status: 'stale', events: [
      { sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: 'shop-key', note: null, at: '1998-08-01T00:00:00.000Z' },
      { sequence: 2, kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note, at: '1998-08-02T00:00:00.000Z' },
    ] } }));
    await run('proposals', 'approve', 'proposal-1');
    const printed = String(logSpy.mock.calls[0]?.[0]);
    expect(printed.split('\n')[0]).toBe(`stale: ${note.slice(note.indexOf(': ') + 2)}`);
    expect(printed).not.toContain('_unavailable');
    expect(printed).not.toContain('the live state changed');
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });
  it('answers a repeated approve with the conflict error and its exit code', async () => {
    h.approveChangeProposal.mockReset().mockResolvedValue(err(appError('conflict', 'This change proposal is no longer pending', { changeProposalStatus: 'applied' })));
    await run('--json', 'proposals', 'approve', 'proposal-1');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalStatus: 'applied' } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });
});

const groupItem = (position: number, fields: Record<string, unknown> = {}) => ({
  ...ownerProposal, id: `proposal-${String(position)}`, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: position, events: [], ...fields,
});

const ownerGroup = (status: string, items: ReturnType<typeof groupItem>[]) => ({
  id: 'group-1', title: 'Spring launch', status,
  proposedBy: { keyId: 'shop-key', keyName: 'Catalogue agent', issuerUserId: 'owner-1', issuerEmail: 'owner@acme.example.test', issuerIsVerifiedOwner: true, keyState: 'active' },
  createdAt: '1998-08-01T00:00:00.000Z', expiresAt: '1998-08-31T00:00:00.000Z', items,
});

describe('owner change proposal group commands', () => {
  const pending = ownerGroup('open', [
    groupItem(1, { operation: 'product.create', target: { kind: 'product', id: null }, effect: { title: { before: null, after: 'Handbook' } } }),
    groupItem(2, { operation: 'price.create', input: { productId: '$proposal:proposal-1', kind: 'one_time', amountCents: 4900 }, effect: { activePrices: { before: [], after: [{ amountCents: 4900 }] } } }),
  ]);

  const shownDigest = changeProposalGroupItemsDigest(['proposal-1', 'proposal-2']);

  it('shows a group with its items in order, each effect, the items digest and the command that approves exactly them', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: pending }));
    await run('proposals', 'group', 'show', 'group-1');
    expect(h.getChangeProposalGroup).toHaveBeenCalledWith({ id: 'group-1' });
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(shownDigest).toMatch(/^[0-9a-f]{16}$/u);
    expect(printed.slice(-2)).toEqual([
      `items digest: ${shownDigest}`,
      `approve exactly these items with: together --tenant one proposals group approve group-1 --items-digest ${shownDigest}`,
    ]);
    expect(printed.slice(0, 6)).toEqual([
      'group group-1: Spring launch [open]',
      'proposed by key: Catalogue agent (shop-key, active), issued by owner-1',
      'created: 1998-08-01T00:00:00.000Z',
      'expires: 1998-08-31T00:00:00.000Z',
      'items: 2',
      'item 1: product.create [pending] product (new) (proposal-1)',
    ]);
    expect(printed.indexOf('item 2: price.create [pending] product product-1 (proposal-2)')).toBeGreaterThan(printed.indexOf('  title: null -> "Handbook"'));

    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    expect(soleJson()).toMatchObject({
      ok: true,
      data: { group: { id: 'group-1' }, itemsDigest: shownDigest, approveCommand: `together --tenant one proposals group approve group-1 --items-digest ${shownDigest}` },
    });
  });

  it.each([[[]], [['--json']]])('sends nothing when the group grew between show and approve (%j)', async (flags) => {
    const grown = ownerGroup('open', [...pending.items, groupItem(3, { operation: 'product.publish', input: { id: '$proposal:proposal-1' } })]);
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: grown }));
    h.approveChangeProposalGroup.mockReset();
    await run(...flags, 'proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    expect(h.approveChangeProposalGroup).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
    const grownDigest = changeProposalGroupItemsDigest(['proposal-1', 'proposal-2', 'proposal-3']);
    if (flags.length === 0) {
      const printed = String(logSpy.mock.calls[0]?.[0]);
      expect(printed.split('\n')[0]).toBe('the group now holds:');
      expect(printed).toContain('item 3: product.publish [pending]');
      expect(printed).toContain(`--items-digest ${grownDigest}`);
    } else {
      expect(soleJson()).toMatchObject({
        ok: false,
        error: { code: 'conflict', details: { changeProposalGroupItemIds: ['proposal-1', 'proposal-2', 'proposal-3'], itemsDigest: grownDigest } },
      });
    }
  });

  const withFile = ownerGroup('open', [
    pending.items[0] ?? groupItem(1),
    groupItem(2, { operation: 'download.add', input: { productId: '$proposal:proposal-1', stagedFileId: 'staged-1' }, effect: { files: { before: [], after: [{ id: 'staged-1' }] } },
      proposedFiles: [{ id: 'staged-1', available: true, copiedFrom: { productId: 'product-2', productTitle: 'Field guide', versionNumber: 2 } }] }),
  ]);
  const fileLines = [
    '  files:',
    '    staged-1: held by this proposal; copy of version 2 of Field guide (product-2)',
    '      download it with: together proposals file proposal-2 staged-1 --out <path>',
  ];

  it('shows, before the group is approved, which staged file an item attaches, that it is a copy and how to download it', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: withFile }));
    await run('proposals', 'group', 'show', 'group-1');
    const shown = String(logSpy.mock.calls[0]?.[0]).split('\n');
    const item = shown.indexOf('item 2: download.add [pending] product product-1 (proposal-2)');
    expect(shown.slice(item + 2, item + 5)).toEqual(fileLines);

    logSpy.mockClear();
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('applied', [groupItem(1, { status: 'applied' }), groupItem(2, { status: 'applied' })]) }));
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    const approving = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(approving[0]).toBe('approving:');
    expect(approving).toEqual(expect.arrayContaining(fileLines));
  });

  it('prints the item whose file is gone as the reason a group approval ended stale, without the note code', async () => {
    const note = 'file_unavailable: The proposed file staged-1 is no longer available, so the proposal cannot be applied; nothing was changed';
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: withFile }));
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('stale', [
      groupItem(1, { status: 'stale', events: [{ sequence: 2, kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note: 'Not applied: item 2 (proposal-2) of this group could not be applied, so nothing in the group was changed', at: '1998-08-02T00:00:00.000Z' }] }),
      groupItem(2, { status: 'stale', events: [{ sequence: 2, kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note, at: '1998-08-02T00:00:00.000Z' }] }),
    ]) }));
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    const outcome = String(logSpy.mock.calls[1]?.[0]);
    expect(outcome.split('\n')[0]).toBe('stale: item 2: The proposed file staged-1 is no longer available, so the proposal cannot be applied; nothing was changed; nothing in the group was applied');
    expect(outcome).not.toContain('file_unavailable');
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });

  const withLater = ownerGroup('open', [
    pending.items[0] ?? groupItem(1),
    groupItem(2, { operation: 'product.update', target: { kind: 'course\u001b\u202e', id: 'course-1' } }),
  ]);
  const laterDigest = changeProposalGroupItemsDigest(['proposal-1', 'proposal-2']);

  it('shows a group holding an item this version cannot apply without an approve command, and with the command that rejects it', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: withLater }));
    await run('proposals', 'group', 'show', 'group-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed).toContain(String.raw`item 2: product.update (cannot be applied by this version) [pending] course\u001b\u202e course-1 (proposal-2)`);
    expect(printed.slice(-2)).toEqual([
      `items digest: ${laterDigest}`,
      'this version cannot approve this group: item 2 (proposal-2) cannot be applied by it; reject the group with: together --tenant one proposals group reject group-1',
    ]);
    expect(printed.join('\n')).not.toContain('approve exactly these items');

    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    const shown = soleJson();
    expect(shown).toMatchObject({
      ok: true,
      data: { itemsDigest: laterDigest, notApplicableItem: 'proposal-2', rejectCommand: 'together --tenant one proposals group reject group-1' },
    });
    expect(JSON.stringify(shown)).not.toContain('approveCommand');
  });

  it.each([[[]], [['--json']]])('refuses to approve a group holding an item this version cannot apply before sending anything (%j)', async (flags) => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: withLater }));
    h.approveChangeProposalGroup.mockReset();
    await run(...flags, 'proposals', 'group', 'approve', 'group-1', '--items-digest', laterDigest);
    expect(h.approveChangeProposalGroup).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
    if (flags.length === 0) {
      const printed = String(logSpy.mock.calls[0]?.[0]);
      expect(printed.split('\n')[0]).toBe('the group holds:');
      expect(printed).toContain('reject the group with: together --tenant one proposals group reject group-1');
      expect(printed).not.toContain('approve exactly these items');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('error(conflict): This group holds an item this version cannot apply'));
    } else {
      const answer = soleJson();
      expect(answer).toMatchObject({
        ok: false,
        error: { code: 'conflict', details: { changeProposalGroupItem: 'proposal-2', rejectCommand: 'together --tenant one proposals group reject group-1' } },
      });
      expect(JSON.stringify(answer)).not.toContain('approveCommand');
    }
  });

  it('prints the target id of an item this version cannot apply as visible escapes in the group', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [
      pending.items[0] ?? groupItem(1),
      groupItem(2, { operation: 'space.update', target: { kind: 'space', id: 'lesson\u001b\u202e-1' } }),
    ]) }));
    await run('proposals', 'group', 'show', 'group-1');
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')).toContain(String.raw`item 2: space.update (unknown to this version, cannot be applied) [pending] space lesson\u001b\u202e-1 (proposal-2)`);
  });

  it.each(['rejected', 'withdrawn', 'expired', 'stale'])('reports a %s group holding an item this version cannot apply with its status and without any command', async (status) => {
    const closed = ownerGroup(status, withLater.items);
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: closed }));
    await run('proposals', 'group', 'show', 'group-1');
    const printed = String(logSpy.mock.calls[0]?.[0]).split('\n');
    expect(printed.at(-1)).toBe(`this version cannot approve this group: item 2 (proposal-2) cannot be applied by it; the group is ${status} and needs no decision`);
    expect(printed.join('\n')).not.toContain('together ');

    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    const shown = soleJson();
    expect(shown).toMatchObject({ ok: true, data: { group: { status }, itemsDigest: laterDigest, notApplicableItem: 'proposal-2' } });
    expect(JSON.stringify(shown)).not.toMatch(/rejectCommand|approveCommand/u);

    h.approveChangeProposalGroup.mockReset();
    logSpy.mockClear();
    errorSpy.mockClear();
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', laterDigest);
    const refused = String(logSpy.mock.calls[0]?.[0]);
    expect(refused).toContain(`the group is ${status} and needs no decision`);
    expect(refused).not.toContain('together ');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`nothing was sent. The group is ${status} and needs no decision`));

    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'approve', 'group-1', '--items-digest', laterDigest);
    const answer = soleJson();
    expect(answer).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: 'proposal-2', changeProposalGroupStatus: status } } });
    expect(JSON.stringify(answer)).not.toMatch(/rejectCommand|approveCommand|Reject the group/u);
    expect(h.approveChangeProposalGroup).not.toHaveBeenCalled();
  });

  it('promises the approve command in the help of group show only for a group this version can apply', async () => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run('proposals', 'group', 'show', '--help');
    const help = output.mock.calls.map((call) => String(call[0])).join('').replace(/\s+/gu, ' ');
    output.mockRestore();
    expect(help).toContain('the command that approves exactly them when this version can apply every item, otherwise the command that rejects the group while it is open');
  });

  const couponNote = 'A coupon cannot be applied as part of a group; it must be proposed on its own';

  it.each([
    {
      reason: 'an operation this version does not know',
      item: { operation: 'space.update', target: { kind: 'space', id: 'space-1' } },
      line: 'stale: item 2: This release does not know the operation "space.update", so the proposal cannot be applied; nothing was changed; nothing in the group was applied',
      itemLine: 'item 2: space.update (unknown to this version, cannot be applied) [stale] space space-1 (proposal-2)',
    },
    {
      reason: 'a coupon, with the note recorded on it',
      item: {
        operation: 'coupon.create', target: { kind: 'coupon', id: null }, input: {}, effect: {},
        events: [{ id: 'event-2', kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note: couponNote, at: '1998-08-02T00:00:00.000Z' }],
      },
      line: `stale: item 2: ${couponNote}; nothing in the group was applied`,
      itemLine: `  stale: ${couponNote}`,
    },
  ])('names the item that cannot be applied as the reason a group approval ended stale: $reason', async ({ item, line, itemLine }) => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: pending }));
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('stale', [
      groupItem(1, { status: 'stale' }),
      groupItem(2, { status: 'stale', ...item }),
    ]) }));
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    const outcome = String(logSpy.mock.calls[1]?.[0]).split('\n');
    expect(outcome[0]).toBe(line);
    expect(outcome).toContain(itemLine);
  });

  it('refuses an approval without a well-formed items digest before reading the group', async () => {
    h.getChangeProposalGroup.mockReset();
    h.approveChangeProposalGroup.mockReset();
    await run('--json', 'proposals', 'group', 'approve', 'group-1', '--items-digest', 'not-a-digest');
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.getChangeProposalGroup).not.toHaveBeenCalled();
    expect(h.approveChangeProposalGroup).not.toHaveBeenCalled();
  });

  it('approves exactly the items it read and shown, in order, and exits 0 when the group was applied', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: pending }));
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('applied', [
      groupItem(1, { status: 'applied', operation: 'product.create', appliedResourceId: 'product-9' }),
      groupItem(2, { status: 'applied', operation: 'price.create', appliedResourceId: 'price-9' }),
    ]) }));
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    expect(h.approveChangeProposalGroup).toHaveBeenCalledWith({ id: 'group-1', itemIds: ['proposal-1', 'proposal-2'] });
    expect(String(logSpy.mock.calls[0]?.[0]).split('\n')[0]).toBe('approving:');
    const outcome = String(logSpy.mock.calls[1]?.[0]);
    expect(outcome.split('\n')[0]).toBe('applied: all 2 items of the group');
    expect(outcome).toContain('  applied: product product-9');
    expect(outcome).toContain('  applied: price price-9');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it.each([
    ['stale', 'stale: an item no longer applies to the live state; nothing in the group was applied. The key can propose the group again from the current state.'],
    ['failed', 'failed: an item was refused by the live rules; nothing in the group was applied'],
  ] as const)('prints a %s group approval and exits with the conflict code', async (status, line) => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: pending }));
    const note = 'Not applied: item 2 (proposal-2) of this group could not be applied, so nothing in the group was changed';
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup(status, [
      groupItem(1, { status: 'stale', events: [{ sequence: 2, kind: 'stale', actorUserId: 'owner-1', apiKeyId: null, note, at: '1998-08-02T00:00:00.000Z' }] }),
      groupItem(2, status === 'failed' ? { status: 'failed', failureCode: 'conflict', failureMessage: 'Stock cannot go below zero' } : { status: 'stale' }),
    ]) }));
    await run('proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    const outcome = String(logSpy.mock.calls[1]?.[0]);
    expect(outcome.split('\n')[0]).toBe(line);
    expect(outcome).toContain(`  stale: ${note}`);
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
    logSpy.mockClear();
    process.exitCode = 0;
    await run('--json', 'proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    expect(soleJson()).toMatchObject({ ok: true, data: { group: { status } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });

  it('sends nothing when the group cannot be read', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(err(appError('not_found', 'No change proposal group "group-1" in this workspace')));
    h.approveChangeProposalGroup.mockReset();
    await run('--json', 'proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    expect(h.approveChangeProposalGroup).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.not_found);
  });

  it('answers an approval of items that changed since they were read with the conflict error', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: pending }));
    h.approveChangeProposalGroup.mockReset().mockResolvedValue(err(appError('conflict', 'The items of this group differ from the ones you were shown', { changeProposalGroupItemIds: ['proposal-1', 'proposal-2', 'proposal-3'] })));
    await run('--json', 'proposals', 'group', 'approve', 'group-1', '--items-digest', shownDigest);
    expect(h.approveChangeProposalGroup).toHaveBeenCalledWith({ id: 'group-1', itemIds: ['proposal-1', 'proposal-2'] });
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItemIds: ['proposal-1', 'proposal-2', 'proposal-3'] } } });
    expect(process.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.conflict);
  });

  it('rejects a whole group with an optional note', async () => {
    h.rejectChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('rejected', [groupItem(1, { status: 'rejected', decisionNote: 'Not now' })]) }));
    await run('--json', 'proposals', 'group', 'reject', 'group-1', '--note', 'Not now');
    expect(h.rejectChangeProposalGroup).toHaveBeenCalledWith({ id: 'group-1', note: 'Not now' });
    expect(soleJson()).toMatchObject({ ok: true, data: { group: { status: 'rejected' } } });
    h.rejectChangeProposalGroup.mockClear();
    await run('--json', 'proposals', 'group', 'reject', 'group-1');
    expect(h.rejectChangeProposalGroup).toHaveBeenCalledWith({ id: 'group-1' });
  });
});

describe('owner review of new lessons and modules', () => {
  const lessonEffect = (name: string) => ({
    exists: { before: false, after: true }, name: { before: null, after: name }, isPreview: { before: null, after: false }, contentBlocks: { before: null, after: 0 },
  });
  const structureGroup = ownerGroup('open', [
    groupItem(1, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: 'Ceramics' }, effect: {
      exists: { before: false, after: true }, name: { before: null, after: 'Ceramics' }, publiclyVisible: { before: null, after: false }, moduleOrder: { before: null, after: [] },
    } }),
    groupItem(2, { operation: 'lesson.create', target: { kind: 'lesson', id: null }, targetLabel: null, input: { name: 'Clay' }, effect: lessonEffect('Clay') }),
    groupItem(3, { operation: 'lesson.create', target: { kind: 'lesson', id: null }, targetLabel: null, input: { name: 'Glaze' }, effect: lessonEffect('Glaze') }),
    groupItem(4, { operation: 'module.create', target: { kind: 'module', id: null }, targetLabel: null,
      input: { courseId: '$proposal:proposal-1', title: 'Basics', chapters: [{ name: 'Start', lessons: ['$proposal:proposal-3', '$proposal:proposal-2'] }] },
      effect: {
        exists: { before: false, after: true }, title: { before: null, after: 'Basics' }, name: { before: null, after: 'Basics' },
        courseIds: { before: null, after: ['$proposal:proposal-1'] },
        chapters: { before: null, after: [{ id: 'proposal-4.c1', name: 'Start', contents: [
          { id: 'proposal-4.c1.e1', name: 'Glaze', lessonId: '$proposal:proposal-3' }, { id: 'proposal-4.c1.e2', name: 'Clay', lessonId: '$proposal:proposal-2' },
        ] }] },
        courseModuleOrder: { before: [], after: ['$proposal:proposal-4'] },
      } }),
  ]);

  it('prints each step of the group with the steps it names and the later-step notes', async () => {
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: { ...structureGroup, title: 'Spring\u001b[2J' } }));
    await run('proposals', 'group', 'show', 'group-1');
    const printed = String(logSpy.mock.calls[0]?.[0]);
    const lines = printed.split('\n').map((line) => line.trim());
    expect(lines[0]).toBe(String.raw`group group-1: Spring\u001b[2J [open]`);
    expect(lines).toEqual(expect.arrayContaining([
      'private, not archived and not on the public course list; a later item of this group adds modules to it',
      'A new lesson "Clay" is created.',
      'A later step of this group places it in a module.',
      'A new module "Basics" is added to the course created in step 1.',
      'Chapter 1, "Start", places in this order: "Glaze" (step 3), "Clay" (step 2).',
      'It is the first module of the course.',
    ]));
    expect(lines.filter((line) => line === 'A later step of this group places it in a module.')).toHaveLength(2);
    expect(printed).not.toContain('\u001b');
    expect(printed).not.toContain('read the whole group with');
  });

  it('points the single view of a pending grouped lesson to the group view, and drops the pointer once decided', async () => {
    const lesson = structureGroup.items[1];
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: lesson }));
    await run('proposals', 'show', 'proposal-2');
    const pending = String(logSpy.mock.calls[0]?.[0]).split('\n').map((line) => line.trim());
    expect(pending).toEqual(expect.arrayContaining([
      'once you approve:',
      'A new lesson "Clay" is created.',
      'It has no content and is not a preview lesson; this step places it in no module.',
      'this item is one step of a group; read the whole group with: together proposals group show group-1',
    ]));
    expect(pending).not.toContain('A later step of this group places it in a module.');
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...lesson, status: 'applied', appliedResourceId: 'lesson-9' } }));
    await run('proposals', 'show', 'proposal-2');
    const decided = String(logSpy.mock.calls[0]?.[0]);
    expect(decided).toContain('what the review stated:');
    expect(decided).not.toContain('read the whole group with');
  });

  describe('an unreadable step with spoofing characters in what was stored', () => {
    const field = 'na\u2028me\u202e';
    const keyName = 'Agent\none';
    const odd = groupItem(2, {
      operation: 'lesson.create', target: { kind: 'lesson', id: null }, targetLabel: null, input: { name: 'Clay' },
      effect: { ...lessonEffect('Clay'), [field]: { before: null, after: 'Clay\u2028\u202e' } },
      proposedBy: { ...ownerProposal.proposedBy, keyName },
    });
    const storedLines = [
      'exists: false -> true',
      'name: null -> "Clay"',
      'isPreview: null -> false',
      'contentBlocks: null -> 0',
      String.raw`na\u2028me\u202e: null -> "Clay\u2028\u202e"`,
    ];
    const raw = (lines: readonly string[]): string[] => ['\u2028', '\u202e'].filter((character) => lines.join('\n').includes(character));

    it('prints the stored field names, values and the key name as visible escapes, and keeps them in JSON', async () => {
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: odd }));
      await run('proposals', 'show', 'proposal-2');
      const single = String(logSpy.mock.calls[0]?.[0]).split('\n');
      expect(single).toContain(String.raw`proposed by key: Agent\u000aone (shop-key, active), issued by owner-1`);
      const effect = single.indexOf('effect:');
      expect(single.slice(effect + 1, effect + 1 + storedLines.length)).toEqual(storedLines.map((line) => `  ${line}`));
      expect(raw(single)).toEqual([]);
      logSpy.mockClear();
      await run('--json', 'proposals', 'show', 'proposal-2');
      expect(soleJson()).toMatchObject({ ok: true, data: { proposal: { effect: { [field]: { after: 'Clay\u2028\u202e' } }, proposedBy: { keyName } } } });
      logSpy.mockClear();
      h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: { ...ownerGroup('open', [structureGroup.items[0], odd].filter((item) => item !== undefined)), proposedBy: { ...structureGroup.proposedBy, keyName } } }));
      await run('proposals', 'group', 'show', 'group-1');
      const group = String(logSpy.mock.calls[0]?.[0]).split('\n');
      expect(group).toContain(String.raw`proposed by key: Agent\u000aone (shop-key, active), issued by owner-1`);
      const unreadable = group.findIndex((line) => line.trim() === 'this item could not be read as a new lesson or module; its stored changes follow as they are');
      expect(group.slice(unreadable + 1).map((line) => line.trim()).slice(0, storedLines.length)).toEqual(storedLines);
      expect(raw(group)).toEqual([]);
      logSpy.mockClear();
      h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [odd], nextCursor: null }));
      await run('proposals', 'list');
      expect(logSpy).toHaveBeenCalledWith(`1998-08-01T00:00:00.000Z\tpending\tlesson.create\tlesson:(new)\tAgent\\u000aone\tgroup Spring launch #2 (group-1)\t(proposal-2)`);
    });

    it('points the single view of the pending unreadable step to the group view, and drops the pointer once decided', async () => {
      const unreadable = 'this item could not be read as a new lesson or module; its stored changes follow as they are';
      const pointer = '  this item is one step of a group; read the whole group with: together proposals group show group-1';
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: odd }));
      await run('proposals', 'show', 'proposal-2');
      const pending = String(logSpy.mock.calls[0]?.[0]).split('\n');
      expect(pending.slice(pending.indexOf(unreadable), pending.indexOf('effect:') + 1)).toEqual([unreadable, pointer, 'effect:']);
      logSpy.mockClear();
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...odd, status: 'rejected' } }));
      await run('proposals', 'show', 'proposal-2');
      const decided = String(logSpy.mock.calls[0]?.[0]).split('\n');
      expect(decided.slice(decided.indexOf(unreadable), decided.indexOf('effect:') + 1)).toEqual([unreadable, 'effect:']);
      logSpy.mockClear();
      h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...odd, groupId: null, groupTitle: null, groupPosition: null } }));
      await run('proposals', 'show', 'proposal-2');
      const ungrouped = String(logSpy.mock.calls[0]?.[0]).split('\n');
      expect(ungrouped.slice(ungrouped.indexOf(unreadable), ungrouped.indexOf('effect:') + 1)).toEqual([unreadable, 'effect:']);
    });
  });
});

describe('owner review of a grouped lesson rename', () => {
  const pointer = 'this item is one step of a group; read the whole group with: together proposals group show group-1';
  const renameOf = (after: string, fields: Record<string, unknown> = {}) => groupItem(2, {
    operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-clay' }, targetLabel: 'Clay', input: { id: 'lesson-clay', name: 'Glaze' },
    effect: { name: { before: 'Clay', after } }, ...fields,
  });

  it.each([
    ['readable', renameOf('Glaze'), "No member's grants change."],
    ['unreadable', renameOf('Other'), 'this item could not be read as a lesson or module rename; its stored changes follow as they are'],
  ])('points the single view of a pending %s rename to the group view, but neither a decided one nor the group view', async (_kind, proposal, last) => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal }));
    await run('proposals', 'show', 'proposal-2');
    const pending = String(logSpy.mock.calls[0]?.[0]).split('\n').map((line) => line.trim());
    expect(pending[pending.indexOf(last) + 1]).toBe(pointer);
    logSpy.mockClear();
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...proposal, status: 'rejected' } }));
    await run('proposals', 'show', 'proposal-2');
    expect(String(logSpy.mock.calls[0]?.[0])).not.toContain(pointer);
    logSpy.mockClear();
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [proposal]) }));
    await run('proposals', 'group', 'show', 'group-1');
    const group = String(logSpy.mock.calls[0]?.[0]);
    expect(group.split('\n').map((line) => line.trim())).toContain(last);
    expect(group).not.toContain(pointer);
  });

  const printedLines = async (...args: string[]): Promise<string[]> => {
    logSpy.mockClear();
    await run(...args);
    return String(logSpy.mock.calls[0]?.[0]).split('\n');
  };

  it('names the live label of a rename target, or that it no longer exists, and its id, in the single and the group view', async () => {
    const moved = { ...renameOf('Glaze'), targetLabel: 'Kiln\u00AD' };
    const gone = groupItem(3, {
      operation: 'module.update', target: { kind: 'module', id: 'module-wheel' }, targetLabel: null, input: { id: 'module-wheel', title: 'Throwing' },
      effect: { title: { before: 'Wheel', after: 'Throwing' }, prefix: { before: null, after: null } },
    });
    h.getChangeProposal.mockReset().mockResolvedValueOnce(ok({ proposal: moved })).mockResolvedValueOnce(ok({ proposal: gone }));
    expect(await printedLines('proposals', 'show', 'proposal-2')).toContain('target: lesson "Kiln[U+00AD]", id lesson-clay');
    expect(await printedLines('proposals', 'show', 'proposal-3')).toContain('target: module no longer exists, id module-wheel');
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [moved, gone]) }));
    expect((await printedLines('proposals', 'group', 'show', 'group-1')).filter((line) => line.startsWith('item '))).toEqual([
      'item 2: lesson.update [pending] lesson "Kiln[U+00AD]", id lesson-clay (proposal-2)',
      'item 3: module.update [pending] module no longer exists, id module-wheel (proposal-3)',
    ]);
  });

  it('tells two same-named lessons apart by an id whose hidden character it labels', async () => {
    const twinFields = { id: 'proposal-3', groupPosition: 3, target: { kind: 'lesson', id: 'lesson-clay\u200B' }, input: { id: 'lesson-clay\u200B', name: 'Glaze' } };
    const twin = renameOf('Glaze', twinFields);
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [renameOf('Glaze'), twin]) }));
    expect((await printedLines('proposals', 'group', 'show', 'group-1')).filter((line) => line.startsWith('item '))).toEqual([
      'item 2: lesson.update [pending] lesson "Clay", id lesson-clay (proposal-2)',
      'item 3: lesson.update [pending] lesson "Clay", id lesson-clay[U+200B] (proposal-3)',
    ]);

    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [twin], nextCursor: null }));
    expect(await printedLines('proposals', 'list')).toEqual([
      '1998-08-01T00:00:00.000Z\tpending\tlesson.update\tlesson:lesson-clay[U+200B]\tCatalogue agent\tgroup Spring launch #3 (group-1)\t(proposal-3)',
    ]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'list');
    expect(soleJson()).toEqual({ ok: true, data: { proposals: [twin], nextCursor: null } });

    const applied = renameOf('Glaze', { ...twinFields, status: 'applied', appliedResourceId: 'lesson-clay\u200B' });
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...applied, groupId: null, groupTitle: null, groupPosition: null } }));
    expect((await printedLines('proposals', 'approve', 'proposal-3'))[0]).toBe('applied: lesson lesson-clay[U+200B]');
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('applied', [applied]) }));
    const history = await printedLines('proposals', 'group', 'show', 'group-1');
    expect(history.filter((line) => line.startsWith('item ') || line.startsWith('  applied'))).toEqual([
      'item 3: lesson.update [applied] lesson "Clay", id lesson-clay[U+200B] (proposal-3)',
      '  applied: lesson lesson-clay[U+200B]',
    ]);
  });

  it('prints the stored effect of an unreadable rename with its hidden characters labelled in both views, and as JSON escapes with --json', async () => {
    const effect = { 'name\u200B': { before: 'Clay\u00AD', after: { 'tag\u{e0041}': ['Glaze\u200B', 1] } } };
    const proposal = { ...renameOf('Other'), groupId: null, groupTitle: null, groupPosition: null, effect };
    const literal = '  name[U+200B]: "Clay[U+00AD]" -> {"tag[U+E0041]":["Glaze[U+200B]",1]}';
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal }));
    expect(await printedLines('proposals', 'show', 'proposal-2')).toEqual([
      'proposal proposal-2: lesson.update [pending]',
      'target: lesson "Clay", id lesson-clay',
      'proposed by key: Catalogue agent (shop-key, active), issued by owner-1',
      'created: 1998-08-01T00:00:00.000Z',
      'expires: 1998-08-31T00:00:00.000Z',
      'this item could not be read as a lesson or module rename; its stored changes follow as they are',
      'effect:',
      literal,
      'history:',
    ]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-2');
    expect(soleJson()).toEqual({ ok: true, data: { proposal } });
    const printed = String(logSpy.mock.calls[0]?.[0]);
    for (const character of ['\u200B', '\u00AD', '\u{e0041}']) expect(printed).not.toContain(character);
    expect(printed).toContain('"name\\u200b"');
    const group = ownerGroup('open', [renameOf('Other', { id: 'proposal-3', groupPosition: 3, effect })]);
    const digest = changeProposalGroupItemsDigest(['proposal-3']);
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group }));
    expect(await printedLines('proposals', 'group', 'show', 'group-1')).toEqual([
      'group group-1: Spring launch [open]',
      'proposed by key: Catalogue agent (shop-key, active), issued by owner-1',
      'created: 1998-08-01T00:00:00.000Z',
      'expires: 1998-08-31T00:00:00.000Z',
      'items: 1',
      'item 3: lesson.update [pending] lesson "Clay", id lesson-clay (proposal-3)',
      '  this item could not be read as a lesson or module rename; its stored changes follow as they are',
      literal,
      `items digest: ${digest}`,
      `approve exactly these items with: together --tenant one proposals group approve group-1 --items-digest ${digest}`,
    ]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'group', 'show', 'group-1');
    expect(soleJson()).toMatchObject({ ok: true, data: { group } });
  });
});

describe('owner review of a lesson content change', () => {
  const link = { type: 'link', url: 'https://studio.example/kiln', description: 'Kiln\u202e' };
  const content = groupItem(4, {
    groupId: null, groupTitle: null, groupPosition: null,
    operation: 'lesson.update-content', target: { kind: 'lesson', id: 'lesson-clay\u200B' }, targetLabel: 'Clay', input: { id: 'lesson-clay\u200B', contents: [link] },
    effect: { contents: { before: [{ type: 'html', html: '<p>Old</p>' }], after: [link] }, isPreview: { before: false, after: false }, publicCourseIds: { before: [], after: [] } },
  });
  const printed = async (...args: string[]): Promise<string[]> => {
    logSpy.mockClear();
    await run(...args);
    return String(logSpy.mock.calls[0]?.[0]).split('\n');
  };

  it('prints the list line, the review with the new and left-out blocks, and the applied line, with hidden characters labelled', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [content], nextCursor: null }));
    expect(await printed('proposals', 'list')).toEqual([
      '1998-08-01T00:00:00.000Z\tpending\tlesson.update-content\tlesson:lesson-clay[U+200B]\tCatalogue agent\t-\t(proposal-4)',
    ]);
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: content }));
    const shown = await printed('proposals', 'show', 'proposal-4');
    expect(shown[1]).toBe('target: lesson "Clay", id lesson-clay[U+200B]');
    expect(shown.slice(shown.indexOf('  1. New: link'), shown.indexOf('history:'))).toEqual([
      '  1. New: link',
      '     "https://studio.example/kiln" (site studio.example)',
      '     description: "Kiln[U+202E]"',
      '  These blocks of the current content are not in the new content and will be removed:',
      '    block 1 (text (HTML))',
    ]);
    h.approveChangeProposal.mockReset().mockResolvedValue(ok({ proposal: { ...content, status: 'applied', appliedResourceId: 'lesson-clay\u200B' } }));
    expect((await printed('proposals', 'approve', 'proposal-4'))[0]).toBe('applied: lesson lesson-clay[U+200B]');
  });

  it.each([
    ['a target that names another lesson', { kind: 'lesson', id: 'lesson-glaze' }],
    ['a target of another kind', { kind: 'module', id: 'lesson-clay\u200B' }],
  ])('prints no numbered review alone or in a group for %s', async (_case, target) => {
    const mismatched = { ...content, target };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: mismatched }));
    const shown = await printed('proposals', 'show', 'proposal-4');
    expect(shown).toContain('this item could not be read as a lesson content change; its stored changes follow as they are');
    expect(shown.join('\n')).not.toContain('New: link');
    expect(shown.join('\n')).not.toContain('once you approve:');
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [groupItem(4, { ...mismatched, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: 4 })]) }));
    const group = await printed('proposals', 'group', 'show', 'group-1');
    expect(group).toContain('  this item could not be read as a lesson content change; its stored changes follow as they are');
    expect(group.join('\n')).not.toContain('New: link');
    expect(group.join('\n')).not.toContain('once you approve:');
  });

  it('prints the received text of a new HTML block above its source alone and in a group, and prints the JSON answer as received', async () => {
    const html = { type: 'html', html: '<p>Read <a href="https://studio.example/notes">the notes</a>.</p>' };
    const lessonHtmlTexts = [{
      entry: 1,
      text: {
        available: true,
        lines: [[{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }, { kind: 'text', text: '.' }]],
        addresses: ['https://studio.example/notes'],
      },
    }];
    const withHtml = {
      ...content, input: { ...content.input, contents: [html] }, effect: { ...content.effect, contents: { before: [], after: [html] } }, lessonHtmlTexts,
    };
    const block = [
      '  1. New: text (HTML)',
      '     Text of this block without its markup. What is saved is the source below.',
      '     : Read the notes[1].',
      '     | <p>Read <a href="https://studio.example/notes">the notes</a>.</p>',
      '     addresses its links lead to:',
      '       [1] "https://studio.example/notes" (site studio.example)',
    ];
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: withHtml }));
    const shown = await printed('proposals', 'show', 'proposal-4');
    expect(shown.slice(shown.indexOf(block[0] ?? ''), shown.indexOf('history:'))).toEqual(block);
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [groupItem(4, { ...withHtml, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: 4 })]) }));
    const group = await printed('proposals', 'group', 'show', 'group-1');
    expect(group.slice(group.indexOf(`  ${block[0] ?? ''}`), group.indexOf(`  ${block[0] ?? ''}`) + block.length)).toEqual(block.map((line) => `  ${line}`));
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-4');
    expect(soleJson()).toMatchObject({ ok: true, data: { proposal: { input: withHtml.input, effect: withHtml.effect, lessonHtmlTexts } } });
    expect(String(logSpy.mock.calls[0]?.[0])).not.toContain('Text of this block');
  });

  it('prints the source of a new HTML block with unnumbered addresses when the answer carries no text view', async () => {
    const html = { type: 'html', html: '<p>Read <a href="https://studio.example/notes">the notes</a>.</p>' };
    const withHtml = { ...content, input: { ...content.input, contents: [html] }, effect: { ...content.effect, contents: { before: [], after: [html] } } };
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: withHtml }));
    const shown = await printed('proposals', 'show', 'proposal-4');
    expect(shown.slice(shown.indexOf('  1. New: text (HTML)'), shown.indexOf('history:'))).toEqual([
      '  1. New: text (HTML)',
      '     The text view is not available for this block. Read the source below.',
      '     | <p>Read <a href="https://studio.example/notes">the notes</a>.</p>',
      '     addresses its links lead to:',
      '       "https://studio.example/notes" (site studio.example)',
    ]);
  });

  it.each([
    ['a target that names another lesson', { kind: 'lesson', id: 'lesson-glaze' }, 'lesson.update-content (cannot be read by this version)\tlesson:lesson-glaze'],
    ['a target of another kind', { kind: 'module', id: 'lesson-clay\u200B' }, 'lesson.update-content (cannot be applied by this version)\tmodule:lesson-clay[U+200B]'],
  ])('marks the list row of a content change with %s', async (_case, target, columns) => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [{ ...content, target }, content], nextCursor: null }));
    expect(await printed('proposals', 'list')).toEqual([
      `1998-08-01T00:00:00.000Z\tpending\t${columns}\tCatalogue agent\t-\t(proposal-4)`,
      '1998-08-01T00:00:00.000Z\tpending\tlesson.update-content\tlesson:lesson-clay[U+200B]\tCatalogue agent\t-\t(proposal-4)',
    ]);
  });
});

describe('owner review of a lesson duration and free preview lesson change', () => {
  const placing = [{ id: 'course-pottery', publiclyVisible: true, archived: false }, { id: 'course-drafts', publiclyVisible: false, archived: false }];
  const preview = groupItem(5, {
    groupId: null, groupTitle: null, groupPosition: null,
    operation: 'lesson.set-preview', target: { kind: 'lesson', id: 'lesson-clay\u200B' }, targetLabel: 'Clay', input: { id: 'lesson-clay\u200B', isPreview: true },
    effect: { isPreview: { before: false, after: true }, placingCourses: { before: placing, after: placing } },
    accessLabels: { courses: [{ id: 'course-pottery', title: 'Pottery\u202e' }], modules: [], lessons: [] },
  });
  const duration = groupItem(6, {
    groupId: null, groupTitle: null, groupPosition: null,
    operation: 'lesson.set-duration', target: { kind: 'lesson', id: 'lesson-clay\u200B' }, targetLabel: 'Clay', input: { id: 'lesson-clay\u200B', durationMinutes: 45 },
    effect: { durationMinutes: { before: 30, after: 45 } },
  });
  const printed = async (...args: string[]): Promise<string[]> => {
    logSpy.mockClear();
    await run(...args);
    return String(logSpy.mock.calls[0]?.[0]).split('\n');
  };

  it('prints the list lines and the review of each change with the public course named and hidden characters labelled', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [preview, duration], nextCursor: null }));
    expect(await printed('proposals', 'list')).toEqual([
      '1998-08-01T00:00:00.000Z\tpending\tlesson.set-preview\tlesson:lesson-clay[U+200B]\tCatalogue agent\t-\t(proposal-5)',
      '1998-08-01T00:00:00.000Z\tpending\tlesson.set-duration\tlesson:lesson-clay[U+200B]\tCatalogue agent\t-\t(proposal-6)',
    ]);
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: preview }));
    const shown = await printed('proposals', 'show', 'proposal-5');
    expect(shown[1]).toBe('target: lesson "Clay", id lesson-clay[U+200B]');
    expect(shown).toContain('  It is in this public course that is not archived: "Pottery\\u202e".');
    expect(shown.join('\n')).not.toContain('course-drafts');
    expect(shown.join('\n')).not.toContain('effect:');
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: duration }));
    expect(await printed('proposals', 'show', 'proposal-6')).toContain("  The lesson's duration changes from 30 min to 45 min.");
    logSpy.mockClear();
    await run('--json', 'proposals', 'show', 'proposal-6');
    expect(soleJson()).toEqual({ ok: true, data: { proposal: duration } });
  });

  it('prints the review of a group item and points a pending group item shown alone to its group', async () => {
    const item = groupItem(5, { ...preview, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: 5 });
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [item]) }));
    const group = await printed('proposals', 'group', 'show', 'group-1');
    expect(group).toContain('item 5: lesson.set-preview [pending] lesson "Clay", id lesson-clay[U+200B] (proposal-5)');
    expect(group).toContain('    It is in this public course that is not archived: "Pottery\\u202e".');
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: item }));
    expect(await printed('proposals', 'show', 'proposal-5'))
      .toContain('  this item is one step of a group; read the whole group with: together proposals group show group-1');
  });

  it('marks the list row and prints the stored effect of a change it cannot read', async () => {
    const unreadable = { ...duration, effect: { durationMinutes: { before: 30, after: 60 } } };
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [unreadable], nextCursor: null }));
    expect(await printed('proposals', 'list')).toEqual([
      '1998-08-01T00:00:00.000Z\tpending\tlesson.set-duration (cannot be read by this version)\tlesson:lesson-clay[U+200B]\tCatalogue agent\t-\t(proposal-6)',
    ]);
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: unreadable }));
    const shown = await printed('proposals', 'show', 'proposal-6');
    expect(shown).toContain('this item could not be read as a lesson duration or free preview lesson change; its stored changes follow as they are');
    expect(shown.join('\n')).not.toContain('once you approve:');
  });
});

describe('owner review of a course description change', () => {
  const describing = groupItem(7, {
    groupId: null, groupTitle: null, groupPosition: null,
    operation: 'course.update', target: { kind: 'course', id: 'course-acme' }, targetLabel: 'Akademia\u202e',
    input: { id: 'course-acme', description: 'Studio pottery' },
    effect: {
      description: { before: 'Akademia\u202e', after: 'Studio pottery' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
    },
  });
  const unreadable = { ...describing, effect: { description: { before: 'Akademia\u202e', after: 'Studio\u2066 [U+202E]' } } };
  const printed = async (...args: string[]): Promise<string[]> => {
    logSpy.mockClear();
    await run(...args);
    return String(logSpy.mock.calls[0]?.[0]).split('\n');
  };

  it('marks the list row of a description change it cannot read and passes the stored row through --json', async () => {
    h.listChangeProposals.mockReset().mockResolvedValue(ok({ proposals: [unreadable, describing], nextCursor: null }));
    expect(await printed('proposals', 'list')).toEqual([
      '1998-08-01T00:00:00.000Z\tpending\tcourse.update (cannot be read by this version)\tcourse:course-acme\tCatalogue agent\t-\t(proposal-7)',
      '1998-08-01T00:00:00.000Z\tpending\tcourse.update\tcourse:course-acme\tCatalogue agent\t-\t(proposal-7)',
    ]);
    logSpy.mockClear();
    await run('--json', 'proposals', 'list');
    expect(soleJson()).toEqual({ ok: true, data: { proposals: [unreadable, describing], nextCursor: null } });
  });

  it('names the course and its id and prints the stored texts of an unreadable item with hidden characters as visible labels, alone and in a group', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: unreadable }));
    const shown = await printed('proposals', 'show', 'proposal-7');
    expect(shown[1]).toBe('target: course "Akademia[U+202E]", id course-acme');
    expect(shown).toContain('this item could not be read as a course description change; its stored changes follow as they are');
    expect(shown).toContain('  description: "Akademia[U+202E]" -> "Studio[U+2066] [U+005B]U+202E]"');
    expect(shown.join('\n')).not.toMatch(/[\u202e\u2066]/u);
    const item = groupItem(7, { ...unreadable, groupId: 'group-1', groupTitle: 'Spring launch', groupPosition: 7 });
    h.getChangeProposalGroup.mockReset().mockResolvedValue(ok({ group: ownerGroup('open', [item]) }));
    const group = await printed('proposals', 'group', 'show', 'group-1');
    expect(group).toContain('item 7: course.update [pending] course "Akademia[U+202E]", id course-acme (proposal-7)');
    expect(group.filter((line) => line.trim().startsWith('description:'))).toEqual(['  description: "Akademia[U+202E]" -> "Studio[U+2066] [U+005B]U+202E]"']);
    expect(group.join('\n')).not.toMatch(/[\u202e\u2066]/u);
  });

  it('labels the stored text as the text at submission in the review of a readable item', async () => {
    h.getChangeProposal.mockReset().mockResolvedValue(ok({ proposal: describing }));
    const shown = await printed('proposals', 'show', 'proposal-7');
    expect(shown[1]).toBe('target: course "Akademia[U+202E]", id course-acme');
    expect(shown).toContain('  description at submission:');
    expect(shown.join('\n')).not.toContain('description now:');
  });
});

const backfillArgs = ['operator', 'erasure', 'backfill-erased-addresses'];
const backfillSummary = { mode: 'dry-run' as const, tenants: 0, unverifiedTenantIds: [], addressKeys: 0,
  suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, receiptsDeferred: 0, written: 0 };
const backfillSecret = 'hidden-operator-secret';

describe('operator erased-address backfill', () => {
  beforeEach(() => {
    h.backfillRequestHeaders.mockClear();
    h.operatorErasureBackfillChunk.mockReset().mockResolvedValue(ok({ ...backfillSummary, cursor: null }));
    vi.stubEnv('OPERATOR_SECRET', backfillSecret);
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('defaults to dry run across all workspaces and prints exactly one summary line', async () => {
    h.operatorErasureBackfillChunk
      .mockResolvedValueOnce(ok({ ...backfillSummary, tenants: 2, unverifiedTenantIds: ['workspace-a'], cursor: 'page-1' }))
      .mockResolvedValueOnce(ok({ ...backfillSummary, tenants: 1, unverifiedTenantIds: ['workspace-b'], cursor: 'page-2' }))
      .mockResolvedValueOnce(ok({ ...backfillSummary, addressKeys: 5, suppressionsToScrub: 2, receiptsToScrub: 3, eventsToScrub: 4, receiptsDeferred: 2, cursor: null }));
    await run('--api-url', 'https://example.test', ...backfillArgs);
    expect(h.operatorErasureBackfillChunk.mock.calls).toEqual([
      [{ apply: false }, backfillSecret], [{ apply: false, cursor: 'page-1' }, backfillSecret], [{ apply: false, cursor: 'page-2' }, backfillSecret],
    ]);
    expect(logSpy.mock.calls).toEqual([['{"mode":"dry-run","tenants":3,"unverifiedTenantIds":["workspace-a","workspace-b"],"addressKeys":5,"suppressionsToScrub":2,"receiptsToScrub":3,"eventsToScrub":4,"receiptsDeferred":2,"written":0}']]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('sends exactly the explicit workspace ID even with a global slug', async () => {
    const tenantId = 'A9_work-space'.padEnd(64, 'Z');
    await run('--json', '--tenant', 'global-slug', ...backfillArgs, '--tenant-id', tenantId, '--apply');
    expect(h.operatorErasureBackfillChunk).toHaveBeenCalledExactlyOnceWith({ apply: true, tenantId }, backfillSecret);
    expect(h.backfillRequestHeaders).toHaveBeenCalledExactlyOnceWith({});
    expect(process.exitCode).toBe(0);
  });

  it.each([
    { label: 'stored profile', args: backfillArgs, env: undefined },
    { label: 'environment', args: backfillArgs, env: 'env-slug' },
    { label: 'root --tenant', args: ['--tenant', 'global-slug', ...backfillArgs], env: undefined },
    { label: 'legacy --tenant at the end', args: [...backfillArgs, '--tenant', 'legacy-slug'], env: undefined },
  ])('does not use workspace settings from $label', async ({ args, env }) => {
    vi.stubEnv('TOGETHER_CLI_TENANT', env);
    await run('--json', ...args);
    expect(h.operatorErasureBackfillChunk).toHaveBeenCalledExactlyOnceWith({ apply: false }, backfillSecret);
    expect(h.backfillRequestHeaders).toHaveBeenCalledExactlyOnceWith({});
    expect(process.exitCode).toBe(0);
  });

  it.each(['', '_workspace', 'workspace/one', 'workspace one', 'workspace\n', 'x'.repeat(65)])('rejects invalid workspace ID %j', async (tenantId) => {
    await run('--json', ...backfillArgs, '--tenant-id', tenantId);
    expect(h.operatorErasureBackfillChunk).not.toHaveBeenCalled();
    expect(soleJson()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(process.exitCode).toBe(2);
  });

  it.each(['internal', 'unavailable'] as const)('retries the same cursor once on %s and emits one apply envelope', async (code) => {
    const totals = { ...backfillSummary, mode: 'apply' as const, tenants: 1, addressKeys: 2, receiptsToScrub: 1,
      eventsToScrub: 2, suppressionsToScrub: 3, written: 6 };
    h.operatorErasureBackfillChunk
      .mockResolvedValueOnce(ok({ ...backfillSummary, mode: 'apply', tenants: 1, cursor: 'same-cursor' }))
      .mockResolvedValueOnce(err(appError(code, 'Transient failure')))
      .mockResolvedValueOnce(ok({ ...totals, tenants: 0, cursor: null }));
    await run('--json', ...backfillArgs, '--tenant-id', 'workspace-id', '--apply');
    const input = { apply: true, tenantId: 'workspace-id' };
    expect(h.operatorErasureBackfillChunk.mock.calls).toEqual([
      [input, backfillSecret], [{ ...input, cursor: 'same-cursor' }, backfillSecret], [{ ...input, cursor: 'same-cursor' }, backfillSecret],
    ]);
    expect(soleJson()).toEqual({ ok: true, data: totals });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it.each([
    ['validation', 2, 1], ['unauthorized', 3, 1], ['conflict', 6, 1], ['tenant_not_found', 7, 1],
    ['erasure_key_mismatch', 41, 1], ['internal', 10, 2], ['unavailable', 20, 2],
  ] as const)('writes an error only to stderr for %s and returns the prescribed exit code', async (code, exitCode, attempts) => {
    h.operatorErasureBackfillChunk.mockResolvedValue(err(appError(code, 'Request failed')));
    await run(...backfillArgs);
    expect(process.exitCode).toBe(exitCode);
    expect(h.operatorErasureBackfillChunk).toHaveBeenCalledTimes(attempts);
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls).toEqual([[`error(${code}): Request failed`]]);
  });

  it('stops if two consecutive responses return the same cursor', async () => {
    h.operatorErasureBackfillChunk
      .mockResolvedValueOnce(ok({ ...backfillSummary, cursor: 'stalled-cursor' }))
      .mockResolvedValueOnce(ok({ ...backfillSummary, cursor: 'stalled-cursor' }));
    await run('--json', ...backfillArgs);
    expect(h.operatorErasureBackfillChunk).toHaveBeenCalledTimes(2);
    expect(soleJson()).toEqual({ ok: false, error: { code: 'internal', message: 'Backfill did not finish' } });
    expect(process.exitCode).toBe(10);
  });

  it('bounds the number of chunks even if the cursor keeps changing', async () => {
    let sent = 0;
    h.operatorErasureBackfillChunk.mockImplementation(async () => {
      sent += 1;
      return ok({ ...backfillSummary, cursor: sent <= 10_000 ? `cursor-${String(sent)}` : null });
    });
    await run('--json', ...backfillArgs);
    expect(h.operatorErasureBackfillChunk).toHaveBeenCalledTimes(10_000);
    expect(soleJson()).toEqual({ ok: false, error: { code: 'internal', message: 'Backfill did not finish' } });
    expect(process.exitCode).toBe(10);
  });

  it('emits only code and message in the JSON error envelope', async () => {
    h.operatorErasureBackfillChunk.mockResolvedValue(err(appError('conflict', 'Invalid timestamp', { tenantId: 'workspace-id' })));
    await run('--json', ...backfillArgs);
    expect(soleJson()).toEqual({ ok: false, error: { code: 'conflict', message: 'Invalid timestamp' } });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(6);
  });

  it.each([[], ['--secret', 'do-not-print'], ['--tenant-id'], ['--unexpected'], ['unexpected-argument']])('rejects missing credentials or invalid flags before transport (%j)', async (...args) => {
    if (args.length === 0) vi.stubEnv('OPERATOR_SECRET', '');
    await run(...backfillArgs, ...args);
    expect(process.exitCode).toBe(2);
    expect(h.operatorErasureBackfillChunk).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).not.toContain('do-not-print');
  });
});

it.each(['order', 'contact'] as const)('registers the %s note add command with the reviewed revision', async (scope) => {
  const send = scope === 'order' ? h.addOrderBuyerNote : h.addContactBuyerNote;
  send.mockReset().mockResolvedValue(err(appError('owner_revision_stale', 'Buyer timeline owner changed')));
  const revision = 'a'.repeat(64);
  await run('--json', scope, 'note', 'add', 'parent-1', '--revision', revision, '--body', 'An internal note');
  expect(send).toHaveBeenCalledExactlyOnceWith('parent-1', { ownerRevision: revision, body: 'An internal note' });
  expect(soleJson()).toMatchObject({ ok: false, error: { code: 'owner_revision_stale' } });
  expect(process.exitCode).toBe(39);
});
