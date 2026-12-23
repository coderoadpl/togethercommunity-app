export const CROSS_BORDER_VAT_ROUTES = {
  ossThresholdCounter: { method: 'GET', path: '/api/sales/oss-threshold' },
  orderVatDecision: { method: 'GET', path: '/api/orders/:orderId/vat-decision' },
} as const;
