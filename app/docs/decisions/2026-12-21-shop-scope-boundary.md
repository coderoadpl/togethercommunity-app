# Shop scope boundary (2026-12-21)

**Status: owner decision, dated 2026-12-21.** This decision defines the hard
scope boundary for Together's built-in shop. Changing the boundary requires a
new dated owner decision.

## Decision

Together's built-in shop is intentionally scoped for creators, craft makers,
and personal brands selling 1–10 physical products alongside digital products,
courses, and community. These offers share one Organization layer: Stripe,
KSeF 2.0 with per-workspace invoice series, InPost ShipX, Furgonetka, and a
single buyer account/cart. The built-in shop does not charge per-store SaaS
fees.

This scope keeps physical-goods selling a focused part of the creator platform,
not a general-purpose e-commerce or enterprise resource planning product.

## Last-mile items still in scope

The following items complete this boundary and remain in scope:

- Carrier tracking webhooks for all shipment statuses from InPost ShipX and
  Furgonetka, with a chronological webhook and status history on orders,
  automatic transition to `shipped` on real dispatch, and one-time
  `order-shipped` e-mail delivery.
- Collecting the full buyer billing and residential address alongside
  parcel-locker delivery, so mail-order bank-transfer cash-register exemption
  requirements are met cleanly.

These items finish the supported small-shop flow; they do not expand the
catalog, inventory, procurement, marketplace or wholesale scope below.

## Deliberate non-goals

The following are frozen non-goals. Do **not** build them into Together unless
this decision is reversed by a new dated owner decision:

- A general-purpose multi-hundred-SKU e-commerce catalog experience, including
  faceted search, complex category trees, attribute filters or product
  comparisons.
- ERP capabilities, multi-warehouse inventory management, procurement, bills
  of materials (BOM), or wholesale B2B price-list engines.
- Marketplace or aggregator clones such as Allegro, Amazon or
  BaseLinker-style multi-channel order hubs.

If a brand outgrows 1–10 physical SKUs or needs high-volume multi-channel
fulfilment, integrate an external dedicated store or fulfilment hub. Do not
turn Together into an ERP or broaden the built-in shop to absorb that work.
