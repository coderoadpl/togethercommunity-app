BEGIN TRANSACTION READ ONLY;

SELECT
  p.tenant_id,
  p.type,
  count(*) AS published_without_sellable_price,
  count(*) FILTER (WHERE p.price_cents = 0) AS legacy_zero_amount,
  count(*) FILTER (WHERE p.price_cents > 0) AS legacy_positive_amount
FROM products AS p
WHERE p.published = true
  AND NOT EXISTS (
    SELECT 1
    FROM product_prices AS pp
    WHERE pp.tenant_id = p.tenant_id
      AND pp.product_id = p.id
      AND pp.active = true
      AND pp.imported = false
  )
GROUP BY p.tenant_id, p.type
ORDER BY p.tenant_id, p.type;

SELECT
  p.tenant_id,
  p.id AS product_id,
  p.slug,
  p.type,
  p.price_cents AS legacy_price_cents,
  p.currency,
  p.sales_channel,
  p.visibility
FROM products AS p
WHERE p.published = true
  AND NOT EXISTS (
    SELECT 1
    FROM product_prices AS pp
    WHERE pp.tenant_id = p.tenant_id
      AND pp.product_id = p.id
      AND pp.active = true
      AND pp.imported = false
  )
ORDER BY p.tenant_id, p.type, p.id;

COMMIT;
