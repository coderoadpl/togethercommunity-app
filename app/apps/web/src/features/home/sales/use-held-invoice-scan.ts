import { useQuery } from '@tanstack/react-query';
import type { OrderListFilters } from '#core/domain/index.js';
import { actions } from '../../../api.js';

export const useHeldInvoiceScan = (filters: OrderListFilters, enabled: boolean) => {
  const scanFilters = { ...filters, invoice: 'with', sortBy: 'createdAt', sortDirection: 'desc', pageSize: 100 } as const;
  const first = useQuery({ ...actions.orders({ ...scanFilters, page: 1 }), enabled, retry: false });
  const secondEnabled = enabled && first.isSuccess && first.data.total > 100;
  const second = useQuery({ ...actions.orders({ ...scanFilters, page: 2 }), enabled: secondEnabled, retry: false });
  const thirdEnabled = secondEnabled && second.isSuccess && second.data.total > 200;
  const third = useQuery({ ...actions.orders({ ...scanFilters, page: 3 }), enabled: thirdEnabled, retry: false });
  const fourthEnabled = thirdEnabled && third.isSuccess && third.data.total > 300;
  const fourth = useQuery({ ...actions.orders({ ...scanFilters, page: 4 }), enabled: fourthEnabled, retry: false });
  const fifthEnabled = fourthEnabled && fourth.isSuccess && fourth.data.total > 400;
  const fifth = useQuery({ ...actions.orders({ ...scanFilters, page: 5 }), enabled: fifthEnabled, retry: false });
  const queries = [first, ...(secondEnabled ? [second] : []), ...(thirdEnabled ? [third] : []), ...(fourthEnabled ? [fourth] : []), ...(fifthEnabled ? [fifth] : [])];
  const pages = queries.flatMap((query) => query.data === undefined ? [] : [query.data]);
  const rows = [...new Map(pages.flatMap((page) => page.orders).filter((order) => order.invoice?.ksef?.state === 'held').map((order) => [order.id, order])).values()];
  const truncated = fifthEnabled && fifth.isSuccess && fifth.data.total > 500;
  const failed = queries.find((query) => query.isError);
  const isFetching = enabled && queries.some((query) => query.isFetching || query.isPending);
  const refetch = () => failed === undefined ? first.refetch() : failed.refetch();
  return { rows, data: first.data, isPending: first.isPending, isError: failed !== undefined, error: failed?.error, isFetching, refetch, truncated, incomplete: truncated || failed !== undefined || isFetching };
};
