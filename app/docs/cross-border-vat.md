# Cross-border VAT rules

This document is the rule source for invoices that a Polish VAT-registered
workspace issues to buyers outside Poland and for invoices in a currency other
than PLN. The code in `core/domain/cross-border-vat.ts` implements this table
row by row, and `core/domain/cross-border-vat.test.ts` has one literal case per
row. It describes how the platform behaves; it is not tax advice. Rows marked
**needs accountant confirmation** implement the conservative reading and are
listed again at the end.

Cross-border handling is off by default (**Settings → Sales and invoicing →
Cross-border VAT**). The switch does not change checkout: the hosted payment
page records whatever billing and shipping country the buyer gives (only the
platform's own billing form is limited to Polish addresses). While the switch
is off and there is no stored decision or continuing choice, no VAT decision is
taken and invoices follow the domestic path exactly as before. An order that already has a stored decision keeps it after the
switch is turned off. While a destination choice binds (see
[Binding period](#oss-threshold)), an order it covers still goes through the
decision path whatever the switch says, also when it has no stored decision. A
covered sale under a Union OSS registration also keeps the decision path active
for potentially qualifying consumer sales to another member state or an unknown
place, dated from 2027, even after handling is disabled. Without a recorded
registration those sales reach manual handling rather than silently using the
domestic invoice path. Domestic, non-EU, Polish-NIP and VIES-confirmed business orders keep the
existing disabled-handling path; an unverified EU VAT id alone does not establish
a business buyer. This exception does not enable cross-border handling for the
whole workspace.

While the switch is on, a decision is taken for a paid order that is not
plainly domestic: its currency is not PLN, its billing or shipping country is
not Poland, it has no billing country, or its EU VAT number belongs to a country
other than the billing country. A PLN order billed to Poland with no shipping
outside Poland and no EU VAT number gets no decision and stays on the domestic
path.

**Fail-closed rule.** Wherever the correct treatment of an order that gets a
decision depends on a fact Together does not hold with certainty, the order gets
the decision status `manual` with one or more reasons from the list below. Together
issues no invoice for a `manual` order, neither automatically nor on request,
through Direct KSeF or iFirma, and staff handle the sale outside Together.
Whether a `manual` sale counts toward the OSS threshold follows the counting rule
in [OSS threshold](#oss-threshold): it counts when its likely place of supply is
another member state and VIES did not confirm a business buyer, so a `manual`
sale to a non-EU or Polish place of supply does not count.

| Reason | When |
|---|---|
| `order_lines_missing` | the order has no stored lines |
| `billing_country_missing` | the order has no billing country, and either it has a consumer service line (electronic service or course, at any threshold state) or the card and delivery countries do not all name Poland ([Unknown billing country](#unknown-billing-country)) |
| `delivery_country_missing` | a goods line without a shipping country |
| `delivery_country_mismatch` | goods for an EU business shipped to a country other than the buyer's |
| `destination_rate_missing` | destination taxation applies but no destination rate is maintained for the country and product rate |
| `oss_registration_missing` | destination taxation applies but the workspace has not recorded a Union OSS registration |
| `oss_registration_ended` | no Union OSS registration is recorded for the sale, one covered another sale dated 2027-01-01 or later that counts or may count toward the threshold, and nothing else causes destination taxation: the choice the registration implied may still bind, with no end date ([OSS threshold](#oss-threshold)) |
| `seller_vat_exempt` | the workspace issues VAT-exempt invoices |
| `location_evidence_incomplete` | a consumer service with only one item of location evidence |
| `location_evidence_conflict` | the two items of location evidence name different countries |
| `vies_unavailable` | VIES could not be reached or gave no answer |
| `vies_requester_error` | VIES rejected the requester details (`INVALID_REQUESTER_INFO`) |
| `vat_number_country_mismatch` | the VAT number prefix differs from the billing country, also when that country is Poland or outside the EU or is missing |
| `vies_request_date_mismatch` | VIES confirms the number but its answer carries no request date or a date other than the Warsaw day of the consultation |
| `product_vat_rate_missing` | a line whose Polish product VAT rate cannot be resolved (no rate on the line and no workspace default) |
| `vat_number_not_tied_to_buyer` | VIES confirms the number but the registered name differs from the buyer's company name |
| `tax_point_unclear` | no recorded payment time, or the goods were shipped before payment |
| `intra_community_supply` | goods to an EU business while the workspace is registered for VAT-UE (row B2) |
| `later_sale_decided_first` | a sale positioned later in the same year already has a final decision, and counting this sale at its position would change whether the threshold was exceeded for it; or this sale is covered by the Union OSS registration and one or more sales of the same day or later already kept Polish VAT, which the reason then lists ([OSS threshold](#oss-threshold)) |
| `currency_unsupported` | the order currency is not one invoices are issued in (PLN, EUR, USD, GBP); the sale adds nothing to the threshold counter; from 2027, a Union OSS registration covers it only if it [counts or may count toward the threshold](#oss-threshold) |

## Sources

Every rule below cites one or more of these primary sources. All were retrieved
on **2026-12-22**, except the 2027 amendment, retrieved on **2026-12-25**.

| Key | Source | URL |
|---|---|---|
| VAT Act | Polish VAT Act of 11 March 2004, consolidated text Dz.U. 2026 poz. 1263 | <https://api.sejm.gov.pl/eli/acts/DU/2026/1263/text.pdf> |
| 2027 amendment | Act of 22 October 2026 amending the VAT Act, Dz.U. 2026 poz. 1509 | <https://dziennikustaw.gov.pl/D2026000150901.pdf> |
| Directive | Council Directive 2006/112/EC, consolidated version of 2025-01-01 | <https://publications.europa.eu/resource/celex/02006L0112-20250101> |
| Regulation | Council Implementing Regulation (EU) No 282/2011, consolidated version of 2022-07-01 | <https://publications.europa.eu/resource/celex/02011R0282-20220701> |
| FA(3) | FA(3) schema `1-0E`, namespace `http://crd.gov.pl/wzor/2025/06/25/13775/`; identical to `adapters/invoicing/xsd/schemat_FA(3)_v1-0E.xsd` except for the import location | <http://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd> |
| TEDB | European Commission Taxes in Europe Database, VAT rates retrieval web service (`retrieveVatRates`, `situationOn` 2026-12-22) | <https://ec.europa.eu/taxation_customs/tedb/ws/> |
| NBP | National Bank of Poland exchange-rate API, table A | <https://api.nbp.pl/> |
| VIES | European Commission VIES REST API (`POST /check-vat-number`) | <https://ec.europa.eu/taxation_customs/vies/rest-api> and <https://ec.europa.eu/assets/taxud/vow-information/swagger_publicVAT.yaml> |

The VAT Act amendments published after the consolidated text (Dz.U. 2026
poz. 1270, poz. 1446 and poz. 1556) were not reviewed. Of the 2027
amendment, this document applies only art. 1 pkt 6 lit. c (new art. 22a ust. 3a) and pkt 7 lit. c (new
art. 28k ust. 4a), together with the matching changes to art. 22a ust. 5 and
art. 28k ust. 5. They are in force from 1 January 2027 (art. 8), and the act has
no transitional rule for them. Its other changes, among them those to the tax
point of OSS supplies, are not applied.

## Classification inputs

**Seller.** The workspace is a Polish VAT payer seated only in Poland (VAT Act
art. 28k ust. 2 pkt 1). A workspace that uses the VAT exemption under art. 113
cannot enable cross-border handling.

**Buyer kind.** A buyer is a *business* only when VIES confirms the EU VAT id
they entered as valid, the name VIES returns matches the company name on the
order, and the registry date of the VIES answer is the Warsaw calendar day of
the consultation (Regulation art. 18(1)(a)). A buyer with no EU VAT id, or with
an id that VIES reports as invalid, is a *consumer* (Regulation art. 18(2)).
Every other VIES outcome (unreachable, requester error, valid number registered
to another name, an answer without a registry date or dated another day) sends
the order to manual handling. An EU VAT id whose prefix names a country other
than the billing country goes to manual handling (`vat_number_country_mismatch`)
without a VIES call, whatever the billing country is: another member state,
Poland, a country outside the EU or none. A Polish buyer with a NIP stays on
the domestic path. A buyer outside the EU with no EU VAT id is classified by
country alone because every row for a non-EU buyer has the same outcome for
both kinds.

**VIES consultations.** VIES is consulted on every attempt to take a decision
for an order that has its exchange rate, until a final (`decided` or `manual`)
decision is stored; the stored consultation is never checked again. A pending
order is therefore consulted again on each retry, and the KSeF preview, which
stores nothing, consults VIES each time it is opened for an order without a
final decision. The answer stored with the decision keeps the registry's
request identifier, request date and the consultation time.

**Buyer country.** `PL`, an EU member state (`EU`), or any other country
(`non-EU`). Services use the billing country; goods and their shipping use the
shipping country of the order. An order without a billing country follows
[Unknown billing country](#unknown-billing-country). Greece is `GR` in
addresses (FA(3) `KodKraju`) and `EL` in VAT ids (FA(3) `KodUE`). Territories
outside the EU VAT area (Canary Islands, Aland, Mount Athos, French overseas
departments and others) are not modelled; staff must handle them outside the
automatic path.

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
rate (5%, 8%, 23% or exempt) from `core/domain/product-vat.ts`, resolved for
each line on its own: a line with its own rate or exemption uses it, a line
that inherits the rate uses the workspace invoice VAT setting, and a line that
resolves to neither goes to manual handling (`product_vat_rate_missing`).
Domestic issuing without a decision is unchanged.

| Row | Buyer kind | Buyer country | Product kind | VAT treatment | Rate source | FA(3) fields and annotations | Place of supply | Legal basis |
|---|---|---|---|---|---|---|---|---|
| D1 | any | PL | any | Domestic Polish VAT | Product rate | `P_13_1..P_14_3` or `P_13_7`, row `P_12` = 23/8/5/`zw`; unchanged output | Poland | VAT Act art. 5 ust. 1 pkt 1, art. 28b ust. 1, art. 28c ust. 1, art. 22 ust. 1 pkt 3 |
| E1 | consumer | EU | electronic service | Polish VAT while the EU-wide threshold is not exceeded and the workspace has neither opted in nor, from 2027, a Union OSS registration (below the threshold, a sale from 2027 goes to manual handling instead when an ended registration may still bind: `oss_registration_ended`) | Product rate | as D1, plus row `Procedura` = `WSTO_EE` | Poland | VAT Act art. 28k ust. 2 and 3; Directive art. 58, art. 59c(1) |
| E2 | consumer | EU | electronic service | Destination VAT under OSS once the threshold is exceeded (including the crossing sale), or from the first sale after opting in, or from 2027 with a Union OSS registration | Destination standard rate table (below); product must have the 23% Polish standard rate | `P_13_5`, `P_14_5`; row `P_12_XII` = destination rate; buyer `KodKraju` | Buyer's country | VAT Act art. 28k ust. 1, 3 and 4 (ust. 1 and 4a when only the registration causes it), chapter 6a (art. 130a–130d); Directive art. 58, art. 59c, art. 369a–369k |
| E3 | consumer | EU | goods | Polish VAT while the threshold is not exceeded and the workspace has neither opted in nor, from 2027, a Union OSS registration (intra-Community distance sale taxed in Poland; below the threshold, a sale from 2027 goes to manual handling instead when an ended registration may still bind: `oss_registration_ended`) | Product rate | as D1, plus row `Procedura` = `WSTO_EE` | Poland | VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 1–3; Directive art. 33(a), art. 59c |
| E4 | consumer | EU | goods | Destination VAT under OSS once the threshold is exceeded (including the crossing sale), after opting in, or from 2027 with a Union OSS registration | Destination standard rate table; product must have the 23% Polish standard rate | `P_13_5`, `P_14_5`; row `P_12_XII` | Where transport ends | VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 2 and 3 (ust. 3a when only the registration causes it); Directive art. 33(a), art. 59c |
| E5 | consumer | EU | virtual education (course, when selected) | Destination VAT under OSS from the first sale; no threshold. **Needs accountant confirmation** | Destination standard rate table; product must have the 23% Polish standard rate | as E2 | Buyer's residence | VAT Act art. 28g ust. 3; Directive art. 54(1) |
| B1 | business with VIES-valid EU VAT id | EU | electronic service or virtual education | Not taxed in Poland; buyer accounts for VAT (reverse charge) | none | row `P_12` = `np II`; `P_13_9`; `Adnotacje/P_18` = 1; buyer `KodUE` + `NrVatUE`; seller `PrefiksPodatnika` = `PL` | Buyer's seat | VAT Act art. 28b ust. 1, art. 106e ust. 1 pkt 18 and pkt 24, art. 100 ust. 1 pkt 4; Directive art. 44, art. 196 |
| B2 | business with VIES-valid EU VAT id | EU | goods | 0% intra-Community supply (WDT), when the workspace is registered for VAT-UE. Together does not issue it: the order goes to manual handling (`intra_community_supply`) because the WDT tax point cannot be established from order data | 0% | row `P_12` = `0 WDT`; `P_13_6_2`; buyer `KodUE` + `NrVatUE`; seller `PrefiksPodatnika` = `PL` | Poland (exempt with credit) | VAT Act art. 13 ust. 1–2, art. 41 ust. 3, art. 42 ust. 1, 1a and 3, art. 106e ust. 1 pkt 24; Directive art. 138(1) and (1a) |
| B3 | business with VIES-valid EU VAT id | EU | goods | Domestic Polish VAT when the workspace is **not** registered for VAT-UE (the 0% condition of art. 42 ust. 1 pkt 3 is not met). **Needs accountant confirmation** | Product rate | as D1 | Poland | VAT Act art. 42 ust. 1 pkt 3, art. 97 ust. 1 |
| B4 | business without a valid EU VAT id (VIES says invalid) | EU | any | Treated as a consumer: rows E1–E5. **Needs accountant confirmation** | as E1–E5 | as E1–E5 | as E1–E5 | Regulation art. 18(2); VAT Act art. 13 ust. 2 (WDT requires the buyer's VAT identification) |
| B5 | business whose VIES check could not complete or could not be tied to the buyer | EU | any | Manual handling (`vies_unavailable`, `vies_requester_error`, `vat_number_country_mismatch`, `vat_number_not_tied_to_buyer`, `vies_request_date_mismatch`); no automatic treatment | none | none | not decided | Regulation art. 18(1)(a) (status not confirmed) |
| N1 | any | non-EU | electronic service or virtual education | Not taxed in Poland | none | row `P_12` = `np I`; `P_13_8`; buyer `BrakID` with `Adres/KodKraju` | Buyer's country | VAT Act art. 28k ust. 1 (consumer), art. 28g ust. 3 (consumer, virtual education), art. 28b ust. 1 (business); Directive art. 44, art. 54(1), art. 58 |
| N2 | any | non-EU | goods | 0% export when the workspace (or its carrier) ships the goods out of the EU; the order is flagged `export_evidence_required` | 0% | row `P_12` = `0 EX`; `P_13_6_3`; buyer `BrakID` with `Adres/KodKraju` | Poland (exempt with credit) | VAT Act art. 2 pkt 8 lit. a, art. 41 ust. 4, 6 and 6a; Directive art. 146(1)(a) |

Further rules that every row shares:

- **Blocked combinations.** Rows E2, E4 and E5 need a destination rate. A product
  whose Polish rate is not 23% (5%, 8% or exempt) has no entry in the
  destination table, so the order is stored as `manual`
  (`destination_rate_missing`); an issue attempt fails with
  `cross_border_manual_handling` and a staff-facing message naming the country
  and product, and no invoice is issued. The workspace handles that sale outside
  the automatic path. A country without a destination entry is handled the same
  way. The rate table is not date-aware: a rate change needs a code change.
- **Export evidence.** Row N2 applies 0% at invoice time. Art. 41 ust. 6 makes
  the 0% rate conditional on receiving the customs confirmation of export
  (art. 41 ust. 6a: the electronic export confirmation from the customs system)
  before the return deadline for the period. Staff must attach that document to
  the order outside Together; the `export_evidence_required` flag lists such
  orders. When it does not arrive in time, the workspace must correct the
  return; Together does not reissue the invoice automatically. Export by a
  foreign buyer who collects the goods (art. 2 pkt 8 lit. b) also qualifies but
  needs different evidence; it is **needs accountant confirmation**.
- **WDT evidence.** Row B2 is not issued automatically. Staff handling it
  outside Together need the documents of art. 42 ust. 1 pkt 2 and ust. 3 proving
  that the goods left Poland and reached the buyer in another member state, and
  a correct VAT-UE summary return (art. 42 ust. 1a, art. 100 ust. 1 pkt 1).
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
- **Counting rule, also for `manual` and `pending` orders.** A line counts when
  VIES did not confirm a business buyer, the line is not virtual education, and
  its likely place of supply is a member state other than Poland. The likely
  place is, for goods, the shipping country, else the billing country, else the
  card country; for services, the billing country, else the card country, else
  the shipping country. A line counts at its net amount at the Polish product
  rate. A line whose product rate cannot be resolved counts at its gross amount
  (an upper bound of its net value).
- **Net value of a sale taxed at destination by the registration alone.** When
  only the registration causes destination taxation (from 2027, see below), a
  line counts at its net amount at the destination rate, the amount the invoice
  shows, and the sale is compared with the threshold at that value (art. 22a
  ust. 1 pkt 3, art. 28k ust. 2 pkt 3; Directive art. 59c(1)(c): the value
  without VAT). A line without a maintained destination rate keeps the Polish
  product rate. Known gap: a sale taxed at destination because of the switch or
  an already exceeded threshold still counts at the Polish product rate, so its
  counted value can differ from the net value on its invoice. That is older
  than the 2027 rule and is a follow-up.
- **When it applies.** When the amount was exceeded in the previous calendar year,
  or is exceeded in the current calendar year. "Exceeded" means strictly greater
  than 42 000 PLN. The sale that makes the current-year total exceed the amount
  is already taxed at destination (VAT Act art. 28k ust. 3 and art. 22a ust. 2:
  "starting from the supply in connection with which the amount was exceeded";
  Directive art. 59c(1): "shall apply as of that time").
- **Opting in.** A workspace may choose destination taxation earlier (art. 28k
  ust. 4, art. 22a ust. 3). The option requires a notification to the tax
  office by the 10th of the following month and binds for two years
  (art. 28k ust. 5, art. 22a ust. 5). Together records only the switch; the
  notification stays with the workspace.
- **Opting in versus registration.** The setting keeps the choice of
  destination taxation separate from the OSS registration. `ossRegistered`
  means the Union scheme only (VAT Act section XII chapter 6a), not the
  non-Union scheme (chapter 7) or the import scheme IOSS (chapter 9).
  Destination taxation, whatever causes it, needs the registration recorded;
  without it the order goes to manual handling (`oss_registration_missing`).
- **Registration as the choice from 2027.** For a sale with a tax point date of
  2027-01-01 or later, a recorded Union OSS registration counts as the choice of
  destination taxation, below the threshold too and whatever the separate
  switch says (art. 28k ust. 4a for services, art. 22a ust. 3a for goods). A
  sale dated 2026-12-31 or earlier, below the threshold, follows the switch
  alone, whenever its decision is taken. The date is the tax point date in Warsaw, the same one
  that selects the tax year. The stored legal basis names ust. 4a or ust. 3a
  only when the registration alone causes destination taxation. The
  registration has no start date in the setting: a sale follows the election
  stored for it first, before any outside lookup (see "Election stored by the
  first reservation" below), so a registration recorded late does not change
  sales already stored (**needs accountant confirmation**).
- **Binding period.** The binding period starts on the tax point date of the
  first live sale that counts toward the threshold and was recorded while
  destination taxation was chosen: a final (`decided` or `manual`) decision
  or a `pending` sale that counts. Within two years of that date the setting cannot
  withdraw the choice, switch cross-border handling off or be removed; each
  such change is refused with `conflict`. A manual sale whose positive qualifying
  value cannot be established also starts this binding: an unsupported currency
  or an unknown place is not evidence of a zero qualifying value. No PLN amount
  is invented. A zero allocated amount on a download beside paid virtual
  education does not start a binding or make that order covered by registration;
  its unsupported currency still requires manual handling. Before any such sale
  the choice can be withdrawn. Two years after 29 February is 1 March. While the choice
  binds, a live order whose tax point falls before the end of the period goes
  through the decision path even if the switch is off and the order has no
  stored decision. A registration without the switch does not start this
  period, so the setting can still be changed.
- **After a registration ends.** The choice implied by the registration may
  still bind after the registration is no longer recorded. From 2027 the
  two-year minimum of art. 28k ust. 5 and art. 22a ust. 5 also covers that
  choice, and the law ties leaving a choice to a notification to the tax office
  filed before the month in which the seller leaves it (art. 28k ust. 6 for
  services, art. 22a ust. 6 for goods, both under art. 28p). Together cannot
  establish that deregistration satisfies the withdrawal-notification
  requirement. So once a covered sale is stored and no registration is recorded
  for the sale being decided, a sale to a consumer in another member state dated
  2027-01-01 or later that would otherwise get Polish VAT below the threshold
  goes to manual handling (`oss_registration_ended`).
  - A covered sale is a sale of the same mode, dated 2027-01-01 or later, that
    was stored with the registration recorded and counts toward the threshold
    or may count toward it. A sale in a currency invoices are not issued in has
    no PLN amount, but art. 28k ust. 4a and 5 and art. 22a ust. 3a and 5 do not
    exclude it. It is covered unless its likely place of supply is known to be
    Poland or outside the EU or it holds only virtual education. When no
    billing, delivery or card country is known, it is covered if at least one
    non-virtual-education line has a positive allocated amount. A zero-priced
    download beside paid virtual education does not make the order covered.
    A sale with no known qualifying PLN amount adds nothing to the counter.
  - There is no end date. The seller or their accountant decides how each such
    sale is taxed; no sale returns to Polish VAT by itself, however much time
    passes.
  - Goods and services are treated alike, whichever of them the registration
    covered, and so are a first and any later registration. The switch
    recorded together with the registration changes nothing here. A sale dated
    before the covered one but decided after it goes to manual handling too.
    A sale that kept Polish VAT before the covered one was stored is described
    under "A covered sale decided after one that kept Polish VAT" below.
  - Recording the registration again brings back destination VAT for sales
    first stored from then on; a sale already pending keeps its stored setting.
  - One covered sale under a registration recorded by mistake has the same
    effect: later EU consumer sales go to manual handling. Together has no way
    to record a correction or a withdrawal notification yet.
  - When destination taxation has another cause (the threshold, the switch or
    virtual education), the reason stays `oss_registration_missing`. Domestic,
    non-EU and business sales, and a workspace with no such covered sale, are
    not affected.
  - With handling disabled, the deemed-choice override is limited to sales dated
    from 2027 in the same payment mode, without a recorded Polish NIP,
    and with a positive electronic-service or goods line whose relevant country
    is another member state or is unknown. Services use the billing country;
    goods use the delivery country. Unknown places reach manual handling with
    a visible reason. An EU VAT id excludes a new order only after a same-day
    VIES confirmation tied to its buyer and country; a bare id is not proof.
    Country mismatches, invalid ids and inconclusive confirmations enter the
    decision path rather than silently using Polish VAT. With registration
    removed, uncertain consumers reach manual handling. Domestic, non-EU,
    Polish-NIP, confirmed-business and virtual-education-only sales keep their
    disabled-handling behavior. No VIES consultation is added when there is
    neither covered history nor a potentially binding reservation. The override does not lock
    the setting. A workspace with neither keeps its existing behavior across
    1 January 2027.

  How long the choice binds and what ends it **needs accountant confirmation**.
- **Place of dispatch.** Together stores no country of dispatch and assumes that
  all goods leave from Poland, the only case in which goods count toward the
  threshold from 2027 (art. 22a ust. 1 pkt 2 as amended).
- **Counter.** The counter is derived from the decision rows stored on each
  live order, grouped by Warsaw calendar year of the payment. Test-mode orders
  have their own bucket and never reach the live counter. Each sale counts its
  net amount at the rate given by the counting rules above, computed
  in the order currency and converted at the order's exchange rate. Refunds do
  not reduce the counter (**needs accountant confirmation**), which is the
  conservative direction. A paid order counts only once a decision row is
  stored for it; see [When the decision is taken](#how-together-applies-the-rules).
- **Order of sales.** Within a tax year, sales are ordered by their position:
  the tax point date, then the order id (code-point order) for sales on the
  same date. A sale sees the current-year total of the sales positioned before
  it and the whole previous-year total, never the sales positioned after it,
  whenever its decision is taken. A final decision is never rewritten.
- **A sale decided after a later one.** When a sale is first decided after a
  sale positioned later in the same year and mode already has a final
  decision, Together checks whether counting the new sale at its position
  would have changed that later decision: whether the threshold was already
  exceeded before it, whether it is exceeded after it, and so which sale
  crosses the threshold. If it would, the new sale goes to manual handling
  (`later_sale_decided_first`) and its amount still counts toward the
  threshold for every later-positioned sale decided from then on. In every
  other case the result equals a sequential computation by position.
- **A covered sale decided after one that kept Polish VAT.** The registration
  can be removed while a covered sale is still being decided, or before a
  covered sale gets its decision. A later sale can then be decided first, with
  Polish VAT, because no covered sale is stored yet. When Together stores a
  covered sale, it therefore looks for a sale of the same mode, dated the same
  day or later in any year, whose final decision gave a consumer in another
  member state Polish VAT below the threshold (rows E1, E3 and B4). If there is
  any that no stored decision names yet, the covered sale goes to manual
  handling (`later_sale_decided_first`), its reason stores the order ids of all
  of them (`laterOrderIds`, by date, then order id), and staff check this sale
  and every listed one with the accountant; the earlier final decisions stay as
  stored. A sale to a confirmed business or of virtual education only is not
  affected. Each affected order is recorded once: a later covered sale is not
  held for orders that a stored decision of the same workspace and mode already
  names, and is held for any other. The record is the stored decision; it does
  not show that staff have read it. A reason stored before the ids existed
  names none, so its orders are recorded again, with their ids, by the next
  covered sale dated no later than them. A reason caused only by the threshold
  check above lists no orders. A `pending` covered sale is checked when it
  resolves.
- **Pending sales.** A sale whose exchange rate is not yet published is stored
  as `pending` (`exchange_rate_unavailable`) and the attempt fails with
  `exchange_rate_unavailable`; only a sale that does not count toward the
  threshold and must go to manual handling is stored as `manual` at once (see
  [Unknown billing country](#unknown-billing-country)). A counting sale waits (`pending`,
  `earlier_sale_pending`) while a counting sale before it in the same year, or
  any counting sale of the previous year, is pending; a sale before a pending
  one is not held by it. A pending sale that does not count (a domestic or
  non-EU buyer, for example) holds no other sale and does not start the binding
  period: the total compared with the threshold contains only supplies to
  consumers in other member states (Directive art. 59c(1)(b) and (c); VAT Act
  art. 28k ust. 2 pkt 3 and art. 22a ust. 1 pkt 3), so its missing PLN amount
  cannot change whether a later sale crosses it. A pending sale is retried by the automatic invoice job
  and on a request that needs a new invoice, and resolves as soon as its own rate is
  published and, if it counts, no earlier counting sale is pending. A pending sale with no automatic
  invoice job (an order paid without a recorded Stripe payment) is retried only
  when staff request, send or re-issue its invoice; until then, if it counts, it
  holds the later counting sales of its year and of the next year. The counter
  shows how many counting sales are pending and how many orders are manual.
  A request for an existing non-failed invoice returns it without retrying its
  decision; the automatic invoice job also leaves that invoice and decision alone.
  An unfinished election-only reservation under OSS dated from 2027, whose
  stored countries do not rule out a threshold sale, also holds potentially
  qualifying invoices while it resolves, even with handling off. This hold is
  workspace- and payment-mode-scoped and is not limited to two tax years, since
  the unresolved registration may bind beyond the numerical threshold window.
  It is not treated as a completed covered sale or added to the PLN total.
- **Election stored by the first reservation.** A decision attempt for an order
  without a stored row reads the cross-border setting and the VAT exemption
  state of the workspace together, in one read, and then stores them in a
  `pending` row before it asks for the exchange rate, VIES or the card country.
  The first such reservation stored under the lock determines the election: the
  sale is resolved under it, even when the setting has changed since, and every
  overlapping or later attempt finds the row and uses it, whichever finishes
  first. The attempt that started first does not always reserve first. One that
  read the setting earlier can be overtaken, before it reserves, by one that
  read a changed setting; the changed setting then applies to both. The
  opposite order is possible too: an attempt can store the setting it read just
  before a change. The row carries no pending cause (`pendingReason` is `null`) and a threshold amount
  of 0 until its attempt finishes. Reserving this election reads no threshold
  aggregates; only storing the outcome needs them. Until then, it adds nothing to the totals of its year or
  of the next and is not shown among the counting pending sales of the counter.
  It neither counts as covered by the registration nor starts the binding period.
  Active handling retains the later-sale reconciliation check; with handling
  disabled, a potentially binding OSS reservation instead holds qualifying
  invoices as described above. An attempt that breaks off leaves this row; the next attempt
  continues from it under the same election. An auditable billing correction is
  still allowed while this is only an unfinished reservation (pending cause is
  absent and the threshold amount is zero), subject to the existing order and
  invoice eligibility checks. The correction takes the order lock; a lookup
  resumed with the old billing is refused as `order_changed` and must retry.
  A pending outcome with a known cause still refuses corrections. If another
  sale was decided in between, the later-sale checks above apply when this one resolves. The 2027 registration rule also uses the stored
  registration and the sale's own tax point date, not the day of the retry.
  Read again when it is resolved: the exchange rate, the VIES answer (with the
  requester NIP of the current KSeF configuration), the card country, the
  workspace default VAT rate, and the order itself, which must not have changed
  between the read and the stored decision.
  A pending row stores no exchange rate, VIES answer, location evidence, flags
  or legal basis; all of them are collected again when it resolves. Its stored
  decision carries a threshold amount of 0 when the sale does not count and no
  amount when it counts. A row stored before this distinction carries no amount
  and is treated as counting until its next retry.
- **Crossing.** The crossing is stored on the sale that crosses it, and every
  later decision of that year and the next treats the threshold as exceeded,
  even when later totals are lower.
- **Concurrency.** Decisions of one workspace and mode are serialized: each
  decision locks the order row and a per-workspace lock, reads the totals
  without the order being decided, and stores its row in the same transaction.
  An attempt for an order without a stored row uses two such short transactions, one to store
  the election and one to store the outcome. Exchange-rate, VIES and card-country
  decision lookups happen between them, with no transaction or lock open.
  Before freezing a new KSeF XML, issuing also holds the same workspace/mode
  lock across final database-only checks of the stored decision, current settings,
  destination-choice coverage and OSS exposure, followed by the frozen-invoice write.
  VIES is consulted before the invoice order lock and the workspace/mode lock
  are acquired; it is never called while either lock is held. If a decision
  became necessary, the attempt refuses with `vat_decision_changed` and must
  retry. The disabled-handling VIES
  checks use the NIP of the same KSeF configuration as the decision; they do not
  establish business status with a different requester.
  A stored `decided` or `manual` row is never replaced; a `pending` row is
  replaced once it resolves. Of two overlapping decisions, the second to take
  the lock sees the row of the first: an unregistered sale sees the covered one
  and goes to manual handling, and a covered sale sees the one that kept Polish
  VAT and goes to manual handling itself when that one is dated the same day or
  later.

## Buyer location evidence

For services to consumers outside Poland (EU and non-EU), Together requires
two non-contradictory items of evidence of the buyer's location (Regulation
art. 24b(d) with art. 24f). They are collected when the decision is taken, and
Together stores, on the order decision:

1. the billing country the buyer declared at checkout (art. 24f(a));
2. the country of the payment card or payment account reported by Stripe
   (art. 24f(c)).

No other kind of evidence is used; the buyer's IP address is not collected.

When the two disagree, the order goes to manual handling
(`location_evidence_conflict`). When only one item exists, it goes to manual
handling (`location_evidence_incomplete`). A Polish billing address is evidence
like any other. Goods do not need this evidence because the shipping country
decides. The simplification in the second paragraph of art. 24b (one item
suffices below EUR 100 000) is not applied. A shipping country is never an
item for a service, so a consumer service is never decided on the shipping
country; for an order without a billing country see
[Unknown billing country](#unknown-billing-country).

## Unknown billing country

An order without a billing country gets a decision whenever the switch is on.
Together then looks at the card country and the shipping country:

- When the order has a consumer service line (an electronic service or a
  course, whatever its classification and at any threshold state), it goes to
  manual handling (`billing_country_missing`). Neither a shipping address nor
  a card country alone classifies a service: a shipping country is no evidence
  for a service, and one card country is fewer items than
  [Buyer location evidence](#buyer-location-evidence) requires.
- Otherwise the order holds only goods. When at least one of the card and
  shipping countries is known and every known one is `PL`, the sale is
  domestic (row D1). The stored decision keeps the billing country empty and
  records the card country (`payment_card`) and the shipping country
  (`delivery_address`) it relied on. Goods without a shipping country go to
  manual handling (`delivery_country_missing`).
- In every other case (any other country, or neither known) the order goes to
  manual handling (`billing_country_missing`).

An order that must go to manual handling is stored as `manual` also while the
exchange rate is unavailable, unless it counts toward the threshold: its PLN
amount enters the threshold ledger, so it is stored as `pending`
(`exchange_rate_unavailable`) and decided when the rate is published. Every
other order whose rate is unavailable is stored as `pending` too, and an order
in a currency invoices are not issued in is stored as `manual`
(`currency_unsupported`). With the switch on, every decision attempt that
reaches the decision therefore ends with a stored row. An attempt that stops
during the lookups, or because the order or the stored decision changed
meanwhile, leaves the `pending` row with the recorded election and is retried.
No row is written when the order is not paid, when it changed before the
election was stored, or when iFirma refuses a cross-border order (see
[How Together applies the rules](#how-together-applies-the-rules)).

The sale counts toward the threshold under the counting rule in
[OSS threshold](#oss-threshold), so an order with an unknown billing country
and a card from another member state counts. A sale with no billing, card or
delivery country and a positive non-virtual-education line keeps its qualifying
amount unknown (`null`), including in a supported currency. It is manual, adds
no invented amount to the counter and remains potentially covered by a recorded
choice. Staff cannot add the missing billing country once a final decision or
a pending outcome with a known cause is stored. An unfinished election-only
reservation does not itself block an otherwise eligible audited correction.

## Exchange rate

- **Rule.** For an invoice in EUR, USD or GBP, VAT amounts are also stated in PLN,
  converted at the NBP table A average rate of the last working day before the
  tax point (VAT Act art. 31a ust. 1; art. 106e ust. 11; Directive art. 91(2)).
  The exception is the OSS bucket of rows E2, E4 and E5: FA(3) has no PLN field
  for `P_14_5` (see [FA(3) fields](#fa3-fields-per-document-shape)), so the
  invoice states that VAT only in the order currency, with the rate in
  `KursWaluty` (**needs accountant confirmation**).
  The rate is looked up in the NBP API by date range, so weekends and Polish
  public holidays fall back to the previous published table.
- **Tax point.** Every Together order is paid before it is invoiced, and
  payment creates the tax point (VAT Act art. 19a ust. 8 for prepayment and
  art. 19a ust. 1 for immediate supply), so the rate is the last table published
  before the Warsaw date of the recorded payment time. Where order data cannot
  establish the tax point (no recorded payment time, or goods shipped before
  payment), and for WDT, whose tax point does not follow payment (VAT Act
  art. 20 ust. 1), the order goes to manual handling. **Needs accountant
  confirmation**, also for the export prepayment case (art. 41 ust. 9a–9b).
- **Not implemented.** The ECB alternative (art. 31a ust. 1 second sentence) and
  the income-tax method (art. 31a ust. 2a) are not offered.
- **Rounding.** The PLN VAT of each rate bucket is
  `round_half_up(VAT in minor units × rate)`, computed in integers (rate stored
  as an integer in ten-thousandths), which is the half-up grosz rounding of
  art. 106e ust. 11 and the same `Math.round` rule the domestic invoice code uses.
- **Snapshot.** The table number, effective date and rate are stored with the
  order decision, written into FA(3) row `KursWaluty`, shown in a
  `DodatkowyOpis` entry and in the PDF, and never recomputed. The FA(3) builder
  can render a correction that keeps the rate and treatment of the corrected
  invoice, but no route or job issues a correction invoice for a cross-border
  order today; changing the billing details of an order with a stored decision
  is refused.
- **Unavailable rate.** When NBP returns no table for the window or cannot be
  reached, the order is stored as `pending` (or as `manual` when it does not
  count toward the threshold and must go to manual handling) and the issue
  attempt fails with `exchange_rate_unavailable`
  before an invoice number is allocated. The automatic job retries and records
  a failed invoice event each time. Together never guesses a rate.

## FA(3) fields per document shape

| Shape | `KodWaluty` | Totals | Rows | `Adnotacje` | Buyer (`Podmiot2/DaneIdentyfikacyjne`) | Other |
|---|---|---|---|---|---|---|
| Domestic PLN | `PLN` | `P_13_1..3`, `P_14_1..3`, `P_13_7` | `P_12` = 23/8/5/`zw` | unchanged | `NIP` or `BrakID` | byte-identical to the output before this change |
| Foreign currency, Polish VAT | order currency | as domestic, plus `P_14_1W..P_14_3W` in PLN | `P_12`, `KursWaluty` | unchanged | as domestic | `DodatkowyOpis` with the NBP table |
| Distance sale taxed in Poland (E1, E3) | any | as domestic | `P_12`, `Procedura` = `WSTO_EE` | unchanged | `BrakID`; `Adres/KodKraju` = buyer country | |
| OSS (E2, E4, E5) | any | `P_13_5`, `P_14_5` (no PLN variant in the schema) | `P_12_XII` = destination rate | unchanged | `BrakID`; `Adres/KodKraju` | `KursWaluty` when not PLN |
| Reverse charge, EU business (B1) | any | `P_13_9` | `P_12` = `np II` | `P_18` = 1 | `KodUE` + `NrVatUE` | `Podmiot1/PrefiksPodatnika` = `PL` |
| WDT (B2) | any | `P_13_6_2` | `P_12` = `0 WDT` | unchanged | `KodUE` + `NrVatUE` | `Podmiot1/PrefiksPodatnika` = `PL` |
| Outside Poland, non-EU (N1) | any | `P_13_8` | `P_12` = `np I` | unchanged | `BrakID`; `Adres/KodKraju` = buyer country | Together records no non-EU tax id, so `NrID` is never written |
| Export (N2) | any | `P_13_6_3` | `P_12` = `0 EX` | unchanged | `BrakID`; `Adres/KodKraju` = buyer country | Together records no non-EU tax id, so `NrID` is never written |
| Correction (KOR), builder only | as original | negative differences of the original buckets | negative rows with the original rate codes | as original | as original | `RodzajFaktury` = `KOR`, `PrzyczynaKorekty`, `TypKorekty` = 2, `DaneFaKorygowanej`, original `KursWaluty` |

Each shape has a fixture validated by the packaged FA(3) validator in
`adapters/invoicing/fa3-cross-border.test.ts`, including PLN VAT for 8% and 5%
foreign-currency lines (`P_14_2W`, `P_14_3W`), a Greek business (`KodUE` = `EL`,
`Adres/KodKraju` = `GR`) and a non-EU buyer without a tax id (`BrakID`).

## How Together applies the rules

- **Switch.** A workspace turns the rules on in Studio (Settings, Invoices, shown
  for the KSeF provider) or with
  `tenant settings-set --cross-border-vat '<json>'`; an empty value turns them
  off. The setting also holds the choice of destination taxation, the Union OSS
  registration, the VAT-UE registration and the course classification. Studio
  sends only the field being edited, and the server merges a partial
  `crossBorderVat` with the stored one before it checks the result, so an edit
  from an outdated page does not undo a registration recorded elsewhere. A
  workspace that has never enabled handling and has no stored decision,
  covered registration history or potentially binding reservation keeps the
  domestic path and unchanged invoices. Removing the setting does not remove
  that history: its continuing decision path can still require manual handling.
- **When the decision is taken.** Only for a paid order, and stored once
  (a `pending` row, the one that records the election included, is replaced
  when it resolves). It is not taken at checkout,
  so a manual-handling order is found after the buyer paid.
  - A Stripe payment recorded by the webhook (a completed checkout session or a
    paid subscription invoice of an order that was not cancelled) queues the
    automatic invoice job. Unless a non-failed invoice already exists, the job
    takes the decision whether or not automatic issuing is on. An existing
    non-failed invoice makes the job finish without a new decision or event.
    Organization suspension does not bypass this ledger step: the decision is
    recorded first, then issuing is skipped. With automatic issuing off, the
    decision remains recorded without a skip event. A failed attempt (including a pending decision) appends a
    `failed` invoice event; an exchange-rate, changed-order or changed-decision
    failure is retried with backoff. With automatic issuing on, a `manual`
    decision appends a `skipped` invoice event (`cross_border_manual_handling`);
    with it off, the stored decision is the only record.
  - A manual request that finds an existing non-failed invoice returns it
    without taking or gating a VAT decision and without appending an event.
    Requests that need a new invoice, sending and re-issuing take the decision
    first when no final one is stored. These decision-taking paths use the
    stored decision and refuse a `manual` or `pending` one with a `failed`
    invoice event. With iFirma, a manual request for a cross-border order is
    refused before any decision is taken, so it stores nothing and is no way
    to retry a decision; such an order is issued only through Direct KSeF. The
    automatic invoice job still stores its decision. An order without a billing
    country, or with a VAT number of another country, is issued through iFirma
    only after a domestic (D1) decision.
  - An order that reaches the paid state without that webhook (imported or
    backfilled orders) gets a decision only when staff request its invoice,
    and until then it is neither decided nor in the threshold counter.
  - The KSeF preview computes a decision in memory and stores nothing. It does
    so for every order that issuing takes a decision for, a domestic PLN order
    without a billing country or with a contradicting VAT number included, and
    refuses a `manual` or `pending` result before checking the invoice settings,
    credentials or existing invoices. It does not have the manual request's
    existing-invoice shortcut: a request can return an existing invoice while
    preview refuses that order's manual decision.
  - Staff see the decision status, reasons and pending cause on the order page,
    also after the switch is turned off.
    Under the business-only automatic scope, a reverse-charge order whose VAT
    number VIES tied to the buyer is issued although it has no Polish NIP.
- **Consumer sales summary.** The monthly summary of uninvoiced consumer sales
  leaves out every order with a stored decision that is not entirely domestic
  (including `manual` and `pending` orders), and every order whose stored
  decision establishes a business buyer through VIES, such as row B3 goods to
  an EU business taxed in Poland. It lists those order numbers in a separate
  section, so they are not reported as domestic consumer sales. Both lists come
  from one database statement, so they are consistent with each other.
- **Reading it.** `GET /api/orders/:orderId/vat-decision` (`order:read`,
  CLI `orders vat-decision <orderId>`) returns the stored decision; the order
  page in Studio shows its rows, VIES result, evidence and flags. Studio, the
  refusal message of the invoice routes and the readable CLI output list at most
  20 later sales of a `later_sale_decided_first` reason and state their full
  count (`laterOrderCount` in the CLI); the API and the CLI with `--json` return
  the complete list in `laterOrderIds`.
  `GET /api/sales/oss-threshold` (`tenant:settings:read`, CLI
  `orders oss-threshold`) returns the current and previous year totals against
  the threshold, also shown under the setting; saving the setting discards a
  counter request still in flight and reads the counter again. `soldUnderOssRegistration` is
  `true` once a live sale that counts or may count toward the threshold, dated
  2027-01-01 or later, was stored with the Union OSS registration recorded.
- **Card country.** The second item of location evidence is read from the
  order's Stripe payment when a decision or invoice preview needs fresh facts,
  for hosted checkout as well as local inline checkout. The reader retrieves
  the PaymentIntent with `latest_charge` expanded and reads its card country;
  it makes no separate Charges request. A restricted Stripe key needs read
  access to PaymentIntents and Charges for that expansion. The go-live
  [Charges and Refunds write grant](go-live-checklist.md#5-stripe-payment-provider)
  already includes Charges reads; add PaymentIntents (read) when this handling
  is used. **Check key permissions** does not probe these conditional reads.
  Without the evidence a consumer service goes to manual handling
  (`location_evidence_incomplete`). With the switch off, no stored decision
  and no continuing destination-taxation choice covering the order, invoice
  handling does not call the card-country reader. Existing pending decisions
  and a continuing choice can still need it after the switch is off. A completed
  stored decision is reused without a new card-country read. No SetupIntent is
  needed for hosted checkout; that permission is only for the local inline
  key-pair check.
- **Tax authority adapters.** The NBP and VIES adapters call the live services
  only in deployed environments with a real payment provider. Local
  development, tests and the fake payment provider use in-process fakes; the
  fake VIES treats `DE123456789` as the only valid number.

## Before enabling

Check each point with the accountant before turning the switch on:

1. The workspace is an active VAT taxpayer, and not under the art. 113
   exemption (Together refuses to enable the switch for a VAT-exempt workspace).
2. It is registered for VAT-UE when it sells goods or services to EU
   businesses, and the setting records that registration.
3. The chosen scheme: destination taxation chosen early or not, and the Union
   OSS registration, each recorded in the setting. From 1 January 2027 the
   registration alone means destination taxation from the first sale. A
   non-Union OSS or IOSS registration must not be recorded there. Record the
   registration only when it exists: after one covered sale under a
   registration recorded by mistake, removing it sends later EU consumer sales
   to manual handling with no end date. The supplier has no fixed establishment
   in the European Union, a condition of the threshold from 2027 that Together
   neither records nor checks.
4. Turnover of the whole year across all channels counts toward the threshold.
   Together sees only its own sales and has no opening balance setting: sales
   made elsewhere earlier in the year, or in the previous year, must be added
   manually, and the workspace must choose destination taxation in the setting
   when they already exceed the threshold.
5. The workspace's Stripe key can read PaymentIntents and Charges, so the card
   country is available as location evidence.
6. Orders without a billing country: Together treats one as domestic only when
   it holds only goods and the card and shipping countries it knows are all
   Poland, and sends every other one, every order with a service or course
   line included, to manual handling. Together cannot add the billing country
   afterwards, so such a sale is invoiced outside Together.
7. Once destination taxation is chosen and a counting sale is recorded under
   it, whether `decided`, `manual` or `pending`, the setting cannot withdraw the
   choice, switch the handling off or be removed for two years. A choice implied
   only by the registration does not lock the setting, but after a covered sale
   from 2027 removing the registration sends later EU consumer sales to manual
   handling with no end date; do not remove the registration or switch the
   handling off without the accountant.
8. An EU VAT number whose prefix names a country other than the billing
   country, Poland and non-EU countries included, sends the order to manual
   handling.
9. Each line takes its own product rate; a line that inherits the rate takes
   the workspace invoice VAT setting, never another line's rate. A line
   without either sends the order to manual handling, and the sale counts
   toward the threshold at that line's gross amount.
10. Goods to a business confirmed in VIES and taxed in Poland (row B3) are
    invoiced to that business and listed among the orders excluded from the
    consumer sales summary.
11. Sales are ordered for the threshold by tax point date, then order id. A
    sale first decided after a later-positioned sale goes to manual handling
    when counting it would change that later decision, or when it is covered by
    the Union OSS registration and a sale of the same day or later that no
    stored decision names yet already kept Polish VAT. A previous-year sale
    that gets its row only after current-year sales were decided adds to the
    previous-year total but does not reopen those decisions.
12. Orders that reach the paid state without a Stripe webhook (imports,
    backfills) are neither decided nor counted until staff request their
    invoice.
13. Orders are invoiced only in PLN, EUR, USD and GBP; a sale in any other
    currency goes to manual handling and adds nothing to the threshold counter.
    Staff must include qualifying sales in their external threshold calculation
    (item 28 under
    [Needs accountant confirmation](#needs-accountant-confirmation)).
14. A workspace that invoices through iFirma issues no cross-border invoice;
    such orders are issued through Direct KSeF.

## Deploying the 2027 registration rule

No released version has contained this feature. No workspace may enable it
before the release containing these follow-ups. Its stored-row meanings are
not compatible with the earlier implementation; there is no automatic
translation of rows produced by that implementation.

Before that release starts any process that can take VAT decisions, run this
check after the schema has made the table available:

```sql
SELECT count(*) FROM order_vat_decisions;
```

The result must be `0`. If it is not, stop the rollout and review the rows by
hand with the accountant before proceeding. Do not reinterpret, rewrite or
delete them automatically. Stop every earlier decision-taking server and worker
before starting the new ones; mixed operation is not supported.

A rollback to a version without these follow-ups needs the same count check,
with all decision-taking processes stopped. A nonzero result stops the rollback
until the rows have been reviewed by hand. Turning cross-border handling or
automatic invoicing off is not a substitute for this check: stored reservations
and continuing choices can still enter the decision path.

While handling is off, a potentially qualifying invoice waits if an unfinished
OSS election reservation may bind it. It stores a pending outcome and freezes
no invoice XML until the reservation resolves. A reservation is not proof of a
completed covered sale. Repeated manual requests and automatic jobs preserve
existing non-failed invoices without creating a conflicting VAT decision.

## Needs accountant confirmation

1. Course classification as an electronically supplied service by default,
   and the optional virtual-education classification (row E5).
2. Row B3: domestic Polish VAT for goods to an EU business when the workspace
   is not registered for VAT-UE.
3. Row B4: an EU business whose VAT id VIES reports as invalid is treated as
   a consumer.
4. A valid VAT id counts as a business only when the VIES name matches the
   company name on the order; otherwise the order goes to manual handling.
5. Export by a foreign buyer who collects the goods (art. 2 pkt 8 lit. b).
6. Tax point for the exchange rate: the payment date for paid orders; goods
   shipped before payment and WDT go to manual handling; the export prepayment
   case.
7. Refunds do not reduce the OSS threshold counter.
8. The threshold base is the net amount at the Polish product rate, or at the
   destination rate when only the Union OSS registration causes destination
   taxation, computed in the order currency and converted at the order's
   exchange rate; manual orders count whenever their amount is known.
9. Location evidence: two matching items for every consumer service outside
   Poland, a Polish billing address included.
10. The two-year binding period runs from the date of the first live sale
    covered by the choice.
11. Goods for an EU business shipped to another country go to manual handling.
12. Orders with a non-domestic or pending decision are left out of the consumer
    sales summary.
13. A correction invoice keeps the exchange rate of the corrected invoice
    (builder only).
14. An order without a billing country is domestic only when it holds only
    goods and the card and shipping countries it has are all Poland; an order
    with a service or course line goes to manual handling at any threshold
    state. Its threshold place follows item 15.
15. The threshold place of a line, also for `manual` and `pending` orders: for
    goods the shipping, billing, then card country; for services the billing,
    card, then shipping country.
16. A line without a resolvable product rate counts toward the threshold at its
    gross amount.
17. An EU VAT number from a country other than the billing country goes to
    manual handling, also for a Polish, non-EU or missing billing country.
18. A VIES confirmation counts only when its registry date is the Warsaw day of
    the consultation.
19. For the OSS bucket of a foreign-currency invoice, VAT is stated only in the
    order currency, because FA(3) has no PLN field for it.
20. A pending sale is resolved under the cross-border setting and exemption
    state stored by its first reservation.
21. The binding period of the destination choice starts with the first counting
    sale recorded under it, whether `decided`, `manual` or `pending`, and also
    blocks switching the handling off. While it binds, the orders it covers are
    decided even if the handling is switched off.
22. Sales are ordered for the threshold by tax point date, then order id;
    any pending counting sale of the previous year holds every counting sale of
    the current year. A pending sale that does not count holds nothing.
23. Orders that establish a VIES-confirmed business buyer are left out of the
    consumer sales summary, also when the sale is taxed in Poland (row B3).
24. Open question: whether the simplification in the second paragraph of
    art. 24b (one item of location evidence suffices while the seller's
    cross-border supplies of such services stay below EUR 100 000 a year) may be
    applied. Together does not apply it: a consumer service needs two items, and
    an order without a billing country with a consumer service line goes to
    manual handling at every threshold state. Applying it needs
    the turnover condition tracked and this confirmation.
25. A sale first decided after a later-positioned sale of the same year and
    mode already has a final decision goes to manual handling
    (`later_sale_decided_first`) when counting it at its position would change
    that later decision (the threshold state before or after it, or which sale
    crosses the threshold). Its amount still counts for every later-positioned
    sale decided afterwards, and the earlier final decision stays as stored.
    This threshold check compares only with final decisions of the same
    workspace and mode whose tax point date (the Warsaw calendar date of payment, or of the
    order when no payment time is stored) falls in the same calendar year as
    this sale, so a later-positioned sale of the next year is never looked at.
    A sale covered by the Union OSS registration is also compared with sales of
    the same day or later, in any year, that kept Polish VAT below the
    threshold, and goes to manual handling when there is any that no stored
    decision names yet; its reason lists all of them.
26. Each line of a decided order resolves its Polish rate on its own: its own
    product rate or exemption, else the workspace invoice VAT setting, else
    manual handling with that line counted gross toward the threshold.
27. An order that must go to manual handling is stored as `manual` while the
    exchange rate is unavailable, unless it counts toward the threshold, in
    which case it waits as `pending` until the rate is published.
28. An order in a currency invoices are not issued in (other than PLN, EUR, USD
    and GBP) goes to manual handling (`currency_unsupported`). An
    unsupported-currency sale contributes nothing to the counter. Staff must
    include qualifying sales in their external threshold calculation. From 2027,
    registration covers such a sale only if it counts or may count toward the
    threshold under the rules in [OSS threshold](#oss-threshold). Such a sale
    starts the explicit choice's binding when its positive qualifying amount is
    unknown; it never invents a PLN value.
29. A non-EU buyer (rows N1 and N2) is identified on the invoice by `BrakID` and
    the address country only; Together records no non-EU tax identification
    number, also for a business buyer.
30. From 2027-01-01 a recorded Union OSS registration counts as the choice of
    destination taxation (art. 28k ust. 4a, art. 22a ust. 3a), also for a
    workspace registered before that date. Sales dated earlier, below the
    threshold, follow the switch alone.
31. Open questions about the choice implied by the registration. Until they are
    answered, Together sends EU consumer sales to manual handling after the
    registration is no longer recorded, with no end date, and does not lock the
    setting.
    - Does the choice still bind after the registration ends?
    - What ends it: how does the withdrawal notification of art. 28k ust. 6 and
      art. 22a ust. 6 apply to a choice the law only deems made, and does
      ending the registration ever count as one?
    - Do the two years run separately for services and goods, do they start
      anew with a later registration, and do they run from the first sale of
      2027 or from an earlier sale taxed at destination?
    - Which treatment applies to a sale made under a registration recorded by
      mistake and to the sales after it?
    - Should cross-border handling stay on while the choice may bind? With it
      off, potentially qualifying consumer sales still enter the decision path
      after a covered registration sale; other new orders keep the disabled path.
32. The setting holds no start or end date of the registration. A sale paid
    in 2027 before the registration took effect but first decided after it was
    recorded follows the registration, and a sale stored before it was recorded
    does not.
33. Eligibility assumption: from 2027 the threshold rule for goods and services
    also requires that the supplier has no fixed establishment in the European
    Union (art. 22a ust. 1 pkt 1a, art. 28k ust. 2 pkt 1a).
    Together assumes this for every workspace that turns cross-border handling
    on; it neither records nor checks it. With such an establishment, Polish
    VAT below the threshold is not available from 2027.
34. A positive PLN sale without any known country, for example a fast bank
    payment without billing data, conservatively starts the two-year explicit
    choice binding. Is that appropriate when its place of supply is unknown,
    and what audited correction can release a mistaken binding? Together has
    no such release operation. Consumer billing with no NIP cannot be completed
    through the business-billing correction route.
