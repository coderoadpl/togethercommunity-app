# Cross-border VAT rules

This document is the rule source for invoices that a Polish VAT-registered
workspace issues to buyers outside Poland and for invoices in a currency other
than PLN. The code in `core/domain/cross-border-vat.ts` implements this table
row by row, and `core/domain/cross-border-vat.test.ts` has one literal case per
row. It describes how the platform behaves; it is not tax advice. Rows marked
**needs accountant confirmation** implement the conservative reading and are
listed again at the end.

Cross-border handling is off by default (**Settings → Sales and invoicing →
Cross-border VAT**). While it is off, checkout accepts Polish billing addresses
only and invoices stay PLN-only, exactly as before.

## Sources

Every rule below cites one or more of these primary sources. All were retrieved
on **2026-12-22**.

| Key | Source | URL |
|---|---|---|
| VAT Act | Polish VAT Act of 11 March 2004, consolidated text Dz.U. 2026 poz. 1263 | <https://api.sejm.gov.pl/eli/acts/DU/2026/1263/text.pdf> |
| Directive | Council Directive 2006/112/EC, consolidated version of 2025-01-01 | <https://publications.europa.eu/resource/celex/02006L0112-20250101> |
| Regulation | Council Implementing Regulation (EU) No 282/2011, consolidated version of 2022-07-01 | <https://publications.europa.eu/resource/celex/02011R0282-20220701> |
| FA(3) | FA(3) schema `1-0E`, namespace `http://crd.gov.pl/wzor/2025/06/25/13775/`; identical to `adapters/invoicing/xsd/schemat_FA(3)_v1-0E.xsd` except for the import location | <http://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd> |
| TEDB | European Commission Taxes in Europe Database, VAT rates retrieval web service (`retrieveVatRates`, `situationOn` 2026-12-22) | <https://ec.europa.eu/taxation_customs/tedb/ws/> |
| NBP | National Bank of Poland exchange-rate API, table A | <https://api.nbp.pl/> |
| VIES | European Commission VIES REST API (`POST /check-vat-number`) | <https://ec.europa.eu/taxation_customs/vies/rest-api> and <https://ec.europa.eu/assets/taxud/vow-information/swagger_publicVAT.yaml> |

The VAT Act amendments published after the consolidated text (Dz.U. 2026
poz. 1446 and poz. 1556) were not reviewed.

## Classification inputs

**Seller.** The workspace is a Polish VAT payer seated only in Poland (VAT Act
art. 28k ust. 2 pkt 1). A workspace that uses the VAT exemption under art. 113
cannot enable cross-border handling.

**Buyer kind.** A buyer is a *business* only when the EU VAT id they entered is
confirmed as valid by VIES at purchase time (Regulation art. 18(1)(a)). A buyer
with no EU VAT id, or with an id that VIES rejects, is a *consumer*
(Regulation art. 18(2)). A Polish buyer with a NIP stays on the domestic path. A
buyer outside the EU is classified by country alone because every row for a
non-EU buyer has the same outcome for both kinds.

**Buyer country.** `PL`, an EU member state (`EU`), or any other country
(`non-EU`). Greece is `GR` in addresses (FA(3) `KodKraju`) and `EL` in VAT ids
(FA(3) `KodUE`). Territories outside the EU VAT area (Canary Islands, Aland,
Mount Athos, French overseas departments and others) are not modelled; staff
must handle them outside the automatic path.

**Product kind.** The codebase has `course`, `digital_download`, `membership`,
`physical` and the `shipping` order line.

| Product type | Supply kind |
|---|---|
| `digital_download`, `membership` | electronically supplied service (Regulation art. 7 and Annex I; VAT Act art. 2 pkt 26 via art. 28k) |
| `course` | electronically supplied service by default; virtual education when the workspace selects it (**needs accountant confirmation**) |
| `physical` | goods |
| `shipping` | follows the goods it ships (ancillary supply) |

A pre-recorded course with automated delivery is an electronically supplied
service (Regulation Annex I point 5). A course whose value is live, streamed
teaching is an educational service made available virtually, supplied where the
consumer lives with no threshold (VAT Act art. 28g ust. 3; Directive
art. 54(1)). The workspace chooses one classification for all its courses.

## Decision table

Seller: Polish VAT payer. "Product rate" means the existing per-product Polish
rate (5%, 8%, 23% or exempt) from `core/domain/product-vat.ts`.

