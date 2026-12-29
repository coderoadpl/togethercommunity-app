# iFirma and invoices

Together delegates VAT invoice issuance to the tenant's iFirma account. The tenant remains the seller of record. Together stores the paid order ledger, immutable billing snapshot, iFirma document reference, assigned invoice number, and lifecycle events. No route, session, key or scheduled job changes a billing snapshot after payment; the single exception is the operator-run [repair of older checkout billing](#repair-older-checkout-billing).

Together can also submit FA(3) invoices directly to KSeF 2.0. Direct KSeF uses Together's own immutable per-tenant P_2 numbering, stores the exact XML and SHA-256 before transport, and processes every network step asynchronously.

## Currency limitation

Checkout and order ledgers retain the selected currency. iFirma rejects an order
whose ledger currency is not PLN in `adapters/invoicing/ifirma.ts`. The KSeF
path issues a non-PLN invoice when cross-border handling applies: the invoice
keeps the order currency and states VAT in PLN at the NBP rate described in
[Cross-border VAT rules](cross-border-vat.md). With handling off, the KSeF path
rejects a new non-PLN order unless a stored decision or a continuing choice
keeps it on the decision path. The deemed-choice exception is limited to
potentially qualifying consumer sales to another member state or an unknown
place; it does not enable foreign-currency invoices for domestic, non-EU or
Polish-NIP or VIES-confirmed business orders while handling is off. An unverified
EU VAT id does not by itself establish that exception; uncertain evidence goes
through the decision path. Those confirmed exclusions keep the previous
behavior. A potentially binding OSS election reservation holds new qualifying
invoices until it resolves. Requesting an existing non-failed invoice returns
it without taking a new VAT decision; an automatic retry also leaves that
invoice and its decision unchanged. Preview still gates the decision even when
an invoice exists.

## Connect iFirma

1. Sign in to iFirma and open the account API configuration.
2. Enable the API and generate the symmetric key named `faktura`. The other named keys (`abonent`, `rachunek`, and `wydatek`) do not authorize invoice operations.
3. Configure KSeF inside iFirma. KSeF credentials and certificates stay in iFirma and never reach Together.
4. In Together, open **Integrations → iFirma**.
5. Save the iFirma username and the `faktura` API key. Both fields are write-only: after saving, Together displays only masked previews.
6. Select **Test connection**. The test performs an authenticated, read-only invoice-list request and does not create a document.
7. In **Settings → Sales and invoicing → Automatic invoices**, select 5%, 8%, or 23% VAT, or select VAT exemption and provide its legal basis.
8. Complete a paid live-mode order with billing data, open it in **Sales**, and select **Issue invoice**. iFirma does not support test-mode orders.

