import { listedLaterSales, type OrderVatDecision } from '#core/domain/cross-border-vat.js';

export const vatDecisionText = (decision: OrderVatDecision | null): string => {
  const manualReasons = decision?.manualReasons.map((item) => {
    const listed = listedLaterSales(item);
    return listed === null ? item : { ...item, laterOrderIds: listed.shown, laterOrderCount: listed.total };
  });
  return JSON.stringify(decision === null ? null : { ...decision, manualReasons }, null, 2);
};