| Row | Buyer kind | Buyer country | Product kind | VAT treatment | Rate source | FA(3) fields and annotations | Place of supply | Legal basis |
|---|---|---|---|---|---|---|---|---|
| D1 | any | PL | any | Domestic Polish VAT | Product rate | `P_13_1..P_14_3` or `P_13_7`, row `P_12` = 23/8/5/`zw`; unchanged output | Poland | VAT Act art. 5 ust. 1 pkt 1, art. 28b ust. 1, art. 28c ust. 1, art. 22 ust. 1 pkt 3 |
| E1 | consumer | EU | electronic service | Polish VAT while the EU-wide threshold is not exceeded and the workspace has not opted in | Product rate | as D1, plus row `Procedura` = `WSTO_EE` | Poland | VAT Act art. 28k ust. 2 and 3; Directive art. 58, art. 59c(1) |
| E2 | consumer | EU | electronic service | Destination VAT under OSS once the threshold is exceeded (including the crossing sale), or from the first sale after opting in | Destination standard rate table (below); product must have the 23% Polish standard rate | `P_13_5`, `P_14_5`; row `P_12_XII` = destination rate; buyer `KodKraju` | Buyer's country | VAT Act art. 28k ust. 1, 3 and 4, chapter 6a (art. 130a–130d); Directive art. 58, art. 59c, art. 369a–369k |
| E3 | consumer | EU | goods | Polish VAT while the threshold is not exceeded and the workspace has not opted in (intra-Community distance sale taxed in Poland) | Product rate | as D1, plus row `Procedura` = `WSTO_EE` | Poland | VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 1–3; Directive art. 33(a), art. 59c |
| E4 | consumer | EU | goods | Destination VAT under OSS once the threshold is exceeded (including the crossing sale) or after opting in | Destination standard rate table; product must have the 23% Polish standard rate | `P_13_5`, `P_14_5`; row `P_12_XII` | Where transport ends | VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 2 and 4; Directive art. 33(a), art. 59c |
| E5 | consumer | EU | virtual education (course, when selected) | Destination VAT under OSS from the first sale; no threshold. **Needs accountant confirmation** | Destination standard rate table; product must have the 23% Polish standard rate | as E2 | Buyer's residence | VAT Act art. 28g ust. 3; Directive art. 54(1) |
| B1 | business with VIES-valid EU VAT id | EU | electronic service or virtual education | Not taxed in Poland; buyer accounts for VAT (reverse charge) | none | row `P_12` = `np II`; `P_13_9`; `Adnotacje/P_18` = 1; buyer `KodUE` + `NrVatUE`; seller `PrefiksPodatnika` = `PL` | Buyer's seat | VAT Act art. 28b ust. 1, art. 106e ust. 1 pkt 18 and pkt 24, art. 100 ust. 1 pkt 4; Directive art. 44, art. 196 |
| B2 | business with VIES-valid EU VAT id | EU | goods | 0% intra-Community supply (WDT), when the workspace is registered for VAT-UE; staff must attach transport evidence | 0% | row `P_12` = `0 WDT`; `P_13_6_2`; buyer `KodUE` + `NrVatUE`; seller `PrefiksPodatnika` = `PL` | Poland (exempt with credit) | VAT Act art. 13 ust. 1–2, art. 41 ust. 3, art. 42 ust. 1, 1a and 3, art. 106e ust. 1 pkt 24; Directive art. 138(1) and (1a) |
| B3 | business with VIES-valid EU VAT id | EU | goods | Domestic Polish VAT when the workspace is **not** registered for VAT-UE (the 0% condition of art. 42 ust. 1 pkt 2 is not met). **Needs accountant confirmation** | Product rate | as D1 | Poland | VAT Act art. 42 ust. 1 pkt 2, art. 97 ust. 1 |
| B4 | business without a valid EU VAT id (VIES says invalid or none given) | EU | any | Treated as a consumer: rows E1–E5. **Needs accountant confirmation** | as E1–E5 | as E1–E5 | as E1–E5 | Regulation art. 18(2); VAT Act art. 13 ust. 2 (WDT requires the buyer's VAT identification) |
| B5 | business whose VIES check could not complete (service unavailable) | EU | any | Treated as a consumer (rows E1–E5) and the order is flagged `vies_unavailable` for staff | as E1–E5 | as E1–E5 | as E1–E5 | Regulation art. 18(1)(a) (status not confirmed) and art. 18(2) |
| N1 | any | non-EU | electronic service or virtual education | Not taxed in Poland | none | row `P_12` = `np I`; `P_13_8`; buyer `KodKraju` + `NrID` or `BrakID` | Buyer's country | VAT Act art. 28k ust. 1 (consumer), art. 28g ust. 3 (consumer, virtual education), art. 28b ust. 1 (business); Directive art. 44, art. 54(1), art. 58 |
| N2 | any | non-EU | goods | 0% export when the workspace (or its carrier) ships the goods out of the EU; the order is flagged `export_evidence_required` | 0% | row `P_12` = `0 EX`; `P_13_6_3`; buyer `KodKraju` + `NrID` or `BrakID` | Poland (exempt with credit) | VAT Act art. 2 pkt 8 lit. a, art. 41 ust. 4, 6 and 6a; Directive art. 146(1)(a) |

Further rules that every row shares:

- **Blocked combinations.** Rows E2, E4 and E5 need a destination rate. A product
  whose Polish rate is not 23% (5%, 8% or exempt) has no entry in the
  destination table, so the decision taken when the payment is recorded fails
  with `cross_border_rate_missing` and a staff-facing message naming the
  country and product, and no invoice is issued. The workspace must handle that sale outside the automatic path
  until a reduced-rate entry is maintained. A buyer country without a
  destination entry is rejected the same way.
- **Export evidence.** Row N2 applies 0% at invoice time. Art. 41 ust. 6 makes
  the 0% rate conditional on receiving the customs confirmation of export
  (art. 41 ust. 6a: the electronic export confirmation from the customs system)
  before the return deadline for the period. Staff must attach that document to
  the order outside Together; the `export_evidence_required` flag lists such
  orders. When it does not arrive in time, the workspace must correct the
  return; Together does not reissue the invoice automatically. Export by a
  foreign buyer who collects the goods (art. 2 pkt 8 lit. b) also qualifies but
  needs different evidence; it is **needs accountant confirmation**.
- **WDT evidence.** Row B2 flags the order `wdt_transport_evidence_required`:
  art. 42 ust. 1 pkt 1 and ust. 3 require documents proving that the goods left
  Poland and reached the buyer in another member state, and art. 42 ust. 1a
  requires a correct VAT-UE summary return (art. 100 ust. 1 pkt 1).
- **Reverse charge reporting.** Row B1 sales belong in the VAT-UE summary under
  art. 100 ust. 1 pkt 4; Together marks them in FA(3) `P_13_9` only.
- **KSeF scope.** VAT Act art. 106ga ust. 2 pkt 3 excludes invoices issued under
  chapters 7, 7a and 9 of section XII (non-Union OSS, IOSS and similar) from
  KSeF. The Union OSS procedure of chapter 6a is not excluded, so E2, E4 and E5
  invoices go through KSeF. An invoice for a consumer is optional in KSeF
  (art. 106ga ust. 2 pkt 4 with ust. 4).

## Destination standard rates

The table in `core/domain/destination-vat-rates.ts` holds the standard rate of
every member state from TEDB, with its `situationOn` date and the retrieval date
2026-12-22. A rate is used only when the product's Polish rate is the 23%
standard rate; reduced rates are not mapped. The FA(3) `P_12_XII` field accepts
any percentage between 0 and 100, so Finland's 25.5% is written as `25.5`.

| Country | Rate | Country | Rate | Country | Rate |
|---|---|---|---|---|---|
| AT | 20 | FR | 20 | LV | 21 |
| BE | 21 | GR (EL) | 24 | MT | 18 |
| BG | 20 | HR | 25 | NL | 21 |
| CY | 19 | HU | 27 | PT | 23 |
| CZ | 21 | IE | 23 | RO | 21 |
| DE | 19 | IT | 22 | SE | 25 |
| DK | 25 | LT | 21 | SI | 22 |
| EE | 24 | LU | 17 | SK | 23 |
| ES | 21 | FI | 25.5 | | |

All rates have TEDB `situationOn` 2026-07-01 except PT (2026-01-01). Poland is
not in the table because sales to Polish buyers are domestic.

## OSS threshold

- **Amount.** 42 000 PLN, net of VAT, for a supplier seated only in Poland
  (VAT Act art. 28k ust. 2 pkt 3 and art. 22a ust. 1 pkt 3; Directive art. 59c(1)(c):
  EUR 10 000).
- **What counts.** The combined net value of electronic services to consumers in
  other member states (E1/E2) and intra-Community distance sales of goods
  (E3/E4). Virtual education (E5), domestic, business and non-EU sales do not
  count. Foreign-currency sales count at their PLN value from the exchange-rate
  rule below.
- **When it applies.** When the amount was exceeded in the previous calendar year,
  or is exceeded in the current calendar year. "Exceeded" means strictly greater
  than 42 000 PLN. The sale that makes the current-year total exceed the amount
  is already taxed at destination (VAT Act art. 28k ust. 3 and art. 22a ust. 2:
  "starting from the supply in connection with which the amount was exceeded";
  Directive art. 59c(1): "shall apply as of that time").
- **Opting in.** A workspace may choose destination taxation earlier (art. 28k
  ust. 4, art. 22a ust. 4). The option requires a notification to the tax
  office by the 10th of the following month and binds for two years
  (art. 28k ust. 5). Together records only the switch; the notification stays
  with the workspace.
- **Counter.** The counter is derived from the decision snapshots stored on each
  order, grouped by Warsaw calendar year of the payment. Refunds do not reduce
  it (**needs accountant confirmation**), which is the conservative direction:
  the switch to destination VAT can only happen earlier.
- **Concurrency.** Two sales recorded in the same instant read the same counter
  before either is stored; the second can be taxed in Poland although the first
  already crossed the amount. The window is one webhook transaction long.

## Buyer location evidence

For electronic services to consumers in other member states, Regulation
art. 24b(d) with art. 24f requires two non-contradictory items of evidence of
the buyer's location. Together stores, on the order decision snapshot:

1. the billing country the buyer declared at checkout (art. 24f(a));
2. the country of the payment card or payment account reported by Stripe
   (art. 24f(c)). The decision model also accepts the country of the buyer's
   IP address (art. 24f(b)) and prefers it, but checkout does not collect it
   yet, so today the second item is always the card country.

When the two disagree, the billing country still decides the treatment and the
order is flagged `location_evidence_conflict` for staff (Regulation art. 24d
allows the supplier to rebut a presumption with three items of evidence). When
only one item exists, the order is flagged `location_evidence_incomplete`. The
simplification in the second paragraph of art. 24b (one item suffices below
EUR 100 000) is not applied.

## Exchange rate

- **Rule.** For an invoice in EUR, USD or GBP, VAT amounts are also stated in PLN,
  converted at the NBP table A average rate of the last working day before the
  tax point (VAT Act art. 31a ust. 1; art. 106e ust. 11; Directive art. 91(2)).
  The rate is looked up in the NBP API by date range, so weekends and Polish
  public holidays fall back to the previous published table.
- **Tax point.** Every Together order is paid before it is invoiced.
  - For services and for goods other than WDT, payment creates the tax point
    (VAT Act art. 19a ust. 8 for prepayment and art. 19a ust. 1 for immediate
    supply), so the rate is the last table published before the Warsaw date of
    the recorded payment time.
  - For WDT (row B2) the tax point is the invoice issue date, no later than the
    15th day of the month after the supply (VAT Act art. 20 ust. 1); a prepayment
    does not create it. The rate is the last table before the earlier of those
    two dates.
  - **Needs accountant confirmation** for both, and for the export prepayment
    case (art. 41 ust. 9a–9b).
- **Not implemented.** The ECB alternative (art. 31a ust. 1 second sentence) and
  the income-tax method (art. 31a ust. 2a) are not offered.
- **Rounding.** The PLN VAT of each rate bucket is
  `round_half_up(VAT in minor units × rate)`, computed in integers (rate stored
  as an integer in ten-thousandths), which is the half-up grosz rounding of
  art. 106e ust. 11 and the same `Math.round` rule the domestic invoice code uses.
- **Snapshot.** The table number, effective date and rate are stored on the
  invoice when it is issued, written into FA(3) row `KursWaluty`, shown in a
  `DodatkowyOpis` entry and never recomputed. A correction invoice copies the
  rate and the treatment of the invoice it corrects (**needs accountant
  confirmation**).
- **Unavailable rate.** When NBP returns no table for the window or cannot be
  reached, the issue attempt fails with `exchange_rate_unavailable` before an
  invoice number is allocated; the invoice can be retried. Together never
  guesses a rate.

## FA(3) fields per document shape

| Shape | `KodWaluty` | Totals | Rows | `Adnotacje` | Buyer (`Podmiot2/DaneIdentyfikacyjne`) | Other |
|---|---|---|---|---|---|---|
| Domestic PLN | `PLN` | `P_13_1..3`, `P_14_1..3`, `P_13_7` | `P_12` = 23/8/5/`zw` | unchanged | `NIP` or `BrakID` | byte-identical to the output before this change |
| Foreign currency, Polish VAT | order currency | as domestic, plus `P_14_1W..P_14_3W` in PLN | `P_12`, `KursWaluty` | unchanged | as domestic | `DodatkowyOpis` with the NBP table |
| Distance sale taxed in Poland (E1, E3) | any | as domestic | `P_12`, `Procedura` = `WSTO_EE` | unchanged | `BrakID`; `Adres/KodKraju` = buyer country | |
| OSS (E2, E4, E5) | any | `P_13_5`, `P_14_5` (no PLN variant in the schema) | `P_12_XII` = destination rate | unchanged | `BrakID`; `Adres/KodKraju` | `KursWaluty` when not PLN |
| Reverse charge, EU business (B1) | any | `P_13_9` | `P_12` = `np II` | `P_18` = 1 | `KodUE` + `NrVatUE` | `Podmiot1/PrefiksPodatnika` = `PL` |
| WDT (B2) | any | `P_13_6_2` | `P_12` = `0 WDT` | unchanged | `KodUE` + `NrVatUE` | `Podmiot1/PrefiksPodatnika` = `PL` |
| Outside Poland, non-EU (N1) | any | `P_13_8` | `P_12` = `np I` | unchanged | `KodKraju` + `NrID` or `BrakID` | |
| Export (N2) | any | `P_13_6_3` | `P_12` = `0 EX` | unchanged | `KodKraju` + `NrID` or `BrakID` | |
| Correction (KOR) | as original | negative differences of the original buckets | negative rows with the original rate codes | as original | as original | `RodzajFaktury` = `KOR`, `PrzyczynaKorekty`, `TypKorekty` = 2, `DaneFaKorygowanej`, original `KursWaluty` |

Each shape has a fixture validated by the packaged FA(3) validator in
`adapters/invoicing/fa3-cross-border.test.ts`.

## How Together applies the rules

- **Switch.** A workspace turns the rules on in Studio (Settings, Invoices, shown
  for the KSeF provider) or with
  `tenant settings-set --cross-border-vat '<json>'`; an empty value turns them
  off. The setting also holds the OSS opt-in, the VAT-UE registration and the
  course classification. A workspace without the setting keeps the domestic
  path and its invoices are unchanged.
- **When the decision is taken.** The decision is computed once, when the
  automatic invoice job handles the recorded payment, and stored on the order.
  It is not taken at checkout, so a blocked combination stops the invoice
  after the buyer paid; staff see the failed invoice event and handle the sale
  manually. An unavailable exchange rate leaves the job to retry.
- **Reading it.** `GET /api/orders/:orderId/vat-decision` (`order:read`,
  CLI `orders vat-decision <orderId>`) returns the stored decision; the order
  page in Studio shows its rows, VIES result, evidence and flags.
  `GET /api/sales/oss-threshold` (`tenant:settings:read`, CLI
  `orders oss-threshold`) returns the current and previous year totals against
  the threshold, also shown under the setting.
- **Card country.** The second item of location evidence is read from the
  order's Stripe payment. A restricted Stripe key needs read access to
  PaymentIntents and Charges for it; without that access the order is flagged
  `location_evidence_incomplete`.
- **Tax authority adapters.** The NBP and VIES adapters call the live services
  only in deployed environments with a real payment provider. Local
  development, tests and the fake payment provider use in-process fakes; the
  fake VIES treats `DE123456789` as the only valid number.

## Needs accountant confirmation

1. Course classification as an electronically supplied service by default,
   and the optional virtual-education classification (row E5).
2. Row B3: domestic Polish VAT for goods to an EU business when the workspace
   is not registered for VAT-UE.
3. Row B4: an EU business without a valid VAT id is treated as a consumer.
4. Row B5: when VIES cannot be reached, the buyer is treated as a consumer.
5. Export by a foreign buyer who collects the goods (art. 2 pkt 8 lit. b).
6. Tax point for the exchange rate: payment date for paid orders; invoice date
   capped at the 15th of the next month for WDT; the export prepayment case.
7. Refunds do not reduce the OSS threshold counter.
8. A correction invoice keeps the exchange rate of the corrected invoice.
