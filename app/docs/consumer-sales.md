# Uninvoiced consumer sales

The Studio Orders export **Consumer sales without invoice (WEW)** and the `orders consumer-sales-summary` CLI command use the same application use case. The export is an accounting aid for preparing an internal document (WEW), not tax advice or a tax document.

## Periods and timestamps

The Studio card offers the previous calendar month, the current calendar month and a custom inclusive date range in `Europe/Warsaw`, the platform's existing fixed sales timezone (there is no per-workspace timezone setting). No period is selected or loaded by default: the preview is fetched only after **Load month** (**Load range** for a custom range). Both sale and refund selection are equivalent to the half-open interval from local midnight on `from` to local midnight on the day after `to`, including daylight-saving changes. The CLI requires explicit `--from` and `--to` dates.

An order belongs to the payment day from `paidAt`. Historical orders without `paidAt` use `createdAt` as the fallback. The JSON and CSV output identify the source as `paidAt` or `createdAt`, so the fallback remains visible to the accountant.

Refunds use the `createdAt` timestamp of the observed refund ledger record. A refund reduces the period in which that record was created, not the original sale period. The export reads observed refunds from both staff refund and out-of-stock refund ledgers. Only `submitted`, `succeeded`, and `unconfirmed` rows with a provider refund ID are included.

Refunds made directly at the payment provider leave no platform refund record, and the platform does not store the refunded total reported by the provider. The export therefore cannot date or even always measure them. It keeps the dated, recorded refunds in the VAT-rate totals and lists the order under **Refunds to reconcile with the payment provider** with its paid amount, recorded refund total and a reason:

- `full_refund_not_recorded`: the order is fully refunded but its records cover less than the payment; the difference is shown as the unrecorded amount;
- `partial_refund_not_recorded`: the order is partially refunded and has no refund record; the unrecorded amount is unknown;
- `provider_refunds_unverified`: the order is partially refunded and has refund records below the payment; further refunds may exist only at the payment provider, so the unrecorded amount is unknown.

These amounts are not in any VAT-rate total. Reconcile each listed order at the payment provider and state any further refund manually. An order is listed in every period in which it is selected.

## Included and excluded orders

The database export selects live, paid, partially refunded, or refunded orders for the requested order or refund period. It then excludes:

- orders with a non-empty company tax ID or an explicit invoice request (`invoiceRequested: true`);
- orders with an issued invoice, an accepted KSeF submission, or another invoice state covered by the existing invoice exclusion rules;
- zero-value orders; and
- test-mode orders.

An order with a later-issued invoice leaves subsequent runs, including a re-run of the original sale period. The export does not convert foreign currencies or infer a Polish VAT treatment for a non-Polish billing country.

## VAT and amounts

All amounts are integer minor units. Stored VAT rates on order lines are used; current product or workspace settings are never consulted. Product, bundle, and shipping lines remain separate, and shipping keeps its own stored VAT rate. Paid gross is allocated with the existing cumulative ledger rounding behavior and then split into net and VAT with `splitProductGross` and the stored rate. Rate totals sum the rounded line amounts. An accountant calculating VAT from summed gross can obtain a different rounding result; this export does not introduce a second calculation.

A domestic order whose allocated line amounts do not add up to the amount paid (for example a shipping line above the payment) is not allocated. Its sale and its refunds in the period stay out of the VAT-rate totals and are listed under **Orders needing manual handling** with the amount paid, the line total and the amount refunded in the period.

Orders in a currency other than PLN, or with a stored billing country other than `PL`, are listed under **Orders in a foreign currency or billed outside Poland** with their gross amount net of refunds recorded in the period. They do not contribute to PLN totals and are not converted. The billing country is the one stored with the order; the export does not determine the VAT treatment. JSON `currency` is always `PLN`: foreign-currency orders appear only in that section.

Orders with a stored cross-border VAT decision that is not domestic (an OSS sale, or a decision that needs manual handling or is pending) or that records a business buyer confirmed in VIES are listed under **Orders with a cross-border VAT decision**, before any other check, with their status and their gross paid in the period less refunds recorded in it. They need their own record, never contribute to PLN totals, and never reach the line, refund or reconciliation checks. Each selected order is in the totals or in exactly one of the separate lists: cross-border decisions, foreign currency or billing outside Poland, or orders needing manual handling. Refunds needing manual allocation and refunds to reconcile belong to orders counted in the totals or, for reconciliation, in the foreign list.

The whole period fails validation instead of guessing when an eligible order has missing lines or a missing stored VAT rate (`missing_lines_or_rates`), has refund records with a non-positive amount, another currency or a total above the payment (`invalid_refund_records`), or has a positive payment and no stored line amount (`no_line_gross`). The error carries the reason and the IDs of the affected orders, and Studio shows both in the user's language.

## Refund rules

- A full refund emits negative rows mirroring every stored line and its stored VAT rate.
- A partial refund for a one-rate order emits one negative row at that rate using the existing gross-to-net/VAT calculation. Each refund is split on its own, so several partial refunds on different days can differ by ±0.01 in net or VAT from a split of their sum.
- A partial refund for a multi-rate order is never split. It is listed under **Refunds needing manual allocation** with its amount, date, and possible rates.
- Several refunds are treated as a full refund only when their amounts exactly sum to the paid amount and every record has the same `Europe/Warsaw` calendar day. They emit one exact reversal of every paid line on that day. Multi-rate partial refunds spanning different days remain manual even if their eventual sum is the full payment: the ledger does not identify which rate was refunded on each day.
- Refund ledger amounts must be positive integers, use the order currency, and not exceed the payment in total. Inconsistent records fail validation instead of being clipped or converted.

Refunds that still need manual VAT allocation are not deducted from any VAT-rate total. In Studio the total row shows their count and gross amount and a table lists each one; the CSV lists them in their own section.

## Output

JSON contains:

- one row for each VAT rate, including order IDs behind the rate;
- integer net, VAT, and gross totals;
- `orders`, one entry per order with a row in the period, including refund-only orders whose sale date is outside the range;
- line-level sale and refund details;
- refunds requiring manual allocation;
- orders in a foreign currency or billed outside Poland;
- orders with a cross-border VAT decision;
- refunds to reconcile with the payment provider; and
- orders needing manual handling.

CSV contains seven labelled sections in this order:

1. `summary`: rows per VAT rate and a `TOTAL` row with order IDs;
2. `details`: rows per sale or refund line;
3. `refunds_needing_manual_allocation`;
4. `foreign_currency_or_billing_outside_poland`;
5. `cross_border_vat_decision`;
6. `refunds_to_reconcile_with_payment_provider`, with `unknown` where the unrecorded amount is unknown; and
7. `orders_needing_manual_handling`.

Text cells starting with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with `'` so spreadsheets do not run them as formulas; numeric cells, including negative amounts, are not prefixed.

Keep the generated CSV with the accounting records because the summary is computed from current stored order and invoice state. An export of the current month can change between two runs on the same day as orders are paid, refunded or invoiced.
