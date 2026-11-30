CREATE INDEX email_outbox_buyer_order_timeline_idx ON email_outbox (
  tenant_id,
  (CASE payload->>'kind'
    WHEN 'order-shipped' THEN payload#>>'{shipment,orderNumber}'
    WHEN 'welcome-sign-in' THEN payload#>>'{purchase,orderNumber}'
    WHEN 'order-sold-out-refund' THEN payload->>'orderId'
  END),
  created_at,
  id
) WHERE (CASE payload->>'kind'
  WHEN 'order-shipped' THEN payload#>>'{shipment,orderNumber}'
  WHEN 'welcome-sign-in' THEN payload#>>'{purchase,orderNumber}'
  WHEN 'order-sold-out-refund' THEN payload->>'orderId'
END) IS NOT NULL;
