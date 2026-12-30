BEGIN TRANSACTION READ ONLY;

SELECT s.tenant_id, s.id AS snapshot_id, s.provider_session_id, s.created_at,
       line ->> 'productId' AS product_id, (line ->> 'grossCents')::int AS captured_product_cents, s.currency,
       EXISTS (SELECT 1 FROM product_prices pp WHERE pp.tenant_id = s.tenant_id AND pp.product_id = line ->> 'productId'
               AND pp.currency = s.currency AND NOT pp.active AND NOT pp.imported
               AND pp.amount_cents = (line ->> 'grossCents')::int) AS matches_replaced_price,
       o.id AS order_id, o.status AS order_status, o.amount_cents AS order_cents
FROM checkout_snapshots AS s
CROSS JOIN LATERAL jsonb_array_elements(s.lines) AS line
LEFT JOIN orders AS o ON o.tenant_id = s.tenant_id AND o.provider_object_ids ->> 'checkoutSession' = s.provider_session_id
WHERE s.provider_session_id IS NOT NULL
  AND line ->> 'productType' <> 'shipping'
  AND NOT line ? 'priceId'
  AND NOT EXISTS (SELECT 1 FROM product_prices pp WHERE pp.tenant_id = s.tenant_id AND pp.product_id = line ->> 'productId'
                  AND pp.currency = s.currency AND pp.active AND NOT pp.imported
                  AND pp.amount_cents = (line ->> 'grossCents')::int
                  AND pp.created_at::timestamptz <= s.created_at::timestamptz
                  AND 1 = (SELECT count(*) FROM product_prices sibling WHERE sibling.tenant_id = pp.tenant_id AND sibling.product_id = pp.product_id
                           AND sibling.currency = pp.currency AND sibling.kind = 'one_time' AND sibling.active AND NOT sibling.imported))
ORDER BY s.created_at;

COMMIT;
