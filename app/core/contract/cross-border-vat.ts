import { orderVatDecisionSchema, ossThresholdCounterSchema } from '#core/domain/index.js';

export const crossBorderVatContracts = {
  ossThresholdCounter: { output: ossThresholdCounterSchema },
  orderVatDecision: { output: orderVatDecisionSchema.nullable() },
} as const;
export const CROSS_BORDER_VAT_ROUTES = {
  ossThresholdCounter: { method: 'GET', path: '/api/sales/oss-threshold' },
  orderVatDecision: { method: 'GET', path: '/api/orders/:orderId/vat-decision' },
} as const;
