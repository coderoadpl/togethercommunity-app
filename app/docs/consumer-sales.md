# Uninvoiced consumer sales

The Studio Orders export **Consumer sales without invoice (WEW)** and the `orders consumer-sales-summary` CLI command use the same application use case. The export is an accounting aid for preparing an internal document (WEW), not tax advice or a tax document.

## Periods and timestamps

The Studio card defaults to the previous calendar month in `Europe/Warsaw`, the platform's existing fixed sales timezone (there is no per-workspace timezone setting). It also provides the current calendar month and a custom inclusive date range. Both sale and refund selection are equivalent to the half-open interval from local midnight on `from` to local midnight on the day after `to`, including daylight-saving changes. The CLI requires explicit `--from` and `--to` dates.

An order belongs to the payment day from `paidAt`. Historical orders without `paidAt` use `createdAt` as the fallback. The JSON and CSV output identify the source as `paidAt` or `createdAt`, so the fallback remains visible to the accountant.

Refunds use the `createdAt` timestamp of the observed refund ledger record. A refund reduces the period in which that record was created, not the original sale period. The export reads observed refunds from both staff refund and out-of-stock refund ledgers. Only `submitted`, `succeeded`, and `unconfirmed` rows with a provider refund ID are included. A refund status without a dated ledger is insufficient: a partially refunded order with no observed records, or a fully refunded order whose observed records do not reconcile to the payment, fails validation. External-provider refunds without these records cannot be assigned a truthful recording date by this export.

## Included and excluded orders

The database export selects live, paid, partially refunded, or refunded orders for the requested order or refund period. It then excludes:

- orders with a non-empty company tax ID or an explicit invoice request (`invoiceRequested: true`);
- orders with an issued invoice, an accepted KSeF submission, or another invoice state covered by the existing invoice exclusion rules;
- zero-value orders; and
- test-mode orders.

An order with a later-issued invoice leaves subsequent runs, including a re-run of the original sale period. The export does not convert foreign currencies or infer a Polish VAT treatment for a non-Polish billing country.

## VAT and amounts

All amounts are integer minor units. Stored VAT rates on order lines are used; current product or workspace settings are never consulted. Product, bundle, and shipping lines remain separate, and shipping keeps its own stored VAT rate. Paid gross is allocated with the existing cumulative ledger rounding behavior and then split into net and VAT with `splitProductGross` and the stored rate. Rate totals sum the rounded line amounts. An accountant calculating VAT from summed gross can obtain a different rounding result; this export does not introduce a second calculation.

Orders in a currency other than PLN, or with a billing country other than `PL`, are shown in a separate foreign/non-Polish VAT section and CSV section. They do not contribute to PLN totals and are not converted.

If an eligible order has missing lines or a missing stored VAT rate, the entire period fails validation rather than guessing a historical tax treatment.

## Refund rules

- A full refund emits negative rows mirroring every stored line and its stored VAT rate.
- A partial refund for a one-rate order emits one negative row at that rate using the existing gross-to-net/VAT calculation.
- A partial refund for a multi-rate order is never split. It is listed under **Refunds needing manual allocation** with its amount, date, and possible rates.
- Several refunds are treated as a full refund only when their amounts exactly sum to the paid amount and every record has the same `Europe/Warsaw` calendar day. They emit one exact reversal of every paid line on that day. Multi-rate partial refunds spanning different days remain manual even if their eventual sum is the full payment: the ledger does not identify which rate was refunded on each day.
- Refund ledger amounts must be positive integers, use the order currency, and not exceed the payment in total. Inconsistent records fail validation instead of being clipped or converted.

The grand-total row shows the count and gross amount of refunds that still need manual VAT allocation. Those refunds are not silently deducted from a VAT-rate total.

## Output

JSON contains:

- one row for each VAT rate, including order IDs behind the rate;
- integer net, VAT, and gross totals;
- line-level sale and refund details;
- refunds requiring manual allocation; and
- foreign-currency or non-Polish-VAT orders.

CSV contains four labelled sections in this order:

1. summary rows per VAT rate and a total row;
2. detail rows per sale or refund line;
3. refunds requiring manual allocation; and
4. foreign-currency or non-Polish-VAT orders.

Keep the generated CSV with the accounting records because the summary is computed from current stored order and invoice state.
