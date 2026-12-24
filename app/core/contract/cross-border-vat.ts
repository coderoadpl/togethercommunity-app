import { orderVatDecisionSchema, ossThresholdCounterSchema } from '#core/domain/cross-border-vat.js';

export const crossBorderVatContracts = {
  ossThresholdCounter: { output: ossThresholdCounterSchema },
  orderVatDecision: { output: orderVatDecisionSchema.nullable() },
} as const;
