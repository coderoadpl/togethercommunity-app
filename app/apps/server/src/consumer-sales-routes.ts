import type { Hono } from 'hono';

import { API_PATHS, CONSUMER_SALES_REPORT_VERSION, CONSUMER_SALES_VERSION_HEADER, consumerSalesLegacyCompatible, consumerSalesRequestSchema, consumerSalesSummarySchema, consumerSalesUpdateError } from '#core/contract/index.js';
import { err, internal, validation } from '#core/domain/index.js';
import { summarizeUninvoicedConsumerSales, consumerSalesToCsv } from '#core/server/index.js';

import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerConsumerSalesRoutes = (app: Hono<AppVars>, deps: Pick<AppDeps, 'consumerSales'>): void => {
  app.get(API_PATHS.consumerSalesSummary, async (c) => {
    if ((c.req.queries('reportVersion')?.length ?? 0) > 1) return respond(err(validation('Invalid consumer sales query')));
    if (deps.consumerSales === undefined) return respond(err(internal('Consumer sales are unavailable')));
    const parsed = consumerSalesRequestSchema.safeParse({ from: c.req.query('from'), to: c.req.query('to'), format: c.req.query('format'), reportVersion: c.req.query('reportVersion') });
    if (!parsed.success) return respond(err(validation('Invalid consumer sales query', parsed.error.flatten())));
    const result = await summarizeUninvoicedConsumerSales(ctxOf(c), { from: parsed.data.from, to: parsed.data.to }, { consumerSales: deps.consumerSales });
    if (!result.ok) return respond(result);
    if (parsed.data.reportVersion === undefined && !consumerSalesLegacyCompatible(result.value)) return respond(err(consumerSalesUpdateError()));
    const reportVersion = parsed.data.reportVersion === '2' ? '2' : CONSUMER_SALES_REPORT_VERSION;
    if (reportVersion === '2' && result.value.crossBorderOrders.length > 0) return respond(err(consumerSalesUpdateError()));
    const headers = { [CONSUMER_SALES_VERSION_HEADER]: reportVersion, 'cache-control': 'no-store' };
    if (parsed.data.format === 'json') {
      const response = reportVersion === '2'
        ? respond({ ok: true, value: consumerSalesSummarySchema.omit({ crossBorderOrders: true }).parse(result.value) })
        : respond(result);
      for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      return response;
    }
    return new Response(consumerSalesToCsv(result.value, reportVersion !== '2'), { headers: {
      ...headers,
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="consumer-sales-${parsed.data.from}-${parsed.data.to}.csv"`,
    } });
  });
};
