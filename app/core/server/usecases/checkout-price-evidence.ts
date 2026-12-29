import { err, ok, orderLineQuantity, resolveSellableOneTimePrice, validation, type AppError, type OrderLine, type Result } from '#core/domain/index.js';
import type { ProductPriceRepository } from '../ports.js';

export const verifyCheckoutPriceEvidence = async (
  tenantId: string,
  lines: readonly Pick<OrderLine, 'productId' | 'priceId' | 'grossCents' | 'quantity'>[],
  currency: string,
  prices: Pick<ProductPriceRepository, 'findById' | 'listActiveByProducts'>,
  options: { acceptReplacedPrice: boolean; capturedAt?: string } = { acceptReplacedPrice: false },
): Promise<Result<null, AppError>> => {
  if (lines.length === 0) return err(validation('Checkout requires configured price evidence'));
  for (const line of lines) {
    const resolution = line.priceId === undefined ? resolveSellableOneTimePrice(
      (await prices.listActiveByProducts(tenantId, [line.productId])).filter((price) => price.productId === line.productId && price.tenantId === tenantId), currency,
    ) : null;
    const price = line.priceId === undefined ? resolution?.kind === 'selected' ? resolution.price : null : await prices.findById(tenantId, line.priceId);
    if (price === null || price.tenantId !== tenantId || price.productId !== line.productId || (!price.active && !options.acceptReplacedPrice) || price.imported === true ||
      price.currency !== currency || price.amountCents * orderLineQuantity(line) !== line.grossCents ||
      (options.capturedAt !== undefined && !(Date.parse(price.createdAt) <= Date.parse(options.capturedAt)))) {
      return err(validation('Checkout does not match its configured prices'));
    }
  }
  return ok(null);
};
