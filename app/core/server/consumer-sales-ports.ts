import type { ConsumerSalesQuery, Order } from '#core/domain/index.js';

export interface UninvoicedConsumerSales {
  orders: Order[];
  crossBorderOrderIds: string[];
}

export interface ConsumerSalesRepository {
  listUninvoicedConsumerSales(tenantId: string, query: ConsumerSalesQuery): Promise<UninvoicedConsumerSales>;
}
