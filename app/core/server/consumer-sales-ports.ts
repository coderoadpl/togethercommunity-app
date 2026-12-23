import type { ConsumerSalesQuery, Order } from '#core/domain/index.js';

export type ConsumerSalesRefund = {
  id: string;
  amountCents: number;
  currency: string;
  recordedAt: string;
};

export type ConsumerSalesOrder = Order & { refunds?: ConsumerSalesRefund[]; crossBorderVatDecision?: boolean };

export interface ConsumerSalesRepository {
  listUninvoicedConsumers(tenantId: string, query: ConsumerSalesQuery): Promise<ConsumerSalesOrder[]>;
}