If the connection test reports rejected credentials, verify the login, confirm that the saved key is the `faktura` key, and generate a replacement key in iFirma if necessary. A validation error means iFirma accepted authentication but rejected the account configuration or document data. An unavailable error from the connection test, a status refresh, or a PDF download indicates a network or iFirma technical failure and can be retried. If **Issue invoice** reports that iFirma may already have created the invoice, do not retry it; follow [An invoice iFirma may have created](#an-invoice-ifirma-may-have-created).

## What Together sends

Together creates a paid domestic VAT invoice in PLN for a Polish billing address. Each position uses the immutable paid-order product name and amount rather than a current product price. The order stores the paid `amountCents` and aggregate `discountCents`, while its product lines retain their original gross totals. For per-unit coupons, each discounted product line also records its own `discountCents`, computed at checkout with the unit-price cap and quantity. Invoice positions and the consumer-sales export allocate the paid product amount using each line's original gross total minus its recorded discount, never below zero; shipping retains its original gross amount. Orders without recorded line discounts, including older orders and whole-order coupons, keep the proportional allocation across original product gross totals. The code references are the [stored order-line schema and `allocatePaidOrderLineGross`](../core/domain/commerce.ts), the [invoice position builder](../core/server/usecases/invoices.ts), and the [consumer-sales projection](../core/server/usecases/consumer-sales.ts). This describes the current data flow only and is not a bookkeeping or tax conclusion. Products without an explicit VAT rate store a null override and follow **Settings → Sales and invoicing → Automatic invoices**; creating or editing a product does not freeze that default. For a single-product order without an explicit override, the invoice uses the current Settings treatment at issue time, including B2C invoices requested later. An explicit product rate is frozen on the order line; a sales link freezes every line's resolved rate at checkout. A sales link produces one position per product, with mixed 5%, 8%, 23%, and exempt rates supported by both iFirma and KSeF. The iFirma request event freezes the positions. KSeF captures the positions with its frozen XML when the invoice is queued; in manual mode this happens on the send action. Every position is treated as delivered at the time of sale; there is no advance-payment invoice flow. When Together generates a KSeF XML, the sale date is the Warsaw calendar date of the time the order records as paid, or of order creation if no paid time is recorded; an XML frozen earlier is not regenerated. Together takes the paid time from its own clock at the moment it first records the order as paid, not from Stripe's timestamp, so a payment made shortly before Warsaw midnight and recorded after it has the next calendar day as its sale date. An integration enrollment or a simulated purchase is recorded as paid at the time it is created. FA(3) includes the sale date in `P_6` only when it differs from the issue date. For bundles, allocation uses cumulative integer-cent rounding over these product-line weights; the position gross amounts, including shipping, sum exactly to the paid order total. Net and VAT amounts are computed separately per discounted position. An order line may carry a quantity; a line without one is one unit, and its stored gross, net and VAT are line totals. A line above one unit is invoiced with its quantity and unit price: FA(3) `P_8B` is the quantity, `P_11` the position net and `P_9A` the unit net with up to eight decimals (the `TKwotowy2` limit), so the quantity times `P_9A` rounded to grosze equals `P_11`; a unit net in whole grosze keeps two decimals, as on single-unit positions; iFirma `Ilosc` is the quantity and `CenaJednostkowa` the unit gross. When the discounted line gross does not divide evenly by the quantity, the line becomes two positions: all units but one at the rounded-down unit gross and one unit at the remainder, so unit prices stay whole grosze and the positions add up exactly to the line. The first position's net and VAT come from its own gross; the second takes the rest of the line's net and VAT, so the line's net and VAT are unchanged. The buyer comes from the immutable checkout billing snapshot unless staff supplied a billing correction; a B2B buyer includes the NIP, while a B2C buyer does not.

Naming decision (2026-10-08): single-product invoice positions also use the stored order-line name. New orders capture that name at purchase; pre-existing orders received the product title current when migration `0136_order_lines.sql` backfilled them. Renaming a product afterward does not change the position name on an invoice requested later. This deliberately changes the previous behavior, which used the current product title at invoice issuance, and keeps invoice names consistent with the order ledger.

iFirma assigns the fiscal number. The sale date Together sends is the Warsaw calendar date of the time the order records as paid, or of order creation if no paid time is recorded, and the issue date is the Warsaw calendar date of the create request. Together persists the iFirma identifier immediately after creation, then reads the document back by that identifier. A retry with a stored iFirma identifier reads the existing document without creating another. Together does not retry an ambiguous creation outcome without an identifier; see [An invoice iFirma may have created](#an-invoice-ifirma-may-have-created). PDF downloads are fetched by Together with the tenant credentials and streamed to the authenticated staff browser.

iFirma requires query parameters to be excluded from the URL used to calculate its HMAC authentication header. The adapter follows the [official authentication-header specification](https://api.ifirma.pl/naglowek-autoryzacji/).

### An invoice iFirma may have created

Together sends the create request once: it follows no redirect, and the request is not repeated on a new connection. The creation counts as unknown when that request gets:

- no answer, an answer that is cut off, or an answer that starts as a JSON object but is not valid JSON;
- an answer that does not confirm the creation but carries a document identifier, whatever its HTTP status or code;
- an answer in which a field named `Kod` or `Identyfikator` is repeated, stands anywhere but directly inside the top-level `response` object, or is spelled with other upper or lower case, whatever its HTTP status; or an answer that is not a JSON object or array and contains one of these names in quotation marks. Text inside a JSON value does not count;
- code 0 with an error status or without an identifier, or code 100, with any HTTP status. The [iFirma code list](https://api.ifirma.pl/faq/) describes code 100 only as a technical problem, so it does not show that no document exists;
- a code that is not a number, or an undocumented code outside HTTP 4xx;
- HTTP 408, any HTTP 5xx, a redirect, or an unreadable success answer, unless it carries a documented refusal code.

The invoice is then stored as failed with `provider_create_uncertain`, and neither **Issue invoice** nor automatic issuance sends it again.

Without an identifier, a documented refusal code (101, 102, 200, 201, 202, 400, 401, 402, 403, 499, or 500) is a definite refusal with any HTTP status, including 408 and 5xx. So is any other HTTP 4xx answer, such as 401 or 429, that matches no case above. Together recognizes a cut-off answer by its declared length, by chunked encoding, or by a JSON object that does not end, so a cut before the first readable byte, or inside an answer that is not a JSON object, can go unnoticed: an empty HTTP 4xx answer without a declared length, except 407 and 408, counts as a refusal. The check for an unknown creation does not block a refused invoice. Correct the cause and select **Issue invoice** again; the existing VAT and eligibility checks still apply.

Check the iFirma account that issued the invoice and match the sale to exactly one document. Buyer, amount, and date alone do not identify a document, especially for generic retail buyers, and an immediate search without a result does not prove that a timed-out creation failed.

- If the document exists, it is the invoice for this order. Together cannot attach it to the order, so its number, status, and PDF stay available only in iFirma.
- If the result is not conclusive, do not issue another invoice. Ask iFirma first.
- If it is confirmed that no document was created, Together still cannot release the order for another attempt. Only then issue the invoice directly in iFirma, using the paid order ledger as the amount source.

Whichever way it is resolved, the order keeps its failed invoice in Together. Tell the accountant how it was resolved, because the consumer sales summary below does not know the result.

### Failed iFirma invoices from earlier versions

A failed iFirma invoice without a stored identifier that an earlier version stored may stand for a document that iFirma created, and the stored error value does not prove otherwise. Check every such invoice in iFirma before issuing it again and before using the [consumer sales summary](#uninvoiced-consumer-sales-summary) totals. Together blocks another attempt only if the order's latest failed invoice stores `integration_unavailable` or `provider_create_uncertain`, and of these invoices the summary leaves out only those with `provider_create_uncertain`.

## Automatic issuance

Automatic issuance is off by default. The owner can enable it under **Settings → Sales and invoicing → Automatic invoices** and select one scope:

- **B2B only** issues an invoice only when the paid order billing snapshot contains a NIP. Paid B2C orders are recorded as skipped.
- **All orders** also issues a B2C invoice when no NIP is present. If the checkout had no billing snapshot, Together sends an individual retail-buyer record without a NIP.

Automatic issuance runs outside the payment-webhook response path after payment fulfillment. Provider requests time out after eight seconds. An iFirma failure never rolls back the purchase, payment, or access grant. The failed invoice projection and lifecycle event remain available for diagnosis, and staff can select **Issue invoice** again unless iFirma may already have created the invoice; the existing VAT and eligibility checks still apply. Subscription renewal orders carry the original billing snapshot and are eligible for the same automatic or staff-triggered issuance flow.

## B2C invoices on request

On the Together checkout page, a buyer can reveal the invoice fields and supply a name and address without a NIP. A direct sales-link checkout can retain billing even without an invoice request. Staff can issue a B2C invoice from the paid order detail during the applicable three-month request window.

If the paid order has no billing snapshot, Together cannot add or edit one after payment. Handle that exceptional request directly in iFirma within the applicable legal window, using the paid order ledger as the amount source. The [repair of older checkout billing](#repair-older-checkout-billing) is not a way to serve such a request: it writes only a tax ID that the order's own Stripe checkout session already holds.

## Uninvoiced consumer sales summary

On the Studio Orders page, open **Export** → **Consumer sales without invoice (WEW)**, choose the previous month, the current month or a custom inclusive range in `Europe/Warsaw`, and select **Load month** (**Load range** for a custom range). No period is selected or loaded by default. It groups stored order lines by 5%, 8%, 23%, and exempt VAT rates and shows distinct order counts, line counts, net, VAT, and gross in integer cents. Totals count a mixed-rate order once. As for invoice positions, the paid product amount is allocated using the existing cumulative rounding behavior over stored product gross totals minus recorded line discounts, never below zero, with shipping kept at its original gross amount; without line discounts the original proportional allocation is unchanged. Each allocated gross amount is split into net and VAT at its stored rate. This includes partial and 100% coupon discounts; current prices and tax settings are never used. An order whose allocated lines do not add up to the amount paid, such as a shipping line above the payment, is kept out of the totals and listed for manual handling. See [Uninvoiced consumer sales](consumer-sales.md) for the complete output and refund rules.

Selection is scoped to the workspace: live paid, partially refunded, or refunded orders, with no NIP in the immutable billing snapshot (an absent snapshot also qualifies), no explicit invoice request, no issued or otherwise excluded invoice, no zero-value order, and no test-mode order. Invoice rows in `requested`, `queued`, `submitting`, `processing`, `issued`, `delivered`, or `conflict` status exclude the order, including accepted KSeF invoices awaiting UPO and KSeF 440 conflicts. A failed invoice also excludes the order if it has `provider_create_uncertain`, a stored issue timestamp, an iFirma provider invoice ID, or a KSeF number (including the original number). A skipped invoice event, an absent invoice, or a definitive failure without that evidence does not exclude the order. The sale period uses the order's sale time as a `Europe/Warsaw` calendar date: its payment time (`paidAt`), falling back to its creation time (`createdAt`), exposed as the date source, for an order paid before payment times were recorded. A sale whose payment failed in one month and succeeded in a later month therefore appears once, in the month of payment. Refunds reduce the period containing the refund ledger record's `createdAt`. An order with a stored [cross-border VAT decision](cross-border-vat.md#how-together-applies-the-rules) that is not entirely domestic, including a `manual` or `pending` one, or that establishes a business buyer through VIES (row B3, taxed in Poland), is listed separately as a cross-border order in every refund state, because it is not a domestic consumer sale. Otherwise, orders in a foreign currency or with a stored billing country outside Poland are listed separately and never converted into PLN totals. Each selected order is in the totals or in exactly one of these separate lists, never both. The orders and their cross-border flag are read in one database statement, so a decision stored while the summary runs moves an order from one place to the other but never drops it from both or lists it twice. Refunds made at the payment provider without a platform refund record cannot be dated; their orders are listed for reconciliation with the payment provider.

Before using the totals, check the [failed iFirma invoices from earlier versions](#failed-ifirma-invoices-from-earlier-versions).

The summary is input for the accountant's collective **internal document (WEW)** and is not itself a tax document. It is computed live. An invoice issued later on request removes that order from subsequent summary runs, including a re-run of the original sales month; it does not move the sale into the invoice month. A tax ID restored by the [repair of older checkout billing](#repair-older-checkout-billing) has the same effect: the order leaves every later run, including a re-run of a month that was already exported. Export once per month after the applicable on-request window, or keep the exported file as the record used for bookkeeping. Invoices handled directly outside Together must be reconciled by the accountant because this summary sees only invoice rows recorded in Together.

**Download CSV** exports seven labelled sections: summary rows per VAT rate and a `TOTAL` row with order IDs; detail rows for each sale or refund line; refunds needing manual allocation; orders in a foreign currency or billed outside Poland; orders with a cross-border VAT decision, with the gross paid in the period less refunds recorded in it; refunds to reconcile with the payment provider; and orders needing manual handling. The file records the range, timezone, currency, generated timestamp, counts, and integer-cent amounts. JSON contains the same sections. If eligible orders have missing lines or unresolved stored VAT rates, invalid refund records, or a positive payment with zero stored line gross, the summary returns a validation error whose details carry the reason and the order IDs, and Studio shows both; it does not guess a rate or omit the orders.

**Known historical VAT gap:** single-product checkouts that inherit workspace VAT can store a null line rate. Although the subscription lifecycle supplies no lines, migration 0136's insert trigger captures a single product line; that migration also backfills older orders. Both copy the product VAT rate, which can be null when it inherits the workspace default. Explicit product rates therefore work for subscriptions, but unresolved rates or missing lines on any eligible order block the entire period: the Studio card and CSV cannot provide that month’s summary. Orders contain no historical workspace VAT-setting snapshot, and backfilled product rates reflect migration time rather than a verified payment-time snapshot. Current settings and product VAT can differ from those at payment, and an uninvoiced order need not have a frozen invoice treatment. No fallback has been selected: reliable historical VAT data or an explicit owner decision about fallback treatment is required before blocked periods can be summarized.

The endpoint is `GET /api/orders/consumer-sales-summary?from=YYYY-MM-DD&to=YYYY-MM-DD`; `format=csv` returns a downloadable CSV. Both formats require `order:export`.

Add `reportVersion=3` to every direct request for the current report, which adds the separate `crossBorderOrders` exclusion list. The Studio and the CLI send `3` and require `x-consumer-sales-version` of at least `3` for both JSON and CSV. This server accepts whole-number versions from `2` through `1000`. For `2` it returns the version 2 JSON shape and CSV sections, omitting the cross-border list and section and naming version `2` in the header, only when that list is empty; otherwise it refuses with `503` and reason `report_version_unavailable`, so a release 2 client cannot silently lose exclusions. For `3` or later it returns its own version `3`. The version header is present on successful reports only. A request without the parameter keeps the previous compatibility rule: plain sales alone are allowed, but refunds, foreign-currency orders, orders excluded because of the billing country, cross-border exclusions, manual handling or negative amounts cause the same refusal because an old client cannot show them. Direct callers must add the version parameter to resolve that refusal. Release 2 accepts later requested version numbers up to `1000` but answers with version `2`; a version `3` client therefore refuses both its JSON and CSV until the server update finishes, even for an empty period. A server predating negotiation ignores the parameter and sends no header. Update guidance appears only when the header is missing or too low, or when the server refuses with `report_version_unavailable`; malformed data under a sufficient version remains an ordinary contract error.

During a rollout or rollback, servers with report version 2 and report version 3 answer side by side. A version 2 server does not read stored cross-border VAT decisions and can include those orders in domestic totals. After a rollout, once every server answers with version 3, repeat any report generated during that window. After a rollback to version 2, repeating does not correct the totals: do not use reports for periods with cross-border orders until version 3 serves again, or reconcile those orders separately.

CLI parity:

```bash
pnpm --silent run cli --json --tenant acme orders consumer-sales-summary --from 2026-09-01 --to 2026-09-30
pnpm --silent run cli --tenant acme orders consumer-sales-summary --from 2026-09-01 --to 2026-09-30 --format csv --out consumer-sales.csv
```

## Complete a business buyer's billing details

In **Sales**, open the paid order and select **Complete invoice data** if the business buyer's billing details are incomplete. An owner or admin with `invoice:write` can save a complete name and Polish address through `POST /api/orders/:orderId/billing-details`. The order must already have a NIP, and that NIP cannot change. Use a postal code in `NN-NNN` format. Saving is allowed before any invoice record exists, while the sole record is a held KSeF invoice with no number or frozen XML, or when the sole record is a failed iFirma invoice with `billing_details_incomplete`, no provider invoice ID, and no invoice number.

Only Together's billing check before contacting iFirma records `billing_details_incomplete`. A failed invoice with `validation` remains ineligible, since iFirma itself can return that error. If billing is still incomplete and the only invoice record is an older iFirma `validation` failure without a provider invoice ID or invoice number, select **Issue invoice** to recheck billing without contacting iFirma while the workspace still uses iFirma; if Together can determine the order's current VAT treatment, it must match the treatment saved on the last invoice request. A VAT conflict leaves the record ineligible for correction; after a switch to KSeF, the retry returns the failed iFirma record unchanged if KSeF submission is available.

An unfinished cross-border VAT reservation (pending with no cause and a zero threshold amount) does not by itself refuse an otherwise eligible correction. The order lock serializes the correction with completion of the VAT decision, and a lookup based on the earlier billing must retry. A final VAT decision or a pending outcome with a known cause still refuses correction.

The correction is stored separately without changing what the buyer supplied at payment. Use **Correct invoice data** to replace a saved correction while it is still eligible. Saving does not issue the invoice; the normal issue or send action uses the corrected data. Each save, including replacements, records the actor, time, order, changed fields and redacted before/after field state in the invoice audit trail. The audit event does not copy names, addresses or the NIP. The correction and audit event commit together, and frozen XML is never regenerated.

The orders CSV export uses the effective billing shown on the invoice; the JSON export keeps the checkout snapshot in `billing` and the staff correction in `billingCorrection`.

## Repair older checkout billing

`scripts/repair-order-billing.ts` repairs the stored checkout billing of one workspace's paid, partially refunded and refunded orders:

- **Tax ID restore.** A Stripe-hosted direct checkout whose session carries a valid Polish NIP (`pl_nip`, or `eu_vat` with a `PL` prefix) but whose stored billing has no NIP gets that NIP and `invoice_requested = true`. Stored billing keeps every other field; a billing stub also takes each blank address, postal code and city from the session, field by field, and an order without stored billing receives the billing derived from the session. A tax ID on a session that was not a direct checkout is never restored. Staff complete a missing name or address with **Complete invoice data**.
- **Billing stub cleanup.** A billing stub is exactly the shape the checkout once stored: a company name and a country, each any text, an address, postal code and city that are empty or only whitespace, a NIP that is missing, `null`, empty or only whitespace, and no other field. It is not an invoice request: billing is set to `NULL`, and so is `invoice_requested`, whatever it held, so the order moves to the `none` billing filter and the `unknown` invoice-requested filter and leaves the buyer's billing history. The one exception is a stub on a platform checkout form order created before recording began, described below, which gets `invoice_requested = false` and moves to the `no` filter.
- **Invoice-request backfill.** Where `invoice_requested` is unknown, the script applies the rule live checkouts use, with the one exception for API checkouts below. A valid NIP sets `true`. An address without a NIP sets `true` unless the order came from a direct checkout, where it stays unknown, as described in [payments](payments.md). An order without billing becomes `false` only when `--recording-began` is given, the order was created strictly before that instant, and it has the shape of the platform's own checkout form: a Stripe checkout session with no sales link, or a sales-link session that was not a direct checkout. Since that release the hosted form always records yes or no, so an unknown flag on a later order never came from it, and such orders stay unknown. A checkout started through the API before that instant stores the same shape as a hosted-form order, so it also becomes `false`: stored orders cannot tell the two apart. Without stored billing, direct checkouts whose session carries no NIP, Stripe orders without a checkout session, other providers and staff-created orders stay unknown, because stored orders cannot show which form the buyer used; with a NIP, or with an address on an order that is not a direct checkout, they get `true` like any other order. Renewal orders carry no checkout session, so each recorded renewal is judged on its own stored billing and never takes the value of the subscription's first order; a renewal recorded after the repair inherits `invoice_requested` from the latest order of its subscription, as described in [payments](payments.md).

Pass `--recording-began` the moment the deployment began recording the buyer's invoice choice: the time the release that sends `invoiceRequested` from the hosted checkout went live on that deployment, as an ISO 8601 date-time with `Z` or an explicit offset, for example `2026-11-20T09:30:00+01:00`. Without the option the script never writes `false`. An order whose stored creation time is not such a date-time is treated as created after the instant. The option is valid for a dry run and for `--apply`, never with `--restore`.

The script never changes billing on an order that has any invoice record and never restores a tax ID over a billing correction. An apply never writes billing that fails the checkout billing rules. A restore writes back the previous values recorded in the restore file, billing stubs included, and only where the order's current values still equal what the apply wrote; it does not restore billing on an order that has gained an invoice record or a billing correction since. A restore file whose billing is not a stored billing shape, an object with no field beyond the six billing fields and text in each (the NIP may be `null`), is refused. An order whose buyer has been erased, because its member row carries `deleted_at` or the workspace's `erased_member_imports` names the member, is checked before anything else: the dry run, the apply and the restore leave it unchanged and list it under `erasedMember`, and the dry run and the apply never read its session, so no buyer data is written after erasure. An order whose buyer was erased after an apply therefore keeps the repaired values on restore. Stored billing the script cannot read, a NIP that fails validation and billing it would write but that fails validation are each skipped into their own list. A Stripe sales-link order whose decision depends on its session is reported as unverified and left unchanged when the session cannot be read, is incomplete, belongs to another workspace or another order, or no longer matches the session ID and mode the order has when the rows are locked. This applies also when `invoice_requested` is already set. It reads sessions with the workspace's Stripe key for the order's mode and changes nothing at Stripe. Its output lists order IDs and counts only, with any NIP masked to the last three digits.

The repair is the one exception to the rule that a paid order's billing snapshot never changes, and it is not a correction: it writes a tax ID and address only from the order's own checkout session, removes a stub that is not an invoice request, and fills an unknown `invoice_requested` by the rule live checkouts use, except that a checkout started through the API before recording began becomes `false`, where the live rule leaves it unknown. Staff changes to invoice data stay separate corrections. Three effects reach beyond the repaired rows:

- **Consumer sales summary.** An order that gains a NIP leaves the [Uninvoiced consumer sales summary](#uninvoiced-consumer-sales-summary), also for months that were already exported. After an apply, give the accountant the `taxIdRestored` order IDs of every month whose summary was exported before the repair.
- **A stored value on a stub.** A billing stub loses its `invoice_requested` value, yes or no, with the stub: the flag becomes unknown, or `false` under the exception above. The dry run lists every cleared stub under `bogusBillingCleared`, and the restore file keeps each previous value.
- **Change log consumers.** Every repaired order appears again in the order change feed with its final state.

Run it from `app/` with `DATABASE_URL` and `SECRETS_MASTER_KEY` set for the target database. Start with a dry run, the default:

```bash
pnpm exec tsx scripts/repair-order-billing.ts --tenant <tenant-id> --recording-began <instant>
```

Applying runs every write in one transaction and changes at most 5,000 orders; a larger run is refused before the restore file is written. Before the first write it saves, for each order it changes, the `billing` and `invoice_requested` before the repair and the values the repair writes to `--restore-file`. The file is created with mode `0600`, an existing file is never overwritten, and the file and its directory are synced to disk and the file is read back before any write. It contains billing data, so create it in a private directory, keep it with the database backups and delete it when it is no longer needed. `--expect-max` refuses the run when more orders would change than the dry run showed:

```bash
pnpm exec tsx scripts/repair-order-billing.ts --tenant <tenant-id> --recording-began <instant> --apply --restore-file <path> --expect-max <count>
```

Give the apply the same `--recording-began` as the dry run it follows. Both print the instant they used as `recordingBegan`, in UTC, or `null` without the option, so the two runs can be compared.

If an apply fails after the file is written, the transaction rolls back and the file remains, describing changes that were never committed. Delete it, and give every new apply a new path. The one exception is an error line with stage `database` and step `close` that follows the result line of an apply or a restore: the changes are committed and only closing the connection failed. Keep the restore file and rerun the dry run to confirm the result.

Paid-order billing is immutable for the application: the trigger rejects a billing change only while the order's previous status is `paid`. The script moves each affected paid order to `pending`, then sets its billing, `invoice_requested` and `paid` status in one statement, inside the same transaction, so the trigger stays enabled for every other writer. Every order update adds a marker to the [order change log](data-atomicity.md#order-change-log): two for a paid order whose billing changes, and one for a billing change on a refunded or partially refunded order or for a change of `invoice_requested` alone, on apply and on restore. The feed reads each order's entry at fetch time, so its consumers re-read the order's final committed state and never see the intermediate `pending`.

To undo an apply, restore the saved values in one transaction:

```bash
pnpm exec tsx scripts/repair-order-billing.ts --tenant <tenant-id> --restore <path>
```

Restore locks each listed order and writes it back only when it still holds the values the repair wrote. The output lists every entry once:

- `restored`: the order held the repaired values and got its previous values back.
- `unchanged`: the order already holds its previous values; nothing is written.
- `erasedMember`: the order's buyer has been erased; nothing is written, whatever values the order holds.
- `invoicedSinceApply`: restoring would change billing, but the order has an invoice record or a billing correction since the apply; nothing is written.
- `changedSinceApply`: something else changed the order's billing or `invoice_requested` since the apply; nothing is written.
- `missing`: the order no longer exists.

One conflicting or missing order never stops the rest. A restore file from an earlier version of the script is refused. Apply and restore print only the counts and order IDs they handled; rerun the dry run to confirm the result. A second apply reports no changes. On production, the owner takes a restore point first and runs the commands.

When a run fails, the script prints one JSON line to stderr with the failing stage (`arguments`, `environment`, `restore-file`, `database` or `provider`), the error name, a Postgres error code when there is one, and a step label, and exits with code 1. It never prints error messages, which can carry order data.

## Retention and erasure

Paid-order billing snapshots are immutable for the application. The only path that rewrites one is the operator-run [repair of older checkout billing](#repair-older-checkout-billing), under the decision recorded in `app/CLAUDE.md`, and it never changes billing on an order that has an invoice record. Invoices and their append-only lifecycle events are fiscal records. Member erasure pseudonymizes the member but does not delete invoice rows or their order relationship.

## Direct KSeF 2.0

### Generate and connect a token

1. Sign in to KSeF in the tenant's NIP context.
2. Open the token management screen and generate a token with `InvoiceWrite`. Token permissions cannot be changed later; replace the token if the permission set must change.
3. Copy the token when KSeF displays it. KSeF shows its secret value only once.
4. In Together, open **Settings → Sales and invoicing → Automatic invoices** and select **Direct KSeF**.
5. Save the context NIP and KSeF token. Both are write-only tenant secrets; Together subsequently shows only masked previews.
6. Save the seller name, seller address, and applicable VAT rate or VAT exemption with its legal basis.
7. Select **Test connection**. Together performs the real KSeF challenge, RSA-OAEP token encryption, asynchronous authentication poll, and one-shot token redemption. It does not create an invoice.

Do not paste a KSeF access token or refresh token into Together. Those credentials are short-lived and remain in memory only. Do not upload a qualified certificate or private key; direct issuance uses the tenant-generated KSeF token.

### Provider switch and numbering

The provider switch affects new invoice requests only. Existing iFirma invoices remain attached to iFirma, while every already-frozen KSeF invoice continues through its durable KSeF job. Switching providers never moves or reissues a fiscal document.

Together allocates P_2 from an immutable yearly series per tenant and KSeF environment, such as `FV/2026/000001`. Production uses the existing `VAT` numbering series. TEST uses an internal invoice-type discriminator (`VAT_TEST`) in the same numbering tables, regardless of credential slot: live orders on a deployment with `KSEF_ENVIRONMENT=test` and test-mode orders share that TEST counter. A TEST allocation never advances or reserves a production number. The frozen invoice data and FA(3) XML retain the real invoice type (`VAT`).

Migration `0139_ksef_controlled_send.sql` adds the manual submission setting and seeds TEST counters above historical TEST allocations. Reservations without a matching frozen invoice also establish a conservative TEST lower bound because their destination cannot be established. Existing allocations, frozen invoices, production counters and unique indexes remain untouched; no fiscal number is renumbered. Production counters retain their historical high-water marks, including numbers consumed by TEST before this release. All issuing workers must use the environment-based allocator before issuance resumes after migration. KSeF retains the duplicate key `(seller NIP, invoice type, P_2)` for ten years counted from the end of the invoice year. Never change P_2 or submit a fresh copy to bypass a duplicate.

### Manual submission gate

**Settings → Sales and invoicing → Automatic invoices → Submission to KSeF** defaults to **Automatically after issuing**, including for existing workspaces. **Manually — after clicking 'Send to KSeF'** applies to both staff requests and automatic issuance. Automatic issuance still follows its enabled setting and B2B/all-orders scope.

Manual requests create a `requested` invoice with KSeF state `held`, shown as **Waiting to be sent to KSeF**. A held invoice has no P_2, issue date, frozen XML, or dispatcher job. Staff with `invoice:write` can select **Send to KSeF** on the order detail or invoice row, or select held rows in Orders and use **Send selected to KSeF**. Each selected order is sent independently; a failure stops the remaining selection and displays the error.

Sending locks the order and, within one database transaction, allocates the number from the frozen environment’s series, renders and validates the XML with the current Warsaw issue date, freezes the artifact, appends the existing `frozen` invoice event with the acting user ID and timestamp, and queues the durable job. Validation failure rolls back the allocation. Concurrent or repeated send requests return the same invoice and never allocate another number. Switching back to automatic mode leaves the held backlog untouched; those invoices still require an explicit send. The dispatcher ignores held invoices, even if a stale job refers to one.

An order cancelled because its goods sold out before the payment arrived (see the [shop guide](shop.md)) gets no invoice: requesting one or sending a held KSeF invoice for it, from Studio or the CLI, is refused with a `conflict` error (details `invoiceRefusal: order_cancelled_out_of_stock`) that says the order was cancelled for lack of stock and is being refunded, and nothing is recorded or allocated.

Buyers receive no invoice link while an invoice is held. Their PDF link becomes available only when issuance has completed. Purchase confirmation email behavior is unchanged. Staff downloads also reject held invoices.

CLI parity:

```bash
pnpm --silent run cli --tenant acme tenant settings-set --ksef-submission-mode manual
pnpm --silent run cli --tenant acme invoice send --order-id <order-id>
```

The VAT setting is labeled **Default VAT rate**. It applies to products without their own rate; an explicit product rate takes precedence.

### Preview before sending

In **Sales**, open a paid order in a workspace using Direct KSeF and select **Preview KSeF invoice**. An owner or admin with `invoice:write` can preview an order with no invoice record, or with only a held KSeF invoice that has no number or frozen XML. Use the normal download for a document that already exists.

The preview reads the order, including any billing correction, and uses the same FA(3) assembly as issuing. It does not write invoices, invoice events, number counters, fiscal artifacts, or invoice audit events, and it contacts neither KSeF nor any other provider. The usual staff authentication and identity handling still applies. The non-fiscal P_2 placeholder is `PREVIEW/YYYY/000000`, with the Warsaw year at preview time. The dialog shows the fiscal summary, local structure check failures and the official FA(3) XSD result, including errors or an explicit unavailable status. Passing these checks is not acceptance by KSeF. Staff can inspect or download the XML and download a PDF that carries a Polish banner saying it was not sent to KSeF. The preview PDF carries no verification data: no QR code, no KSeF number, no verification URL and no XML SHA-256. Each preview request reads the current data and uses the current issue date; it does not freeze a document for later sending.

### Submission states

- **Waiting to be sent to KSeF** means an unnumbered held invoice awaits a staff send action.

- **Queued** means the canonical FA(3) XML and SHA-256 are already frozen and the durable job is waiting to open a session.
- **Session opened** means the encrypted online session reference is persisted, but the invoice has not yet been sent.
- **Submitting** means the send boundary has been checkpointed. After an ambiguous timeout, Together lists that same session and correlates by the frozen invoice hash before any resend is considered.
- **Processing** means KSeF returned an invoice reference and is still validating the document. HTTP 202 is never shown as final acceptance.
- **Accepted, awaiting UPO** means status 200 and the KSeF number are persisted, while retrieval of the signed UPO is still retrying.
- **Issued** means the KSeF number and hash-verified UPO are stored. Staff can download the UPO and Together's deterministic A4 PDF visualization; the buyer receives the PDF link in `/account`.
- **Rejected** means KSeF returned a terminal schema, content, semantic, or permission failure. Correct the underlying fiscal data before creating a valid follow-up document.
- **Hard numbering conflict** means KSeF returned 440 but the original document could not be proven to match the frozen local invoice. Do not renumber or resend. Reconcile the original session, KSeF number, seller NIP, P_2, and XML hash manually.

When 440 identifies an original with the same seller NIP, invoice type, P_2, and frozen hash, Together adopts the original KSeF number and downloads its UPO. Otherwise it stops in the hard-conflict state.

### PDF visualization

Together renders the A4 visualization itself from the frozen FA(3) XML, with no PDF service and no PDF library: seller and buyer with both address lines, positions, the VAT summary with the net and VAT totals of each rate and special procedure, the payment due date and form, the KSeF number, a verification note, and the XML SHA-256. Amounts are labelled PLN because the assembler issues PLN invoices only, so the converted VAT fields `P_14_1W` to `P_14_4W` are not printed. The payment due dates and form are read from the invoice level of `Platnosc`, never from a partial payment, and each payment line wraps within its column so it never runs into the VAT summary beside it. The same bytes are produced for the same invoice. The structured invoice in KSeF and its UPO remain the fiscal documents; the PDF is only a readable copy.

The PDF uses the standard PDF fonts without embedding them. Their encoding is WinAnsi with a differences table that adds the Polish letters WinAnsi lacks, so Polish text prints with its real letters, and line wrapping uses the matching glyph widths. A character outside that encoding prints as its base letter when it has one and is otherwise left out.

An issued invoice carries the verification code KOD I (QR code I), drawn as vector squares from the matrix that the `qrcode` package computes with error correction level M. It encodes the Ministry of Finance verification address `https://qr.ksef.mf.gov.pl/invoice/<seller NIP>/<issue date DD-MM-YYYY>/<SHA-256 of the submitted XML in base64url>`; invoices frozen for KSeF TEST use the host `qr-test.ksef.mf.gov.pl`. The code, its address and the KSeF number under it appear only once KSeF has assigned the number; before that the PDF says the invoice awaits acceptance in KSeF and carries no code. QR code II and the offline certificate it needs are out of scope (see [Deferred scope](#deferred-scope)).

### Environments and operations

The order mode determines the environment when an invoice is frozen. Stripe test-mode orders use KSeF TEST (`https://api-test.ksef.mf.gov.pl/v2`) and the separate write-only tenant secrets `ksef.test.token` and `ksef.test.contextNip`. Configure them in **Integrations → Invoices → KSeF — test environment**; its connection test always targets TEST. Use a synthetic NIP because TEST is shared between integrators. Both credential cards support saving, masked previews, and removal.

Live-mode orders retain the deployment `KSEF_ENVIRONMENT` and use `ksef.token` and `ksef.contextNip`. Production deployments require the `production` environment (`https://api.ksef.mf.gov.pl/v2`). The frozen invoice stores its environment and credential slot separately: a live order on a TEST deployment still uses the live credential slot. The dispatcher uses that frozen endpoint and slot, without falling back to the other credentials. Existing frozen invoices without a slot continue using the live slot.

Authentication and session caches are isolated by environment, tenant, credential slot, NIP, and token fingerprint. Matching NIPs or tokens across live and test slots never share cached authentication or session encryption material; replacing a token requires fresh authentication.

A failed KSeF call that the dispatcher retries is recorded verbatim as the invoice's last transport error and the job's last error, and the connection test shows the same text. When authentication fails without an answer, the text names the step (`challenge`, `certificates`, `encrypt`, `ksef-token`, `poll` or `redeem`) and the failure class: the error name and code, and those of its direct cause, for example `KSeF authentication is unreachable (stage ksef-token: TypeError, caused by Error ECONNRESET)`. A successful answer that is not JSON is recorded with its HTTP status and media type, for example `KSeF authentication got an answer that is not JSON (stage challenge: HTTP 200, text/html)`. The certificate list, token refresh and authenticated requests report the failure class the same way. Names and codes outside a strict format are replaced with `unknown`, and media types outside a short list of known types are reported as `other content type`. The stage, failure class, HTTP status and media type never include error messages, stack traces, response bodies, header values, tokens, the challenge, reference numbers, or the NIP. One recorded text does carry words from a KSeF answer: when KSeF rejects the authentication at the `poll` step, the text is `KSeF authentication failed:` followed by the status description KSeF returned.

Test-mode orders can be invoiced through KSeF when its test credential slot is configured. They are refused only when that slot is missing or the provider is iFirma. Their automatic issuance follows the same enabled and scope settings as live orders, and Studio retains the existing test-mode chip on orders and their invoice rows.

The durable dispatcher is invoked every minute by the Kubernetes `CronJob` ([Scheduled endpoints](kubernetes.md#scheduled-endpoints)) or legacy Vercel cron entry for `GET /api/internal/dispatch-ksef`, authenticated with `Authorization: Bearer $CRON_SECRET`. Long-running Node deployments invoke it in-process every `KSEF_DISPATCH_INTERVAL_MS` (one second by default) only when `NODE_BACKGROUND_TICKERS_ENABLED=true` (disabled in the packaged Kubernetes app). The issue and send invoice requests also start one dispatch as soon as they queue an invoice; the legacy Vercel entry registers that dispatch with the platform's `waitUntil`, so the function stays alive until it settles, and the cron entry picks up whatever it leaves queued. Each invocation drains a bounded batch while the repository continues to serialize work per tenant. It respects `Retry-After`, refreshes expired access tokens once, stores every projection transition with an append-only lifecycle event, and persists UPO content rather than its expiring download URL. Operators can also invoke `POST /api/internal/dispatch-ksef` with `x-scheduler-operator-secret: $CRON_SECRET`.

The isolated real-environment acceptance script:

```bash
pnpm run db:up
pnpm run e2e:ksef
```

Each run creates a fresh checksum-valid synthetic seller NIP, buyer NIP, TEST certificate, tenant KSeF token, isolated database, seeded paid live-mode order, and unique P_2 seeded in the TEST numbering series. The order uses the live credential slot with the TEST API endpoint, exercising the same routing as a live order on a TEST deployment. It submits the invoice through Together's renderer and durable adapter, polls to a KSeF number, downloads UPO, asserts lifecycle rows and events, closes the session, revokes the test token, and removes the isolated database. If the official TEST environment cannot be reached, it prints an explicit `SKIP`; it is intentionally excluded from `check` and `smoke`.

### Deferred scope

Direct KSeF currently supports online single-invoice submission only. Deferred work includes batch/TarGz sessions, inbound invoice synchronization, corrections, and every offline mode: offline24, outage handling, QR code II generation, offline certificate custody, post-outage deadlines, technical corrections, and attachments.

## VAT-exempt sellers

The direct KSeF path supports VAT-exempt (`zw`) positions both alone and alongside taxed positions. Each exempt position has no VAT amount and its gross equals net. The frozen FA(3) XML carries a single exempt position's materialized legal basis in `P_19A` for a statute basis or `P_19C` for another basis. Multiple exempt positions join their distinct bases in `P_19C`; taxed positions retain their own rate summaries. Inherited exemption settings require a basis kind and non-empty text, and `art_43_1` requires the applicable numbered provision (`pkt`). The same validation applies to frozen exemption lines before issuance. The PDF visualization prints the same basis with its Polish letters. The XML stored and submitted to KSeF is the fiscal document.

The iFirma payload sends `TypStawkiVat: ZW`, a null rate, and `PodstawaPrawna`. It also mirrors the basis in `Uwagi`, which can produce cosmetic duplication. Real-account acceptance is still required before enabling this path for production: confirm that the owner's account preserves the basis on the PDF and in the document forwarded to KSeF, record the outcome here, and remove the `Uwagi` mirror if the structured field proves reliable without it.

The setting supplies the default treatment for products without an explicit rate. Explicit product rates allow one invoice to mix 5%, 8%, 23%, and `zw` positions. Together does not monitor the art. 113 ust. 1 turnover threshold because it sees only its own orders. The tenant is the seller of record, remains responsible for the cited provision and total turnover, and must change the setting when the exemption ends.

## Organization invoicing and collision-free KSeF numbering

A workspace linked to an organization can take its `invoicing` configuration group from the organization instead of using its own workspace settings and secrets. While the `invoicing` source is `organization`, invoice issuance, KSeF previews, connection tests, and setup readiness read the active source, organization status, invoicing settings, and invoicing credentials in a single atomic database snapshot so a concurrent source switch never mixes settings from one source with credentials from the other. Resolution takes:

- `invoicingProvider`, `ksefSubmissionMode`, `legalName` (as the invoice seller name), and `legalAddress` (as the invoice seller address) from the organization settings;
- KSeF and iFirma credentials (`ksef.token`, `ksef.contextNip`, `ksef.test.token`, `ksef.test.contextNip`, `ifirma.invoiceApiKey`, and `ifirma.username`) from the organization's secrets.

Workspace VAT defaults (`invoiceVatMode`, `invoiceVatRatePercent`, `invoiceExemptionBasisKind`, and `invoiceExemptionBasis`) and automatic issuance flags remain workspace-level. Resolution never falls back to workspace settings or workspace secrets while the `invoicing` source is `organization`: a missing organization provider, legal field, or credential fails closed, and suspending the organization immediately refuses inherited invoice issuance, previews, status refreshes, PDF downloads, and connection tests for both KSeF and iFirma until the organization is reactivated or a direct workspace owner switches back to workspace invoicing.

### Collision-free KSeF numbering across workspaces

Standalone workspaces that have never switched to organization invoicing allocate `P_2` numbers as `FV/<year>/<number>` (for example `FV/2026/000001`). When multiple workspaces share one organization NIP in KSeF, standalone numbers would collide in KSeF's ten-year duplicate key `(seller NIP, invoice type, P_2)`.

At a workspace's first switch to `organization` invoicing, Together reserves a globally unique series identifier (`1` to `12` uppercase ASCII letters or digits, defaulting to the sanitized workspace slug) in `ksef_invoice_series`. Once reserved, that series remains in force permanently for the workspace's KSeF numbering (`FV/<series>/<year>/<number>`, for example `FV/ACME/2026/000001`) from that workspace's own monotonic yearly sequence in `ksef_number_sequences`, including after switching back to `workspace` invoicing and across any later switches, and is never reused even if the workspace is deleted (`ON DELETE SET NULL`). Keeping the reserved series after restoring `workspace` invoicing prevents two workspaces returning to workspace credentials with the same NIP from colliding on `P_2`.

### Switching the invoicing source

An organization owner with a verified e-mail address switches a linked workspace's `invoicing` source with `POST /api/organizations/:organizationId/workspaces/:tenantId/sources/invoicing` (capability `organization:config-source:write`, session only, active organization only) with the strict body `{ "source": "organization" | "workspace", "series"?: string }`. A direct workspace owner with a verified e-mail address switches back to the workspace with `POST /api/tenant/config-sources/invoicing` (capability `tenant:config-source:write`, session only, strict body `{ "source": "workspace" }`); this route stays open while the organization is suspended, and refuses organization-derived owners and admins. Workspace staff with `tenant:secret:read` inspect the active source, reserved series, and readiness with `GET /api/tenant/config-sources/invoicing`, which never returns secrets.

Switching to `organization` requires a usable organization invoicing configuration: `invoicingProvider` set, its required credentials stored and decryptable, and for KSeF a non-empty `legalName`, `legalAddress`, and checksum-valid `ksef.contextNip`. Every switch acquires an exclusive per-workspace advisory lock serialized with KSeF number allocation, refuses while any KSeF submission job of the workspace is `queued` or `running`, and refuses whenever the workspace has historical or active iFirma invoices bound to the current iFirma account (`ifirma_invoices_present`) so later PDF downloads and status refreshes cannot hit a mismatched iFirma account. Refusals return `conflict` with one of the allow-listed reasons: `organization_invoicing_unconfigured`, `ksef_submission_in_progress`, `ifirma_invoices_present`, `invoice_series_taken`, `invoice_series_fixed`, or `configuration_changed`. Each completed switch writes `config_source.changed` (`{ group: "invoicing", from, to }`) and `invoicing.series_cutover` (`{ series, numbering }`) to the organization audit log, plus `config_source.changed` to the workspace audit log.

